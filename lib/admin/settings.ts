import { brand } from "../brand";
import { adminOversightEnabled } from "../feature-flags";
import { NEW_ENGAGEMENT_NOTIFY_TO } from "../notify";
import { parseNotifyEmailList } from "./emails";
import { getAdminSettingsStore } from "./settings-store";
import type { AdminSettingKey, AdminSettingsValues } from "./settings-types";

export const DEFAULT_NOTIFY_EMAIL = NEW_ENGAGEMENT_NOTIFY_TO;

export function brandDefaultSettings(): AdminSettingsValues {
  return {
    totalCapacity: brand.defaultTotalCapacity,
    defaultAdultRate: brand.defaultPerGtRate,
    defaultJuvenileRate: brand.juvenileRate,
    notificationEmails: [DEFAULT_NOTIFY_EMAIL],
  };
}

function parsePositiveInt(raw: string | undefined, fallback: number) {
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < 1) {
    return fallback;
  }
  return value;
}

function parseEmailSetting(raw: string | undefined, fallback: string[]) {
  if (!raw) {
    return fallback;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return fallback;
    }
    const emails = parsed.map((item) => String(item).trim()).filter(Boolean);
    return emails.length > 0 ? emails : fallback;
  } catch {
    return fallback;
  }
}

/** Settings used by the live site. Flag off always returns the #83 defaults. */
export async function loadAdminSettings(): Promise<AdminSettingsValues> {
  const defaults = brandDefaultSettings();
  if (!adminOversightEnabled()) {
    return defaults;
  }
  const store = await getAdminSettingsStore();
  const rows = await store.listSettings();
  const byKey = new Map(rows.map((row) => [row.key, row.value]));
  return {
    totalCapacity: parsePositiveInt(byKey.get("total_capacity"), defaults.totalCapacity),
    defaultAdultRate: parsePositiveInt(byKey.get("default_adult_rate"), defaults.defaultAdultRate),
    defaultJuvenileRate: parsePositiveInt(
      byKey.get("default_juvenile_rate"),
      defaults.defaultJuvenileRate,
    ),
    notificationEmails: parseEmailSetting(byKey.get("notification_emails"), defaults.notificationEmails),
  };
}

export async function loadSiteCapacityTotal() {
  if (!adminOversightEnabled()) {
    return brand.defaultTotalCapacity;
  }
  return (await loadAdminSettings()).totalCapacity;
}

export async function loadDefaultRates() {
  if (!adminOversightEnabled()) {
    return {
      adultRate: brand.defaultPerGtRate,
      juvenileRate: brand.juvenileRate,
    };
  }
  const settings = await loadAdminSettings();
  return {
    adultRate: settings.defaultAdultRate,
    juvenileRate: settings.defaultJuvenileRate,
  };
}

export async function loadNotificationEmails() {
  if (!adminOversightEnabled()) {
    return null;
  }
  return (await loadAdminSettings()).notificationEmails;
}

async function writeSetting(
  key: AdminSettingKey,
  nextValue: string,
  actor: string,
) {
  const store = await getAdminSettingsStore();
  const current = await store.getSetting(key);
  const defaults = brandDefaultSettings();
  const fallback =
    key === "total_capacity"
      ? String(defaults.totalCapacity)
      : key === "default_adult_rate"
        ? String(defaults.defaultAdultRate)
        : key === "default_juvenile_rate"
          ? String(defaults.defaultJuvenileRate)
          : JSON.stringify(defaults.notificationEmails);
  const oldValue = current?.value ?? fallback;
  if (oldValue === nextValue) {
    return { changed: false, oldValue, newValue: nextValue };
  }
  const now = new Date().toISOString();
  await store.saveSetting({
    key,
    value: nextValue,
    updatedAt: now,
    updatedBy: actor,
  });
  await store.addSettingsAudit({
    id: crypto.randomUUID(),
    settingKey: key,
    oldValue,
    newValue: nextValue,
    actor,
    at: now,
  });
  return { changed: true, oldValue, newValue: nextValue };
}

export async function saveCapacitySetting(totalCapacity: number, actor = "Van") {
  if (!adminOversightEnabled()) {
    throw new Error("Admin oversight is off.");
  }
  if (!Number.isInteger(totalCapacity) || totalCapacity < 1) {
    throw new Error("Enter a whole number of 1 or more for total capacity.");
  }
  return writeSetting("total_capacity", String(totalCapacity), actor);
}

export async function saveDefaultRateSettings(
  input: { adultRate: number; juvenileRate: number },
  actor = "Van",
) {
  if (!adminOversightEnabled()) {
    throw new Error("Admin oversight is off.");
  }
  if (!Number.isInteger(input.adultRate) || input.adultRate < 1) {
    throw new Error("Enter a whole-dollar adult rate of 1 or more.");
  }
  if (!Number.isInteger(input.juvenileRate) || input.juvenileRate < 1) {
    throw new Error("Enter a whole-dollar juvenile rate of 1 or more.");
  }
  const adult = await writeSetting("default_adult_rate", String(input.adultRate), actor);
  const juvenile = await writeSetting("default_juvenile_rate", String(input.juvenileRate), actor);
  return { adult, juvenile };
}

export async function saveNotificationEmailSetting(raw: string, actor = "Van") {
  if (!adminOversightEnabled()) {
    throw new Error("Admin oversight is off.");
  }
  const parsed = parseNotifyEmailList(raw);
  if (parsed.invalid.length > 0) {
    throw new Error(`These addresses are not valid: ${parsed.invalid.join(", ")}`);
  }
  if (parsed.emails.length === 0) {
    throw new Error("Keep at least one notification email.");
  }
  return writeSetting("notification_emails", JSON.stringify(parsed.emails), actor);
}

export async function listSettingsHistory() {
  if (!adminOversightEnabled()) {
    return [];
  }
  return (await getAdminSettingsStore()).listSettingsAudit();
}
