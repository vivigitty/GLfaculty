"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/** Top-bar button on every Admin page: raises a bug / enhancement ticket for the developer, noting the page it came from. */
export function ReportIssueButton() {
  const path = usePathname();
  const from = path.startsWith("/admin/tickets") ? "" : `?from=${encodeURIComponent(path)}`;
  return (
    <Link href={`/admin/tickets/new${from}`} className="report-issue" title="Report a bug or request an enhancement">
      Report an issue
    </Link>
  );
}
