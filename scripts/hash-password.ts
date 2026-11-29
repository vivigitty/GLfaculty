import bcrypt from "bcryptjs";

// Usage: npm run hash-password -- "password" [admin|research]
const pw = process.argv[2];
const role = (process.argv[3] ?? "admin").toLowerCase();
if (!pw || pw.length < 12 || (role !== "admin" && role !== "research")) {
  console.error('Usage: npm run hash-password -- "a-strong-password-of-12+-chars" [admin|research]');
  process.exit(1);
}
const hash = await bcrypt.hash(pw, 12);
const name = role === "research" ? "RESEARCH_LOGIN_PASSWORD_HASH" : "ADMIN_LOGIN_PASSWORD_HASH";
// $ signs must be escaped in .env files read by Next.js (dotenv-expand). Copy the whole line, backslashes included.
console.log(`${name}=${hash.replace(/\$/g, "\\$")}`);
