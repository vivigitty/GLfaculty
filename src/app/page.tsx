import { redirect } from "next/navigation";
import { HOME, getAuth } from "@/server/auth/session";

export const dynamic = "force-dynamic";

export default async function Home() {
  const auth = await getAuth();
  redirect(!auth ? "/login" : HOME[auth.session.role]);
}
