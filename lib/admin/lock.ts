import type { Engagement } from "../types";

export const AMENDMENT_NEEDED =
  "DocuSign has already been sent. Rates and terms cannot be edited. An amendment is needed.";

export const SEND_IN_PROGRESS =
  "DocuSign send in progress, try again in a minute";

export const SEND_TAKEN_OVER =
  "A DocuSign send finished after another send took over the deal. Check the envelope on this deal.";

export const SEND_LOCK_MS = 10 * 60 * 1000;

/** Once DocuSign has been sent, rates and terms stay locked. */
export function docusignHasBeenSent(engagement: Pick<Engagement, "docusign">) {
  return Boolean(engagement.docusign.envelopeId || engagement.docusign.sentAt);
}

export function sendInProgress(
  engagement: Pick<Engagement, "docusignSendStartedAt" | "docusign">,
  now = Date.now(),
) {
  if (docusignHasBeenSent(engagement) || !engagement.docusignSendStartedAt) {
    return false;
  }
  const started = Date.parse(engagement.docusignSendStartedAt);
  return Number.isFinite(started) && now - started < SEND_LOCK_MS;
}

export function termsAreLocked(
  engagement: Pick<Engagement, "docusign" | "docusignSendStartedAt">,
  now = Date.now(),
) {
  return docusignHasBeenSent(engagement) || sendInProgress(engagement, now);
}

export function termsLockMessage(
  engagement: Pick<Engagement, "docusign" | "docusignSendStartedAt">,
) {
  return sendInProgress(engagement) ? SEND_IN_PROGRESS : AMENDMENT_NEEDED;
}
