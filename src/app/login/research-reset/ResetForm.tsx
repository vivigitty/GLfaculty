"use client";

import Link from "next/link";
import { useActionState, useEffect, useState } from "react";
import { completeResearchResetAction, type ResetState } from "@/app/actions/auth";

/**
 * The token arrives in the URL fragment (#token=…), which the browser never sends to the server,
 * so it does not end up in access logs. It is read here and posted with the form.
 */
export function ResetForm({ minLength }: { minLength: number }) {
  const [state, action, pending] = useActionState<ResetState, FormData>(completeResearchResetAction, {});
  const [token, setToken] = useState<string | null>(null);

  useEffect(() => {
    const read = () => {
      const t = new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "";
      // Keep a token already read: the effect can run twice, and the hash is cleared below.
      setToken((prev) => t || prev || "");
      // Drop the token from the address bar and browser history.
      if (t) window.history.replaceState(null, "", window.location.pathname);
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);

  if (state.done) {
    return (
      <div className="stack">
        <div className="alert alert-ok" role="status">
          The Research password has been changed. A confirmation email has been sent to the Research team.
        </div>
        <Link href="/login?role=research" className="btn btn-primary btn-block">
          Sign in as Research team
        </Link>
      </div>
    );
  }
  if (token === null) return <p className="muted small">Loading…</p>;
  if (!token) {
    return (
      <div className="alert alert-bad" role="alert">
        <span>
          This page needs the link from the reset email. <Link href="/login/research-forgot">Request a new link</Link>.
        </span>
      </div>
    );
  }
  return (
    <form action={action} className="stack" noValidate>
      {state.error && (
        <div className="alert alert-bad" role="alert">
          <span>
            {state.error} <Link href="/login/research-forgot">Request a new link</Link>.
          </span>
        </div>
      )}
      <input type="hidden" name="token" value={token} />
      <div className="field">
        <label htmlFor="password">New password</label>
        <input id="password" name="password" type="password" className="input" autoComplete="new-password" minLength={minLength} required />
        <span className="hint">At least {minLength} characters.</span>
      </div>
      <div className="field">
        <label htmlFor="confirm">Repeat new password</label>
        <input id="confirm" name="confirm" type="password" className="input" autoComplete="new-password" minLength={minLength} required />
      </div>
      <button className="btn btn-primary btn-block" disabled={pending}>
        {pending ? "Saving…" : "Set new password"}
      </button>
    </form>
  );
}
