"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { adminAction } from "@/server/auth/session";
import { run, type ActionResult } from "@/server/services/common";
import * as tickets from "@/server/services/tickets";

/** Support-ticket actions. Each re-checks the caller's session on the server. */

const id = z.string().regex(/^[A-Za-z0-9_.-]{1,120}$/);
const rev = z.number().int().positive();

function touch(ticketId?: string) {
  revalidatePath("/admin/tickets");
  if (ticketId) revalidatePath(`/admin/tickets/${ticketId}`);
}

export async function createTicketAction(input: tickets.NewTicketInput): Promise<ActionResult<{ id: string }>> {
  return run(async () => {
    const { actor } = await adminAction();
    const t = await tickets.createTicket(input, actor);
    touch(t.id);
    return { id: t.id };
  }, "Ticket raised");
}

export async function adminTicketAction(ticketId: string, revision: number, decision: tickets.AdminDecision, comment: string): Promise<ActionResult> {
  return run(async () => {
    const { actor } = await adminAction();
    const tid = id.parse(ticketId);
    await tickets.adminReview(tid, rev.parse(revision), z.enum(tickets.ADMIN_DECISIONS).parse(decision), String(comment ?? ""), actor);
    touch(tid);
    return undefined;
  }, decision === "ACCEPT" ? "Fix accepted; ticket closed" : decision === "REJECT" ? "Rejected; ticket is open again and emailed to the developer" : decision === "REOPEN" ? "Ticket reopened" : "Comment added");
}
