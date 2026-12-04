import YAML from "yaml";
import { z } from "zod";

/**
 * Format of ticket-updates/T-nnnn.yaml: an append-only list of developer updates, applied in order,
 * once each. Kept free of server dependencies so the command-line tools (ticket:check, ticket,
 * the pre-push hook) can use it without loading the app.
 */

export const DEV_STATUSES = ["IN_PROGRESS", "READY_FOR_TEST", "WONT_FIX"] as const;
export type DevStatus = (typeof DEV_STATUSES)[number];

export const DEV_STATUS_HELP: Record<DevStatus, string> = {
  READY_FOR_TEST: "Ready for testing — the fix is in this push; the Admin tests it",
  IN_PROGRESS: "Still in progress — log hours / a note, no fix to test yet",
  WONT_FIX: "Won't fix — closes the ticket (a comment explaining why is required)",
};

const text = (max = 8000) => z.string().trim().max(max);

/** Hours: any positive number with up to 2 decimals (no upper limit). */
export const HOURS_RE = /^\d+(\.\d{1,2})?$/;

export const ticketUpdateEntry = z
  .object({
    status: z.enum(DEV_STATUSES).optional(),
    rootCause: text().optional(),
    fix: text().optional(),
    reference: text(200).optional(),
    hours: z
      .union([z.number(), z.string()])
      .transform((v) => String(v).trim())
      .refine((v) => HOURS_RE.test(v) && Number(v) > 0, "hours must be a positive number, e.g. 1.5 or 30")
      .optional(),
    comment: text().optional(),
  })
  .strict();
export type TicketUpdateEntry = z.infer<typeof ticketUpdateEntry>;
export const ticketUpdateFile = z.array(ticketUpdateEntry);

export const FILE_RE = /^T-\d{1,6}\.ya?ml$/i;

export function parseUpdateFile(raw: string): { ok: true; entries: TicketUpdateEntry[] } | { ok: false; error: string } {
  let data: unknown;
  try {
    data = YAML.parse(raw) ?? [];
  } catch (e) {
    return { ok: false, error: `not valid YAML (${(e as Error).message.split("\n")[0]})` };
  }
  const r = ticketUpdateFile.safeParse(data);
  if (!r.success) {
    return { ok: false, error: r.error.issues.map((i) => `entry ${Number(i.path[0] ?? 0) + 1}: ${[i.path.slice(1).join("."), i.message].filter(Boolean).join(" ")}`).join("; ") };
  }
  return { ok: true, entries: r.data };
}

/** What the file says so far: the last status set and the latest root cause / fix, as known locally. */
export function fileState(entries: TicketUpdateEntry[]) {
  let status: DevStatus | null = null;
  let rootCause = "";
  let fix = "";
  let hours = 0;
  for (const e of entries) {
    if (e.status) status = e.status;
    if (e.rootCause !== undefined) rootCause = e.rootCause;
    if (e.fix !== undefined) fix = e.fix;
    if (e.hours !== undefined) hours += Number(e.hours);
  }
  return { status, rootCause, fix, hours: Math.round(hours * 100) / 100 };
}

/** Checks a new entry against what the file already holds (the server repeats this, plus checks it cannot see locally). */
export function checkNewEntry(entries: TicketUpdateEntry[], e: TicketUpdateEntry): string[] {
  const parsed = ticketUpdateEntry.safeParse(e);
  if (!parsed.success) return parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`);
  const s = fileState([...entries, parsed.data]);
  const problems: string[] = [];
  if (e.status === "READY_FOR_TEST") {
    if (!s.fix) problems.push("Ready for testing needs a fix description.");
    if (s.hours <= 0) problems.push("Ready for testing needs hours logged.");
  }
  if (e.status === "WONT_FIX" && !e.comment) problems.push("Won't fix needs a comment explaining why.");
  if (!e.status && !e.comment && !e.hours && e.rootCause === undefined && e.fix === undefined) problems.push("The entry changes nothing.");
  return problems;
}

/** YAML text for one more entry, appended to the end of the file (existing text is left untouched). */
export function entryYaml(e: TicketUpdateEntry, existing: string): string {
  const clean: Record<string, string | number> = Object.fromEntries(Object.entries(e).filter(([, v]) => v !== undefined && v !== ""));
  if (clean.hours !== undefined) clean.hours = Number(clean.hours);
  const block = YAML.stringify([clean], { lineWidth: 0 });
  const sep = existing.trim() === "" ? "" : existing.endsWith("\n\n") ? "" : existing.endsWith("\n") ? "\n" : "\n\n";
  return existing.trim() === "" ? block : sep + block;
}
