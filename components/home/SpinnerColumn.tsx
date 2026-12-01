import { Text } from "@/components/ui/text";
import { useEffect, useRef } from "react";
import { Pressable, View } from "react-native";

type SpinnerColumnProps = {
  value: number;
  /** Spoken name of the column, e.g. "Hour". */
  label: string;
  onUp: () => void;
  onDown: () => void;
};

const REPEAT_MS = 120;

/**
 * ▲ value ▼. Buttons are 64×56 dp (≥ 48 dp touch target); holding one
 * repeats. The value is an "adjustable" for screen readers (swipe up/down).
 */
export function SpinnerColumn({ value, label, onUp, onDown }: SpinnerColumnProps) {
  const repeat = useRef<ReturnType<typeof setInterval> | null>(null);
  const stop = () => {
    if (repeat.current) clearInterval(repeat.current);
    repeat.current = null;
  };
  useEffect(() => stop, []);

  const startRepeat = (step: () => void) => {
    stop();
    step();
    repeat.current = setInterval(step, REPEAT_MS);
  };

  const shown = String(value).padStart(2, "0");
  return (
    <View className="items-center">
      <Pressable
        onPress={onUp}
        onLongPress={() => startRepeat(onUp)}
        onPressOut={stop}
        delayLongPress={400}
        accessibilityRole="button"
        accessibilityLabel={`${label} up`}
        className="bg-gray-700 rounded-xl w-16 h-14 items-center justify-center active:bg-gray-600 mb-2 border border-gray-800"
      >
        <Text className="text-white text-xl">▲</Text>
      </Pressable>
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityValue={{ text: shown }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(e) => {
          if (e.nativeEvent.actionName === "increment") onUp();
          if (e.nativeEvent.actionName === "decrement") onDown();
        }}
        className="bg-gray-700 rounded-xl w-16 h-16 items-center justify-center border border-gray-800"
      >
        <Text className="text-white text-3xl font-bold">{shown}</Text>
      </View>
      <Pressable
        onPress={onDown}
        onLongPress={() => startRepeat(onDown)}
        onPressOut={stop}
        delayLongPress={400}
        accessibilityRole="button"
        accessibilityLabel={`${label} down`}
        className="bg-gray-700 rounded-xl w-16 h-14 items-center justify-center active:bg-gray-600 mt-2 border border-gray-800"
      >
        <Text className="text-white text-xl">▼</Text>
      </Pressable>
    </View>
  );
}
