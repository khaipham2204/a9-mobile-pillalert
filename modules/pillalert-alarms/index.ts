import { requireOptionalNativeModule } from "expo-modules-core";

export type DailyReminder = {
  id: string;
  hour: number;
  minute: number;
  title: string;
  body: string;
  slotIndex: number;
};

export type ArmedReminder = {
  id: string;
  hour: number;
  minute: number;
  slotIndex: number;
  /** Next fire time, ms since epoch. */
  nextTriggerAt: number;
  /**
   * The alarm's PendingIntent really exists in AlarmManager's process
   * (PendingIntent.getBroadcast with FLAG_NO_CREATE). Undefined on builds
   * older than this check.
   */
  armed?: boolean;
  /** Occurrence ("yyyy-MM-dd@HH:mm") this reminder last fired for. */
  lastFired?: string | null;
};

export type AlarmStatus = {
  notificationsEnabled: boolean;
  /** NotificationManager importance of the dose channel; -1 = missing. */
  channelImportance: number;
  canScheduleExactAlarms: boolean;
  /** "Do Not Disturb access" (notification policy access). */
  dndAccess: boolean;
  sdkInt: number;
};

export type ReminderTap = { slotIndex: number; day: string };

/** A reminder fired while the app is alive. `day` (yyyy-MM-dd) is the day of
 * the dose it is for — yesterday's for a late evening re-notify. Missing on
 * native builds older than this field. */
export type ReminderEvent = { id: string; slotIndex: number; day?: string };

type Subscription = { remove(): void };

type NativeModule = {
  setDailyReminders(channelId: string, reminders: DailyReminder[]): Promise<void>;
  getDailyReminders(): Promise<ArmedReminder[]>;
  canScheduleExactAlarms(): Promise<boolean>;
  // Added with the snooze / tap / status work. Optional so a JS bundle that
  // runs on an older native build degrades instead of crashing.
  getStatus?(channelId: string): Promise<AlarmStatus>;
  snooze?(slotIndex: number, atMillis: number, day: string | null): Promise<boolean>;
  setResolvedSlots?(day: string, slots: number[]): Promise<void>;
  consumeTappedReminder?(): Promise<ReminderTap | null>;
  scheduleTest?(channelId: string, delayMs: number, title: string, body: string): Promise<number>;
  addListener(event: "onReminder", listener: (e: ReminderEvent) => void): Subscription;
  addListener(event: "onReminderTap", listener: (e: ReminderTap) => void): Subscription;
};

// Android only. On iOS (or an old build without the module) callers fall
// back to expo-notifications.
const native = requireOptionalNativeModule<NativeModule>("PillAlertAlarms");

export const isAvailable = native != null;

/** Replaces all daily reminders; each fires as an Android alarm-clock alarm. */
export function setDailyReminders(channelId: string, reminders: DailyReminder[]) {
  if (!native) throw new Error("Alarm reminders are not available on this device.");
  return native.setDailyReminders(channelId, reminders);
}

export async function getDailyReminders(): Promise<ArmedReminder[]> {
  return native ? native.getDailyReminders() : [];
}

export async function canScheduleExactAlarms(): Promise<boolean> {
  return native ? native.canScheduleExactAlarms() : false;
}

/** Notification / channel / exact-alarm / DND state, or null if unsupported. */
export async function getStatus(channelId: string): Promise<AlarmStatus | null> {
  return native?.getStatus ? native.getStatus(channelId) : null;
}

/**
 * One-shot reminder for `slotIndex` at `atMillis` through the same
 * alarm-clock path and notification tag as the daily one. Survives the app
 * being backgrounded or killed. `day` is the day of the dose being snoozed
 * (null = the slot's latest dose). False when unsupported / no such reminder.
 */
export async function snooze(slotIndex: number, atMillis: number, day: string | null = null): Promise<boolean> {
  return native?.snooze ? native.snooze(slotIndex, Math.round(atMillis), day) : false;
}

/**
 * The answered slots of one day (today, or yesterday after midnight); other
 * days' answers are kept. Native cancels the posted notification and snooze /
 * re-notify alarm of THAT day's dose only, and won't notify it again.
 */
export async function setResolvedSlots(day: string, slots: number[]): Promise<void> {
  if (native?.setResolvedSlots) await native.setResolvedSlots(day, slots);
}

/** Slot of the reminder notification that opened the app — read once. */
export async function consumeTappedReminder(): Promise<ReminderTap | null> {
  return native?.consumeTappedReminder ? native.consumeTappedReminder() : null;
}

/** Arms a test reminder through the real alarm → receiver → channel path. */
export async function scheduleTest(
  channelId: string,
  delayMs: number,
  title: string,
  body: string,
): Promise<number | null> {
  return native?.scheduleTest ? native.scheduleTest(channelId, delayMs, title, body) : null;
}

export const supportsNativeTest = () => typeof native?.scheduleTest === "function";

/** Called when a reminder fires while the app process is alive. */
export function addReminderListener(listener: (e: ReminderEvent) => void): Subscription {
  return native?.addListener("onReminder", listener) ?? { remove() {} };
}

/** Called when a reminder notification is tapped while the app is running. */
export function addReminderTapListener(listener: (e: ReminderTap) => void): Subscription {
  return native?.addListener("onReminderTap", listener) ?? { remove() {} };
}
