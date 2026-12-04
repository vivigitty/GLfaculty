"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createTicketAction } from "@/app/actions/tickets";
import { useAction } from "@/components/useAction";

type Form = { type: "BUG" | "ENHANCEMENT"; priority: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL"; title: string; description: string; pagePath: string };

export function NewTicketForm({ pagePath }: { pagePath: string }) {
  const a = useAction();
  const router = useRouter();
  const [f, setF] = useState<Form>({ type: "BUG", priority: "MEDIUM", title: "", description: "", pagePath });
  const fe = a.fieldErrors;
  const bug = f.type === "BUG";
  return (
    <form
      className="card"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        a.exec(() => createTicketAction(f), (d) => router.push(`/admin/tickets/${d.id}`));
      }}
    >
      <div className="card-body stack">
        {a.error && <div className="alert alert-bad" role="alert">{a.error}</div>}
        <div className="form-grid">
          <div className="field">
            <label htmlFor="t-type">Type</label>
            <select id="t-type" className="input" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value as Form["type"] })}>
              <option value="BUG">Bug — something does not work</option>
              <option value="ENHANCEMENT">Enhancement — a change or new feature</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="t-priority">Priority</label>
            <select id="t-priority" className="input" value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value as Form["priority"] })}>
              <option value="LOW">Low</option>
              <option value="MEDIUM">Medium</option>
              <option value="HIGH">High</option>
              <option value="CRITICAL">Critical — blocks work</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="t-page">Page (optional)</label>
            <input id="t-page" className="input mono" value={f.pagePath} onChange={(e) => setF({ ...f, pagePath: e.target.value })} placeholder="/admin/submissions" />
          </div>
          <div className="field span-all">
            <label htmlFor="t-title" className="req">Title</label>
            <input id="t-title" className="input" maxLength={200} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} aria-invalid={fe.title ? true : undefined} placeholder={bug ? "e.g. Approve button does nothing on a returned submission" : "e.g. Add a column for employee ID to the payments export"} />
            {fe.title && <span className="err">{fe.title}</span>}
          </div>
          <div className="field span-all">
            <label htmlFor="t-desc" className="req">Description</label>
            <textarea id="t-desc" className="input" rows={8} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} aria-invalid={fe.description ? true : undefined} />
            <span className="hint">{bug ? "What you did, what you expected, and what happened instead. Include the faculty name or submission if relevant." : "What should change, and why it helps."}</span>
            {fe.description && <span className="err">{fe.description}</span>}
          </div>
        </div>
      </div>
      <div className="card-foot row">
        <button className="btn btn-primary" disabled={a.pending}>{a.pending ? "Raising…" : "Raise ticket"}</button>
      </div>
    </form>
  );
}
