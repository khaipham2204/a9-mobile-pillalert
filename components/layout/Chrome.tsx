import { Text } from "@/components/ui/text";
import type { ReactNode } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

/** Fixed white top bar; also covers the status-bar area so content never scrolls under the clock. */
export function AppBar({ title, right }: { title: string; right?: ReactNode }) {
  const { top } = useSafeAreaInsets();
  return (
    <View className="bg-surface border-b border-rule" style={{ paddingTop: top }}>
      <View className="h-14 px-4 flex-row items-center justify-between">
        <Text className="font-strong text-[20px] text-ink">{title}</Text>
        {right}
      </View>
    </View>
  );
}

/** A bordered white section with an optional heading row. */
export function Panel({
  title,
  action,
  children,
  className = "",
}: {
  title?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <View className={`bg-surface border border-rule rounded-lg mb-4 ${className}`}>
      {title ? (
        <View className="flex-row items-center justify-between px-4 pt-3.5 pb-2.5 border-b border-rule">
          <Text className="font-strong text-[16px] text-ink">{title}</Text>
          {action}
        </View>
      ) : null}
      {children}
    </View>
  );
}
