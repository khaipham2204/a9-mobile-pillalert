import { Panel } from "@/components/layout/Chrome";
import { Text } from "@/components/ui/text";
import { SLOT_NAMES } from "@/constants/design";
import { format, isToday, isYesterday } from "date-fns";
import { View } from "react-native";
import { tabletsLabel } from "./today";
import type { DoseRecord } from "./types";
import { TIME_FIELDS } from "./types";

type DoseHistoryProps = {
  history: DoseRecord[];
};

const dayLabel = (d: Date) =>
  isToday(d) ? "Today" : isYesterday(d) ? "Yesterday" : format(d, "d MMM yyyy");

/** Last recorded doses. Clearing lives in Settings, away from daily use. */
export function DoseHistory({ history }: DoseHistoryProps) {
  if (history.length === 0) return null;

  return (
    <Panel title="Recent activity">
      {history.slice(0, 5).map((record, i, list) => {
        const d = new Date(record.takenAt);
        const slot = SLOT_NAMES[TIME_FIELDS.indexOf(record.slotKey)] ?? record.slotKey;
        return (
          <View
            key={record.takenAt + i}
            className={`px-4 py-3 ${i < list.length - 1 ? "border-b border-rule" : ""}`}
          >
            <View className="flex-row justify-between">
              <Text className="text-[15px] text-ink">
                {slot} dose <Text className="text-ok font-medium">taken</Text>
              </Text>
              <Text className="text-[14px] text-ink-2 tabular-nums">
                {dayLabel(d)}, {format(d, "HH:mm")}
              </Text>
            </View>
            <Text className="text-[14px] text-ink-2 mt-0.5">
              {record.drugs.length === 0
                ? "No tablets were scheduled"
                : record.drugs.map((x) => `${x.name}: ${tabletsLabel(x.qty)}`).join("; ")}
            </Text>
          </View>
        );
      })}
    </Panel>
  );
}
