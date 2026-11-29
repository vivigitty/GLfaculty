import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import bcrypt from "bcryptjs";
import type { AuditEvent, ScoreSnapshot, Submission } from "@/server/domain/schemas";

/**
 * Research team verification step: on submission the Research (R) lines go to the Research team;
 * the Admin can work on Teaching and Service meanwhile, but cannot act on R or approve until the
 * Research team sends its verification. The Admin then verifies all three categories as usual.
 */

let dir: string;
const ADMIN = { role: "ADMIN" as const, ref: "admin" };
const RESEARCH = { role: "RESEARCH" as const, ref: "research" };

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "rts-research-"));
  process.env.DATA_DIR = dir;
  process.env.EMAIL_PROVIDER = "outbox";
  process.env.ADMIN_LOGIN_USERNAME = "admin";
  process.env.ADMIN_LOGIN_PASSWORD_HASH = await bcrypt.hash("admin pass phrase", 4);
  process.env.RESEARCH_LOGIN_USERNAME = "research";
  process.env.RESEARCH_LOGIN_PASSWORD_HASH = await bcrypt.hash("research pass phrase", 4);
  process.env.RESEARCH_NOTIFY_EMAIL = "research-office@example.edu";
  const { db } = await import("@/server/db");
  const { seed } = await import("@/server/maintenance");
  await seed(db(), () => undefined);
});
afterAll(async () => {
  await fs.rm(dir, { recursive: true, force: true });
  delete process.env.RESEARCH_NOTIFY_EMAIL;
});

async function mods() {
  return {
    ...(await import("@/server/db")),
    fac: await import("@/server/services/faculty"),
    subs: await import("@/server/services/submissions"),
    research: await import("@/server/services/research"),
    stage: await import("@/server/domain/research"),
    email: await import("@/server/services/email"),
    auth: await import("@/server/auth/core"),
    rl: await import("@/server/auth/rateLimit"),
  };
}

type Vals = Record<string, string | boolean | null>;
const content = (withResearch = true) => ({
  teaching: [{ id: "c1", courseName: "Analytics", courseType: "CORE", sections: "2", students: "120", feedback: "", hours: { pgpm: "100" }, notes: "" }],
  research: withResearch
    ? [
        // International case 30 + grant share ₹2,00,000 → 5: R = 35.
        { id: "r1", sectionKey: "CASE", values: <Vals>{ title: "A case", caseType: "INTERNATIONAL", repository: "The Case Centre", publicationDate: null, referenceNumber: null } },
        { id: "r2", sectionKey: "GRANT", values: <Vals>{ title: "Grant", grantType: "EXTERNAL_RESEARCH", sponsor: "DST", totalAmount: "600000", participatingFaculty: "3", sanctionDate: null, reference: null } },
      ]
    : [],
  service: { roles: { AREA_CHAIR: { quantity: "1", description: "" } }, disclosures: {} },
  facultyNotes: "",
});

async function submitted(emailAddr: string, withResearch = true): Promise<Submission> {
  const { fac, subs } = await mods();
  const f = await fac.createFaculty({ displayName: `Prof ${emailAddr}`, email: emailAddr, designationKey: "ASSISTANT_PROFESSOR", dateOfJoining: "2019-01-01", researchStatus: "RESEARCH_ACTIVE", employeeId: "", dateOfExit: "", active: true }, ADMIN);
  const { faculty } = await fac.issueAccessCode(f.id, ADMIN);
  const actor = { role: "FACULTY" as const, ref: faculty.id };
  const d = await subs.startSubmission(faculty, "AY2025-26", actor);
  return subs.submit(faculty, d.id, d._rev, content(withResearch), { declarationAccepted: true }, actor);
}

describe("research login", () => {
  it("uses its own configured username and password hash, separate from Admin", async () => {
    const { auth, rl } = await mods();
    rl.resetRateLimits();
    expect((await auth.loginResearch("research", "admin pass phrase", "2.2.2.1")).ok).toBe(false);
    expect((await auth.loginResearch("admin", "research pass phrase", "2.2.2.2")).ok).toBe(false);
    expect((await auth.loginAdmin("research", "research pass phrase", "2.2.2.3")).ok).toBe(false);
    const ok = await auth.loginResearch("research", "research pass phrase", "2.2.2.4");
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(ok.session.role).toBe("RESEARCH");
    const resolved = await auth.resolveSession(ok.token);
    // A Research session is never an Admin session (getAuthFor checks the role per cookie).
    expect(resolved?.session.role).toBe("RESEARCH");
    expect(resolved?.faculty).toBeNull();
  });

  it("is rate-limited", async () => {
    const { auth, rl } = await mods();
    rl.resetRateLimits();
    for (let i = 0; i < 10; i++) await auth.loginResearch("research", "wrong", "2.2.2.9");
    const r = await auth.loginResearch("research", "research pass phrase", "2.2.2.9");
    expect(r.ok).toBe(false);
    rl.resetRateLimits();
  });
});

describe("research verification workflow", () => {
  it("routes R to the Research team, then to the Admin with the recommendation applied", async () => {
    const { subs, research, stage, email, db, C } = await mods();
    const sub = await submitted("rflow@example.edu");
    expect(sub.status).toBe("SUBMITTED");
    expect(sub.researchReview?.status).toBe("PENDING");
    expect(stage.reviewStage(sub)).toBe("PENDING_RESEARCH");
    expect(sub.researchReview?.recommendedR).toBe("35");
    expect((await subs.listSubmissions({ status: "PENDING_RESEARCH" })).map((s) => s.id)).toContain(sub.id);
    expect((await research.researchQueue({ stage: "PENDING" })).map((s) => s.id)).toContain(sub.id);
    // The Research team is notified.
    expect((await email.attemptsFor(sub.id)).map((a) => a.purpose)).toContain("RESEARCH_NOTICE");

    // Admin can work on Teaching and Service, but not on R, and cannot approve.
    const t = await subs.bulkSetLineStatus(sub.id, sub._rev, sub.submittedScore!.lines.filter((l) => l.category !== "R").map((l) => l.lineId), "VERIFIED", ADMIN);
    expect(t.status).toBe("UNDER_REVIEW");
    expect(stage.reviewStage(t)).toBe("PENDING_RESEARCH");
    await expect(subs.setLineReview(sub.id, t._rev, "R:r1", { status: "VERIFIED", note: "", approvedPoints: null, reason: "" }, ADMIN)).rejects.toThrow(/Research team/);
    await expect(subs.bulkSetLineStatus(sub.id, t._rev, ["R:r1"], "VERIFIED", ADMIN)).rejects.toThrow(/Research team/);
    await expect(subs.adjustApprovedCategory(sub.id, t._rev, "R", "10", "too high", ADMIN)).rejects.toThrow(/Research team/);
    await expect(subs.approve(sub.id, t._rev, "", ADMIN)).rejects.toThrow(/Research team/);
    // Admin cannot send it back while it is still pending.
    await expect(research.returnToResearch(sub.id, t._rev, "Please recheck", ADMIN)).rejects.toThrow(/completed/);

    // Research team: only R lines exist in its review.
    await expect(research.researchSetLineReview(sub.id, t._rev, "T:c1", { status: "VERIFIED", note: "", approvedPoints: null, reason: "" }, RESEARCH)).rejects.toThrow(/not found/);
    await expect(research.researchBulkSetLineStatus(sub.id, t._rev, ["S:AREA_CHAIR"], "VERIFIED", RESEARCH)).rejects.toThrow(/no longer exist/);
    // Recommends different points for the grant (reason required) — recommended R is recomputed.
    await expect(research.researchSetLineReview(sub.id, t._rev, "R:r2", { status: "VERIFIED", note: "", approvedPoints: "0", reason: "" }, RESEARCH)).rejects.toThrow(/reason/i);
    const r1 = await research.researchSetLineReview(sub.id, t._rev, "R:r2", { status: "VERIFIED", note: "Sanction letter missing", approvedPoints: "0", reason: "Grant not evidenced" }, RESEARCH);
    expect(r1.researchReview?.recommendedR).toBe("30");
    // Admin's values are untouched until the Research team sends its verification.
    expect(r1.approvedPoints?.R).toBe("35");
    expect(r1.lineReviews["R:r2"]).toBeUndefined();
    // Cannot send with an unverified line.
    await expect(research.completeResearchReview(sub.id, r1._rev, "", RESEARCH)).rejects.toThrow(/not verified/);
    const r2 = await research.researchBulkSetLineStatus(sub.id, r1._rev, ["R:r1", "R:r2"], "VERIFIED", RESEARCH);
    expect(stage.researchUnverified(r2)).toHaveLength(0);
    const done = await research.completeResearchReview(sub.id, r2._rev, "Grant needs the sanction letter", RESEARCH);

    expect(done.researchReview?.status).toBe("COMPLETED");
    expect(stage.reviewStage(done)).toBe("UNDER_REVIEW");
    // Recommendation applied to the Admin's approved R; submitted values untouched; T/S untouched.
    expect(done.submittedPoints).toEqual(sub.submittedPoints);
    expect(done.approvedPoints).toEqual({ ...sub.submittedPoints!, R: "30" });
    expect(done.lineReviews["R:r2"]).toMatchObject({ status: "UNVERIFIED", approvedPoints: "0", reason: "Research team: Grant not evidenced", note: "Research team: Sanction letter missing" });
    expect(done.lineReviews["R:r1"]?.status).toBe("UNVERIFIED");
    expect(done.lineReviews["T:c1"]?.status).toBe("VERIFIED");
    // The Research team can no longer change it.
    await expect(research.researchSetLineReview(sub.id, done._rev, "R:r1", { status: "DISPUTED", note: "", approvedPoints: null, reason: "" }, RESEARCH)).rejects.toThrow(/not waiting/);

    // Admin verifies all three categories as usual; R lines need the Admin's own verification.
    expect(subs.unverifiedLines(done).map((l) => l.lineId).sort()).toEqual(["R:r1", "R:r2"]);
    await expect(subs.approve(sub.id, done._rev, "", ADMIN)).rejects.toThrow(/not verified/);

    // Admin can send it back; approval waits again; the Research team keeps its previous reviews.
    const back = await research.returnToResearch(sub.id, done._rev, "Please recheck the grant share", ADMIN);
    expect(back.researchReview).toMatchObject({ status: "PENDING", returnedReason: "Please recheck the grant share" });
    expect(back.researchReview?.lineReviews["R:r2"]?.approvedPoints).toBe("0");
    await expect(subs.approve(sub.id, back._rev, "", ADMIN)).rejects.toThrow(/Research team/);
    const again = await research.completeResearchReview(sub.id, back._rev, "Rechecked", RESEARCH);

    const v = await subs.bulkSetLineStatus(sub.id, again._rev, again.submittedScore!.lines.map((l) => l.lineId), "VERIFIED", ADMIN);
    const approved = await subs.approve(sub.id, v._rev, "OK", ADMIN);
    expect(approved.status).toBe("APPROVED");
    expect(approved.approvedPoints?.R).toBe("30");

    const actions = (await db().list<AuditEvent>(C.audit, (e) => e.entityId === sub.id)).map((e) => `${e.actorRole}:${e.action}`);
    expect(actions).toEqual(expect.arrayContaining(["RESEARCH:RESEARCH_LINE_POINTS_RECOMMENDED", "RESEARCH:RESEARCH_REVIEW_COMPLETED", "ADMIN:RESEARCH_REVIEW_RETURNED", "ADMIN:SUBMISSION_APPROVED"]));
  });

  it("a recommended R total that differs from submitted needs a remark, which becomes the Admin's R remark", async () => {
    const { research, subs } = await mods();
    const sub = await submitted("rremark@example.edu");
    await expect(research.researchAdjustR(sub.id, sub._rev, "20", "", RESEARCH)).rejects.toThrow(/reason/i);
    const adj = await research.researchAdjustR(sub.id, sub._rev, "20", "Case not in a listed repository", RESEARCH);
    expect(adj.researchReview?.recommendedR).toBe("20");
    const v = await research.researchBulkSetLineStatus(sub.id, adj._rev, ["R:r1", "R:r2"], "VERIFIED", RESEARCH);
    const done = await research.completeResearchReview(sub.id, v._rev, "", RESEARCH);
    expect(done.approvedPoints?.R).toBe("20");
    expect(done.categoryRemarks?.R).toBe("Research team: Case not in a listed repository");
    // The Admin can still change approved R afterwards.
    const a = await subs.adjustApprovedCategory(sub.id, done._rev, "R", "25", "Admin decision", ADMIN);
    expect(a.approvedPoints?.R).toBe("25");
  });

  it("submissions without Research lines skip the Research team", async () => {
    const { research, stage } = await mods();
    const sub = await submitted("rnone@example.edu", false);
    expect(sub.researchReview?.status).toBe("NOT_REQUIRED");
    expect(stage.reviewStage(sub)).toBe("SUBMITTED");
    expect(await research.researchSubmission(sub.id)).toBeNull();
    expect((await research.researchQueue()).map((s) => s.id)).not.toContain(sub.id);
  });

  it("clarification and resubmission send the Research lines to the Research team again", async () => {
    const { research, subs, db, C } = await mods();
    const sub = await submitted("rclar@example.edu");
    const v = await research.researchBulkSetLineStatus(sub.id, sub._rev, ["R:r1", "R:r2"], "VERIFIED", RESEARCH);
    const done = await research.completeResearchReview(sub.id, v._rev, "", RESEARCH);
    const c = await subs.requestClarification(sub.id, done._rev, "Please attach the grant reference", ADMIN);
    // While with the faculty member, the Research team cannot act.
    expect(c.status).toBe("NEEDS_CLARIFICATION");
    const faculty = await db().require<import("@/server/domain/schemas").Faculty>(C.faculty, sub.facultyId);
    const re = await subs.submit(faculty, sub.id, c._rev, content(), { declarationAccepted: true }, { role: "FACULTY", ref: faculty.id });
    expect(re.researchReview).toMatchObject({ status: "PENDING", cycle: 2, lineReviews: {} });
  });

  it("records from before the Research step are not blocked", async () => {
    const { subs, stage, db, C } = await mods();
    const sub = await submitted("rlegacy@example.edu");
    // Simulate a record created before this feature: no researchReview at all.
    const legacy = await db().transact(async (tx) => {
      const cur = await tx.require<Submission>(C.submissions, sub.id);
      const { researchReview: _drop, ...rest } = cur;
      return tx.update<Submission>(C.submissions, rest);
    });
    expect(stage.researchPending(legacy)).toBe(false);
    const v = await subs.bulkSetLineStatus(sub.id, legacy._rev, legacy.submittedScore!.lines.map((l) => l.lineId), "VERIFIED", ADMIN);
    expect((await subs.approve(sub.id, v._rev, "", ADMIN)).status).toBe("APPROVED");
  });
});

describe("recompute keeps the Research review consistent", () => {
  const snap = (lines: [string, string][]): ScoreSnapshot => ({
    policyVersion: "x",
    calculatedAt: new Date().toISOString(),
    lines: lines.map(([lineId, points]) => ({ lineId, category: lineId[0] as "R", section: "", label: "", detail: "", basePoints: points, multiplier: "1", points, compensationEligible: true, reviewRequired: false, explanation: "" })),
    totals: { R: "0", T: "0", S: "0" },
    teachingInfo: { totalHours: "0", cldHours: "0", hoursForPoints: "0", capHours: "0", hoursCountedForCap: "0", contractualLoadHours: "0", cldCompensation: null },
    warnings: [],
  });
  const now = new Date().toISOString();
  const verified = { status: "VERIFIED" as const, note: "", approvedPoints: null, reason: "", updatedAt: now };
  const prev = { status: "COMPLETED" as const, lineReviews: { "R:a": verified, "R:b": verified }, recommendedR: "40", remark: "x", note: "", returnedReason: "", cycle: 1, completedAt: now, updatedAt: now };

  it("stays completed when no Research line changed, otherwise goes back to the Research team", async () => {
    const { recomputedResearchReview } = await import("@/server/services/recompute");
    const before = snap([["R:a", "30"], ["R:b", "10"], ["T:c", "5"]]);
    const same = recomputedResearchReview(prev, before, snap([["R:a", "30"], ["R:b", "10"], ["T:c", "9"]]), now);
    expect(same).toMatchObject({ status: "COMPLETED", recommendedR: "40", remark: "" });
    const changed = recomputedResearchReview(prev, before, snap([["R:a", "30"], ["R:b", "5"]]), now);
    expect(changed?.status).toBe("PENDING");
    expect(Object.keys(changed!.lineReviews)).toEqual(["R:a"]);
    expect(changed?.recommendedR).toBe("35");
    expect(recomputedResearchReview(prev, before, snap([["T:c", "5"]]), now)?.status).toBe("NOT_REQUIRED");
    expect(recomputedResearchReview(undefined, before, before, now)).toBeUndefined();
  });
});
