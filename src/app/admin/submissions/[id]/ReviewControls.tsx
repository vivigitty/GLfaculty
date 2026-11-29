"use client";

import { useState } from "react";
import { adjustCategoryAction, adjustSeparateAction, bulkLineStatusAction, recomputeOneAction, exportAndEmailAction, lineReviewAction, returnToResearchAction, reviewAction } from "@/app/actions/admin";
import { researchAdjustRAction, researchBulkLineStatusAction, researchCompleteAction, researchLineReviewAction } from "@/app/actions/research";
import { useAction } from "@/components/useAction";
import type { RTS, ScoreLine } from "@/server/domain/schemas";
import { fmtINR, fmtPoints } from "@/lib/format";
import type { LineDetail } from "@/lib/lineDetails";

type LineReview = { status: string; note: string; approvedPoints: string | null; reason: string } | undefined;

/** "admin": the Admin's own review. "research": the Research team's review of the R lines (a recommendation to the Admin). */
export type ReviewMode = "admin" | "research";

function Feedback({ a }: { a: ReturnType<typeof useAction> }) {
  if (a.error) return <p className="small" role="alert" style={{ color: "var(--bad)" }}>{a.error}</p>;
  if (a.message) return <p className="small" role="status" style={{ color: "var(--ok)" }}>{a.message}</p>;
  return null;
}

type Cat = "R" | "T" | "S";

/**
 * Independent adjustment of approved R, T and S (each with a mandatory reason). In research mode only
 * R is shown and the value is the Research team's recommendation. `locked` categories (Admin's R while
 * it is with the Research team) are shown but cannot be adjusted.
 */
export function CategoryAdjust({ submissionId, rev, submitted, approved, remarks, editable, mode = "admin", categories = ["R", "T", "S"], locked = [] }: { submissionId: string; rev: number; submitted: RTS; approved: RTS; remarks: Partial<Record<Cat, string>>; editable: boolean; mode?: ReviewMode; categories?: Cat[]; locked?: Cat[] }) {
  const a = useAction();
  const [cat, setCat] = useState<Cat | null>(null);
  const [value, setValue] = useState("");
  const [reason, setReason] = useState("");
  const labels = { R: "Research", T: "Teaching", S: "Service" } as const;
  const verb = mode === "research" ? "recommended" : "approved";
  const save = (k: Cat) => (mode === "research" ? researchAdjustRAction(submissionId, rev, value, reason) : adjustCategoryAction(submissionId, rev, k, value, reason));
  return (
    <div className="stack">
      <div className="points-grid" style={{ gridTemplateColumns: `repeat(${categories.length}, 1fr)` }}>
        {categories.map((k) => (
          <div key={k} className="point-tile">
            <div className="k">{labels[k]} ({k}){mode === "research" ? " — recommended" : ""}</div>
            <div className="v">{fmtPoints(approved[k])}</div>
            <div className="tiny muted">submitted {fmtPoints(submitted[k])}</div>
            {remarks[k] && <div className="tiny"><strong>Remark:</strong> {remarks[k]}</div>}
            {editable && locked.includes(k) && <div className="tiny"><span className="badge badge-warn">With Research team</span></div>}
            {editable && !locked.includes(k) && (
              <button className="btn btn-ghost btn-sm" style={{ paddingLeft: 0 }} onClick={() => { setCat(k); setValue(approved[k]); setReason(remarks[k] ?? ""); a.setError(null); }}>
                {remarks[k] ? `Adjust ${k} / edit remark` : `Adjust ${verb} ${k} / add remark`}
              </button>
            )}
          </div>
        ))}
      </div>
      {cat && editable && (
        <div className="entry">
          <div className="entry-body stack">
            <div className="form-grid">
              <div className="field">
                <label htmlFor="adj-val">{mode === "research" ? "Recommended" : "Approved"} {labels[cat]} points</label>
                <input id="adj-val" className="input input-num" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} />
                <span className="hint">Submitted: {fmtPoints(submitted[cat])}. Only {cat} changes.</span>
              </div>
              <div className="field span-2">
                <label htmlFor="adj-reason" className="req">{mode === "research" ? "Remark for the Admin (carried to the faculty's final PDF if the Admin keeps it)" : "Remark (shown on the faculty's final PDF)"}</label>
                <input id="adj-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={a.fieldErrors.reason ? true : undefined} />
                {a.fieldErrors.reason && <span className="err">{a.fieldErrors.reason}</span>}
              </div>
            </div>
            <div className="row">
              <button className="btn btn-primary" disabled={a.pending} onClick={() => a.exec(() => save(cat), () => setCat(null))}>Save {cat}</button>
              <button className="btn btn-ghost" onClick={() => setCat(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}
      <Feedback a={a} />
    </div>
  );
}

export type SeparateItem = { column: string; label: string; submittedPoints: string; approvedPoints: string; ratePerPoint: string; remark: string };

/**
 * Approved points for teaching paid at a rate outside T (e.g. FPM), adjusted independently of
 * R/T/S with a mandatory remark. Payable = approved points × rate per point, outside the RTS minimum.
 */
export function SeparateAdjust({ submissionId, rev, items, editable }: { submissionId: string; rev: number; items: SeparateItem[]; editable: boolean }) {
  const a = useAction();
  const [col, setCol] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const [reason, setReason] = useState("");
  const cur = items.find((x) => x.column === col);
  return (
    <div className="stack">
      <div className="points-grid" style={{ gridTemplateColumns: `repeat(${Math.min(items.length, 3)}, 1fr)` }}>
        {items.map((x) => (
          <div key={x.column} className="point-tile">
            <div className="k">{x.label} points — paid separately (not T)</div>
            <div className="v">{fmtPoints(x.approvedPoints)}</div>
            <div className="tiny muted">submitted {fmtPoints(x.submittedPoints)} · × {fmtINR(x.ratePerPoint)} = {fmtINR(Number(x.approvedPoints) * Number(x.ratePerPoint))}</div>
            {x.remark && <div className="tiny"><strong>Remark:</strong> {x.remark}</div>}
            {editable && (
              <button className="btn btn-ghost btn-sm" style={{ paddingLeft: 0 }} onClick={() => { setCol(x.column); setValue(x.approvedPoints); setReason(x.remark); a.setError(null); }}>
                {x.remark ? `Adjust ${x.label} / edit remark` : `Adjust approved ${x.label} / add remark`}
              </button>
            )}
          </div>
        ))}
      </div>
      {cur && editable && (
        <div className="entry">
          <div className="entry-body stack">
            <div className="form-grid">
              <div className="field">
                <label htmlFor="sep-val">Approved {cur.label} points</label>
                <input id="sep-val" className="input input-num" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} />
                <span className="hint">Submitted: {fmtPoints(cur.submittedPoints)}. Only {cur.label} changes; R/T/S are untouched.</span>
              </div>
              <div className="field span-2">
                <label htmlFor="sep-reason" className="req">Remark (shown on the faculty&apos;s final PDF)</label>
                <input id="sep-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={a.fieldErrors.reason ? true : undefined} />
                {a.fieldErrors.reason && <span className="err">{a.fieldErrors.reason}</span>}
              </div>
            </div>
            <div className="row">
              <button className="btn btn-primary" disabled={a.pending} onClick={() => a.exec(() => adjustSeparateAction(submissionId, rev, cur.column, value, reason), () => setCol(null))}>Save {cur.label}</button>
              <button className="btn btn-ghost" onClick={() => setCol(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}
      <Feedback a={a} />
    </div>
  );
}

/** `locked`: the Admin cannot act on this line yet (with the Research team). `research`: the Research team's review, shown to the Admin. */
export type ReviewLine = { line: ScoreLine; review: LineReview; detail: LineDetail; locked?: boolean; research?: LineReview };

/**
 * Score lines with bulk verification: tick lines (or "Select all"), then mark them Verified in one
 * step, so only suspicious lines need individual attention. Each row expands to show what led to its points.
 */
export function ScoreLinesTable({ submissionId, rev, rows, editable, mode = "admin" }: { submissionId: string; rev: number; rows: ReviewLine[]; editable: boolean; mode?: ReviewMode }) {
  const a = useAction();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const open = rows.filter((r) => !r.locked);
  const ids = open.map((r) => r.line.lineId);
  const allSelected = ids.length > 0 && ids.every((x) => selected.has(x));
  const toggle = (id: string) => setSelected((cur) => {
    const next = new Set(cur);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const select = (pred: (r: ReviewLine) => boolean) => setSelected(new Set(open.filter(pred).map((r) => r.line.lineId)));
  const verified = rows.filter((r) => r.review?.status === "VERIFIED").length;
  const lockedCount = rows.length - open.length;
  const bulkAction = mode === "research" ? researchBulkLineStatusAction : bulkLineStatusAction;
  const bulk = (status: "VERIFIED" | "UNVERIFIED") => a.exec(() => bulkAction(submissionId, rev, [...selected], status), () => setSelected(new Set()));
  const cols = editable ? 8 : 7;
  return (
    <div className="stack">
      <div className="row-between" style={{ padding: "10px 14px 0" }}>
        <span className="small">
          <strong>{verified}</strong> of {rows.length} line(s) verified{rows.length > verified && <span className="muted"> · {mode === "research" ? "sending to the Admin" : "approval"} needs every line verified</span>}
          {lockedCount > 0 && <span className="muted"> · {lockedCount} Research line(s) with the Research team</span>}
        </span>
        {editable && open.length > 0 && (
          <div className="row" style={{ gap: 6 }}>
            <button className="btn btn-ghost btn-sm" onClick={() => select(() => true)}>Select all</button>
            <button className="btn btn-ghost btn-sm" onClick={() => select((r) => !r.line.reviewRequired && r.detail.warnings.length === 0 && r.review?.status !== "VERIFIED")} title="Lines without review flags or warnings that are not yet verified">Select unflagged</button>
            <button className="btn btn-ghost btn-sm" disabled={selected.size === 0} onClick={() => setSelected(new Set())}>Clear</button>
            <button className="btn btn-success btn-sm" disabled={a.pending || selected.size === 0} onClick={() => bulk("VERIFIED")}>Mark {selected.size || ""} verified</button>
            <button className="btn btn-sm" disabled={a.pending || selected.size === 0} onClick={() => bulk("UNVERIFIED")}>Mark unverified</button>
          </div>
        )}
      </div>
      <div style={{ padding: "0 14px" }}><Feedback a={a} /></div>
      <div className="table-wrap">
        <table className="table table-compact">
          <thead>
            <tr>
              {editable && (
                <th style={{ width: 28 }}>
                  <input type="checkbox" aria-label="Select all score lines" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(ids))} disabled={ids.length === 0} />
                </th>
              )}
              <th style={{ width: 28 }} /><th>Cat.</th><th>Activity</th><th /><th className="num">Submitted</th><th className="num">{mode === "research" ? "Recommended" : "Approved"}</th><th>Verification</th><th />
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={cols + 1} className="muted">No scored lines.</td></tr>}
            {rows.map((r) => (
              <LineReviewRow key={r.line.lineId} submissionId={submissionId} rev={rev} line={r.line} review={r.review} detail={r.detail} editable={editable} locked={r.locked ?? false} research={r.research} mode={mode} selected={selected.has(r.line.lineId)} onToggle={() => toggle(r.line.lineId)} />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function DetailList({ title, items }: { title: string; items: { label: string; value: string }[] }) {
  return (
    <div>
      <h4 className="small strong" style={{ margin: "0 0 4px" }}>{title}</h4>
      <dl className="kv small">
        {items.map((x, i) => [<dt key={`${i}-k`}>{x.label}</dt>, <dd key={`${i}-v`} style={{ whiteSpace: "pre-wrap" }}>{x.value}</dd>])}
      </dl>
    </div>
  );
}

/** Per-line verification, optional approved-points override, and an expandable "how these points arose" panel. */
export function LineReviewRow({ submissionId, rev, line, review, detail, editable, locked, research, mode, selected, onToggle }: { submissionId: string; rev: number; line: ScoreLine; review: LineReview; detail: LineDetail; editable: boolean; locked: boolean; research?: LineReview; mode: ReviewMode; selected: boolean; onToggle: () => void }) {
  const a = useAction();
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [status, setStatus] = useState(review?.status ?? "UNVERIFIED");
  const [note, setNote] = useState(review?.note ?? "");
  const [pts, setPts] = useState(review?.approvedPoints ?? "");
  const [reason, setReason] = useState("");
  const approved = review?.approvedPoints ?? line.points;
  const tone = { VERIFIED: "badge-ok", DISPUTED: "badge-bad", NEEDS_EVIDENCE: "badge-warn" }[review?.status ?? ""] ?? "badge-neutral";
  const span = editable ? 9 : 8;
  return (
    <>
      <tr style={selected ? { background: "var(--brand-soft)" } : undefined}>
        {editable && (
          <td>{!locked && <input type="checkbox" aria-label={`Select ${line.detail}`} checked={selected} onChange={onToggle} />}</td>
        )}
        <td>
          <button className="btn btn-ghost btn-sm" style={{ padding: "0 4px" }} onClick={() => setExpanded(!expanded)} aria-expanded={expanded} aria-label={`${expanded ? "Hide" : "Show"} details for ${line.detail}`}>
            {expanded ? "▾" : "▸"}
          </button>
        </td>
        <td><span className="badge badge-brand">{line.category}</span></td>
        <td>
          <div className="strong small">{line.detail}</div>
          <div className="tiny muted">{line.label} · {line.explanation}</div>
          {review?.note && <div className="tiny"><strong>Note:</strong> {review.note}</div>}
          {research && mode === "admin" && (
            <div className="tiny">
              <strong>Research team:</strong> {research.status.replace(/_/g, " ").toLowerCase()}
              {research.approvedPoints !== null && <> · recommended {fmtPoints(research.approvedPoints)}</>}
            </div>
          )}
        </td>
        <td>
          {line.reviewRequired && <span className="badge badge-warn">Review</span>}
          {detail.warnings.length > 0 && <span className="badge badge-warn" title={detail.warnings.join("\n")}>{detail.warnings.length} warning{detail.warnings.length > 1 ? "s" : ""}</span>}
        </td>
        <td className="num">{fmtPoints(line.points)}</td>
        <td className="num strong" style={{ color: approved !== line.points ? "var(--brand)" : undefined }}>{fmtPoints(approved)}</td>
        <td>{locked ? <span className="badge badge-warn">with Research team</span> : <span className={`badge ${tone}`}>{(review?.status ?? "UNVERIFIED").replace(/_/g, " ").toLowerCase()}</span>}</td>
        <td>{editable && !locked && <button className="btn btn-sm" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? "Close" : "Review"}</button>}</td>
      </tr>
      {expanded && (
        <tr>
          <td colSpan={span} style={{ background: "var(--surface-2)" }}>
            <div className="form-grid">
              <div className="span-2"><DetailList title="As entered by faculty" items={detail.source} /></div>
              <div className="span-2"><DetailList title="Calculation" items={detail.calculation} /></div>
            </div>
            {detail.warnings.length > 0 && (
              <ul className="small" style={{ margin: "8px 0 0", paddingLeft: 18, color: "var(--warn)" }}>
                {detail.warnings.map((w, i) => <li key={i}>{w}</li>)}
              </ul>
            )}
            {review?.reason && <p className="tiny" style={{ marginTop: 6 }}><strong>Override reason:</strong> {review.reason}</p>}
          </td>
        </tr>
      )}
      {open && editable && !locked && (
        <tr>
          <td colSpan={span} style={{ background: "var(--surface-2)" }}>
            <div className="form-grid">
              <div className="field">
                <label htmlFor={`st-${line.lineId}`}>Verification</label>
                <select id={`st-${line.lineId}`} className="input" value={status} onChange={(e) => setStatus(e.target.value)}>
                  <option value="UNVERIFIED">Unverified</option>
                  <option value="VERIFIED">Verified</option>
                  <option value="NEEDS_EVIDENCE">Needs evidence</option>
                  <option value="DISPUTED">Disputed</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor={`pt-${line.lineId}`}>{mode === "research" ? "Recommended" : "Approved"} points (blank = as submitted)</label>
                <input id={`pt-${line.lineId}`} className="input input-num" inputMode="decimal" value={pts} placeholder={line.points} onChange={(e) => setPts(e.target.value)} />
              </div>
              <div className="field span-2">
                <label htmlFor={`nt-${line.lineId}`}>{mode === "research" ? "Research team note" : "Admin note"}</label>
                <input id={`nt-${line.lineId}`} className="input" value={note} onChange={(e) => setNote(e.target.value)} />
              </div>
              <div className="field span-all">
                <label htmlFor={`rs-${line.lineId}`}>Reason (required when {mode === "research" ? "recommended" : "approved"} points change)</label>
                <input id={`rs-${line.lineId}`} className="input" value={reason} onChange={(e) => setReason(e.target.value)} />
              </div>
            </div>
            <div className="row" style={{ marginTop: 10 }}>
              <button className="btn btn-primary btn-sm" disabled={a.pending} onClick={() => a.exec(() => (mode === "research" ? researchLineReviewAction : lineReviewAction)(submissionId, rev, line.lineId, { status, note, approvedPoints: pts.trim() === "" ? null : pts, reason }), () => setOpen(false))}>Save</button>
              <span className="tiny muted">Changing points recomputes {mode === "research" ? "the recommended" : "approved"} {line.category} from its lines; other categories are unchanged.</span>
            </div>
            <Feedback a={a} />
          </td>
        </tr>
      )}
    </>
  );
}

/** Workflow transitions. */
export function DecisionPanel({ submissionId, rev, status, unverified, researchPending = false }: { submissionId: string; rev: number; status: string; unverified: number; researchPending?: boolean }) {
  const a = useAction();
  const [msg, setMsg] = useState("");
  const reviewable = status === "SUBMITTED" || status === "UNDER_REVIEW";
  const decided = status === "APPROVED" || status === "REJECTED";
  const go = (op: Parameters<typeof reviewAction>[0], confirmText?: string) => {
    if (confirmText && !window.confirm(confirmText)) return;
    a.exec(() => reviewAction(op, submissionId, rev, msg), () => setMsg(""));
  };
  return (
    <div className="stack">
      {status === "SUBMITTED" && <button className="btn btn-primary" disabled={a.pending} onClick={() => go("start")}>Start review</button>}
      <div className="field">
        <label htmlFor="decision-msg">Message / reason</label>
        <textarea id="decision-msg" className="input" rows={3} value={msg} onChange={(e) => setMsg(e.target.value)} placeholder={reviewable ? "Required for clarification or rejection; optional for approval" : decided ? "Required to reopen" : "Internal note"} />
      </div>
      {reviewable && (
        <div className="row">
          <button className="btn btn-success" disabled={a.pending || unverified > 0 || researchPending} title={researchPending ? "Waiting for Research team verification" : unverified > 0 ? `${unverified} score line(s) still need verification` : undefined} onClick={() => go("approve", "Approve and lock this submission? The final PDF will be generated and emailed.")}>Approve & lock</button>
          <button className="btn" disabled={a.pending} onClick={() => go("clarify")}>Request clarification</button>
          <button className="btn btn-danger" disabled={a.pending} onClick={() => go("reject", "Reject this submission?")}>Reject</button>
        </div>
      )}
      {reviewable && researchPending && <p className="tiny muted" style={{ margin: 0 }}>Approve & lock is enabled once the Research team has verified the Research lines and you have verified every line.</p>}
      {reviewable && !researchPending && unverified > 0 && <p className="tiny muted" style={{ margin: 0 }}>Approve & lock is enabled once all score lines are verified ({unverified} remaining).</p>}
      {decided && <button className="btn" disabled={a.pending} onClick={() => go("reopen", "Reopen for amendment? This unlocks the approved values.")}>Reopen for amendment</button>}
      <button className="btn btn-ghost btn-sm" disabled={a.pending || !msg.trim()} onClick={() => go("note")}>Add as internal note only</button>
      <Feedback a={a} />
    </div>
  );
}

export function ExportButtons({ submissionId }: { submissionId: string }) {
  const a = useAction();
  return (
    <div className="stack">
      <div className="row">
        <button className="btn btn-sm" disabled={a.pending} onClick={() => a.exec(() => exportAndEmailAction(submissionId, "resend"))}>Resend latest PDF</button>
        <button className="btn btn-sm" disabled={a.pending} onClick={() => a.exec(() => exportAndEmailAction(submissionId, "regenerate"))}>Regenerate & email</button>
      </div>
      <Feedback a={a} />
    </div>
  );
}

/** Shown when the academic year's policy has changed since this record was scored. */
export function RecomputeNow({ submissionId, from, to }: { submissionId: string; from: string; to: string }) {
  const a = useAction();
  const [reason, setReason] = useState("");
  return (
    <div className="stack">
      <p className="small" style={{ margin: 0 }}>
        Scored under <strong>{from}</strong>; the year now uses <strong>{to}</strong>. Recompute to re-score the submitted content under {to}; the faculty member is emailed the old and new submitted points. Approval is blocked until then.
      </p>
      <div className="row">
        <input className="input" style={{ maxWidth: 420 }} aria-label="Reason for recompute" placeholder="Reason (required)" value={reason} onChange={(e) => setReason(e.target.value)} />
        <button className="btn btn-primary btn-sm" disabled={a.pending} onClick={() => window.confirm(`Recompute under ${to} and email the faculty member?`) && a.exec(() => recomputeOneAction(submissionId, reason))}>Recompute now</button>
      </div>
      <Feedback a={a} />
    </div>
  );
}

/** Research team: send the verified Research lines and recommendation to the Admin. */
export function ResearchCompletePanel({ submissionId, rev, unverified, total }: { submissionId: string; rev: number; unverified: number; total: number }) {
  const a = useAction();
  const [note, setNote] = useState("");
  return (
    <div className="stack">
      <div className="field">
        <label htmlFor="research-note">Note to the Admin (optional)</label>
        <textarea id="research-note" className="input" rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      <button
        className="btn btn-success"
        disabled={a.pending || unverified > 0}
        title={unverified > 0 ? `${unverified} Research line(s) still need verification` : undefined}
        onClick={() => window.confirm("Send the Research verification to the Admin? You cannot change it afterwards unless the Admin sends it back.") && a.exec(() => researchCompleteAction(submissionId, rev, note))}
      >
        Verify &amp; send to Admin
      </button>
      {unverified > 0 && <p className="tiny muted" style={{ margin: 0 }}>Enabled once all {total} Research line(s) are verified ({unverified} remaining).</p>}
      <Feedback a={a} />
    </div>
  );
}

/** Admin: send a completed Research verification back to the Research team. */
export function ReturnToResearch({ submissionId, rev }: { submissionId: string; rev: number }) {
  const a = useAction();
  const [reason, setReason] = useState("");
  return (
    <div className="stack">
      <div className="row">
        <input className="input" style={{ maxWidth: 420 }} aria-label="Reason for sending back to the Research team" placeholder="Reason (required)" value={reason} onChange={(e) => setReason(e.target.value)} />
        <button className="btn btn-sm" disabled={a.pending} onClick={() => window.confirm("Send the Research lines back to the Research team? Approval waits until they verify again.") && a.exec(() => returnToResearchAction(submissionId, rev, reason))}>Send back to Research team</button>
      </div>
      <Feedback a={a} />
    </div>
  );
}
