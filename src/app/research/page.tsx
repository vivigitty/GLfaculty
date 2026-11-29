import Link from "next/link";
import { requireResearch } from "@/server/auth/session";
import { researchQueue } from "@/server/services/research";
import { listYears } from "@/server/services/academicYears";
import { currentPolicy } from "@/server/services/config";
import { researchLinesOf, researchUnverified } from "@/server/domain/research";
import { Card, Empty, PageHeader, StatusBadge } from "@/components/ui";
import { fmtDateTime, fmtPoints } from "@/lib/format";
import { designationLabel } from "@/lib/policyView";

export const metadata = { title: "Research verification" };

type SP = { ay?: string; stage?: string };

export default async function ResearchQueuePage({ searchParams }: { searchParams: Promise<SP> }) {
  await requireResearch();
  const sp = await searchParams;
  const [years, policy] = await Promise.all([listYears(), currentPolicy()]);
  const ay = sp.ay ?? years.find((y) => !y.historicalOnly)?.id ?? "";
  const stage = sp.stage === "COMPLETED" ? "COMPLETED" : sp.stage === "ALL" ? "" : "PENDING";
  const subs = (await researchQueue({ academicYearId: ay || undefined, stage })).sort((a, b) => (a.submittedAt ?? "").localeCompare(b.submittedAt ?? ""));

  return (
    <div className="stack">
      <PageHeader title="Research verification" subtitle="Research entries submitted by faculty, oldest first. Verify each line, then send your recommendation to the Admin." />
      <Card>
        <form className="form-grid" role="search">
          <div className="field">
            <label htmlFor="f-ay">Academic year</label>
            <select id="f-ay" name="ay" className="input" defaultValue={ay}>
              <option value="">All</option>
              {years.map((y) => <option key={y.id} value={y.id}>{y.label}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="f-stage">Show</label>
            <select id="f-stage" name="stage" className="input" defaultValue={stage || "ALL"}>
              <option value="PENDING">Pending research verification</option>
              <option value="COMPLETED">Sent to Admin</option>
              <option value="ALL">All</option>
            </select>
          </div>
          <div className="field" style={{ justifyContent: "flex-end" }}>
            <div className="row">
              <button className="btn btn-primary">Filter</button>
              <Link className="btn btn-ghost" href="/research">Reset</Link>
            </div>
          </div>
        </form>
      </Card>
      <Card flush>
        {subs.length === 0 ? (
          <div className="card-body"><Empty>{stage === "PENDING" ? "Nothing waiting for Research verification." : "No submissions match these filters."}</Empty></div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr><th>Faculty</th><th>Designation</th><th>Year</th><th>Research status</th><th className="num">Lines</th><th className="num">Submitted R</th><th className="num">Recommended R</th><th>Submitted</th><th /></tr>
              </thead>
              <tbody>
                {subs.map((s) => {
                  const rr = s.researchReview!;
                  const total = researchLinesOf(s).length;
                  const open = researchUnverified(s).length;
                  const actionable = rr.status === "PENDING" && (s.status === "SUBMITTED" || s.status === "UNDER_REVIEW");
                  return (
                    <tr key={s.id}>
                      <td className="strong">{s.facultySnapshot?.displayName}</td>
                      <td className="small">{s.facultySnapshot ? designationLabel(policy, s.facultySnapshot.designationKey) : "—"}</td>
                      <td className="small">{s.academicYearId}</td>
                      <td>
                        <StatusBadge status={rr.status === "PENDING" ? "PENDING_RESEARCH" : "COMPLETED"} />
                        {rr.status === "PENDING" && !actionable && <div className="tiny muted">On hold: {s.status.replace(/_/g, " ").toLowerCase()}</div>}
                        {rr.status === "PENDING" && rr.returnedReason && <div className="tiny muted">Sent back by Admin</div>}
                      </td>
                      <td className="num small">{rr.status === "PENDING" ? `${total - open} / ${total} verified` : total}</td>
                      <td className="num">{s.submittedPoints ? fmtPoints(s.submittedPoints.R) : "—"}</td>
                      <td className="num strong">{fmtPoints(rr.recommendedR)}</td>
                      <td className="small muted">{fmtDateTime(s.submittedAt)}</td>
                      <td><Link className="btn btn-sm" href={`/research/submissions/${s.id}`}>{actionable ? "Verify" : "Open"}</Link></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
