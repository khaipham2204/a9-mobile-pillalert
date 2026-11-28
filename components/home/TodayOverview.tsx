import { Panel } from "@/components/layout/Chrome";
import { Text } from "@/components/ui/text";
import { SLOT_NAMES } from "@/constants/design";
import { Pressable, View } from "react-native";
import {
  formatCountdown,
  pickNextDose,
  tabletsLabel,
  type SlotStatus,
  type SlotSummary,
} from "./today";

type Props = {
  day: SlotSummary[];
  now: Date;
  onOpenDose: (slotIndex: number) => void;
  onEditPlan: () => void;
};

const STATUS_TEXT: Record<SlotStatus, { label: string; className: string }> = {
  taken: { label: "Taken", className: "text-ok font-medium" },
  skipped: { label: "Skipped", className: "text-ink-2" },
  due: { label: "Due now", className: "text-danger font-strong" },
  missed: { label: "Missed", className: "text-danger font-medium" },
  upcoming: { label: "Scheduled", className: "text-ink-3" },
};

const totalTablets = (s: SlotSummary) => s.pills.reduce((n, p) => n + p.qty, 0);

function NextDose({ day, now, onOpenDose, onEditPlan }: Props) {
  const next = pickNextDose(day);

  if (!next) {
    return (
      <Panel>
        <View className="p-4">
          <Text className="font-strong text-[16px] text-ink">No medication scheduled</Text>
          <Text className="text-[15px] leading-[22px] text-ink-2 mt-1">
            Enter the number of tablets for each compartment and dose time to
            start reminders.
          </Text>
          <Pressable
            onPress={onEditPlan}
            accessibilityRole="button"
            className="mt-3 self-start border border-brand rounded-md px-4 h-10 justify-center"
          >
            <Text className="font-medium text-[15px] text-brand">Set up plan</Text>
          </Pressable>
        </View>
      </Panel>
    );
  }

  const { slot, tomorrow } = next;
  const due = slot.status === "due";
  const overdue =
    due && slot.minutes !== null
      ? now.getHours() * 60 + now.getMinutes() - slot.minutes
      : 0;
  const when = due
    ? overdue >= 2 ? `${overdue} min overdue` : "Due now"
    : `${tomorrow ? "Tomorrow, " : ""}${formatCountdown(slot.minutes!, tomorrow, now)}`;

  return (
    <Panel>
      <View className="px-4 pt-3.5 pb-4">
        <Text className="text-[13px] font-medium text-ink-2">Next dose</Text>
        <View className="flex-row items-baseline mt-1">
          <Text className="font-strong text-[32px] leading-[38px] text-ink tabular-nums">
            {slot.time}
          </Text>
          <Text className="text-[17px] text-ink ml-3">{SLOT_NAMES[slot.index]}</Text>
          <Text
            className={`ml-auto text-[15px] ${due ? "text-danger font-strong" : "text-ink-2"}`}
          >
            {when}
          </Text>
        </View>
        <View className="mt-3 border-t border-rule">
          {slot.pills.map((p, i) => (
            <View
              key={p.name}
              className={`flex-row justify-between pt-2.5 ${i < slot.pills.length - 1 ? "pb-2.5 border-b border-rule" : ""}`}
            >
              <Text className="text-[15px] text-ink">{p.name}</Text>
              <Text className="text-[15px] font-medium text-ink tabular-nums">
                {tabletsLabel(p.qty)}
              </Text>
            </View>
          ))}
        </View>
        {due && (
          <Pressable
            onPress={() => onOpenDose(slot.index)}
            accessibilityRole="button"
            className="mt-4 bg-brand rounded-md h-12 items-center justify-center"
          >
            <Text className="font-strong text-white text-[16px]">Record dose</Text>
          </Pressable>
        )}
      </View>
    </Panel>
  );
}

/** Medication-administration-record style list of today's three doses. */
function TodaySchedule({ day, onOpenDose }: Pick<Props, "day" | "onOpenDose">) {
  return (
    <Panel title="Today's schedule">
      <View className="flex-row px-4 py-2 border-b border-rule">
        <Text className="w-16 text-[13px] text-ink-3">Time</Text>
        <Text className="flex-1 text-[13px] text-ink-3">Dose</Text>
        <Text className="w-20 text-[13px] text-ink-3 text-right">Tablets</Text>
        <Text className="w-24 text-[13px] text-ink-3 text-right">Status</Text>
      </View>
      {day.map((slot, i) => {
        const count = totalTablets(slot);
        const st = STATUS_TEXT[slot.status];
        const actionable = count > 0 && slot.status === "due";
        return (
          <Pressable
            key={slot.index}
            disabled={!actionable}
            onPress={() => onOpenDose(slot.index)}
            accessibilityRole={actionable ? "button" : undefined}
            className={`flex-row items-center px-4 h-12 ${i < day.length - 1 ? "border-b border-rule" : ""}`}
          >
            <Text className="w-16 text-[15px] font-medium text-ink tabular-nums">
              {slot.time}
            </Text>
            <Text className="flex-1 text-[15px] text-ink">{SLOT_NAMES[slot.index]}</Text>
            <Text className="w-20 text-[15px] text-ink text-right tabular-nums">
              {count > 0 ? count : "–"}
            </Text>
            <Text className={`w-24 text-[14px] text-right ${count > 0 ? st.className : "text-ink-3"}`}>
              {count > 0 ? st.label : "None"}
            </Text>
          </Pressable>
        );
      })}
    </Panel>
  );
}

export function TodayOverview(props: Props) {
  return (
    <>
      <NextDose {...props} />
      <TodaySchedule day={props.day} onOpenDose={props.onOpenDose} />
    </>
  );
}
