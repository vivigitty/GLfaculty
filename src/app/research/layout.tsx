import { requireResearch } from "@/server/auth/session";
import { Shell } from "@/components/Shell";

export const dynamic = "force-dynamic";

export default async function ResearchLayout({ children }: { children: React.ReactNode }) {
  const { actor } = await requireResearch();
  return (
    <Shell who={actor.ref} role="Research" links={[{ href: "/research", label: "Research verification" }]}>
      {children}
    </Shell>
  );
}
