/** On-screen magic links are preview/local mock only. Never on canaanpreserve.com. */
export function canShowAgentDevLink(env: {
  AGENT_DEV_SHOW_LINK?: string;
  QBO_ENVIRONMENT?: string;
  APP_URL?: string;
} = process.env as {
  AGENT_DEV_SHOW_LINK?: string;
  QBO_ENVIRONMENT?: string;
  APP_URL?: string;
}) {
  if (env.AGENT_DEV_SHOW_LINK?.trim().toLowerCase() !== "true") {
    return false;
  }
  if (env.QBO_ENVIRONMENT?.trim().toLowerCase() !== "mock") {
    return false;
  }
  const origin = (env.APP_URL ?? "").trim().toLowerCase();
  if (!origin || origin.includes("canaanpreserve.com")) {
    return false;
  }
  return origin.includes("localhost") || origin.includes("127.0.0.1") || origin.includes("canaan-preserve-preview");
}

/** Absolute origin for the current request. Prefers the Origin header, then the forwarded host. */
export function originFromRequestHeaders(headerList: { get(name: string): string | null }) {
  const origin = headerList.get("origin")?.trim();
  if (origin && /^https?:\/\/[^/\s]+$/i.test(origin)) {
    return origin.replace(/\/$/, "");
  }
  const host = (headerList.get("x-forwarded-host") ?? headerList.get("host") ?? "")
    .split(",")[0]
    ?.trim();
  if (!host) {
    return null;
  }
  const forwardedProto = headerList.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const proto =
    forwardedProto === "http" || forwardedProto === "https"
      ? forwardedProto
      : host.startsWith("localhost") || host.startsWith("127.0.0.1")
        ? "http"
        : "https";
  return `${proto}://${host}`;
}

export function agentDevConfirmUrl(origin: string, token: string) {
  return `${origin.replace(/\/$/, "")}/agent/confirm?token=${encodeURIComponent(token)}`;
}
