import { Text } from "@/components/ui/text";
import { SLOT_THEMES } from "@/constants/slots";
import { format, isToday, isYesterday } from "date-fns";
import { View } from "react-native";
import { tabletsLabel } from "./today";
import type { DoseRecord } from "./types";
import { TIME_FIELDS } from "./types";

type DoseHistoryProps = {
  history: DoseRecord[];
};

const dayLabel = (d: Date) =>
  isToday(d) ? "Today" : isYesterday(d) ? "Yesterday" : format(d, "EEE d MMM");

/** Last few confirmed doses. Clearing lives in Settings, away from daily use. */
export function DoseHistory({ history }: DoseHistoryProps) {
  if (history.length === 0) return null;

  return (
    <View className="mt-8">
      <Text className="font-strong text-[21px] text-ink mb-2">Recently taken</Text>
      <View className="bg-white rounded-2xl border border-line px-4">
        {history.slice(0, 5).map((record, i) => {
          const d = new Date(record.takenAt);
          const theme = SLOT_THEMES[TIME_FIELDS.indexOf(record.slotKey)] ?? SLOT_THEMES[0];
          return (
            <View
              key={record.takenAt + i}
              className={`flex-row py-3.5 ${i > 0 ? "border-t border-line" : ""}`}
            >
              <View className={`w-1.5 rounded-full mr-3 ${theme.stripe}`} />
              <View className="flex-1">
                <View className="flex-row justify-between">
                  <Text className="text-[17px] font-strong text-ink">
                    {theme.name}
                  </Text>
                  <Text className="text-[15px] text-ink-soft">
                    {dayLabel(d)}, {format(d, "HH:mm")}
                  </Text>
                </View>
                <Text className="text-[15px] text-ink-soft mt-0.5">
                  {record.drugs.length === 0
                    ? "No tablets were scheduled"
                    : record.drugs
                        .map((x) => `${x.name}: ${tabletsLabel(x.qty)}`)
                        .join(", ")}
                </Text>
              </View>
            </View>
          );
        })}
      </View>
    </View>
  );
}
