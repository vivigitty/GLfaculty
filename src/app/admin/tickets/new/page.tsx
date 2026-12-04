import { requireAdmin } from "@/server/auth/session";
import { PageHeader } from "@/components/ui";
import { NewTicketForm } from "./NewTicketForm";

export const metadata = { title: "Report an issue" };

export default async function NewTicketPage({ searchParams }: { searchParams: Promise<{ from?: string }> }) {
  await requireAdmin();
  const { from } = await searchParams;
  const page = typeof from === "string" && from.startsWith("/") ? from.slice(0, 300) : "";
  return (
    <div className="stack">
      <PageHeader
        title="Report an issue"
        subtitle="Raise a bug or an enhancement request for the developer. You can follow its progress under Support tickets."
        crumbs={[{ href: "/admin/tickets", label: "Support tickets" }]}
      />
      <NewTicketForm pagePath={page} />
    </div>
  );
}
