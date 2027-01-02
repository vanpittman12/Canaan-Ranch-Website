export type PermitStatus = "active" | "revoked";
export type AgentStatus = "active" | "inactive";

export type AgentRecord = {
  id: string;
  name: string;
  email: string;
  status: AgentStatus;
  invitedAt: string | null;
  deactivatedAt: string | null;
  createdAt: string;
  fwcAgentGta: string | null;
  firmId: string | null;
};

export type FirmStatus = "active" | "deactivated";

export type FirmRecord = {
  id: string;
  name: string;
  status: FirmStatus;
  needsReview: boolean;
  commissionPercent: string | null;
  gtaNumbers: string[];
  createdAt: string;
  updatedAt: string;
  deactivatedAt: string | null;
};

export type EngagementFirmAssignment = {
  engagementId: string;
  firmId: string | null;
  assignedAt: string | null;
  assignedBy: string | null;
};

export type EngagementFirmSuggestion = {
  engagementId: string;
  firmId: string;
  reason: string;
  createdAt: string;
};

export type FirmAssignmentAudit = {
  id: string;
  engagementId: string;
  action: "assign" | "reassign" | "unassign";
  fromFirmId: string | null;
  toFirmId: string | null;
  actor: string;
  at: string;
};

export type LetterIssueRecord = {
  engagementId: string;
  issuedAt: string | null;
  issuedByKind: "admin" | "firm" | "before_tracking" | null;
  issuedById: string | null;
  issuedByLabel: string | null;
  claimOwner: string | null;
  claimUntil: number | null;
};

export type CommissionAuditRecord = {
  id: string;
  firmId: string | null;
  engagementId: string | null;
  previousPercent: string | null;
  nextPercent: string | null;
  actor: string;
  at: string;
};

export type CommissionPayoutRecord = {
  id: string;
  firmId: string;
  amountCents: number;
  paidDate: string;
  reference: string | null;
  note: string | null;
  invoiceIds: string[];
  createdBy: string;
  createdAt: string;
};
export type DeliveryStatus = "submitted" | "corrected" | "voided";
export type InvoiceStatus =
  | "pending"
  | "creating"
  | "created"
  | "failed"
  | "voided"
  | "manual";
export type QboConnectionStatus = "connected" | "expired" | "revoked" | "disconnected";

export type PermitRecord = {
  id: string;
  engagementId: string;
  permitNumber: string;
  agentId: string | null;
  agentName: string;
  agentEmail: string;
  status: PermitStatus;
  invitedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
};

export type DeliveryRecord = {
  id: string;
  engagementId: string;
  permitId: string;
  permitNumber: string;
  deliveryDate: string;
  adults: number;
  juveniles: number;
  note: string | null;
  submittedByEmail: string;
  submittedByName: string;
  submittedAt: string;
  status: DeliveryStatus;
  adultRate: number;
  juvenileRate: number;
  adultAmount: number;
  juvenileAmount: number;
  totalAmount: number;
  submitNonce: string;
  invoiceRequestId: string;
  invoiceStatus: InvoiceStatus;
  invoiceId: string | null;
  invoiceDocNumber: string | null;
  invoiceSyncToken: string | null;
  invoiceEmailStatus: string | null;
  invoiceBalance: number | null;
  invoiceTotal: number | null;
  invoiceUrl: string | null;
  invoiceError: string | null;
  invoiceAttempts: number;
  invoiceNextRetryAt: number | null;
  invoiceAlerted: boolean;
  qboCustomerId: string | null;
  invoiceLockOwner: string | null;
  invoiceLockUntil: number | null;
  qboRealmId: string | null;
  invoiceDesired: "create" | "update" | "void" | "none" | "manual";
  rowVersion: number;
  invoicePendingRequestId: string | null;
  invoicePendingBody: string | null;
  invoicePendingSyncToken: string | null;
  invoicePendingKind: "create" | "update" | "void" | null;
  invoicePendingRealmId: string | null;
  invoiceCreateSentAt: number | null;
  invoiceCreateUnknown: boolean;
  invoiceSuspectId: string | null;
  invoiceSuspectDocNumber: string | null;
};

export type DeliveryAuditRecord = {
  id: string;
  deliveryId: string;
  action: string;
  reason: string;
  actor: string;
  at: string;
  beforeJson: string | null;
  afterJson: string | null;
};

export type DeliverySettings = {
  engagementId: string;
  capacityOverride: boolean;
  expirationOverride: boolean;
  updatedAt: string;
};

export type QboConnectionRecord = {
  environment: string;
  realmId: string;
  refreshTokenEnc: string;
  accessTokenEnc: string | null;
  accessExpiresAt: number | null;
  refreshExpiresAt: number | null;
  tokenVersion: number;
  incomeItemId: string | null;
  incomeItemName: string | null;
  connectedAt: string;
  status: QboConnectionStatus;
  lastError: string | null;
};

export type QboCustomerRecord = {
  engagementId: string;
  realmId: string;
  customerId: string;
  displayName: string;
};

export type LoginTokenRecord = {
  id: string;
  tokenHash: string;
  email: string;
  expiresAt: number;
  usedAt: number | null;
  createdAt: number;
};

export type AgentSessionRecord = {
  id: string;
  tokenHash: string;
  email: string;
  expiresAt: number;
  createdAt: number;
  revokedAt: number | null;
};
