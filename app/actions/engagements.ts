"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import {
  recordDocuSignSendFailure,
  sendDocuSignForEngagement,
  shouldSendDocuSignOnSubmit,
} from "@/lib/docusign-send";
import {
  applySignedArtifact,
  applySubmit,
  artifactFromUpload,
  canCustomerEdit,
  EngagementError,
} from "@/lib/engagement";
import { persistExecutedAgreement } from "@/lib/executed-agreement";
import { persistReservationLetter } from "@/lib/reservation-letter-persist";
import { persistAndNotifyNewEngagement } from "@/lib/notify";
import {
  createEngagementRecord,
  getEngagement,
  putUpload,
  saveEngagement,
  updateEngagement,
} from "@/lib/store";
import { hasPdfMagicBytes } from "@/lib/http";
import { originalFileName } from "@/lib/storage/names";
import { honeypotTripped } from "@/lib/intake-spam";
import { completeDraftSafely, INTAKE_DRAFT_FORM_FIELD } from "@/lib/intake-drafts";
import {
  clientKey,
  INTAKE_SUBMIT_RULE,
  rateLimitStatus,
  recordRateLimitHit,
} from "@/lib/security-state";
import { verifyTurnstile } from "@/lib/turnstile";
import {
  flattenZodErrors,
  formDataToObject,
  intakeSchema,
  publicIntakeFields,
} from "@/lib/validation";
import type { SigningMethod } from "@/lib/types";

export type ActionState = {
  error?: string;
  fieldErrors?: Record<string, string>;
};

export async function createEngagement(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const rawIp = (await headers()).get("cf-connecting-ip");
  const ip = clientKey(rawIp);

  // Spam trap filled: pretend success, store nothing.
  if (honeypotTripped(formData)) {
    console.warn(`[intake] honeypot tripped ip=${ip}; submission dropped`);
    redirect("/intake?received=1");
  }

  const parsed = intakeSchema.safeParse(formDataToObject(formData));
  if (!parsed.success) {
    return {
      error: "Please correct the highlighted fields.",
      fieldErrors: flattenZodErrors(parsed.error),
    };
  }

  // Checked after field validation so a field error does not burn the token.
  const human = await verifyTurnstile(formData, { remoteIp: rawIp });
  if (!human.ok) {
    return { error: human.error };
  }

  // 10 accepted submissions per IP per hour.
  const limitKey = `intake:${ip}`;
  if ((await rateLimitStatus(limitKey, INTAKE_SUBMIT_RULE)).blocked) {
    console.warn(`[intake] rate limit reached ip=${ip}`);
    return { error: "Too many submissions from this connection. Please try again later." };
  }
  await recordRateLimitHit(limitKey, INTAKE_SUBMIT_RULE);

  const { adminOversightEnabled } = await import("@/lib/feature-flags");
  const engagement = await persistAndNotifyNewEngagement(async () => {
    if (!adminOversightEnabled()) {
      return createEngagementRecord(publicIntakeFields(parsed.data));
    }
    const { loadDefaultRates } = await import("@/lib/admin/settings");
    const { snapshotRatesAtIntake } = await import("@/lib/admin/rate-snapshots");
    const rates = await loadDefaultRates();
    const created = await createEngagementRecord(publicIntakeFields(parsed.data, rates));
    await snapshotRatesAtIntake(created);
    return (await getEngagement(created.id)) ?? created;
  });
  // Mark the visitor's autosaved draft completed. Never throws.
  await completeDraftSafely(formData.get(INTAKE_DRAFT_FORM_FIELD), engagement.id);
  redirect(`/engagements/${engagement.id}`);
}

export async function updateIntake(
  engagementId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const engagement = await getEngagement(engagementId);
  if (!engagement) {
    return { error: "Engagement not found." };
  }
  if (!canCustomerEdit(engagement.status)) {
    return { error: "This engagement can no longer be edited." };
  }

  const parsed = intakeSchema.safeParse(formDataToObject(formData));
  if (!parsed.success) {
    return {
      error: "Please correct the highlighted fields.",
      fieldErrors: flattenZodErrors(parsed.error),
    };
  }

  await saveEngagement({
    ...engagement,
    intake: {
      ...publicIntakeFields(parsed.data, {
        adultRate: engagement.intake.perGtRate,
        juvenileRate: engagement.intake.juvenileRate,
      }),
      perGtRate: engagement.intake.perGtRate,
      juvenileRate: engagement.intake.juvenileRate,
    },
  });
  revalidatePath(`/engagements/${engagementId}`);
  redirect(`/engagements/${engagementId}`);
}

export async function submitEngagement(
  engagementId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const engagement = await getEngagement(engagementId);
  if (!engagement) {
    return { error: "Engagement not found." };
  }

  const method = formData.get("signingMethod");
  if (method !== "docusign" && method !== "manual") {
    return { error: "Choose DocuSign or a manual PDF signature." };
  }

  try {
    let next = applySubmit(engagement, method as SigningMethod);
    // Persist submit before populate + DocuSign so a Worker CPU limit or
    // DocuSign 400 does not roll the engagement back to Draft.
    await saveEngagement(next);
    if (shouldSendDocuSignOnSubmit(next)) {
      try {
        next = await sendDocuSignForEngagement(next);
        const { engagementRates } = await import("@/lib/agent/rates");
        const documentRates = engagementRates(next);
        next = await updateEngagement(engagementId, (current) => {
          const currentRates = engagementRates(current);
          const mismatch =
            currentRates.adultRate !== documentRates.adultRate ||
            currentRates.juvenileRate !== documentRates.juvenileRate;
          return {
            ...current,
            docusign: {
              ...next.docusign,
              envelopeId: next.docusign.envelopeId ?? current.docusign.envelopeId,
            },
            status: current.status === "pending_review" && next.status === "accepted" ? "accepted" : current.status,
            acceptedAt: current.acceptedAt ?? next.acceptedAt,
            docusignSendStartedAt: null,
            adminSendFlag: mismatch
              ? `The DocuSign document used adult ${documentRates.adultRate} and juvenile ${documentRates.juvenileRate}, but this deal now shows adult ${currentRates.adultRate} and juvenile ${currentRates.juvenileRate}.`
              : current.adminSendFlag ?? null,
          };
        }, 20);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Unable to send DocuSign envelope.";
        const failed = recordDocuSignSendFailure(next, message, "intake_submit");
        next = await updateEngagement(engagementId, (current) => ({
          ...current,
          docusign: failed.docusign,
          docusignSendStartedAt: null,
        }), 20);
      }
    }
  } catch (error) {
    return {
      error: error instanceof EngagementError ? error.message : "Unable to submit.",
    };
  }

  revalidatePath(`/engagements/${engagementId}`);
  revalidatePath("/admin");
  redirect(`/engagements/${engagementId}`);
}

export async function uploadSignedCopy(
  engagementId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const engagement = await getEngagement(engagementId);
  if (!engagement) {
    return { error: "Engagement not found." };
  }
  if (engagement.status === "declined") {
    return { error: "A declined engagement cannot accept a signed copy." };
  }

  const file = formData.get("signedPdf");
  if (!(file instanceof File) || file.size === 0) {
    return { error: "Choose a signed PDF to upload." };
  }
  if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
    return { error: "Upload a PDF file." };
  }
  if (file.size > 10 * 1024 * 1024) {
    return { error: "Signed PDFs must be 10 MB or smaller." };
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!hasPdfMagicBytes(bytes)) {
    return { error: "That file is not a valid PDF. Upload the signed agreement as a PDF." };
  }

  const storedName = `${engagement.id}-signed.pdf`;
  await putUpload(storedName, bytes);

  const next = applySignedArtifact(
    engagement,
    artifactFromUpload({
      filename: originalFileName(file.name),
      storedName,
      source: "manual_upload",
      mimeType: "application/pdf",
      sizeBytes: file.size,
    }),
  );
  await persistExecutedAgreement(next);
  const withLetter =
    next.status === "executed"
      ? await persistReservationLetter(next, "seller_sign")
      : next;
  await saveEngagement(withLetter);

  revalidatePath(`/engagements/${engagementId}`);
  revalidatePath(`/admin/engagements/${engagementId}`);
  revalidatePath("/admin");
  redirect(`/engagements/${engagementId}`);
}
