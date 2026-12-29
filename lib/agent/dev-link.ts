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
