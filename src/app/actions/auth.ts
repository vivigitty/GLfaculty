"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { loginFaculty, loginStaff, logout } from "@/server/auth/core";
import { RESET_REQUEST_MESSAGE, completeResearchReset, requestResearchReset } from "@/server/auth/researchReset";
import { HOME, LOGIN, clearSessionCookie, clientIp, currentToken, setSessionCookie } from "@/server/auth/session";

export type LoginState = { error?: string };

const facultyForm = z.object({ facultyId: z.string().min(1).max(120), code: z.string().min(1).max(100) });
const adminForm = z.object({ username: z.string().min(1).max(100), password: z.string().min(1).max(200) });

export async function facultyLoginAction(_prev: LoginState, form: FormData): Promise<LoginState> {
  const v = facultyForm.safeParse({ facultyId: form.get("facultyId"), code: form.get("code") });
  if (!v.success) return { error: "Select your name and enter your access code." };
  const res = await loginFaculty(v.data.facultyId, v.data.code, await clientIp());
  if (!res.ok) return { error: res.error };
  await setSessionCookie("FACULTY", res.token, res.session.expiresAt);
  redirect("/faculty");
}

async function staffLogin(role: "ADMIN" | "RESEARCH", form: FormData): Promise<LoginState> {
  const v = adminForm.safeParse({ username: form.get("username"), password: form.get("password") });
  if (!v.success) return { error: "Enter your username and password." };
  const res = await loginStaff(role, v.data.username, v.data.password, await clientIp());
  if (!res.ok) return { error: res.error };
  await setSessionCookie(role, res.token, res.session.expiresAt);
  redirect(HOME[role]);
}

export async function adminLoginAction(_prev: LoginState, form: FormData): Promise<LoginState> {
  return staffLogin("ADMIN", form);
}

export async function researchLoginAction(_prev: LoginState, form: FormData): Promise<LoginState> {
  return staffLogin("RESEARCH", form);
}

/** Signs out of one role only; sessions for the other roles in the same browser are not affected. */
export async function logoutAction(role: "ADMIN" | "RESEARCH" | "FACULTY"): Promise<void> {
  const r = role === "ADMIN" || role === "RESEARCH" ? role : "FACULTY";
  await logout(await currentToken(r));
  await clearSessionCookie(r);
  redirect(LOGIN[r]);
}

// ------------------------------------------------------------------ Research password reset (by email)

export type ResetRequestState = { sent?: boolean; message?: string };
export type ResetState = { error?: string; done?: boolean };

/** Always answers with the same neutral message; nothing on the page reveals what happened. */
export async function requestResearchResetAction(_prev: ResetRequestState, _form: FormData): Promise<ResetRequestState> {
  await requestResearchReset(await clientIp());
  return { sent: true, message: RESET_REQUEST_MESSAGE };
}

const resetForm = z.object({ token: z.string().max(200), password: z.string().max(400), confirm: z.string().max(400) });

export async function completeResearchResetAction(_prev: ResetState, form: FormData): Promise<ResetState> {
  const v = resetForm.safeParse({ token: form.get("token") ?? "", password: form.get("password") ?? "", confirm: form.get("confirm") ?? "" });
  if (!v.success) return { error: "Enter the new password twice." };
  const res = await completeResearchReset(v.data.token, v.data.password, v.data.confirm, await clientIp());
  return res.ok ? { done: true } : { error: res.error };
}
