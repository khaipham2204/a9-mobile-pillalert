import { useEffect, useState } from "react";
import { minutesOfDay, timeToMinutes, todayKey } from "./helpers";
import { nextTickDelay } from "./reminderLogic";
import type { Drug, SlotDayState } from "./types";
import { DOSE_CATCH_UP_MINUTES, TIME_FIELDS } from "./types";

export type SlotStatus = "taken" | "skipped" | "due" | "missed" | "upcoming";

export type SlotSummary = {
  index: number;
  time: string;
  minutes: number | null;
  status: SlotStatus;
  pills: { name: string; qty: number }[];
};

/** Where each of today's three dose times stands right now. */
export function summarizeDay(
  times: string[],
  data: Drug[],
  slotState: SlotDayState,
  now: Date = new Date(),
): SlotSummary[] {
  const nowMin = minutesOfDay(now);
  const answered = slotState.date === todayKey() ? slotState.resolved : {};
  return TIME_FIELDS.map((field, index) => {
    const time = times[index] ?? "";
    const minutes = timeToMinutes(time);
    const pills = data
      .filter((d) => d[field] > 0)
      .map((d) => ({ name: d.name, qty: d[field] }));
    const resolution = answered[`${index}`];
    let status: SlotStatus;
    if (resolution) status = resolution;
    else if (minutes === null || minutes > nowMin) status = "upcoming";
    else if (nowMin - minutes <= DOSE_CATCH_UP_MINUTES) status = "due";
    else status = "missed";
    return { index, time, minutes, status, pills };
  });
}

/**
 * The dose to put in front of the user: one waiting for an answer first, then
 * the next one later today, otherwise tomorrow's earliest dose.
 */
export function pickNextDose(day: SlotSummary[]): {
  slot: SlotSummary;
  tomorrow: boolean;
} | null {
  const withPills = day.filter((s) => s.pills.length > 0 && s.minutes !== null);
  if (withPills.length === 0) return null;
  const due = withPills.find((s) => s.status === "due");
  if (due) return { slot: due, tomorrow: false };
  const later = withPills.find((s) => s.status === "upcoming");
  if (later) return { slot: later, tomorrow: false };
  const first = [...withPills].sort((a, b) => a.minutes! - b.minutes!)[0];
  return { slot: { ...first, status: "upcoming" }, tomorrow: true };
}

/** "in 45 min", "in 3 h 20 min" — always relative to `now`. */
export function formatCountdown(
  targetMinutes: number,
  tomorrow: boolean,
  now: Date = new Date(),
): string {
  let diff = targetMinutes - minutesOfDay(now);
  if (tomorrow || diff < 0) diff += 24 * 60;
  if (diff < 1) return "now";
  const h = Math.floor(diff / 60);
  const m = diff % 60;
  if (h === 0) return `in ${m} min`;
  return m === 0 ? `in ${h} h` : `in ${h} h ${m} min`;
}

export const tabletsLabel = (qty: number) =>
  `${qty} ${qty === 1 ? "tablet" : "tablets"}`;

/**
 * Calls `onTick` just after every minute boundary (and at least every
 * `maxGapMs`), re-arming a one-shot timer each time instead of a free-running
 * interval that drifts up to 30 s behind the clock. Returns a stop function.
 */
export function startMinuteTicker(onTick: () => void, maxGapMs = 30_000): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const arm = () => {
    timer = setTimeout(() => {
      if (stopped) return;
      onTick();
      arm();
    }, nextTickDelay(Date.now(), maxGapMs));
  };
  arm();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}

/** Re-renders the caller each minute (aligned) so relative times stay honest. */
export function useNow(maxGapMs = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => startMinuteTicker(() => setNow(new Date()), maxGapMs), [maxGapMs]);
  return now;
}
