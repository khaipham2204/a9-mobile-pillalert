import {
  activeSlots,
  hasCompletedFirstLaunch,
  loadDrugData,
  loadHistory,
  loadNotes,
  loadPhotos,
  loadPrevSlotState,
  loadSlotState,
  loadTimes,
  markFirstLaunchDone,
  minutesOfDay,
  scheduleSnoozeReminder,
  speakDoseReminder,
  syncAnsweredReminders,
  syncSlotNotifications,
  timeToMinutes,
  todayKey,
} from "@/components/home/helpers";
import {
  answerDose,
  canAskFor,
  changedSlots,
  dropPending,
  enqueuePending,
  isAnswered,
  isValidTime,
  occurrenceDayFor,
  pickDueSlot,
  previousDay,
  resolvedSlotList,
  rollSheets,
  takePending,
  type AnswerSheets,
  type PendingAlert,
} from "@/components/home/reminderLogic";
import {
  DOSE_CATCH_UP_MINUTES,
  DOSE_SNOOZE_MINUTES,
  MODAL_SETTLE_MS,
  SEND_TIMEOUT_MS,
  STORAGE_KEY_DATA,
  STORAGE_KEY_HISTORY,
  STORAGE_KEY_NOTES,
  STORAGE_KEY_PHOTOS,
  STORAGE_KEY_SLOT_STATE,
  STORAGE_KEY_SLOT_STATE_PREV,
  STORAGE_KEY_TIME,
  TIME_FIELDS,
  type DoseRecord,
  type Drug,
  type SlotDayState,
  type SlotResolution,
  type TimeSlotKey,
} from "@/components/home/types";
import { BLE_DATA_TYPE, BLE_EVENT_TYPE } from "@/constants/theme";
import { useBluetoothStore } from "@/store/bluetoothStore";
import { storage } from "@/store/storage";
import { navigate } from "@/utils/NavigationService";
import * as Speech from "expo-speech";
import slugify from "slugify";
import { create } from "zustand";
import { subscribeWithSelector } from "zustand/middleware";

// ─── Types ────────────────────────────────────────────────────────────────────

type Snackbar = { id: number; text: string; undo: boolean };

type LastAnswer = {
  slotIndex: number;
  date: string;
  resolution: SlotResolution;
  record: DoseRecord | null;
};

type HomeState = {
  /**
   * Working copy edited while `editing === true`. Deliberately NOT
   * persisted to MMKV (no subscribe below) — so if the app is killed
   * mid-edit, the next launch re-reads `savedData` from storage into both
   * `data` and `savedData`, discarding any unsaved temp changes instead of
   * resurrecting them. Only committed via `handleSave()` → `savedData`.
   */
  data: Drug[];

  // ── Persistent data ──
  /** The plan last ACKed by the pillbox. Phone reminders follow this. */
  savedData: Drug[];
  photos: Record<string, string>;
  notes: Record<string, string>;
  /**
   * Committed dose times — the ones the pillbox has and the phone reminders
   * ring at. Only changed together with `savedData` after a successful send.
   */
  times: string[];
  /** Times being edited (copy of `times` while editing, else null). */
  draftTimes: string[] | null;
  history: DoseRecord[];

  // ── UI state ──
  editing: boolean;
  previewUri: string | null;
  editingTimeIndex: number | null;
  doseAlertIndex: number | null;
  /** Day (yyyy-MM-dd) the open dose alert belongs to — captured on open, so
   * an answer given after midnight is recorded for the right day. */
  doseAlertDate: string | null;
  /** Tablet-count popup of the plan table (cell being edited). */
  qtyPopup: { index: number; field: TimeSlotKey } | null;
  /** Photo-or-note chooser popup, opened from a drug label press. */
  labelPicker: { key: string; label: string } | null;
  /** Note editor (editing mode) / viewer (view mode) for a drug. */
  noteModal: { key: string; label: string; mode: "edit" | "view" } | null;
  /** Shown from `handleSave()` when no BLE device is connected. */
  bluetoothRequiredPromptVisible: boolean;
  /** True while `handleSave()` is writing the plan to the board over BLE. */
  saving: boolean;
  /** Shown when medication data is successfully sent to the BLE device. */
  sendSuccessVisible: boolean;
  /** Error message when the BLE write failed or timed out — null = hidden. */
  sendError: string | null;
  /** Modals outside Home that are on screen (disclaimer…). Dose alerts wait. */
  externalModals: number;
  /** Non-modal message at the bottom of Home (Undo after answering a dose). */
  snackbar: Snackbar | null;

  // ── Actions ──
  setEditing: (editing: boolean) => void;
  increment: (index: number, field: TimeSlotKey) => void;
  decrement: (index: number, field: TimeSlotKey) => void;
  handleSave: () => Promise<void>;
  handleHeaderPress: (i: number) => void;
  setPreviewUri: (uri: string | null) => void;
  setEditingTimeIndex: (index: number | null) => void;
  /** Edits the DRAFT times (only while editing). */
  setTimes: (updater: string[] | ((prev: string[]) => string[])) => void;
  setPhoto: (key: string, uri: string) => void;
  setNote: (key: string, note: string) => void;
  openQtyPopup: (index: number, field: TimeSlotKey) => void;
  closeQtyPopup: () => void;

  /** Drug label pressed — open the photo-or-note chooser popup. */
  openLabelPicker: (label: string) => void;
  closeLabelPicker: () => void;
  /**
   * Camera icon pressed in the chooser. Closes the popup; in view mode with
   * an existing photo it opens the preview directly. Returns the drug key
   * when the screen still needs to navigate to the Camera screen (editing
   * mode) — null otherwise.
   */
  pickCameraFromLabelPicker: () => string | null;
  /** Note icon pressed in the chooser — opens the note editor/viewer. */
  pickNoteFromLabelPicker: () => void;
  /** Save button in the note editor — persists the note and closes it. */
  saveNote: (text: string) => void;
  closeNoteModal: () => void;
  handleDoseConfirm: (
    slotKey: TimeSlotKey,
    drugs: { name: string; qty: number }[],
  ) => void;
  /** "Skip" button — resolves the slot for today without writing history. */
  handleDoseSkip: () => void;
  /** "Remind me later" / back — hide now, re-ask in DOSE_SNOOZE_MINUTES
   * (in-app AND through a native alarm that survives the background). */
  snoozeDoseAlert: () => void;
  /** Undo the last Taken / Skip (snackbar) and ask again. */
  undoLastAnswer: () => void;
  /** Snackbar timed out / closed. `id` guards against closing a newer one. */
  dismissSnackbar: (id?: number) => void;
  clearHistory: () => void;

  /**
   * Open the modal for the dose of `slotIndex` on `date` (notification, tap,
   * Today card), unless already answered or too old to ask about. Without a
   * date it is the slot's latest dose: 23:58 at 00:08 is yesterday's.
   */
  openDoseAlert: (slotIndex: number, date?: string) => void;

  /** A modal outside Home became visible / hidden (see DisclaimerModal). */
  pushExternalModal: () => void;
  popExternalModal: () => void;

  /** "Go connect" chosen from the Bluetooth-required prompt. */
  goConnectBluetooth: () => void;
  /** "Undo changes" — restores drug quantities AND times to how they were
   * when Edit was pressed, exits editing. */
  revertPendingEdit: () => void;
  /** Tap-outside / back — just hides the prompt, keeps editing untouched. */
  dismissBluetoothRequiredPrompt: () => void;
  /** Close the success notification modal shown after a BLE write succeeds. */
  closeSendSuccessModal: () => void;
  /** "Retry" in the send-error popup — closes it and re-runs `handleSave()`. */
  retrySend: () => void;
  /** Tap-outside / back on the send-error popup — stays in edit mode. */
  dismissSendError: () => void;

  // ── Internal ──
  /** Snapshot of `data` taken when Edit was pressed — lets "Undo changes"
   * restore drug quantities if Save is blocked by a missing BLE connection. */
  _dataBeforeEdit: Drug[] | null;
  /** Dose alerts (slot + the day of that dose) that arrived while blocked
   * (another popup open) — raised one after another once the screen is free. */
  _pendingDoseAlerts: PendingAlert[];
  /** Today's answer sheet, persisted to MMKV. */
  _slotState: SlotDayState;
  /** Yesterday's answer sheet (doses answered after midnight), persisted. */
  _prevSlotState: SlotDayState | null;
  /** slotIndex → epoch ms before which the slot stays quiet. */
  _snoozedUntil: Record<string, number>;
  /** What the Undo snackbar would revert. */
  _lastAnswer: LastAnswer | null;
  checkDoseAlerts: (opts?: { ignoreCatchUp?: boolean }) => void;
  /**
   * Call once when the screen mounts. On the very first run ever (fresh
   * install, or app data cleared) it raises the alert for the nearest slot
   * whose time has already passed "today", ignoring the catch-up cap — so
   * the user always sees one popup on entry, whatever time they installed
   * the app. Every later mount behaves like a normal `checkDoseAlerts()`.
   */
  checkInitialDoseAlert: () => void;
  /** Raise the next queued alert, or run a clock check. */
  _flushPendingDoseAlerts: () => void;
};

// ─── Store ────────────────────────────────────────────────────────────────────

const initialDrugData = loadDrugData();
let snackbarSeq = 0;

const drugsFor = (plan: Drug[], slotIndex: number) => {
  const field = TIME_FIELDS[slotIndex];
  return plan
    .filter((d) => d[field] > 0)
    .map((d) => ({ name: d.name, qty: d[field] }));
};

export const useHomeStore = create<HomeState>()(
  subscribeWithSelector((set, get) => {
    /**
     * Bring the answer sheets to the current day (yesterday's is kept for
     * doses answered after midnight) and return them.
     */
    const rollDay = (): AnswerSheets => {
      const s = get();
      const sheets = rollSheets(s._slotState, s._prevSlotState, todayKey());
      if (sheets.today !== s._slotState || sheets.prev !== s._prevSlotState) {
        set({
          _slotState: sheets.today,
          _prevSlotState: sheets.prev,
          // Snoozes are per slot and only meant for the day they were set.
          ...(sheets.today !== s._slotState ? { _snoozedUntil: {} } : {}),
        });
      }
      return sheets;
    };

    /** The dose of `slot` on `date` has tablets, is unanswered and not stale. */
    const isAskable = (sheets: AnswerSheets, slot: number, date: string) => {
      const { savedData, times } = get();
      if (!activeSlots(savedData)[slot]) return false;
      const slotMin = timeToMinutes(times[slot] ?? "");
      return (
        canAskFor(date, sheets.today.date, slotMin, Date.now(), DOSE_CATCH_UP_MINUTES) &&
        !isAnswered(sheets, slot, date)
      );
    };

    /** Show the alert for `slotIndex`, belonging to `date`. */
    const presentDoseAlert = (slotIndex: number, date: string, speak = true) => {
      set((state) => ({
        doseAlertIndex: slotIndex,
        doseAlertDate: date,
        _pendingDoseAlerts: dropPending(state._pendingDoseAlerts, { slot: slotIndex, date }),
        // A new question replaces an old "Undo" offer.
        snackbar: null,
        _lastAnswer: null,
      }));
      if (speak) speakDoseReminder(slotIndex, drugsFor(get().savedData, slotIndex));
    };

    /** Close the alert after Taken / Skip, keeping an Undo for a few seconds. */
    const answer = (resolution: SlotResolution, record: DoseRecord | null) => {
      const { doseAlertIndex, doseAlertDate } = get();
      if (doseAlertIndex === null) return;
      const date = doseAlertDate ?? todayKey();
      rollDay();
      set((state) => {
        // Answered on the sheet of the dose's own day: yesterday's evening
        // dose answered at 00:10 never marks tonight's evening dose.
        const sheets = answerDose(
          { today: state._slotState, prev: state._prevSlotState },
          doseAlertIndex,
          resolution,
          date,
        );
        return {
          history: record ? [record, ...state.history] : state.history,
          doseAlertIndex: null,
          doseAlertDate: null,
          _slotState: sheets.today,
          _prevSlotState: sheets.prev,
          _lastAnswer: { slotIndex: doseAlertIndex, date, resolution, record },
          snackbar: {
            id: ++snackbarSeq,
            text: resolution === "taken" ? "Dose recorded as taken." : "Dose skipped.",
            undo: true,
          },
        };
      });
      Speech.stop();
    };

    return {
      // ── Initial state ──
      data: initialDrugData,
      savedData: initialDrugData,
      photos: loadPhotos(),
      notes: loadNotes(),
      times: loadTimes(),
      draftTimes: null,
      history: loadHistory(),
      editing: false,
      previewUri: null,
      editingTimeIndex: null,
      doseAlertIndex: null,
      doseAlertDate: null,
      qtyPopup: null,
      labelPicker: null,
      noteModal: null,
      bluetoothRequiredPromptVisible: false,
      saving: false,
      sendSuccessVisible: false,
      sendError: null,
      externalModals: 0,
      snackbar: null,
      _dataBeforeEdit: null,
      _pendingDoseAlerts: [],
      _slotState: loadSlotState(),
      _prevSlotState: loadPrevSlotState(),
      _snoozedUntil: {},
      _lastAnswer: null,

      // ── Actions ──
      setEditing: (editing) =>
        set((state) =>
          editing
            ? {
                editing: true,
                // Snapshot on the way in — powers "Undo changes"; time edits
                // go to a draft so nothing is armed before the box has it.
                _dataBeforeEdit: state.data,
                draftTimes: [...state.times],
              }
            : {
                // Leaving edit mode without saving discards the edit.
                editing: false,
                data: state._dataBeforeEdit ?? state.data,
                _dataBeforeEdit: null,
                draftTimes: null,
                editingTimeIndex: null,
                qtyPopup: null,
              },
        ),

      increment: (index, field) =>
        set((state) => ({
          data: state.data.map((item, i) =>
            i === index ? { ...item, [field]: item[field] + 1 } : item,
          ),
        })),

      decrement: (index, field) =>
        set((state) => ({
          data: state.data.map((item, i) =>
            i === index
              ? { ...item, [field]: Math.max(0, item[field] - 1) }
              : item,
          ),
        })),

      handleSave: async () => {
        if (get().saving) return;
        const { connectedDevice, sendPayload } = useBluetoothStore.getState();

        // No point committing drug quantities the device will never receive —
        // ask the user to connect or undo instead (mục 3, popup 2 lựa chọn).
        if (!connectedDevice) {
          set({ bluetoothRequiredPromptVisible: true });
          return;
        }

        const { data, times, draftTimes } = get();
        const nextTimes = draftTimes ?? times;
        if (nextTimes.length !== TIME_FIELDS.length || !nextTimes.every(isValidTime)) {
          set({ sendError: "Enter a valid time for each dose before saving." });
          return;
        }
        // Stay in edit mode while sending: the screen swaps Save ↔ Edit on
        // `editing`, so flipping it here would unmount the disabled/spinner
        // Save button and expose a clickable "Edit plan" mid-request.
        set({ saving: true, sendError: null });

        // The BLE write has no timeout of its own — an unresponsive board would
        // leave `saving` (and the Save button) stuck forever.
        let timer: ReturnType<typeof setTimeout> | undefined;
        const result = await Promise.race([
          sendPayload({
            type: BLE_DATA_TYPE.EVENT,
            message: {
              name: BLE_EVENT_TYPE.SETTING_ALARM_TIME,
              time: nextTimes,
              drugslot: data,
              timezoneOffsetMinutes: -new Date().getTimezoneOffset(),
            },
          }),
          new Promise<"timeout">((resolve) => {
            timer = setTimeout(() => resolve("timeout"), SEND_TIMEOUT_MS);
          }),
        ]);
        clearTimeout(timer);

        // Only commit what the board actually received (sendPayload resolves
        // true only after the board ACKs) — on failure keep the edit (and its
        // undo snapshot) so the user can retry or undo.
        if (result !== true) {
          set({
            saving: false,
            sendError:
              result === "timeout"
                ? "The board didn't respond in time."
                : (useBluetoothStore.getState().error ??
                  "Couldn't send data to the board."),
          });
          return;
        }

        // Plan and times are committed together: the phone reminders are
        // re-armed from exactly what the pillbox now has.
        set({
          saving: false,
          savedData: data,
          times: [...nextTimes],
          draftTimes: null,
          editing: false,
          _dataBeforeEdit: null,
          sendSuccessVisible: true,
        });
      },

      retrySend: () => {
        set({ sendError: null });
        get().handleSave();
      },
      dismissSendError: () => set({ sendError: null }),
      handleHeaderPress: (i) => {
        const { editing } = get();
        if (!editing) return;
        set(() => ({
          editingTimeIndex: i,
        }));
      },

      setPreviewUri: (uri) => set({ previewUri: uri }),
      setEditingTimeIndex: (index) => set({ editingTimeIndex: index }),

      setTimes: (updater) =>
        set((state) => {
          // Times only change through an edit that is then saved to the box.
          if (!state.editing) return {};
          const base = state.draftTimes ?? state.times;
          return {
            draftTimes: typeof updater === "function" ? updater(base) : updater,
          };
        }),

      setPhoto: (key, uri) =>
        set((state) => ({ photos: { ...state.photos, [key]: uri } })),

      setNote: (key, note) =>
        set((state) => ({ notes: { ...state.notes, [key]: note } })),

      openQtyPopup: (index, field) => {
        if (!get().editing) return;
        set({ qtyPopup: { index, field } });
      },
      closeQtyPopup: () => set({ qtyPopup: null }),

      openLabelPicker: (label) => {
        const key = slugify(label, {
          lower: true,
          strict: true,
          replacement: "-",
        });
        set({ labelPicker: { key, label } });
      },
      closeLabelPicker: () => set({ labelPicker: null }),

      pickCameraFromLabelPicker: () => {
        const { labelPicker, editing, photos } = get();
        if (!labelPicker) return null;
        const { key } = labelPicker;
        set({ labelPicker: null });
        if (editing) return key;
        if (photos[key]) set({ previewUri: photos[key] });
        return null;
      },

      closeSendSuccessModal: () => set({ sendSuccessVisible: false }),

      pickNoteFromLabelPicker: () => {
        const { labelPicker, editing } = get();
        if (!labelPicker) return;
        const { key, label } = labelPicker;
        set({
          labelPicker: null,
          noteModal: { key, label, mode: editing ? "edit" : "view" },
        });
      },

      saveNote: (text) => {
        const { noteModal } = get();
        if (!noteModal) return;
        get().setNote(noteModal.key, text.trim());
        set({ noteModal: null });
      },
      closeNoteModal: () => set({ noteModal: null }),

      handleDoseConfirm: (slotKey, drugs) => {
        const date = get().doseAlertDate ?? todayKey();
        answer("taken", {
          takenAt: new Date().toISOString(),
          slotKey,
          drugs,
          scheduledFor: date,
        });
      },

      handleDoseSkip: () => answer("skipped", null),

      snoozeDoseAlert: () => {
        const { doseAlertIndex, doseAlertDate, times } = get();
        if (doseAlertIndex === null) return;
        const date = doseAlertDate ?? todayKey();
        const until = Date.now() + DOSE_SNOOZE_MINUTES * 60_000;
        const at = new Date(until);
        const hhmm = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
        set((state) => ({
          doseAlertIndex: null,
          doseAlertDate: null,
          _snoozedUntil: { ...state._snoozedUntil, [`${doseAlertIndex}`]: until },
          // Queued copies of this dose would re-open it at once.
          _pendingDoseAlerts: dropPending(state._pendingDoseAlerts, { slot: doseAlertIndex, date }),
          _lastAnswer: null,
          snackbar: {
            id: ++snackbarSeq,
            text: `OK — we'll remind you again at ${hhmm}.`,
            undo: false,
          },
        }));
        Speech.stop();
        // JS timers stop in the background: the native alarm is what rings —
        // for this dose's own day (yesterday's, if snoozed after midnight).
        void scheduleSnoozeReminder(doseAlertIndex, until, times[doseAlertIndex] ?? "", date);
      },

      undoLastAnswer: () => {
        const last = get()._lastAnswer;
        if (!last) return;
        set((state) => {
          const sheets = answerDose(
            { today: state._slotState, prev: state._prevSlotState },
            last.slotIndex,
            null,
            last.date,
          );
          return {
            history: last.record ? state.history.filter((r) => r !== last.record) : state.history,
            _slotState: sheets.today,
            _prevSlotState: sheets.prev,
            _lastAnswer: null,
            snackbar: null,
          };
        });
        // Ask again (about the same day's dose) so the user can pick the right answer.
        if (isDoseAlertBlocked(get())) {
          set((state) => ({
            _pendingDoseAlerts: enqueuePending(state._pendingDoseAlerts, {
              slot: last.slotIndex,
              date: last.date,
            }),
          }));
        } else {
          presentDoseAlert(last.slotIndex, last.date, false);
        }
      },

      dismissSnackbar: (id) =>
        set((state) =>
          id !== undefined && state.snackbar?.id !== id
            ? {}
            : { snackbar: null, _lastAnswer: null },
        ),

      clearHistory: () => set({ history: [] }),

      openDoseAlert: (slotIndex, date) => {
        if (slotIndex < 0 || slotIndex >= TIME_FIELDS.length) return;
        const sheets = rollDay();
        // Every alert belongs to one dose: a reminder without a day is for
        // the slot's latest dose (an evening re-notify at 00:08 → yesterday).
        const day =
          date ?? occurrenceDayFor(timeToMinutes(get().times[slotIndex] ?? ""), Date.now());
        // No tablets any more (stale OS reminder), already taken/skipped for
        // that day, or a dose too old to ask about — nothing to ask.
        if (!isAskable(sheets, slotIndex, day)) return;
        // Already on screen (notification + clock tick for the same dose).
        const { doseAlertIndex, doseAlertDate } = get();
        if (doseAlertIndex === slotIndex && doseAlertDate === day) return;
        if (isDoseAlertBlocked(get())) {
          // Another popup is up: queue it WITH its day, the flush
          // subscription at the bottom of this file raises it once the
          // screen is free — even if that is after midnight.
          set((state) => ({
            _pendingDoseAlerts: enqueuePending(state._pendingDoseAlerts, { slot: slotIndex, date: day }),
          }));
          return;
        }
        presentDoseAlert(slotIndex, day);
      },

      pushExternalModal: () =>
        set((state) => ({ externalModals: state.externalModals + 1 })),
      popExternalModal: () =>
        set((state) => ({ externalModals: Math.max(0, state.externalModals - 1) })),

      goConnectBluetooth: () => {
        set({ bluetoothRequiredPromptVisible: false });
        navigate("BleDevices");
      },

      revertPendingEdit: () => {
        const { _dataBeforeEdit } = get();
        set((state) => ({
          data: _dataBeforeEdit ?? state.data,
          draftTimes: null,
          editing: false,
          _dataBeforeEdit: null,
          editingTimeIndex: null,
          qtyPopup: null,
          bluetoothRequiredPromptVisible: false,
          sendError: null,
        }));
      },

      dismissBluetoothRequiredPrompt: () =>
        set({ bluetoothRequiredPromptVisible: false }),

      // ── Clock check (minute-aligned tick + AppState resume) ──
      checkDoseAlerts: (opts) => {
        // Roll the day over first, otherwise a session that survives midnight
        // keeps yesterday's answers and never alerts again.
        const { today: slotState } = rollDay();
        const today = slotState.date;

        // Any popup open: bail WITHOUT marking anything — the flush
        // subscription re-runs this the moment the screen is free.
        if (isDoseAlertBlocked(get())) return;

        const { times, savedData, _snoozedUntil } = get();
        // A window (not an exact "HH:mm" equality) is what makes catch-up work:
        // JS timers are frozen while the app is backgrounded, so the one tick
        // that fell inside the scheduled minute may simply never have happened.
        const dueIndex = pickDueSlot({
          slotMinutes: times.map(timeToMinutes),
          active: activeSlots(savedData),
          resolved: slotState.resolved,
          snoozedUntil: _snoozedUntil,
          nowMs: Date.now(),
          nowMin: minutesOfDay(),
          catchUpCap: opts?.ignoreCatchUp ? Number.POSITIVE_INFINITY : DOSE_CATCH_UP_MINUTES,
        });
        if (dueIndex === -1) return;
        presentDoseAlert(dueIndex, today);
      },

      checkInitialDoseAlert: () => {
        const alreadyLaunched = hasCompletedFirstLaunch();
        if (alreadyLaunched) {
          get().checkDoseAlerts();
          return;
        }
        markFirstLaunchDone();
        get().checkDoseAlerts({ ignoreCatchUp: true });
      },

      _flushPendingDoseAlerts: () => {
        const s = get();
        if (isDoseAlertBlocked(s)) return;
        const sheets = rollDay();
        // Each queued alert keeps the day of its dose: Morning queued at
        // 23:58 and shown after midnight is still yesterday's morning dose.
        const { next, rest } = takePending(get()._pendingDoseAlerts, (p) =>
          isAskable(sheets, p.slot, p.date),
        );
        set({ _pendingDoseAlerts: rest });
        if (next) get().openDoseAlert(next.slot, next.date);
        // Covers clock ticks that bailed while blocked.
        else get().checkDoseAlerts();
      },
    };
  }),
);

// ─── Dose-alert gating ────────────────────────────────────────────────────────

/**
 * A dose alert must not stack on another Modal (iOS can only present one at
 * a time) nor interrupt the few seconds of a BLE save. Edit mode itself does
 * NOT block: a due dose takes priority, the unsaved edit stays parked
 * underneath (draft quantities / times live in the store) and the user is
 * back in edit mode after answering.
 */
export function isDoseAlertBlocked(s: HomeState): boolean {
  return (
    s.saving ||
    s.doseAlertIndex !== null ||
    s.previewUri !== null ||
    s.editingTimeIndex !== null ||
    s.qtyPopup !== null ||
    s.labelPicker !== null ||
    s.noteModal !== null ||
    s.bluetoothRequiredPromptVisible ||
    s.sendSuccessVisible ||
    s.sendError !== null ||
    s.externalModals > 0
  );
}

// ─── Side effect: raise deferred dose alerts once the screen is free ────────

useHomeStore.subscribe(isDoseAlertBlocked, (blocked) => {
  if (blocked) return;
  setTimeout(() => useHomeStore.getState()._flushPendingDoseAlerts(), MODAL_SETTLE_MS);
});

// ─── Side effects: persist to MMKV on change ─────────────────────────────────

useHomeStore.subscribe(
  (s) => s.savedData,
  (savedData) => {
    storage.set(STORAGE_KEY_DATA, JSON.stringify(savedData));
    scheduleReminderSync();
  },
);

useHomeStore.subscribe(
  (s) => s.photos,
  (photos) => storage.set(STORAGE_KEY_PHOTOS, JSON.stringify(photos)),
);

useHomeStore.subscribe(
  (s) => s.notes,
  (notes) => storage.set(STORAGE_KEY_NOTES, JSON.stringify(notes)),
);

// A save commits times and plan in one update; re-arm once, not twice.
const REMINDER_SYNC_DEBOUNCE_MS = 800;
let reminderSyncTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Re-arm phone reminders from the COMMITTED times and saved plan, and push
 * today's (and yesterday's) answers to the native side. Idempotent — safe on
 * every resume. `prompt: false` never opens the permission dialog (app resume).
 */
export function syncRemindersFromStore(opts: { prompt?: boolean } = {}) {
  const { times, savedData } = useHomeStore.getState();
  const result = syncSlotNotifications(times, activeSlots(savedData), opts);
  void result.then(() => pushAnsweredSlots());
  return result;
}

function scheduleReminderSync() {
  if (reminderSyncTimer) clearTimeout(reminderSyncTimer);
  reminderSyncTimer = setTimeout(() => {
    reminderSyncTimer = null;
    void syncRemindersFromStore({ prompt: false });
  }, REMINDER_SYNC_DEBOUNCE_MS);
}

/**
 * Each sheet goes to native under its own day: an evening dose answered after
 * midnight must cancel yesterday's re-notify / notification (and only those),
 * while today's sheet keeps guarding today's doses.
 */
function pushAnsweredSlots() {
  const { _slotState, _prevSlotState, times } = useHomeStore.getState();
  const today = todayKey();
  const sheets = [_prevSlotState, _slotState].filter(
    (sheet): sheet is SlotDayState =>
      !!sheet && (sheet.date === today || sheet.date === previousDay(today)),
  );
  for (const sheet of sheets) {
    void syncAnsweredReminders(sheet.date, resolvedSlotList(sheet), times);
  }
}

useHomeStore.subscribe(
  (s) => s.times,
  (times, prevTimes) => {
    // Committed times only (drafts live in `draftTimes`, never persisted).
    storage.set(STORAGE_KEY_TIME, JSON.stringify(times));
    // A moved dose time drops that slot's snooze, otherwise a slot moved to
    // "now" could stay silent for the rest of the snooze window.
    const moved = changedSlots(prevTimes, times);
    if (moved.length) {
      useHomeStore.setState((state) => {
        const snoozed = { ...state._snoozedUntil };
        moved.forEach((i) => delete snoozed[`${i}`]);
        return { _snoozedUntil: snoozed };
      });
    }
    scheduleReminderSync();
  },
);

useHomeStore.subscribe(
  (s) => s.history,
  (history) => storage.set(STORAGE_KEY_HISTORY, JSON.stringify(history)),
);

// Both sheets in one subscription: an answer or a day roll-over that changes
// both pushes them to native once, not twice.
useHomeStore.subscribe(
  (s) => [s._slotState, s._prevSlotState] as const,
  ([slotState, prevSlotState], [before, prevBefore]) => {
    if (slotState !== before) storage.set(STORAGE_KEY_SLOT_STATE, JSON.stringify(slotState));
    if (prevSlotState !== prevBefore) {
      storage.set(STORAGE_KEY_SLOT_STATE_PREV, JSON.stringify(prevSlotState));
    }
    pushAnsweredSlots();
  },
  { equalityFn: (a, b) => a[0] === b[0] && a[1] === b[1] },
);
