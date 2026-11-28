import { Text } from "@/components/ui/text";
import { INK_FAINT, INK_SOFT } from "@/constants/slots";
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
    <View className="mb-7">
      <Text className="font-strong text-[15px] text-ink-soft mb-2 ml-1">{title}</Text>
      <View className="bg-white rounded-2xl border border-line overflow-hidden">
        {children}
      </View>
      {footer ? <View className="mt-2 mx-1">{footer}</View> : null}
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
  const color =
    tone === "danger" ? "#B4372E" : tone === "primary" ? "#1F5C4E" : "#1B2A33";
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress || disabled || busy}
      accessibilityRole={onPress ? "button" : undefined}
      className={`flex-row items-center px-4 min-h-[56px] py-3 ${first ? "" : "border-t border-line"}`}
      style={disabled ? { opacity: 0.5 } : undefined}
    >
      <MaterialIcons name={icon} size={22} color={tone === "default" ? INK_SOFT : color} />
      <View className="flex-1 ml-3">
        <Text className="text-[17px] font-strong" style={{ color }}>
          {label}
        </Text>
        {detail ? (
          <Text className="text-[13px] text-ink-soft mt-0.5">{detail}</Text>
        ) : null}
      </View>
      {busy ? (
        <ActivityIndicator size="small" color={INK_SOFT} />
      ) : onPress ? (
        <MaterialIcons
          name={external ? "open-in-new" : "chevron-right"}
          size={external ? 18 : 22}
          color={INK_FAINT}
        />
      ) : null}
    </Pressable>
  );
}
