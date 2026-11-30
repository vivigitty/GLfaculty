import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import bcrypt from "bcryptjs";
import type { AuditEvent, EmailAttempt, ResearchResetToken, Session } from "@/server/domain/schemas";
import type { EmailProvider, SendInput } from "@/server/email/provider";

/**
 * Research-only password reset by email. The link goes through the Research team's own SMTP
 * settings to its recovery address — never through the Admin's email provider — so the Admin
 * cannot take over the Research login (Admin verifies T and S; Research is accountable for R).
 */

let dir: string;
type Sent = { to: string; subject: string; text: string };
let researchSent: Sent[] = [];
let adminSent: SendInput[] = [];

const researchMailer: EmailProvider = {
  name: "research-test",
  async send(i) {
    researchSent.push({ to: i.to, subject: i.subject, text: i.text });
    return { accepted: true, providerMessageId: `m${researchSent.length}` };
  },
};
const adminMailer: EmailProvider = {
  name: "admin-test",
  async send(i) {
    adminSent.push(i);
    return { accepted: true, providerMessageId: "admin" };
  },
};

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "rts-research-reset-"));
  process.env.DATA_DIR = dir;
  process.env.EMAIL_PROVIDER = "outbox";
  process.env.ADMIN_LOGIN_USERNAME = "admin";
  process.env.ADMIN_LOGIN_PASSWORD_HASH = await bcrypt.hash("admin pass phrase", 4);
  process.env.ADMIN_NOTIFY_EMAIL = "admin-office@example.edu";
  process.env.RESEARCH_LOGIN_USERNAME = "research";
  process.env.RESEARCH_LOGIN_PASSWORD_HASH = await bcrypt.hash("original research pw", 4);
  process.env.RESEARCH_RECOVERY_EMAIL = "research-team@example.edu";
  process.env.APP_BASE_URL = "https://rts.example.edu/";
  const { db } = await import("@/server/db");
  const { seed } = await import("@/server/maintenance");
  await seed(db(), () => undefined);
  (await import("@/server/auth/researchReset")).setResearchEmailProvider(researchMailer);
  (await import("@/server/email/provider")).setEmailProvider(adminMailer);
});
afterAll(async () => {
  (await import("@/server/auth/researchReset")).setResearchEmailProvider(null);
  (await import("@/server/email/provider")).setEmailProvider(null);
  await fs.rm(dir, { recursive: true, force: true });
  for (const k of ["RESEARCH_RECOVERY_EMAIL", "ADMIN_NOTIFY_EMAIL", "APP_BASE_URL"]) delete process.env[k];
});

async function mods() {
  return {
    ...(await import("@/server/db")),
    reset: await import("@/server/auth/researchReset"),
    auth: await import("@/server/auth/core"),
    rl: await import("@/server/auth/rateLimit"),
  };
}

/** Clears earlier tokens so each test starts with a fresh hourly request budget. */
beforeEach(async () => {
  const { db, C, rl } = await mods();
  rl.resetRateLimits();
  researchSent = [];
  adminSent = [];
  await db().transact(async (tx) => {
    for (const t of await tx.list<ResearchResetToken>(C.researchResetTokens)) tx.delete(C.researchResetTokens, t.id);
  });
});

function mail(i: number): Sent {
  const m = researchSent.at(i);
  if (!m) throw new Error(`no email #${i}`);
  return m;
}

function tokenFrom(m: Sent): string {
  const t = /\/login\/research-reset#token=([A-Za-z0-9_-]+)/.exec(m.text)?.[1];
  if (!t) throw new Error("no link in email");
  return t;
}

describe("research password reset by email", () => {
  it("emails a single-use link to the Research recovery address only, never via the Admin provider", async () => {
    const { db, C, reset } = await mods();
    await reset.requestResearchReset("10.0.0.1");
    expect(researchSent).toHaveLength(1);
    expect(mail(0).to).toBe("research-team@example.edu");
    expect(mail(0).text).toContain("https://rts.example.edu/login/research-reset#token=");
    expect(adminSent).toHaveLength(0);
    // Not listed among the email attempts Admin screens show.
    expect(await db().list<EmailAttempt>(C.emailAttempts)).toHaveLength(0);
    const [rec] = await db().list<ResearchResetToken>(C.researchResetTokens);
    if (!rec) throw new Error("no token record");
    expect(rec.sendStatus).toBe("SEND_ACCEPTED");
    // Only the hash of the token is stored.
    expect(rec.tokenHash).not.toContain(tokenFrom(mail(0)));
    expect(JSON.stringify(await db().list<AuditEvent>(C.audit))).not.toContain(tokenFrom(mail(0)));
  });

  it("sets the new password, signs Research out, keeps Admin unchanged and audits it", async () => {
    const { db, C, reset, auth } = await mods();
    const before = await auth.loginStaff("RESEARCH", "research", "original research pw", "10.0.0.2");
    expect(before.ok).toBe(true);
    const adminSession = await auth.loginStaff("ADMIN", "admin", "admin pass phrase", "10.0.0.2");
    expect(adminSession.ok).toBe(true);

    await reset.requestResearchReset("10.0.0.2");
    const token = tokenFrom(mail(0));
    expect(await reset.completeResearchReset(token, "brand new research pw", "brand new research pw", "10.0.0.2")).toEqual({ ok: true });

    expect((await auth.loginStaff("RESEARCH", "research", "original research pw", "10.0.0.3")).ok).toBe(false);
    expect((await auth.loginStaff("RESEARCH", "research", "brand new research pw", "10.0.0.3")).ok).toBe(true);
    expect((await auth.loginStaff("ADMIN", "admin", "admin pass phrase", "10.0.0.3")).ok).toBe(true);
    if (before.ok) expect(await auth.resolveSession(before.token)).toBeNull();
    if (adminSession.ok) expect(await auth.resolveSession(adminSession.token)).not.toBeNull();

    // Confirmation email to the Research team.
    expect(mail(1).subject).toContain("password was changed");
    const actions = (await db().list<AuditEvent>(C.audit)).map((a) => a.action);
    expect(actions).toContain("RESEARCH_PASSWORD_RESET_REQUESTED");
    expect(actions).toContain("RESEARCH_PASSWORD_RESET");
    expect(JSON.stringify(await db().list<AuditEvent>(C.audit))).not.toContain("brand new research pw");
    const sessions = await db().list<Session>(C.sessions, (s) => s.role === "RESEARCH" && !s.revoked);
    expect(sessions).toHaveLength(1); // only the sign-in made after the reset
  });

  it("rejects a reused, expired, cancelled or made-up link", async () => {
    const { reset } = await mods();
    const t0 = Date.now();
    await reset.requestResearchReset("10.0.1.1", t0);
    const first = tokenFrom(mail(0));
    await reset.requestResearchReset("10.0.1.1", t0 + 1000);
    const second = tokenFrom(mail(1));

    // Requesting a new link cancels the earlier one.
    expect(await reset.completeResearchReset(first, "another good password", "another good password", "10.0.1.2", t0 + 2000)).toEqual({ ok: false, error: reset.RESET_INVALID_LINK });
    // Expired after 30 minutes.
    expect(await reset.completeResearchReset(second, "another good password", "another good password", "10.0.1.3", t0 + 31 * 60_000)).toEqual({ ok: false, error: reset.RESET_INVALID_LINK });
    // Valid within the window, then cannot be reused.
    expect(await reset.completeResearchReset(second, "another good password", "another good password", "10.0.1.4", t0 + 5 * 60_000)).toEqual({ ok: true });
    expect(await reset.completeResearchReset(second, "yet another password", "yet another password", "10.0.1.5", t0 + 6 * 60_000)).toEqual({ ok: false, error: reset.RESET_INVALID_LINK });
    expect(await reset.completeResearchReset("A".repeat(43), "yet another password", "yet another password", "10.0.1.6")).toEqual({ ok: false, error: reset.RESET_INVALID_LINK });
  });

  it("validates the new password before using up the link", async () => {
    const { reset } = await mods();
    await reset.requestResearchReset("10.0.2.1");
    const token = tokenFrom(mail(0));
    expect((await reset.completeResearchReset(token, "short", "short", "10.0.2.1")).ok).toBe(false);
    expect(await reset.completeResearchReset(token, "long enough pw 1", "long enough pw 2", "10.0.2.1")).toEqual({ ok: false, error: "The two passwords do not match." });
    expect((await reset.completeResearchReset(token, "long enough pw 1", "long enough pw 1", "10.0.2.1")).ok).toBe(true);
  });

  it("limits link requests per hour and locks out repeated bad links", async () => {
    const { reset } = await mods();
    const t0 = Date.now();
    for (let i = 0; i < reset.MAX_REQUESTS_PER_HOUR + 2; i++) await reset.requestResearchReset("10.0.3.1", t0 + i);
    expect(researchSent).toHaveLength(reset.MAX_REQUESTS_PER_HOUR);

    for (let i = 0; i < 5; i++) await reset.completeResearchReset("B".repeat(43), "a valid new password", "a valid new password", "10.0.3.2");
    const valid = tokenFrom(mail(-1));
    expect((await reset.completeResearchReset(valid, "a valid new password", "a valid new password", "10.0.3.2")).ok).toBe(false);
  });

  it("is unavailable without a Research recovery address, and never falls back to the Admin's email", async () => {
    const { reset } = await mods();
    delete process.env.RESEARCH_RECOVERY_EMAIL;
    try {
      expect(reset.researchResetConfigured()).toBe(false);
      await reset.requestResearchReset("10.0.4.1");
      expect(researchSent).toHaveLength(0);
      expect(adminSent).toHaveLength(0);
    } finally {
      process.env.RESEARCH_RECOVERY_EMAIL = "research-team@example.edu";
    }
  });

  it("dev outbox writes a link that works when copied straight from the file", async () => {
    const { reset, auth } = await mods();
    reset.setResearchEmailProvider(null);
    try {
      expect(reset.researchResetConfigured()).toBe(true); // not production, no Research SMTP host → outbox
      await reset.requestResearchReset("10.0.5.1");
      const outDir = path.join(dir, "outbox-research");
      const files = (await fs.readdir(outDir)).filter((f) => f.endsWith(".txt")).sort();
      const latest = files.at(-1);
      if (!latest) throw new Error("no outbox file");
      const text = await fs.readFile(path.join(outDir, latest), "utf8");
      expect(text).not.toContain("=3D");
      const token = tokenFrom({ to: "", subject: "", text });
      expect(await reset.completeResearchReset(token, "copied from outbox pw", "copied from outbox pw", "10.0.5.1")).toEqual({ ok: true });
      expect((await auth.loginStaff("RESEARCH", "research", "copied from outbox pw", "10.0.5.2")).ok).toBe(true);
    } finally {
      reset.setResearchEmailProvider(researchMailer);
    }
  });

  it("in production needs the Research team's own SMTP host, not the Admin's", async () => {
    const { reset } = await mods();
    const base = { RESEARCH_SMTP_USER: "", RESEARCH_RECOVERY_EMAIL: "research-team@example.edu", NODE_ENV: "production" };
    expect(reset.researchResetAvailable({ ...base, RESEARCH_SMTP_HOST: "" })).toBe(false);
    expect(reset.researchResetAvailable({ ...base, RESEARCH_SMTP_HOST: "smtp.research.example.edu" })).toBe(true);
    expect(reset.researchResetAvailable({ ...base, RESEARCH_SMTP_HOST: "smtp.research.example.edu", RESEARCH_RECOVERY_EMAIL: "" })).toBe(false);
    // The Research SMTP account itself can be the recovery address.
    expect(reset.researchResetAvailable({ ...base, RESEARCH_SMTP_HOST: "smtp.research.example.edu", RESEARCH_RECOVERY_EMAIL: "", RESEARCH_SMTP_USER: "rts-research@example.edu" })).toBe(true);
  });
});
