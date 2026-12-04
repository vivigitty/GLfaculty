import Link from "next/link";
import { requireAdmin } from "@/server/auth/session";
import { CLOSED, listTickets, syncTicketUpdatesQuietly, ticketCounts } from "@/server/services/tickets";
import { Alert, Card, PageHeader, Stat } from "@/components/ui";
import { TicketTable } from "@/components/TicketViews";

export const metadata = { title: "Support tickets" };

export default async function AdminTicketsPage() {
  await requireAdmin();
  await syncTicketUpdatesQuietly();
  const all = await listTickets();
  const n = ticketCounts(all);
  const toTest = all.filter((t) => t.status === "READY_FOR_TEST");
  const withDev = all.filter((t) => t.status === "OPEN" || t.status === "IN_PROGRESS");
  const closed = all.filter((t) => CLOSED.includes(t.status));
  const broken = all.filter((t) => t.syncError);
  return (
    <div className="stack">
      <PageHeader
        title="Support tickets"
        subtitle="Bugs and enhancement requests are emailed to the developer. When a fix is deployed it shows here as ready for testing: test it, then accept or reject it."
        actions={<Link href="/admin/tickets/new" className="btn btn-primary">Report an issue</Link>}
      />
      {broken.length > 0 && (
        <Alert tone="warn" title="Some developer updates could not be applied">
          {broken.map((t) => <div key={t.id} className="small">{t.syncError}</div>)}
        </Alert>
      )}
      <div className="grid-3">
        <Stat label="Ready for you to test" value={n.readyForTest} />
        <Stat label="With the developer" value={n.withDeveloper} sub="Open or in progress" />
        <Stat label="Open in total" value={n.open} />
      </div>
      <Card title="Ready for you to test" subtitle="Try the change in the portal, then accept or reject it." flush>
        <TicketTable tickets={toTest} base="/admin/tickets" empty="Nothing to test." />
      </Card>
      <Card title="With the developer" flush>
        <TicketTable tickets={withDev} base="/admin/tickets" empty="No tickets with the developer." />
      </Card>
      <Card title="Closed" flush>
        <TicketTable tickets={closed} base="/admin/tickets" empty="No closed tickets yet." />
      </Card>
    </div>
  );
}
