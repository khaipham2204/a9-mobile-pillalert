import { Text } from "@/components/ui/text";
import { SLOT_NAMES } from "@/constants/design";
import { Modal, Pressable, View } from "react-native";
import { minutesOfDay, timeToMinutes } from "./helpers";
import { tabletsLabel } from "./today";
import type { Drug, TimeSlotKey } from "./types";
import { DOSE_SNOOZE_MINUTES, TIME_FIELDS } from "./types";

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
  if (slotIndex === null) return null;

  const slotKey = TIME_FIELDS[slotIndex];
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
      <Pressable onPress={onSnooze} className="flex-1 bg-black/45 justify-end">
        <Pressable onPress={(e) => e.stopPropagation()}>
          <View className="bg-surface rounded-t-xl px-5 pt-5 pb-8">
            <Text className="font-strong text-[22px] text-ink">
              {SLOT_NAMES[slotIndex]} dose
            </Text>
            <Text className="text-[15px] text-ink-2 mt-0.5 tabular-nums">
              Scheduled {scheduledTime ?? ""}
              {lateBy >= 2 ? (
                <Text className="text-danger font-medium">{`, ${lateBy} min overdue`}</Text>
              ) : null}
            </Text>

            <View className="mt-4 border-t border-rule">
              {drugs.length === 0 ? (
                <Text className="text-[15px] text-ink-2 py-3">
                  No tablets are planned for this dose.
                </Text>
              ) : (
                drugs.map((d) => (
                  <View
                    key={d.name}
                    className="flex-row justify-between py-3 border-b border-rule"
                  >
                    <Text className="text-[16px] text-ink">{d.name}</Text>
                    <Text className="text-[16px] font-medium text-ink tabular-nums">
                      {tabletsLabel(d.qty)}
                    </Text>
                  </View>
                ))
              )}
            </View>

            <Pressable
              onPress={() => onConfirm(slotKey, drugs)}
              accessibilityRole="button"
              className="mt-5 bg-brand rounded-md h-12 items-center justify-center"
            >
              <Text className="font-strong text-white text-[16px]">Mark as taken</Text>
            </Pressable>
            <View className="flex-row gap-3 mt-3">
              <Pressable
                onPress={onSnooze}
                accessibilityRole="button"
                className="flex-1 rounded-md h-12 items-center justify-center border border-rule"
              >
                <Text className="font-medium text-ink text-[15px]">
                  Snooze {DOSE_SNOOZE_MINUTES} min
                </Text>
              </Pressable>
              <Pressable
                onPress={onSkip}
                accessibilityRole="button"
                className="flex-1 rounded-md h-12 items-center justify-center border border-rule"
              >
                <Text className="font-medium text-ink text-[15px]">Skip dose</Text>
              </Pressable>
            </View>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
