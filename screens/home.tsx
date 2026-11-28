import { BluetoothRequiredModal } from "@/components/home/BluetoothRequiredModal";
import { DoseAlertModal } from "@/components/home/DoseAlertModal";
import { DoseHistory } from "@/components/home/DoseHistory";
import { DrugNoteModal } from "@/components/home/DrugNoteModal";
import { DrugTable } from "@/components/home/DrugTable";
import { FirmwareUpdateCard } from "@/components/firmware-update-card";
import { AppBar, Panel } from "@/components/layout/Chrome";
import { SendErrorModal } from "@/components/home/SendErrorModal";
import { SendSuccessModal } from "@/components/home/SendSuccessModal";
import { LabelPickerModal } from "@/components/home/LabelPickerModal";
import { TimePickerModal } from "@/components/home/TimePickerModal";
import { ConnectionStatus } from "@/components/home/ConnectionStatus";
import { TodayOverview } from "@/components/home/TodayOverview";
import { summarizeDay, useNow } from "@/components/home/today";
import {
  requestBatteryOptimizationExemption,
  setupNotificationHandler,
  syncSlotNotifications,
} from "@/components/home/helpers";
import {
  DOSE_CATCH_UP_MINUTES,
  DOSE_CHECK_INTERVAL_MS,
} from "@/components/home/types";
import { Text } from "@/components/ui/text";
import { useBluetoothStore } from "@/store/bluetoothStore";
import { useFirmwareStore } from "@/store/firmwareStore";
import { useHomeStore } from "@/store/homeStore";
import type { RootStackParamList, TabParamList } from "@/types/navigation";
import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import type { BottomTabNavigationProp } from "@react-navigation/bottom-tabs";
import { C } from "@/constants/design";
import { format } from "date-fns";
import type { RouteProp } from "@react-navigation/native";
import { useNavigation, useRoute } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import * as Notifications from "expo-notifications";
import { useEffect, useMemo, useRef } from "react";
import {
  ActivityIndicator,
  AppState,
  Modal,
  Pressable,
  Image as RNImage,
  ScrollView,
  View,
} from "react-native";

setupNotificationHandler();

// ─── Main Screen ──────────────────────────────────────────────────────────────

export default function HomeScreen() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const tabNavigation =
    useNavigation<BottomTabNavigationProp<TabParamList>>();
  const route = useRoute<RouteProp<TabParamList, "Home">>();
  const connectedDevice = useBluetoothStore((s) => s.connectedDevice);
  const connecting = useBluetoothStore((s) => s._connecting);
  const slotState = useHomeStore((s) => s._slotState);
  const now = useNow();
  // "Set up plan" scrolls the table into view; otherwise nothing on screen changes
  const scrollRef = useRef<ScrollView>(null);
  const planY = useRef(0);

  const {
    data,
    savedData,
    photos,
    notes,
    times,
    editing,
    previewUri,
    editingTimeIndex,
    doseAlertIndex,
    labelPicker,
    noteModal,
    bluetoothRequiredPromptVisible,
    saving,
    sendSuccessVisible,
    sendError,
    setEditing,
    increment,
    decrement,
    handleSave,
    handleHeaderPress,
    setPreviewUri,
    setEditingTimeIndex,
    setTimes,
    setPhoto,
    openLabelPicker,
    closeLabelPicker,
    pickCameraFromLabelPicker,
    pickNoteFromLabelPicker,
    saveNote,
    closeNoteModal,
    goConnectBluetooth,
    revertPendingEdit,
    dismissBluetoothRequiredPrompt,
    closeSendSuccessModal,
    retrySend,
    dismissSendError,
    handleDoseConfirm,
    handleDoseSkip,
    snoozeDoseAlert,
    openDoseAlert,
    checkDoseAlerts,
    checkInitialDoseAlert,
    history,
  } = useHomeStore();

  // Today's three doses; recomputed as the clock moves or a dose is answered
  const day = useMemo(
    () => summarizeDay(times, savedData, slotState, now),
    [times, savedData, slotState, now],
  );

  // ── Notification → modal ──────────────────────────────────────────────────
  // Two paths, because a notification can reach us in two different ways.

  // 1. Tapped. The hook also covers the cold-start case the plain listener
  //    misses: when the app was killed, the tap is delivered before any
  //    listener can mount.
  const lastResponse = Notifications.useLastNotificationResponse();

  useEffect(() => {
    if (!lastResponse) return;
    // The tap is remembered *forever*, so ignore stale ones — otherwise
    // tomorrow's launch would replay yesterday's notification.
    const firedAt = lastResponse.notification.date;
    const ageMinutes =
      typeof firedAt === "number" ? (Date.now() - firedAt) / 60_000 : Infinity;
    if (ageMinutes > DOSE_CATCH_UP_MINUTES) return;

    const slotIndex = lastResponse.notification.request.content.data
      ?.slotIndex as number | undefined;
    if (slotIndex !== undefined) openDoseAlert(slotIndex);
  }, [lastResponse, openDoseAlert]);

  // 2. Fired while the app is in the foreground — the OS timer is reliable even
  //    when the JS interval below has been throttled.
  useEffect(() => {
    const sub = Notifications.addNotificationReceivedListener(
      (notification) => {
        const slotIndex = notification.request.content.data?.slotIndex as
          | number
          | undefined;
        if (slotIndex !== undefined) openDoseAlert(slotIndex);
      },
    );
    return () => sub.remove();
  }, [openDoseAlert]);

  // ── Arm the daily OS notifications on every app start ─────────────────────
  // The `times` store subscription only fires when the value *changes*, so a
  // user who never edited a time would otherwise have no notifications at all.

  useEffect(() => {
    syncSlotNotifications(useHomeStore.getState().times).then((granted) => {
      if (granted) requestBatteryOptimizationExemption();
    });
  }, []);

  // ── In-app clock (stable ref to avoid interval recreation) ─────────────

  const checkRef = useRef(checkDoseAlerts);

  useEffect(() => {
    checkRef.current = checkDoseAlerts;
  }, [checkDoseAlerts]);

  const checkInitialRef = useRef(checkInitialDoseAlert);

  useEffect(() => {
    checkInitialRef.current = checkInitialDoseAlert;
  }, [checkInitialDoseAlert]);

  useEffect(() => {
    // Only the very first call of a mount may bypass the catch-up cap (fresh
    // install case) — every later tick uses the regular checkDoseAlerts().
    checkInitialRef.current();
    const interval = setInterval(
      () => checkRef.current(),
      DOSE_CHECK_INTERVAL_MS,
    );

    // JS timers are frozen while the app is backgrounded, so a slot minute can
    // pass with no tick at all. Re-check the moment we come back to the front —
    // the store uses a catch-up window, so a late slot still raises the modal.
    const appStateSub = AppState.addEventListener("change", (state) => {
      if (state === "active") checkRef.current();
    });

    return () => {
      clearInterval(interval);
      appStateSub.remove();
    };
  }, []);

  // ── Handlers ───────────────────────────────────────────────────────────────

  const handlePickCamera = () => {
    const key = pickCameraFromLabelPicker();
    if (key) navigation.navigate("Camera", { drugId: key });
  };

  useEffect(() => {
    if (route.params?.photoPath && route.params?.timeSlot) {
      setPhoto(route.params.timeSlot, route.params.photoPath);
      navigation.setParams({
        photoPath: undefined,
        timeSlot: undefined,
      } as any);
    }
  }, [route.params, navigation, setPhoto]);

  const {
    status: firmwareStatus,
    checking: firmwareChecking,
    updateAvailable: firmwareOutdated,
    checkForUpdate: checkForFirmwareUpdate,
  } = useFirmwareStore();
  // An update keeps running while the board reboots (briefly disconnected),
  // so it locks editing regardless of the connection.
  const firmwareUpdating = [
    "checking",
    "uploading",
    "rebooting",
    "verifying",
  ].includes(firmwareStatus);
  const firmwareCheckingBoard = !!connectedDevice && firmwareChecking;
  // Board runs old firmware: the plan format may not match, update first
  const firmwareNeedsUpdate = !!connectedDevice && firmwareOutdated === true;
  // Lock plan editing (and saving) while checking / updating, or when outdated
  const firmwareBusy = firmwareUpdating || firmwareCheckingBoard;
  const editLocked = firmwareBusy || firmwareNeedsUpdate;
  const editLockedLabel = firmwareUpdating
    ? "Updating the pillbox…"
    : firmwareCheckingBoard
      ? "Checking the pillbox…"
      : "Update the pillbox to edit";

  // Ask the board which firmware it runs whenever a device (re)connects
  const connectedDeviceId = connectedDevice?.id;
  useEffect(() => {
    checkForFirmwareUpdate();
  }, [connectedDeviceId, checkForFirmwareUpdate]);

  // ── Render ─────────────────────────────────────────────────────────────────

  const savePressDisabled = editLocked || saving;

  return (
    <View className="flex-1 bg-canvas">
      <AppBar
        title="Today"
        right={
          <ConnectionStatus
            connected={!!connectedDevice}
            connecting={connecting}
            onPress={() =>
              connectedDevice
                ? tabNavigation.navigate("Settings")
                : navigation.navigate("BleDevices")
            }
          />
        }
      />
      <ScrollView ref={scrollRef} className="flex-1">
        <View className="px-4 pt-4 pb-8">
          <Text className="text-[15px] text-ink-2 mb-3">
            {format(now, "EEEE, d MMMM yyyy")}
          </Text>
          {/* Firmware update (OTA) — only when the board is outdated or mid-update */}
          <FirmwareUpdateCard />
          <TodayOverview
            day={day}
            now={now}
            onOpenDose={openDoseAlert}
            onEditPlan={() => {
              if (editLocked) return;
              setEditing(true);
              scrollRef.current?.scrollTo({ y: Math.max(0, planY.current - 8), animated: true });
            }}
          />

          {/* Plan */}
          <View onLayout={(e) => (planY.current = e.nativeEvent.layout.y)}>
            <Panel
              title="Medication plan"
              action={
                editing ? (
                  <Text className="text-[13px] font-medium text-brand">Editing</Text>
                ) : editLocked ? (
                  <View className="flex-row items-center">
                    {firmwareBusy && (
                      <ActivityIndicator size="small" color={C.ink3} style={{ marginRight: 6 }} />
                    )}
                    <Text className="text-[13px] text-ink-3">{editLockedLabel}</Text>
                  </View>
                ) : (
                  <Pressable
                    onPress={() => setEditing(true)}
                    accessibilityRole="button"
                    hitSlop={10}
                    className="flex-row items-center"
                  >
                    <MaterialIcons name="edit" size={16} color={C.brand} />
                    <Text className="text-[15px] font-medium text-brand ml-1">Edit</Text>
                  </Pressable>
                )
              }
            >
              {editing && (
                <Text className="text-[14px] leading-[20px] text-ink-2 px-4 pt-3">
                  Tap a value to change the number of tablets, or a time to
                  change the dose time. Changes apply after they are sent to
                  the pillbox.
                </Text>
              )}
              <DrugTable
                data={data}
                notes={notes}
                editing={editing}
                photos={photos}
                times={times}
                onIncrement={increment}
                onDecrement={decrement}
                onHeaderPress={handleHeaderPress}
                onLabelPress={openLabelPicker}
              />
              {editing && (
                // Pressed colour on an inner View (see firmware card for why)
                <Pressable
                  onPress={handleSave}
                  disabled={savePressDisabled}
                  accessibilityRole="button"
                  className="m-4 mt-3"
                >
                  {({ pressed }) => (
                    <View
                      className={`h-12 rounded-md flex-row items-center justify-center ${pressed ? "bg-brand-deep" : "bg-brand"}`}
                      style={savePressDisabled ? { opacity: 0.55 } : undefined}
                    >
                      {saving && (
                        <ActivityIndicator color="#FFFFFF" size="small" style={{ marginRight: 8 }} />
                      )}
                      <Text className="font-strong text-[16px] text-white">
                        {saving
                          ? "Sending to pillbox…"
                          : editLocked
                            ? editLockedLabel
                            : "Send to pillbox"}
                      </Text>
                    </View>
                  )}
                </Pressable>
              )}
            </Panel>
          </View>
          <DoseHistory history={history} />
        </View>
      </ScrollView>

      {/* Image Preview Modal */}
      <Modal
        visible={!!previewUri}
        transparent
        animationType="fade"
        onRequestClose={() => setPreviewUri(null)}
      >
        <Pressable
          onPress={() => setPreviewUri(null)}
          className="flex-1 bg-black/80 items-center justify-center px-6"
        >
          {previewUri && (
            <View className="w-full rounded-none overflow-hidden bg-gray-600">
              <RNImage
                source={{ uri: previewUri }}
                className="w-full aspect-[3/4]"
                resizeMode="cover"
              />
              <Pressable
                onPress={() => setPreviewUri(null)}
                className="py-4 items-center"
              >
                <Text className="text-white font-bold text-base">✕ Close</Text>
              </Pressable>
            </View>
          )}
        </Pressable>
      </Modal>

      {/* Photo/Note Picker Modal */}
      <LabelPickerModal
        visible={labelPicker !== null}
        label={labelPicker?.label ?? ""}
        onPressCamera={handlePickCamera}
        onPressNote={pickNoteFromLabelPicker}
        onClose={closeLabelPicker}
      />

      {/* Drug Note Modal */}
      <DrugNoteModal
        visible={noteModal !== null}
        label={noteModal?.label ?? ""}
        mode={noteModal?.mode ?? "view"}
        initialValue={noteModal ? (notes[noteModal.key] ?? "") : ""}
        onSave={saveNote}
        onClose={closeNoteModal}
      />

      {/* Time Picker Modal */}
      <TimePickerModal
        visible={editingTimeIndex !== null}
        index={editingTimeIndex}
        times={times}
        onClose={() => setEditingTimeIndex(null)}
        onChangeTime={setTimes}
      />

      {/* Bluetooth Required Modal */}
      <BluetoothRequiredModal
        visible={bluetoothRequiredPromptVisible}
        onConnect={goConnectBluetooth}
        onRevert={revertPendingEdit}
        onClose={dismissBluetoothRequiredPrompt}
      />

      {/* Send Success Modal */}
      <SendSuccessModal
        visible={sendSuccessVisible}
        onClose={closeSendSuccessModal}
      />

      {/* Send Error Modal */}
      <SendErrorModal
        message={sendError}
        onRetry={retrySend}
        onRevert={revertPendingEdit}
        onClose={dismissSendError}
      />

      {/* Dose Alert Modal */}
      <DoseAlertModal
        visible={doseAlertIndex !== null}
        slotIndex={doseAlertIndex}
        data={savedData}
        scheduledTime={
          doseAlertIndex !== null ? times[doseAlertIndex] : undefined
        }
        onConfirm={handleDoseConfirm}
        onSkip={handleDoseSkip}
        onSnooze={snoozeDoseAlert}
      />
    </View>
  );
}
