export const TORTOISE_SEXES = ["Male", "Female", "SubAdult", "Juvenile", "Unknown"] as const;
export type TortoiseSex = (typeof TORTOISE_SEXES)[number];

export const DEFAULT_ENDOWMENT_RATE_CENTS = 56739;
export const DEFAULT_OVERDUE_DAYS = 30;
export const DEFAULT_RATE_EFFECTIVE_FROM = "1970-01-01";

export type RecipientSettings = {
  endowmentRateCents: number;
  overdueDays: number;
  updatedAt: string;
  updatedBy: string;
};

export type RateHistoryRecord = {
  id: string;
  rateCents: number;
  effectiveFrom: string;
  createdAt: string;
  createdBy: string;
};

export type TortoiseLogRecord = {
  id: string;
  permitId: string;
  engagementId: string;
  rowNo: number;
  dateReceived: string;
  tortoiseId: string;
  sex: TortoiseSex;
  sizeMm: number | null;
  weightG: number | null;
  health: string | null;
  releaseDate: string | null;
  markingType: string | null;
  markedBy: string | null;
  releasedBy: string | null;
  onMap: string | null;
  onTable: string | null;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  updatedBy: string;
};

export type RecordAudit = {
  id: string;
  recordId: string;
  permitId: string;
  action: string;
  actor: string;
  at: string;
  beforeJson: string | null;
  afterJson: string | null;
};

export type TransferRecord = {
  id: string;
  deliveryId: string;
  permitId: string;
  engagementId: string;
  projectName: string;
  permitNo: string;
  numberPermitted: number;
  consultant: string;
  transferDate: string;
  permitteeName: string;
  signatureName: string | null;
  signatureDate: string | null;
  signatureStampedBy: string | null;
  signatureStampedAt: string | null;
  noTransferred: number;
  noAccepted: number;
  healthNotes: string | null;
  voided: boolean;
  resignNeeded: boolean;
  createdAt: string;
  updatedAt: string;
  updatedBy: string | null;
};

export type ProjectSummaryRecord = {
  permitId: string;
  engagementId: string;
  closed: boolean;
  adultsCount: number | null;
  juvenilesCount: number | null;
  hatchlingsCount: number | null;
  nestsCount: number | null;
  finalInvoiceSent: boolean;
  consultantOverride: string | null;
  projectOverride: string | null;
  permitteeOverride: string | null;
  countyOverride: string | null;
  permittedOverride: number | null;
  expirationOverride: string | null;
  updatedAt: string;
  updatedBy: string;
};

export type EndowmentAccrual = {
  id: string;
  permitId: string;
  engagementId: string;
  source: "log" | "delivery";
  sourceId: string;
  receivedDate: string;
  tortoiseCount: number;
  rateCents: number;
  amountCents: number;
  createdAt: string;
};

export type EndowmentDeposit = {
  id: string;
  depositDate: string;
  amountCents: number;
  reference: string;
  note: string | null;
  createdBy: string;
  createdAt: string;
  allocations: Array<{ permitId: string; amountCents: number }>;
};

export type RecipientWarning = {
  code: "duplicate_id" | "count_mismatch" | "release_before_received" | "permit_expired";
  message: string;
  permitId: string;
  permitNumber: string;
};

export type ProjectSummaryView = {
  permitId: string;
  engagementId: string;
  firmId: string | null;
  firmName: string | null;
  consultant: string;
  project: string;
  permittee: string;
  county: string;
  permittedNumber: number;
  adultsActuallyRelocated: number;
  capacityReleased: number | null;
  closed: boolean;
  deposit: "n/a";
  agreement: "Y" | "N";
  reservationLetter: "Y" | "N";
  permitNo: string;
  expirationDate: string | null;
  adults: number;
  juveniles: number;
  hatchlings: number;
  nests: number;
  finalInvoiceSent: boolean;
  endowmentAmountCents: number;
  endowmentPaymentDate: string | null;
};

export type EndowmentPermitView = {
  permitId: string;
  engagementId: string;
  permitNumber: string;
  project: string;
  firmId: string | null;
  firmName: string | null;
  tortoiseCount: number;
  source: "log" | "delivery" | "mixed" | "none";
  overpaid: boolean;
  owedCents: number;
  depositedCents: number;
  outstandingCents: number;
  overdueCount: number;
  overdue: boolean;
  paymentDate: string | null;
};

export type RecipientActor = {
  kind: "admin" | "firm";
  label: string;
  email?: string;
};
