import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AuditEvent, EmailAttempt, Ticket } from "@/server/domain/schemas";

/**
 * Support tickets: Admin raises a bug/enhancement (emailed to the developer) → the developer ships
 * ticket-updates/T-nnnn.yaml with the fix → the app applies it → Admin tests and accepts (final
 * status emailed) or rejects (back to OPEN, emailed again with the description).
 */

let dir: string;
let updates: string;
const ADMIN = { role: "ADMIN" as const, ref: "admin" };
const DEV_EMAIL = "dev@example.edu";

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "rts-tickets-"));
  updates = path.join(dir, "ticket-updates");
  await fs.mkdir(updates);
  process.env.DATA_DIR = path.join(dir, "data");
  process.env.EMAIL_PROVIDER = "outbox";
  process.env.ADMIN_NOTIFY_EMAIL = "admin-office@example.edu";
  const config = await import("@/server/services/config");
  const real = await config.appConfig();
  vi.spyOn(config, "appConfig").mockResolvedValue({ ...real, support: { developerEmail: DEV_EMAIL } });
});
afterAll(async () => {
  vi.restoreAllMocks();
  await fs.rm(dir, { recursive: true, force: true });
  delete process.env.ADMIN_NOTIFY_EMAIL;
});

async function mods() {
  return { ...(await import("@/server/db")), tickets: await import("@/server/services/tickets") };
}

const bug = { type: "BUG" as const, priority: "HIGH" as const, title: "Audit filter ignores entity", description: "Choosing an entity and clicking Filter still shows every row.", pagePath: "/admin/audit" };

async function raise(): Promise<Ticket> {
  const { tickets } = await mods();
  return tickets.createTicket(bug, ADMIN);
}

async function writeUpdates(t: Ticket, yaml: string): Promise<void> {
  const { tickets } = await mods();
  await fs.writeFile(path.join(updates, `${tickets.ticketRef(t)}.yaml`), yaml);
}

async function sync() {
  const { tickets } = await mods();
  return tickets.syncTicketUpdates(updates);
}

async function reload(t: Ticket): Promise<Ticket> {
  const { db, C } = await mods();
  return db().require<Ticket>(C.tickets, t.id);
}

async function mailTo(addr: string): Promise<EmailAttempt[]> {
  const { db, C } = await mods();
  return (await db().list<EmailAttempt>(C.emailAttempts, (a) => a.purpose === "TICKET_NOTICE" && a.recipientEmail === addr)).sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
}

async function lastBodyTo(addr: string): Promise<string> {
  const a = (await mailTo(addr)).at(-1);
  if (!a) return "";
  const out = path.join(process.env.DATA_DIR!, "outbox");
  const files = await fs.readdir(out);
  const f = files.find((n) => n.includes(a.idempotencyKey.replace(/[^A-Za-z0-9_.-]/g, "_"))) ?? "";
  return f ? fs.readFile(path.join(out, f), "utf8") : a.subject;
}

describe("raising a ticket", () => {
  it("numbers it, records the page, audits it and emails the configured developer address", async () => {
    const { db, C, tickets } = await mods();
    const t = await raise();
    expect(t.status).toBe("OPEN");
    expect(tickets.ticketRef(t)).toMatch(/^T-\d{4}$/);
    expect((await raise()).number).toBe(t.number + 1);
    expect((await db().list<AuditEvent>(C.audit, (a) => a.entityId === t.id)).map((a) => a.action)).toContain("TICKET_CREATED");
    const mails = await mailTo(DEV_EMAIL);
    expect(mails.length).toBeGreaterThanOrEqual(2);
    expect(mails[0]?.subject).toContain("Open");
  });

  it("validates input server-side", async () => {
    const { tickets } = await mods();
    await expect(tickets.createTicket({ ...bug, title: "x" }, ADMIN)).rejects.toThrow();
    await expect(tickets.createTicket({ ...bug, description: "short" }, ADMIN)).rejects.toThrow();
  });
});

describe("developer updates shipped as ticket-updates files", () => {
  it("applies entries once, in order, then Admin accepts and the developer gets the final status", async () => {
    const { tickets } = await mods();
    let t = await raise();
    await writeUpdates(t, "- status: IN_PROGRESS\n  hours: 1\n  comment: Reproduced\n");
    let r = await sync();
    expect(r.errors).toEqual([]);
    t = await reload(t);
    expect(t.status).toBe("IN_PROGRESS");
    expect(t.hoursLogged).toBe("1");

    // Re-running is a no-op.
    await sync();
    expect((await reload(t)).hoursLogged).toBe("1");

    const adminBefore = (await mailTo("admin-office@example.edu")).length;
    await writeUpdates(
      t,
      "- status: IN_PROGRESS\n  hours: 1\n  comment: Reproduced\n- status: READY_FOR_TEST\n  rootCause: Filter not passed\n  fix: Query now filters\n  hours: 0.5\n  reference: abc1234\n",
    );
    r = await sync();
    t = await reload(t);
    expect(t.status).toBe("READY_FOR_TEST");
    expect(t.hoursLogged).toBe("1.5");
    expect(t.rootCause).toBe("Filter not passed");
    expect(t.fixReference).toBe("abc1234");
    expect(t.updatesApplied).toBe(2);
    expect((await mailTo("admin-office@example.edu")).length).toBe(adminBefore + 1);

    t = await tickets.adminReview(t.id, t._rev, "ACCEPT", "Works", ADMIN);
    expect(t.status).toBe("ACCEPTED");
    expect(t.closedAt).not.toBeNull();
    const last = (await mailTo(DEV_EMAIL)).at(-1);
    expect(last?.subject).toContain("Accepted");
  });

  it("a rejected fix goes back to OPEN and is emailed to the developer again; the next entry resubmits it", async () => {
    const { tickets } = await mods();
    let t = await raise();
    const first = "- status: READY_FOR_TEST\n  rootCause: RC\n  fix: F1\n  hours: 2\n";
    await writeUpdates(t, first);
    await sync();
    t = await reload(t);
    expect(t.status).toBe("READY_FOR_TEST");

    await expect(tickets.adminReview(t.id, t._rev, "REJECT", "", ADMIN)).rejects.toThrow();
    const devBefore = (await mailTo(DEV_EMAIL)).length;
    t = await tickets.adminReview(t.id, t._rev, "REJECT", "Still shows all rows for Faculty", ADMIN);
    expect(t.status).toBe("OPEN");
    const mails = await mailTo(DEV_EMAIL);
    expect(mails.length).toBe(devBefore + 1);
    expect(mails.at(-1)?.subject).toContain("Open");

    await writeUpdates(t, first + "- status: READY_FOR_TEST\n  fix: F2 also handles Faculty\n  hours: 1\n");
    await sync();
    t = await reload(t);
    expect(t.status).toBe("READY_FOR_TEST");
    expect(t.resolution).toBe("F2 also handles Faculty");
    expect(t.hoursLogged).toBe("3");
  });

  it("blocks an entry that cannot apply, shows the error, and resumes once fixed", async () => {
    let t = await raise();
    await writeUpdates(t, "- status: READY_FOR_TEST\n  hours: 1\n");
    const r = await sync();
    expect(r.errors[0]).toMatch(/needs rootCause, fix/);
    t = await reload(t);
    expect(t.status).toBe("OPEN");
    expect(t.updatesApplied).toBe(0);
    expect(t.syncError).toMatch(/entry 1/);

    await writeUpdates(t, "- status: READY_FOR_TEST\n  rootCause: RC\n  fix: F\n  hours: 1\n");
    await sync();
    t = await reload(t);
    expect(t.status).toBe("READY_FOR_TEST");
    expect(t.syncError).toBe("");
  });

  it("rejects malformed files and unknown fields without applying anything", async () => {
    let t = await raise();
    await writeUpdates(t, "- status: DONE\n");
    expect((await sync()).errors.join()).toMatch(/status/);
    await writeUpdates(t, "- hours: -2\n");
    expect((await sync()).errors.join()).toMatch(/hours/);
    await writeUpdates(t, "- stauts: IN_PROGRESS\n");
    expect((await sync()).errors.join()).toMatch(/stauts|Unrecognized/i);
    t = await reload(t);
    expect(t.updatesApplied).toBe(0);
    expect(t.status).toBe("OPEN");
  });

  it("does not let updates change a closed ticket until the Admin reopens it", async () => {
    const { tickets } = await mods();
    let t = await raise();
    await writeUpdates(t, "- status: WONT_FIX\n  comment: Works as designed\n");
    await sync();
    t = await reload(t);
    expect(t.status).toBe("WONT_FIX");
    await writeUpdates(t, "- status: WONT_FIX\n  comment: Works as designed\n- status: IN_PROGRESS\n");
    await sync();
    t = await reload(t);
    expect(t.status).toBe("WONT_FIX");
    expect(t.syncError).toMatch(/closed/);
    t = await tickets.adminReview(t.id, t._rev, "REOPEN", "Needed after all", ADMIN);
    await sync();
    t = await reload(t);
    expect(t.status).toBe("IN_PROGRESS");
  });

  it("ignores files for tickets that do not exist in this environment", async () => {
    await fs.writeFile(path.join(updates, "T-9999.yaml"), "- status: IN_PROGRESS\n");
    expect((await sync()).errors.join()).not.toMatch(/T-9999/);
  });

  it("audits developer updates as the DEVELOPER actor", async () => {
    const { db, C } = await mods();
    const t = await raise();
    await writeUpdates(t, "- status: IN_PROGRESS\n  rootCause: RC\n  hours: 2\n");
    await sync();
    const a = (await db().list<AuditEvent>(C.audit, (x) => x.entityId === t.id && x.action === "TICKET_DEVELOPER_UPDATE"))[0];
    expect(a?.actorRole).toBe("DEVELOPER");
    expect(a?.after).toMatchObject({ status: "IN_PROGRESS", rootCause: "RC", hoursLogged: "2" });
  });
});
