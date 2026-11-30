import crypto from "node:crypto";
import path from "node:path";
import { promises as fs } from "node:fs";
import bcrypt from "bcryptjs";
import nodemailer from "nodemailer";
import { C, db } from "../db";
import type { ResearchCredential, ResearchResetToken, Session } from "../domain/schemas";
import { env, type Env } from "../env";
import { newId } from "../store/fileStore";
import { audit, SYSTEM, type Actor } from "../audit";
import type { EmailProvider, SendResult } from "../email/provider";
import { isLocked, recordFailure, recordSuccess } from "./rateLimit";

/**
 * Self-service password reset for the Research team login only.
 *
 * Separation of duties: the Admin verifies Teaching and Service, the Research team is accountable
 * for Research. So the Research reset link is sent through the Research team's own SMTP account
 * (RESEARCH_SMTP_*) to RESEARCH_RECOVERY_EMAIL, never through the Admin's SMTP settings, its text is
 * not an Admin-editable template, and it is not listed in the email-attempts collection that Admin
 * screens show. The resulting password hash is stored in DATA_DIR/research-credential and takes
 * precedence over RESEARCH_LOGIN_PASSWORD_HASH. There is no Admin screen that can read or change it.
 * Every request and reset is written to the audit log (never the token or password).
 */

export const RESET_TTL_MINUTES = 30;
export const MAX_REQUESTS_PER_HOUR = 5;
export const MIN_PASSWORD_LENGTH = 12;
const CREDENTIAL_ID = "research";
const SYSTEM_RESET: Actor = { role: "SYSTEM", ref: "research-password-reset" };

export const RESET_REQUEST_MESSAGE =
  "If password reset is set up for the Research login, a reset link has been sent to the Research team's recovery address. It expires in 30 minutes.";
export const RESET_INVALID_LINK = "This reset link is invalid, has expired or has already been used. Request a new one.";

// ------------------------------------------------------------------ Configuration

/** The address the reset link goes to: RESEARCH_RECOVERY_EMAIL, else the Research SMTP account itself. */
export function researchRecoveryEmail(): string {
  return recoveryAddressFrom(env());
}

function recoveryAddressFrom(e: Pick<Env, "RESEARCH_SMTP_USER" | "RESEARCH_RECOVERY_EMAIL">): string {
  const addr = (e.RESEARCH_RECOVERY_EMAIL || (e.RESEARCH_SMTP_USER.includes("@") ? e.RESEARCH_SMTP_USER : "")).trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr) ? addr : "";
}

/**
 * Reset is available only with a recovery address and, in production, the Research team's own
 * SMTP host. Outside production a missing host falls back to a local outbox for testing.
 * It never falls back to the Admin's SMTP settings.
 */
export function researchResetConfigured(): boolean {
  if (override) return Boolean(researchRecoveryEmail());
  return researchResetAvailable(env());
}

/** Pure form of the rule above, for tests. */
export function researchResetAvailable(e: Pick<Env, "RESEARCH_SMTP_HOST" | "RESEARCH_SMTP_USER" | "RESEARCH_RECOVERY_EMAIL" | "NODE_ENV">): boolean {
  if (!recoveryAddressFrom(e)) return false;
  return Boolean(e.RESEARCH_SMTP_HOST) || e.NODE_ENV !== "production";
}

// ------------------------------------------------------------------ Mail transport (Research only)

class ResearchSmtpProvider implements EmailProvider {
  readonly name = "research-smtp";
  async send(input: { to: string; subject: string; text: string; idempotencyKey: string }): Promise<SendResult> {
    const e = env();
    const transport = nodemailer.createTransport({
      host: e.RESEARCH_SMTP_HOST,
      port: e.RESEARCH_SMTP_PORT,
      secure: e.RESEARCH_SMTP_PORT === 465,
      auth: e.RESEARCH_SMTP_USER ? { user: e.RESEARCH_SMTP_USER, pass: e.RESEARCH_SMTP_PASSWORD } : undefined,
    });
    try {
      const info = await transport.sendMail({ from: fromAddress(), to: input.to, subject: input.subject, text: input.text, headers: { "X-Idempotency-Key": input.idempotencyKey } });
      if (info.rejected.length > 0) return { accepted: false, errorCode: "REJECTED", errorMessage: `Rejected: ${info.rejected.join(", ")}`, permanent: true };
      return { accepted: true, providerMessageId: info.messageId };
    } catch (err) {
      const x = err as { responseCode?: number; code?: string; message?: string };
      return { accepted: false, errorCode: x.code ?? String(x.responseCode ?? "SMTP_ERROR"), errorMessage: x.message ?? "SMTP error", permanent: true };
    }
  }
}

/**
 * Development only: writes the message as plain text to DATA_DIR/outbox-research (kept apart from
 * the shared outbox). Plain text, not .eml: an .eml body is quoted-printable encoded (the link's
 * "=" becomes "=3D" and long lines are wrapped), so a link copied out of it would not work.
 */
class ResearchOutboxProvider implements EmailProvider {
  readonly name = "research-outbox";
  async send(input: { to: string; subject: string; text: string; idempotencyKey: string }): Promise<SendResult> {
    const id = `<${input.idempotencyKey}.${crypto.randomBytes(4).toString("hex")}@research-outbox>`;
    const body = [`From: ${fromAddress()}`, `To: ${input.to}`, `Subject: ${input.subject}`, `Date: ${new Date().toISOString()}`, `Message-ID: ${id}`, "", input.text, ""].join("\n");
    const dir = path.resolve(env().DATA_DIR, "outbox-research");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, `${Date.now()}-${input.idempotencyKey.replace(/[^A-Za-z0-9_.-]/g, "_")}.txt`), body, "utf8");
    return { accepted: true, providerMessageId: id };
  }
}

function fromAddress(): string {
  const e = env();
  return e.RESEARCH_EMAIL_FROM || e.RESEARCH_SMTP_USER || "RTS Research <research@localhost>";
}

let override: EmailProvider | null = null;
/** Test hook. */
export function setResearchEmailProvider(p: EmailProvider | null): void {
  override = p;
}

function researchMailer(): EmailProvider {
  if (override) return override;
  return env().RESEARCH_SMTP_HOST ? new ResearchSmtpProvider() : new ResearchOutboxProvider();
}

// ------------------------------------------------------------------ Password used at login

/** The Research password hash in force: the one set by email reset, else the one in .env.local. */
export async function researchPasswordHash(): Promise<string> {
  const stored = await db().get<ResearchCredential>(C.researchCredential, CREDENTIAL_ID);
  return stored?.passwordHash ?? env().RESEARCH_LOGIN_PASSWORD_HASH;
}

// ------------------------------------------------------------------ Request a link

const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const nowIso = () => new Date().toISOString();

/**
 * Emails a single-use reset link to the Research recovery address. The caller always shows the
 * same neutral message, whatever happened here, so the page reveals nothing.
 */
export async function requestResearchReset(ip: string, now = Date.now()): Promise<void> {
  if (!researchResetConfigured()) {
    await db().transact((tx) => audit(tx, SYSTEM_RESET, { action: "RESEARCH_PASSWORD_RESET_REQUESTED", entityType: "researchCredential", entityId: CREDENTIAL_ID, after: { outcome: "NOT_CONFIGURED", ip } }));
    return;
  }
  const to = researchRecoveryEmail();
  const token = crypto.randomBytes(32).toString("base64url");
  const mailer = researchMailer();

  const created = await db().transact(async (tx) => {
    const all = await tx.list<ResearchResetToken>(C.researchResetTokens);
    const lastHour = all.filter((t) => now - Date.parse(t.createdAt) < 60 * 60_000);
    if (lastHour.length >= MAX_REQUESTS_PER_HOUR) {
      await audit(tx, SYSTEM_RESET, { action: "RESEARCH_PASSWORD_RESET_REQUESTED", entityType: "researchCredential", entityId: CREDENTIAL_ID, after: { outcome: "RATE_LIMITED", ip } });
      return null;
    }
    // A new link cancels every earlier unused one.
    for (const t of all) if (!t.usedAt && !t.cancelledAt) await tx.update<ResearchResetToken>(C.researchResetTokens, { ...t, cancelledAt: new Date(now).toISOString() });
    const rec = await tx.create<ResearchResetToken>(C.researchResetTokens, {
      id: newId("rrt"),
      tokenHash: sha256(token),
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + RESET_TTL_MINUTES * 60_000).toISOString(),
      usedAt: null,
      cancelledAt: null,
      requestIp: ip,
      recipient: to,
      sendStatus: "QUEUED",
      provider: mailer.name,
      providerMessageId: null,
      errorCode: null,
      errorMessage: null,
    });
    await audit(tx, SYSTEM_RESET, { action: "RESEARCH_PASSWORD_RESET_REQUESTED", entityType: "researchResetToken", entityId: rec.id, after: { outcome: "LINK_QUEUED", to, ip } });
    return rec;
  });
  if (!created) return;

  // The token goes in the URL fragment (#), which browsers never send to the server, so it stays
  // out of nginx/app access logs.
  const link = `${env().APP_BASE_URL.replace(/\/+$/, "")}/login/research-reset#token=${token}`;
  const text = [
    "A password reset was requested for the RTS Portal Research team login.",
    "",
    `To choose a new password, open this link within ${RESET_TTL_MINUTES} minutes:`,
    link,
    "",
    "The link works once. Requesting another link cancels this one.",
    `Requested from IP address ${ip} at ${new Date(now).toISOString()}.`,
    "",
    "If nobody in the Research team asked for this, ignore this email; the current password keeps working.",
  ].join("\n");
  let res: SendResult;
  try {
    res = await mailer.send({ to, subject: "RTS Portal: reset the Research team password", text, idempotencyKey: created.id });
  } catch (e) {
    res = { accepted: false, errorCode: "PROVIDER_EXCEPTION", errorMessage: (e as Error).message };
  }
  await db().transact(async (tx) => {
    const cur = await tx.require<ResearchResetToken>(C.researchResetTokens, created.id);
    const next = await tx.update<ResearchResetToken>(C.researchResetTokens, {
      ...cur,
      sendStatus: res.accepted ? "SEND_ACCEPTED" : "FAILED",
      providerMessageId: res.providerMessageId ?? null,
      errorCode: res.accepted ? null : (res.errorCode ?? "UNKNOWN"),
      errorMessage: res.accepted ? null : (res.errorMessage ?? ""),
    });
    await audit(tx, SYSTEM, { action: res.accepted ? "RESEARCH_RESET_EMAIL_SEND_ACCEPTED" : "RESEARCH_RESET_EMAIL_FAILED", entityType: "researchResetToken", entityId: next.id, after: { status: next.sendStatus, errorCode: next.errorCode } });
  });
}

// ------------------------------------------------------------------ Use a link

export type ResetResult = { ok: true } | { ok: false; error: string };

export async function completeResearchReset(token: string, password: string, confirm: string, ip: string, now = Date.now()): Promise<ResetResult> {
  // Per IP only: tokens are 256-bit random, so guessing is hopeless, and a shared key would let
  // anyone lock the Research team out of resetting.
  const keys = [`reset-ip:${ip}`];
  if (isLocked(keys, now)) return { ok: false, error: "Too many failed attempts. Please wait 15 minutes and try again." };
  if (password.length < MIN_PASSWORD_LENGTH) return { ok: false, error: `Use at least ${MIN_PASSWORD_LENGTH} characters.` };
  if (password.length > 200) return { ok: false, error: "Use at most 200 characters." };
  if (password !== confirm) return { ok: false, error: "The two passwords do not match." };
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) {
    recordFailure(keys, now);
    return { ok: false, error: RESET_INVALID_LINK };
  }
  const hash = sha256(token);
  const usable = (t: ResearchResetToken | undefined): t is ResearchResetToken => Boolean(t && !t.usedAt && !t.cancelledAt && Date.parse(t.expiresAt) > now);
  // Cheap check first, so an invalid link never costs a bcrypt hash.
  const [pre] = await db().list<ResearchResetToken>(C.researchResetTokens, (x) => x.tokenHash === hash);
  if (!usable(pre)) {
    recordFailure(keys, now);
    return { ok: false, error: RESET_INVALID_LINK };
  }
  const passwordHash = await bcrypt.hash(password, 12);

  const outcome = await db().transact(async (tx) => {
    const [t] = await tx.list<ResearchResetToken>(C.researchResetTokens, (x) => x.tokenHash === hash);
    if (!usable(t)) return null;
    const at = new Date(now).toISOString();
    await tx.update<ResearchResetToken>(C.researchResetTokens, { ...t, usedAt: at });
    const existing = await tx.get<ResearchCredential>(C.researchCredential, CREDENTIAL_ID);
    const cred = { passwordHash, changedAt: at, resetTokenId: t.id };
    if (existing) await tx.update<ResearchCredential>(C.researchCredential, { ...existing, ...cred });
    else await tx.create<ResearchCredential>(C.researchCredential, { id: CREDENTIAL_ID, ...cred });
    // Everyone signed in as Research must sign in again with the new password.
    let revoked = 0;
    for (const s of await tx.list<Session>(C.sessions, (x) => x.role === "RESEARCH" && !x.revoked)) {
      await tx.update<Session>(C.sessions, { ...s, revoked: true });
      revoked++;
    }
    await audit(tx, SYSTEM_RESET, { action: "RESEARCH_PASSWORD_RESET", entityType: "researchCredential", entityId: CREDENTIAL_ID, after: { resetTokenId: t.id, sessionsRevoked: revoked, ip } });
    return t;
  });
  if (!outcome) {
    recordFailure(keys, now);
    return { ok: false, error: RESET_INVALID_LINK };
  }
  recordSuccess(keys);

  // Tell the Research team the password changed, so an unexpected reset is noticed.
  const to = outcome.recipient;
  let res: SendResult;
  try {
    res = await researchMailer().send({
      to,
      subject: "RTS Portal: the Research team password was changed",
      text: [
        `The RTS Portal Research team password was changed at ${new Date(now).toISOString()} from IP address ${ip}.`,
        "Everyone signed in as Research has been signed out.",
        "",
        "If this was not the Research team, request a new reset link from the sign-in page straight away and tell the RTS office.",
      ].join("\n"),
      idempotencyKey: `${outcome.id}-done`,
    });
  } catch (e) {
    res = { accepted: false, errorCode: "PROVIDER_EXCEPTION", errorMessage: (e as Error).message };
  }
  await db().transact((tx) =>
    audit(tx, SYSTEM, { action: res.accepted ? "RESEARCH_PASSWORD_CHANGED_NOTICE_SEND_ACCEPTED" : "RESEARCH_PASSWORD_CHANGED_NOTICE_FAILED", entityType: "researchResetToken", entityId: outcome.id, after: { to, providerMessageId: res.providerMessageId ?? null, errorCode: res.accepted ? null : (res.errorCode ?? "UNKNOWN") } }),
  );
  return { ok: true };
}
