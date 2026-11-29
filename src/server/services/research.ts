import Decimal from "decimal.js";
import { C, db } from "../db";
import type { ResearchReview, Submission } from "../domain/schemas";
import type { Actor } from "../audit";
import {
  REVIEWABLE_STATUSES,
  adminReviewsFromResearch,
  researchLinesOf,
  researchPending,
  researchUnverified,
} from "../domain/research";
import { UserError, nowIso, reasonRequired } from "./common";
import { applyBulkStatus, applyLineReview, mutateSubmission, type LineReviewInput } from "./submissions";

/**
 * Research team verification of the Research (R) lines. It mirrors the Admin review for that subset:
 * verify each line (singly or in bulk), override a line's points or the R total with a reason, then
 * send the recommendation to the Admin, who verifies all three categories as usual.
 */

const RESEARCH_STAGE_ALLOWED = REVIEWABLE_STATUSES;

function pendingReview(cur: Submission): ResearchReview {
  if (!cur.researchReview || cur.researchReview.status !== "PENDING") {
    throw new UserError("This submission is not waiting for Research team verification.");
  }
  return cur.researchReview;
}

export type ResearchQueueFilter = { academicYearId?: string; stage?: "PENDING" | "COMPLETED" | "" };

/** Submissions that have (or had) Research lines for the Research team. Drafts and legacy records are excluded. */
export async function researchQueue(f: ResearchQueueFilter = {}): Promise<Submission[]> {
  return db().list<Submission>(C.submissions, (s) => {
    if (s.status === "DRAFT" || !s.researchReview || s.researchReview.status === "NOT_REQUIRED") return false;
    if (f.academicYearId && s.academicYearId !== f.academicYearId) return false;
    if (f.stage && s.researchReview.status !== f.stage) return false;
    return true;
  });
}

/** Loads a submission for the Research team. Only records routed to the Research team are visible. */
export async function researchSubmission(id: string): Promise<Submission | null> {
  const sub = /^[A-Za-z0-9_.-]{1,120}$/.test(id) ? await db().get<Submission>(C.submissions, id) : null;
  if (!sub || sub.status === "DRAFT" || !sub.researchReview || sub.researchReview.status === "NOT_REQUIRED") return null;
  return sub;
}

export async function researchSetLineReview(id: string, rev: number, lineId: string, input: LineReviewInput, actor: Actor) {
  return mutateSubmission(id, rev, actor, RESEARCH_STAGE_ALLOWED, async (cur) => {
    const rr = pendingReview(cur);
    const r = applyLineReview(researchLinesOf(cur), rr.lineReviews, lineId, input);
    const researchReview: ResearchReview = { ...rr, lineReviews: r.lineReviews, recommendedR: r.categoryTotal ?? rr.recommendedR, updatedAt: nowIso() };
    return {
      next: { ...cur, researchReview },
      action: r.changesPoints ? "RESEARCH_LINE_POINTS_RECOMMENDED" : "RESEARCH_LINE_REVIEW_UPDATED",
      before: { line: lineId, review: r.prev, recommendedR: rr.recommendedR },
      after: { line: lineId, review: r.lineReviews[lineId], recommendedR: researchReview.recommendedR },
      reason: r.reason,
    };
  });
}

export async function researchBulkSetLineStatus(id: string, rev: number, lineIds: string[], status: "VERIFIED" | "UNVERIFIED", actor: Actor) {
  return mutateSubmission(id, rev, actor, RESEARCH_STAGE_ALLOWED, async (cur) => {
    const rr = pendingReview(cur);
    const { lineReviews, changed } = applyBulkStatus(researchLinesOf(cur), rr.lineReviews, lineIds, status);
    return {
      next: { ...cur, researchReview: { ...rr, lineReviews, updatedAt: nowIso() } },
      action: "RESEARCH_LINE_REVIEWS_BULK_UPDATED",
      before: { lines: changed },
      after: { status, count: changed.length },
    };
  });
}

/** Recommends an approved R total directly (with a mandatory remark), like the Admin's category adjustment. */
export async function researchAdjustR(id: string, rev: number, value: string, remark: string, actor: Actor) {
  if (!/^\d+(\.\d+)?$/.test(value.trim())) throw new UserError("Recommended points must be a non-negative number.", [{ path: "approved.R", message: "Enter a number." }]);
  const why = reasonRequired(remark, "changing the recommended Research points");
  return mutateSubmission(id, rev, actor, RESEARCH_STAGE_ALLOWED, async (cur) => {
    const rr = pendingReview(cur);
    const recommendedR = new Decimal(value.trim()).toFixed();
    return {
      next: { ...cur, researchReview: { ...rr, recommendedR, remark: why, updatedAt: nowIso() } },
      action: "RESEARCH_R_RECOMMENDED",
      before: { recommendedR: rr.recommendedR, remark: rr.remark },
      after: { recommendedR, remark: why },
      reason: why,
    };
  });
}

/**
 * Sends the Research team's verification to the Admin. Every R line must be Verified. The
 * recommendation becomes the Admin's starting point for R: line overrides, notes and reasons are
 * copied to the Admin's line reviews (left unverified for the Admin), and approved R is set to the
 * recommended R. Submitted points are never changed.
 */
export async function completeResearchReview(id: string, rev: number, note: string, actor: Actor) {
  const msg = note.trim().slice(0, 4000);
  return mutateSubmission(id, rev, actor, RESEARCH_STAGE_ALLOWED, async (cur) => {
    const rr = pendingReview(cur);
    const pending = researchUnverified(cur);
    if (pending.length) {
      throw new UserError(`${pending.length} of ${researchLinesOf(cur).length} Research line(s) are not verified yet. Mark every line Verified (use "Select all" for bulk verification) before sending to the Admin.`);
    }
    if (!cur.submittedPoints || !cur.approvedPoints || !cur.submittedScore) throw new UserError("Nothing to verify.");
    const differs = !new Decimal(rr.recommendedR).eq(cur.submittedPoints.R);
    const lineReasons = Object.values(rr.lineReviews).some((r) => r.approvedPoints !== null && r.reason.trim());
    if (differs && !rr.remark.trim() && !lineReasons) {
      throw new UserError("Add a remark for the recommended Research points — they differ from the submitted value.");
    }
    const now = nowIso();
    const researchReview: ResearchReview = { ...rr, status: "COMPLETED", note: msg, completedAt: now, updatedAt: now };
    // Replace the Admin's R line reviews with the Research recommendation; T and S reviews are untouched.
    const lineReviews = Object.fromEntries(Object.entries(cur.lineReviews).filter(([lineId]) => !lineId.startsWith("R:")));
    Object.assign(lineReviews, adminReviewsFromResearch(cur.submittedScore.lines, researchReview, now));
    const categoryRemarks = { ...(cur.categoryRemarks ?? {}) };
    if (rr.remark.trim()) categoryRemarks.R = `Research team: ${rr.remark.trim()}`;
    else delete categoryRemarks.R;
    const approvedPoints = { ...cur.approvedPoints, R: rr.recommendedR };
    return {
      next: { ...cur, researchReview, lineReviews, categoryRemarks, approvedPoints },
      action: "RESEARCH_REVIEW_COMPLETED",
      before: { researchStatus: rr.status, approvedR: cur.approvedPoints.R },
      after: { researchStatus: "COMPLETED", recommendedR: rr.recommendedR, approvedR: approvedPoints.R, lineOverrides: Object.values(rr.lineReviews).filter((r) => r.approvedPoints !== null).length },
      reason: msg,
    };
  });
}

/** Admin sends the Research lines back to the Research team (e.g. to re-check). The team's previous line reviews are kept. */
export async function returnToResearch(id: string, rev: number, reason: string, actor: Actor) {
  const why = reasonRequired(reason, "sending the Research lines back to the Research team");
  return mutateSubmission(id, rev, actor, RESEARCH_STAGE_ALLOWED, async (cur) => {
    const rr = cur.researchReview;
    if (!rr || rr.status !== "COMPLETED") throw new UserError("Only a completed Research verification can be sent back.");
    if (researchPending(cur)) throw new UserError("Already with the Research team.");
    const researchReview: ResearchReview = { ...rr, status: "PENDING", returnedReason: why, completedAt: null, updatedAt: nowIso() };
    return {
      next: { ...cur, status: "UNDER_REVIEW", researchReview },
      action: "RESEARCH_REVIEW_RETURNED",
      before: { researchStatus: "COMPLETED" },
      after: { researchStatus: "PENDING" },
      reason: why,
    };
  });
}
