import { Text } from "@/components/ui/text";
import { INK_FAINT, INK_SOFT, PINE, SLOT_THEMES } from "@/constants/slots";
import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import { Pressable, View } from "react-native";
import {
  formatCountdown,
  pickNextDose,
  tabletsLabel,
  type SlotStatus,
  type SlotSummary,
} from "./today";

const ALERT = "#B4372E";

const STATUS: Record<
  SlotStatus,
  { label: string; icon: keyof typeof MaterialIcons.glyphMap; color: string }
> = {
  taken: { label: "Taken", icon: "check-circle", color: PINE },
  skipped: { label: "Skipped", icon: "remove-circle-outline", color: INK_SOFT },
  due: { label: "Due now", icon: "notifications-active", color: ALERT },
  missed: { label: "Missed", icon: "error-outline", color: ALERT },
  upcoming: { label: "Later", icon: "schedule", color: INK_FAINT },
};

type Props = {
  day: SlotSummary[];
  now: Date;
  onOpenDose: (slotIndex: number) => void;
  onEditPlan: () => void;
};

/** Three tiles, one per dose time — the lids of the pillbox. */
function DayStrip({ day, onOpenDose }: Pick<Props, "day" | "onOpenDose">) {
  return (
    <View className="flex-row gap-2 mb-4">
      {day.map((slot) => {
        const theme = SLOT_THEMES[slot.index];
        const empty = slot.pills.length === 0;
        const st = STATUS[slot.status];
        const actionable = !empty && slot.status === "due";
        return (
          <Pressable
            key={slot.index}
            disabled={!actionable}
            onPress={() => onOpenDose(slot.index)}
            accessibilityRole={actionable ? "button" : undefined}
            accessibilityLabel={`${theme.name} ${slot.time}, ${empty ? "no pills" : st.label}`}
            className="flex-1 bg-white rounded-2xl overflow-hidden border border-line"
          >
            <View className={`h-2 ${theme.stripe}`} />
            <View className="px-3 pt-2 pb-3">
              <Text className={`font-strong text-[15px] ${theme.inkText}`}>
                {theme.name}
              </Text>
              <Text className="font-strong text-[21px] text-ink mt-0.5">
                {slot.time}
              </Text>
              <View className="flex-row items-center mt-1.5">
                {empty ? (
                  <Text className="text-[13px] text-ink-faint">No pills</Text>
                ) : (
                  <>
                    <MaterialIcons name={st.icon} size={16} color={st.color} />
                    <Text
                      className="text-[13px] font-strong ml-1"
                      style={{ color: st.color }}
                    >
                      {st.label}
                    </Text>
                  </>
                )}
              </View>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

function NextDose({ day, now, onOpenDose, onEditPlan }: Props) {
  const next = pickNextDose(day);

  if (!next) {
    return (
      <View className="bg-white rounded-2xl border border-line p-5 mb-6">
        <Text className="font-strong text-[21px] text-ink">
          No tablets in the plan yet
        </Text>
        <Text className="text-[15px] text-ink-soft mt-1 leading-6">
          Add how many tablets go in each compartment, and PillAlert will
          remind you at each dose time.
        </Text>
        <Pressable
          onPress={onEditPlan}
          accessibilityRole="button"
          className="mt-4 self-start bg-pine rounded-xl px-5 py-3"
        >
          <Text className="font-strong text-white text-[17px]">Set up plan</Text>
        </Pressable>
      </View>
    );
  }

  const { slot, tomorrow } = next;
  const theme = SLOT_THEMES[slot.index];
  const due = slot.status === "due";
  const lateMin = due && slot.minutes !== null
    ? now.getHours() * 60 + now.getMinutes() - slot.minutes
    : 0;
  const headline = due
    ? lateMin >= 2 ? `${lateMin} min late` : "Take it now"
    : formatCountdown(slot.minutes!, tomorrow, now);

  // The lid colour runs across the top. No overflow clipping here: on Android
  // a rounded, borderless overflow-hidden View stopped drawing its children
  // when this card changed while mounted (blank card after saving a plan or
  // when the next dose moved on). The stripe rounds its own top corners.
  return (
    <View className={`rounded-2xl mb-6 ${theme.washBg}`}>
      <View className={`h-2 rounded-t-2xl ${theme.stripe}`} />
      <View className="p-5">
        <View className="flex-row items-center">
          <MaterialIcons name={theme.icon} size={20} color={theme.ink} />
          <Text className={`font-strong text-[15px] ml-2 ${theme.inkText}`}>
            {tomorrow ? "Tomorrow" : "Next"}: {theme.name.toLowerCase()} dose at{" "}
            {slot.time}
          </Text>
        </View>
        <Text
          accessibilityLabel={`Next dose: ${theme.name} at ${slot.time}, ${headline}`}
          className={`font-strong text-[34px] leading-[40px] mt-1 ${due ? "text-alert" : "text-ink"}`}
        >
          {headline.charAt(0).toUpperCase() + headline.slice(1)}
        </Text>

        <View className="mt-3 pt-2 border-t border-line">
          {slot.pills.map((p) => (
            <View
              key={p.name}
              className="flex-row items-baseline justify-between py-1"
            >
              <Text className="text-[17px] text-ink flex-1">{p.name}</Text>
              <Text className={`font-strong text-[17px] ${theme.inkText}`}>
                {tabletsLabel(p.qty)}
              </Text>
            </View>
          ))}
        </View>

        {due && (
          <Pressable
            onPress={() => onOpenDose(slot.index)}
            accessibilityRole="button"
            accessibilityLabel={`Record this dose: ${theme.name.toLowerCase()} tablets`}
            className="mt-4 bg-pine rounded-xl min-h-[52px] py-3.5 items-center justify-center"
          >
            <Text className="font-strong text-white text-[17px]">
              Record this dose
            </Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

export function TodayOverview(props: Props) {
  // With nothing planned the strip would only repeat the times in the table
  const planned = props.day.some((s) => s.pills.length > 0);
  return (
    <>
      {planned && <DayStrip day={props.day} onOpenDose={props.onOpenDose} />}
      <NextDose {...props} />
    </>
  );
}
