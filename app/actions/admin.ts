"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import {
  ADMIN_COOKIE,
  createAdminSession,
  passwordsMatch,
  sessionCookieOptions,
  verifyAdminSession,
} from "@/lib/auth";
import { buildStubSignedFilename } from "@/lib/docusign";
import { refreshBlocker, refreshEngagementFromDocuSign } from "@/lib/docusign-refresh";
import {
  recordDocuSignSendFailure,
  sendDocuSignForEngagement,
  shouldSendDocuSignOnSubmit,
} from "@/lib/docusign-send";
import {
  applyDocuSignCompleted,
  applyHideFromLedger,
  applyMarkDeclined,
  applyReview,
  artifactFromUpload,
  EngagementError,
} from "@/lib/engagement";
import { persistExecutedAgreement } from "@/lib/executed-agreement";
import { generateStubSignedPdf } from "@/lib/pdf";
import {
  approveAndSendReservationLetter,
  persistReservationLetter,
} from "@/lib/reservation-letter-persist";
import { getEngagement, putUpload, saveEngagement, updateEngagement } from "@/lib/store";
import {
  ADMIN_LOGIN_RULE,
  bumpAdminSessionVersion,
  clearRateLimit,
  clientKey,
  rateLimitStatus,
  recordRateLimitHit,
} from "@/lib/security-state";
import { verifyTurnstile } from "@/lib/turnstile";
import type { Engagement, ReviewDecision } from "@/lib/types";
import { recordAdminEvent } from "@/lib/admin/events";

export type AdminActionState = {
  error?: string;
};

async function mergeDocuSignSend(
  engagementId: string,
  sent: Pick<Engagement, "docusign" | "status" | "acceptedAt" | "intake">,
) {
  const { engagementRates } = await import("@/lib/agent/rates");
  const documentRates = engagementRates(sent as Engagement);
  try {
    return await updateEngagement(
      engagementId,
      (current) => {
        const currentRates = engagementRates(current);
        const mismatch =
          currentRates.adultRate !== documentRates.adultRate ||
          currentRates.juvenileRate !== documentRates.juvenileRate;
        return {
          ...current,
          status:
            current.status === "pending_review" && sent.status === "accepted"
              ? "accepted"
              : current.status,
          acceptedAt: current.acceptedAt ?? sent.acceptedAt,
          docusign: {
            ...sent.docusign,
            envelopeId: sent.docusign.envelopeId ?? current.docusign.envelopeId,
          },
          docusignSendStartedAt: sent.docusign.envelopeId ? null : current.docusignSendStartedAt,
          adminSendFlag: mismatch
            ? `The DocuSign document used adult ${documentRates.adultRate} and juvenile ${documentRates.juvenileRate}, but this deal now shows adult ${currentRates.adultRate} and juvenile ${currentRates.juvenileRate}.`
            : current.adminSendFlag ?? null,
        };
      },
      20,
    );
  } catch (error) {
    console.error("[docusign] could not store the sent envelope", {
      engagementId,
      envelopeId: sent.docusign.envelopeId,
      error,
    });
    try {
      return await updateEngagement(engagementId, (current) => ({
        ...current,
        docusign: {
          ...current.docusign,
          envelopeId: sent.docusign.envelopeId ?? current.docusign.envelopeId,
          status: sent.docusign.envelopeId ? sent.docusign.status : current.docusign.status,
          sentAt: sent.docusign.sentAt ?? current.docusign.sentAt,
        },
        docusignSendStartedAt: null,
        adminSendFlag:
          "DocuSign sent an envelope, but saving it needed another try. Check the envelope id on this deal.",
      }), 20);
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

export async function requireAdmin() {
  const jar = await cookies();
  if (!(await verifyAdminSession(jar.get(ADMIN_COOKIE)?.value))) {
    redirect("/admin/login");
  }
}

const LOGIN_FAILED_MESSAGE = "Sign-in failed. Check the password and try again later.";
const LOGIN_FAILURE_DELAY_MS = 500;

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function loginAdmin(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  const rawIp = (await headers()).get("cf-connecting-ip");
  const ip = clientKey(rawIp);
  const limitKey = `admin-login:${ip}`;

  // Locked out: same generic message, no password check at all.
  const status = await rateLimitStatus(limitKey, ADMIN_LOGIN_RULE);
  if (status.blocked) {
    console.warn(
      `[admin-login] blocked ip=${ip} failures=${status.count} until=${new Date(status.resetAt).toISOString()}`,
    );
    await delay(LOGIN_FAILURE_DELAY_MS);
    return { error: LOGIN_FAILED_MESSAGE };
  }

  const human = await verifyTurnstile(formData, { remoteIp: rawIp });
  if (!human.ok) {
    return { error: human.error };
  }

  const password = String(formData.get("password") ?? "");
  if (!passwordsMatch(password)) {
    const after = await recordRateLimitHit(limitKey, ADMIN_LOGIN_RULE);
    console.warn(
      `[admin-login] failed attempt ip=${ip} failures=${after.count}/${ADMIN_LOGIN_RULE.limit}${after.blocked ? " (now locked)" : ""}`,
    );
    await delay(LOGIN_FAILURE_DELAY_MS);
    return { error: LOGIN_FAILED_MESSAGE };
  }

  await clearRateLimit(limitKey);
  const jar = await cookies();
  const headerList = await headers();
  jar.set(
    ADMIN_COOKIE,
    await createAdminSession(undefined, {
      userAgent: headerList.get("user-agent"),
      ipRegion: headerList.get("cf-ipcountry") || headerList.get("cf-region"),
    }),
    sessionCookieOptions(),
  );
  redirect("/admin");
}

export async function logoutAdmin() {
  const jar = await cookies();
  const token = jar.get(ADMIN_COOKIE)?.value;
  // Only a valid session may revoke (prevents anonymous logout-spam).
  const { adminOversightEnabled } = await import("@/lib/feature-flags");
  if (await verifyAdminSession(token)) {
    if (adminOversightEnabled()) {
      const { revokeAdminSessionByToken } = await import("@/lib/admin/sessions");
      const { adminSessionIdFromToken } = await import("@/lib/auth");
      await revokeAdminSessionByToken(adminSessionIdFromToken(token));
    } else {
      await bumpAdminSessionVersion();
    }
  }
  jar.delete(ADMIN_COOKIE);
  redirect("/admin/login");
}

export async function reviewEngagement(
  engagementId: string,
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin();
  const engagement = await getEngagement(engagementId);
  if (!engagement) {
    return { error: "Engagement not found." };
  }

  const decision = String(formData.get("decision") ?? "") as ReviewDecision;
  if (!["accept", "request_changes", "decline"].includes(decision)) {
    return { error: "Choose a valid review decision." };
  }

  const note = String(formData.get("note") ?? "");

  let next;
  try {
    next = applyReview(engagement, decision, note);
    // Persist Accept before DOCX populate + DocuSign so a Worker CPU limit or
    // DocuSign 400 does not roll status back to Pending.
    await saveEngagement(next);
    await recordAdminEvent({
      engagementId,
      kind: "review",
      summary: `Review: ${decision.replace("_", " ")}`,
      detail: note || null,
    });
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : "Unable to record the review.",
    };
  }

  if (decision === "accept" && shouldSendDocuSignOnSubmit(next)) {
    try {
      next = await sendDocuSignForEngagement(next);
      next = await mergeDocuSignSend(engagementId, next);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Unable to send DocuSign envelope.";
      // Keep Accepted; surface the send failure for Resend DocuSign.
      next = recordDocuSignSendFailure(next, message, "accept");
      next = await mergeDocuSignSend(engagementId, next);
    }
  }

  if (decision === "accept") {
    next = await persistReservationLetter(
      next,
      next.status === "executed" ? "seller_sign" : "accept",
    );
    await saveEngagement(next);
  }

  revalidatePath("/admin");
  revalidatePath(`/admin/engagements/${engagementId}`);
  revalidatePath(`/engagements/${engagementId}`);
  redirect(`/admin/engagements/${engagementId}`);
}

export async function resendDocuSign(
  engagementId: string,
  previousState: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  void previousState;
  void formData;
  await requireAdmin();
  const engagement = await getEngagement(engagementId);
  if (!engagement) {
    return { error: "Engagement not found." };
  }
  if (engagement.status !== "accepted") {
    return { error: "DocuSign can be resent only while the engagement is Accepted." };
  }
  if (engagement.signingMethod !== "docusign") {
    return { error: "This engagement is not on the DocuSign path." };
  }
  if (engagement.docusign.envelopeId) {
    return { error: "An envelope was already sent. Use Refresh status instead." };
  }

  try {
    const next = await sendDocuSignForEngagement(engagement);
    await mergeDocuSignSend(engagementId, next);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unable to resend DocuSign envelope.";
    await mergeDocuSignSend(engagementId, recordDocuSignSendFailure(engagement, message, "resend"));
    return { error: message };
  }

  revalidatePath("/admin");
  revalidatePath(`/admin/engagements/${engagementId}`);
  revalidatePath(`/engagements/${engagementId}`);
  redirect(`/admin/engagements/${engagementId}`);
}

export async function simulateDocuSignComplete(
  engagementId: string,
  previousState: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  void previousState;
  void formData;
  await requireAdmin();
  const engagement = await getEngagement(engagementId);
  if (!engagement) {
    return { error: "Engagement not found." };
  }
  if (engagement.status !== "accepted") {
    return { error: "DocuSign completion can be simulated only after accept." };
  }
  if (engagement.signingMethod !== "docusign") {
    return { error: "This engagement is not on the DocuSign path." };
  }
  if (!engagement.docusign.envelopeId) {
    return { error: "No envelope has been sent yet." };
  }

  try {
    const storedName = `${engagement.id}-signed.pdf`;
    const artifact = artifactFromUpload({
      filename: buildStubSignedFilename(engagement.reference),
      storedName,
      source: "docusign_stub",
      mimeType: "application/pdf",
      sizeBytes: 0,
    });
    const next = applyDocuSignCompleted(engagement, artifact);
    const bytes = await generateStubSignedPdf(next);
    await putUpload(storedName, bytes);
    const executed = {
      ...next,
      signedArtifact: {
        ...artifact,
        sizeBytes: bytes.length,
      },
    };
    await persistExecutedAgreement(executed);
    const withLetter = await persistReservationLetter(executed, "seller_sign");
    await saveEngagement(withLetter);
  } catch (error) {
    return {
      error:
        error instanceof EngagementError
          ? error.message
          : "Unable to simulate DocuSign completion.",
    };
  }

  revalidatePath("/admin");
  revalidatePath(`/admin/engagements/${engagementId}`);
  revalidatePath(`/engagements/${engagementId}`);
  redirect(`/admin/engagements/${engagementId}`);
}

export async function refreshDocuSignStatus(
  engagementId: string,
  previousState: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  void previousState;
  void formData;
  await requireAdmin();
  const engagement = await getEngagement(engagementId);
  if (!engagement) {
    return { error: "Engagement not found." };
  }
  const blocker = refreshBlocker(engagement);
  if (blocker) {
    return { error: blocker };
  }

  try {
    await refreshEngagementFromDocuSign(engagement);
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : "Unable to refresh DocuSign status.",
    };
  }

  revalidatePath("/admin");
  revalidatePath(`/admin/engagements/${engagementId}`);
  revalidatePath(`/engagements/${engagementId}`);
  redirect(`/admin/engagements/${engagementId}`);
}

export async function approveReservationLetterSend(
  engagementId: string,
  previousState: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  void previousState;
  await requireAdmin();
  const engagement = await getEngagement(engagementId);
  if (!engagement) {
    return { error: "Engagement not found." };
  }
  if (formData.get("sendReservationLetter") !== "on") {
    return { error: "Check “Send reservation letter” to email the PDF." };
  }
  if (engagement.status !== "accepted" && engagement.status !== "executed") {
    return { error: "Generate the letter after Accept or seller signature. It is not emailed until you approve send." };
  }
  if (engagement.reservationLetter.status === "sent" && engagement.reservationLetter.sentAt) {
    return {
      error: `This letter was already sent ${new Date(engagement.reservationLetter.sentAt).toLocaleString("en-US")}.`,
    };
  }

  const { firmsEnabled } = await import("@/lib/feature-flags");
  if (firmsEnabled()) {
    try {
      const { issueReservationLetter } = await import("@/lib/agent/firms");
      await issueReservationLetter({
        engagementId,
        actorKind: "admin",
        actorLabel: "Canaan Preserve",
      });
    } catch (error) {
      return { error: error instanceof Error ? error.message : "Unable to send the reservation letter." };
    }
    revalidatePath("/admin");
    revalidatePath(`/admin/engagements/${engagementId}`);
    redirect(`/admin/engagements/${engagementId}`);
  }

  const { engagement: next, result } = await approveAndSendReservationLetter(engagement);
  await saveEngagement(next);
  if (!result.sent) {
    return { error: result.error ?? "Unable to send the reservation letter." };
  }
  await recordAdminEvent({
    engagementId,
    kind: "letter",
    summary: "Reservation letter issued",
  });

  revalidatePath("/admin");
  revalidatePath(`/admin/engagements/${engagementId}`);
  redirect(`/admin/engagements/${engagementId}`);
}

export async function overridePerGtRate(
  engagementId: string,
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin();
  const engagement = await getEngagement(engagementId);
  if (!engagement) {
    return { error: "Engagement not found." };
  }
  const { adminOversightEnabled } = await import("@/lib/feature-flags");
  if (adminOversightEnabled()) {
    const { termsAreLocked, AMENDMENT_NEEDED } = await import("@/lib/admin/lock");
    if (termsAreLocked(engagement)) {
      return { error: AMENDMENT_NEEDED };
    }
  }
  const rate = Number(formData.get("perGtRate"));
  const juvenileRaw = formData.get("juvenileRate");
  let adultRate: number;
  if (adminOversightEnabled()) {
    const { parseTortoiseRate } = await import("@/lib/admin/rate-limits");
    try {
      adultRate = parseTortoiseRate(Math.round(rate), "adult rate");
    } catch (error) {
      return { error: error instanceof Error ? error.message : "Enter a valid per-GT rate." };
    }
  } else if (!Number.isFinite(rate) || rate < 1) {
    return { error: "Enter a valid per-GT rate." };
  } else {
    adultRate = Math.round(rate);
  }
  const juvenileRate =
    juvenileRaw == null || String(juvenileRaw).trim() === ""
      ? engagement.intake.juvenileRate
      : Number(juvenileRaw);
  if (juvenileRaw != null && String(juvenileRaw).trim() !== "") {
    if (adminOversightEnabled()) {
      const { parseTortoiseRate } = await import("@/lib/admin/rate-limits");
      try {
        parseTortoiseRate(Math.round(Number(juvenileRate)), "juvenile rate");
      } catch (error) {
        return { error: error instanceof Error ? error.message : "Enter a valid juvenile rate." };
      }
    } else if (!Number.isFinite(Number(juvenileRate)) || Number(juvenileRate) < 1) {
      return { error: "Enter a valid juvenile rate." };
    }
  }

  const { updateEngagement } = await import("@/lib/store");
  let next;
  try {
    const lock = adminOversightEnabled() ? await import("@/lib/admin/lock") : null;
    next = await updateEngagement(engagementId, (current) => {
      if (lock?.termsAreLocked(current)) {
        throw new Error(lock.AMENDMENT_NEEDED);
      }
      return {
        ...current,
        intake: {
          ...current.intake,
          perGtRate: adultRate,
          juvenileRate:
            juvenileRate == null ? current.intake.juvenileRate : Math.round(Number(juvenileRate)),
        },
      };
    });
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to update the rate." };
  }
  if (adminOversightEnabled()) {
    const { persistRateSnapshot } = await import("@/lib/admin/rate-snapshots");
    await persistRateSnapshot(next, "admin-override", {
      adultRate: next.intake.perGtRate,
      juvenileRate: next.intake.juvenileRate || (await import("@/lib/brand")).brand.juvenileRate,
    });
  }
  await recordAdminEvent({
    engagementId,
    kind: "rate",
    summary: `Adult rate set to ${Math.round(rate)}`,
  });
  revalidatePath("/admin");
  revalidatePath(`/admin/engagements/${engagementId}`);
  revalidatePath(`/engagements/${engagementId}`);
  redirect(`/admin/engagements/${engagementId}`);
}

export async function hideEngagementFromLedger(
  engagementId: string,
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin();
  if (formData.get("confirmHide") !== "on") {
    return { error: "Confirm hide to remove this engagement from the review ledger." };
  }

  const engagement = await getEngagement(engagementId);
  if (!engagement) {
    return { error: "Engagement not found." };
  }

  try {
    // Soft-hide only: keep the D1 payload, R2 artifacts, and DocuSign envelope.
    await saveEngagement(applyHideFromLedger(engagement));
    await recordAdminEvent({
      engagementId,
      kind: "hide",
      summary: "Hidden from the review ledger",
    });
  } catch (error) {
    return {
      error:
        error instanceof EngagementError
          ? error.message
          : "Unable to hide this engagement from the review ledger.",
    };
  }

  revalidatePath("/admin");
  revalidatePath(`/admin/engagements/${engagementId}`);
  redirect("/admin");
}

export async function markEngagementDeclined(
  engagementId: string,
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin();
  if (formData.get("confirmDecline") !== "on") {
    return { error: "Confirm decline to move this engagement off the active review queue." };
  }

  const engagement = await getEngagement(engagementId);
  if (!engagement) {
    return { error: "Engagement not found." };
  }

  try {
    // Status-only move. Keep the D1 payload, R2 artifacts, and DocuSign envelope.
    await saveEngagement(applyMarkDeclined(engagement));
  } catch (error) {
    return {
      error:
        error instanceof EngagementError
          ? error.message
          : "Unable to mark this engagement declined.",
    };
  }

  revalidatePath("/admin");
  revalidatePath(`/admin/engagements/${engagementId}`);
  redirect(`/admin/engagements/${engagementId}`);
}
