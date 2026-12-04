import Link from "next/link";
import type { Ticket, TicketStatus } from "@/server/domain/schemas";
import { TICKET_STATUS_LABEL, ticketRef } from "@/server/services/tickets";
import { Badge, Card, Empty } from "./ui";
import { fmtDateTime } from "@/lib/format";

/** Presentational pieces shared by the Admin and Developer ticket pages. */

const TONE: Record<TicketStatus, "neutral" | "info" | "ok" | "warn" | "bad" | "brand"> = {
  OPEN: "info",
  IN_PROGRESS: "brand",
  READY_FOR_TEST: "warn",
  ACCEPTED: "ok",
  WONT_FIX: "neutral",
};

export function TicketStatusBadge({ status }: { status: TicketStatus }) {
  return <Badge tone={TONE[status]}>{TICKET_STATUS_LABEL[status]}</Badge>;
}

export function TicketTypeBadge({ type }: { type: Ticket["type"] }) {
  return <Badge tone={type === "BUG" ? "bad" : "brand"}>{type === "BUG" ? "Bug" : "Enhancement"}</Badge>;
}

const PRIORITY_LABEL: Record<Ticket["priority"], string> = { LOW: "Low", MEDIUM: "Medium", HIGH: "High", CRITICAL: "Critical" };

export function TicketTable({ tickets, base, empty }: { tickets: Ticket[]; base: string; empty: string }) {
  if (tickets.length === 0) return <div className="card-body"><Empty>{empty}</Empty></div>;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr><th>Ticket</th><th>Title</th><th>Type</th><th>Priority</th><th>Status</th><th className="num">Hours</th><th>Updated</th></tr>
        </thead>
        <tbody>
          {tickets.map((t) => (
            <tr key={t.id}>
              <td className="mono"><Link href={`${base}/${t.id}`}>{ticketRef(t)}</Link></td>
              <td className="strong"><Link href={`${base}/${t.id}`}>{t.title}</Link></td>
              <td><TicketTypeBadge type={t.type} /></td>
              <td className="small">{PRIORITY_LABEL[t.priority]}</td>
              <td><TicketStatusBadge status={t.status} /></td>
              <td className="num">{t.hoursLogged}</td>
              <td className="small muted">{fmtDateTime(t.updatedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="small muted">{label}</div>
      <div className="pre" style={{ whiteSpace: "pre-wrap" }}>{children}</div>
    </div>
  );
}

export function TicketSummary({ t }: { t: Ticket }) {
  return (
    <Card title={<span className="row" style={{ gap: 8 }}><TicketTypeBadge type={t.type} /><TicketStatusBadge status={t.status} /></span>}>
      <div className="stack">
        <div className="grid-4">
          <Field label="Priority">{PRIORITY_LABEL[t.priority]}</Field>
          <Field label="Raised">{fmtDateTime(t.raisedAt)} by {t.raisedBy}</Field>
          <Field label="Page">{t.pagePath ? <span className="mono small">{t.pagePath}</span> : "Nil"}</Field>
          <Field label="Hours logged">{t.hoursLogged}</Field>
        </div>
        <Field label="Description">{t.description}</Field>
        <div className="grid-3">
          <Field label="Root cause">{t.rootCause || "Nil"}</Field>
          <Field label="Fix / what changed">{t.resolution || "Nil"}</Field>
          <Field label="Fix reference (commit / release)">{t.fixReference ? <span className="mono small">{t.fixReference}</span> : "Nil"}</Field>
        </div>
        {t.closedAt && <Field label="Closed">{fmtDateTime(t.closedAt)}</Field>}
        <Field label="Developer update file">
          <span className="mono small">ticket-updates/{ticketRef(t)}.yaml</span> · {t.updatesApplied} {t.updatesApplied === 1 ? "entry" : "entries"} applied
        </Field>
      </div>
    </Card>
  );
}

const WHO: Record<string, string> = { ADMIN: "Admin", DEVELOPER: "Developer", SYSTEM: "System", RESEARCH: "Research team", FACULTY: "Faculty" };

export function TicketTimeline({ t }: { t: Ticket }) {
  return (
    <Card title="History" subtitle="Every status change, comment and hours entry, oldest first." flush>
      <ol className="timeline">
        {t.events.map((e, i) => (
          <li key={i}>
            <div className="row-between">
              <span className="small">
                <strong>{WHO[e.actorRole] ?? e.actorRole}</strong> <span className="muted">({e.actorRef})</span>{" "}
                {e.kind === "CREATED" && "raised the ticket"}
                {e.kind === "COMMENT" && "commented"}
                {e.kind === "DETAILS" && "updated the fix details"}
                {e.kind === "HOURS" && <>logged <strong>{e.hours} h</strong></>}
                {e.kind === "STATUS" && e.fromStatus && e.toStatus && (
                  <>changed status <TicketStatusBadge status={e.fromStatus} /> → <TicketStatusBadge status={e.toStatus} /></>
                )}
              </span>
              <span className="small muted">{fmtDateTime(e.at)}</span>
            </div>
            {e.text && e.kind !== "CREATED" && <div className="pre small">{e.text}</div>}
          </li>
        ))}
      </ol>
    </Card>
  );
}
