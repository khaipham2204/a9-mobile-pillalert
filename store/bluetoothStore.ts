import { BLE_DATA_TYPE, BLE_EVENT_TYPE } from "@/constants/theme";
import { navigate } from "@/utils/NavigationService";
import { decode as atob, encode as btoa } from "base-64";
import { AppState, PermissionsAndroid, Platform } from "react-native";
import { BleManager, Device, State, Subscription } from "react-native-ble-plx";
import { create } from "zustand";

// ─── BLE Manager singleton ───────────────────────────────────────────────────

export const manager = new BleManager();
const SCAN_TIMEOUT_MS = 10_000;
const PREFERRED_MTU = 247;
let reconnectTarget: Device | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempt = 0;
let connectionEpoch = 0;
let reconnectPaused = false;

function cancelReconnect() {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = null;
}

function scheduleReconnect() {
  const state = useBluetoothStore.getState();
  if (!reconnectTarget || reconnectPaused || reconnectTimer ||
      reconnectAttempt >= 5 || !state.bluetoothEnabled ||
      state.connectedDevice || state._connecting || AppState.currentState !== "active") return;
  const target = reconnectTarget;
  const delay = Math.min(1_000 * 2 ** reconnectAttempt++, 16_000);
  reconnectTimer = setTimeout(async () => {
    reconnectTimer = null;
    if (reconnectTarget?.id !== target.id || reconnectPaused) return;
    const connected = await useBluetoothStore.getState().connectToDevice(target, { navigateOnSuccess: false });
    if (!connected) scheduleReconnect();
  }, delay);
}

// UUID phải khớp với firmware/ble_server.py
export const BLE_SERVICE_UUID = "12345678-1234-1234-1234-1234567890ab";
export const BLE_DATA_CHAR_UUID = "abcdefab-1234-5678-1234-abcdefabcdef";
export const BLE_OTA_CHAR_UUID = "abcdefab-1234-5678-1234-abcdefab0a7a";
const MAX_RECEIVED_MESSAGES = 200;

/** Return the best display name for a BLE device */
const deviceName = (d: Device) => d.localName ?? d.name ?? null;

// ─── Types ────────────────────────────────────────────────────────────────────

export type ReceivedMessage = {
  id: string;
  deviceId: string;
  data: string;
  timestamp: Date;
};

export interface BlePayload<T = unknown> {
  type: BLE_DATA_TYPE;
  message: T;
}

export interface BleMessage<T = unknown> {
  timestamp: number;
  data: BlePayload<T>;
}

type BluetoothState = {
  // ── State ──
  bluetoothEnabled: boolean | null;
  scanning: boolean;
  discoveredDevices: Device[];
  connectedDevice: Device | null;
  connectingId: string | null;
  receivedMessages: ReceivedMessage[];
  error: string | null;

  // ── Discovered service/characteristic UUIDs (set after connect) ──
  _writeServiceUUID: string | null;
  _writeCharUUID: string | null;
  _notifyServiceUUID: string | null;
  _notifyCharUUID: string | null;

  // ── Lifecycle ──
  /** Call once at app root (e.g. App.tsx) — registers BT on/off listeners */
  init: () => () => void;

  // ── Actions ──
  requestEnableBluetooth: () => Promise<boolean>;
  startScan: () => Promise<void>;
  stopScan: () => Promise<void>;
  /** Resolves true on success. `navigateOnSuccess` defaults to true. */
  connectToDevice: (
    device: Device,
    options?: { navigateOnSuccess?: boolean },
  ) => Promise<boolean>;
  /** Next disconnect is intentional (e.g. board rebooting) — don't raise an error. */
  expectDisconnect: (expected?: boolean) => void;
  disconnectDevice: () => Promise<void>;
  /** Resolves true once the write is acknowledged, false on any failure. */
  sendPayload: (payload: BlePayload) => Promise<boolean>;
  clearMessages: () => void;
  clearError: () => void;

  // ── Internal ──
  _connecting: boolean;
  _expectDisconnect: boolean;
  _monitorSub: Subscription | null;
  _disconnectSub: Subscription | null;
  _scanTimer: ReturnType<typeof setTimeout> | null;
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

const requestPermissions = async (): Promise<boolean> => {
  if (Platform.OS === "android") {
    const grants = await PermissionsAndroid.requestMultiple(
      Number(Platform.Version) >= 31
        ? [PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN, PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT]
        : [PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION],
    );
    return Object.values(grants).every(
      (v) => v === PermissionsAndroid.RESULTS.GRANTED,
    );
  }
  return true;
};

// ─── Store ────────────────────────────────────────────────────────────────────

export const useBluetoothStore = create<BluetoothState>((set, get) => ({
  // ── Initial state ──
  bluetoothEnabled: null,
  scanning: false,
  discoveredDevices: [],
  connectedDevice: null,
  connectingId: null,
  receivedMessages: [],
  error: null,
  _writeServiceUUID: null,
  _writeCharUUID: null,
  _notifyServiceUUID: null,
  _notifyCharUUID: null,
  _connecting: false,
  _expectDisconnect: false,
  _monitorSub: null,
  _disconnectSub: null,
  _scanTimer: null,

  // ── init: call ONCE at app root ──────────────────────────────────────────
  init: () => {
    const stateSub = manager.onStateChange((state) => {
      const powered = state === State.PoweredOn;
      set({ bluetoothEnabled: powered });

      if (!powered) {
        connectionEpoch++;
        cancelReconnect();
        // Clean up monitor subscription if BT turns off mid-session
        get()._monitorSub?.remove();
        get()._disconnectSub?.remove();
        manager.stopDeviceScan();
        set({
          scanning: false,
          discoveredDevices: [],
          connectedDevice: null,
          _monitorSub: null,
          _disconnectSub: null,
          _writeServiceUUID: null,
          _writeCharUUID: null,
          _notifyServiceUUID: null,
          _notifyCharUUID: null,
          _connecting: false,
          connectingId: null,
        });
      } else {
        reconnectAttempt = 0;
        scheduleReconnect();
      }
    }, true); // `true` = emit current state immediately

    const appStateSub = AppState.addEventListener("change", (state) => {
      if (state !== "active") { cancelReconnect(); return; }
      reconnectAttempt = 0;
      const current = get().connectedDevice;
      const epoch = connectionEpoch;
      if (!current) { scheduleReconnect(); return; }
      void manager.isDeviceConnected(current.id).then((connected) => {
        if (epoch !== connectionEpoch || connected || get().connectedDevice?.id !== current.id) return;
        get()._monitorSub?.remove();
        get()._disconnectSub?.remove();
        set({ connectedDevice: null, _monitorSub: null, _disconnectSub: null,
          _writeServiceUUID: null, _writeCharUUID: null, _notifyServiceUUID: null, _notifyCharUUID: null });
        scheduleReconnect();
      }).catch(() => {});
    });

    // Return cleanup for app root useEffect
    return () => {
      connectionEpoch++;
      reconnectTarget = null;
      cancelReconnect();
      stateSub.remove();
      appStateSub.remove();
      get()._monitorSub?.remove();
      get()._disconnectSub?.remove();
    };
  },

  // ── requestEnableBluetooth ───────────────────────────────────────────────
  requestEnableBluetooth: async () => {
    try {
      if (Platform.OS === "android") {
        await manager.enable();
      }
      set({ bluetoothEnabled: true });
      return true;
    } catch (err: any) {
      set({ error: err.message ?? "Failed to enable Bluetooth" });
      return false;
    }
  },

  // ── startScan ────────────────────────────────────────────────────────────
  startScan: async () => {
    const { bluetoothEnabled, requestEnableBluetooth } = get();

    const hasPermission = await requestPermissions();
    if (!hasPermission) {
      set({ error: "Bluetooth permissions are required." });
      return;
    }

    let isEnabled = bluetoothEnabled;
    if (!isEnabled) {
      isEnabled = await requestEnableBluetooth();
      if (!isEnabled) {
        set({ error: "Bluetooth must be enabled to scan for devices." });
        return;
      }
    }

    set({ discoveredDevices: [], scanning: true, error: null });

    // Auto-stop after SCAN_TIMEOUT_MS
    const timer = setTimeout(() => {
      manager.stopDeviceScan();
      set({ scanning: false, _scanTimer: null });
    }, SCAN_TIMEOUT_MS);
    set({ _scanTimer: timer });

    manager.startDeviceScan(null, null, (error, device) => {
      if (error) {
        clearTimeout(timer);
        set({
          error: error.message ?? "Scan failed",
          scanning: false,
          _scanTimer: null,
        });
        return;
      }
      if (device && deviceName(device)) {
        set((state) => {
          const index = state.discoveredDevices.findIndex(
            (d) => d.id === device.id,
          );
          if (index >= 0) {
            const updated = [...state.discoveredDevices];
            updated[index] = device;
            return { discoveredDevices: updated };
          }
          return {
            discoveredDevices: [...state.discoveredDevices, device],
          };
        });
      }
    });
  },

  // ── stopScan ─────────────────────────────────────────────────────────────
  stopScan: async () => {
    const { _scanTimer } = get();
    if (_scanTimer) clearTimeout(_scanTimer);
    manager.stopDeviceScan();
    set({ scanning: false, _scanTimer: null });
  },

  // ── connectToDevice ──────────────────────────────────────────────────────
  connectToDevice: async (device, options) => {
    const navigateOnSuccess = options?.navigateOnSuccess ?? true;

    // Prevent concurrent connection attempts
    if (get()._connecting) return false;
    reconnectTarget = device;
    cancelReconnect();
    let epoch = connectionEpoch;
    set({ _connecting: true, _expectDisconnect: false });

    try {
      const {
        scanning,
        stopScan,
        _monitorSub,
        _disconnectSub,
        connectedDevice,
      } = get();

      // Check if already connected — both store-level and BLE-level
      if (connectedDevice?.id === device.id) {
        const isConnected = await manager.isDeviceConnected(device.id);
        if (epoch !== connectionEpoch) return false;
        if (isConnected) {
          set({
            connectingId: null,
            _connecting: false,
          });

          return true;
        }
      }

      epoch = ++connectionEpoch;

      if (scanning) await stopScan();

      // Remove existing subscriptions before connecting to a new device
      _monitorSub?.remove();
      _disconnectSub?.remove();
      set({
        _monitorSub: null,
        _disconnectSub: null,
        error: null,
        connectingId: device.id,
      });

      // Disconnect previous device if any
      if (connectedDevice) {
        try {
          await manager.cancelDeviceConnection(connectedDevice.id);
        } catch {}
      }

      const connected = await manager.connectToDevice(device.id);
      const discovered =
        await connected.discoverAllServicesAndCharacteristics();
      if (epoch !== connectionEpoch) return false;

      // Default MTU (23) truncates the board's OTA INFO reply (~200 bytes),
      // which made the firmware check / post-update confirm fail. Ask for a
      // large MTU on every connection (iOS negotiates automatically).
      if (Platform.OS === "android") {
        try {
          await manager.requestMTUForDevice(device.id, PREFERRED_MTU);
        } catch (err) {
          console.warn("MTU request failed:", err);
        }
      }

      // Find writable + notifiable characteristics
      const services = await discovered.services();
      let writeServiceUUID: string | null = null;
      let writeUUID: string | null = null;
      let notifyServiceUUID: string | null = null;
      let notifyUUID: string | null = null;

      const isDataChar = (uuid: string) =>
        uuid.toLowerCase() === BLE_DATA_CHAR_UUID;
      const isOtaChar = (uuid: string) =>
        uuid.toLowerCase() === BLE_OTA_CHAR_UUID;

      for (const svc of services) {
        if (svc.uuid.toLowerCase() !== BLE_SERVICE_UUID) continue;
        const chars = await discovered.characteristicsForService(svc.uuid);
        for (const c of chars) {
          // OTA characteristic is handled by firmwareStore
          if (isOtaChar(c.uuid)) continue;
          if (!isDataChar(c.uuid)) continue;
          if (
            (c.isWritableWithResponse || c.isWritableWithoutResponse) &&
            (!writeUUID || isDataChar(c.uuid))
          ) {
            writeServiceUUID = svc.uuid;
            writeUUID = c.uuid;
          }
          if (c.isNotifiable && (!notifyUUID || isDataChar(c.uuid))) {
            notifyServiceUUID = svc.uuid;
            notifyUUID = c.uuid;
          }
        }
        if (writeUUID && isDataChar(writeUUID)) break;
      }

      if (!writeServiceUUID || !writeUUID || !notifyServiceUUID || !notifyUUID) {
        throw new Error("This device does not expose the PillAlert data service. Reconnect to the correct box.");
      }
      if (epoch !== connectionEpoch) return false;

      set({
        connectedDevice: discovered,
        _writeServiceUUID: writeServiceUUID,
        _writeCharUUID: writeUUID,
        _notifyServiceUUID: notifyServiceUUID,
        _notifyCharUUID: notifyUUID,
      });

      if (writeServiceUUID && writeUUID) {
        const now = Date.now();
        await get().sendPayload({
          type: BLE_DATA_TYPE.EVENT,
          message: {
            name: BLE_EVENT_TYPE.SETTING_TIME,
            time: now,
            timezoneOffsetMinutes: -new Date().getTimezoneOffset(),
          },
        });
      }

      // Subscribe to incoming data if a notifiable characteristic was found
      if (notifyServiceUUID && notifyUUID) {
        const sub = discovered.monitorCharacteristicForService(
          notifyServiceUUID,
          notifyUUID,
          (err, characteristic) => {
            if (epoch !== connectionEpoch || err || !characteristic?.value) return;
            const message: ReceivedMessage = {
              id: `${Date.now()}-${Math.random()}`,
              deviceId: device.id,
              data: atob(characteristic.value),
              timestamp: new Date(),
            };
            set((state) => {
              const messages = [...state.receivedMessages, message];
              return {
                receivedMessages:
                  messages.length > MAX_RECEIVED_MESSAGES
                    ? messages.slice(-MAX_RECEIVED_MESSAGES)
                    : messages,
              };
            });
          },
        );
        set({ _monitorSub: sub });
      }

      // Listen for unexpected disconnects
      const disconnectSub = manager.onDeviceDisconnected(device.id, () => {
        if (epoch !== connectionEpoch) return;
        get()._monitorSub?.remove();
        const expected = get()._expectDisconnect;
        set({
          connectedDevice: null,
          _monitorSub: null,
          _disconnectSub: null,
          _writeServiceUUID: null,
          _writeCharUUID: null,
          _notifyServiceUUID: null,
          _notifyCharUUID: null,
          _expectDisconnect: false,
          ...(expected
            ? {}
            : {
                error: `Device "${deviceName(device) ?? device.id}" disconnected.`,
              }),
        });
        if (!expected) scheduleReconnect();
      });
      set({ _disconnectSub: disconnectSub });

      reconnectAttempt = 0;
      set({ connectingId: null });
      if (navigateOnSuccess) navigate("Tabs");
      return true;
    } catch (err: any) {
      if (epoch !== connectionEpoch) return false;
      get()._monitorSub?.remove();
      get()._disconnectSub?.remove();
      try { await manager.cancelDeviceConnection(device.id); } catch {}
      set({
        connectedDevice: null, _monitorSub: null, _disconnectSub: null,
        _writeServiceUUID: null, _writeCharUUID: null, _notifyServiceUUID: null, _notifyCharUUID: null,
        ...(navigateOnSuccess
          ? { error: err.message ?? "Connection failed" }
          : {}),
        connectingId: null,
      });
      return false;
    } finally {
      if (epoch === connectionEpoch) {
        set({ _connecting: false });
        if (!get().connectedDevice) scheduleReconnect();
      }
    }
  },

  // ── expectDisconnect ─────────────────────────────────────────────────────
  expectDisconnect: (expected = true) => {
    reconnectPaused = expected;
    if (expected) cancelReconnect();
    set({ _expectDisconnect: expected });
    if (!expected) scheduleReconnect();
  },

  // ── disconnectDevice ─────────────────────────────────────────────────────
  disconnectDevice: async () => {
    connectionEpoch++;
    reconnectTarget = null;
    reconnectPaused = false;
    cancelReconnect();
    const { connectedDevice, _monitorSub, _disconnectSub } = get();
    _monitorSub?.remove();
    _disconnectSub?.remove();
    set({ _monitorSub: null, _disconnectSub: null });

    try {
      if (connectedDevice) {
        await manager.cancelDeviceConnection(connectedDevice.id);
      }
    } catch {}

    set({
      connectedDevice: null,
      _connecting: false,
      connectingId: null,
      _writeServiceUUID: null,
      _writeCharUUID: null,
      _notifyServiceUUID: null,
      _notifyCharUUID: null,
    });
  },

  // ── sendPayload ──────────────────────────────────────────────────────────
  sendPayload: async (payload: BlePayload) => {
    const { connectedDevice, _writeServiceUUID, _writeCharUUID } = get();
    if (!connectedDevice || !_writeServiceUUID || !_writeCharUUID) {
      set({ error: "No device connected or no writable characteristic." });
      return false;
    }

    try {
      const message: BleMessage = {
        timestamp: Date.now(),
        data: payload,
      };

      await manager.writeCharacteristicWithResponseForDevice(
        connectedDevice.id,
        _writeServiceUUID,
        _writeCharUUID,
        btoa(JSON.stringify(message)),
      );
      return true;
    } catch (err: any) {
      set({ error: err.message ?? "Failed to send data" });
      return false;
    }
  },

  // ── clearMessages ────────────────────────────────────────────────────────
  clearMessages: () => set({ receivedMessages: [] }),

  // ── clearError ───────────────────────────────────────────────────────────
  clearError: () => set({ error: null }),
}));
