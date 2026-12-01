import { Text } from "@/components/ui/text";
import { FIRMWARE_BUNDLE } from "@/constants/firmwareBundle";
import { useBluetoothStore } from "@/store/bluetoothStore";
import { FirmwareStatus, isFirmwareBusy, useFirmwareStore } from "@/store/firmwareStore";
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

// No NativeWind `active:` here: inside the Home ScrollView the re-render it
// triggers on press-in made Android drop the onPress, so OK could not dismiss
// the card. NativeWind also ignores a function `style`, so the pressed colour
// lives on an inner View.
function PrimaryButton({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} className="flex-1" accessibilityRole="button">
      {({ pressed }) => (
        <View
          className={`${pressed ? "bg-pine-deep" : "bg-pine"} rounded-xl py-3.5 items-center`}
        >
          <Text className="text-white text-[17px] font-strong">{label}</Text>
        </View>
      )}
    </Pressable>
  );
}

function SecondaryButton({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} className="flex-1" accessibilityRole="button">
      {({ pressed }) => (
        <View
          className={`${pressed ? "bg-pine-wash" : "bg-white"} border-2 border-line rounded-xl py-3 items-center`}
        >
          <Text className="text-ink text-[17px] font-strong">{label}</Text>
        </View>
      )}
    </Pressable>
  );
}

export function FirmwareUpdateCard() {
  const {
    status,
    progress,
    currentFile,
    message,
    error,
    boardInfo,
    updateAvailable,
    boardNewer,
    checkFailed,
    reinstallSuggested,
    startUpdate,
    checkForUpdate,
    cancelUpdate,
    reset,
  } = useFirmwareStore();
  const { connectedDevice } = useBluetoothStore();

  const busy = isFirmwareBusy(status);

  // Visible while updating (board may be briefly disconnected while it
  // reboots), or when connected and the board is outdated / unreadable / newer.
  const visible =
    status !== "idle" ||
    (!!connectedDevice && (updateAvailable === true || checkFailed || boardNewer));

  const confirmUpdate = () =>
    Alert.alert(
      "Update pillbox",
      `Install version ${FIRMWARE_BUNDLE.version} on the pillbox? Keep the phone next to it until the update finishes.`,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Update pillbox", onPress: () => void startUpdate() },
      ],
    );

  const confirmReinstall = () =>
    Alert.alert(
      "Reinstall pillbox software",
      `The pillbox didn't say which software it runs. Send the complete version ${FIRMWARE_BUNDLE.version} again? This takes a few minutes; keep the phone next to the pillbox.`,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Reinstall", onPress: () => void startUpdate({ reinstall: true }) },
      ],
    );

  const retry = () => {
    reset();
    void checkForUpdate();
  };

  if (!visible) return null;

  const idleNewer = status === "idle" && boardNewer && updateAvailable !== true;
  const idleUnreadable = status === "idle" && !idleNewer && checkFailed && updateAvailable !== true;

  const title =
    status === "error"
      ? "Pillbox update failed"
      : status === "done"
        ? "Pillbox updated"
        : busy
          ? "Updating your pillbox"
          : idleNewer
            ? "Pillbox software is newer than this app"
            : idleUnreadable
              ? "Couldn't read the pillbox software"
              : "Pillbox update available";

  return (
    <View className="bg-white border border-line rounded-2xl px-4 py-4 mb-5">
      <View className="flex-row items-center mb-1">
        <MaterialIcons
          name={idleNewer ? "info-outline" : "system-update"}
          size={22}
          color="#1F5C4E"
        />
        <Text className="text-ink text-[17px] font-strong ml-2 flex-1">{title}</Text>
      </View>
      <Text className="text-ink-soft text-[13px]">
        App {FIRMWARE_BUNDLE.version}
        {boardInfo?.version ? `, pillbox ${boardInfo.version}` : ""}
      </Text>

      {status === "idle" && (
        <Text className="text-ink-soft text-[15px] mt-2 leading-[22px]">
          {idleNewer
            ? "Another phone installed newer pillbox software. The pillbox keeps it; update this app when you can. Your plan can still be edited."
            : idleUnreadable
              ? "The pillbox didn't report its software version. You can check again, or reinstall the software that comes with this app."
              : "Plan editing is paused until the pillbox runs the same version as the app. Keep the phone next to the pillbox while it updates."}
        </Text>
      )}

      {status !== "idle" && (
        <View className="mt-3">
          <View className="flex-row justify-between mb-1.5">
            <Text className="text-ink-soft text-[15px]">
              {STATUS_LABEL[status]}
              {status === "uploading" && currentFile ? ` ${currentFile}` : ""}
            </Text>
            {status === "uploading" && (
              <Text className="text-ink text-[15px] font-strong">
                {Math.round(progress * 100)}%
              </Text>
            )}
          </View>
          <View className="h-2.5 bg-pine-wash rounded-full overflow-hidden">
            <View
              className={`h-2.5 rounded-full ${status === "error" ? "bg-alert" : "bg-pine"}`}
              style={{ width: `${Math.round(progress * 100)}%` }}
            />
          </View>
          {message && status === "done" && (
            <Text className="text-pine-deep text-[15px] mt-2">{message}</Text>
          )}
          {error && status === "error" && (
            <Text className="text-alert text-[15px] mt-2">{error}</Text>
          )}
        </View>
      )}

      {!idleNewer && (
        <View className="flex-row mt-4 gap-3">
          {busy ? (
            <Pressable
              onPress={cancelUpdate}
              disabled={status !== "uploading"}
              className="flex-1 border-2 border-line rounded-xl py-3 items-center flex-row justify-center"
              style={status !== "uploading" ? { opacity: 0.6 } : undefined}
            >
              <ActivityIndicator color="#1F5C4E" size="small" className="mr-2" />
              <Text className="text-ink text-[17px] font-strong">
                {status === "uploading" ? "Cancel" : "Please wait"}
              </Text>
            </Pressable>
          ) : status === "done" ? (
            <PrimaryButton label="OK" onPress={reset} />
          ) : idleUnreadable ? (
            <>
              <SecondaryButton label="Check again" onPress={retry} />
              <PrimaryButton label="Reinstall" onPress={confirmReinstall} />
            </>
          ) : status === "error" && reinstallSuggested ? (
            <>
              <SecondaryButton label="Try again" onPress={retry} />
              <PrimaryButton label="Reinstall" onPress={confirmReinstall} />
            </>
          ) : (
            <PrimaryButton
              label={status === "error" ? "Try the update again" : "Update pillbox"}
              onPress={confirmUpdate}
            />
          )}
        </View>
      )}
    </View>
  );
}
