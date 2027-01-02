import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { AgentSignInForm } from "@/components/agent-sign-in-form";
import { BrandMark } from "@/components/brand-mark";
import { agentPortalEnabled, firmsEnabled } from "@/lib/feature-flags";
import { AGENT_COOKIE, readAgentSession } from "@/lib/agent/service";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Agent sign in",
};

export default async function AgentSignInPage() {
  if (!agentPortalEnabled()) {
    notFound();
  }
  const jar = await cookies();
  if (await readAgentSession(jar.get(AGENT_COOKIE)?.value)) {
    redirect(firmsEnabled() ? "/agent/engagements" : "/agent/permits");
  }
  return (
    <main className="flex min-h-screen items-center justify-center bg-paper px-5 py-16">
      <div className="surface-card w-full max-w-md p-8">
        <BrandMark className="h-14 w-auto" decorative={false} />
        <h1 className="type-h2 mt-5 text-forest">Agent sign in</h1>
        <p className="mt-2 text-sm leading-6 text-muted">
          Enter the email Canaan Preserve has on file for your agent login. We will send a
          single-use sign-in link.
        </p>
        <AgentSignInForm />
      </div>
    </main>
  );
}
