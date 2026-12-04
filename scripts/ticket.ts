import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import readline from "node:readline";
import {
  DEV_STATUSES,
  DEV_STATUS_HELP,
  FILE_RE,
  HOURS_RE,
  checkNewEntry,
  entryYaml,
  fileState,
  parseUpdateFile,
  type DevStatus,
  type TicketUpdateEntry,
} from "../src/server/domain/ticketUpdates";

/**
 * Interactive ticket update (see ticket-updates/README.md).
 *
 *   npm run ticket                 ask which ticket, then status / root cause / fix / hours / comment
 *   npm run ticket -- 7            update T-0007
 *   (pre-push hook) --prepush      for every ticket whose file says IN_PROGRESS, offer to update it;
 *                                  commits the update and stops the push so it can be pushed with it
 */

const DIR = path.resolve("ticket-updates");
const LABEL: Record<DevStatus, string> = { READY_FOR_TEST: "Ready for testing", IN_PROGRESS: "In progress", WONT_FIX: "Won't fix" };
const ORDER: DevStatus[] = ["READY_FOR_TEST", "IN_PROGRESS", "WONT_FIX"];

// ---------------------------------------------------------------- line input that also works with piped stdin
const queue: string[] = [];
const waiters: ((s: string | null) => void)[] = [];
let closed = false;
const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on("line", (l) => (waiters.length ? waiters.shift()!(l) : queue.push(l)));
rl.on("close", () => {
  closed = true;
  while (waiters.length) waiters.shift()!(null);
});
async function ask(q: string): Promise<string> {
  process.stdout.write(q);
  const line = queue.length ? queue.shift()! : closed ? null : await new Promise<string | null>((r) => waiters.push(r));
  if (line === null) throw new Error("No more input.");
  return line.trim();
}

function git(...args: string[]): string {
  try {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

function ref(n: number): string {
  return `T-${String(n).padStart(4, "0")}`;
}

async function readTicket(file: string): Promise<{ raw: string; entries: TicketUpdateEntry[] }> {
  const raw = await fs.readFile(file, "utf8").catch(() => "");
  const r = parseUpdateFile(raw);
  if (!r.ok) throw new Error(`${path.basename(file)} has an error; fix it first: ${r.error}`);
  return { raw, entries: r.entries };
}

const short = (s: string) => (s.length > 60 ? `${s.slice(0, 57)}…` : s);

/** Prompts for one entry; returns null if the user cancels. */
async function promptEntry(name: string, entries: TicketUpdateEntry[], defaultRef: string): Promise<TicketUpdateEntry | null> {
  const st = fileState(entries);
  console.log(`\n${name} — current status in file: ${st.status ? LABEL[st.status] : "none yet"} · ${st.hours} h logged so far`);
  let draft: { status: DevStatus; rootCause: string; fix: string; hours: string; reference: string; comment: string } = {
    status: "READY_FOR_TEST",
    rootCause: st.rootCause,
    fix: st.fix,
    hours: "",
    reference: defaultRef,
    comment: "",
  };
  for (;;) {
    console.log("Status:");
    ORDER.forEach((s, i) => console.log(`  ${i + 1}) ${DEV_STATUS_HELP[s]}`));
    const def = ORDER.indexOf(draft.status) + 1;
    const pick = await ask(`Choose 1-${ORDER.length} [${def}]: `);
    const idx = pick === "" ? def - 1 : Number(pick) - 1;
    if (!Number.isInteger(idx) || !ORDER[idx]) {
      console.log("  Enter 1, 2 or 3.");
      continue;
    }
    draft.status = ORDER[idx]!;
    const keep = (label: string, cur: string) => ask(cur ? `${label} [Enter keeps "${short(cur)}"]: ` : `${label}: `).then((v) => v || cur);
    if (draft.status !== "WONT_FIX") {
      draft.rootCause = await keep("Root cause", draft.rootCause);
      draft.fix = await keep("Fix / what changed (the Admin tests this)", draft.fix);
    }
    for (;;) {
      const h = await ask(`Hours worked for this update, e.g. 2.5 or 30${draft.hours ? ` [${draft.hours}]` : " (blank for none)"}: `);
      const v = h || draft.hours;
      if (v === "" || (HOURS_RE.test(v) && Number(v) > 0)) {
        draft.hours = v;
        break;
      }
      console.log("  Enter a positive number such as 1.5, or leave blank.");
    }
    if (draft.status === "READY_FOR_TEST") draft.reference = await keep("Fix reference (commit / PR)", draft.reference);
    draft.comment = await keep(draft.status === "WONT_FIX" ? "Why it won't be fixed (required)" : "Comment to the Admin (optional)", draft.comment);

    const entry: TicketUpdateEntry = {
      status: draft.status,
      ...(draft.status !== "WONT_FIX" && draft.rootCause !== st.rootCause ? { rootCause: draft.rootCause } : {}),
      ...(draft.status !== "WONT_FIX" && draft.fix !== st.fix ? { fix: draft.fix } : {}),
      ...(draft.hours ? { hours: draft.hours } : {}),
      ...(draft.status === "READY_FOR_TEST" && draft.reference ? { reference: draft.reference } : {}),
      ...(draft.comment ? { comment: draft.comment } : {}),
    };
    const problems = checkNewEntry(entries, entry);
    if (problems.length) {
      console.log(`\n  Not saved:\n${problems.map((p) => `   - ${p}`).join("\n")}\n  Let's try again (Enter keeps what you typed).`);
      continue;
    }
    console.log(`\nThis will be added to ticket-updates/${name}.yaml:\n${entryYaml(entry, "").replace(/^/gm, "    ")}`);
    const ok = (await ask("Save it? [Y/n/e(dit)]: ")).toLowerCase();
    if (ok === "e" || ok === "edit") continue;
    return ok === "" || ok === "y" || ok === "yes" ? entry : null;
  }
}

async function save(file: string, raw: string, entry: TicketUpdateEntry): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, raw + entryYaml(entry, raw));
}

// ---------------------------------------------------------------- npm run ticket [-- number]
async function single(arg: string | undefined): Promise<number> {
  let n = Number((arg ?? "").replace(/^T-?/i, ""));
  while (!Number.isInteger(n) || n <= 0) {
    const files = (await fs.readdir(DIR).catch(() => [] as string[])).filter((f) => FILE_RE.test(f)).sort();
    if (files.length) console.log(`Existing ticket files: ${files.join(", ")}`);
    n = Number((await ask("Ticket number (from the email, e.g. 7 or T-0007): ")).replace(/^T-?/i, ""));
  }
  const name = ref(n);
  const file = path.join(DIR, `${name}.yaml`);
  const { raw, entries } = await readTicket(file);
  const entry = await promptEntry(name, entries, git("rev-parse", "--short", "HEAD"));
  if (!entry) {
    console.log("Nothing saved.");
    return 0;
  }
  await save(file, raw, entry);
  console.log(`Saved. Commit ticket-updates/${name}.yaml with your fix and push; it is applied when the app restarts after the deploy.`);
  return 0;
}

// ---------------------------------------------------------------- pre-push hook
async function prepush(interactive: boolean): Promise<number> {
  const files = (await fs.readdir(DIR).catch(() => [] as string[])).filter((f) => FILE_RE.test(f)).sort();
  const head = git("rev-parse", "HEAD");
  const pending: { name: string; file: string; raw: string; entries: TicketUpdateEntry[] }[] = [];
  for (const f of files) {
    const file = path.join(DIR, f);
    const { raw, entries } = await readTicket(file);
    if (fileState(entries).status !== "IN_PROGRESS") continue;
    // Already updated in the commit being pushed (e.g. "still in progress" chosen a moment ago): don't ask again.
    const last = git("log", "-1", "--format=%H", "--", path.posix.join("ticket-updates", f));
    if (head && last === head) continue;
    pending.push({ name: f.replace(/\.ya?ml$/i, ""), file, raw, entries });
  }
  if (pending.length === 0) return 0;

  if (!interactive) {
    console.log(`[ticket] Still IN_PROGRESS: ${pending.map((p) => p.name).join(", ")}. Update with "npm run ticket" if this push contains the fix.`);
    return 0;
  }

  console.log(`\nThese tickets are still In progress: ${pending.map((p) => p.name).join(", ")}`);
  console.log("If this push contains a fix, update the ticket now (status, root cause, fix, hours).");
  const ref = git("rev-parse", "--short", "HEAD");
  const saved: string[] = [];
  for (const p of pending) {
    let choice = "";
    while (!["u", "s", "a"].includes(choice)) {
      choice = ((await ask(`\n${p.name}: [u]pdate now, [s]kip (leave In progress), or [a]bort the push? [u]: `)) || "u").toLowerCase()[0] ?? "u";
    }
    if (choice === "a") {
      console.log("Push aborted. Nothing was changed.");
      return 1;
    }
    if (choice === "s") continue;
    const entry = await promptEntry(p.name, p.entries, ref);
    if (!entry) continue;
    await save(p.file, p.raw, entry);
    saved.push(`${p.name} → ${entry.status}`);
    execFileSync("git", ["add", "--", path.posix.join("ticket-updates", path.basename(p.file))], { stdio: "inherit" });
  }
  if (saved.length === 0) return 0;
  execFileSync("git", ["commit", "--no-verify", "-q", "-m", `Ticket update: ${saved.join(", ")}`, "--", ...pending.map((p) => path.posix.join("ticket-updates", path.basename(p.file)))], { stdio: "inherit" });
  console.log(`\nCommitted the ticket update (${saved.join(", ")}).`);
  console.log("Git has already decided what this push contains, so it is stopped here. Run git push again to send the fix together with the ticket update.\n");
  return 1;
}

// ---------------------------------------------------------------- main
const args = process.argv.slice(2);
let code = 0;
try {
  code = args.includes("--prepush") ? await prepush(!args.includes("--no-input")) : await single(args.find((a) => !a.startsWith("--")));
} catch (e) {
  console.error(`[ticket] ${(e as Error).message}`);
  code = args.includes("--prepush") && (e as Error).message === "No more input." ? 0 : 1;
}
rl.close();
process.exit(code);
