import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { LegalPage } from "@/components/legal-page";
import { brand } from "@/lib/brand";
import { agentPortalEnabled, fwcMatchEnabled } from "@/lib/feature-flags";
import { PRIVACY_DESCRIPTION, pageShareMetadata } from "@/lib/site";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Privacy",
  ...pageShareMetadata("/privacy", "Privacy", PRIVACY_DESCRIPTION),
};

export default async function PrivacyPage() {
  await connection();
  const portalOn = agentPortalEnabled();
  const fwcOn = fwcMatchEnabled();
  return (
    <LegalPage title="Privacy">
      <p>
        Canaan Preserve uses the details you submit on{" "}
        <Link href="/intake" prefetch={false} className="text-forest underline underline-offset-2">
          intake
        </Link>{" "}
        to populate your relocation agreement and to contact you about that reservation.
        We do not sell this information.
      </p>
      <p>
        If you start the intake form and enter an email or phone number, what you have typed so far
        is saved as you go, even if you do not finish. That lets Canaan Preserve follow up with you
        about an unfinished reservation. Unfinished intake information is deleted after 90 days
        without activity.
      </p>
      {portalOn ? (
        <>
          <p>
            Canaan Preserve agents who work with us can sign in with a single-use email link and
            record tortoise deliveries for the permits assigned to them. Each agent sees only the
            permits assigned to that login, including the buyer name. They do not see buyer contact
            details, contract files, rates, or invoice amounts.
          </p>
          <p>
            When a delivery is accepted, Canaan Preserve creates an invoice in QuickBooks Online for
            the buyer. That invoice includes the buyer name, permit number, Canaan Preserve reference,
            tortoise counts, and amounts. QuickBooks is used for accounting. Canaan Preserve does not
            email the invoice to the buyer from this site.
          </p>
        </>
      ) : null}
      {fwcOn ? (
        <p>We check permit numbers against FWC permit records.</p>
      ) : null}
      <p>
        Questions:{" "}
        <a className="text-forest underline underline-offset-2" href={`mailto:${brand.email}`}>
          {brand.email}
        </a>
        .
      </p>
      <p>This page is a short summary, not a complete privacy policy.</p>
    </LegalPage>
  );
}
