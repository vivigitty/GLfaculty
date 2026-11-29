import Link from "next/link";
import { redirect } from "next/navigation";
import { facultyLoginOptions } from "@/server/services/faculty";
import { HOME, getAuthFor } from "@/server/auth/session";
import { LoginForms } from "./LoginForms";

export const metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ role?: string }> }) {
  const { role } = await searchParams;
  const chosen = role === "admin" ? "ADMIN" : role === "research" ? "RESEARCH" : "FACULTY";
  // Only skip the form when already signed in for the role being chosen; other roles can still sign in.
  if (await getAuthFor(chosen)) redirect(HOME[chosen]);
  const options = chosen === "FACULTY" ? await facultyLoginOptions() : [];
  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <span className="brand">
            <span className="brand-mark" aria-hidden>
              RTS
            </span>
            <span>
              RTS Portal<small>Research · Teaching · Service</small>
            </span>
          </span>
        </div>
      </header>
      <div className="login-wrap">
        <div className="card login-card">
          <div className="card-body stack">
            <div>
              <h1>Sign in</h1>
              <p className="muted small" style={{ marginTop: 4 }}>
                Annual RTS submission and review.
              </p>
            </div>
            <div className="seg" role="navigation" aria-label="Choose role">
              <Link href="/login" aria-current={chosen === "FACULTY" ? "page" : undefined}>
                Faculty
              </Link>
              <Link href="/login?role=research" aria-current={chosen === "RESEARCH" ? "page" : undefined}>
                Research
              </Link>
              <Link href="/login?role=admin" aria-current={chosen === "ADMIN" ? "page" : undefined}>
                Admin
              </Link>
            </div>
            <LoginForms role={chosen} options={options} />
          </div>
        </div>
      </div>
    </>
  );
}
