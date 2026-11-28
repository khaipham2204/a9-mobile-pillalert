import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

/** Paper strip under the translucent status bar so scrolled content never runs beneath the clock. */
export function StatusBarBackdrop() {
  const { top } = useSafeAreaInsets();
  return (
    <View
      pointerEvents="none"
      className="absolute left-0 right-0 top-0 bg-paper"
      style={{ height: top }}
    />
  );
}
