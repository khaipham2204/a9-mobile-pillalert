/**
 * Reference copy of the scheduling rules in android/.../Reminders.kt
 * (object ReminderTime). Kotlin cannot be unit-tested in this repo, so the
 * same rules live here and are tested in tests/reminders-logic.test.cjs.
 * KEEP THE TWO IN SYNC — any change to one must be made to the other.
 */

/** Catch-up window after reboot / clock change (Kotlin: CATCH_UP_MS). */
export const CATCH_UP_MS = 3 * 60 * 60 * 1000;
/** Re-notify an unanswered dose every … (Kotlin: RENOTIFY_MS). */
export const RENOTIFY_MS = 10 * 60 * 1000;
/** … at most this many times per occurrence (Kotlin: MAX_RENOTIFY). */
export const MAX_RENOTIFY = 3;
/** AlarmManager may wake us slightly before the minute (Kotlin: EARLY_MS). */
export const EARLY_MS = 60 * 1000;

const pad = (n: number) => String(n).padStart(2, "0");

/** Local yyyy-MM-dd of an instant. */
export function dayKey(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** One dose occurrence: the day plus the time it was planned for. */
export const occurrenceKey = (day: string, hour: number, minute: number) =>
  `${day}@${pad(hour)}:${pad(minute)}`;

/** Today's hour:minute as an instant (local time, DST-aware). */
export function todayAt(hour: number, minute: number, now: number): number {
  const d = new Date(now);
  d.setHours(hour, minute, 0, 0);
  return d.getTime();
}

/** Next time strictly after `now` (Kotlin: nextTrigger). */
export function nextTrigger(hour: number, minute: number, now: number): number {
  const d = new Date(todayAt(hour, minute, now));
  if (d.getTime() <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}

/** Latest occurrence at or before `now` — today's or yesterday's. */
export function lastOccurrenceAt(hour: number, minute: number, now: number): number {
  const d = new Date(todayAt(hour, minute, now));
  if (d.getTime() > now) d.setDate(d.getDate() - 1);
  return d.getTime();
}

export type FireDecision = { post: boolean; key: string; markFired: boolean };

/**
 * The daily alarm went off (Kotlin: ReminderTime.onDailyFire). Never posts
 * twice for one occurrence, never posts an answered or stale one.
 */
export function decideDailyFire(args: {
  hour: number;
  minute: number;
  now: number;
  lastFired: string | null;
  isResolved: (day: string) => boolean;
}): FireDecision {
  const at = lastOccurrenceAt(args.hour, args.minute, args.now + EARLY_MS);
  const day = dayKey(at);
  const key = occurrenceKey(day, args.hour, args.minute);
  if (args.lastFired === key) return { post: false, key, markFired: false };
  const stale = args.now - at > CATCH_UP_MS;
  return { post: !stale && !args.isResolved(day), key, markFired: true };
}

/**
 * Re-arm after boot / clock change (Kotlin: ReminderTime.shouldCatchUp): post
 * a dose missed within the window once, unless answered or already fired.
 */
export function decideCatchUp(args: {
  hour: number;
  minute: number;
  now: number;
  lastFired: string | null;
  isResolved: (day: string) => boolean;
  windowMs?: number;
}): { post: boolean; key: string } {
  const at = lastOccurrenceAt(args.hour, args.minute, args.now);
  const day = dayKey(at);
  const key = occurrenceKey(day, args.hour, args.minute);
  const within = args.now - at <= (args.windowMs ?? CATCH_UP_MS);
  return { post: within && args.lastFired !== key && !args.isResolved(day), key };
}

/**
 * A snooze / re-notify alarm went off (Kotlin: ReminderTime.followUpIsCurrent):
 * only valid for the occurrence it was armed for.
 */
export function followUpIsCurrent(args: {
  hour: number;
  minute: number;
  now: number;
  occurrence: string;
}): boolean {
  const at = lastOccurrenceAt(args.hour, args.minute, args.now);
  return occurrenceKey(dayKey(at), args.hour, args.minute) === args.occurrence;
}
