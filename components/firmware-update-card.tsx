import { Text } from "@/components/ui/text";
import { FIRMWARE_BUNDLE } from "@/constants/firmwareBundle";
import { useBluetoothStore } from "@/store/bluetoothStore";
import { FirmwareStatus, useFirmwareStore } from "@/store/firmwareStore";
import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import { ActivityIndicator, Alert, Pressable, View } from "react-native";

const STATUS_LABEL: Record<FirmwareStatus, string> = {
  idle: "",
  checking: "Checking the pillbox…",
  uploading: "Sending",
  rebooting: "Pillbox restarting…",
  verifying: "Waiting for the pillbox to confirm…",
  done: "Done",
  error: "Failed",
};

export function FirmwareUpdateCard() {
  const {
    status,
    progress,
    currentFile,
    message,
    error,
    boardInfo,
    updateAvailable,
    checkFailed,
    startUpdate,
    cancelUpdate,
    reset,
  } = useFirmwareStore();
  const { connectedDevice } = useBluetoothStore();

  const busy = ["checking", "uploading", "rebooting", "verifying"].includes(
    status,
  );

  // Visible while updating (board may be briefly disconnected while it
  // reboots), or when connected and the board is outdated / unreadable.
  const visible =
    status !== "idle" ||
    (!!connectedDevice && (updateAvailable === true || checkFailed));

  const confirmUpdate = () =>
    Alert.alert(
      "Update pillbox",
      `Install version ${FIRMWARE_BUNDLE.version} on the pillbox? Keep the phone next to it until the update finishes.`,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Update pillbox", onPress: startUpdate },
      ],
    );

  if (!visible) return null;

  return (
    <View className="bg-surface border border-rule rounded-lg px-4 py-3.5 mb-4">
      <View className="flex-row items-center mb-1">
        <MaterialIcons name="system-update" size={20} color="#0A5BA8" />
        <Text className="text-ink text-[16px] font-strong ml-2 flex-1">
          {status === "error"
            ? "Pillbox update failed"
            : status === "done"
              ? "Pillbox updated"
              : busy
                ? "Updating your pillbox"
                : checkFailed && updateAvailable !== true
                  ? "Couldn't read the pillbox software"
                  : "Pillbox update available"}
        </Text>
      </View>
      <Text className="text-ink-2 text-[13px]">
        App {FIRMWARE_BUNDLE.version}
        {boardInfo?.version ? `, pillbox ${boardInfo.version}` : ""}
      </Text>
      {status === "idle" && (
        <Text className="text-ink-2 text-[15px] mt-2 leading-[22px]">
          Plan editing is locked until the pillbox runs the same software
          version as the app. Keep the phone near the pillbox during the update.
        </Text>
      )}

      {status !== "idle" && (
        <View className="mt-3">
          <View className="flex-row justify-between mb-1.5">
            <Text className="text-ink-2 text-[15px]">
              {STATUS_LABEL[status]}
              {status === "uploading" && currentFile ? ` ${currentFile}` : ""}
            </Text>
            {status === "uploading" && (
              <Text className="text-ink text-[15px] font-strong">
                {Math.round(progress * 100)}%
              </Text>
            )}
          </View>
          <View className="h-1.5 bg-brand-tint rounded-full overflow-hidden">
            <View
              className={`h-1.5 rounded-full ${status === "error" ? "bg-danger" : "bg-brand"}`}
              style={{ width: `${Math.round(progress * 100)}%` }}
            />
          </View>
          {message && status === "done" && (
            <Text className="text-brand-deep text-[15px] mt-2">{message}</Text>
          )}
          {error && status === "error" && (
            <Text className="text-danger text-[15px] mt-2">{error}</Text>
          )}
        </View>
      )}

      <View className="flex-row mt-4">
        {busy ? (
          <Pressable
            onPress={cancelUpdate}
            disabled={status !== "uploading"}
            className="flex-1 border border-rule rounded-md h-11 items-center flex-row justify-center"
            style={status !== "uploading" ? { opacity: 0.6 } : undefined}
          >
            <ActivityIndicator color="#0A5BA8" size="small" className="mr-2" />
            <Text className="text-ink text-[15px] font-medium">
              {status === "uploading" ? "Cancel" : "Please wait"}
            </Text>
          </Pressable>
        ) : (
          // No NativeWind `active:` here: inside the Home ScrollView the
          // re-render it triggers on press-in made Android drop the onPress,
          // so OK could not dismiss the card. NativeWind also ignores a
          // function `style`, so the pressed colour lives on an inner View.
          <Pressable
            onPress={status === "done" ? reset : confirmUpdate}
            className="flex-1"
          >
            {({ pressed }) => (
              <View
                className={`${pressed ? "bg-brand-deep" : "bg-brand"} rounded-md h-11 items-center justify-center`}
              >
                <Text className="text-white text-[15px] font-strong">
                  {status === "done"
                    ? "OK"
                    : status === "error"
                      ? "Try the update again"
                      : "Update pillbox"}
                </Text>
              </View>
            )}
          </Pressable>
        )}
      </View>
    </View>
  );
}
