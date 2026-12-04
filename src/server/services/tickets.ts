import { promises as fs } from "node:fs";
import path from "node:path";
import Decimal from "decimal.js";
import { z } from "zod";
import { C, db } from "../db";
import { TICKET_PRIORITIES, TICKET_TYPES, type Ticket, type TicketEvent, type TicketStatus } from "../domain/schemas";
import { FILE_RE, parseUpdateFile, type TicketUpdateEntry } from "../domain/ticketUpdates";
import { newId } from "../store/fileStore";
import { audit, SYSTEM, type Actor } from "../audit";
import { appUrl, env } from "../env";
import { sendEmail } from "./email";
import { appConfig } from "./config";
import { UserError, nowIso } from "./common";

/**
 * Support tickets. The Admin raises a bug or enhancement in the portal and it is emailed to the
 * developer (config/app.yaml → support.developerEmail). The developer has no login: status, root
 * cause, fix and hours ship with the fix itself as entries in ticket-updates/T-nnnn.yaml, which
 * the app applies when it starts after a deploy (and whenever the ticket pages are opened).
 * The Admin then tests and accepts (closed, emailed to the developer as the final status) or
 * rejects (back to OPEN, emailed again with the description and the test notes).
 *
 *   OPEN → IN_PROGRESS → READY_FOR_TEST → ACCEPTED
 *     ↑______ Admin rejects __________|
 */

export const TICKET_STATUS_LABEL: Record<TicketStatus, string> = {
  OPEN: "Open",
  IN_PROGRESS: "In progress",
  READY_FOR_TEST: "Ready for testing",
  ACCEPTED: "Accepted · closed",
  WONT_FIX: "Won't fix · closed",
};

export const CLOSED: readonly TicketStatus[] = ["ACCEPTED", "WONT_FIX"];
const DEV: Actor = { role: "DEVELOPER", ref: "developer (ticket-updates)" };

export function ticketRef(t: Pick<Ticket, "number">): string {
  return `T-${String(t.number).padStart(4, "0")}`;
}

const MAX_TEXT = 8000;
const text = (max = MAX_TEXT) => z.string().trim().max(max);

export const newTicketInput = z.object({
  type: z.enum(TICKET_TYPES),
  priority: z.enum(TICKET_PRIORITIES),
  title: text(200).min(3, "Enter a short title (at least 3 characters)."),
  description: text().min(10, "Describe the problem or change (at least 10 characters)."),
  pagePath: text(300).default(""),
});
export type NewTicketInput = z.input<typeof newTicketInput>;

export { ticketUpdateEntry, ticketUpdateFile, type TicketUpdateEntry } from "../domain/ticketUpdates";

export const ADMIN_DECISIONS = ["ACCEPT", "REJECT", "COMMENT", "REOPEN"] as const;
export type AdminDecision = (typeof ADMIN_DECISIONS)[number];

function event(actor: Actor, kind: TicketEvent["kind"], extra: Partial<TicketEvent> = {}): TicketEvent {
  return { at: nowIso(), actorRole: actor.role, actorRef: actor.ref, kind, fromStatus: null, toStatus: null, hours: null, text: "", ...extra };
}

export async function listTickets(): Promise<Ticket[]> {
  return (await db().list<Ticket>(C.tickets)).sort((a, b) => b.number - a.number);
}

export async function getTicket(id: string): Promise<Ticket | null> {
  return db().get<Ticket>(C.tickets, id);
}

export function ticketCounts(tickets: Ticket[]) {
  return {
    open: tickets.filter((t) => !CLOSED.includes(t.status)).length,
    readyForTest: tickets.filter((t) => t.status === "READY_FOR_TEST").length,
    withDeveloper: tickets.filter((t) => t.status === "OPEN" || t.status === "IN_PROGRESS").length,
  };
}

// ===================================================================== Admin

export async function createTicket(input: NewTicketInput, actor: Actor): Promise<Ticket> {
  const v = newTicketInput.parse(input);
  const t = await db().transact(async (tx) => {
    const number = (await tx.list<Ticket>(C.tickets)).reduce((m, x) => Math.max(m, x.number), 0) + 1;
    const at = nowIso();
    const created = await tx.create<Ticket>(C.tickets, {
      id: newId("tkt"),
      number,
      ...v,
      status: "OPEN",
      raisedBy: actor.ref,
      raisedAt: at,
      updatedAt: at,
      rootCause: "",
      resolution: "",
      fixReference: "",
      hoursLogged: "0",
      closedAt: null,
      updatesApplied: 0,
      syncError: "",
      events: [event(actor, "CREATED", { toStatus: "OPEN", text: v.description })],
    });
    await audit(tx, actor, { action: "TICKET_CREATED", entityType: "ticket", entityId: created.id, after: { number, type: v.type, priority: v.priority, title: v.title } });
    return created;
  });
  await notifyDeveloper(t, actor, `New ${t.type === "BUG" ? "bug report" : "enhancement request"}.`);
  return t;
}

export async function adminReview(id: string, rev: number, decision: AdminDecision, comment: string, actor: Actor): Promise<Ticket> {
  const c = text().parse(comment ?? "");
  const saved = await db().transact(async (tx) => {
    const cur = await tx.require<Ticket>(C.tickets, id);
    if (cur._rev !== rev) throw new UserError("This ticket was changed since you opened it. Reload and try again.");
    let to: TicketStatus = cur.status;
    if (decision === "ACCEPT") {
      if (cur.status !== "READY_FOR_TEST") throw new UserError("Only a ticket that is ready for testing can be accepted.");
      to = "ACCEPTED";
    } else if (decision === "REJECT") {
      if (cur.status !== "READY_FOR_TEST") throw new UserError("Only a ticket that is ready for testing can be rejected.");
      if (c.length < 3) throw new UserError("Say what still does not work so the developer can fix it.", [{ path: "comment", message: "A comment is required to reject." }]);
      to = "OPEN";
    } else if (decision === "REOPEN") {
      if (!CLOSED.includes(cur.status)) throw new UserError("Only a closed ticket can be reopened.");
      if (c.length < 3) throw new UserError("Say why the ticket is being reopened.", [{ path: "comment", message: "A comment is required to reopen." }]);
      to = "OPEN";
    } else if (c.length < 1) {
      throw new UserError("Write a comment.", [{ path: "comment", message: "Enter a comment." }]);
    }
    const ev = to !== cur.status ? event(actor, "STATUS", { fromStatus: cur.status, toStatus: to, text: c }) : event(actor, "COMMENT", { text: c });
    const out = await tx.update<Ticket>(C.tickets, {
      ...cur,
      status: to,
      closedAt: to === "ACCEPTED" ? nowIso() : CLOSED.includes(to) ? cur.closedAt : null,
      updatedAt: nowIso(),
      events: [...cur.events, ev],
    });
    await audit(tx, actor, { action: `TICKET_${decision}`, entityType: "ticket", entityId: id, before: { status: cur.status }, after: { status: out.status }, reason: c });
    return out;
  });
  const head =
    decision === "ACCEPT"
      ? "FINAL STATUS: the Admin tested the fix and ACCEPTED it. The ticket is closed."
      : decision === "REJECT"
        ? "The Admin tested the fix and REJECTED it. The ticket is OPEN again."
        : decision === "REOPEN"
          ? "The Admin REOPENED this closed ticket."
          : "The Admin added a comment.";
  await notifyDeveloper(saved, actor, `${head}\n\nAdmin notes:\n${c || "(none)"}`);
  return saved;
}

// ===================================================================== Developer updates from the repository

export function ticketUpdatesDir(): string {
  return path.resolve(process.cwd(), "ticket-updates");
}

/** Short SHA of the deployed commit, read from .git without running git. Empty if unavailable. */
export async function deployedCommit(root = process.cwd()): Promise<string> {
  try {
    const head = (await fs.readFile(path.join(root, ".git", "HEAD"), "utf8")).trim();
    if (!head.startsWith("ref: ")) return head.slice(0, 7);
    const ref = head.slice(5);
    try {
      return (await fs.readFile(path.join(root, ".git", ref), "utf8")).trim().slice(0, 7);
    } catch {
      const packed = await fs.readFile(path.join(root, ".git", "packed-refs"), "utf8");
      return packed.split("\n").find((l) => l.endsWith(` ${ref}`))?.slice(0, 7) ?? "";
    }
  } catch {
    return "";
  }
}

/** Applies one entry to a ticket (pure: returns the next state and its events, or throws UserError). */
export function applyEntry(cur: Ticket, e: TicketUpdateEntry, commit: string): { next: Ticket; events: TicketEvent[] } {
  if (CLOSED.includes(cur.status)) throw new UserError(`${ticketRef(cur)} is closed (${TICKET_STATUS_LABEL[cur.status]}); the Admin must reopen it first.`);
  const next: Ticket = { ...cur };
  const events: TicketEvent[] = [];
  const reference = e.reference ?? (e.status === "READY_FOR_TEST" && !cur.fixReference && commit ? commit : undefined);
  const details: string[] = [];
  if (e.rootCause !== undefined && e.rootCause !== cur.rootCause) { next.rootCause = e.rootCause; details.push(`Root cause: ${e.rootCause}`); }
  if (e.fix !== undefined && e.fix !== cur.resolution) { next.resolution = e.fix; details.push(`Fix: ${e.fix}`); }
  if (reference !== undefined && reference !== cur.fixReference) { next.fixReference = reference; details.push(`Fix reference: ${reference}`); }
  if (details.length) events.push(event(DEV, "DETAILS", { text: details.join("\n") }));
  if (e.hours !== undefined) {
    next.hoursLogged = new Decimal(cur.hoursLogged).plus(e.hours).toString();
    events.push(event(DEV, "HOURS", { hours: e.hours }));
  }
  if (e.status && e.status !== cur.status) {
    if (e.status === "READY_FOR_TEST") {
      const missing = [
        cur.type === "BUG" && !next.rootCause ? "rootCause" : "",
        !next.resolution ? "fix" : "",
        new Decimal(next.hoursLogged).lte(0) ? "hours" : "",
      ].filter(Boolean);
      if (missing.length) throw new UserError(`READY_FOR_TEST needs ${missing.join(", ")} (in this entry or an earlier one).`);
    }
    if (e.status === "WONT_FIX" && !e.comment) throw new UserError("WONT_FIX needs a comment explaining why.");
    events.push(event(DEV, "STATUS", { fromStatus: cur.status, toStatus: e.status, text: e.comment ?? "" }));
    next.status = e.status;
    next.closedAt = e.status === "WONT_FIX" ? nowIso() : null;
  } else if (e.comment) {
    events.push(event(DEV, "COMMENT", { text: e.comment }));
  }
  if (events.length === 0) throw new UserError("The entry changes nothing.");
  return { next: { ...next, events: [...cur.events, ...events], updatedAt: nowIso() }, events };
}

export type SyncReport = { applied: string[]; errors: string[] };

/**
 * Applies new entries from ticket-updates/T-nnnn.yaml. Each file is an append-only list; the ticket
 * remembers how many entries it has applied, so re-running is safe. An entry that cannot be applied
 * stops that ticket's sync and is shown to the Admin (and logged) until the file is fixed.
 */
export async function syncTicketUpdates(dir = ticketUpdatesDir()): Promise<SyncReport> {
  const report: SyncReport = { applied: [], errors: [] };
  let names: string[];
  try {
    names = (await fs.readdir(dir)).filter((n) => FILE_RE.test(n)).sort();
  } catch {
    return report;
  }
  const tickets = await db().list<Ticket>(C.tickets);
  const commit = await deployedCommit();
  for (const name of names) {
    const number = Number(name.match(/\d+/)?.[0]);
    const t = tickets.find((x) => x.number === number);
    if (!t) continue; // ticket not raised in this environment (e.g. local vs UAT data)
    let entries: TicketUpdateEntry[];
    try {
      const parsed = parseUpdateFile(await fs.readFile(path.join(dir, name), "utf8"));
      if (!parsed.ok) throw new Error(parsed.error);
      entries = parsed.entries;
    } catch (e) {
      const msg = `${name}: ${(e as Error).message}`;
      report.errors.push(msg);
      await recordSyncError(t.id, msg);
      continue;
    }
    if (entries.length <= t.updatesApplied) {
      if (t.syncError) await recordSyncError(t.id, ""); // the file was fixed
      continue;
    }
    const before = t.status;
    const result = await db().transact(async (tx) => {
      let cur = await tx.require<Ticket>(C.tickets, t.id);
      const notes: string[] = [];
      let error = "";
      for (let i = cur.updatesApplied; i < entries.length; i++) {
        try {
          const { next } = applyEntry(cur, entries[i]!, commit);
          cur = { ...next, updatesApplied: i + 1, syncError: "" };
          notes.push(`entry ${i + 1}`);
        } catch (e) {
          error = `${name} entry ${i + 1}: ${(e as Error).message}`;
          break;
        }
      }
      const changed = notes.length > 0;
      if (changed || error !== cur.syncError) {
        const saved = await tx.update<Ticket>(C.tickets, { ...cur, syncError: error });
        if (changed) await audit(tx, DEV, { action: "TICKET_DEVELOPER_UPDATE", entityType: "ticket", entityId: t.id, before: { status: before, hoursLogged: t.hoursLogged }, after: { status: saved.status, rootCause: saved.rootCause, resolution: saved.resolution, fixReference: saved.fixReference, hoursLogged: saved.hoursLogged }, reason: `${name}: ${notes.join(", ")}` });
        return { saved, error, changed };
      }
      return { saved: cur, error, changed };
    });
    if (result.changed) {
      report.applied.push(`${ticketRef(result.saved)} → ${result.saved.status}`);
      if (result.saved.status === "READY_FOR_TEST" && before !== "READY_FOR_TEST") await notifyAdminReady(result.saved);
    }
    if (result.error) {
      report.errors.push(result.error);
      console.error(`[tickets] ${result.error}`);
    }
  }
  return report;
}

async function recordSyncError(id: string, msg: string): Promise<void> {
  if (msg) console.error(`[tickets] ${msg}`);
  await db().transact(async (tx) => {
    const cur = await tx.require<Ticket>(C.tickets, id);
    if (cur.syncError !== msg) await tx.update<Ticket>(C.tickets, { ...cur, syncError: msg });
  });
}

/** Sync without failing the page that triggered it. */
export async function syncTicketUpdatesQuietly(): Promise<void> {
  try {
    await syncTicketUpdates();
  } catch (e) {
    console.error("[tickets] sync failed", e);
  }
}

// ===================================================================== Email

function vars(t: Ticket, by: string, body: string, link: string): Record<string, string> {
  return {
    ticket: ticketRef(t),
    type: t.type === "BUG" ? "Bug" : "Enhancement",
    priority: t.priority.toLowerCase(),
    title: t.title,
    status: TICKET_STATUS_LABEL[t.status],
    by,
    text: body,
    link,
  };
}

/** The developer gets the full picture every time: description, current fix details and what just happened. */
async function notifyDeveloper(t: Ticket, actor: Actor, what: string): Promise<void> {
  const to = (await appConfig()).support.developerEmail;
  if (!to) return;
  const body = [
    what,
    `Description (page: ${t.pagePath || "—"}):\n${t.description}`,
    t.rootCause || t.resolution ? `Root cause: ${t.rootCause || "—"}\nFix: ${t.resolution || "—"}\nFix reference: ${t.fixReference || "—"}\nHours logged: ${t.hoursLogged}` : "",
    `To update this ticket, append an entry to ticket-updates/${ticketRef(t)}.yaml and push it with the fix.`,
  ]
    .filter(Boolean)
    .join("\n\n");
  await send(t, to, vars(t, actor.ref, body, appUrl(`/admin/tickets/${t.id}`)));
}

async function notifyAdminReady(t: Ticket): Promise<void> {
  const to = env().ADMIN_NOTIFY_EMAIL;
  if (!to) return;
  const body = `A fix is ready for you to test.\n\nRoot cause: ${t.rootCause || "—"}\nFix: ${t.resolution}\nFix reference: ${t.fixReference || "—"}\n\nOpen the ticket to accept or reject it.`;
  await send(t, to, vars(t, DEV.ref, body, appUrl(`/admin/tickets/${t.id}`)));
}

/** Failures are recorded as email attempts and never undo the ticket change. */
async function send(t: Ticket, to: string, v: Record<string, string>): Promise<void> {
  try {
    await sendEmail({ purpose: "TICKET_NOTICE", to, vars: v, submissionId: null, facultyId: null, idempotencyBase: `ticket:${t.id}:r${t._rev}:${to}`, actor: SYSTEM });
  } catch (err) {
    console.error("[tickets] notification failed", err);
  }
}
