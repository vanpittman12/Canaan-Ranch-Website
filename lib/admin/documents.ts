import { generatePopulatedAgreement } from "../agreement-populate";
import { executedAgreementStoredName } from "../executed-agreement";
import { getUpload } from "../store";
import type { Engagement } from "../types";

export type AdminDocument = {
  kind: "word-stored" | "word-regenerated" | "signed" | "letter";
  label: string;
  filename: string;
  available: boolean;
  regenerated: boolean;
};

export async function listAdminDocuments(engagement: Engagement): Promise<AdminDocument[]> {
  const storedWord = await getUpload(executedAgreementStoredName(engagement.id));
  const docs: AdminDocument[] = [
    {
      kind: "word-stored",
      label: storedWord
        ? "Word copy saved at signing"
        : "Word copy saved at signing (not on file)",
      filename: `${engagement.reference}-saved-agreement.docx`,
      available: Boolean(storedWord),
      regenerated: false,
    },
    {
      kind: "word-regenerated",
      label: "Regenerated Word agreement (not the signed copy)",
      filename: `${engagement.reference}-regenerated-agreement.docx`,
      available: true,
      regenerated: true,
    },
  ];
  if (engagement.signedArtifact) {
    docs.push({
      kind: "signed",
      label: "Signed PDF",
      filename: engagement.signedArtifact.filename,
      available: true,
      regenerated: false,
    });
  }
  if (engagement.reservationLetter.storedName) {
    docs.push({
      kind: "letter",
      label: "Reservation letter",
      filename:
        engagement.reservationLetter.filename ??
        `${engagement.reference}-gopher-tortoise-acceptance-letter.pdf`,
      available: true,
      regenerated: false,
    });
  }
  return docs;
}

export async function loadAdminDocument(engagement: Engagement, kind: AdminDocument["kind"]) {
  if (kind === "word-stored") {
    const bytes = await getUpload(executedAgreementStoredName(engagement.id));
    if (!bytes) {
      return null;
    }
    return {
      bytes,
      filename: `${engagement.reference}-saved-agreement.docx`,
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      regenerated: false,
    };
  }
  if (kind === "word-regenerated") {
    const populated = await generatePopulatedAgreement(engagement);
    return {
      bytes: populated.bytes,
      filename: `${engagement.reference}-regenerated-agreement.docx`,
      mimeType: populated.mimeType,
      regenerated: true,
    };
  }
  if (kind === "signed") {
    if (!engagement.signedArtifact) {
      return null;
    }
    const bytes = await getUpload(engagement.signedArtifact.storedName);
    if (!bytes) {
      return null;
    }
    return {
      bytes,
      filename: engagement.signedArtifact.filename,
      mimeType: "application/pdf",
      regenerated: false,
    };
  }
  if (!engagement.reservationLetter.storedName) {
    return null;
  }
  const bytes = await getUpload(engagement.reservationLetter.storedName);
  if (!bytes) {
    return null;
  }
  return {
    bytes,
    filename:
      engagement.reservationLetter.filename ??
      `${engagement.reference}-gopher-tortoise-acceptance-letter.pdf`,
    mimeType: "application/pdf",
    regenerated: false,
  };
}
