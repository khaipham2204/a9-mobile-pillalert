import { FirmwareUpdateCard } from "@/components/firmware-update-card";
import { Text } from "@/components/ui/text";
import { useBluetoothStore } from "@/store/bluetoothStore";
import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import { C } from "@/constants/design";
import { useEffect, useRef } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Pressable,
  View,
} from "react-native";
import { Device } from "react-native-ble-plx";

export default function BleDevicesScreen() {
  const {
    bluetoothEnabled,
    scanning,
    discoveredDevices,
    connectedDevice,
    connectingId,
    error,
    requestEnableBluetooth,
    startScan,
    stopScan,
    connectToDevice,
    clearError,
  } = useBluetoothStore();


  // Show error as Alert (side effect — must be in useEffect, not render)
  const prevError = useRef<string | null>(null);
  useEffect(() => {
    if (error && error !== prevError.current) {
      prevError.current = error;
      Alert.alert("Bluetooth problem", error, [
        { text: "OK", onPress: clearError },
      ]);
    } else if (!error) {
      prevError.current = null;
    }
  }, [error, clearError]);

  const renderDevice = ({ item, index }: { item: Device; index: number }) => {
    const isConnected = connectedDevice?.id === item.id;
    const isConnecting = connectingId === item.id;
    const name = item.localName ?? item.name ?? "Unnamed device";
    const isPillbox = /pillalert/i.test(name);

    return (
      <Pressable
        onPress={() => connectToDevice(item)}
        disabled={!!connectingId}
        accessibilityRole="button"
        accessibilityLabel={`${name}${isConnected ? ", connected" : ", connect"}`}
        className={`flex-row items-center px-4 min-h-[60px] py-2.5 ${index > 0 ? "border-t border-rule" : ""}`}
        style={connectingId && !isConnecting ? { opacity: 0.45 } : undefined}
      >
        <MaterialIcons
          name={isPillbox ? "medication" : "bluetooth"}
          size={22}
          color={isPillbox ? C.brand : C.ink3}
        />
        <View className="flex-1 ml-3.5">
          <Text className="text-ink text-[15px] font-medium">{name}</Text>
          <Text className="text-ink-3 text-[13px] mt-0.5 tabular-nums">{item.id}</Text>
        </View>
        {isConnecting ? (
          <View className="flex-row items-center">
            <ActivityIndicator color={C.brand} size="small" />
            <Text className="text-ink-2 text-[14px] ml-2">Connecting</Text>
          </View>
        ) : isConnected ? (
          <View className="flex-row items-center">
            <View className="w-2 h-2 rounded-full bg-ok mr-1.5" />
            <Text className="text-ok text-[14px] font-medium">Connected</Text>
          </View>
        ) : (
          <Text className="text-brand text-[14px] font-medium">Connect</Text>
        )}
      </Pressable>
    );
  };

  return (
    <View className="flex-1 bg-canvas px-4 pt-4">
      {/* Bluetooth OFF banner */}
      {bluetoothEnabled === false && (
        <Pressable
          onPress={requestEnableBluetooth}
          className="bg-danger-tint border border-danger/30 rounded-lg px-4 py-3 mb-4 flex-row items-center"
        >
          <MaterialIcons name="bluetooth-disabled" size={20} color={C.danger} />
          <Text className="text-danger text-[15px] font-medium flex-1 ml-2">
            Bluetooth is off. Tap to turn it on.
          </Text>
        </Pressable>
      )}

      <Text className="text-ink-2 text-[15px] leading-[22px] mb-4">
        Turn on the pillbox and keep it near the phone. It appears in the
        list as PillAlert.
      </Text>

      {/* Firmware update (OTA) */}
      <FirmwareUpdateCard />

      {/* Scan button — pressed colour on an inner View (see firmware card) */}
      <Pressable onPress={scanning ? stopScan : startScan} className="mb-4">
        {({ pressed }) => (
          <View
            className={`${scanning ? "bg-surface border border-rule" : pressed ? "bg-brand-deep" : "bg-brand"} rounded-md h-12 items-center flex-row justify-center`}
          >
            {scanning && (
              <ActivityIndicator color={C.brand} size="small" style={{ marginRight: 8 }} />
            )}
            <Text className={`${scanning ? "text-ink" : "text-white"} text-[16px] font-strong`}>
              {scanning ? "Searching… Tap to stop" : "Search for devices"}
            </Text>
          </View>
        )}
      </Pressable>

      {discoveredDevices.length === 0 && !scanning ? (
        <Text className="text-ink-3 text-[15px] text-center mt-8">
          No devices found.
        </Text>
      ) : (
        <View className="bg-surface border border-rule rounded-lg overflow-hidden flex-shrink">
          <FlatList
            data={discoveredDevices}
            keyExtractor={(item) => item.id}
            renderItem={renderDevice}
            showsVerticalScrollIndicator={false}
          />
        </View>
      )}
    </View>
  );
}
