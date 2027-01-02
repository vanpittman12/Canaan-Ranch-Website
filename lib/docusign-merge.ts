import { engagementRates } from "./agent/rates";
import { SEND_TAKEN_OVER } from "./admin/lock";
import { updateEngagement } from "./store";
import type { Engagement } from "./types";

const ENVELOPE_SAVE_ATTEMPTS = 20;

function sendToken(engagement: Pick<Engagement, "docusignSendToken">) {
  return engagement.docusignSendToken ?? null;
}

function ownsSendMarker(
  current: Pick<Engagement, "docusignSendToken">,
  sent: Pick<Engagement, "docusignSendToken">,
) {
  const token = sendToken(sent);
  return Boolean(token) && sendToken(current) === token;
}

function markerTakenOver(
  current: Pick<Engagement, "docusignSendToken" | "docusignSendStartedAt">,
  sent: Pick<Engagement, "docusignSendToken">,
) {
  const sentToken = sendToken(sent);
  const currentToken = sendToken(current);
  return Boolean(sentToken && currentToken && currentToken !== sentToken);
}

function mergeEnvelope(
  current: Engagement,
  sent: Pick<Engagement, "docusign" | "status" | "acceptedAt" | "intake" | "docusignSendToken">,
  flag?: string | null,
) {
  const documentRates = engagementRates(sent as Engagement);
  const currentRates = engagementRates(current);
  const mismatch =
    Boolean(sent.docusign.envelopeId) &&
    (currentRates.adultRate !== documentRates.adultRate ||
      currentRates.juvenileRate !== documentRates.juvenileRate);
  const takenOver = markerTakenOver(current, sent);
  const ownsMarker = ownsSendMarker(current, sent);
  const envelopeId = sent.docusign.envelopeId ?? current.docusign.envelopeId;
  return {
    ...current,
    status:
      current.status === "pending_review" && sent.status === "accepted"
        ? "accepted"
        : current.status,
    acceptedAt: current.acceptedAt ?? sent.acceptedAt,
    docusign: {
      ...sent.docusign,
      envelopeId,
      status: envelopeId ? sent.docusign.status : current.docusign.status,
      sentAt: sent.docusign.sentAt ?? current.docusign.sentAt,
    },
    docusignSendStartedAt: ownsMarker ? null : current.docusignSendStartedAt,
    docusignSendToken: ownsMarker ? null : current.docusignSendToken,
    adminSendFlag: takenOver
      ? SEND_TAKEN_OVER
      : flag ??
        (mismatch
          ? `The DocuSign document used adult ${documentRates.adultRate} and juvenile ${documentRates.juvenileRate}, but this deal now shows adult ${currentRates.adultRate} and juvenile ${currentRates.juvenileRate}.`
          : current.adminSendFlag ?? null),
  };
}

/** Save a sent envelope. Retries, then retries again and flags the deal. Never drops a sent envelope id. */
export async function persistDocuSignSendResult(
  engagementId: string,
  sent: Pick<Engagement, "docusign" | "status" | "acceptedAt" | "intake" | "docusignSendToken">,
) {
  try {
    return await updateEngagement(
      engagementId,
      (current) => mergeEnvelope(current, sent),
      ENVELOPE_SAVE_ATTEMPTS,
    );
  } catch (error) {
    console.error("[docusign] could not store the sent envelope", {
      engagementId,
      envelopeId: sent.docusign.envelopeId,
      error,
    });
    try {
      return await updateEngagement(
        engagementId,
        (current) =>
          mergeEnvelope(
            current,
            sent,
            sent.docusign.envelopeId
              ? "DocuSign sent an envelope, but saving it needed another try. Check the envelope id on this deal."
              : current.adminSendFlag,
          ),
        ENVELOPE_SAVE_ATTEMPTS,
      );
    } catch (retryError) {
      console.error("[docusign] envelope id was not saved", {
        engagementId,
        envelopeId: sent.docusign.envelopeId,
        error: retryError,
      });
      throw retryError;
    }
  }
}
