import { Text } from "@/components/ui/text";
import { useEffect, useState } from "react";
import { Modal, Pressable, TextInput, View } from "react-native";
import { MAX_NOTE_LENGTH } from "./types";

type DrugNoteModalProps = {
  visible: boolean;
  label: string;
  /** "edit" (editing mode — tap Note icon) lets the user type and save;
   * "view" (normal mode) just displays the saved note, read-only. */
  mode: "edit" | "view";
  initialValue: string;
  onSave: (text: string) => void;
  onClose: () => void;
};

function DrugNoteModalContent({
  label,
  mode,
  initialValue,
  onSave,
  onClose,
}: Omit<DrugNoteModalProps, "visible">) {
  const [text, setText] = useState(initialValue);

  return (
    <View className="bg-surface rounded-lg p-5">
      <Text className="text-ink font-strong text-[18px] text-center mb-1">
        {label}
      </Text>

      <Text className="text-ink-2 text-[13px] text-center mb-4">
        {mode === "edit" ? "Add a short note" : "Saved note"}
      </Text>

      {mode === "edit" ? (
        <>
          <TextInput
            value={text}
            onChangeText={(t) => setText(t.slice(0, MAX_NOTE_LENGTH))}
            maxLength={MAX_NOTE_LENGTH}
            multiline
            placeholder="Type a note…"
            placeholderTextColor="#334155"
            textAlignVertical="top"
            className="bg-canvas rounded-md p-3 border border-rule text-ink text-[15px] min-h-[90px]"
          />

          <Text className="text-ink-3 text-[13px] text-right mt-1 mb-4">
            {text.length}/{MAX_NOTE_LENGTH}
          </Text>

          <View className="flex-row gap-3">
            <Pressable
              onPress={onClose}
              className="flex-1 rounded-md h-11 items-center justify-center border border-rule"
            >
              <Text className="text-ink font-strong text-[15px]">Cancel</Text>
            </Pressable>

            <Pressable
              onPress={() => onSave(text)}
              className="flex-1 bg-brand rounded-md h-11 items-center justify-center"
            >
              <Text className="text-white font-strong text-[15px]">Save</Text>
            </Pressable>
          </View>
        </>
      ) : (
        <>
          <View className="bg-canvas rounded-md p-3 border border-rule min-h-[90px] justify-center mb-4">
            <Text className="text-ink text-[15px]">
              {initialValue || "No note saved yet."}
            </Text>
          </View>

          <Pressable
            onPress={onClose}
            className="rounded-md h-11 items-center justify-center border border-rule"
          >
            <Text className="text-ink font-medium text-[15px]">Close</Text>
          </Pressable>
        </>
      )}
    </View>
  );
}

export function DrugNoteModal({
  visible,
  label,
  mode,
  initialValue,
  onSave,
  onClose,
}: DrugNoteModalProps) {
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <Pressable
        onPress={onClose}
        className="flex-1 bg-black/45 items-center justify-center px-6"
      >
        <Pressable
          onPress={(e) => e.stopPropagation()}
          className="w-full max-w-sm"
        >
          {visible && (
            <DrugNoteModalContent
              label={label}
              mode={mode}
              initialValue={initialValue}
              onSave={onSave}
              onClose={onClose}
            />
          )}
        </Pressable>
      </Pressable>
    </Modal>
  );
}
