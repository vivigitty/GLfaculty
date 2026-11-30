"use client";

import { useActionState } from "react";
import { requestResearchResetAction, type ResetRequestState } from "@/app/actions/auth";

export function ForgotForm() {
  const [state, action, pending] = useActionState<ResetRequestState, FormData>(requestResearchResetAction, {});
  if (state.sent) {
    return (
      <div className="alert alert-ok" role="status">
        {state.message}
      </div>
    );
  }
  return (
    <form action={action} className="stack">
      <p className="small">We&apos;ll send a single-use link that lets you choose a new Research password. It expires after 30 minutes.</p>
      <button className="btn btn-primary btn-block" disabled={pending}>
        {pending ? "Sending…" : "Email me a reset link"}
      </button>
    </form>
  );
}
