import * as Alarms from "@/modules/pillalert-alarms";
import { storage } from "@/store/storage";
import { format, set } from "date-fns";
import * as Battery from "expo-battery";
import Constants from "expo-constants";
import * as IntentLauncher from "expo-intent-launcher";
import * as Notifications from "expo-notifications";
import * as Speech from "expo-speech";
import { Linking, Platform } from "react-native";
import { occurrenceDayFor, previousDay, type ReminderHealth } from "./reminderLogic";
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
  STORAGE_KEY_SLOT_STATE_PREV,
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

/**
 * Yesterday's answer sheet, or null. After a restart past midnight the last
 * saved "today" sheet IS yesterday's — it still guards yesterday's late doses.
 */
export const loadPrevSlotState = (): SlotDayState | null => {
  const yesterday = previousDay(todayKey());
  for (const key of [STORAGE_KEY_SLOT_STATE, STORAGE_KEY_SLOT_STATE_PREV]) {
    try {
      const json = storage.getString(key);
      if (!json) continue;
      const parsed = JSON.parse(json) as SlotDayState | null;
      if (parsed?.date === yesterday && parsed.resolved) return parsed;
    } catch {}
  }
  return null;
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

/**
 * Arm the phone reminders and report whether they can actually ring
 * (permission granted and dose channel not blocked).
 *
 * Android (native alarm module): the alarms are armed EVEN WITHOUT
 * permission — the receiver checks areNotificationsEnabled() when it posts —
 * so turning notifications on later is enough, no re-sync needed. The expo
 * fallback (iOS / old builds) keeps its existing jobs until permission is
 * granted; the AppState "active" re-sync arms them then.
 *
 * `prompt: false` (app resume) never opens the system permission dialog.
 */
export function syncSlotNotifications(
  times: string[],
  active: boolean[] = TIME_FIELDS.map(() => true),
  opts: { prompt?: boolean } = {},
): Promise<boolean> {
  const snapshot = [...times];
  const activeSnapshot = [...active];
  const prompt = opts.prompt !== false;
  // Mount, edits and resume can overlap. Serialize native scheduling so an
  // older request cannot delete/overwrite the latest reminder times.
  notificationSync = notificationSync.catch(() => false).then(async () => {
    try {
      const granted = prompt
        ? await requestNotificationPermission()
        : await hasNotificationPermission();
      const channelOk = await doseChannelEnabled();
      const nativeAlarms = Platform.OS === "android" && Alarms.isAvailable;
      if (!nativeAlarms && (!granted || !channelOk)) return false;
      await scheduleSlotNotifications(snapshot, activeSnapshot);
      return granted && channelOk;
    } catch (err) {
      console.warn("Phone reminders were not fully scheduled:", err);
      return false;
    }
  });
  return notificationSync;
}

/** Permission state without ever showing the system dialog. */
export async function hasNotificationPermission() {
  await ensureDoseChannel();
  const current = await Notifications.getPermissionsAsync();
  return current.status === "granted";
}

async function doseChannelEnabled() {
  if (Platform.OS !== "android" || Number(Platform.Version) < 26) return true;
  const channel = await Notifications.getNotificationChannelAsync(DOSE_NOTIFICATION_CHANNEL_ID);
  return !!channel && channel.importance !== Notifications.AndroidImportance.NONE;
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
  return (await inspectReminders()).filter((r) => r.armed).length;
}

export type ReminderCheck = {
  slotIndex: number;
  /** Stored AND its alarm really exists (Android: PendingIntent FLAG_NO_CREATE). */
  armed: boolean;
  /** Next ring, ms since epoch, when known. */
  nextAt: number | null;
};

/** One entry per dose time that has a reminder registered on this phone. */
export async function inspectReminders(): Promise<ReminderCheck[]> {
  if (Platform.OS === "android" && Alarms.isAvailable) {
    const stored = await Alarms.getDailyReminders();
    return TIME_FIELDS.flatMap((slot, i) => {
      const r = stored.find((x) => x.id === `pillalert-dose-${slot}`);
      // `armed` is undefined on native builds older than the check: trust the list.
      return r ? [{ slotIndex: i, armed: r.armed !== false, nextAt: r.nextTriggerAt ?? null }] : [];
    });
  }
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  return TIME_FIELDS.flatMap((slot, i) =>
    scheduled.some((r) => r.identifier === `pillalert-dose-${slot}`)
      ? [{ slotIndex: i, armed: true, nextAt: null }]
      : [],
  );
}

// ─── Reminder health / settings shortcuts ─────────────────────────────────────

/** Can reminders ring, and on time? Drives the Home banner and Settings. */
export async function getReminderHealth(): Promise<ReminderHealth> {
  if (Platform.OS === "android" && Alarms.isAvailable) {
    const s = await Alarms.getStatus(DOSE_NOTIFICATION_CHANNEL_ID).catch(() => null);
    if (s) {
      return {
        notifications: s.notificationsEnabled,
        // -1: channel not created yet — the next sync creates it, not a block.
        channel: s.channelImportance !== 0,
        exactAlarms: s.canScheduleExactAlarms,
        dndAccess: s.dndAccess,
      };
    }
  }
  const perm = await Notifications.getPermissionsAsync();
  let channel = true;
  if (Platform.OS === "android" && Number(Platform.Version) >= 26) {
    const c = await Notifications.getNotificationChannelAsync(DOSE_NOTIFICATION_CHANNEL_ID);
    channel = !c || c.importance !== Notifications.AndroidImportance.NONE;
  }
  const exactAlarms =
    Platform.OS === "android" && Alarms.isAvailable ? await Alarms.canScheduleExactAlarms() : true;
  return { notifications: perm.status === "granted", channel, exactAlarms, dndAccess: null };
}

const appPackage = () => Constants.expoConfig?.android?.package;

/** App-level notification settings (Android), app settings (iOS). */
export async function openNotificationSettings() {
  const pkg = appPackage();
  if (Platform.OS === "android" && pkg) {
    try {
      await IntentLauncher.startActivityAsync(IntentLauncher.ActivityAction.APP_NOTIFICATION_SETTINGS, {
        extra: { "android.provider.extra.APP_PACKAGE": pkg },
      });
      return;
    } catch {}
  }
  await Linking.openSettings().catch(() => {});
}

/** Settings of the dose-reminder channel (when only that channel is blocked). */
export async function openDoseChannelSettings() {
  const pkg = appPackage();
  if (Platform.OS === "android" && Number(Platform.Version) >= 26 && pkg) {
    try {
      await IntentLauncher.startActivityAsync(IntentLauncher.ActivityAction.CHANNEL_NOTIFICATION_SETTINGS, {
        extra: {
          "android.provider.extra.APP_PACKAGE": pkg,
          "android.provider.extra.CHANNEL_ID": DOSE_NOTIFICATION_CHANNEL_ID,
        },
      });
      return;
    } catch {}
  }
  await openNotificationSettings();
}

/** "Alarms & reminders" special access (Android 12+). */
export async function openExactAlarmSettings() {
  const pkg = appPackage();
  if (Platform.OS === "android" && Number(Platform.Version) >= 31 && pkg) {
    try {
      await IntentLauncher.startActivityAsync(IntentLauncher.ActivityAction.REQUEST_SCHEDULE_EXACT_ALARM, {
        data: `package:${pkg}`,
      });
      return;
    } catch {}
  }
  await Linking.openSettings().catch(() => {});
}

/** "Do Not Disturb access" list — lets the dose channel ring through DND. */
export async function openDndAccessSettings() {
  if (Platform.OS !== "android") return;
  try {
    await IntentLauncher.startActivityAsync(IntentLauncher.ActivityAction.NOTIFICATION_POLICY_ACCESS_SETTINGS);
  } catch {
    await Linking.openSettings().catch(() => {});
  }
}

// ─── Snooze / answered / test — follow the native alarm path ─────────────────

const snoozeJobId = (slotIndex: number) => `pillalert-snooze-${TIME_FIELDS[slotIndex]}`;

/**
 * "Remind me later" that survives the app being backgrounded or killed: an
 * alarm-clock alarm on Android, a one-off OS notification elsewhere. `day` is
 * the day of the dose being snoozed (yesterday's for an evening dose snoozed
 * after midnight), so the reminder comes back as THAT dose.
 */
export async function scheduleSnoozeReminder(
  slotIndex: number,
  atMs: number,
  time: string,
  day: string,
) {
  try {
    if (Platform.OS === "android" && Alarms.isAvailable) {
      if (await Alarms.snooze(slotIndex, atMs, day)) return;
    }
    const seconds = Math.max(1, Math.round((atMs - Date.now()) / 1000));
    await Notifications.scheduleNotificationAsync({
      identifier: snoozeJobId(slotIndex),
      content: {
        ...reminderContent(slotIndex, time),
        data: { slotIndex, slotKey: TIME_FIELDS[slotIndex], snooze: true, day },
        priority: Notifications.AndroidNotificationPriority.MAX,
        sound: "default",
        interruptionLevel: "timeSensitive",
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
        seconds,
        channelId: DOSE_NOTIFICATION_CHANNEL_ID,
      },
    });
  } catch (err) {
    console.warn("Snooze reminder was not scheduled:", err);
  }
}

/**
 * Tell the phone which doses of `day` (today, or yesterday for a dose answered
 * after midnight) are answered: their posted notification and any snooze /
 * re-notify go away — only if they belong to that day's dose, never to the
 * next day's — and a dose moved later the same day is not notified again.
 */
export async function syncAnsweredReminders(day: string, slots: number[], times: string[]) {
  try {
    if (Platform.OS === "android" && Alarms.isAvailable) {
      await Alarms.setResolvedSlots(day, slots);
      return;
    }
    for (const slot of slots) {
      if (slot < 0 || slot >= TIME_FIELDS.length) continue;
      // Expo jobs carry no day: only touch them while `day` is the slot's
      // latest dose, so yesterday's answer can't clear today's reminder.
      if (occurrenceDayFor(timeToMinutes(times[slot] ?? ""), Date.now(), 0) !== day) continue;
      await Notifications.cancelScheduledNotificationAsync(snoozeJobId(slot)).catch(() => {});
      // A presented expo notification keeps its request identifier.
      await Notifications.dismissNotificationAsync(`pillalert-dose-${TIME_FIELDS[slot]}`).catch(() => {});
      await Notifications.dismissNotificationAsync(snoozeJobId(slot)).catch(() => {});
    }
  } catch (err) {
    console.warn("Answered reminders were not cleared:", err);
  }
}

/**
 * Test reminder `delayMs` out. Android: the real alarm → receiver → channel
 * path the dose reminders use. Returns how it was sent.
 */
export async function scheduleTestReminder(delayMs: number): Promise<"alarm" | "notification"> {
  const title = "PillAlert test";
  const body = "This is a phone reminder test, not a medication confirmation.";
  if (Platform.OS === "android" && Alarms.isAvailable && Alarms.supportsNativeTest()) {
    await Alarms.scheduleTest(DOSE_NOTIFICATION_CHANNEL_ID, delayMs, title, body);
    return "alarm";
  }
  await Notifications.scheduleNotificationAsync({
    content: { title, body, sound: "default", data: { kind: "phone-reminder-test" } },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
      seconds: Math.max(1, Math.round(delayMs / 1000)),
      channelId: DOSE_NOTIFICATION_CHANNEL_ID,
    },
  });
  return "notification";
}
