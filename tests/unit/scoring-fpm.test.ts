import { beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { parsePolicy, readPolicyFile } from "@/server/policy/load";
import type { Policy } from "@/server/policy/schema";
import { eligibilityAndPayment, scoreSubmission } from "@/server/scoring/engine";
import { emptyContent, type FacultySnapshot, type TeachingRow } from "@/server/domain/schemas";
import { applyParameterEdits } from "@/server/services/policies";
import { editableParameters } from "@/lib/policyParams";

/** Policy 2025-26.vUAT — FPM teaching paid at a rate per FPM point instead of T points (owner, 2026-11-29). */

let vUAT: Policy;
let v2: Policy;
const period = { startDate: "2025-04-01", endDate: "2026-03-31" };
const faculty: FacultySnapshot = {
  displayName: "Test",
  email: "t@example.edu",
  designationKey: "ASSISTANT_PROFESSOR",
  facultyCategory: "STANDARD",
  dateOfJoining: "2018-06-01",
  dateOfExit: null,
  researchStatus: "RESEARCH_ACTIVE",
};
const row = (over: Partial<TeachingRow>): TeachingRow => ({ id: "t1", courseName: "Course", courseType: "", sections: "", students: "", feedback: "", hours: {}, notes: "", ...over });
const edit = (edits: Record<string, string>): Policy => {
  const r = applyParameterEdits(vUAT, edits);
  expect(r.errors).toEqual([]);
  return parsePolicy(r.raw);
};
const score = (rows: TeachingRow[], p: Policy = vUAT) => scoreSubmission({ content: { ...emptyContent(), teaching: rows }, policy: p, faculty, period });

beforeAll(async () => {
  vUAT = await readPolicyFile(path.resolve("config/policy/2025-26.vUAT.yaml"));
  v2 = await readPolicyFile(path.resolve("config/policy/2025-26.v2.yaml"));
});

describe("FPM teaching (vUAT)", () => {
  it("FPM hours earn no T points; other non-CLD hours still do", () => {
    const s = score([row({ courseType: "CORE", hours: { pgpm: "20", glpss: "10", fpm: "5", cld: "8" } })]);
    expect(s.totals.T).toBe("30");
    expect(s.teachingInfo.hoursForPoints).toBe("30");
    expect(s.teachingInfo.separatePayments).toEqual([{ column: "fpm", label: "FPM", hours: "5", points: "5", ratePerPoint: "10000", amount: "50000" }]);
    expect(s.lines[0]?.explanation).toMatch(/FPM: 5 h × 1 = 5 FPM point\(s\) × ₹10000 paid separately/);
  });

  it("FPM points use the row's points-per-hour rate and add up across rows", () => {
    const s = score([
      row({ id: "a", courseType: "LARGE_ELECTIVE", sections: "1", students: "120", hours: { fpm: "4" } }),
      row({ id: "b", courseType: "CORE", hours: { fpm: "3" } }),
    ]);
    expect(s.totals.T).toBe("0");
    expect(s.teachingInfo.separatePayments?.[0]).toMatchObject({ hours: "7", points: "8", amount: "80000" });
  });

  it("no FPM hours → no separate payment", () => {
    expect(score([row({ hours: { pgpm: "10" } })]).teachingInfo.separatePayments).toEqual([]);
  });

  it("FPM payable is added outside the RTS minimum, even when points payable is zero", () => {
    const s = score([row({ hours: { pgpm: "50", fpm: "2" } })]);
    const e = eligibilityAndPayment(s.totals, vUAT, faculty, period, s.teachingInfo.separatePayments);
    expect(e.pointsPayable).toBe("0");
    expect(e.payment).toBe("0");
    expect(e.separateTotal).toBe("20000");
    expect(e.totalPayment).toBe("20000");
    expect(e.explanation.some((x) => x.includes("outside the RTS minimum"))).toBe(true);
  });

  it("total payable = points payment + FPM payable", () => {
    const s = score([row({ hours: { pgpm: "250", fpm: "1" } })]);
    const e = eligibilityAndPayment(s.totals, vUAT, faculty, period, s.teachingInfo.separatePayments);
    // P = 250 − 200 = 50, R = 0 → 50 × ₹6,000 = ₹3,00,000; FPM 1 × ₹10,000.
    expect(e.payment).toBe("300000");
    expect(e.totalPayment).toBe("310000");
  });

  it("fractional FPM amounts round like the payment (ceiling to the rupee)", () => {
    const edited = edit({ "teaching.ratePaidColumns.0.ratePerPoint": "333.33" });
    const s = score([row({ hours: { fpm: "1.5" } })], edited);
    const e = eligibilityAndPayment(s.totals, edited, faculty, period, s.teachingInfo.separatePayments);
    expect(s.teachingInfo.separatePayments?.[0]?.amount).toBe("499.995");
    expect(e.separateTotal).toBe("500");
  });

  it("v2 is unchanged: FPM still counts for T points and nothing is paid separately", () => {
    const s = score([row({ hours: { pgpm: "20", fpm: "5" } })], v2);
    expect(s.totals.T).toBe("25");
    expect(s.teachingInfo.separatePayments).toEqual([]);
    const e = eligibilityAndPayment(s.totals, v2, faculty, period, s.teachingInfo.separatePayments);
    expect(e.totalPayment).toBe(e.payment);
  });

  it("older snapshots without separatePayments still compute a payment", () => {
    const e = eligibilityAndPayment({ R: "0", T: "210", S: "0" }, vUAT, faculty, period, undefined);
    expect(e.separatePayments).toEqual([]);
    expect(e.totalPayment).toBe(e.payment);
  });
});

describe("FPM rate configuration", () => {
  it("the rate per FPM point is an Admin-editable policy value; the T-points toggle is not offered for FPM", () => {
    const params = editableParameters(vUAT);
    const rate = params.find((p) => p.id === "teaching.ratePaidColumns.0.ratePerPoint");
    expect(rate?.value).toBe("10000");
    expect(params.some((p) => p.id === "teaching.pointsConversion.excludedColumns#fpm")).toBe(false);
    expect(params.some((p) => p.id === "teaching.pointsConversion.excludedColumns#pgpm")).toBe(true);
  });

  it("editing the rate creates a new version with the new rate", () => {
    const policy = edit({ "teaching.ratePaidColumns.0.ratePerPoint": "12000" });
    expect(score([row({ hours: { fpm: "2" } })], policy).teachingInfo.separatePayments?.[0]?.amount).toBe("24000");
  });

  it("a rate-paid column must be excluded from T points and must exist", () => {
    const raw = JSON.parse(JSON.stringify(vUAT)) as Policy;
    raw.teaching.pointsConversion.excludedColumns = ["cld"];
    expect(() => parsePolicy(raw)).toThrow(/cannot also count for T points/);
    const raw2 = JSON.parse(JSON.stringify(vUAT)) as Policy;
    raw2.teaching.ratePaidColumns = [{ column: "nope", ratePerPoint: "1", signoff: "CONFIRMED" }];
    expect(() => parsePolicy(raw2)).toThrow(/not defined/);
  });
});

describe("FPM and the teaching cap (vUAT)", () => {
  it("FPM hours do not count towards the teaching cap by default", () => {
    expect(score([row({ hours: { pgpm: "100", fpm: "50" } })]).teachingInfo.hoursCountedForCap).toBe("100");
  });
  it("Admin can make FPM count towards the cap again via the policy editor", () => {
    const params = editableParameters(vUAT);
    expect(params.find((p) => p.id === "teaching.capExcludedColumns#fpm")?.value).toBe("false");
    const p = edit({ "teaching.capExcludedColumns#fpm": "true" });
    expect(score([row({ hours: { pgpm: "100", fpm: "50" } })], p).teachingInfo.hoursCountedForCap).toBe("150");
  });
  it("approved FPM points override the submitted ones in the payable", async () => {
    const { approvedSeparatePayments, submittedSeparatePoints } = await import("@/server/scoring/engine");
    const s = score([row({ hours: { fpm: "6" } })]);
    expect(submittedSeparatePoints(s)).toEqual({ fpm: "6" });
    expect(approvedSeparatePayments(s, { fpm: "4.5" })[0]).toMatchObject({ points: "4.5", amount: "45000" });
    expect(approvedSeparatePayments(s, undefined)[0]).toMatchObject({ points: "6", amount: "60000" });
  });
});
