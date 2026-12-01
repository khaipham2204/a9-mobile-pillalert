/**
 * Pure dose-reminder decisions shared by the store, the screens and the tests.
 * Nothing here reads the clock or touches native code: every "now" is passed
 * in, so the same inputs always give the same answer (see
 * tests/reminders-logic.test.cjs).
 */
import type { SlotDayState, SlotResolution } from "./types";

// ─── Due window ───────────────────────────────────────────────────────────────

export type DueInput = {
  /** Committed "HH:mm" per slot, already converted to minutes (null = junk). */
  slotMinutes: (number | null)[];
  /** Slot has at least one tablet in the saved plan. */
  active: boolean[];
  /** Today's answers. */
  resolved: SlotDayState["resolved"];
  /** slotIndex → epoch ms before which the slot stays quiet. */
  snoozedUntil: Record<string, number>;
  nowMs: number;
  /** Minutes since local midnight for `nowMs`. */
  nowMin: number;
  /** Upper bound of the due window, minutes (Infinity on first launch). */
  catchUpCap: number;
};

/**
 * The latest slot that is due (0 ≤ lateBy ≤ cap), has tablets, is unanswered
 * and not snoozed — or -1. A window rather than an "HH:mm" equality is what
 * makes catch-up work after the JS clock was frozen in the background.
 */
export function pickDueSlot(input: DueInput): number {
  let dueIndex = -1;
  let dueMin = -1;
  input.slotMinutes.forEach((slotMin, i) => {
    if (slotMin === null || !input.active[i]) return;
    const lateBy = input.nowMin - slotMin;
    if (lateBy < 0 || lateBy > input.catchUpCap) return;
    if (input.resolved[`${i}`]) return;
    if ((input.snoozedUntil[`${i}`] ?? 0) > input.nowMs) return;
    if (slotMin > dueMin) {
      dueMin = slotMin;
      dueIndex = i;
    }
  });
  return dueIndex;
}

// ─── Calendar days (local time) ───────────────────────────────────────────────

const pad2 = (n: number) => String(n).padStart(2, "0");

/** Local yyyy-MM-dd of an instant (same format as todayKey()). */
export function dayKeyOf(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** The calendar day before `day` (yyyy-MM-dd). */
export function previousDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return dayKeyOf(new Date(y, m - 1, d - 1).getTime());
}

/**
 * Day of the latest occurrence of a dose time at or before `atMs` — the dose a
 * reminder firing at `atMs` belongs to (23:58 → yesterday when it is 00:08).
 * `earlyMs` absorbs an alarm delivered a moment before the minute.
 */
export function occurrenceDayFor(
  slotMin: number | null,
  atMs: number,
  earlyMs = 60_000,
): string {
  const at = atMs + earlyMs;
  if (slotMin === null) return dayKeyOf(at);
  const d = new Date(at);
  d.setHours(Math.floor(slotMin / 60), slotMin % 60, 0, 0);
  if (d.getTime() > at) d.setDate(d.getDate() - 1);
  return dayKeyOf(d.getTime());
}

/** Whole minutes from the dose (`day` at `slotMin`) to `nowMs`; < 0 = to come. */
export function minutesSinceOccurrence(day: string, slotMin: number, nowMs: number): number {
  const [y, m, d] = day.split("-").map(Number);
  const at = new Date(y, m - 1, d, Math.floor(slotMin / 60), slotMin % 60).getTime();
  return Math.floor((nowMs - at) / 60_000);
}

/**
 * May the app ask about the dose of `date`? Today's always; yesterday's only
 * while it is still within the catch-up window (an evening dose answered after
 * midnight). Anything older is a stale notification / tap.
 */
export function canAskFor(
  date: string,
  today: string,
  slotMin: number | null,
  nowMs: number,
  capMin: number,
): boolean {
  if (date === today) return true;
  if (slotMin === null || date !== previousDay(today)) return false;
  const late = minutesSinceOccurrence(date, slotMin, nowMs);
  return late >= 0 && late <= capMin;
}

// ─── Per-day answer sheets ────────────────────────────────────────────────────

/**
 * Today's sheet plus yesterday's: a dose is answered on the sheet of the day
 * it was planned for, so an evening dose answered after midnight is recorded
 * for yesterday and never marks today's dose of the same time.
 */
export type AnswerSheets = { today: SlotDayState; prev: SlotDayState | null };

/** Move to `today`: yesterday's sheet is kept, anything older dropped. */
export function rollSheets(
  sheet: SlotDayState,
  prev: SlotDayState | null,
  today: string,
): AnswerSheets {
  const yesterday = previousDay(today);
  if (sheet.date === today) {
    return { today: sheet, prev: prev?.date === yesterday ? prev : null };
  }
  const kept = sheet.date === yesterday ? sheet : prev?.date === yesterday ? prev : null;
  return { today: { date: today, resolved: {} }, prev: kept };
}

/** Answered (taken / skipped) on the sheet of `date`. */
export function isAnswered(sheets: AnswerSheets, slotIndex: number, date: string): boolean {
  const sheet =
    sheets.today.date === date ? sheets.today : sheets.prev?.date === date ? sheets.prev : null;
  return !!sheet?.resolved[`${slotIndex}`];
}

/**
 * Record (or with `null`, undo) the answer for the dose of `date` on that
 * day's sheet. Only today's and yesterday's doses have a sheet; any other date
 * leaves both unchanged.
 */
export function answerDose(
  sheets: AnswerSheets,
  slotIndex: number,
  resolution: SlotResolution | null,
  date: string,
): AnswerSheets {
  if (slotIndex < 0) return sheets;
  const write = (sheet: SlotDayState): SlotDayState => {
    const resolved = { ...sheet.resolved };
    if (resolution) resolved[`${slotIndex}`] = resolution;
    else if (resolved[`${slotIndex}`]) delete resolved[`${slotIndex}`];
    else return sheet;
    return { date: sheet.date, resolved };
  };
  if (date === sheets.today.date) return { ...sheets, today: write(sheets.today) };
  if (date === previousDay(sheets.today.date)) {
    const prev = sheets.prev?.date === date ? sheets.prev : { date, resolved: {} };
    const next = write(prev);
    return next === prev && !sheets.prev ? sheets : { ...sheets, prev: next };
  }
  return sheets;
}

/** Slot indexes answered on the sheet, for the native side. */
export const resolvedSlotList = (state: SlotDayState): number[] =>
  Object.keys(state.resolved)
    .map(Number)
    .filter((n) => Number.isInteger(n) && n >= 0)
    .sort((a, b) => a - b);

// ─── Pending alerts (arrived while another popup was open) ───────────────────

/** A dose alert waiting to be shown: the slot AND the day it belongs to. */
export type PendingAlert = { slot: number; date: string };

const sameAlert = (a: PendingAlert, b: PendingAlert) => a.slot === b.slot && a.date === b.date;

/** Add an alert to the queue once, keeping arrival order. */
export const enqueuePending = (queue: PendingAlert[], alert: PendingAlert): PendingAlert[] =>
  queue.some((q) => sameAlert(q, alert)) ? queue : [...queue, alert];

/** The queue without `alert`. */
export const dropPending = (queue: PendingAlert[], alert: PendingAlert): PendingAlert[] =>
  queue.filter((q) => !sameAlert(q, alert));

/**
 * Next queued alert still worth asking about, and the queue without it (and
 * without anything skipped on the way).
 */
export function takePending(
  queue: PendingAlert[],
  isAskable: (alert: PendingAlert) => boolean,
): { next: PendingAlert | null; rest: PendingAlert[] } {
  for (let i = 0; i < queue.length; i++) {
    if (isAskable(queue[i])) return { next: queue[i], rest: queue.slice(i + 1) };
  }
  return { next: null, rest: [] };
}

// ─── Draft times while editing ────────────────────────────────────────────────

/** "HH:mm" sanity check without date-fns, shared by save validation. */
export const isValidTime = (t: unknown): t is string => {
  if (typeof t !== "string" || !/^\d{1,2}:\d{2}$/.test(t)) return false;
  const [h, m] = t.split(":").map(Number);
  return h >= 0 && h <= 23 && m >= 0 && m <= 59;
};

/** Slots whose committed time changed — their snooze no longer applies. */
export const changedSlots = (before: string[], after: string[]): number[] =>
  after.flatMap((t, i) => (before[i] !== t ? [i] : []));

// ─── Notifications ────────────────────────────────────────────────────────────

/**
 * expo-notifications reports `notification.date` in ms on Android but in
 * SECONDS on iOS (NotificationRecords.swift). Anything below 1e12 cannot be a
 * millisecond timestamp after 2001, so it is treated as seconds.
 */
export function normalizeNotificationTime(firedAt: unknown): number | null {
  if (typeof firedAt !== "number" || !Number.isFinite(firedAt) || firedAt <= 0) {
    return null;
  }
  return firedAt < 1e12 ? firedAt * 1000 : firedAt;
}

// ─── Clock ticks ──────────────────────────────────────────────────────────────

/**
 * Delay to the next in-app tick: just after the next minute boundary (so a
 * dose at 08:30 shows at 08:30:00.25, not up to 30 s later), but never more
 * than `maxGapMs` so a tick is not lost to a long sleep.
 */
export function nextTickDelay(nowMs: number, maxGapMs = 30_000, slackMs = 250): number {
  const toBoundary = 60_000 - (((nowMs % 60_000) + 60_000) % 60_000) + slackMs;
  return Math.max(slackMs, Math.min(maxGapMs, toBoundary));
}

// ─── Reminder health (banner on Home) ─────────────────────────────────────────

export type ReminderHealth = {
  /** App-level notifications allowed. */
  notifications: boolean;
  /** Dose channel exists and is not blocked (always true off Android). */
  channel: boolean;
  /** Exact / alarm-clock alarms allowed (always true off Android 12+). */
  exactAlarms: boolean;
  /** "Do Not Disturb access" granted; null when not applicable. */
  dndAccess: boolean | null;
};

export type ReminderIssue = "notifications" | "channel" | "exactAlarms";

/** What stops reminders from ringing on time, most serious first. */
export function reminderIssues(h: ReminderHealth): ReminderIssue[] {
  const out: ReminderIssue[] = [];
  if (!h.notifications) out.push("notifications");
  else if (!h.channel) out.push("channel");
  if (!h.exactAlarms) out.push("exactAlarms");
  return out;
}
