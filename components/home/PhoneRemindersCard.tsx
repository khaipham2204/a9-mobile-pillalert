import { SettingsRow, SettingsSection } from "@/components/settings/SettingsList";
import { Text } from "@/components/ui/text";
import { SLOT_THEMES } from "@/constants/slots";
import { syncRemindersFromStore, useHomeStore } from "@/store/homeStore";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import {
  activeSlots,
  getReminderHealth,
  inspectReminders,
  openDndAccessSettings,
  openExactAlarmSettings,
  openNotificationSettings,
  scheduleTestReminder,
} from "./helpers";
import type { ReminderHealth } from "./reminderLogic";
import { TEST_REMINDER_DELAY_MS } from "./types";

type Result = { ok: boolean; text: string } | null;

const clock = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/**
 * Phone-side reminders: diagnostics and shortcuts to the OS settings. Lives in
 * Settings — day to day the reminders just work and need no attention.
 *
 * "Check reminders" verifies each alarm really exists (Android:
 * PendingIntent FLAG_NO_CREATE) and reports exact-alarm access; the test goes
 * through the real alarm → receiver → channel path, so a passing test means
 * the dose reminders can ring too.
 */
export function PhoneRemindersSection() {
  const [result, setResult] = useState<Result>(null);
  const [busy, setBusy] = useState<"check" | "test" | null>(null);
  const [health, setHealth] = useState<ReminderHealth | null>(null);
  const running = useRef(false);

  const refreshHealth = useCallback(() => {
    getReminderHealth().then(setHealth).catch(() => setHealth(null));
  }, []);

  useEffect(() => {
    refreshHealth();
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") refreshHealth();
    });
    return () => sub.remove();
  }, [refreshHealth]);

  const check = async (test: boolean) => {
    if (running.current) return;
    running.current = true;
    setBusy(test ? "test" : "check");
    try {
      const ready = await syncRemindersFromStore({ prompt: true });
      const h = await getReminderHealth();
      setHealth(h);
      if (!ready || !h.notifications || !h.channel) {
        setResult({
          ok: false,
          text: !h.notifications
            ? "Notifications are off for Pill Alert. Tap \"Notification settings\" and turn them on, then check again."
            : "The \"Dose reminders\" notifications are blocked. Turn them on in Notification settings, then check again.",
        });
        return;
      }

      const active = activeSlots(useHomeStore.getState().savedData);
      const found = await inspectReminders();
      const missing = active.flatMap((on, i) =>
        on && !found.some((r) => r.slotIndex === i && r.armed) ? [SLOT_THEMES[i].name] : [],
      );
      if (missing.length) {
        throw new Error(`Not set on this phone: ${missing.join(", ")}. Check again; if it stays missing, restart the app.`);
      }

      const lines = found
        .filter((r) => active[r.slotIndex])
        .map((r) => `${SLOT_THEMES[r.slotIndex].name}: next ${r.nextAt ? clock(r.nextAt) : "set"}`);
      let text =
        lines.length === 0
          ? "No dose time has tablets yet, so there is nothing to remind."
          : `All ${lines.length} daily ${lines.length === 1 ? "reminder is" : "reminders are"} set on this phone (${lines.join("; ")}).`;
      if (!h.exactAlarms) {
        text += " Alarms & reminders is NOT allowed, so reminders may ring late — allow it below.";
      }

      if (test) {
        const via = await scheduleTestReminder(TEST_REMINDER_DELAY_MS);
        text += ` A test reminder will ring in ${Math.round(TEST_REMINDER_DELAY_MS / 1000)} seconds${
          via === "alarm" ? " through the same alarm as the dose reminders" : ""
        }. You can leave the app or lock the phone.`;
      }
      setResult({ ok: h.exactAlarms, text });
    } catch (err) {
      setResult({ ok: false, text: err instanceof Error ? err.message : "Couldn't check the reminders." });
    } finally {
      running.current = false;
      setBusy(null);
    }
  };

  const android = Platform.OS === "android";
  return (
    <SettingsSection
      title="Reminders on this phone"
      footer={
        <Text
          accessibilityLiveRegion="polite"
          className={`text-[13px] leading-[19px] ${result ? (result.ok ? "text-pine-deep" : "text-alert") : "text-ink-soft"}`}
        >
          {result?.text ??
            "The phone reminds you even when the pillbox is out of reach, at the times in the plan saved to the pillbox. If a reminder doesn't arrive, check that notifications and alarms are allowed."}
        </Text>
      }
    >
      <SettingsRow
        first
        icon="fact-check"
        label="Check reminders"
        busy={busy === "check"}
        disabled={busy !== null}
        onPress={() => void check(false)}
      />
      <SettingsRow
        icon="notifications-active"
        label="Send a test reminder"
        detail={`Rings in ${Math.round(TEST_REMINDER_DELAY_MS / 1000)} seconds`}
        busy={busy === "test"}
        disabled={busy !== null}
        onPress={() => void check(true)}
      />
      <SettingsRow
        icon="notifications"
        label="Notification settings"
        detail={health ? (health.notifications && health.channel ? "On" : "Off — reminders can't ring") : undefined}
        external
        onPress={() => void openNotificationSettings()}
      />
      {android && (
        <SettingsRow
          icon="alarm"
          label="Alarms and reminders"
          detail={
            health
              ? health.exactAlarms
                ? "Allowed — reminders ring on time"
                : "Not allowed — reminders may ring late"
              : "Lets reminders ring on time"
          }
          external
          onPress={() => void openExactAlarmSettings()}
        />
      )}
      {android && (
        <SettingsRow
          icon="do-not-disturb-on"
          label="Ring during Do Not Disturb"
          detail={
            health?.dndAccess
              ? "Allowed"
              : "Optional. Reminders are alarms and usually ring when Do Not Disturb allows alarms; allow this to ring in every Do Not Disturb mode."
          }
          external
          onPress={() => void openDndAccessSettings()}
        />
      )}
    </SettingsSection>
  );
}
