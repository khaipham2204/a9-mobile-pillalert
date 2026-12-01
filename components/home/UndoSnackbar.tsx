import { Text } from "@/components/ui/text";
import { useEffect } from "react";
import { Pressable, View } from "react-native";
import { UNDO_SNACKBAR_MS } from "./types";

type Props = {
  snackbar: { id: number; text: string; undo: boolean } | null;
  onUndo: () => void;
  onDismiss: (id: number) => void;
};

/**
 * Non-modal message at the bottom of Home: "Dose recorded as taken. Undo"
 * for a few seconds after answering, or where a snoozed reminder will ring.
 * Never blocks a dose alert.
 */
export function UndoSnackbar({ snackbar, onUndo, onDismiss }: Props) {
  const id = snackbar?.id;

  useEffect(() => {
    if (id === undefined) return;
    const t = setTimeout(() => onDismiss(id), UNDO_SNACKBAR_MS);
    return () => clearTimeout(t);
  }, [id, onDismiss]);

  if (!snackbar) return null;
  return (
    <View
      pointerEvents="box-none"
      className="absolute left-0 right-0 px-4"
      style={{ bottom: 12 }}
    >
      <View
        accessibilityLiveRegion="polite"
        className="bg-ink rounded-2xl flex-row items-center pl-5 pr-2 min-h-[56px]"
      >
        <Text className="text-white text-[17px] flex-1 py-3">{snackbar.text}</Text>
        {snackbar.undo && (
          <Pressable
            onPress={onUndo}
            accessibilityRole="button"
            accessibilityLabel="Undo, ask me again about this dose"
            className="px-4 min-h-[48px] min-w-[72px] items-center justify-center rounded-xl"
          >
            <Text className="font-strong text-[17px] text-pine-wash">UNDO</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}
