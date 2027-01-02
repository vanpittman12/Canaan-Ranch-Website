/**
 * Shared DocuSign send used by public intake submit and admin Resend/Accept.
 * Populate Van’s Word file, then sendEnvelope (live when DOCUSIGN_ENABLED=true,
 * otherwise a local stub). Never throws past the caller — actions persist first.
 */
import { generatePopulatedAgreement } from "./agreement-populate";
import {
  buildEnvelopeRecipients,
  isDocuSignEnabled,
  sendEnvelope,
  type DocuSignHttp,
} from "./docusign";
import { engagementRates } from "./agent/rates";
import { sendInProgress, termsLockMessage } from "./admin/lock";
import { applyDocuSignSent } from "./engagement";
import { getEngagement, updateEngagement } from "./store";
import type { Engagement } from "./types";

export function shouldSendDocuSignOnSubmit(
  engagement: Pick<Engagement, "signingMethod" | "docusign">,
) {
  return (
    engagement.signingMethod === "docusign" && !engagement.docusign.envelopeId
  );
}

export function recordDocuSignSendFailure(
  engagement: Engagement,
  message: string,
  source: "intake_submit" | "accept" | "resend",
): Engagement {
  const prefix =
    source === "intake_submit"
      ? "DocuSign send failed after intake submit"
      : source === "accept"
        ? "DocuSign send failed after Accept"
        : "DocuSign resend failed";
  return {
    ...engagement,
    docusign: {
      ...engagement.docusign,
      lastMessage: `${prefix}: ${message}`,
    },
    updatedAt: new Date().toISOString(),
  };
}

function newSendToken() {
  return crypto.randomUUID();
}

async function claimDocuSignSend(engagement: Engagement) {
  const token = newSendToken();
  const existing = await getEngagement(engagement.id);
  if (!existing) {
    return {
      ...engagement,
      docusignSendStartedAt: new Date().toISOString(),
      docusignSendToken: token,
    };
  }
  return updateEngagement(engagement.id, (current) => {
    if (current.docusign.envelopeId) {
      throw new Error("An envelope was already sent. Use Refresh status instead.");
    }
    if (sendInProgress(current)) {
      throw new Error(termsLockMessage(current));
    }
    return {
      ...current,
      docusignSendStartedAt: new Date().toISOString(),
      docusignSendToken: token,
    };
  });
}

export async function clearDocuSignSendClaim(engagementId: string, token?: string | null) {
  const existing = await getEngagement(engagementId);
  if (!existing || !token) {
    return;
  }
  await updateEngagement(engagementId, (current) => {
    if (current.docusignSendToken !== token) {
      return current;
    }
    return {
      ...current,
      docusignSendStartedAt: current.docusign.envelopeId ? current.docusignSendStartedAt : null,
      docusignSendToken: current.docusign.envelopeId ? current.docusignSendToken : null,
    };
  });
}

export async function sendDocuSignForEngagement(
  engagement: Engagement,
  http?: DocuSignHttp,
): Promise<Engagement> {
  const claimed = await claimDocuSignSend(engagement);
  try {
    const populated = await generatePopulatedAgreement(claimed);
    const sent = await sendEnvelope(
      {
        engagementId: claimed.id,
        reference: claimed.reference,
        recipients: buildEnvelopeRecipients(claimed.intake),
        document: {
          name: populated.filename,
          bytes: populated.bytes,
          fileExtension: populated.fileExtension,
        },
      },
      http,
    );
    const sentEngagement = applyDocuSignSent(
      claimed,
      sent.envelopeId,
      sent.message,
      sent.mode,
      sent.recipients,
    );
    return {
      ...sentEngagement,
      docusignSendStartedAt: claimed.docusignSendStartedAt,
      docusignSendToken: claimed.docusignSendToken,
    };
  } catch (error) {
    await clearDocuSignSendClaim(claimed.id, claimed.docusignSendToken);
    throw error;
  }
}

export function documentRatesForSend(engagement: Engagement) {
  return engagementRates(engagement);
}

/** Live vs stub is sendEnvelope’s job; this only answers whether submit should call it. */
export function docusignSubmitWillUseLiveApi() {
  return isDocuSignEnabled();
}
