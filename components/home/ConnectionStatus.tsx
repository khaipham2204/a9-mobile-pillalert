import { Text } from "@/components/ui/text";
import { C } from "@/constants/design";
import { ActivityIndicator, Pressable, View } from "react-native";

type Props = {
  connected: boolean;
  connecting: boolean;
  onPress: () => void;
};

/** Pillbox link state for the app bar. Tapping goes where the fix is. */
export function ConnectionStatus({ connected, connecting, onPress }: Props) {
  if (connected) {
    return (
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel="Pillbox connected. Open settings."
        hitSlop={8}
        className="flex-row items-center"
      >
        <View className="w-2 h-2 rounded-full bg-ok mr-2" />
        <Text className="text-[14px] font-medium text-ink-2">Pillbox connected</Text>
      </Pressable>
    );
  }
  if (connecting) {
    return (
      <View className="flex-row items-center">
        <ActivityIndicator size="small" color={C.ink3} />
        <Text className="text-[14px] text-ink-2 ml-2">Reconnecting</Text>
      </View>
    );
  }
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel="Pillbox not connected. Connect."
      className="flex-row items-center border border-brand rounded-md px-3 h-9"
    >
      <View className="w-2 h-2 rounded-full bg-danger mr-2" />
      <Text className="text-[14px] font-medium text-brand">Connect pillbox</Text>
    </Pressable>
  );
}
