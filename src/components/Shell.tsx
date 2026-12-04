import Link from "next/link";
import { logoutAction } from "@/app/actions/auth";
import { NavLinks } from "./NavLinks";

const ROLE_OF = { Admin: "ADMIN", Research: "RESEARCH", Faculty: "FACULTY" } as const;
const HOME_OF = { Admin: "/admin", Research: "/research", Faculty: "/faculty" } as const;

export function Shell({ who, role, links, actions, children }: { who: string; role: keyof typeof ROLE_OF; links: { href: string; label: string }[]; actions?: React.ReactNode; children: React.ReactNode }) {
  // More links than fit beside the brand and user box: give navigation its own row.
  const stacked = links.length > 5;
  return (
    <>
      <header className="topbar">
        <div className={stacked ? "topbar-inner stacked" : "topbar-inner"}>
          <Link href={HOME_OF[role]} className="brand">
            <span className="brand-mark" aria-hidden>
              RTS
            </span>
            <span>
              RTS Portal
              <small>Research · Teaching · Service</small>
            </span>
          </Link>
          <NavLinks links={links} />
          <div className="userbox">
            {actions}
            <span>
              {who} <span style={{ opacity: 0.7 }}>· {role === "Research" ? "Research team" : role}</span>
            </span>
            <form action={logoutAction.bind(null, ROLE_OF[role])}>
              <button type="submit">Sign out</button>
            </form>
          </div>
        </div>
      </header>
      <main className={stacked ? "page shell-stacked" : "page"}>{children}</main>
    </>
  );
}
