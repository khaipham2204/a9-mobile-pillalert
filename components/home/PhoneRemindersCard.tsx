import { syncSlotNotifications, requestNotificationPermission } from "./helpers";
import { DOSE_NOTIFICATION_CHANNEL_ID, TIME_FIELDS } from "./types";
import { useHomeStore } from "@/store/homeStore";
import Constants from "expo-constants";
import * as IntentLauncher from "expo-intent-launcher";
import * as Notifications from "expo-notifications";
import { useRef, useState } from "react";
import { Linking, Platform, Pressable, Text, View } from "react-native";

export function PhoneRemindersCard() {
  const [message, setMessage] = useState("Phone reminders work independently of Bluetooth. Check phone permissions if an alert is missed.");
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const check = async (test: boolean) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      if (!(await syncSlotNotifications(useHomeStore.getState().times))) {
        setMessage("Phone reminders are not ready. Enable notifications in phone settings, then check again.");
        return;
      }
      const scheduled = await Notifications.getAllScheduledNotificationsAsync();
      const count = TIME_FIELDS.filter((slot) => scheduled.some((r) => r.identifier === `pillalert-dose-${slot}`)).length;
      if (count !== TIME_FIELDS.length) throw new Error("Some phone reminders are missing. Please check again.");
      if (test) {
        if (!(await requestNotificationPermission())) throw new Error("Phone notification permission is disabled.");
        await Notifications.scheduleNotificationAsync({
          content: { title: "PillAlert test", body: "This is a phone notification test, not a medication confirmation.", sound: "default", data: { kind: "phone-reminder-test" } },
          trigger: { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: 5, channelId: DOSE_NOTIFICATION_CHANNEL_ID },
        });
      }
      setMessage(`${count} phone reminders registered. ${test ? "Test notification scheduled in 5 seconds. " : ""}Allow notifications and exact alarms in phone settings; registration alone does not confirm delivery.`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Unable to check phone reminders.");
    } finally {
      running.current = false;
      setBusy(false);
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
      await Linking.openSettings().catch(() => setMessage("Open phone Settings > Pill Alert to allow notifications and alarms."));
    }
  };
  return <View className="my-3 rounded-2xl bg-white p-4">
    <Text className="text-lg font-bold text-slate-900">Phone reminders</Text>
    <Text accessibilityLiveRegion="polite" className="my-2 text-sm text-slate-700">{message}</Text>
    <Pressable disabled={busy} onPress={() => void check(false)}><Text className="py-2 font-bold text-blue-700">{busy ? "Checking…" : "Check phone reminders"}</Text></Pressable>
    <Pressable disabled={busy} onPress={() => void check(true)}><Text className="py-2 font-bold text-blue-700">Test phone notification</Text></Pressable>
    <Pressable onPress={() => void Linking.openSettings()}><Text className="py-2 text-blue-700">Notification settings</Text></Pressable>
    <Pressable onPress={() => void openAlarmSettings()}><Text className="py-2 text-blue-700">Alarm settings</Text></Pressable>
  </View>;
}
