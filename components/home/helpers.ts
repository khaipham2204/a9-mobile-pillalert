import * as Alarms from "@/modules/pillalert-alarms";
import { storage } from "@/store/storage";
import { format, set } from "date-fns";
import * as Battery from "expo-battery";
import Constants from "expo-constants";
import * as IntentLauncher from "expo-intent-launcher";
import * as Notifications from "expo-notifications";
import * as Speech from "expo-speech";
import { Platform } from "react-native";
import {
  DEFAULT_TIMES,
  DOSE_NOTIFICATION_CHANNEL_ID,
  type DoseRecord,
  type Drug,
  LEGACY_NOTIFICATION_CHANNEL_IDS,
  type SlotDayState,
  STORAGE_KEY_BATTERY_PROMPT_SHOWN,
  STORAGE_KEY_DATA,
  STORAGE_KEY_FIRST_LAUNCH_DONE,
  STORAGE_KEY_HISTORY,
  STORAGE_KEY_NOTES,
  STORAGE_KEY_PHOTOS,
  STORAGE_KEY_SLOT_STATE,
  STORAGE_KEY_TIME,
  TIME_FIELDS,
  TIME_ICONS,
  TIME_LABELS,
} from "./types";

// ─── Notification handler (call once at module level) ─────────────────────────

export function setupNotificationHandler() {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowAlert: true,
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}

// ─── Storage helpers ──────────────────────────────────────────────────────────

export const loadDrugData = (): Drug[] => {
  try {
    const json = storage.getString(STORAGE_KEY_DATA);
    if (json) return JSON.parse(json);
  } catch {}
  return Array.from({ length: 6 }, (_, i) => ({
    name: `Slot #${i + 1}`,
    morning: 0,
    noon: 0,
    evening: 0,
  }));
};

export const loadPhotos = (): Record<string, string> => {
  try {
    const json = storage.getString(STORAGE_KEY_PHOTOS);
    if (json) return JSON.parse(json);
  } catch {}
  return {};
};

export const loadNotes = (): Record<string, string> => {
  try {
    const json = storage.getString(STORAGE_KEY_NOTES);
    if (json) return JSON.parse(json);
  } catch {}
  return {};
};

export const loadTimes = (): string[] => {
  try {
    const json = storage.getString(STORAGE_KEY_TIME);
    if (json) return JSON.parse(json);
  } catch {}
  return DEFAULT_TIMES;
};

export const loadHistory = (): DoseRecord[] => {
  try {
    const json = storage.getString(STORAGE_KEY_HISTORY);
    if (json) return JSON.parse(json);
  } catch {}
  return [];
};

export const loadSlotState = (): SlotDayState => {
  const today = todayKey();
  try {
    const json = storage.getString(STORAGE_KEY_SLOT_STATE);
    if (json) {
      const parsed = JSON.parse(json) as SlotDayState;
      // Yesterday's answers must not silence today's alerts.
      if (parsed?.date === today && parsed.resolved) return parsed;
    }
  } catch {}
  return { date: today, resolved: {} };
};

/** True once the app has ever run the entry-alert check (persists across restarts). */
export const hasCompletedFirstLaunch = (): boolean =>
  storage.getBoolean(STORAGE_KEY_FIRST_LAUNCH_DONE) === true;

export const markFirstLaunchDone = () => {
  storage.set(STORAGE_KEY_FIRST_LAUNCH_DONE, true);
};

// ─── Time helpers ─────────────────────────────────────────────────────────────

export const parseTime = (t: string) => {
  const [h, m] = t.split(":").map(Number);
  return { h, m };
};

export const todayKey = () => format(new Date(), "yyyy-MM-dd");

/** Minutes elapsed since midnight — the unit the dose window is compared in. */
export const minutesOfDay = (d: Date = new Date()) =>
  d.getHours() * 60 + d.getMinutes();

/** "HH:mm" → minutes since midnight, or null when the stored value is junk. */
export const timeToMinutes = (t: string): number | null => {
  if (typeof t !== "string" || !/^\d{1,2}:\d{2}$/.test(t)) return null;
  const { h, m } = parseTime(t);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
};

export const formatTime = (h: number, m: number) =>
  format(
    set(new Date(), { hours: h, minutes: m, seconds: 0, milliseconds: 0 }),
    "HH:mm",
  );

export const nowAsTimeString = () => format(new Date(), "HH:mm");

// ─── Speech helpers ───────────────────────────────────────────────────────────

export function buildSpeechText(
  slotLabel: string,
  drugs: { name: string; qty: number }[],
): string {
  if (drugs.length === 0) {
    return `${slotLabel} reminder. No medications scheduled for this time.`;
  }

  const drugParts = drugs.map((d) => {
    const tablet = d.qty === 1 ? "tablet" : "tablets";
    return `${d.qty} ${tablet} of ${d.name}`;
  });

  const list =
    drugParts.length === 1
      ? drugParts[0]
      : drugParts.slice(0, -1).join(", ") + ", and " + drugParts.at(-1);

  return `It's time for your ${slotLabel.toLowerCase()} medications. Please take ${list}.`;
}

export function speakDoseReminder(
  slotIndex: number,
  drugs: { name: string; qty: number }[],
) {
  const text = buildSpeechText(TIME_LABELS[slotIndex], drugs);
  Speech.stop();
  Speech.speak(text, {
    language: "en-US",
    pitch: 1.0,
    rate: 0.9,
  });
}

// ─── Notification helpers ─────────────────────────────────────────────────────

export async function requestNotificationPermission() {
  // Android 13 needs a channel before requesting notification permission.
  await ensureDoseChannel();
  // Only open the system prompt when it can change something: requesting an
  // already-granted permission still flashes the permission activity, and
  // every time edit used to do that.
  const current = await Notifications.getPermissionsAsync();
  if (current.status === "granted") return true;
  if (current.canAskAgain === false) return false;
  const { status } = await Notifications.requestPermissionsAsync();
  return status === "granted";
}

/**
 * Request permission (if needed) and re-arm the daily OS notifications.
 * Safe to call on every app start — it cancels before scheduling.
 */
let notificationSync: Promise<boolean> = Promise.resolve(true);

/** Dose times that have at least one tablet planned. */
export const activeSlots = (data: { morning: number; noon: number; evening: number }[]) =>
  TIME_FIELDS.map((field) => data.some((d) => d[field] > 0));

export function syncSlotNotifications(
  times: string[],
  active: boolean[] = TIME_FIELDS.map(() => true),
): Promise<boolean> {
  const snapshot = [...times];
  const activeSnapshot = [...active];
  // Mount, edits and resume can overlap. Serialize native scheduling so an
  // older request cannot delete/overwrite the latest reminder times.
  notificationSync = notificationSync.catch(() => false).then(async () => {
    try {
      const granted = await requestNotificationPermission();
      if (!granted) return false;
      if (Platform.OS === "android" && Number(Platform.Version) >= 26) {
        const channel = await Notifications.getNotificationChannelAsync(DOSE_NOTIFICATION_CHANNEL_ID);
        if (!channel || channel.importance === Notifications.AndroidImportance.NONE) return false;
      }
      await scheduleSlotNotifications(snapshot, activeSnapshot);
      return true;
    } catch (err) {
      console.warn("Phone reminders were not fully scheduled:", err);
      return false;
    }
  });
  return notificationSync;
}

async function ensureDoseChannel() {
  if (Platform.OS !== "android") return;
  for (const id of LEGACY_NOTIFICATION_CHANNEL_IDS) {
    // Deleting is not free (Android cancels the channel's notifications each
    // time), so only touch a legacy channel that still exists.
    if (await Notifications.getNotificationChannelAsync(id)) {
      await Notifications.deleteNotificationChannelAsync(id);
    }
  }
  // Without a dedicated MAX channel, reminders land in the default channel,
  // which shows silently in the shade instead of as a heads-up alert.
  await Notifications.setNotificationChannelAsync(DOSE_NOTIFICATION_CHANNEL_ID, {
    name: "Dose reminders",
    importance: Notifications.AndroidImportance.MAX,
    sound: "default",
    enableVibrate: true,
    vibrationPattern: [0, 500, 250, 500, 250, 500],
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
    // Only honoured once the user grants "Do Not Disturb access".
    bypassDnd: true,
    // Alarm stream: rings at alarm volume even when the ringer is silent.
    audioAttributes: {
      usage: Notifications.AndroidAudioUsage.ALARM,
      contentType: Notifications.AndroidAudioContentType.SONIFICATION,
    },
  });
}

/**
 * Asks Android (once) to exempt the app from battery optimisation, so Doze
 * and OEM power managers don't defer or kill the dose alarms. Call after the
 * notification permission prompt so the two system dialogs don't overlap.
 */
export async function requestBatteryOptimizationExemption() {
  if (Platform.OS !== "android") return;
  if (storage.getBoolean(STORAGE_KEY_BATTERY_PROMPT_SHOWN)) return;
  if (!(await Battery.isBatteryOptimizationEnabledAsync())) return;

  const pkg = Constants.expoConfig?.android?.package;
  if (!pkg) return;
  storage.set(STORAGE_KEY_BATTERY_PROMPT_SHOWN, true);
  try {
    await IntentLauncher.startActivityAsync(
      IntentLauncher.ActivityAction.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
      { data: `package:${pkg}` },
    );
  } catch {
    // Some OEM ROMs strip this dialog — fall back to the settings list.
    await IntentLauncher.startActivityAsync(
      IntentLauncher.ActivityAction.IGNORE_BATTERY_OPTIMIZATION_SETTINGS,
    ).catch(() => {});
  }
}

const reminderContent = (i: number, time: string) => ({
  title: `${TIME_ICONS[i]} Time to take your medication!`,
  body: `${TIME_LABELS[i]} — ${time}. Open the app to confirm.`,
});

const isOurReminder = (request: Notifications.NotificationRequest) => {
  const slot = request.content.data?.slotKey;
  return (
    request.identifier.startsWith("pillalert-dose-") ||
    TIME_FIELDS.includes(slot as (typeof TIME_FIELDS)[number])
  );
};

export async function scheduleSlotNotifications(
  times: string[],
  active: boolean[] = TIME_FIELDS.map(() => true),
) {
  if (times.length !== TIME_FIELDS.length || times.some((t) => timeToMinutes(t) === null)) {
    throw new Error("Enter a valid time for each reminder before saving.");
  }
  await ensureDoseChannel();
  const existing = await Notifications.getAllScheduledNotificationsAsync();

  if (Platform.OS === "android" && Alarms.isAvailable) {
    // Alarm-clock alarms: ColorOS and other OEM power managers batch ordinary
    // exact alarms (observed up to ~1 min late), but never delay these.
    // A dose time with no tablets gets no reminder.
    await Alarms.setDailyReminders(
      DOSE_NOTIFICATION_CHANNEL_ID,
      times.flatMap((t, i) => {
        if (!active[i]) return [];
        const minutes = timeToMinutes(t)!;
        return [{
          id: `pillalert-dose-${TIME_FIELDS[i]}`,
          hour: Math.floor(minutes / 60),
          minute: minutes % 60,
          slotIndex: i,
          ...reminderContent(i, t),
        }];
      }),
    );
    // Migrate: drop our expo-scheduled reminders so nothing fires twice.
    // Never cancel unrelated notifications.
    for (const request of existing) {
      if (isOurReminder(request)) {
        await Notifications.cancelScheduledNotificationAsync(request.identifier);
      }
    }
    return;
  }

  for (let i = 0; i < times.length; i++) {
    const minutes = timeToMinutes(times[i]);
    if (minutes === null) continue;
    if (!active[i]) {
      if (existing.some((r) => r.identifier === `pillalert-dose-${TIME_FIELDS[i]}`)) {
        await Notifications.cancelScheduledNotificationAsync(`pillalert-dose-${TIME_FIELDS[i]}`);
      }
      continue;
    }
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    await Notifications.scheduleNotificationAsync({
      identifier: `pillalert-dose-${TIME_FIELDS[i]}`,
      content: {
        ...reminderContent(i, times[i]),
        data: { slotIndex: i, slotKey: TIME_FIELDS[i] },
        priority: Notifications.AndroidNotificationPriority.MAX,
        sound: "default",
        interruptionLevel: "timeSensitive",
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DAILY,
        hour: h,
        minute: m,
        channelId: DOSE_NOTIFICATION_CHANNEL_ID,
      },
    });
  }
  // Migrate only our old generated IDs, after replacements are registered.
  // Never cancel unrelated notifications or clear all alarms before a write.
  for (const request of existing) {
    const slot = request.content.data?.slotKey;
    if (TIME_FIELDS.includes(slot as (typeof TIME_FIELDS)[number]) &&
        request.identifier !== `pillalert-dose-${slot}`) {
      await Notifications.cancelScheduledNotificationAsync(request.identifier);
    }
  }
}

/** How many of the daily dose reminders are armed on this phone. */
export async function countScheduledReminders(): Promise<number> {
  if (Platform.OS === "android" && Alarms.isAvailable) {
    const armed = await Alarms.getDailyReminders();
    return TIME_FIELDS.filter((slot) => armed.some((r) => r.id === `pillalert-dose-${slot}`)).length;
  }
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  return TIME_FIELDS.filter((slot) => scheduled.some((r) => r.identifier === `pillalert-dose-${slot}`)).length;
}
