import { BLE_DATA_TYPE, BLE_EVENT_TYPE } from "@/constants/theme";
import { storage } from "@/store/storage";
import { navigate } from "@/utils/NavigationService";
import { decode as atob, encode as btoa } from "base-64";
import { AppState, Linking, PermissionsAndroid, Platform } from "react-native";
import { BleManager, Device, State, Subscription } from "react-native-ble-plx";
import { create } from "zustand";

// ─── BLE Manager singleton ───────────────────────────────────────────────────

export const manager = new BleManager();
const SCAN_TIMEOUT_MS = 10_000;
const PREFERRED_MTU = 247;
/** Native connect timeout (ble-plx `timeout` option). */
const CONNECT_TIMEOUT_MS = 15_000;
/** Upper bound for each setup step after the link is up (discovery, MTU, …). */
const SETUP_STEP_TIMEOUT_MS = 10_000;
/** The board must ACK a data message within this time (measured from the start of the send). */
export const ACK_TIMEOUT_MS = 8_000;
/** Boards on firmware without ACK support: accept the GATT write after this extra wait. */
export const LEGACY_ACK_WAIT_MS = 1_500;
/** Automatic reconnect backoff: 1 s, 2 s, 4 s … capped here, no attempt limit. */
export const RECONNECT_MAX_DELAY_MS = 30_000;
/** Every Nth failed automatic attempt also runs a short scan for the box. */
const RECONNECT_SCAN_EVERY = 3;
const RECONNECT_SCAN_MS = 5_000;
/** Retry delay for the clock sync sent right after connecting. */
const TIME_SYNC_RETRY_MS = 2_000;
/** "Turn Bluetooth on" → start the scan the user asked for once it is on. */
const SCAN_AFTER_ENABLE_WINDOW_MS = 60_000;
const LAST_DEVICE_KEY = "ble.lastDevice";
const MIN_CHUNK = 20;

// UUID phải khớp với firmware/ble_server.py
export const BLE_SERVICE_UUID = "12345678-1234-1234-1234-1234567890ab";
export const BLE_DATA_CHAR_UUID = "abcdefab-1234-5678-1234-abcdefabcdef";
export const BLE_OTA_CHAR_UUID = "abcdefab-1234-5678-1234-abcdefab0a7a";
const MAX_RECEIVED_MESSAGES = 200;

/** A box we can (re)connect to — a scanned Device or the persisted id + name. */
export type BleDeviceRef = {
  id: string;
  name?: string | null;
  localName?: string | null;
};

/** Return the best display name for a BLE device */
const deviceName = (d: BleDeviceRef) => d.localName ?? d.name ?? null;

// ─── UTF-8 / base64 codec (contract A) ───────────────────────────────────────

/** UTF-8 encode. TextEncoder when the runtime has it, otherwise a manual encoder. */
export const utf8Encode = (text: string): Uint8Array => {
  const Encoder = (globalThis as any).TextEncoder;
  if (typeof Encoder === "function") {
    try {
      return new Encoder().encode(text);
    } catch {}
  }
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let cp = text.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (low - 0xdc00);
        i++;
      }
    }
    if (cp >= 0xd800 && cp <= 0xdfff) cp = 0xfffd; // lone surrogate
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    else if (cp < 0x10000)
      out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    else
      out.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
  }
  return Uint8Array.from(out);
};

/** UTF-8 decode; invalid sequences become U+FFFD instead of throwing. */
export const utf8Decode = (bytes: Uint8Array): string => {
  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i];
    let cp = 0xfffd;
    let need = 0;
    if (b < 0x80) {
      cp = b;
    } else if (b >= 0xc2 && b <= 0xdf) {
      need = 1;
      cp = b & 0x1f;
    } else if (b >= 0xe0 && b <= 0xef) {
      need = 2;
      cp = b & 0x0f;
    } else if (b >= 0xf0 && b <= 0xf4) {
      need = 3;
      cp = b & 0x07;
    }
    i++;
    let valid = need > 0 || b < 0x80;
    for (let k = 0; k < need; k++) {
      const c = bytes[i];
      if (c === undefined || (c & 0xc0) !== 0x80) {
        valid = false;
        break;
      }
      cp = (cp << 6) | (c & 0x3f);
      i++;
    }
    if (
      !valid ||
      (need === 2 && (cp < 0x800 || (cp >= 0xd800 && cp <= 0xdfff))) ||
      (need === 3 && (cp < 0x10000 || cp > 0x10ffff))
    ) {
      cp = 0xfffd;
    }
    out += String.fromCodePoint(cp);
  }
  return out;
};

export const bytesToBase64 = (bytes: Uint8Array) => {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
};

export const base64ToBytes = (b64: string) => {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
};

/** JSON + "\n" terminator, UTF-8 encoded — the board reassembles until the newline. */
export const frameMessage = (message: unknown) =>
  utf8Encode(`${JSON.stringify(message)}\n`);

/** Bytes per write for a negotiated ATT MTU (MTU − 3; 20 when unknown). */
export const chunkSizeForMtu = (mtu?: number | null) =>
  typeof mtu === "number" && Number.isFinite(mtu) && mtu - 3 > MIN_CHUNK
    ? Math.min(mtu, PREFERRED_MTU) - 3
    : MIN_CHUNK;

export const chunkBytes = (bytes: Uint8Array, size: number): Uint8Array[] => {
  const step = Math.max(1, Math.floor(size));
  const out: Uint8Array[] = [];
  for (let i = 0; i < bytes.length; i += step) out.push(bytes.subarray(i, i + step));
  return out;
};

export type BoardAck = { id: number; ok: boolean; error: string | null };

/** `{"type":"ack","id":…,"ok":…}` → BoardAck, anything else → null. */
export const parseAck = (line: string): BoardAck | null => {
  try {
    const value = JSON.parse(line);
    if (!value || value.type !== "ack" || typeof value.id !== "number") return null;
    return {
      id: value.id,
      ok: value.ok === true,
      error: typeof value.error === "string" ? value.error : null,
    };
  } catch {
    return null;
  }
};

// ─── Module state (not rendered) ─────────────────────────────────────────────

let reconnectTarget: BleDeviceRef | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempt = 0;
let connectionEpoch = 0;
/** OTA owns the connection (board rebooting) — no automatic reconnects. */
let reconnectPaused = false;
let scanAfterEnableUntil = 0;
let lastMessageId = 0;
/** Device id that has sent at least one ACK on the current connection. */
let ackSeenFor: string | null = null;
let writeChain: Promise<void> = Promise.resolve();
/** Partial board → phone line (data characteristic), until its "
". */
let notifyBuffer: { deviceId: string | null; bytes: Uint8Array } = { deviceId: null, bytes: new Uint8Array(0) };
const MAX_NOTIFY_LINE = 1024;

type AckOutcome =
  | { kind: "ack"; ok: boolean; error: string | null }
  | { kind: "timeout" }
  | { kind: "disconnected" };
type AckWaiter = { deviceId: string; settle: (outcome: AckOutcome) => void };
const ackWaiters = new Map<number, AckWaiter>();

/**
 * Whether the connected board is expected to ACK data messages.
 * firmwareStore registers the real resolver (it knows the board's firmware);
 * "legacy" = outdated / unreadable firmware that predates ACKs.
 */
export type AckSupport = "expected" | "legacy" | "unknown";
let ackSupportResolver: (deviceId: string) => AckSupport = () => "unknown";
export const setAckSupportResolver = (fn: (deviceId: string) => AckSupport) => {
  ackSupportResolver = fn;
};
const isLegacyBoard = (deviceId: string) => {
  if (ackSeenFor === deviceId) return false;
  try {
    return ackSupportResolver(deviceId) === "legacy";
  } catch {
    return false;
  }
};

const settleAcks = (outcome: AckOutcome, deviceId?: string) => {
  for (const [id, waiter] of [...ackWaiters]) {
    if (deviceId && waiter.deviceId !== deviceId) continue;
    ackWaiters.delete(id);
    waiter.settle(outcome);
  }
};

const nextMessageId = () => {
  lastMessageId = Math.max(Date.now(), lastMessageId + 1);
  return lastMessageId;
};

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

// ── persisted last box (MMKV) ──
const loadSavedTarget = (): BleDeviceRef | null => {
  try {
    const raw = storage.getString(LAST_DEVICE_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw);
    return value && typeof value.id === "string" && value.id
      ? { id: value.id, name: typeof value.name === "string" ? value.name : null }
      : null;
  } catch {
    return null;
  }
};
const saveTarget = (target: BleDeviceRef) => {
  try {
    storage.set(LAST_DEVICE_KEY, JSON.stringify({ id: target.id, name: deviceName(target) }));
  } catch (err) {
    console.warn("Could not remember the pillbox:", err);
  }
};
const clearSavedTarget = () => {
  try {
    storage.remove(LAST_DEVICE_KEY);
  } catch {}
};

/** Last box the app was connected to (persisted), for UI hints. */
export const getReconnectTarget = () => reconnectTarget;

function cancelReconnect() {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = null;
}

/** 1 s, 2 s, 4 s, … capped at RECONNECT_MAX_DELAY_MS. */
export const reconnectDelay = (attempt: number) =>
  Math.min(1_000 * 2 ** Math.min(attempt, 10), RECONNECT_MAX_DELAY_MS);

function updateReconnecting() {
  const state = useBluetoothStore.getState();
  const reconnecting =
    !!reconnectTarget &&
    !reconnectPaused &&
    !state.connectedDevice &&
    state.bluetoothEnabled === true &&
    AppState.currentState === "active";
  const name = reconnectTarget ? deviceName(reconnectTarget) : null;
  if (state.reconnecting !== reconnecting || state.reconnectName !== name) {
    useBluetoothStore.setState({ reconnecting, reconnectName: name });
  }
}

const hasConnectPermission = async () => {
  if (Platform.OS !== "android" || Number(Platform.Version) < 31) return true;
  if (typeof PermissionsAndroid?.check !== "function") return true;
  try {
    return await PermissionsAndroid.check(
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
    );
  } catch {
    return true;
  }
};

/**
 * Keeps trying while the app is in the foreground, Bluetooth is on and no
 * OTA owns the link. No attempt limit — paused in background / BT off and
 * resumed by AppState "active" / BT on.
 */
function scheduleReconnect() {
  updateReconnecting();
  const state = useBluetoothStore.getState();
  if (!reconnectTarget || reconnectPaused || reconnectTimer ||
      state.bluetoothEnabled !== true ||
      state.connectedDevice || state._connecting || AppState.currentState !== "active") return;
  const target = reconnectTarget;
  const delay = reconnectDelay(reconnectAttempt++);
  reconnectTimer = setTimeout(async () => {
    reconnectTimer = null;
    if (reconnectTarget?.id !== target.id || reconnectPaused) return;
    if (!(await hasConnectPermission())) {
      // Nothing to retry without the permission — AppState "active" resumes.
      console.warn("Bluetooth connect permission missing; automatic reconnect paused.");
      return;
    }
    const { connectToDevice } = useBluetoothStore.getState();
    let connected = await connectToDevice(target, { navigateOnSuccess: false, auto: true });
    if (!connected && reconnectAttempt % RECONNECT_SCAN_EVERY === 0 &&
        reconnectTarget?.id === target.id && !reconnectPaused) {
      // Direct connect by id can fail when the OS no longer knows the
      // peripheral (iOS cache, address not seen since boot) — look for it.
      const found = await scanForDevice(target.id, RECONNECT_SCAN_MS);
      if (found && reconnectTarget?.id === target.id && !reconnectPaused) {
        connected = await connectToDevice(found, { navigateOnSuccess: false, auto: true });
      }
    }
    if (!connected) scheduleReconnect();
  }, delay);
  if (reconnectAttempt > 5) {
    console.log(`Reconnect attempt ${reconnectAttempt} to ${target.id} in ${delay} ms`);
  }
}

/** Short scan for one specific box; resolves the Device or null. */
function scanForDevice(id: string, ms: number): Promise<Device | null> {
  const state = useBluetoothStore.getState();
  if (state.scanning || state.bluetoothEnabled !== true) return Promise.resolve(null);
  return new Promise((resolve) => {
    let done = false;
    const finish = (device: Device | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      // Don't kill a scan the user started meanwhile.
      if (!useBluetoothStore.getState().scanning) {
        try {
          manager.stopDeviceScan();
        } catch {}
      }
      resolve(device);
    };
    const timer = setTimeout(() => finish(null), ms);
    try {
      manager.startDeviceScan(null, null, (error, device) => {
        if (error) return finish(null);
        if (device?.id === id) finish(device);
      });
    } catch {
      finish(null);
    }
  });
}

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

export type ConnectOptions = {
  /** Navigate to the tabs after connecting (default true). */
  navigateOnSuccess?: boolean;
  /** Automatic reconnect: never interrupts another attempt, never alerts. */
  auto?: boolean;
};

type BluetoothState = {
  // ── State ──
  bluetoothEnabled: boolean | null;
  /** Bluetooth permission missing (State.Unauthorized / denied). */
  bluetoothUnauthorized: boolean;
  scanning: boolean;
  discoveredDevices: Device[];
  connectedDevice: Device | null;
  connectingId: string | null;
  /** A remembered box is not connected and the app keeps retrying it. */
  reconnecting: boolean;
  reconnectName: string | null;
  receivedMessages: ReceivedMessage[];
  error: string | null;

  // ── Discovered service/characteristic UUIDs (set after connect) ──
  _writeServiceUUID: string | null;
  _writeCharUUID: string | null;
  _notifyServiceUUID: string | null;
  _notifyCharUUID: string | null;
  /** Negotiated ATT MTU of the current connection. */
  _mtu: number | null;

  // ── Lifecycle ──
  /** Call once at app root (e.g. App.tsx) — registers BT on/off listeners */
  init: () => () => void;

  // ── Actions ──
  /**
   * Asks the OS to turn Bluetooth on. Resolves true only if it is already on;
   * the system dialog answers asynchronously (onStateChange reports it).
   */
  requestEnableBluetooth: () => Promise<boolean>;
  /** Requests the Bluetooth permissions (opens app settings if blocked). */
  requestBluetoothPermission: () => Promise<boolean>;
  startScan: () => Promise<void>;
  stopScan: () => Promise<void>;
  /** Resolves true on success. `navigateOnSuccess` defaults to true. */
  connectToDevice: (device: BleDeviceRef, options?: ConnectOptions) => Promise<boolean>;
  /** Next disconnect is intentional (e.g. board rebooting) — don't raise an error. */
  expectDisconnect: (expected?: boolean) => void;
  /** User disconnect: forgets the box (no automatic reconnect), cancels any connect in progress. */
  disconnectDevice: () => Promise<void>;
  /** Drops the link but keeps the box as reconnect target (OTA reboot). */
  dropConnection: () => Promise<void>;
  /** Cancels an in-progress connect attempt (optionally only for one device). */
  abortConnect: (deviceId?: string) => Promise<void>;
  /** Resolves true only once the board ACKs the message (see contract B). */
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

const androidPermissions = () =>
  Number(Platform.Version) >= 31
    ? [PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN, PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT]
    : [PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION];

const requestPermissions = async (): Promise<boolean> => {
  if (Platform.OS === "android") {
    const grants = await PermissionsAndroid.requestMultiple(androidPermissions());
    return Object.values(grants).every(
      (v) => v === PermissionsAndroid.RESULTS.GRANTED,
    );
  }
  return true;
};

const IOS_ENABLE_HINT =
  "Bluetooth is off. Open Control Center or Settings › Bluetooth, turn Bluetooth on, then come back to the app.";

const linkReset = {
  connectedDevice: null,
  _monitorSub: null,
  _disconnectSub: null,
  _writeServiceUUID: null,
  _writeCharUUID: null,
  _notifyServiceUUID: null,
  _notifyCharUUID: null,
  _mtu: null,
} as const;

// ─── Store ────────────────────────────────────────────────────────────────────

export const useBluetoothStore = create<BluetoothState>((set, get) => {
  /** Removes the link's subscriptions, fails pending ACK waits and clears link state. */
  const teardownLink = () => {
    const { _monitorSub, _disconnectSub, connectedDevice } = get();
    _monitorSub?.remove();
    _disconnectSub?.remove();
    settleAcks({ kind: "disconnected" }, connectedDevice?.id);
    ackSeenFor = null;
    notifyBuffer = { deviceId: null, bytes: new Uint8Array(0) };
    set({ ...linkReset });
  };

  /** Superseded attempt: drop its native link unless someone else wants that box now. */
  const releaseIfUnwanted = async (deviceId: string) => {
    const { connectingId, connectedDevice } = get();
    if (connectingId === deviceId || connectedDevice?.id === deviceId) return;
    try {
      await manager.cancelDeviceConnection(deviceId);
    } catch {}
  };

  /**
   * Board → phone notifications. A line ends with "\n"; a notification can
   * carry part of a line (an ACK is longer than 20 bytes at MTU 23), so bytes
   * are buffered until the newline. A notification without newline that is
   * complete JSON on its own (older boards) is handled immediately.
   */
  const handleNotification = (deviceId: string, value: string) => {
    let bytes: Uint8Array;
    try {
      bytes = base64ToBytes(value);
    } catch {
      return;
    }
    const pending = notifyBuffer.deviceId === deviceId ? notifyBuffer.bytes : new Uint8Array(0);
    const all = new Uint8Array(pending.length + bytes.length);
    all.set(pending);
    all.set(bytes, pending.length);
    const lastNewline = all.lastIndexOf(0x0a);
    let complete: Uint8Array;
    if (lastNewline >= 0) {
      complete = all.subarray(0, lastNewline);
      notifyBuffer = { deviceId, bytes: all.slice(lastNewline + 1) };
    } else {
      const text = utf8Decode(all).trim();
      let parses = false;
      try {
        JSON.parse(text);
        parses = true;
      } catch {}
      if (!parses && text.startsWith("{") && all.length < MAX_NOTIFY_LINE) {
        notifyBuffer = { deviceId, bytes: all }; // wait for the rest of the line
        return;
      }
      complete = all;
      notifyBuffer = { deviceId, bytes: new Uint8Array(0) };
    }
    const text = utf8Decode(complete);
    const other: string[] = [];
    for (const line of text.split("\n")) {
      const ack = line.trim() ? parseAck(line.trim()) : null;
      if (!ack) {
        if (line.trim()) other.push(line);
        continue;
      }
      ackSeenFor = deviceId;
      const waiter = ackWaiters.get(ack.id);
      if (waiter && waiter.deviceId === deviceId) {
        ackWaiters.delete(ack.id);
        waiter.settle({ kind: "ack", ok: ack.ok, error: ack.error });
      }
    }
    if (!other.length) return;
    const message: ReceivedMessage = {
      id: `${Date.now()}-${Math.random()}`,
      deviceId,
      data: other.join("\n"),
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
  };

  /**
   * Frames, chunks and writes one message, then waits for the board's ACK.
   * `reportError: false` keeps failures out of the global error (no alert).
   */
  const sendMessage = async (
    payload: BlePayload,
    reportError: boolean,
  ): Promise<{ ok: boolean; error: string | null }> => {
    const fail = (error: string) => {
      if (reportError) set({ error });
      return { ok: false, error };
    };
    const {
      connectedDevice, _writeServiceUUID, _writeCharUUID, _mtu,
    } = get();
    if (!connectedDevice || !_writeServiceUUID || !_writeCharUUID) {
      return fail("No device connected or no writable characteristic.");
    }
    const deviceId = connectedDevice.id;
    const epoch = connectionEpoch;
    const message: BleMessage = { timestamp: nextMessageId(), data: payload };
    const id = message.timestamp;

    let chunks: Uint8Array[];
    try {
      chunks = chunkBytes(frameMessage(message), chunkSizeForMtu(_mtu ?? connectedDevice.mtu));
    } catch (err: any) {
      return fail(err?.message ?? "Could not encode the message.");
    }

    // Register the ACK waiter before writing so a fast ACK is never missed.
    let settle!: (outcome: AckOutcome) => void;
    const outcome = new Promise<AckOutcome>((resolve) => {
      settle = resolve;
    });
    const deadline = setTimeout(() => {
      ackWaiters.delete(id);
      settle({ kind: "timeout" });
    }, ACK_TIMEOUT_MS);
    ackWaiters.set(id, { deviceId, settle });

    // Serialize writes: two messages must never interleave their chunks.
    const writes = writeChain.then(async () => {
      for (const chunk of chunks) {
        if (epoch !== connectionEpoch) throw new Error("The pillbox disconnected while sending.");
        await manager.writeCharacteristicWithResponseForDevice(
          deviceId,
          _writeServiceUUID,
          _writeCharUUID,
          bytesToBase64(chunk),
        );
      }
    });
    writeChain = writes.catch(() => {});

    let legacyTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      try {
        await writes;
      } catch (err: any) {
        ackWaiters.delete(id);
        return fail(err?.message ?? "Failed to send data");
      }

      const legacy = isLegacyBoard(deviceId);
      if (legacy) {
        // Old firmware never ACKs: give a new board a moment, then accept the write.
        legacyTimer = setTimeout(() => {
          if (ackWaiters.get(id)?.settle === settle) ackWaiters.delete(id);
          settle({ kind: "timeout" });
        }, LEGACY_ACK_WAIT_MS);
      }

      const result = await outcome;
      if (result.kind === "ack") {
        return result.ok
          ? { ok: true, error: null }
          : fail(`The pillbox rejected the data${result.error ? `: ${result.error}` : "."}`);
      }
      if (result.kind === "disconnected") {
        return fail("The pillbox disconnected before confirming the data.");
      }
      if (isLegacyBoard(deviceId)) {
        console.warn(
          `No ACK for message ${id}: pillbox firmware predates ACKs — accepting the write acknowledgement.`,
        );
        return { ok: true, error: null };
      }
      return fail("The pillbox didn't confirm it received the data. Keep the phone close and try again.");
    } finally {
      clearTimeout(deadline);
      if (legacyTimer) clearTimeout(legacyTimer);
      if (ackWaiters.get(id)?.settle === settle) ackWaiters.delete(id);
    }
  };

  /** Clock sync after connect: silent (no global alert), one retry. */
  const syncBoardTime = async (epoch: number) => {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) await sleep(TIME_SYNC_RETRY_MS);
      if (epoch !== connectionEpoch) return;
      const now = Date.now();
      const result = await sendMessage(
        {
          type: BLE_DATA_TYPE.EVENT,
          message: {
            name: BLE_EVENT_TYPE.SETTING_TIME,
            time: now,
            timezoneOffsetMinutes: -new Date().getTimezoneOffset(),
          },
        },
        false,
      );
      if (result.ok) return;
      console.warn(`Setting the pillbox clock failed (attempt ${attempt + 1}):`, result.error);
    }
  };

  const onUnexpectedDisconnect = (device: BleDeviceRef) => {
    const expected = get()._expectDisconnect;
    teardownLink();
    // A drop of the remembered box (board reset, out of range) is handled by
    // the automatic reconnect, which Home / Settings show as "Reconnecting…".
    // A blocking "disconnected" alert would only stay on screen after the box
    // is back. Errors of something the user did (connect, save) still show.
    const autoReconnects = !!reconnectTarget && reconnectTarget.id === device.id && !reconnectPaused;
    set({
      _expectDisconnect: false,
      ...(expected || autoReconnects
        ? {}
        : { error: `Device "${deviceName(device) ?? device.id}" disconnected.` }),
    });
    if (!expected) {
      reconnectAttempt = 0;
      scheduleReconnect();
    } else {
      updateReconnecting();
    }
  };

  return {
    // ── Initial state ──
    bluetoothEnabled: null,
    bluetoothUnauthorized: false,
    scanning: false,
    discoveredDevices: [],
    connectedDevice: null,
    connectingId: null,
    reconnecting: false,
    reconnectName: null,
    receivedMessages: [],
    error: null,
    _writeServiceUUID: null,
    _writeCharUUID: null,
    _notifyServiceUUID: null,
    _notifyCharUUID: null,
    _mtu: null,
    _connecting: false,
    _expectDisconnect: false,
    _monitorSub: null,
    _disconnectSub: null,
    _scanTimer: null,

    // ── init: call ONCE at app root ──────────────────────────────────────────
    init: () => {
      // Auto-reconnect to the last box on app start (by id).
      if (!reconnectTarget) reconnectTarget = loadSavedTarget();
      reconnectAttempt = 0;

      const stateSub = manager.onStateChange((state) => {
        const powered = state === State.PoweredOn;
        const unauthorized = state === State.Unauthorized;
        set({
          bluetoothEnabled: powered
            ? true
            : state === State.PoweredOff
              ? false
              : null,
          bluetoothUnauthorized: unauthorized,
        });

        if (!powered) {
          connectionEpoch++;
          cancelReconnect();
          const { _scanTimer } = get();
          if (_scanTimer) clearTimeout(_scanTimer);
          teardownLink();
          try {
            manager.stopDeviceScan();
          } catch {}
          set({
            scanning: false,
            discoveredDevices: [],
            _scanTimer: null,
            _connecting: false,
            connectingId: null,
          });
          updateReconnecting();
        } else {
          reconnectAttempt = 0;
          scheduleReconnect();
          if (Date.now() < scanAfterEnableUntil) {
            scanAfterEnableUntil = 0;
            void get().startScan();
          }
        }
      }, true); // `true` = emit current state immediately

      const appStateSub = AppState.addEventListener("change", (state) => {
        if (state !== "active") {
          cancelReconnect();
          updateReconnecting();
          return;
        }
        reconnectAttempt = 0;
        const current = get().connectedDevice;
        const epoch = connectionEpoch;
        if (!current) { scheduleReconnect(); return; }
        void manager.isDeviceConnected(current.id).then((connected) => {
          if (epoch !== connectionEpoch || connected || get().connectedDevice?.id !== current.id) return;
          teardownLink();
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
        settleAcks({ kind: "disconnected" });
      };
    },

    // ── requestEnableBluetooth ───────────────────────────────────────────────
    requestEnableBluetooth: async () => {
      try {
        const current = await manager.state();
        if (current === State.PoweredOn) {
          set({ bluetoothEnabled: true, bluetoothUnauthorized: false });
          return true;
        }
        if (current === State.Unauthorized) {
          return get().requestBluetoothPermission();
        }
      } catch {}

      if (Platform.OS === "android") {
        // ble-plx's enable() hands Android 12+ an Application context and does
        // nothing — send the system "turn Bluetooth on" intent ourselves.
        if (!(await requestPermissions())) {
          set({
            bluetoothUnauthorized: true,
            error: "Allow the Nearby devices (Bluetooth) permission so the app can reach the pillbox.",
          });
          return false;
        }
        try {
          await Linking.sendIntent("android.bluetooth.adapter.action.REQUEST_ENABLE");
        } catch (err) {
          console.warn("Bluetooth enable request failed, opening settings:", err);
          try {
            await Linking.sendIntent("android.settings.BLUETOOTH_SETTINGS");
          } catch {
            try {
              await Linking.openSettings();
            } catch {}
          }
        }
        return false;
      }

      // iOS cannot switch Bluetooth on for the user.
      set({ error: IOS_ENABLE_HINT });
      return false;
    },

    // ── requestBluetoothPermission ───────────────────────────────────────────
    requestBluetoothPermission: async () => {
      if (Platform.OS !== "android") {
        try {
          await Linking.openSettings();
        } catch {}
        return false;
      }
      const grants = await PermissionsAndroid.requestMultiple(androidPermissions());
      const values = Object.values(grants);
      const granted = values.every((v) => v === PermissionsAndroid.RESULTS.GRANTED);
      if (granted) {
        set({ bluetoothUnauthorized: false });
        try {
          const current = await manager.state();
          set({
            bluetoothEnabled: current === State.PoweredOn ? true : current === State.PoweredOff ? false : null,
          });
          if (current === State.PoweredOn) {
            reconnectAttempt = 0;
            scheduleReconnect();
          }
        } catch {}
        return true;
      }
      if (values.includes(PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN)) {
        try {
          await Linking.openSettings();
        } catch {}
      }
      set({ bluetoothUnauthorized: true });
      return false;
    },

    // ── startScan ────────────────────────────────────────────────────────────
    startScan: async () => {
      const hasPermission = await requestPermissions();
      if (!hasPermission) {
        set({ bluetoothUnauthorized: true, error: "Bluetooth permissions are required." });
        return;
      }

      let isEnabled = get().bluetoothEnabled === true;
      if (!isEnabled) {
        try {
          isEnabled = (await manager.state()) === State.PoweredOn;
        } catch {}
      }
      if (!isEnabled) {
        // Don't wait on the system dialog: scan once onStateChange says it's on.
        scanAfterEnableUntil = Date.now() + SCAN_AFTER_ENABLE_WINDOW_MS;
        void get().requestEnableBluetooth();
        return;
      }
      if (get().scanning) return;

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
      const auto = options?.auto === true;

      const current = get();
      if (current._connecting) {
        // Automatic retries never interrupt anything; the same box is already on its way.
        if (auto || current.connectingId === device.id) return false;
        // The user picked another box: supersede the attempt in flight. It
        // sees the new epoch and releases its own native connection; cancel
        // the pending native connect now so it can't linger for 15 s.
        connectionEpoch++;
        const superseded = current.connectingId;
        set({ connectingId: device.id });
        if (superseded) void manager.cancelDeviceConnection(superseded).catch(() => {});
      }
      // Choosing a different box means the old one is no longer wanted.
      if (!auto && reconnectTarget && reconnectTarget.id !== device.id) {
        reconnectTarget = null;
      }
      cancelReconnect();
      let epoch = connectionEpoch;
      set({ _connecting: true, _expectDisconnect: false });
      const localSubs: Subscription[] = [];
      const stale = () => epoch !== connectionEpoch;

      try {
        const { scanning, stopScan, connectedDevice } = get();

        // Check if already connected — both store-level and BLE-level
        if (connectedDevice?.id === device.id) {
          const isConnected = await manager.isDeviceConnected(device.id);
          if (stale()) return false;
          if (isConnected) {
            set({ connectingId: null });
            return true;
          }
        }

        epoch = ++connectionEpoch;

        if (scanning) await stopScan();

        // Switching boxes (or a dead link): forget the previous link first.
        teardownLink();
        set({ error: null, connectingId: device.id });

        if (connectedDevice) {
          try {
            await manager.cancelDeviceConnection(connectedDevice.id);
          } catch {}
        }
        if (stale()) return false;

        const native = await withTimeout(
          manager.connectToDevice(device.id, { timeout: CONNECT_TIMEOUT_MS }),
          CONNECT_TIMEOUT_MS + 2_000,
          "Connection timed out.",
        );
        if (stale()) {
          await releaseIfUnwanted(device.id);
          return false;
        }

        // Listen for disconnects right away — a drop during discovery must not
        // leave us believing the link is up.
        let lost = false;
        let ready = false;
        let disconnectSub: Subscription | null = null;
        disconnectSub = manager.onDeviceDisconnected(device.id, () => {
          disconnectSub?.remove();
          if (epoch !== connectionEpoch) return;
          if (!ready) {
            lost = true;
            return;
          }
          onUnexpectedDisconnect(device);
        });
        localSubs.push(disconnectSub);
        set({ _disconnectSub: disconnectSub });

        const discovered = await withTimeout(
          native.discoverAllServicesAndCharacteristics(),
          SETUP_STEP_TIMEOUT_MS,
          "The pillbox did not answer service discovery.",
        );
        if (stale()) {
          localSubs.forEach((s) => s.remove());
          await releaseIfUnwanted(device.id);
          return false;
        }

        // Default MTU (23) truncates the board's OTA INFO reply (~200 bytes),
        // which made the firmware check / post-update confirm fail. Ask for a
        // large MTU on every connection (iOS negotiates automatically).
        let mtu: number | null = discovered.mtu ?? native.mtu ?? null;
        if (Platform.OS === "android") {
          try {
            const updated = await withTimeout(
              manager.requestMTUForDevice(device.id, PREFERRED_MTU),
              SETUP_STEP_TIMEOUT_MS,
              "MTU request timed out.",
            );
            mtu = updated?.mtu ?? mtu;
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

        for (const svc of services) {
          if (svc.uuid.toLowerCase() !== BLE_SERVICE_UUID) continue;
          const chars = await discovered.characteristicsForService(svc.uuid);
          for (const c of chars) {
            // OTA characteristic is handled by firmwareStore
            if (!isDataChar(c.uuid)) continue;
            if (c.isWritableWithResponse || c.isWritableWithoutResponse) {
              writeServiceUUID = svc.uuid;
              writeUUID = c.uuid;
            }
            if (c.isNotifiable) {
              notifyServiceUUID = svc.uuid;
              notifyUUID = c.uuid;
            }
          }
          if (writeUUID) break;
        }

        if (!writeServiceUUID || !writeUUID || !notifyServiceUUID || !notifyUUID) {
          throw new Error("This device does not expose the PillAlert data service. Reconnect to the correct box.");
        }
        if (stale()) {
          localSubs.forEach((s) => s.remove());
          await releaseIfUnwanted(device.id);
          return false;
        }

        // Notifications BEFORE the first message: the board ACKs on this
        // characteristic and the clock sync below must see its ACK.
        ackSeenFor = null;
        const monitorSub = discovered.monitorCharacteristicForService(
          notifyServiceUUID,
          notifyUUID,
          (err, characteristic) => {
            if (epoch !== connectionEpoch || err || !characteristic?.value) return;
            handleNotification(device.id, characteristic.value);
          },
        );
        localSubs.push(monitorSub);
        set({ _monitorSub: monitorSub });

        // The link may have died during setup without an error surfacing.
        const stillConnected = !lost && (await manager.isDeviceConnected(device.id));
        if (stale()) {
          localSubs.forEach((s) => s.remove());
          await releaseIfUnwanted(device.id);
          return false;
        }
        if (!stillConnected || lost) {
          throw new Error("The pillbox disconnected while connecting.");
        }

        ready = true;
        set({
          connectedDevice: discovered,
          _mtu: mtu,
          _writeServiceUUID: writeServiceUUID,
          _writeCharUUID: writeUUID,
          _notifyServiceUUID: notifyServiceUUID,
          _notifyCharUUID: notifyUUID,
          connectingId: null,
        });

        // Only a successful connect makes this the box to reconnect to.
        reconnectTarget = {
          id: device.id,
          name: deviceName(discovered) ?? deviceName(device),
        };
        saveTarget(reconnectTarget);
        reconnectAttempt = 0;
        updateReconnecting();

        void syncBoardTime(epoch);

        if (navigateOnSuccess) navigate("Tabs");
        return true;
      } catch (err: any) {
        if (stale()) {
          localSubs.forEach((s) => s.remove());
          await releaseIfUnwanted(device.id);
          return false;
        }
        teardownLink();
        try { await manager.cancelDeviceConnection(device.id); } catch {}
        set({
          ...(navigateOnSuccess && !auto
            ? { error: err?.message ?? "Connection failed" }
            : {}),
          connectingId: null,
        });
        if (auto) console.warn(`Automatic reconnect to ${device.id} failed:`, err?.message ?? err);
        return false;
      } finally {
        if (epoch === connectionEpoch) {
          set({ _connecting: false });
          // Automatic attempts reschedule from the reconnect timer.
          if (!auto && !get().connectedDevice) scheduleReconnect();
          else updateReconnecting();
        }
      }
    },

    // ── expectDisconnect ─────────────────────────────────────────────────────
    expectDisconnect: (expected = true) => {
      reconnectPaused = expected;
      if (expected) cancelReconnect();
      set({ _expectDisconnect: expected });
      if (!expected) {
        reconnectAttempt = 0;
        scheduleReconnect();
      } else {
        updateReconnecting();
      }
    },

    // ── disconnectDevice ─────────────────────────────────────────────────────
    disconnectDevice: async () => {
      connectionEpoch++;
      reconnectTarget = null;
      clearSavedTarget();
      reconnectPaused = false;
      cancelReconnect();
      const { connectedDevice, connectingId } = get();
      teardownLink();
      set({ _connecting: false, connectingId: null });
      updateReconnecting();

      const ids = new Set<string>();
      if (connectedDevice) ids.add(connectedDevice.id);
      if (connectingId) ids.add(connectingId);
      for (const id of ids) {
        try {
          await manager.cancelDeviceConnection(id);
        } catch {}
      }
    },

    // ── dropConnection (OTA reboot) ──────────────────────────────────────────
    dropConnection: async () => {
      connectionEpoch++;
      cancelReconnect();
      const { connectedDevice, connectingId } = get();
      teardownLink();
      set({ _connecting: false, connectingId: null });
      const ids = new Set<string>();
      if (connectedDevice) ids.add(connectedDevice.id);
      if (connectingId) ids.add(connectingId);
      for (const id of ids) {
        try {
          await manager.cancelDeviceConnection(id);
        } catch {}
      }
      scheduleReconnect(); // no-op while an OTA owns the link
    },

    // ── abortConnect ─────────────────────────────────────────────────────────
    abortConnect: async (deviceId) => {
      const { _connecting, connectingId } = get();
      if (!_connecting || (deviceId && connectingId && connectingId !== deviceId)) return;
      connectionEpoch++;
      set({ _connecting: false, connectingId: null });
      if (connectingId) {
        try {
          await manager.cancelDeviceConnection(connectingId);
        } catch {}
      }
      updateReconnecting();
    },

    // ── sendPayload ──────────────────────────────────────────────────────────
    sendPayload: async (payload: BlePayload) => (await sendMessage(payload, true)).ok,

    // ── clearMessages ────────────────────────────────────────────────────────
    clearMessages: () => set({ receivedMessages: [] }),

    // ── clearError ───────────────────────────────────────────────────────────
    clearError: () => set({ error: null }),
  };
});
