import { Text } from "@/components/ui/text";
import { Modal, Pressable, View } from "react-native";

type Action = { label: string; onPress: () => void };

type DialogProps = {
  visible: boolean;
  title: string;
  body: string;
  primary: Action;
  secondary?: Action;
  /** Tap-outside / back. */
  onClose: () => void;
};

/** Plain confirmation / problem dialog: title, explanation, stacked actions. */
export function Dialog({
  visible,
  title,
  body,
  primary,
  secondary,
  onClose,
}: DialogProps) {
  return (
    <Modal
      visible={visible}
      transparent
      statusBarTranslucent
      animationType="fade"
      onRequestClose={onClose}
    >
      <Pressable
        onPress={onClose}
        className="flex-1 bg-black/45 items-center justify-center px-6"
      >
        <Pressable
          onPress={(e) => e.stopPropagation()}
          className="w-full max-w-sm bg-surface rounded-lg p-5"
        >
          <Text className="font-strong text-[18px] text-ink">{title}</Text>
          <Text className="text-[15px] leading-[22px] text-ink-2 mt-2">{body}</Text>
          <View className="mt-5">
            <Pressable
              onPress={primary.onPress}
              accessibilityRole="button"
              className="bg-brand rounded-md h-11 items-center justify-center"
            >
              <Text className="font-strong text-white text-[15px]">{primary.label}</Text>
            </Pressable>
            {secondary && (
              <Pressable
                onPress={secondary.onPress}
                accessibilityRole="button"
                className="mt-2.5 rounded-md h-11 items-center justify-center border border-rule"
              >
                <Text className="font-medium text-ink text-[15px]">{secondary.label}</Text>
              </Pressable>
            )}
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
