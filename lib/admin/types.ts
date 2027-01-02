export type PaymentStatus = "unpaid" | "partial" | "paid" | "overdue" | "voided";

export type AdminNote = {
  id: string;
  engagementId: string;
  body: string;
  author: string;
  createdAt: string;
};

export type AdminEvent = {
  id: string;
  engagementId: string;
  kind: string;
  summary: string;
  actor: string;
  at: string;
  detail: string | null;
};

export type PaymentLine = {
  amount: number;
  date: string;
};

export type PaymentSnapshot = {
  deliveryId: string;
  engagementId: string;
  qboInvoiceId: string;
  docNumber: string | null;
  status: PaymentStatus;
  amountPaid: number;
  dateLastPaid: string | null;
  balance: number | null;
  totalAmt: number | null;
  totalTax: number | null;
  pretaxAmt: number | null;
  creditedAmt: number | null;
  pretaxNeedsCheck: boolean;
  dueDate: string | null;
  emailStatus: string | null;
  payments: PaymentLine[];
  lastRefreshed: string;
  lastError: string | null;
};

export type PaymentRefreshState = {
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
};

export type HistoryItem = {
  id: string;
  at: string;
  kind: string;
  summary: string;
  actor: string;
  detail: string | null;
};

export type AttentionItem = {
  id: string;
  kind: string;
  title: string;
  detail: string;
  href: string;
};

export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  unpaid: "Unpaid",
  partial: "Partly paid",
  paid: "Paid",
  overdue: "Overdue",
  voided: "Voided",
};

export const ADMIN_NOTE_AUTHOR = "Van";
export const PAYMENT_REFRESH_MIN_MS = 60 * 60 * 1000;
export const PAYMENT_QUERY_BATCH = 20;
export const NEAR_EXPIRATION_DAYS = 60;
