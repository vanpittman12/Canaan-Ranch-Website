"use server";

import { after } from "next/server";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { agentPortalEnabled, firmsEnabled } from "@/lib/feature-flags";
import { FirmError, issueReservationLetter } from "@/lib/agent/firms";
import {
  AGENT_COOKIE,
  AGENT_LINK_RULE,
  AgentError,
  agentCookieOptions,
  consumeLoginToken,
  logoutAgentSession,
  readAgentSession,
  requestAgentSignInLink,
  submitDelivery,
} from "@/lib/agent/service";
import { AGENT_LINK_GENERIC_MESSAGE, notifyAgentSignInLink } from "@/lib/agent/notify";
import { agentDevConfirmUrl, canShowAgentDevLink, originFromRequestHeaders } from "@/lib/agent/dev-link";
import {
  clientKey,
  rateLimitStatus,
  recordRateLimitHit,
} from "@/lib/security-state";

export type AgentActionState = {
  error?: string;
  message?: string;
  testLink?: string;
  saved?: { id: string; deliveryDate: string; adults: number; juveniles: number };
};

function requirePortal() {
  if (!agentPortalEnabled()) {
    notFound();
  }
}

export async function requireAgent() {
  requirePortal();
  const jar = await cookies();
  const session = await readAgentSession(jar.get(AGENT_COOKIE)?.value);
  if (!session) {
    redirect("/agent");
  }
  return session;
}

export async function requestAgentLink(
  _prev: AgentActionState,
  formData: FormData,
): Promise<AgentActionState> {
  requirePortal();
  const ip = clientKey((await headers()).get("cf-connecting-ip"));
  const email = String(formData.get("email") ?? "");
  const ipKey = `agent-link-ip:${ip}`;
  const emailKey = `agent-link-email:${email.trim().toLowerCase()}`;
  const ipStatus = await rateLimitStatus(ipKey, AGENT_LINK_RULE);
  const emailStatus = await rateLimitStatus(emailKey, AGENT_LINK_RULE);
  if (ipStatus.blocked || emailStatus.blocked) {
    return { message: AGENT_LINK_GENERIC_MESSAGE };
  }
  await recordRateLimitHit(ipKey, AGENT_LINK_RULE);
  await recordRateLimitHit(emailKey, AGENT_LINK_RULE);
  const result = await requestAgentSignInLink(email, undefined, { send: false });
  if (result.token) {
    const to = email.trim().toLowerCase();
    const token = result.token;
    after(() => notifyAgentSignInLink(to, token));
  }
  const state: AgentActionState = { message: result.message };
  if (result.token && canShowAgentDevLink()) {
    const origin = originFromRequestHeaders(await headers());
    if (origin) {
      state.testLink = agentDevConfirmUrl(origin, result.token);
    }
  }
  return state;
}

export async function confirmAgentLink(
  _prev: AgentActionState,
  formData: FormData,
): Promise<AgentActionState> {
  requirePortal();
  const token = String(formData.get("token") ?? "");
  try {
    const { sessionToken } = await consumeLoginToken(token);
    const jar = await cookies();
    jar.set(AGENT_COOKIE, sessionToken, agentCookieOptions());
  } catch (error) {
    return { error: error instanceof AgentError ? error.message : "Unable to sign in." };
  }
  redirect(firmsEnabled() ? "/agent/engagements" : "/agent/permits");
}

export async function logoutAgent() {
  const jar = await cookies();
  await logoutAgentSession(jar.get(AGENT_COOKIE)?.value);
  jar.delete(AGENT_COOKIE);
  redirect("/agent");
}

export async function submitAgentDelivery(
  permitId: string,
  _prev: AgentActionState,
  formData: FormData,
): Promise<AgentActionState> {
  const session = await requireAgent();
  try {
    const delivery = await submitDelivery({
      email: session.email,
      permitId,
      deliveryDate: String(formData.get("deliveryDate") ?? ""),
      adults: formData.get("adults"),
      juveniles: formData.get("juveniles"),
      note: String(formData.get("note") ?? ""),
      submitNonce: String(formData.get("submitNonce") ?? ""),
    });
    revalidatePath("/agent/permits");
    revalidatePath(`/agent/permits/${permitId}`);
    return {
      saved: {
        id: delivery.id,
        deliveryDate: delivery.deliveryDate,
        adults: delivery.adults,
        juveniles: delivery.juveniles,
      },
    };
  } catch (error) {
    return { error: error instanceof AgentError ? error.message : "Unable to save the delivery." };
  }
}

export async function issueFirmReservationLetter(engagementId: string) {
  const session = await requireAgent();
  if (!firmsEnabled()) {
    notFound();
  }
  try {
    await issueReservationLetter({
      engagementId,
      actorKind: "firm",
      actorId: session.email,
      actorLabel: session.name,
      firmEmail: session.email,
    });
  } catch (error) {
    if (error instanceof FirmError) {
      throw error;
    }
    throw error;
  }
  revalidatePath("/agent/engagements");
  revalidatePath(`/agent/engagements/${engagementId}`);
  redirect(`/agent/engagements/${engagementId}`);
}
