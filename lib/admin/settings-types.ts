export type AdminSettingKey =
  | "total_capacity"
  | "default_adult_rate"
  | "default_juvenile_rate"
  | "notification_emails"
  | "endowment_rate"
  | "endowment_overdue_days";

export type AdminSettingRow = {
  key: AdminSettingKey;
  value: string;
  updatedAt: string;
  updatedBy: string;
};

export type AdminSettingsAudit = {
  id: string;
  settingKey: AdminSettingKey;
  oldValue: string | null;
  newValue: string;
  actor: string;
  at: string;
};

export type RateSnapshot = {
  engagementId: string;
  adultRate: number;
  juvenileRate: number;
  snapshottedAt: string;
  source: string;
};

export type RateProposalStatus = "open" | "approved" | "rejected";

export type RateProposal = {
  id: string;
  engagementId: string;
  firmId: string;
  adultRate: number | null;
  juvenileRate: number | null;
  note: string;
  status: RateProposalStatus;
  proposedBy: string;
  proposedAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
};

export type LifecycleKind = "cancelled" | "closed";

export type EngagementLifecycle = {
  engagementId: string;
  kind: LifecycleKind;
  reason: string;
  actor: string;
  at: string;
};

export type AdminSessionRecord = {
  id: string;
  tokenHash: string;
  userAgent: string | null;
  ipRegion: string | null;
  signedInAt: string;
  lastSeenAt: string;
  revokedAt: string | null;
};

export type AdminSettingsValues = {
  totalCapacity: number;
  defaultAdultRate: number;
  defaultJuvenileRate: number;
  notificationEmails: string[];
};
