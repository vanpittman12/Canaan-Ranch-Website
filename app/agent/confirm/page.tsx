import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AgentConfirmForm } from "@/components/agent-confirm-form";
import { BrandMark } from "@/components/brand-mark";
import { agentPortalEnabled } from "@/lib/feature-flags";
import { peekLoginToken } from "@/lib/agent/service";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Confirm agent sign in",
};

export default async function AgentConfirmPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  if (!agentPortalEnabled()) {
    notFound();
  }
  const { token } = await searchParams;
  const valid = token ? await peekLoginToken(token) : null;
  return (
    <main className="flex min-h-screen items-center justify-center bg-paper px-5 py-16">
      <div className="surface-card w-full max-w-md p-8">
        <BrandMark className="h-14 w-auto" decorative={false} />
        <h1 className="type-h2 mt-5 text-forest">Confirm sign in</h1>
        {valid && token ? (
          <>
            <p className="mt-2 text-sm leading-6 text-muted">
              Mail scanners can open links automatically. Press the button to finish signing in.
              This link works once.
            </p>
            <AgentConfirmForm token={token} />
          </>
        ) : (
          <p className="mt-2 text-sm leading-6 text-muted">
            This sign-in link is invalid or has expired. Request a new link from the agent sign-in
            page.
          </p>
        )}
      </div>
    </main>
  );
}
