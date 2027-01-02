"use server";

import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { requireAdmin } from "@/app/actions/admin";
import { agentPortalEnabled, qboSetupEnabled } from "@/lib/feature-flags";
import {
  AgentError,
  addAgent,
  addPermit,
  assignPermit,
  correctDelivery,
  deactivateAgent,
  inviteAgent,
  reactivateAgent,
  updateAgent,
  disconnectQbo,
  finishQboConnect,
  invitePermit,
  retryDueInvoices,
  retryInvoiceNow,
  confirmNoInvoiceAndCreate,
  revokePermit,
  saveDeliveryOverrides,
  saveQboIncomeItem,
  startQboConnect,
  voidDelivery,
  createInvoiceForDelivery,
  lookupQboCustomer,
  requestCreateNewQboCustomer,
  saveConfirmedQboCustomer,
} from "@/lib/agent/service";
import { qboEnvironment } from "@/lib/qbo/config";
import { getAgentStore } from "@/lib/agent/store";

export type AdminPortalState = {
  error?: string;
  message?: string;
  customerPreview?: { id: string; name: string };
};

function requireSetup() {
  if (!qboSetupEnabled()) {
    notFound();
  }
}

function requirePortal() {
  if (!agentPortalEnabled()) {
    throw new AgentError("The agent portal is switched off.");
  }
}

async function adminSessionKey() {
  const { cookies } = await import("next/headers");
  const { ADMIN_COOKIE } = await import("@/lib/auth");
  return (await cookies()).get(ADMIN_COOKIE)?.value ?? "";
}

export async function addAdminAgent(_prev: AdminPortalState, formData: FormData): Promise<AdminPortalState> {
  await requireAdmin();
  requireSetup();
  try {
    await addAgent({
      name: String(formData.get("name") ?? ""),
      email: String(formData.get("email") ?? ""),
      fwcAgentGta: String(formData.get("fwcAgentGta") ?? ""),
    });
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to add the agent." };
  }
  revalidatePath("/admin/agents");
  redirect("/admin/agents");
}

export async function updateAdminAgent(
  agentId: string,
  _prev: AdminPortalState,
  formData: FormData,
): Promise<AdminPortalState> {
  await requireAdmin();
  requireSetup();
  try {
    await updateAgent({
      agentId,
      name: String(formData.get("name") ?? ""),
      email: String(formData.get("email") ?? ""),
      fwcAgentGta: formData.has("fwcAgentGta") ? String(formData.get("fwcAgentGta") ?? "") : undefined,
    });
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to save the agent." };
  }
  revalidatePath("/admin/agents");
  return {};
}

export async function inviteAdminAgent(agentId: string) {
  await requireAdmin();
  requireSetup();
  await inviteAgent(agentId);
  revalidatePath("/admin/agents");
}

export async function deactivateAdminAgent(agentId: string) {
  await requireAdmin();
  requireSetup();
  await deactivateAgent(agentId);
  revalidatePath("/admin/agents");
}

export async function reactivateAdminAgent(agentId: string) {
  await requireAdmin();
  requireSetup();
  await reactivateAgent(agentId);
  revalidatePath("/admin/agents");
}

export async function assignEngagementPermit(
  permitId: string,
  engagementId: string,
  _prev: AdminPortalState,
  formData: FormData,
): Promise<AdminPortalState> {
  await requireAdmin();
  requireSetup();
  try {
    const agentId = String(formData.get("agentId") ?? "");
    await assignPermit(permitId, agentId || null);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to assign the permit." };
  }
  revalidatePath(`/admin/engagements/${engagementId}`);
  return {};
}

export async function addEngagementPermit(
  engagementId: string,
  _prev: AdminPortalState,
  formData: FormData,
): Promise<AdminPortalState> {
  await requireAdmin();
  try {
    requireSetup();
    await addPermit({
      engagementId,
      permitNumber: String(formData.get("permitNumber") ?? ""),
      agentId: String(formData.get("agentId") ?? "") || null,
    });
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to add the permit." };
  }
  revalidatePath(`/admin/engagements/${engagementId}`);
  redirect(`/admin/engagements/${engagementId}`);
}

export async function inviteEngagementPermit(permitId: string, engagementId: string) {
  await requireAdmin();
  requireSetup();
  await invitePermit(permitId);
  revalidatePath(`/admin/engagements/${engagementId}`);
}

export async function revokeEngagementPermit(permitId: string, engagementId: string) {
  await requireAdmin();
  requireSetup();
  await revokePermit(permitId);
  revalidatePath(`/admin/engagements/${engagementId}`);
}

export async function saveEngagementOverrides(
  engagementId: string,
  _prev: AdminPortalState,
  formData: FormData,
): Promise<AdminPortalState> {
  await requireAdmin();
  try {
    requireSetup();
    await saveDeliveryOverrides(
      engagementId,
      formData.get("capacityOverride") === "on",
      formData.get("expirationOverride") === "on",
    );
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to save overrides." };
  }
  revalidatePath(`/admin/engagements/${engagementId}`);
  redirect(`/admin/engagements/${engagementId}`);
}

export async function correctAdminDelivery(
  deliveryId: string,
  engagementId: string,
  _prev: AdminPortalState,
  formData: FormData,
): Promise<AdminPortalState> {
  await requireAdmin();
  try {
    requirePortal();
    const sent = String(formData.get("invoiceAlreadySent") ?? "");
    if (sent !== "yes" && sent !== "no") {
      return { error: "Say whether this invoice was already sent to the buyer." };
    }
    await correctDelivery({
      deliveryId,
      adults: formData.get("adults"),
      juveniles: formData.get("juveniles"),
      deliveryDate: String(formData.get("deliveryDate") ?? ""),
      reason: String(formData.get("reason") ?? ""),
      invoiceAlreadySent: sent === "yes",
    });
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to correct the delivery." };
  }
  revalidatePath(`/admin/engagements/${engagementId}`);
  redirect(`/admin/engagements/${engagementId}`);
}

export async function voidAdminDelivery(
  deliveryId: string,
  engagementId: string,
  _prev: AdminPortalState,
  formData: FormData,
): Promise<AdminPortalState> {
  await requireAdmin();
  try {
    requirePortal();
    const sent = String(formData.get("invoiceAlreadySent") ?? "");
    if (sent !== "yes" && sent !== "no") {
      return { error: "Say whether this invoice was already sent to the buyer." };
    }
    await voidDelivery({
      deliveryId,
      reason: String(formData.get("reason") ?? ""),
      invoiceAlreadySent: sent === "yes",
    });
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to void the delivery." };
  }
  revalidatePath(`/admin/engagements/${engagementId}`);
  redirect(`/admin/engagements/${engagementId}`);
}

export async function retryAdminInvoice(
  deliveryId: string,
  engagementId: string,
  _prev: AdminPortalState,
  _formData: FormData,
): Promise<AdminPortalState> {
  await requireAdmin();
  requirePortal();
  try {
    const result = await retryInvoiceNow(deliveryId);
    revalidatePath(`/admin/engagements/${engagementId}`);
    return { message: result.message };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to retry the invoice." };
  }
}

export async function confirmAdminNoInvoice(
  deliveryId: string,
  engagementId: string,
  _prev: AdminPortalState,
  _formData: FormData,
): Promise<AdminPortalState> {
  await requireAdmin();
  if (!agentPortalEnabled()) {
    notFound();
  }
  try {
    const delivery = await confirmNoInvoiceAndCreate(deliveryId);
    revalidatePath(`/admin/engagements/${engagementId}`);
    return {
      message: delivery.invoiceId
        ? "The QuickBooks invoice is ready to check and send."
        : "The invoice create was started.",
    };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to create the invoice." };
  }
}

export async function connectQuickBooks() {
  await requireAdmin();
  requireSetup();
  redirect(await startQboConnect(undefined, await adminSessionKey()));
}

export async function connectMockQuickBooks() {
  await requireAdmin();
  requireSetup();
  if (qboEnvironment() !== "mock") {
    throw new AgentError("Mock connect is only available when QBO_ENVIRONMENT=mock.");
  }
  const session = await adminSessionKey();
  const authorize = await startQboConnect(undefined, session);
  const state = new URL(authorize).searchParams.get("state") ?? "";
  await finishQboConnect({
    code: "mock-code",
    state,
    realmId: "mock-realm",
    adminSession: session,
  });
  revalidatePath("/admin/quickbooks");
  redirect("/admin/quickbooks");
}

export async function disconnectQuickBooks() {
  await requireAdmin();
  requireSetup();
  await disconnectQbo();
  revalidatePath("/admin/quickbooks");
  redirect("/admin/quickbooks");
}

export async function chooseIncomeItem(
  _prev: AdminPortalState,
  formData: FormData,
): Promise<AdminPortalState> {
  await requireAdmin();
  try {
    requireSetup();
    const value = String(formData.get("item") ?? "");
    const [id, ...nameParts] = value.split("|");
    if (!id) {
      return { error: "Choose an income item." };
    }
    await saveQboIncomeItem(id, nameParts.join("|") || id);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to save the item." };
  }
  revalidatePath("/admin/quickbooks");
  redirect("/admin/quickbooks");
}

export async function confirmQboCustomer(
  engagementId: string,
  _prev: AdminPortalState,
  formData: FormData,
): Promise<AdminPortalState> {
  await requireAdmin();
  try {
    requireSetup();
    requirePortal();
    const confirmId = String(formData.get("confirmCustomerId") ?? "").trim();
    const choice = String(formData.get("customerChoice") ?? "").trim();
    if (confirmId) {
      await saveConfirmedQboCustomer({ engagementId, customerId: confirmId });
    } else if (choice.toLowerCase() === "new") {
      await requestCreateNewQboCustomer(engagementId);
    } else if (choice) {
      const customer = await lookupQboCustomer(choice);
      return { customerPreview: { id: customer.Id, name: customer.DisplayName } };
    } else {
      return { error: "Enter a QuickBooks customer id, or type new to create one." };
    }
    const store = await getAgentStore();
    const deliveries = await store.listDeliveries(engagementId);
    for (const delivery of deliveries) {
      if (delivery.invoiceDesired === "create" || delivery.invoiceStatus === "failed") {
        await store.queueInvoiceRetry(delivery.id, Date.now());
        await createInvoiceForDelivery(delivery.id, { store, notify: true });
      }
    }
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to save the customer choice." };
  }
  revalidatePath(`/admin/engagements/${engagementId}`);
  redirect(`/admin/engagements/${engagementId}`);
}

export async function retryFailedInvoices() {
  await requireAdmin();
  requirePortal();
  await retryDueInvoices();
  revalidatePath("/admin/quickbooks");
}
