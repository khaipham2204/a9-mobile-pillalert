import { Text } from "@/components/ui/text";
import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import { Modal, Pressable, View } from "react-native";

type Action = { label: string; onPress: () => void };

type DialogProps = {
  visible: boolean;
  tone: "success" | "problem";
  icon: keyof typeof MaterialIcons.glyphMap;
  title: string;
  body: string;
  primary: Action;
  secondary?: Action;
  /** Tap-outside / back. */
  onClose: () => void;
};

/** One dialog shape for every "what happened, what next" moment. */
export function Dialog({
  visible,
  tone,
  icon,
  title,
  body,
  primary,
  secondary,
  onClose,
}: DialogProps) {
  const success = tone === "success";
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
        className="flex-1 bg-black/55 items-center justify-center px-6"
      >
        <Pressable
          onPress={(e) => e.stopPropagation()}
          className="w-full max-w-sm bg-white rounded-3xl p-6"
        >
          <View
            className={`w-12 h-12 rounded-full items-center justify-center ${success ? "bg-pine-wash" : "bg-alert-wash"}`}
          >
            <MaterialIcons
              name={icon}
              size={26}
              color={success ? "#1F5C4E" : "#B4372E"}
            />
          </View>
          <Text className="font-strong text-[21px] leading-[27px] text-ink mt-4">
            {title}
          </Text>
          <Text className="text-[15px] leading-[22px] text-ink-soft mt-1.5">
            {body}
          </Text>
          <Pressable
            onPress={primary.onPress}
            className="mt-6 bg-pine rounded-xl py-3.5 items-center"
          >
            <Text className="font-strong text-white text-[17px]">
              {primary.label}
            </Text>
          </Pressable>
          {secondary && (
            <Pressable
              onPress={secondary.onPress}
              className="mt-2.5 rounded-xl py-3.5 items-center border-2 border-line"
            >
              <Text className="font-strong text-ink text-[17px]">
                {secondary.label}
              </Text>
            </Pressable>
          )}
        </Pressable>
      </Pressable>
    </Modal>
  );
}
