import { defaultSettings, type Settings } from "@/domain/models/supporting";
import { sortedStringify } from "./backup/json";

// Each group is compared and reapplied as a unit. Arrays and maps are whole values.
export const ownerSettingsGroups = [
  ["salaryDay", "salaryDayMode"],
  ["timezone"],
  ["currency"],
  ["autopayHour"],
  ["autoEmailFetchEnabled", "autoEmailFetchHour"],
  ["hideAutoRecurringTransactions"],
  ["aiProvider"],
  ["gmailSenderTerms"],
  ["gmailStatementSenderTerms"],
  ["gmailDematSenderTerms"],
  ["knownUPIApps", "upiLogos"],
  ["dashboardSectionOrder", "dashboardHiddenSections"],
  ["categoryColorPaletteOrder"],
  ["biometricLockEnabled"],
  ["autoLockMinutes"],
  ["onboardingCompleted"],
  ["accountMappings"],
  ["paymentMappings"],
] as const satisfies readonly (readonly (keyof Settings)[])[];

export const settingsFields = {
  owner: ownerSettingsGroups.flat(),
  device: ["amountsHidden", "dailyReminderEnabled", "dailyReminderHour", "dailyReminderMinute"],
  obsolete: ["autoBackupEnabled", "autoBackupHour"],
  technical: ["id", "updatedAt"],
} as const satisfies Record<string, readonly (keyof Settings)[]>;

type ClassifiedField = (typeof settingsFields)[keyof typeof settingsFields][number];
export type DeviceSettings = Pick<Settings, (typeof settingsFields.device)[number]>;
export type UnclassifiedSetting = Exclude<keyof Settings, ClassifiedField>;

export function pickSettings<K extends keyof Settings>(settings: Settings, fields: readonly K[]) {
  return Object.fromEntries(fields.map((field) => [field, settings[field]])) as Pick<Settings, K>;
}

/** Required V2 / workspace v1 fields carry fixed compatibility values. */
export function portableSettings(settings: Settings) {
  const { upiLogos, ...owner } = pickSettings(settings, settingsFields.owner);
  const defaults: Omit<Settings, "upiLogos"> = defaultSettings(0);
  return { ...defaults, ...owner, ...(upiLogos === undefined ? {} : { upiLogos }) };
}

export function applyOwnerSettings(local: Settings, incoming: Settings, updatedAt: number) {
  return { ...local, ...pickSettings(incoming, settingsFields.owner), updatedAt };
}

export function mergeOwnerSettings(before: Settings, local: Settings, cloud: Settings) {
  const same = (a: unknown, b: unknown) => sortedStringify(a) === sortedStringify(b);
  const row = portableSettings(cloud);
  let overlaps = false;
  for (const group of ownerSettingsGroups) {
    const fields: readonly (typeof settingsFields.owner)[number][] = group;
    const original = pickSettings(before, fields);
    const wanted = pickSettings(local, fields);
    const remote = pickSettings(cloud, fields);
    if (same(original, wanted)) continue;
    if (!same(original, remote)) overlaps = true;
    Object.assign(row, wanted);
  }
  return { row: portableSettings(row), overlaps };
}
