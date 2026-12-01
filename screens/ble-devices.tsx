import { FirmwareUpdateCard } from "@/components/firmware-update-card";
import { Text } from "@/components/ui/text";
import { useBluetoothStore } from "@/store/bluetoothStore";
import { isFirmwareBusy, useFirmwareStore } from "@/store/firmwareStore";
import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import { useIsFocused } from "@react-navigation/native";
import { useEffect, useRef } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Platform,
  Pressable,
  View,
} from "react-native";
import { Device } from "react-native-ble-plx";

export default function BleDevicesScreen() {
  const {
    bluetoothEnabled,
    bluetoothUnauthorized,
    scanning,
    discoveredDevices,
    connectedDevice,
    connectingId,
    reconnecting,
    reconnectName,
    error,
    requestEnableBluetooth,
    requestBluetoothPermission,
    startScan,
    stopScan,
    connectToDevice,
    clearError,
  } = useBluetoothStore();
  const firmwareStatus = useFirmwareStore((s) => s.status);
  const cancelUpdate = useFirmwareStore((s) => s.cancelUpdate);

  // Switching boxes mid-update would strand the update (the board may be
  // rebooting into the new software) - block it, or let the user stop it.
  const onPressDevice = (item: Device) => {
    if (isFirmwareBusy(firmwareStatus)) {
      if (firmwareStatus === "uploading") {
        Alert.alert(
          "Pillbox update in progress",
          "Stop the update before connecting to another pillbox? The pillbox keeps its current software.",
          [
            { text: "Keep updating", style: "cancel" },
            { text: "Stop update", style: "destructive", onPress: cancelUpdate },
          ],
        );
      } else {
        Alert.alert(
          "Pillbox update in progress",
          "Please wait until the pillbox finishes updating, then try again.",
        );
      }
      return;
    }
    void connectToDevice(item);
  };

  const onPressBluetoothBanner = () => {
    if (bluetoothUnauthorized) {
      void requestBluetoothPermission();
      return;
    }
    if (Platform.OS === "ios") {
      Alert.alert(
        "Turn on Bluetooth",
        "Open Control Center or Settings › Bluetooth and switch Bluetooth on, then come back to the app.",
      );
      return;
    }
    void requestEnableBluetooth();
  };


  // Show error as Alert (side effect — must be in useEffect, not render).
  // Only while this screen is in front: the error of something done elsewhere
  // (a save on Today, an old error from before this screen opened) is that
  // screen's business, and a native alert can't be taken back once shown.
  const isFocused = useIsFocused();
  const prevError = useRef<string | null>(error);
  useEffect(() => {
    if (error && error !== prevError.current) {
      prevError.current = error;
      if (!isFocused) return;
      Alert.alert("Bluetooth problem", error, [
        { text: "OK", onPress: clearError },
      ]);
    } else if (!error) {
      prevError.current = null;
    }
  }, [error, clearError, isFocused]);

  const renderDevice = ({ item }: { item: Device }) => {
    const isConnected = connectedDevice?.id === item.id;
    const isConnecting = connectingId === item.id;
    const name = item.localName ?? item.name ?? "Unnamed device";
    const isPillbox = /pillalert/i.test(name);

    return (
      <Pressable
        onPress={() => onPressDevice(item)}
        disabled={!!connectingId}
        accessibilityRole="button"
        accessibilityLabel={`${name}${isConnected ? ", connected" : ", connect"}`}
        className={`flex-row items-center bg-white rounded-2xl px-4 py-4 mb-3 border-2 ${isConnected ? "border-pine" : "border-line"}`}
        style={connectingId && !isConnecting ? { opacity: 0.5 } : undefined}
      >
        <View
          className={`${isPillbox ? "bg-pine-wash" : "bg-paper"} rounded-xl w-11 h-11 items-center justify-center mr-3`}
        >
          <MaterialIcons
            name={isPillbox ? "medication" : "bluetooth"}
            size={24}
            color={isPillbox ? "#1F5C4E" : "#8A989F"}
          />
        </View>
        <View className="flex-1">
          <Text className="text-ink text-[17px] font-strong">{name}</Text>
          <Text className="text-ink-faint text-[13px] mt-0.5">{item.id}</Text>
        </View>
        {isConnecting ? (
          <View className="flex-row items-center">
            <ActivityIndicator color="#1F5C4E" size="small" />
            <Text className="text-pine-deep text-[15px] font-strong ml-2">
              Connecting…
            </Text>
          </View>
        ) : isConnected ? (
          <View className="flex-row items-center">
            <MaterialIcons name="check-circle" size={20} color="#1F5C4E" />
            <Text className="text-pine-deep text-[15px] font-strong ml-1">
              Connected
            </Text>
          </View>
        ) : (
          <Text className="text-pine text-[15px] font-strong">Connect</Text>
        )}
      </Pressable>
    );
  };

  return (
    <View className="flex-1 bg-paper px-5 pt-2">
      {/* Bluetooth OFF / permission banner */}
      {(bluetoothUnauthorized || bluetoothEnabled === false) && (
        <Pressable
          onPress={onPressBluetoothBanner}
          accessibilityRole="button"
          className="bg-alert-wash rounded-2xl px-4 py-3.5 mb-4 flex-row items-center"
        >
          <MaterialIcons name="bluetooth-disabled" size={22} color="#B4372E" />
          <Text className="text-alert text-[15px] font-strong flex-1 ml-2">
            {bluetoothUnauthorized
              ? "Bluetooth permission is off. Tap to allow it."
              : Platform.OS === "ios"
                ? "Bluetooth is off. Tap to see how to turn it on."
                : "Bluetooth is off. Tap to turn it on."}
          </Text>
        </Pressable>
      )}

      {/* Remembered box that is out of reach - the app keeps retrying */}
      {!connectedDevice && reconnecting && (
        <View className="bg-pine-wash rounded-2xl px-4 py-3.5 mb-4 flex-row items-center">
          <ActivityIndicator color="#1F5C4E" size="small" />
          <Text className="text-pine-deep text-[15px] font-strong flex-1 ml-2">
            Reconnecting to {reconnectName ?? "your pillbox"}…
          </Text>
        </View>
      )}

      <Text className="text-ink-soft text-[15px] leading-[22px] mb-4">
        Switch the pillbox on and keep it next to the phone. It shows up
        below as PillAlert.
      </Text>

      {/* Firmware update (OTA) */}
      <FirmwareUpdateCard />

      {/* Scan Button — pressed colour on an inner View (see firmware card) */}
      <Pressable onPress={scanning ? stopScan : startScan} className="mb-6">
        {({ pressed }) => (
          <View
            className={`${scanning ? "bg-white border-2 border-line" : pressed ? "bg-pine-deep" : "bg-pine"} rounded-2xl h-14 items-center flex-row justify-center`}
          >
            {scanning ? (
              <ActivityIndicator color="#1F5C4E" size="small" style={{ marginRight: 8 }} />
            ) : (
              <MaterialIcons name="bluetooth-searching" size={22} color="#FFFFFF" style={{ marginRight: 8 }} />
            )}
            <Text className={`${scanning ? "text-ink" : "text-white"} text-[17px] font-strong`}>
              {scanning ? "Searching… tap to stop" : "Search for pillbox"}
            </Text>
          </View>
        )}
      </Pressable>

      {/* Empty state */}
      {discoveredDevices.length === 0 && !scanning && (
        <View className="items-center mt-12 px-6">
          <MaterialIcons name="bluetooth" size={40} color="#8A989F" />
          <Text className="text-ink-soft text-[15px] text-center mt-3 leading-[22px]">
            No pillbox found yet. Tap Search for pillbox to look again.
          </Text>
        </View>
      )}

      <FlatList
        data={discoveredDevices}
        keyExtractor={(item) => item.id}
        renderItem={renderDevice}
        showsVerticalScrollIndicator={false}
      />
    </View>
  );
}
