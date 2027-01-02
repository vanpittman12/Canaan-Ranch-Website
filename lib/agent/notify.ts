import { brand } from "../brand";
import {
  isEmailNotifyEnabled,
  resolveNewEngagementRecipients,
  notifyFromAddress,
  publicAppOrigin,
  sendNotifyEmail,
  type NewEngagementEmail,
  type NotifyHttp,
  type NotifyResult,
} from "../notify";

export const AGENT_LINK_GENERIC_MESSAGE =
  "If that email is on file for a Canaan Preserve agent, a sign-in link is on its way.";

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

async function sendOrStub(email: NewEngagementEmail, http?: NotifyHttp): Promise<NotifyResult> {
  if (!isEmailNotifyEnabled()) {
    console.info("[notify] stub: agent/QBO email (Gmail OAuth secrets unset)", {
      to: email.to,
      subject: email.subject,
      text: email.text,
    });
    return { mode: "stub", sent: false };
  }
  try {
    await sendNotifyEmail(email, http ?? { fetch: globalThis.fetch.bind(globalThis) });
    return { mode: "gmail", sent: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to send email.";
    console.error("[notify] agent/QBO email failed", message);
    return { mode: "gmail", sent: false, error: message };
  }
}

export function agentConfirmUrl(token: string) {
  return `${publicAppOrigin()}/agent/confirm?token=${encodeURIComponent(token)}`;
}

export async function notifyAgentSignInLink(email: string, token: string, http?: NotifyHttp) {
  const url = agentConfirmUrl(token);
  const message: NewEngagementEmail = {
    from: notifyFromAddress(),
    to: [email],
    subject: "Canaan Preserve agent sign-in",
    text: [
      "Canaan Preserve sent this single-use link so you can sign in and record tortoise deliveries for the permits assigned to you.",
      "",
      url,
      "",
      "The link expires in 15 minutes. If you did not request it, you can ignore this email.",
    ].join("\n"),
    html: `<p>Canaan Preserve sent this single-use link so you can sign in and record tortoise deliveries for the permits assigned to you.</p><p><a href="${escapeHtml(url)}">Confirm sign-in</a></p><p>The link expires in 15 minutes. If you did not request it, you can ignore this email.</p>`,
  };
  return sendOrStub(message, http);
}

export async function notifyVanInvoiceReady(input: {
  reference: string;
  engagementId: string;
  permitNumber: string;
  adults: number;
  juveniles: number;
  total: number;
  invoiceUrl: string | null;
  invoiceNumber: string | null;
  http?: NotifyHttp;
}) {
  const adminUrl = `${publicAppOrigin()}/admin/engagements/${input.engagementId}`;
  const invoiceLine = input.invoiceUrl
    ? `Invoice: ${input.invoiceUrl}`
    : "Invoice: not created yet — check admin.";
  const message: NewEngagementEmail = {
    from: notifyFromAddress(),
    to: await resolveNewEngagementRecipients(),
    subject: `Delivery invoice ready — ${input.reference}`,
    text: [
      "A tortoise delivery was recorded. The QuickBooks invoice was created and was not emailed to the buyer.",
      "",
      `Reference: ${input.reference}`,
      `Permit: ${input.permitNumber}`,
      `Adults accepted: ${input.adults}`,
      `Juveniles accepted: ${input.juveniles}`,
      `Total: $${input.total.toLocaleString("en-US")}`,
      `Invoice number: ${input.invoiceNumber ?? "—"}`,
      invoiceLine,
      "",
      `Admin: ${adminUrl}`,
    ].join("\n"),
    html: `<p>A tortoise delivery was recorded. The QuickBooks invoice was created and was not emailed to the buyer.</p>
<ul>
<li><strong>Reference:</strong> ${escapeHtml(input.reference)}</li>
<li><strong>Permit:</strong> ${escapeHtml(input.permitNumber)}</li>
<li><strong>Adults accepted:</strong> ${input.adults}</li>
<li><strong>Juveniles accepted:</strong> ${input.juveniles}</li>
<li><strong>Total:</strong> $${input.total.toLocaleString("en-US")}</li>
<li><strong>Invoice number:</strong> ${escapeHtml(input.invoiceNumber ?? "—")}</li>
</ul>
<p>${input.invoiceUrl ? `<a href="${escapeHtml(input.invoiceUrl)}">Open invoice in QuickBooks</a>` : "Invoice is not created yet."}</p>
<p><a href="${escapeHtml(adminUrl)}">Open admin engagement</a></p>`,
  };
  return sendOrStub(message, input.http);
}

export async function notifyVanProblem(subject: string, body: string, http?: NotifyHttp) {
  const message: NewEngagementEmail = {
    from: notifyFromAddress(),
    to: await resolveNewEngagementRecipients(),
    subject,
    text: `${body}\n\n${brand.name}`,
    html: `<p>${escapeHtml(body)}</p>`,
  };
  return sendOrStub(message, http);
}
