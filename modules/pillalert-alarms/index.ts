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
};

type NativeModule = {
  setDailyReminders(channelId: string, reminders: DailyReminder[]): Promise<void>;
  getDailyReminders(): Promise<ArmedReminder[]>;
  canScheduleExactAlarms(): Promise<boolean>;
  addListener(
    event: "onReminder",
    listener: (e: { id: string; slotIndex: number }) => void,
  ): { remove(): void };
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

/** Called when a reminder fires while the app process is alive. */
export function addReminderListener(listener: (e: { id: string; slotIndex: number }) => void) {
  return native?.addListener("onReminder", listener) ?? { remove() {} };
}
