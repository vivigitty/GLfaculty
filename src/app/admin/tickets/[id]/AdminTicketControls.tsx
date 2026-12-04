"use client";

import { useState } from "react";
import { adminTicketAction } from "@/app/actions/tickets";
import { useAction } from "@/components/useAction";
import type { TicketStatus } from "@/server/domain/schemas";

export function AdminTicketControls({ id, rev, status }: { id: string; rev: number; status: TicketStatus }) {
  const a = useAction();
  const [comment, setComment] = useState("");
  const testing = status === "READY_FOR_TEST";
  const closed = status === "ACCEPTED" || status === "WONT_FIX";
  const go = (d: "ACCEPT" | "REJECT" | "COMMENT" | "REOPEN") => a.exec(() => adminTicketAction(id, rev, d, comment), () => setComment(""));
  const title = testing ? "Test the fix" : closed ? "Closed" : "Add a comment";
  const hint = testing
    ? "Try the change in the portal. Accept to close the ticket (the developer is emailed the final status), or reject with what still does not work — the ticket goes back to Open and is emailed to the developer again."
    : closed
      ? "Reopen if the problem has come back."
      : "Waiting for the developer's fix. Comments are emailed to the developer.";
  return (
    <section className="card" style={testing ? { borderColor: "var(--warn)" } : undefined}>
      <div className="card-head"><div><h2>{title}</h2><p>{hint}</p></div></div>
      <div className="card-body stack">
        {a.error && <div className="alert alert-bad" role="alert">{a.error}</div>}
        {a.message && <div className="alert alert-ok" role="status">{a.message}</div>}
        <div className="field">
          <label htmlFor="adm-comment">{testing ? "Test notes" : closed ? "Reason for reopening" : "Comment"}</label>
          <textarea id="adm-comment" className="input" rows={3} value={comment} onChange={(e) => setComment(e.target.value)} aria-invalid={a.fieldErrors.comment ? true : undefined} />
          {a.fieldErrors.comment && <span className="err">{a.fieldErrors.comment}</span>}
        </div>
        <div className="row">
          {testing && <button className="btn btn-success" disabled={a.pending} onClick={() => go("ACCEPT")}>Accept fix & close</button>}
          {testing && <button className="btn btn-danger" disabled={a.pending} onClick={() => go("REJECT")}>Reject — reopen for developer</button>}
          {closed && <button className="btn" disabled={a.pending} onClick={() => go("REOPEN")}>Reopen ticket</button>}
          {!closed && <button className="btn" disabled={a.pending} onClick={() => go("COMMENT")}>Add comment</button>}
        </div>
      </div>
    </section>
  );
}
