import Decimal from "decimal.js";
import type { LineReview, ResearchReview, ScoreLine, ScoreSnapshot, Submission } from "./schemas";

/**
 * Pure helpers for the Research team verification step (no I/O, safe to use in pages and tests).
 *
 * Flow: on submission the Research (R) lines go to the Research team (status PENDING) while the
 * Admin can already work on Teaching and Service. When the Research team sends its recommendation
 * (COMPLETED), its line reviews and recommended R become the Admin's starting point for R, and the
 * Admin verifies all three categories as usual before approving.
 */

/** Statuses in which the Research team (and the Admin) can still act on a submission. */
export const REVIEWABLE_STATUSES: ReadonlySet<Submission["status"]> = new Set(["SUBMITTED", "UNDER_REVIEW"]);

export function isResearchLine(line: Pick<ScoreLine, "category">): boolean {
  return line.category === "R";
}

export function researchLinesOf(sub: Pick<Submission, "submittedScore">): ScoreLine[] {
  return (sub.submittedScore?.lines ?? []).filter(isResearchLine);
}

/** True while the Research team has not yet sent its recommendation. Legacy records (no field) are never pending. */
export function researchPending(sub: Pick<Submission, "researchReview">): boolean {
  return sub.researchReview?.status === "PENDING";
}

/** Fresh Research review for a newly (re)submitted score: PENDING when there is anything to verify. */
export function initialResearchReview(score: ScoreSnapshot, previousCycle: number, now: string): ResearchReview {
  const hasLines = score.lines.some(isResearchLine);
  return {
    status: hasLines ? "PENDING" : "NOT_REQUIRED",
    lineReviews: {},
    recommendedR: score.totals.R,
    remark: "",
    note: "",
    returnedReason: "",
    cycle: previousCycle + 1,
    completedAt: null,
    updatedAt: now,
  };
}

/**
 * The status shown in Admin lists: a submitted / under-review record whose Research lines are still
 * with the Research team shows as PENDING_RESEARCH.
 */
export type ReviewStage = Submission["status"] | "PENDING_RESEARCH";
export function reviewStage(sub: Pick<Submission, "status" | "researchReview">): ReviewStage {
  return researchPending(sub) && REVIEWABLE_STATUSES.has(sub.status) ? "PENDING_RESEARCH" : sub.status;
}

/** Sum of a category's lines, using each line's approved-points override where one exists. */
export function categorySum(lines: ScoreLine[], category: ScoreLine["category"], reviews: Record<string, LineReview>): string {
  return lines
    .filter((l) => l.category === category)
    .reduce((a, l) => a.add(reviews[l.lineId]?.approvedPoints ?? l.points), new Decimal(0))
    .toFixed();
}

/** Lines the Research team has not yet marked Verified. */
export function researchUnverified(sub: Pick<Submission, "submittedScore" | "researchReview">): ScoreLine[] {
  const reviews = sub.researchReview?.lineReviews ?? {};
  return researchLinesOf(sub).filter((l) => reviews[l.lineId]?.status !== "VERIFIED");
}

/**
 * The Admin's starting line reviews for R once the Research team has finished: each R line carries
 * the Research team's recommended points, note and reason, and is left UNVERIFIED for the Admin.
 */
export function adminReviewsFromResearch(lines: ScoreLine[], research: ResearchReview, now: string): Record<string, LineReview> {
  const out: Record<string, LineReview> = {};
  for (const l of lines.filter(isResearchLine)) {
    const rr = research.lineReviews[l.lineId];
    if (!rr) continue;
    out[l.lineId] = {
      status: "UNVERIFIED",
      note: rr.note.trim() ? `Research team: ${rr.note.trim()}` : "",
      approvedPoints: rr.approvedPoints,
      reason: rr.approvedPoints !== null && rr.reason.trim() ? `Research team: ${rr.reason.trim()}` : "",
      updatedAt: now,
    };
  }
  return out;
}
