import { Text } from "@/components/ui/text";
import { SLOT_THEMES } from "@/constants/slots";
import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import { Modal, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { minutesOfDay, timeToMinutes } from "./helpers";
import { dayKeyOf, minutesSinceOccurrence } from "./reminderLogic";
import { tabletsLabel } from "./today";
import type { Drug, TimeSlotKey } from "./types";
import { DOSE_SNOOZE_MINUTES, TIME_FIELDS } from "./types";

type DoseAlertModalProps = {
  visible: boolean;
  slotIndex: number | null;
  data: Drug[];
  /** Scheduled "HH:mm" for this slot — used to show how late the dose is. */
  scheduledTime?: string;
  /** Day (yyyy-MM-dd) of the dose — yesterday's for an evening dose
   * answered after midnight. */
  scheduledDate?: string | null;
  /** The screen's clock (minute-aligned), for "X min late". */
  now: Date;
  onConfirm: (
    slotKey: TimeSlotKey,
    drugs: { name: string; qty: number }[],
  ) => void;
  /** "Skip" — answers the slot for today, no history entry. */
  onSkip: () => void;
  /** "Remind me later" / Android back — hides the sheet, keeps the slot
   * unanswered and re-reminds (the screen confirms when, in a snackbar). */
  onSnooze: () => void;
};

export function DoseAlertModal({
  visible,
  slotIndex,
  data,
  scheduledTime,
  scheduledDate,
  now,
  onConfirm,
  onSkip,
  onSnooze,
}: DoseAlertModalProps) {
  // The sheet is drawn edge to edge: without this the bottom row of buttons
  // sat under the Android navigation bar and could not be tapped.
  const { bottom } = useSafeAreaInsets();
  if (slotIndex === null) return null;

  const slotKey = TIME_FIELDS[slotIndex];
  const theme = SLOT_THEMES[slotIndex];
  const drugs = data
    .filter((d) => d[slotKey] > 0)
    .map((d) => ({ name: d.name, qty: d[slotKey] }));

  const scheduledMin = scheduledTime ? timeToMinutes(scheduledTime) : null;
  const lateBy =
    scheduledMin === null
      ? 0
      : scheduledDate
        ? minutesSinceOccurrence(scheduledDate, scheduledMin, now.getTime())
        : minutesOfDay(now) - scheduledMin;
  // Past midnight the sheet is about yesterday's dose — say so.
  const yesterday = !!scheduledDate && scheduledDate !== dayKeyOf(now.getTime());
  const title = `${theme.name} dose${scheduledTime ? `, ${scheduledTime}` : ""}${yesterday ? " yesterday" : ""}`;

  return (
    <Modal
      visible={visible}
      transparent
      statusBarTranslucent
      animationType="slide"
      // Android back = "Remind me later" (the snackbar says when).
      onRequestClose={onSnooze}
    >
      {/* Backdrop: tapping it does nothing — an elderly user brushing the
          screen must not silently dismiss a dose. Answer with a button. */}
      <View className="flex-1 bg-black/60 justify-end">
        <View
          accessibilityViewIsModal
          className="bg-white rounded-t-3xl overflow-hidden"
        >
          {/* Slot band */}
          <View className={`${theme.washBg} px-6 pt-6 pb-5`}>
            <View className="flex-row items-center">
              <MaterialIcons name={theme.icon} size={24} color={theme.ink} />
              <Text className={`font-strong text-[17px] ml-2 ${theme.inkText}`}>
                {title}
              </Text>
            </View>
            <Text
              accessibilityRole="header"
              className="font-strong text-[30px] leading-[36px] text-ink mt-2"
            >
              Time to take your tablets
            </Text>
            {lateBy >= 2 && (
              <Text className="text-[15px] font-strong text-alert mt-1">
                {lateBy} min late
              </Text>
            )}
          </View>
          <View className={`h-1.5 ${theme.stripe}`} />

          <View className="px-6 pt-4" style={{ paddingBottom: bottom + 24 }}>
            {drugs.length === 0 ? (
              <Text className="text-[17px] text-ink-soft py-2">
                No tablets are planned for this time.
              </Text>
            ) : (
              drugs.map((d, i) => (
                <View
                  key={d.name}
                  accessible
                  accessibilityLabel={`${d.name}: ${tabletsLabel(d.qty)}`}
                  className={`flex-row items-baseline justify-between py-3 ${i > 0 ? "border-t border-line" : ""}`}
                >
                  <Text className="text-[19px] text-ink flex-1">{d.name}</Text>
                  <Text className={`font-strong text-[19px] ${theme.inkText}`}>
                    {tabletsLabel(d.qty)}
                  </Text>
                </View>
              ))
            )}

            <Pressable
              onPress={() => onConfirm(slotKey, drugs)}
              accessibilityRole="button"
              accessibilityLabel={`I took my ${theme.name.toLowerCase()} tablets`}
              className="mt-5 bg-pine rounded-2xl min-h-[60px] py-4 items-center flex-row justify-center"
            >
              <MaterialIcons name="check" size={24} color="#FFFFFF" />
              <Text className="font-strong text-white text-[19px] ml-2">
                I took them
              </Text>
            </Pressable>

            <Pressable
              onPress={onSnooze}
              accessibilityRole="button"
              accessibilityLabel={`Remind me again in ${DOSE_SNOOZE_MINUTES} minutes`}
              className="mt-3 rounded-2xl min-h-[56px] py-3.5 items-center flex-row justify-center border-2 border-pine bg-white"
            >
              <MaterialIcons name="snooze" size={22} color="#1F5C4E" />
              <Text className="font-strong text-pine text-[17px] ml-2">
                Remind me in {DOSE_SNOOZE_MINUTES} min
              </Text>
            </Pressable>

            {/* Skipping is final for today: set apart, quieter, alert tone. */}
            <View className="mt-6 pt-4 border-t border-line items-center">
              <Pressable
                onPress={onSkip}
                accessibilityRole="button"
                accessibilityLabel="Skip this dose. It will be marked as skipped for today."
                className="min-h-[48px] px-5 rounded-xl flex-row items-center justify-center"
              >
                <MaterialIcons name="block" size={20} color="#B4372E" />
                <Text className="font-strong text-alert text-[17px] ml-2">
                  Skip this dose
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </View>
    </Modal>
  );
}
