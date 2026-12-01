import { Text } from "@/components/ui/text";
import { Modal, Pressable, View } from "react-native";
import { formatTime, parseTime } from "./helpers";
import { SpinnerColumn } from "./SpinnerColumn";
import { TIME_ICONS, TIME_LABELS } from "./types";

type TimePickerModalProps = {
  visible: boolean;
  index: number | null;
  times: string[];
  onClose: () => void;
  onChangeTime: (updater: (prev: string[]) => string[]) => void;
};

export function TimePickerModal({
  visible,
  index,
  times,
  onClose,
  onChangeTime,
}: TimePickerModalProps) {
  if (index === null) return null;
  const { h, m } = parseTime(times[index]);

  const adjust = (field: "h" | "m", delta: number) => {
    onChangeTime((prev) => {
      const { h: ph, m: pm } = parseTime(prev[index]);
      const newH = field === "h" ? (ph + delta + 24) % 24 : ph;
      const newM = field === "m" ? (pm + delta + 60) % 60 : pm;
      return prev.map((t, i) => (i === index ? formatTime(newH, newM) : t));
    });
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <Pressable
        onPress={onClose}
        className="flex-1 bg-black/80 items-center justify-center px-6"
      >
        <Pressable onPress={(e) => e.stopPropagation()}>
          <View className="bg-white rounded-3xl p-6 w-72 border border-blue-100 shadow-lg">
            <Text className="text-slate-900 font-bold text-base text-center mb-1">
              {TIME_ICONS[index]} {TIME_LABELS[index]}
            </Text>
            <Text className="text-slate-500 text-xs text-center mb-6">
              Set medication time. Saved to the pillbox and phone reminders when you save the plan.
            </Text>

            <View className="flex-row items-center justify-center gap-4">
              <SpinnerColumn
                value={h}
                label="Hour"
                onUp={() => adjust("h", 1)}
                onDown={() => adjust("h", -1)}
              />
              <Text className="text-blue-700 text-3xl font-bold mb-4">:</Text>
              <SpinnerColumn
                value={m}
                label="Minutes"
                onUp={() => adjust("m", 1)}
                onDown={() => adjust("m", -1)}
              />
            </View>

            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              className="mt-6 min-h-[48px] justify-center bg-blue-600 active:bg-blue-700 rounded-xl py-3 items-center"
            >
              <Text className="text-white font-bold">Confirm</Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
