"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { researchAction } from "@/server/auth/session";
import { run, type ActionResult } from "@/server/services/common";
import * as research from "@/server/services/research";

/** Research team server actions. Every one re-checks the Research session on the server. */

const id = z.string().regex(/^[A-Za-z0-9_.-]{1,120}$/);
const rev = z.number().int().positive();
const text = z.string().max(4000);

function touch(submissionId: string) {
  revalidatePath(`/research/submissions/${submissionId}`);
  revalidatePath("/research");
}

export async function researchLineReviewAction(submissionId: string, revision: number, lineId: string, input: { status: string; note: string; approvedPoints: string | null; reason: string }): Promise<ActionResult> {
  return run(async () => {
    const { actor } = await researchAction();
    const v = z.object({ status: z.enum(["UNVERIFIED", "VERIFIED", "DISPUTED", "NEEDS_EVIDENCE"]), note: text, approvedPoints: z.string().max(30).nullable(), reason: text }).parse(input);
    await research.researchSetLineReview(id.parse(submissionId), rev.parse(revision), z.string().max(200).parse(lineId), v, actor);
    touch(submissionId);
    return undefined;
  }, "Line review saved");
}

export async function researchBulkLineStatusAction(submissionId: string, revision: number, lineIds: string[], status: "VERIFIED" | "UNVERIFIED"): Promise<ActionResult> {
  return run(async () => {
    const { actor } = await researchAction();
    await research.researchBulkSetLineStatus(id.parse(submissionId), rev.parse(revision), z.array(z.string().max(200)).max(1000).parse(lineIds), z.enum(["VERIFIED", "UNVERIFIED"]).parse(status), actor);
    touch(submissionId);
    return undefined;
  }, status === "VERIFIED" ? "Selected lines marked verified" : "Selected lines marked unverified");
}

export async function researchAdjustRAction(submissionId: string, revision: number, value: string, remark: string): Promise<ActionResult> {
  return run(async () => {
    const { actor } = await researchAction();
    await research.researchAdjustR(id.parse(submissionId), rev.parse(revision), String(value), text.parse(remark ?? ""), actor);
    touch(submissionId);
    return undefined;
  }, "Recommended Research points updated");
}

export async function researchCompleteAction(submissionId: string, revision: number, note: string): Promise<ActionResult> {
  return run(async () => {
    const { actor } = await researchAction();
    await research.completeResearchReview(id.parse(submissionId), rev.parse(revision), text.parse(note ?? ""), actor);
    touch(submissionId);
    return undefined;
  }, "Sent to the Admin for approval");
}
