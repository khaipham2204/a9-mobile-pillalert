import { Text } from "@/components/ui/text";
import { C } from "@/constants/design";
import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import { Modal, Pressable, View } from "react-native";

type LabelPickerModalProps = {
  visible: boolean;
  label: string;
  onPressCamera: () => void;
  onPressNote: () => void;
  onClose: () => void;
};

/** Chooser popup shown when tapping a drug's label — pick photo or note. */
export function LabelPickerModal({
  visible,
  label,
  onPressCamera,
  onPressNote,
  onClose,
}: LabelPickerModalProps) {
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <Pressable
        onPress={onClose}
        className="flex-1 bg-black/45 items-center justify-center px-6"
      >
        <Pressable onPress={(e) => e.stopPropagation()} className="w-full max-w-xs">
          <View className="bg-surface rounded-lg p-5 items-center">
            <Text className="text-ink font-strong text-[16px] text-center mb-5">
              {label}
            </Text>
            <View className="flex-row gap-8">
              <Pressable onPress={onPressCamera} className="items-center gap-2">
                <View className="w-16 h-16 rounded-md items-center justify-center border border-rule">
                  <MaterialIcons name="photo-camera" size={26} color={C.ink2} />
                </View>
                <Text className="text-ink-2 text-[13px] font-strong">Photo</Text>
              </Pressable>
              <Pressable onPress={onPressNote} className="items-center gap-2">
                <View className="w-16 h-16 rounded-md items-center justify-center border border-rule">
                  <MaterialIcons name="notes" size={26} color={C.ink2} />
                </View>
                <Text className="text-ink-2 text-[13px] font-strong">Note</Text>
              </Pressable>
            </View>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
