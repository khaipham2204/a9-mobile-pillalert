import { Text } from "@/components/ui/text";
import { PINE, SLOT_THEMES } from "@/constants/slots";
import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import { Modal, Pressable, View } from "react-native";
import slugify from "slugify";
import type { Drug, TimeSlotKey } from "./types";
import { TIME_FIELDS } from "./types";

type DrugTableProps = {
  data: Drug[];
  editing: boolean;
  photos: Record<string, string>;
  notes: Record<string, string>;
  times: string[];
  onIncrement: (index: number, field: TimeSlotKey) => void;
  onDecrement: (index: number, field: TimeSlotKey) => void;
  onHeaderPress: (i: number) => void;
  onLabelPress: (label: string) => void;
  /** Tablet-count popup (kept in the store so dose alerts wait for it). */
  popup: { index: number; field: TimeSlotKey } | null;
  onOpenPopup: (index: number, field: TimeSlotKey) => void;
  onClosePopup: () => void;
};

const NAME_COL = "flex-[1.35]";
const SLOT_COL = "flex-1";

/**
 * The plan, laid out like the pillbox: one row per compartment, one column per
 * dose time. In edit mode every number and time is outlined to show it can be
 * tapped.
 */
export function DrugTable({
  data,
  editing,
  photos,
  times,
  notes,
  onIncrement,
  onDecrement,
  onHeaderPress,
  onLabelPress,
  popup,
  onOpenPopup,
  onClosePopup,
}: DrugTableProps) {
  const popupSlot = popup ? TIME_FIELDS.indexOf(popup.field) : 0;

  return (
    <View className="bg-white rounded-2xl border border-line overflow-hidden">
      {/* Dose-time header: name + time, tappable in edit mode to change the time */}
      <View className="flex-row px-2 pt-2 pb-1 gap-1.5">
        <View className={`${NAME_COL} justify-end pb-2 pl-2`}>
          <Text className="text-[13px] text-ink-soft">Compartment</Text>
        </View>
        {SLOT_THEMES.map((theme, i) => (
          <Pressable
            key={theme.name}
            onPress={() => onHeaderPress(i)}
            disabled={!editing}
            accessibilityRole={editing ? "button" : undefined}
            accessibilityLabel={`${theme.name} at ${times[i]}${editing ? ", change time" : ""}`}
            className={`${SLOT_COL} rounded-xl overflow-hidden ${theme.washBg} ${editing ? "border-2 border-pine" : "border-2 border-transparent"}`}
          >
            <View className={`h-1.5 ${theme.stripe}`} />
            <View className="items-center py-1.5">
              <Text className={`text-[13px] font-strong ${theme.inkText}`}>
                {theme.name}
              </Text>
              <Text className={`text-[17px] font-strong ${theme.inkText}`}>
                {times[i]}
              </Text>
            </View>
          </Pressable>
        ))}
      </View>

      {data.map((item, index) => {
        const slug = slugify(item.name, {
          lower: true,
          strict: true,
          replacement: "-",
        });
        const hasPhoto = Boolean(photos[slug]);
        const hasNote = Boolean(notes[slug]);
        return (
          <View
            key={index}
            className="flex-row items-center px-2 py-1 gap-1.5 border-t border-line"
          >
            <Pressable
              onPress={() => onLabelPress(item.name)}
              accessibilityRole="button"
              accessibilityLabel={`${item.name}, photo and note`}
              className={`${NAME_COL} min-h-[52px] justify-center pl-2 rounded-lg`}
            >
              <Text className="text-[17px] font-strong text-ink">{item.name}</Text>
              <View className="flex-row items-center gap-1.5 mt-0.5">
                <MaterialIcons
                  name="photo-camera"
                  size={15}
                  color={hasPhoto ? PINE : "#C3CCC9"}
                />
                <MaterialIcons
                  name="sticky-note-2"
                  size={14}
                  color={hasNote ? PINE : "#C3CCC9"}
                />
              </View>
            </Pressable>

            {TIME_FIELDS.map((field, i) => {
              const qty = item[field];
              const theme = SLOT_THEMES[i];
              return (
                <View key={field} className={`${SLOT_COL} items-center`}>
                  <Pressable
                    onPress={() => editing && onOpenPopup(index, field)}
                    disabled={!editing}
                    accessibilityRole={editing ? "button" : undefined}
                    accessibilityLabel={`${item.name}, ${theme.name}: ${qty} ${qty === 1 ? "tablet" : "tablets"}`}
                    className={`w-12 h-12 rounded-xl items-center justify-center ${qty > 0 ? theme.washBg : ""} ${editing ? "border-2 border-pine" : "border-2 border-transparent"}`}
                  >
                    <Text
                      className={`text-[21px] font-strong ${qty > 0 ? theme.inkText : "text-ink-faint"}`}
                    >
                      {qty > 0 ? qty : "–"}
                    </Text>
                  </Pressable>
                </View>
              );
            })}
          </View>
        );
      })}

      {/* Quantity popup */}
      <Modal
        visible={popup !== null}
        transparent
        statusBarTranslucent
        animationType="fade"
        onRequestClose={() => onClosePopup()}
      >
        <Pressable
          className="flex-1 items-center justify-center bg-black/50 px-8"
          onPress={() => onClosePopup()}
        >
          <Pressable
            className="bg-white rounded-3xl w-full max-w-xs overflow-hidden"
            onPress={(e) => e.stopPropagation()}
          >
            {popup && (
              <>
                <View className={`h-2 ${SLOT_THEMES[popupSlot].stripe}`} />
                <View className="p-6 items-center">
                  <Text className="text-[17px] font-strong text-ink">
                    {data[popup.index]?.name}
                  </Text>
                  <Text className={`text-[15px] ${SLOT_THEMES[popupSlot].inkText}`}>
                    {SLOT_THEMES[popupSlot].name} dose
                  </Text>
                  <View className="flex-row items-center gap-6 my-5">
                    <Pressable
                      onPress={() => onDecrement(popup.index, popup.field)}
                      accessibilityRole="button"
                      accessibilityLabel="One tablet less"
                      className="w-16 h-16 rounded-full items-center justify-center border-2 border-line"
                    >
                      <MaterialIcons name="remove" size={30} color="#1B2A33" />
                    </Pressable>
                    <View className="min-w-[64px] items-center">
                      <Text className="text-[44px] leading-[52px] font-strong text-ink">
                        {data[popup.index]?.[popup.field]}
                      </Text>
                      <Text className="text-[13px] text-ink-soft">
                        {data[popup.index]?.[popup.field] === 1 ? "tablet" : "tablets"}
                      </Text>
                    </View>
                    <Pressable
                      onPress={() => onIncrement(popup.index, popup.field)}
                      accessibilityRole="button"
                      accessibilityLabel="One tablet more"
                      className="w-16 h-16 rounded-full items-center justify-center bg-pine"
                    >
                      <MaterialIcons name="add" size={30} color="#FFFFFF" />
                    </Pressable>
                  </View>
                  <Pressable
                    onPress={() => onClosePopup()}
                    accessibilityRole="button"
                    className="self-stretch py-3.5 rounded-xl bg-pine-wash items-center"
                  >
                    <Text className="text-[17px] font-strong text-pine-deep">Done</Text>
                  </Pressable>
                </View>
              </>
            )}
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}
