import { Text } from "@/components/ui/text";
import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import { useCallback, useEffect, useState } from "react";
import { AppState, Pressable, View } from "react-native";
import {
  getReminderHealth,
  openDoseChannelSettings,
  openExactAlarmSettings,
  openNotificationSettings,
} from "./helpers";
import { reminderIssues, type ReminderHealth, type ReminderIssue } from "./reminderLogic";

const COPY: Record<
  ReminderIssue,
  { title: string; body: string; action: string; open: () => Promise<void> }
> = {
  notifications: {
    title: "Phone reminders are off",
    body: "Notifications for Pill Alert are turned off, so the phone can't remind you at dose times.",
    action: "Turn on notifications",
    open: openNotificationSettings,
  },
  channel: {
    title: "Dose reminders are blocked",
    body: "The \"Dose reminders\" notification type is turned off for Pill Alert.",
    action: "Turn on dose reminders",
    open: openDoseChannelSettings,
  },
  exactAlarms: {
    title: "Reminders may ring late",
    body: "Allow \"Alarms & reminders\" for Pill Alert so reminders ring at the exact time.",
    action: "Allow alarms",
    open: openExactAlarmSettings,
  },
};

/**
 * Persistent warning on Home while something stops the phone reminders from
 * ringing (on time). Re-checks whenever the app comes back to the front, so
 * it disappears as soon as the user fixed it in phone settings.
 */
export function ReminderHealthBanner({ planned }: { planned: boolean }) {
  const [health, setHealth] = useState<ReminderHealth | null>(null);

  const refresh = useCallback(() => {
    getReminderHealth()
      .then(setHealth)
      .catch(() => setHealth(null));
  }, []);

  useEffect(() => {
    refresh();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") refresh();
    });
    return () => sub.remove();
  }, [refresh]);

  if (!planned || !health) return null;
  const issues = reminderIssues(health);
  if (issues.length === 0) return null;

  return (
    <View
      accessibilityRole="alert"
      className="bg-alert-wash rounded-2xl border border-alert p-4 mb-4"
    >
      {issues.map((issue, i) => {
        const copy = COPY[issue];
        return (
          <View key={issue} className={i > 0 ? "mt-4 pt-4 border-t border-line" : ""}>
            <View className="flex-row items-center">
              <MaterialIcons name="notifications-off" size={22} color="#B4372E" />
              <Text className="font-strong text-[17px] text-alert ml-2 flex-1">
                {copy.title}
              </Text>
            </View>
            <Text className="text-[15px] text-ink mt-1 leading-[22px]">{copy.body}</Text>
            <Pressable
              onPress={() => void copy.open()}
              accessibilityRole="button"
              accessibilityLabel={copy.action}
              className="mt-3 self-start bg-alert rounded-xl px-4 min-h-[48px] justify-center"
            >
              <Text className="font-strong text-white text-[17px]">{copy.action}</Text>
            </Pressable>
          </View>
        );
      })}
    </View>
  );
}
