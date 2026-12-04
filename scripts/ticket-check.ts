import { promises as fs } from "node:fs";
import path from "node:path";
import { FILE_RE, fileState, parseUpdateFile } from "../src/server/domain/ticketUpdates";

// Usage: npm run ticket:check   — validates ticket-updates/T-nnnn.yaml before you push.
const dir = path.resolve("ticket-updates");
const names = (await fs.readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith(".yaml") || n.endsWith(".yml"));
let bad = 0;
for (const n of names.sort()) {
  if (!FILE_RE.test(n)) {
    console.error(`✗ ${n}: name it after the ticket, e.g. T-0001.yaml`);
    bad++;
    continue;
  }
  const r = parseUpdateFile(await fs.readFile(path.join(dir, n), "utf8"));
  if (!r.ok) {
    console.error(`✗ ${n}: ${r.error}`);
    bad++;
    continue;
  }
  const st = fileState(r.entries);
  console.log(`✓ ${n}: ${r.entries.length} ${r.entries.length === 1 ? "entry" : "entries"}, status ${st.status ?? "(none set)"}, ${st.hours} h`);
}
if (names.length === 0) console.log("No ticket update files.");
process.exit(bad ? 1 : 0);
