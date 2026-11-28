import { Text } from "@/components/ui/text";
import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import { format } from "date-fns";
import { Pressable, View } from "react-native";

type Props = {
  now: Date;
  connectedName: string | null;
  connecting: boolean;
  onPressStatus: () => void;
};

const greeting = (h: number) =>
  h < 5 ? "Good evening" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";

export function TodayHeader({ now, connectedName, connecting, onPressStatus }: Props) {
  const connected = !!connectedName;
  return (
    <View className="mb-5">
      <Text className="font-strong text-[30px] leading-[36px] text-ink">
        {greeting(now.getHours())}
      </Text>
      <Text className="text-[17px] text-ink-soft mt-0.5">
        {format(now, "EEEE, d MMMM")}
      </Text>

      {/* Pillbox link status — tapping it goes where the fix is */}
      <Pressable
        onPress={onPressStatus}
        accessibilityRole="button"
        accessibilityLabel={
          connected
            ? `Pillbox ${connectedName} connected. Open settings.`
            : "Pillbox not connected. Connect now."
        }
        className={`mt-4 flex-row items-center rounded-xl px-4 py-3 ${connected ? "bg-pine-wash" : "bg-alert-wash"}`}
      >
        <View
          className={`w-2.5 h-2.5 rounded-full mr-3 ${connected ? "bg-pine" : "bg-alert"}`}
        />
        <Text
          className={`flex-1 text-[15px] font-strong ${connected ? "text-pine-deep" : "text-alert"}`}
          numberOfLines={1}
        >
          {connected
            ? `Pillbox connected (${connectedName})`
            : connecting
              ? "Reconnecting to your pillbox…"
              : "Pillbox not connected"}
        </Text>
        {!connected && !connecting && (
          <Text className="text-[15px] font-strong text-alert mr-1">Connect</Text>
        )}
        <MaterialIcons
          name="chevron-right"
          size={20}
          color={connected ? "#174A3F" : "#B4372E"}
        />
      </Pressable>
    </View>
  );
}
