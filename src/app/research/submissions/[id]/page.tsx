import { notFound } from "next/navigation";
import { requireResearch } from "@/server/auth/session";
import { researchSubmission } from "@/server/services/research";
import { viewOf } from "@/server/services/submissions";
import { REVIEWABLE_STATUSES, researchLinesOf, researchUnverified } from "@/server/domain/research";
import { designationLabel, researchStatusLabel } from "@/lib/policyView";
import { fmtDate, fmtDateTime, fmtPoints } from "@/lib/format";
import { lineDetails } from "@/lib/lineDetails";
import { Alert, Card, PageHeader, StatusBadge } from "@/components/ui";
import { ResearchDetail } from "@/components/SubmissionDetail";
import { CategoryAdjust, ResearchCompletePanel, ScoreLinesTable } from "@/app/admin/submissions/[id]/ReviewControls";

export const metadata = { title: "Research verification" };

/**
 * Research team review of one submission. Shows only the Research entries and lines: the Research
 * team verifies them (singly or in bulk), may recommend different points with a reason, and sends
 * the verification to the Admin. Teaching, Service and payment details are not shown here.
 */
export default async function ResearchReviewPage({ params }: { params: Promise<{ id: string }> }) {
  await requireResearch();
  const { id } = await params;
  const sub = await researchSubmission(id);
  if (!sub || !sub.submittedScore || !sub.submittedPoints || !sub.facultySnapshot || !sub.researchReview) notFound();
  const { policy, ay } = await viewOf(sub);
  const rr = sub.researchReview;
  const f = sub.facultySnapshot;
  const score = sub.submittedScore;
  const lines = researchLinesOf(sub);
  const editable = rr.status === "PENDING" && REVIEWABLE_STATUSES.has(sub.status) && !sub.locked;
  const warnings = score.warnings.filter((w) => w.lineId?.startsWith("R:"));
  const unverified = researchUnverified(sub).length;

  return (
    <div className="stack">
      <PageHeader
        title={f.displayName}
        crumbs={[{ href: "/research", label: "Research verification" }]}
        subtitle={
          <>
            <StatusBadge status={rr.status === "PENDING" ? "PENDING_RESEARCH" : "COMPLETED"} /> {ay.label} · version {sub.currentVersion} · policy {sub.policyVersion} · <span className="mono">{sub.id}</span>
          </>
        }
      />
      {rr.status === "PENDING" && rr.returnedReason && (
        <Alert tone="warn" title="Sent back by the Admin">{rr.returnedReason}</Alert>
      )}
      {rr.status === "PENDING" && !editable && (
        <Alert tone="info" title="On hold">
          This submission is currently {sub.status.replace(/_/g, " ").toLowerCase()}. Verification resumes if it comes back for review.
        </Alert>
      )}
      {rr.status === "COMPLETED" && (
        <Alert tone="ok" title={`Sent to the Admin ${fmtDateTime(rr.completedAt)}`}>
          The Admin now verifies all categories and makes the final decision. It can be changed here again only if the Admin sends it back.
          {rr.note && <div className="small" style={{ marginTop: 4 }}><strong>Your note:</strong> {rr.note}</div>}
        </Alert>
      )}
      {warnings.length > 0 && (
        <Alert tone="warn" title={`${warnings.length} Research item(s) need attention`}>
          <ul>{warnings.map((w, i) => <li key={i}>{w.message}</li>)}</ul>
        </Alert>
      )}

      <div className="layout-side">
        <div className="stack">
          <Card title="Research points" subtitle="Your recommended R starts equal to the submitted R. Change line points below, or adjust the total with a remark.">
            <CategoryAdjust
              submissionId={sub.id}
              rev={sub._rev}
              submitted={sub.submittedPoints}
              approved={{ ...sub.submittedPoints, R: rr.recommendedR }}
              remarks={rr.remark ? { R: rr.remark } : {}}
              editable={editable}
              mode="research"
              categories={["R"]}
            />
          </Card>

          <Card title="Research lines" subtitle="Tick lines and mark them verified in bulk; open a line (▸) to see what led to its points, and Review to recommend different points." flush>
            <ScoreLinesTable
              submissionId={sub.id}
              rev={sub._rev}
              editable={editable}
              mode="research"
              rows={lines.map((l) => ({ line: l, review: rr.lineReviews[l.lineId], detail: lineDetails(l, sub.content, policy, score) }))}
            />
          </Card>

          <ResearchDetail sub={sub} policy={policy} showReviews reviews={rr.lineReviews} noteLabel="Research team note" />
        </div>

        <aside className="stack sticky">
          {editable && (
            <Card title="Send to Admin">
              <ResearchCompletePanel submissionId={sub.id} rev={sub._rev} unverified={unverified} total={lines.length} />
            </Card>
          )}
          <Card title="Faculty">
            <dl className="kv small">
              <dt>Designation</dt><dd>{designationLabel(policy, f.designationKey)}</dd>
              <dt>Joined</dt><dd>{fmtDate(f.dateOfJoining)}</dd>
              <dt>Research status</dt><dd>{researchStatusLabel(policy, f.researchStatus)}</dd>
              <dt>Submitted</dt><dd>{fmtDateTime(sub.submittedAt)}</dd>
              <dt>Submitted R</dt><dd>{fmtPoints(sub.submittedPoints.R)}</dd>
            </dl>
          </Card>
        </aside>
      </div>
    </div>
  );
}
