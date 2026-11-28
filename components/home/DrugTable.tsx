import { Text } from "@/components/ui/text";
import { C, SLOT_NAMES } from "@/constants/design";
import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import { useState } from "react";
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
};

const NAME_COL = "flex-[1.3]";
const SLOT_COL = "flex-1 items-center";

/**
 * Tablets per compartment and dose time. In edit mode the cells turn into
 * input fields and the dose times become tappable.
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
}: DrugTableProps) {
  const [popup, setPopup] = useState<{
    index: number;
    field: TimeSlotKey;
  } | null>(null);
  const popupSlot = popup ? TIME_FIELDS.indexOf(popup.field) : 0;

  return (
    <View>
      {/* Column headings: dose name + time (time editable in edit mode) */}
      <View className="flex-row items-end px-4 py-2 border-b border-rule bg-canvas">
        <View className={NAME_COL}>
          <Text className="text-[13px] text-ink-3">Compartment</Text>
        </View>
        {SLOT_NAMES.map((name, i) => (
          <Pressable
            key={name}
            onPress={() => onHeaderPress(i)}
            disabled={!editing}
            accessibilityRole={editing ? "button" : undefined}
            accessibilityLabel={`${name} ${times[i]}${editing ? ", change time" : ""}`}
            className={SLOT_COL}
          >
            <Text className="text-[13px] text-ink-3">{name}</Text>
            <Text
              className={`text-[15px] font-medium tabular-nums ${editing ? "text-brand underline" : "text-ink"}`}
            >
              {times[i]}
            </Text>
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
            className={`flex-row items-center px-4 min-h-[52px] ${index < data.length - 1 ? "border-b border-rule" : ""}`}
          >
            <Pressable
              onPress={() => onLabelPress(item.name)}
              accessibilityRole="button"
              accessibilityLabel={`${item.name}, photo and note`}
              className={`${NAME_COL} flex-row items-center py-2`}
            >
              <Text className="text-[15px] text-ink">{item.name}</Text>
              {hasPhoto && (
                <MaterialIcons name="photo-camera" size={14} color={C.ink3} style={{ marginLeft: 6 }} />
              )}
              {hasNote && (
                <MaterialIcons name="notes" size={14} color={C.ink3} style={{ marginLeft: 4 }} />
              )}
            </Pressable>

            {TIME_FIELDS.map((field) => {
              const qty = item[field];
              return (
                <View key={field} className={SLOT_COL}>
                  {editing ? (
                    <Pressable
                      onPress={() => setPopup({ index, field })}
                      accessibilityRole="button"
                      accessibilityLabel={`${item.name}, ${field}: ${qty}. Change`}
                      className="w-14 h-9 rounded-md border border-ink-3 bg-surface items-center justify-center"
                    >
                      <Text className="text-[16px] font-medium text-ink tabular-nums">{qty}</Text>
                    </Pressable>
                  ) : (
                    <Text
                      className={`text-[16px] tabular-nums ${qty > 0 ? "text-ink font-medium" : "text-ink-3"}`}
                    >
                      {qty > 0 ? qty : "–"}
                    </Text>
                  )}
                </View>
              );
            })}
          </View>
        );
      })}

      {/* Quantity stepper */}
      <Modal
        visible={popup !== null}
        transparent
        statusBarTranslucent
        animationType="fade"
        onRequestClose={() => setPopup(null)}
      >
        <Pressable
          className="flex-1 items-center justify-center bg-black/45 px-8"
          onPress={() => setPopup(null)}
        >
          <Pressable
            className="bg-surface rounded-lg w-full max-w-xs p-5"
            onPress={(e) => e.stopPropagation()}
          >
            {popup && (
              <>
                <Text className="font-strong text-[17px] text-ink">
                  {data[popup.index]?.name}
                </Text>
                <Text className="text-[14px] text-ink-2 mt-0.5">
                  {SLOT_NAMES[popupSlot]} dose, {times[popupSlot]}
                </Text>
                <View className="flex-row items-center justify-between my-5">
                  <Pressable
                    onPress={() => onDecrement(popup.index, popup.field)}
                    accessibilityLabel="Decrease"
                    className="w-14 h-14 rounded-md border border-rule items-center justify-center"
                  >
                    <MaterialIcons name="remove" size={26} color={C.ink} />
                  </Pressable>
                  <View className="items-center">
                    <Text className="text-[36px] leading-[42px] font-strong text-ink tabular-nums">
                      {data[popup.index]?.[popup.field]}
                    </Text>
                    <Text className="text-[13px] text-ink-2">
                      {data[popup.index]?.[popup.field] === 1 ? "tablet" : "tablets"}
                    </Text>
                  </View>
                  <Pressable
                    onPress={() => onIncrement(popup.index, popup.field)}
                    accessibilityLabel="Increase"
                    className="w-14 h-14 rounded-md border border-rule items-center justify-center"
                  >
                    <MaterialIcons name="add" size={26} color={C.ink} />
                  </Pressable>
                </View>
                <Pressable
                  onPress={() => setPopup(null)}
                  className="h-11 rounded-md bg-brand items-center justify-center"
                >
                  <Text className="text-[16px] font-strong text-white">Done</Text>
                </Pressable>
              </>
            )}
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}
