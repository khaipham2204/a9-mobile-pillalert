import { Text } from "@/components/ui/text";
import { SLOT_THEMES } from "@/constants/slots";
import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import { Modal, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { minutesOfDay, timeToMinutes } from "./helpers";
import { tabletsLabel } from "./today";
import type { Drug, TimeSlotKey } from "./types";
import { TIME_FIELDS } from "./types";

type DoseAlertModalProps = {
  visible: boolean;
  slotIndex: number | null;
  data: Drug[];
  /** Scheduled "HH:mm" for this slot — used to show how late the dose is. */
  scheduledTime?: string;
  onConfirm: (
    slotKey: TimeSlotKey,
    drugs: { name: string; qty: number }[],
  ) => void;
  /** "Skip" — answers the slot for today, no history entry. */
  onSkip: () => void;
  /** Tap-outside / back — hides the modal but keeps the slot unanswered. */
  onSnooze: () => void;
};

export function DoseAlertModal({
  visible,
  slotIndex,
  data,
  scheduledTime,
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
  const lateBy = scheduledMin === null ? 0 : minutesOfDay() - scheduledMin;

  return (
    <Modal
      visible={visible}
      transparent
      statusBarTranslucent
      animationType="slide"
      onRequestClose={onSnooze}
    >
      <Pressable
        onPress={onSnooze}
        className="flex-1 bg-black/60 justify-end"
      >
        <Pressable onPress={(e) => e.stopPropagation()}>
          <View className="bg-white rounded-t-3xl overflow-hidden">
            {/* Slot band */}
            <View className={`${theme.washBg} px-6 pt-6 pb-5`}>
              <View className="flex-row items-center">
                <MaterialIcons name={theme.icon} size={24} color={theme.ink} />
                <Text className={`font-strong text-[17px] ml-2 ${theme.inkText}`}>
                  {theme.name} dose{scheduledTime ? `, ${scheduledTime}` : ""}
                </Text>
              </View>
              <Text className="font-strong text-[30px] leading-[36px] text-ink mt-2">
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
                className="mt-5 bg-pine rounded-2xl py-4 items-center flex-row justify-center"
              >
                <MaterialIcons name="check" size={24} color="#FFFFFF" />
                <Text className="font-strong text-white text-[19px] ml-2">
                  I took them
                </Text>
              </Pressable>
              <View className="flex-row gap-3 mt-3">
                <Pressable
                  onPress={onSnooze}
                  className="flex-1 rounded-2xl py-3.5 items-center border-2 border-line"
                >
                  <Text className="font-strong text-ink text-[17px]">Remind me later</Text>
                </Pressable>
                <Pressable
                  onPress={onSkip}
                  className="flex-1 rounded-2xl py-3.5 items-center border-2 border-line"
                >
                  <Text className="font-strong text-ink-soft text-[17px]">Skip this dose</Text>
                </Pressable>
              </View>
            </View>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
