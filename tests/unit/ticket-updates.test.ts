import { describe, expect, it } from "vitest";
import { checkNewEntry, entryYaml, fileState, parseUpdateFile } from "@/server/domain/ticketUpdates";

describe("ticket update files", () => {
  it("accepts any positive number of hours, including more than 24", () => {
    const r = parseUpdateFile("- hours: 30\n- hours: 120.5\n");
    expect(r.ok).toBe(true);
    if (r.ok) expect(fileState(r.entries).hours).toBe(150.5);
    expect(parseUpdateFile("- hours: 0\n").ok).toBe(false);
    expect(parseUpdateFile("- hours: -1\n").ok).toBe(false);
    expect(parseUpdateFile("- hours: 1.234\n").ok).toBe(false);
  });

  it("tracks the latest status, root cause and fix across entries", () => {
    const r = parseUpdateFile("- status: IN_PROGRESS\n  rootCause: A\n- fix: F\n- status: READY_FOR_TEST\n  rootCause: B\n");
    expect(r.ok && fileState(r.entries)).toMatchObject({ status: "READY_FOR_TEST", rootCause: "B", fix: "F" });
  });

  it("checks a new entry against what the file already holds", () => {
    expect(checkNewEntry([], { status: "READY_FOR_TEST", hours: "2" })).toContain("Ready for testing needs a fix description.");
    expect(checkNewEntry([], { status: "READY_FOR_TEST", fix: "F" })).toContain("Ready for testing needs hours logged.");
    expect(checkNewEntry([{ hours: "1" }], { status: "READY_FOR_TEST", fix: "F" })).toEqual([]);
    expect(checkNewEntry([], { status: "WONT_FIX" })).toContain("Won't fix needs a comment explaining why.");
    expect(checkNewEntry([], {})).toContain("The entry changes nothing.");
  });

  it("appends a new entry without touching existing text, and the result still parses", () => {
    const existing = "# my notes\n- status: IN_PROGRESS\n  hours: 2\n";
    const out = existing + entryYaml({ status: "READY_FOR_TEST", fix: "F: with colon", hours: "30" }, existing);
    expect(out.startsWith(existing)).toBe(true);
    const r = parseUpdateFile(out);
    expect(r.ok && r.entries).toEqual([
      { status: "IN_PROGRESS", hours: "2" },
      { status: "READY_FOR_TEST", fix: "F: with colon", hours: "30" },
    ]);
    expect(parseUpdateFile(entryYaml({ comment: "first" }, "")).ok).toBe(true);
  });
});
