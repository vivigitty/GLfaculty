import Link from "next/link";
import { researchResetConfigured } from "@/server/auth/researchReset";
import { AuthShell } from "../AuthShell";
import { ForgotForm } from "./ForgotForm";

export const metadata = { title: "Reset Research password" };
export const dynamic = "force-dynamic";

export default function ResearchForgotPage() {
  const configured = researchResetConfigured();
  return (
    <AuthShell>
      <div>
        <h1>Reset Research password</h1>
        <p className="muted small" style={{ marginTop: 4 }}>
          For the Research team login only. The link is emailed to the Research team&apos;s own recovery address, not to the RTS Admin.
        </p>
      </div>
      {configured ? (
        <ForgotForm />
      ) : (
        <div className="alert alert-info">
          Email password reset is not set up for the Research login. Ask whoever runs the RTS server to reset it.
        </div>
      )}
      <Link href="/login?role=research" className="small">
        ← Back to Research sign-in
      </Link>
    </AuthShell>
  );
}
