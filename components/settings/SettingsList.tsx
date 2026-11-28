import { Text } from "@/components/ui/text";
import { C } from "@/constants/design";
import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";

export function SettingsSection({
  title,
  footer,
  children,
}: {
  title: string;
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <View className="mb-6">
      <Text className="font-medium text-[13px] text-ink-2 mb-1.5 ml-1">{title}</Text>
      <View className="bg-surface rounded-lg border border-rule overflow-hidden">
        {children}
      </View>
      {footer ? <View className="mt-1.5 mx-1">{footer}</View> : null}
    </View>
  );
}

type RowProps = {
  icon: keyof typeof MaterialIcons.glyphMap;
  label: string;
  detail?: string;
  onPress?: () => void;
  tone?: "default" | "primary" | "danger";
  busy?: boolean;
  disabled?: boolean;
  first?: boolean;
  /** Opens something outside the app (phone settings). */
  external?: boolean;
};

export function SettingsRow({
  icon,
  label,
  detail,
  onPress,
  tone = "default",
  busy,
  disabled,
  first,
  external,
}: RowProps) {
  const color = tone === "danger" ? C.danger : tone === "primary" ? C.brand : C.ink;
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress || disabled || busy}
      accessibilityRole={onPress ? "button" : undefined}
      className={`flex-row items-center px-4 min-h-[52px] py-2.5 ${first ? "" : "border-t border-rule"}`}
      style={disabled ? { opacity: 0.45 } : undefined}
    >
      <MaterialIcons name={icon} size={20} color={tone === "default" ? C.ink2 : color} />
      <View className="flex-1 ml-3.5">
        <Text className="text-[15px]" style={{ color }}>
          {label}
        </Text>
        {detail ? <Text className="text-[13px] text-ink-2 mt-0.5">{detail}</Text> : null}
      </View>
      {busy ? (
        <ActivityIndicator size="small" color={C.ink3} />
      ) : onPress ? (
        <MaterialIcons
          name={external ? "open-in-new" : "chevron-right"}
          size={external ? 16 : 20}
          color={C.ink3}
        />
      ) : null}
    </Pressable>
  );
}
