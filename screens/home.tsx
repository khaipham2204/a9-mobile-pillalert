import { BluetoothRequiredModal } from "@/components/home/BluetoothRequiredModal";
import { DoseAlertModal } from "@/components/home/DoseAlertModal";
import { DoseHistory } from "@/components/home/DoseHistory";
import { DrugNoteModal } from "@/components/home/DrugNoteModal";
import { DrugTable } from "@/components/home/DrugTable";
import { FirmwareUpdateCard } from "@/components/firmware-update-card";
import { StatusBarBackdrop } from "@/components/StatusBarBackdrop";
import { SendErrorModal } from "@/components/home/SendErrorModal";
import { SendSuccessModal } from "@/components/home/SendSuccessModal";
import { LabelPickerModal } from "@/components/home/LabelPickerModal";
import { TimePickerModal } from "@/components/home/TimePickerModal";
import { TodayHeader } from "@/components/home/TodayHeader";
import { TodayOverview } from "@/components/home/TodayOverview";
import { startMinuteTicker, summarizeDay, useNow } from "@/components/home/today";
import { ReminderHealthBanner } from "@/components/home/ReminderHealthBanner";
import { UndoSnackbar } from "@/components/home/UndoSnackbar";
import {
  normalizeNotificationTime,
  occurrenceDayFor,
} from "@/components/home/reminderLogic";
import {
  addReminderListener,
  addReminderTapListener,
  consumeTappedReminder,
} from "@/modules/pillalert-alarms";
import {
  requestBatteryOptimizationExemption,
  setupNotificationHandler,
  timeToMinutes,
  todayKey,
} from "@/components/home/helpers";
import {
  DOSE_CATCH_UP_MINUTES,
  DOSE_CHECK_INTERVAL_MS,
} from "@/components/home/types";
import { Text } from "@/components/ui/text";
import { useBluetoothStore } from "@/store/bluetoothStore";
import { useFirmwareStore } from "@/store/firmwareStore";
import { syncRemindersFromStore, useHomeStore } from "@/store/homeStore";
import type { RootStackParamList, TabParamList } from "@/types/navigation";
import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import type { BottomTabNavigationProp } from "@react-navigation/bottom-tabs";
import type { RouteProp } from "@react-navigation/native";
import { useNavigation, useRoute } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import * as Notifications from "expo-notifications";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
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
  // Auto-reconnect waits between attempts — still show "Reconnecting…" then
  const reconnecting = useBluetoothStore((s) => s.reconnecting);
  const slotState = useHomeStore((s) => s._slotState);
  const now = useNow();
  // "Set up plan" scrolls the table into view; otherwise nothing on screen changes
  const scrollRef = useRef<ScrollView>(null);
  const insets = useSafeAreaInsets();
  const planY = useRef(0);

  const {
    data,
    savedData,
    photos,
    notes,
    times: committedTimes,
    draftTimes,
    editing,
    previewUri,
    editingTimeIndex,
    doseAlertIndex,
    doseAlertDate,
    labelPicker,
    noteModal,
    bluetoothRequiredPromptVisible,
    saving,
    sendSuccessVisible,
    sendError,
    qtyPopup,
    snackbar,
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
    openQtyPopup,
    closeQtyPopup,
    undoLastAnswer,
    dismissSnackbar,
    history,
  } = useHomeStore();
  // The table and time picker show the draft while editing; everything else
  // (today, reminders, dose sheet) follows the committed times.
  const times = committedTimes;
  const tableTimes = editing && draftTimes ? draftTimes : committedTimes;

  // Today's three doses; recomputed as the clock moves or a dose is answered
  const day = useMemo(
    () => summarizeDay(times, savedData, slotState, now),
    [times, savedData, slotState, now],
  );

  // ── Notification → modal ──────────────────────────────────────────────────
  // Two paths, because a notification can reach us in two different ways.
  // Every path hands the store the DAY of the dose it is about: a reminder for
  // the 23:58 dose handled after midnight is yesterday's dose, and answering it
  // must not mark (and silence) tonight's.

  // 1. Tapped. The hook also covers the cold-start case the plain listener
  //    misses: when the app was killed, the tap is delivered before any
  //    listener can mount.
  const lastResponse = Notifications.useLastNotificationResponse();

  useEffect(() => {
    if (!lastResponse) return;
    // The tap is remembered *forever*, so ignore stale ones — otherwise
    // tomorrow's launch would replay yesterday's notification.
    // iOS reports this in seconds, Android in ms.
    const firedAt = normalizeNotificationTime(lastResponse.notification.date);
    const ageMinutes =
      firedAt !== null ? (Date.now() - firedAt) / 60_000 : Infinity;
    if (ageMinutes > DOSE_CATCH_UP_MINUTES) return;

    const data = lastResponse.notification.request.content.data;
    const slotIndex = data?.slotIndex as number | undefined;
    if (slotIndex === undefined) return;
    // Snooze notifications carry their day; daily ones belong to the dose
    // that was due when they fired.
    const time = useHomeStore.getState().times[slotIndex] ?? "";
    const day =
      typeof data?.day === "string"
        ? data.day
        : occurrenceDayFor(timeToMinutes(time), firedAt ?? Date.now());
    openDoseAlert(slotIndex, day);
  }, [lastResponse, openDoseAlert]);

  // 2a. Android: reminders are alarm-clock alarms posted by the native
  //     module, which pings us when one fires while the app is alive.
  useEffect(() => {
    const sub = addReminderListener(({ slotIndex, day }) => {
      // `day` is missing on older native builds: the store then uses the
      // slot's latest dose.
      if (slotIndex >= 0) openDoseAlert(slotIndex, day || undefined);
    });
    return () => sub.remove();
  }, [openDoseAlert]);

  // 1b. Android: a native reminder notification was tapped. Its slot and day
  //     come from the launch intent (cold start) or onNewIntent (running),
  //     read once. A tap on yesterday's notification opens YESTERDAY's dose
  //     (still within the catch-up window, else the store ignores it) — so
  //     answering it never marks today's dose.
  const consumeTap = useCallback(() => {
    consumeTappedReminder()
      .then((tap) => {
        if (tap && tap.slotIndex >= 0) openDoseAlert(tap.slotIndex, tap.day || undefined);
      })
      .catch(() => {});
  }, [openDoseAlert]);

  useEffect(() => {
    consumeTap();
    const sub = addReminderTapListener(() => consumeTap());
    return () => sub.remove();
  }, [consumeTap]);

  // 2b. Fired while the app is in the foreground — the OS timer is reliable even
  //    when the JS interval below has been throttled.
  useEffect(() => {
    const sub = Notifications.addNotificationReceivedListener(
      (notification) => {
        const data = notification.request.content.data;
        const slotIndex = data?.slotIndex as number | undefined;
        const day = typeof data?.day === "string" ? data.day : undefined;
        if (slotIndex !== undefined) openDoseAlert(slotIndex, day);
      },
    );
    return () => sub.remove();
  }, [openDoseAlert]);

  // ── Arm the daily OS notifications on every app start ─────────────────────
  // The `times` store subscription only fires when the value *changes*, so a
  // user who never edited a time would otherwise have no notifications at all.

  useEffect(() => {
    syncRemindersFromStore({ prompt: true }).then((granted) => {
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

  const consumeTapRef = useRef(consumeTap);

  useEffect(() => {
    consumeTapRef.current = consumeTap;
  }, [consumeTap]);

  useEffect(() => {
    // Only the very first call of a mount may bypass the catch-up cap (fresh
    // install case) — every later tick uses the regular checkDoseAlerts().
    checkInitialRef.current();
    // Ticks land just after each minute boundary (a dose at 08:30 shows at
    // 08:30:00, not up to 30 s later), at most DOSE_CHECK_INTERVAL_MS apart.
    const stopTicker = startMinuteTicker(
      () => checkRef.current(),
      DOSE_CHECK_INTERVAL_MS,
    );

    // JS timers are frozen while the app is backgrounded, so a slot minute can
    // pass with no tick at all. Re-check the moment we come back to the front —
    // the store uses a catch-up window, so a late slot still raises the modal.
    // Also re-arm the reminders (idempotent; never prompts): the user may
    // just have turned notifications / alarms on in phone settings.
    const appStateSub = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      checkRef.current();
      consumeTapRef.current();
      void syncRemindersFromStore({ prompt: false });
    });

    return () => {
      stopTicker();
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

  return (
    <View className="flex-1 bg-paper">
      <ScrollView ref={scrollRef} className="flex-1">
        <View className="px-5 pt-14 pb-10">
          <TodayHeader
            now={now}
            connectedName={
              connectedDevice
                ? (connectedDevice.localName ?? connectedDevice.name ?? "PillAlert")
                : null
            }
            connecting={connecting || reconnecting}
            onPressStatus={() =>
              connectedDevice
                ? tabNavigation.navigate("Settings")
                : navigation.navigate("BleDevices")
            }
          />
          {/* Firmware update (OTA) — only when the board is outdated or mid-update */}
          <FirmwareUpdateCard />
          {/* Notifications / channel / exact alarms off: reminders can't ring */}
          <ReminderHealthBanner planned={day.some((s) => s.pills.length > 0)} />
          <TodayOverview
            day={day}
            now={now}
            // The Today cards are today's doses.
            onOpenDose={(i) => openDoseAlert(i, todayKey())}
            onEditPlan={() => {
              if (editLocked) return;
              setEditing(true);
              scrollRef.current?.scrollTo({ y: Math.max(0, planY.current - insets.top - 12), animated: true });
            }}
          />

          {/* Plan */}
          <View
            className="flex-row items-end justify-between mb-2"
            onLayout={(e) => (planY.current = e.nativeEvent.layout.y)}
          >
            <Text className="font-strong text-[21px] text-ink">Pillbox plan</Text>
            {editing && (
              <Text className="text-[13px] text-pine-deep font-strong">
                Editing
              </Text>
            )}
          </View>
          {editing && (
            <Text className="text-[15px] text-ink-soft mb-3 leading-[22px]">
              Tap a number to change the tablets, or a time to move the
              reminder. Save to send the plan to the pillbox.
            </Text>
          )}
          {/* Reminders follow the committed plan, like the pillbox's beeper */}
          {(editing || day.some((s) => s.pills.length > 0)) && (
            <Text className="text-[13px] text-ink-soft mb-3 leading-[19px]">
              Phone reminders follow the plan saved to the pillbox
              {editing ? " — your changes count once you save them." : "."}
            </Text>
          )}
          <DrugTable
            data={data}
            notes={notes}
            editing={editing}
            photos={photos}
            times={tableTimes}
            onIncrement={increment}
            onDecrement={decrement}
            onHeaderPress={handleHeaderPress}
            onLabelPress={openLabelPicker}
            popup={qtyPopup}
            onOpenPopup={openQtyPopup}
            onClosePopup={closeQtyPopup}
          />
          {/* Edit / save — the pressed colour lives on an inner View (see firmware card) */}
          <Pressable
            onPress={editing ? handleSave : () => setEditing(true)}
            disabled={editLocked || (editing && saving)}
            accessibilityRole="button"
            className="mt-4"
          >
            {({ pressed }) => (
              <View
                className={`h-14 rounded-2xl flex-row items-center justify-center ${
                  editing
                    ? pressed ? "bg-pine-deep" : "bg-pine"
                    : pressed ? "bg-pine-wash" : "bg-white"
                } ${editing ? "" : "border-2 border-pine"}`}
                style={editLocked || (editing && saving) ? { opacity: 0.55 } : undefined}
              >
                {(firmwareBusy || saving) && (
                  <ActivityIndicator
                    color={editing ? "#FFFFFF" : "#1F5C4E"}
                    size="small"
                    style={{ marginRight: 8 }}
                  />
                )}
                {!firmwareBusy && !saving && !editLocked && (
                  <MaterialIcons
                    name={editing ? "send" : "edit"}
                    size={20}
                    color={editing ? "#FFFFFF" : "#1F5C4E"}
                    style={{ marginRight: 8 }}
                  />
                )}
                <Text
                  className={`font-strong text-[17px] ${editing ? "text-white" : "text-pine"}`}
                >
                  {saving
                    ? "Sending to the pillbox…"
                    : editLocked
                      ? editLockedLabel
                      : editing
                        ? "Save and send to pillbox"
                        : "Edit plan"}
                </Text>
              </View>
            )}
          </Pressable>
          <DoseHistory history={history} />
        </View>
      </ScrollView>

      <StatusBarBackdrop />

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
        times={tableTimes}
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
        scheduledDate={doseAlertDate}
        now={now}
        onConfirm={handleDoseConfirm}
        onSkip={handleDoseSkip}
        onSnooze={snoozeDoseAlert}
      />

      {/* Undo after Taken / Skip; where a snoozed reminder will ring */}
      <UndoSnackbar
        snackbar={snackbar}
        onUndo={undoLastAnswer}
        onDismiss={dismissSnackbar}
      />
    </View>
  );
}
