import Link from "next/link";
import { MIN_PASSWORD_LENGTH } from "@/server/auth/researchReset";
import { AuthShell } from "../AuthShell";
import { ResetForm } from "./ResetForm";

export const metadata = { title: "Choose a new Research password" };
export const dynamic = "force-dynamic";

export default function ResearchResetPage() {
  return (
    <AuthShell>
      <div>
        <h1>Choose a new Research password</h1>
        <p className="muted small" style={{ marginTop: 4 }}>
          Everyone signed in as Research will be signed out once the password changes.
        </p>
      </div>
      <ResetForm minLength={MIN_PASSWORD_LENGTH} />
      <Link href="/login?role=research" className="small">
        ← Back to Research sign-in
      </Link>
    </AuthShell>
  );
}
