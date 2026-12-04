import { notFound } from "next/navigation";
import { requireAdmin } from "@/server/auth/session";
import { getTicket, syncTicketUpdatesQuietly, ticketRef } from "@/server/services/tickets";
import { Alert, PageHeader } from "@/components/ui";
import { TicketSummary, TicketTimeline } from "@/components/TicketViews";
import { AdminTicketControls } from "./AdminTicketControls";

export const metadata = { title: "Support ticket" };

export default async function AdminTicketPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const { id } = await params;
  await syncTicketUpdatesQuietly();
  const t = /^[A-Za-z0-9_.-]{1,120}$/.test(id) ? await getTicket(id) : null;
  if (!t) notFound();
  return (
    <div className="stack">
      <PageHeader title={`${ticketRef(t)} · ${t.title}`} crumbs={[{ href: "/admin/tickets", label: "Support tickets" }]} />
      {t.syncError && <Alert tone="warn" title="A developer update could not be applied">{t.syncError}</Alert>}
      <AdminTicketControls id={t.id} rev={t._rev} status={t.status} />
      <TicketSummary t={t} />
      <TicketTimeline t={t} />
    </div>
  );
}
