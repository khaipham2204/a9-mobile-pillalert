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

// ─── Per-day answer sheet ─────────────────────────────────────────────────────

/** A fresh answer sheet when the calendar day changed. */
export function rollOverDay(state: SlotDayState, today: string): SlotDayState {
  return state.date === today ? state : { date: today, resolved: {} };
}

/**
 * Record an answer for the day the alert was OPENED for. An evening alert
 * answered at 00:10 belongs to yesterday: it must not mark tonight's evening
 * dose as answered, so today's sheet is returned unchanged in that case.
 */
export function resolveSlotForDate(
  state: SlotDayState,
  slotIndex: number,
  resolution: SlotResolution,
  alertDate: string,
  today: string,
): SlotDayState {
  const base = rollOverDay(state, today);
  if (slotIndex < 0 || alertDate !== base.date) return base;
  return {
    date: base.date,
    resolved: { ...base.resolved, [`${slotIndex}`]: resolution },
  };
}

/** Undo an answer (only if it is still on today's sheet). */
export function unresolveSlot(
  state: SlotDayState,
  slotIndex: number,
  alertDate: string,
): SlotDayState {
  if (state.date !== alertDate || !state.resolved[`${slotIndex}`]) return state;
  const resolved = { ...state.resolved };
  delete resolved[`${slotIndex}`];
  return { date: state.date, resolved };
}

/** Slot indexes answered on the sheet, for the native side. */
export const resolvedSlotList = (state: SlotDayState): number[] =>
  Object.keys(state.resolved)
    .map(Number)
    .filter((n) => Number.isInteger(n) && n >= 0)
    .sort((a, b) => a - b);

// ─── Pending alerts (arrived while another popup was open) ───────────────────

/** Add a slot to the queue once, keeping arrival order. */
export const enqueuePending = (queue: number[], slot: number): number[] =>
  queue.includes(slot) ? queue : [...queue, slot];

/**
 * Next queued slot still worth asking about, and the queue without it (and
 * without anything skipped on the way).
 */
export function takePending(
  queue: number[],
  isAskable: (slot: number) => boolean,
): { slot: number | null; rest: number[] } {
  for (let i = 0; i < queue.length; i++) {
    if (isAskable(queue[i])) return { slot: queue[i], rest: queue.slice(i + 1) };
  }
  return { slot: null, rest: [] };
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
