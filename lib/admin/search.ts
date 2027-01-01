import type { Engagement, EngagementStatus } from "../types";
import type { PermitRecord } from "../agent/types";
import type { PaymentSnapshot, PaymentStatus } from "./types";

export type EngagementListFilters = {
  q: string;
  status: EngagementStatus | "all";
  agent: string;
  from: string;
  to: string;
  payment: PaymentStatus | "all";
  hidden: "active" | "hidden" | "all";
};

export function parseEngagementFilters(params: Record<string, string | string[] | undefined>): EngagementListFilters {
  const one = (key: string) => {
    const value = params[key];
    return Array.isArray(value) ? value[0] ?? "" : value ?? "";
  };
  const status = one("status") as EngagementListFilters["status"];
  const payment = one("payment") as EngagementListFilters["payment"];
  const hidden = one("hidden") as EngagementListFilters["hidden"];
  return {
    q: one("q").trim(),
    status: status || "all",
    agent: one("agent").trim(),
    from: one("from").trim(),
    to: one("to").trim(),
    payment: payment || "all",
    hidden: hidden === "hidden" || hidden === "all" ? hidden : "active",
  };
}

function haystack(engagement: Engagement, permits: PermitRecord[]) {
  return [
    engagement.reference,
    engagement.intake.buyerLegalName,
    engagement.intake.buyerAttention,
    engagement.intake.donorCompanyAffiliation,
    engagement.intake.authorizedAgentCompany,
    engagement.intake.buyerEmail,
    engagement.intake.relocationCounty,
    ...permits.map((row) => row.permitNumber),
  ]
    .join(" ")
    .toLowerCase();
}

export function filterEngagements(input: {
  engagements: Engagement[];
  permits: PermitRecord[];
  snapshots: PaymentSnapshot[];
  filters: EngagementListFilters;
}) {
  const q = input.filters.q.toLowerCase();
  return input.engagements.filter((engagement) => {
    if (input.filters.hidden === "active" && engagement.archivedAt) {
      return false;
    }
    if (input.filters.hidden === "hidden" && !engagement.archivedAt) {
      return false;
    }
    if (input.filters.status !== "all" && engagement.status !== input.filters.status) {
      return false;
    }
    const permits = input.permits.filter((row) => row.engagementId === engagement.id);
    if (input.filters.agent) {
      const match = permits.some(
        (row) => row.agentId === input.filters.agent || row.agentName === input.filters.agent,
      );
      if (!match) {
        return false;
      }
    }
    const day = (engagement.submittedAt ?? engagement.createdAt).slice(0, 10);
    if (input.filters.from && day < input.filters.from) {
      return false;
    }
    if (input.filters.to && day > input.filters.to) {
      return false;
    }
    if (input.filters.payment !== "all") {
      const statuses = input.snapshots
        .filter((row) => row.engagementId === engagement.id)
        .map((row) => row.status);
      if (!statuses.includes(input.filters.payment)) {
        return false;
      }
    }
    if (q && !haystack(engagement, permits).includes(q)) {
      return false;
    }
    return true;
  });
}

export function engagementListQuery(filters: EngagementListFilters) {
  const params = new URLSearchParams();
  if (filters.q) params.set("q", filters.q);
  if (filters.status !== "all") params.set("status", filters.status);
  if (filters.agent) params.set("agent", filters.agent);
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  if (filters.payment !== "all") params.set("payment", filters.payment);
  if (filters.hidden !== "active") params.set("hidden", filters.hidden);
  const query = params.toString();
  return query ? `?${query}` : "";
}
