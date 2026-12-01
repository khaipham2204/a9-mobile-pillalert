import { FirmwareUpdateCard } from "@/components/firmware-update-card";
import { StatusBarBackdrop } from "@/components/StatusBarBackdrop";
import { DisclaimerModal } from "@/components/home/DisclamerModel";
import { PhoneRemindersSection } from "@/components/home/PhoneRemindersCard";
import { SettingsRow, SettingsSection } from "@/components/settings/SettingsList";
import { Text } from "@/components/ui/text";
import { FIRMWARE_BUNDLE } from "@/constants/firmwareBundle";
import { useBluetoothStore } from "@/store/bluetoothStore";
import { isFirmwareBusy, useFirmwareStore } from "@/store/firmwareStore";
import { useHomeStore } from "@/store/homeStore";
import type { RootStackParamList } from "@/types/navigation";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useState } from "react";
import { Alert, ScrollView, View } from "react-native";

export default function SettingsScreen() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const connectedDevice = useBluetoothStore((s) => s.connectedDevice);
  const disconnectDevice = useBluetoothStore((s) => s.disconnectDevice);
  const reconnecting = useBluetoothStore((s) => s.reconnecting);
  const reconnectName = useBluetoothStore((s) => s.reconnectName);
  const boardVersion = useFirmwareStore((s) => s.boardInfo?.version);
  const firmwareStatus = useFirmwareStore((s) => s.status);
  const cancelUpdate = useFirmwareStore((s) => s.cancelUpdate);
  const historyCount = useHomeStore((s) => s.history.length);
  const clearHistory = useHomeStore((s) => s.clearHistory);
  const [showDisclaimer, setShowDisclaimer] = useState(false);

  const name = connectedDevice
    ? (connectedDevice.localName ?? connectedDevice.name ?? connectedDevice.id)
    : null;

  const confirmDisconnect = () => {
    // Disconnecting mid-update would strand the update - block it or stop it first.
    if (isFirmwareBusy(firmwareStatus)) {
      Alert.alert(
        "Pillbox update in progress",
        firmwareStatus === "uploading"
          ? "Stop the update first? The pillbox keeps its current software."
          : "Please wait until the pillbox finishes updating.",
        firmwareStatus === "uploading"
          ? [
              { text: "Keep updating", style: "cancel" },
              { text: "Stop update", style: "destructive", onPress: cancelUpdate },
            ]
          : undefined,
      );
      return;
    }
    Alert.alert(
      name ? "Disconnect the pillbox?" : "Stop reconnecting?",
      name
        ? "The pillbox keeps its own alarms. Phone reminders keep working too. The app won't reconnect until you connect again."
        : "The app stops looking for the pillbox until you connect it again.",
      [
        { text: "Cancel", style: "cancel" },
        { text: name ? "Disconnect" : "Stop", style: "destructive", onPress: () => void disconnectDevice() },
      ],
    );
  };

  const confirmClear = () =>
    Alert.alert(
      "Clear dose history?",
      `This deletes all ${historyCount} recorded doses from this phone. It can't be undone.`,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Clear history", style: "destructive", onPress: clearHistory },
      ],
    );

  return (
    <View className="flex-1 bg-paper">
      <ScrollView contentContainerClassName="px-5 pt-14 pb-10">
        <Text className="font-strong text-[30px] leading-[36px] text-ink mb-6">
          Settings
        </Text>

        <SettingsSection
          title="Pillbox"
          footer={
            <Text className="text-[13px] text-ink-soft">
              Software: app {FIRMWARE_BUNDLE.version}
              {boardVersion ? `, pillbox ${boardVersion}` : ""}
            </Text>
          }
        >
          <SettingsRow
            first
            icon={name ? "bluetooth-connected" : "bluetooth-disabled"}
            label={
              name
                ? `Connected to ${name}`
                : reconnecting
                  ? `Reconnecting to ${reconnectName ?? "your pillbox"}…`
                  : "Not connected"
            }
            detail={
              name
                ? undefined
                : reconnecting
                  ? "Keep the pillbox switched on and near the phone"
                  : "Connect to send your plan to the pillbox"
            }
            tone={name ? "primary" : "default"}
          />
          <SettingsRow
            icon="bluetooth-searching"
            label={name ? "Connect a different pillbox" : "Connect pillbox"}
            tone={name ? "default" : "primary"}
            onPress={() => navigation.navigate("BleDevices")}
          />
          {name || reconnecting ? (
            <SettingsRow
              icon="link-off"
              label={name ? "Disconnect" : "Stop reconnecting"}
              tone="danger"
              onPress={confirmDisconnect}
            />
          ) : null}
        </SettingsSection>

        <FirmwareUpdateCard />

        <PhoneRemindersSection />

        <SettingsSection title="Your data">
          <SettingsRow
            first
            icon="delete-outline"
            label="Clear dose history"
            detail={
              historyCount === 0
                ? "Nothing recorded yet"
                : `${historyCount} recorded ${historyCount === 1 ? "dose" : "doses"}`
            }
            tone="danger"
            disabled={historyCount === 0}
            onPress={confirmClear}
          />
        </SettingsSection>

        <SettingsSection title="About">
          <SettingsRow
            first
            icon="info-outline"
            label="Medical disclaimer"
            onPress={() => setShowDisclaimer(true)}
          />
        </SettingsSection>
      </ScrollView>

      <StatusBarBackdrop />

      <DisclaimerModal
        visible={showDisclaimer}
        onAgree={() => setShowDisclaimer(false)}
      />
    </View>
  );
}
