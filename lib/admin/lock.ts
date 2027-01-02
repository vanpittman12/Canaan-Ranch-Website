import type { Engagement } from "../types";

export const AMENDMENT_NEEDED =
  "DocuSign has already been sent. Rates and terms cannot be edited. An amendment is needed.";

/** Once DocuSign has been sent, rates and terms stay locked. */
export function docusignHasBeenSent(engagement: Pick<Engagement, "docusign">) {
  return Boolean(engagement.docusign.envelopeId || engagement.docusign.sentAt);
}

export function termsAreLocked(engagement: Pick<Engagement, "docusign">) {
  return docusignHasBeenSent(engagement);
}
