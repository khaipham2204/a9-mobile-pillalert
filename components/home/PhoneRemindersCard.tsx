import { SettingsRow, SettingsSection } from "@/components/settings/SettingsList";
import { Text } from "@/components/ui/text";
import { activeSlots, countScheduledReminders, requestNotificationPermission } from "./helpers";
import { DOSE_NOTIFICATION_CHANNEL_ID } from "./types";
import { syncRemindersFromStore, useHomeStore } from "@/store/homeStore";
import Constants from "expo-constants";
import * as IntentLauncher from "expo-intent-launcher";
import * as Notifications from "expo-notifications";
import { useRef, useState } from "react";
import { Linking, Platform } from "react-native";

type Result = { ok: boolean; text: string } | null;

/**
 * Phone-side reminders: diagnostics and shortcuts to the OS settings. Lives in
 * Settings — day to day the reminders just work and need no attention.
 */
export function PhoneRemindersSection() {
  const [result, setResult] = useState<Result>(null);
  const [busy, setBusy] = useState<"check" | "test" | null>(null);
  const running = useRef(false);

  const check = async (test: boolean) => {
    if (running.current) return;
    running.current = true;
    setBusy(test ? "test" : "check");
    try {
      if (!(await syncRemindersFromStore())) {
        setResult({
          ok: false,
          text: "Reminders are off. Allow notifications for Pill Alert in phone settings, then check again.",
        });
        return;
      }
      const expected = activeSlots(useHomeStore.getState().savedData).filter(Boolean).length;
      const count = await countScheduledReminders();
      if (count !== expected) throw new Error("Some reminders are missing. Check again.");
      if (test) {
        if (!(await requestNotificationPermission())) throw new Error("Notifications are turned off for Pill Alert.");
        await Notifications.scheduleNotificationAsync({
          content: { title: "PillAlert test", body: "This is a phone notification test, not a medication confirmation.", sound: "default", data: { kind: "phone-reminder-test" } },
          trigger: { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: 5, channelId: DOSE_NOTIFICATION_CHANNEL_ID },
        });
      }
      setResult({
        ok: true,
        text: (count === 0
          ? "No dose time has tablets yet, so there is nothing to remind."
          : `All ${count} daily ${count === 1 ? "reminder is" : "reminders are"} set on this phone.`) +
          (test ? " A test notification will arrive in 5 seconds." : ""),
      });
    } catch (err) {
      setResult({ ok: false, text: err instanceof Error ? err.message : "Couldn't check the reminders." });
    } finally {
      running.current = false;
      setBusy(null);
    }
  };

  const openAlarmSettings = async () => {
    try {
      if (Platform.OS === "android" && Number(Platform.Version) >= 31) {
        const pkg = Constants.expoConfig?.android?.package;
        if (pkg) {
          await IntentLauncher.startActivityAsync(IntentLauncher.ActivityAction.REQUEST_SCHEDULE_EXACT_ALARM, { data: `package:${pkg}` });
          return;
        }
      }
      await Linking.openSettings();
    } catch {
      await Linking.openSettings().catch(() =>
        setResult({ ok: false, text: "Open phone Settings > Pill Alert to allow notifications and alarms." }),
      );
    }
  };

  return (
    <SettingsSection
      title="Reminders on this phone"
      footer={
        <Text
          accessibilityLiveRegion="polite"
          className={`text-[13px] leading-[19px] ${result ? (result.ok ? "text-pine-deep" : "text-alert") : "text-ink-soft"}`}
        >
          {result?.text ??
            "The phone reminds you even when the pillbox is out of reach. If a reminder doesn't arrive, check that notifications and alarms are allowed."}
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
        label="Send a test notification"
        busy={busy === "test"}
        disabled={busy !== null}
        onPress={() => void check(true)}
      />
      <SettingsRow
        icon="notifications"
        label="Notification settings"
        external
        onPress={() => void Linking.openSettings()}
      />
      <SettingsRow
        icon="alarm"
        label="Alarms and reminders"
        detail="Lets reminders ring on time"
        external
        onPress={() => void openAlarmSettings()}
      />
    </SettingsSection>
  );
}
