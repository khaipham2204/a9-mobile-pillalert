import { FIRMWARE_BUNDLE, FirmwareFile } from "@/constants/firmwareBundle";
import {
  AckSupport,
  base64ToBytes,
  BLE_OTA_CHAR_UUID,
  BLE_SERVICE_UUID,
  bytesToBase64,
  manager,
  setAckSupportResolver,
  useBluetoothStore,
  utf8Decode,
  utf8Encode,
} from "@/store/bluetoothStore";
import { Platform } from "react-native";
import { Device, Subscription } from "react-native-ble-plx";
import { create } from "zustand";

// OTA protocol — must match firmware/ota.py
const OP_BEGIN = 0x01;
const OP_FILE = 0x02;
const OP_DATA = 0x03;
const OP_END = 0x04;
const OP_COMMIT = 0x05;
const OP_ABORT = 0x06;
const OP_INFO = 0x07;
const STATUS_OK = 0;

const PREFERRED_MTU = 247;
const DATA_HEADER_SIZE = 5; // op + u32 offset
const ATT_HEADER_SIZE = 3;
const COMMAND_TIMEOUT_MS = 5_000;
const DATA_RETRIES = 3;
const REBOOT_WAIT_MS = 3_000;
const RECONNECT_TIMEOUT_MS = 45_000;
const RECONNECT_RETRY_MS = 2_000;
// The board confirms a trial version when it receives INFO after ~5 s uptime
const CONFIRM_TIMEOUT_MS = 90_000;
const CONFIRM_POLL_MS = 2_000;
const CHECK_RETRIES = 3;
const CHECK_INITIAL_DELAY_MS = 1_000;
const CHECK_RETRY_DELAY_MS = 2_000;
const INFO_NOTIFY_TIMEOUT_MS = 2_000;
const JSON_ARRAY_START = 0x5b; // '['

// ─── Types ────────────────────────────────────────────────────────────────────

export type FirmwareStatus =
  | "idle"
  | "checking"
  | "uploading"
  | "rebooting"
  | "verifying"
  | "done"
  | "error";

export type BoardFirmwareInfo = {
  version: string | null;
  /** Monotonic build number; null on boards whose firmware predates it. */
  build?: number | null;
  state: "ok" | "trial" | "rolled_back" | null;
  failed_version?: string | null;
  reason?: string | null;
  last_error?: string | null;
  crcs?: Record<string, number>;
};

export type StartUpdateOptions = {
  /** Skip INFO/CRC diff and send every bundle file (board INFO unreadable). */
  reinstall?: boolean;
};

type FirmwareState = {
  status: FirmwareStatus;
  /** 0..1 */
  progress: number;
  currentFile: string | null;
  message: string | null;
  error: string | null;
  boardInfo: BoardFirmwareInfo | null;
  /** Device the board info / check result below belongs to. */
  boardDeviceId: string | null;
  bundleVersion: string;
  bundleBuild: number | null;
  /** true = the bundle should be installed; null = unknown / not connected */
  updateAvailable: boolean | null;
  /** true = the board runs a newer build than this app (never downgraded) */
  boardNewer: boolean;
  /** true = connected but the board's firmware could not be read (offer reinstall) */
  checkFailed: boolean;
  /** true after an update failed because the board's INFO could not be read */
  reinstallSuggested: boolean;
  /** true while checkForUpdate is talking to the board */
  checking: boolean;

  /** Compares the connected board's firmware with the bundle (no-op while updating). */
  checkForUpdate: () => Promise<void>;
  startUpdate: (options?: StartUpdateOptions) => Promise<void>;
  cancelUpdate: () => void;
  reset: () => void;
};

// ─── Byte helpers ─────────────────────────────────────────────────────────────

const bytesToText = (bytes: Uint8Array) => utf8Decode(bytes);

const packet = (op: number, payload?: Uint8Array) => {
  const out = new Uint8Array(1 + (payload?.length ?? 0));
  out[0] = op;
  if (payload) out.set(payload, 1);
  return out;
};

const jsonPacket = (op: number, value: unknown) =>
  packet(op, utf8Encode(JSON.stringify(value)));

const dataPacket = (offset: number, chunk: Uint8Array) => {
  const out = new Uint8Array(DATA_HEADER_SIZE + chunk.length);
  out[0] = OP_DATA;
  new DataView(out.buffer).setUint32(1, offset, true);
  out.set(chunk, DATA_HEADER_SIZE);
  return out;
};

const readU32 = (bytes: Uint8Array, at: number) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(at, true);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

class CancelledError extends Error {
  constructor() {
    super("Update cancelled");
  }
}

/** Errors that should stop the update immediately (no retry). */
class FatalError extends Error {}

/** The board's INFO could not be read — a full reinstall may still work. */
class InfoUnreadableError extends Error {}

/** Response filter: false = not the reply we are waiting for (stale / duplicate), keep waiting. */
type ResponseFilter = (bytes: Uint8Array) => boolean;

/**
 * Accepts an INFO reply only if its CRC names are a subset of the names asked
 * for — a late reply to a previous query must not be taken as this one.
 * Unparseable / error replies are accepted so the caller can fail or fall back.
 */
export const infoReplyMatches = (bytes: Uint8Array, names: string[]) => {
  if (bytes.length < 2 || bytes[0] !== OP_INFO || bytes[1] !== STATUS_OK) return true;
  let value: any;
  try {
    value = JSON.parse(bytesToText(bytes.subarray(2)));
  } catch {
    return true; // truncated: handled by the read fallback / caller
  }
  const crcs = value?.crcs;
  if (!crcs || typeof crcs !== "object" || Array.isArray(crcs)) return true;
  return Object.keys(crcs).every((name) => names.includes(name));
};

/**
 * A DATA ack is for the current chunk only if it moves past `offset` and not
 * beyond what was sent (`end` = offset + chunk length). Duplicate / late acks
 * (e.g. for an earlier chunk, or the previous file) are ignored.
 */
export const dataAckMatches = (bytes: Uint8Array, offset: number, end: number) => {
  if (bytes.length < 2 || bytes[0] !== OP_DATA || bytes[1] !== STATUS_OK) return true;
  if (bytes.length < 6) return true; // malformed — let the caller reject it
  const next = readU32(bytes, 2);
  return next > offset && next <= end;
};

// ─── Update decision (issue 21) ──────────────────────────────────────────────

export type UpdateDecision = {
  /** Bundle content differs from the board's files. */
  differs: boolean;
  /** Offer installing the bundle. */
  updateAvailable: boolean;
  /** Board runs a newer build than this app — never downgrade it. */
  boardNewer: boolean;
};

type BundleLike = { build?: number | null; files: { name: string; crc: number }[] };

const asBuild = (value: unknown) =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;

/**
 * - Same files → nothing to do, whatever the build numbers say.
 * - Both builds known → update only if the bundle build is higher; a higher
 *   board build means another phone installed newer firmware (no downgrade).
 *   Equal builds with different files = interrupted/partial install → repair.
 * - Board build missing (old firmware) → fall back to the CRC-difference rule.
 */
export const decideUpdate = (
  info: BoardFirmwareInfo,
  bundle: BundleLike = FIRMWARE_BUNDLE,
): UpdateDecision => {
  const differs = bundle.files.some((f) => info.crcs?.[f.name] !== f.crc);
  if (!differs) return { differs, updateAvailable: false, boardNewer: false };
  const boardBuild = asBuild(info.build);
  const bundleBuild = asBuild(bundle.build);
  if (boardBuild === null || bundleBuild === null) {
    return { differs, updateAvailable: true, boardNewer: false };
  }
  if (boardBuild > bundleBuild) return { differs, updateAvailable: false, boardNewer: true };
  return { differs, updateAvailable: true, boardNewer: false };
};

// ─── OTA channel ─────────────────────────────────────────────────────────────

/** Request/response over the OTA characteristic (write + wait for notify). */
export class OtaChannel {
  private sub: Subscription | null = null;
  private pending: {
    op: number;
    accept?: ResponseFilter;
    resolve: (value: Uint8Array) => void;
    reject: (err: Error) => void;
  } | null = null;

  constructor(private deviceId: string) {}

  open() {
    this.sub = manager.monitorCharacteristicForDevice(
      this.deviceId,
      BLE_SERVICE_UUID,
      BLE_OTA_CHAR_UUID,
      (err, characteristic) => {
        if (err) {
          this.pending?.reject(new Error(err.message ?? "OTA channel error"));
          this.pending = null;
          return;
        }
        if (!characteristic?.value || !this.pending) return;
        const bytes = base64ToBytes(characteristic.value);
        // Ignore stale responses (e.g. late reply to a timed-out command)
        if (bytes[0] !== this.pending.op) return;
        if (this.pending.accept && !this.pending.accept(bytes)) return;
        this.pending.resolve(bytes);
        this.pending = null;
      },
    );
  }

  close() {
    this.sub?.remove();
    this.sub = null;
    this.pending?.reject(new Error("OTA channel closed"));
    this.pending = null;
  }

  /**
   * Sends a packet and resolves with the response payload (after op+status).
   * `readFull` re-reads the characteristic for responses longer than the MTU.
   * `accept` skips notifications that are not the reply to this request.
   */
  async send(data: Uint8Array, readFull = false, accept?: ResponseFilter): Promise<Uint8Array> {
    const op = data[0];

    // INFO is idempotent and its request is easy to tell apart from the reply
    // (request byte 1 is the JSON '[' — reply byte 1 is a status code), so if
    // the notify is missed (e.g. notifications not enabled yet right after
    // subscribing) fall back to reading the reply from the characteristic.
    if (op === OP_INFO) {
      let failure: unknown;
      try {
        const payload = await this.sendOnce(data, false, INFO_NOTIFY_TIMEOUT_MS, accept);
        // A complete notification needs no ATT long read. Some Pico stacks
        // reject that read even though the INFO notification was valid.
        if (readFull) JSON.parse(bytesToText(payload));
        return payload;
      } catch (err) {
        failure = err;
      }
      try {
        const c = await manager.readCharacteristicForDevice(
          this.deviceId,
          BLE_SERVICE_UUID,
          BLE_OTA_CHAR_UUID,
        );
        const bytes = c.value ? base64ToBytes(c.value) : null;
        if (!bytes || bytes.length < 2 || bytes[0] !== OP_INFO || bytes[1] === JSON_ARRAY_START) {
          throw failure;
        }
        if (accept && !accept(bytes)) throw failure; // stale reply to another query
        if (bytes[1] !== STATUS_OK) {
          throw new Error(bytesToText(bytes.subarray(2)) || "Board rejected update");
        }
        const payload = bytes.subarray(2);
        if (readFull) JSON.parse(bytesToText(payload));
        return payload;
      } catch {
        throw failure;
      }
    }

    return this.sendOnce(data, readFull, COMMAND_TIMEOUT_MS, accept);
  }

  private async sendOnce(
    data: Uint8Array,
    readFull: boolean,
    timeoutMs: number,
    accept?: ResponseFilter,
  ): Promise<Uint8Array> {
    const op = data[0];

    const response = new Promise<Uint8Array>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending?.op === op) this.pending = null;
        reject(new Error(`OTA timeout (op ${op})`));
      }, timeoutMs);
      this.pending = {
        op,
        accept,
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      };
    });

    // A failed GATT write must also settle its waiter; otherwise the timer
    // creates an unhandled rejection after the caller has already caught it.
    void response.catch(() => {});

    try {
      await manager.writeCharacteristicWithResponseForDevice(
        this.deviceId,
        BLE_SERVICE_UUID,
        BLE_OTA_CHAR_UUID,
        bytesToBase64(data),
      );
    } catch (err) {
      this.pending?.reject(err instanceof Error ? err : new Error("OTA write failed"));
      this.pending = null;
      throw err;
    }

    let bytes = await response;

    if (readFull) {
      const c = await manager.readCharacteristicForDevice(
        this.deviceId,
        BLE_SERVICE_UUID,
        BLE_OTA_CHAR_UUID,
      );
      if (c.value) bytes = base64ToBytes(c.value);
    }

    if (bytes.length < 2 || bytes[0] !== op) {
      throw new Error("Invalid OTA response. Reconnect and check the board firmware.");
    }
    if (bytes[1] !== STATUS_OK) {
      throw new Error(bytesToText(bytes.subarray(2)) || "Board rejected update");
    }
    return bytes.subarray(2);
  }

  async info(fileNames: string[]): Promise<BoardFirmwareInfo> {
    // Query one CRC at a time. A combined JSON response for every file can
    // exceed MTU 247 and force an unsupported ATT long read on older boards.
    const queries = fileNames.length ? fileNames.map((name) => [name]) : [[]];
    let result: BoardFirmwareInfo | null = null;
    const combinedCrcs: Record<string, number> = {};
    for (const names of queries) {
      const res = await this.send(
        jsonPacket(OP_INFO, names),
        true,
        (bytes) => infoReplyMatches(bytes, names),
      );
      const value = JSON.parse(bytesToText(res));
      if (!value || typeof value.version !== "string" ||
          !["ok", "trial", "rolled_back"].includes(value.state) ||
          !value.crcs || typeof value.crcs !== "object" || Array.isArray(value.crcs)) {
        throw new Error("Invalid board firmware information. Reconnect before updating.");
      }
      const build = asBuild(value.build);
      // trial → ok between queries is the board confirming the same version
      // (it confirms on an INFO request), not a firmware change.
      const confirmedMeanwhile = result?.state === "trial" && value.state === "ok";
      if (result && (value.version !== result.version ||
          (value.state !== result.state && !confirmedMeanwhile) ||
          build !== (result.build ?? null))) {
        throw new Error("Board firmware changed during the check. Check again before updating.");
      }
      const crcs: Record<string, number> = {};
      for (const name of Object.keys(value.crcs)) {
        if (!names.includes(name)) {
          throw new Error("Board answered a different firmware query. Check again.");
        }
        const crc = value.crcs[name];
        if (!Number.isInteger(crc) || crc < 0 || crc > 0xffffffff) {
          throw new Error("Invalid firmware CRC received from the board.");
        }
        crcs[name] = crc;
      }
      Object.assign(combinedCrcs, crcs);
      result = { ...value, build, crcs: combinedCrcs };
    }
    return result!;
  }
}

// ─── Store ────────────────────────────────────────────────────────────────────

let cancelRequested = false;
/** Bumped by every check / update; a check whose generation is stale drops its result. */
let checkGeneration = 0;
/** Single-flight check, keyed by device: a new box gets its own check. */
let checkInFlight: { deviceId: string | null; promise: Promise<void> } | null = null;

const bt = () => useBluetoothStore.getState();

const negotiateMtu = async (device: Device) => {
  if (Platform.OS === "android") {
    try {
      const updated = await manager.requestMTUForDevice(
        device.id,
        PREFERRED_MTU,
      );
      return updated.mtu;
    } catch {
      return device.mtu;
    }
  }
  // iOS negotiates MTU automatically
  return device.mtu;
};

const RACE_TIMEOUT = Symbol("timeout");

/**
 * Reconnects to `device` before `deadline`. Each connect attempt is raced
 * against the remaining time and aborted when it would overrun it.
 */
const waitForReconnect = async (
  device: Device,
  { deadline = Date.now() + RECONNECT_TIMEOUT_MS, initialWaitMs = REBOOT_WAIT_MS } = {},
): Promise<Device | null> => {
  if (initialWaitMs > 0) await sleep(Math.min(initialWaitMs, deadline - Date.now()));
  while (Date.now() < deadline) {
    const current = bt().connectedDevice;
    if (current) return current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const result = await Promise.race([
      bt().connectToDevice(device, { navigateOnSuccess: false }),
      new Promise<typeof RACE_TIMEOUT>((resolve) => {
        timer = setTimeout(() => resolve(RACE_TIMEOUT), Math.max(0, deadline - Date.now()));
      }),
    ]);
    clearTimeout(timer);
    if (result === RACE_TIMEOUT) {
      await bt().abortConnect(device.id);
      break;
    }
    if (result) return bt().connectedDevice;
    await sleep(Math.min(RECONNECT_RETRY_MS, deadline - Date.now()));
  }
  return null;
};

const readInfo = async (deviceId: string, fileNames: string[] = []) => {
  const channel = new OtaChannel(deviceId);
  channel.open();
  try {
    return await channel.info(fileNames);
  } finally {
    channel.close();
  }
};

/** Polls the board until it confirms the new version (or rolls back). */
const waitForConfirm = async (
  device: Device,
  onInfo: (info: BoardFirmwareInfo) => void,
) => {
  const deadline = Date.now() + CONFIRM_TIMEOUT_MS;

  while (Date.now() < deadline) {
    let current = bt().connectedDevice;
    if (!current) current = await waitForReconnect(device, { deadline, initialWaitMs: 0 });
    if (!current) break;
    if (current.id !== device.id) {
      throw new FatalError(
        "The phone is connected to a different pillbox. Reconnect to the updated pillbox to check it.",
      );
    }

    try {
      // A crash during the trial run resets the board — don't alert for it
      bt().expectDisconnect();
      const info = await readInfo(current.id);
      onInfo(info);

      if (info.state === "rolled_back") {
        throw new FatalError(
          `New firmware failed and the board rolled back to ${info.version}. ${info.reason ?? ""}`.trim(),
        );
      }
      if (info.version !== FIRMWARE_BUNDLE.version) {
        throw new FatalError(
          `Board reports version ${info.version}, expected ${FIRMWARE_BUNDLE.version}.`,
        );
      }
      if (info.state === "ok") return info;
    } catch (err) {
      if (err instanceof FatalError) throw err;
    }
    await sleep(Math.min(CONFIRM_POLL_MS, deadline - Date.now()));
  }

  throw new Error(
    "Timed out waiting for the board to confirm the new firmware. Reconnect to check its status.",
  );
};

const BUSY_STATUSES: FirmwareStatus[] = [
  "checking",
  "uploading",
  "rebooting",
  "verifying",
];

export const isFirmwareBusy = (status: FirmwareStatus) => BUSY_STATUSES.includes(status);

export const useFirmwareStore = create<FirmwareState>((set, get) => ({
  status: "idle",
  progress: 0,
  currentFile: null,
  message: null,
  error: null,
  boardInfo: null,
  boardDeviceId: null,
  bundleVersion: FIRMWARE_BUNDLE.version,
  bundleBuild: asBuild((FIRMWARE_BUNDLE as BundleLike).build),
  updateAvailable: null,
  boardNewer: false,
  checkFailed: false,
  reinstallSuggested: false,
  checking: false,

  checkForUpdate: () => {
    const deviceId = bt().connectedDevice?.id ?? null;
    if (checkInFlight && checkInFlight.deviceId === deviceId) return checkInFlight.promise;

    // startUpdate reconnects on its own — don't interfere mid-update
    if (BUSY_STATUSES.includes(get().status)) return Promise.resolve();

    // A check for another (or no) device makes any older one stale.
    const generation = ++checkGeneration;
    const isStale = () =>
      generation !== checkGeneration ||
      BUSY_STATUSES.includes(get().status);

    const run = async () => {
      const device = bt().connectedDevice;
      if (!device) {
        set({ updateAvailable: null, checkFailed: false, boardNewer: false });
        return;
      }

      if (get().boardDeviceId !== device.id) {
        // Results of the previous box must not leak onto this one.
        set({ boardInfo: null, updateAvailable: null, boardNewer: false, boardDeviceId: device.id });
      }
      set({ checkFailed: false });

      // Right after connecting the app is still syncing time/alarms over BLE,
      // so the first INFO request can fail — retry a few times before giving up.
      for (let attempt = 0; attempt < CHECK_RETRIES; attempt++) {
        await sleep(
          attempt === 0 ? CHECK_INITIAL_DELAY_MS : CHECK_RETRY_DELAY_MS,
        );

        if (isStale()) return;
        if (bt().connectedDevice?.id !== device.id) {
          return; // disconnected / switched device
        }

        try {
          const info = await readInfo(
            device.id,
            FIRMWARE_BUNDLE.files.map((f) => f.name),
          );
          if (isStale()) return;
          const decision = decideUpdate(info);
          set({
            boardInfo: info,
            boardDeviceId: device.id,
            updateAvailable: decision.updateAvailable,
            boardNewer: decision.boardNewer,
            checkFailed: false,
          });
          return;
        } catch (err) {
          console.warn(`Firmware check failed (attempt ${attempt + 1}):`, err);
        }
      }

      // Couldn't read the board — still show the card so the user can reinstall
      if (!isStale() && bt().connectedDevice?.id === device.id) {
        set({ updateAvailable: null, boardNewer: false, checkFailed: true, boardDeviceId: device.id });
      }
    };

    set({ checking: true });
    const promise: Promise<void> = run().finally(() => {
      if (checkInFlight?.promise === promise) {
        checkInFlight = null;
        set({ checking: false });
      }
    });
    checkInFlight = { deviceId, promise };
    return promise;
  },

  startUpdate: async (options) => {
    const reinstall = options?.reinstall === true;
    if (BUSY_STATUSES.includes(get().status)) {
      return;
    }

    const device = bt().connectedDevice;
    if (!device) {
      set({ status: "error", error: "Connect to the board first." });
      return;
    }

    cancelRequested = false;
    // Invalidate any pending check and let its BLE request finish first so two
    // OTA channels never subscribe to the characteristic at the same time.
    checkGeneration++;
    set({ status: "checking", reinstallSuggested: false });
    if (checkInFlight) await checkInFlight.promise.catch(() => {});

    set({
      status: "checking",
      progress: 0,
      currentFile: null,
      message: null,
      error: null,
    });

    const fileNames = FIRMWARE_BUNDLE.files.map((f) => f.name);
    const channel = new OtaChannel(device.id);

    try {
      if (bt().connectedDevice?.id !== device.id) {
        throw new Error("The pillbox disconnected. Reconnect and try again.");
      }
      const mtu = await negotiateMtu(device);
      const chunkSize = Math.max(
        1,
        Math.min(mtu, PREFERRED_MTU) - ATT_HEADER_SIZE - DATA_HEADER_SIZE,
      );

      channel.open();

      let changed: FirmwareFile[];
      if (reinstall) {
        // Old boards with a stored crash trace answer INFO with a reply too
        // large to read. BEGIN/FILE/DATA/END/COMMIT don't need INFO: send all.
        changed = FIRMWARE_BUNDLE.files;
      } else {
        let info: BoardFirmwareInfo;
        try {
          info = await channel.info(fileNames);
        } catch (err: any) {
          throw new InfoUnreadableError(
            `Couldn't read the pillbox software (${err?.message ?? "no reply"}). You can reinstall it.`,
          );
        }
        const decision = decideUpdate(info);
        set({
          boardInfo: info,
          boardDeviceId: device.id,
          boardNewer: decision.boardNewer,
          checkFailed: false,
        });

        if (decision.boardNewer) {
          channel.close();
          set({ status: "idle", updateAvailable: false, progress: 0 });
          return;
        }

        // Only send files whose content differs from what's on the board
        changed = FIRMWARE_BUNDLE.files.filter((f) => info.crcs?.[f.name] !== f.crc);

        if (changed.length === 0) {
          channel.close();
          if (info.state === "trial") {
            // Files are in place but the board hasn't confirmed them yet.
            set({ status: "verifying", progress: 1 });
            await waitForConfirm(device, (i) => set({ boardInfo: i }));
            set({
              status: "done",
              progress: 1,
              message: `Pillbox confirmed version ${FIRMWARE_BUNDLE.version}.`,
              updateAvailable: false,
              checkFailed: false,
            });
            return;
          }
          set({
            status: "done",
            progress: 1,
            message: "Board is already up to date.",
            updateAvailable: false,
            checkFailed: false,
          });
          return;
        }
      }

      set({ status: "uploading" });

      const totalBytes = changed.reduce((s, f) => s + f.size, 0) || 1;
      let sentBytes = 0;

      await channel.send(
        jsonPacket(OP_BEGIN, {
          version: FIRMWARE_BUNDLE.version,
          build: (FIRMWARE_BUNDLE as BundleLike).build ?? null,
          files: changed.map((f) => f.name),
        }),
      );

      for (const file of changed) {
        set({ currentFile: file.name });
        const content = base64ToBytes(file.base64);

        await channel.send(
          jsonPacket(OP_FILE, {
            name: file.name,
            size: file.size,
            crc: file.crc,
          }),
        );

        let offset = 0;
        while (offset < content.length) {
          if (cancelRequested) throw new CancelledError();

          const chunk = content.subarray(offset, offset + chunkSize);
          const at = offset;
          const end = offset + chunk.length;
          let attempt = 0;
          let res: Uint8Array;
          while (true) {
            try {
              // Late/duplicate acks (next <= offset) are skipped by the filter
              res = await channel.send(dataPacket(at, chunk), false, (b) => dataAckMatches(b, at, end));
              break;
            } catch (err) {
              if (++attempt >= DATA_RETRIES) throw err;
            }
          }

          if (res.length < 4) {
            throw new Error("Invalid OTA offset acknowledgement. Reconnect before retrying.");
          }
          const next = readU32(res, 0);
          // The board reports how far it really is; resume from there
          // (bounded by what was sent and by the file length).
          if (next <= offset || next > end || next > content.length) {
            throw new Error("Invalid OTA offset acknowledgement. Reconnect before retrying.");
          }
          sentBytes += next - offset;
          offset = next;
          set({ progress: Math.min(1, sentBytes / totalBytes) });
        }

        if (cancelRequested) throw new CancelledError();
        await channel.send(packet(OP_END));
      }

      // Last chance to cancel: after COMMIT the board installs and resets.
      if (cancelRequested) throw new CancelledError();

      // Board resets right after acknowledging COMMIT
      bt().expectDisconnect();
      await channel.send(packet(OP_COMMIT));
      channel.close();

      set({ status: "rebooting", currentFile: null, progress: 1 });

      // The link is about to die — drop it ourselves instead of reusing it.
      await bt().dropConnection();

      const reconnected = await waitForReconnect(device);
      if (!reconnected) {
        throw new Error(
          "Upload finished but the board did not come back. Reconnect manually to check.",
        );
      }

      set({ status: "verifying" });
      // Poll INFO right away — the board confirms the trial on an INFO after ~5 s uptime.
      await waitForConfirm(device, (info) => set({ boardInfo: info }));

      set({
        status: "done",
        updateAvailable: false,
        boardNewer: false,
        checkFailed: false,
        message: `Updated to ${FIRMWARE_BUNDLE.version} (${changed
          .map((f) => f.name)
          .join(", ")}).`,
      });
    } catch (err: any) {
      if (err instanceof CancelledError) {
        try {
          await channel.send(packet(OP_ABORT));
        } catch {}
      }
      channel.close();
      set({
        status: "error",
        error: err?.message ?? "Firmware update failed",
        reinstallSuggested: err instanceof InfoUnreadableError,
      });
    } finally {
      bt().expectDisconnect(false);
    }
  },

  cancelUpdate: () => {
    cancelRequested = true;
  },

  reset: () => {
    // After a successful update the board matches the bundle — make sure the
    // card disappears instead of falling back to "Update firmware".
    const wasDone = get().status === "done";
    checkGeneration++;
    set({
      status: "idle",
      progress: 0,
      currentFile: null,
      message: null,
      error: null,
      reinstallSuggested: false,
      ...(wasDone ? { updateAvailable: false, checkFailed: false } : {}),
    });
  },
}));

/**
 * Tells bluetoothStore whether the board should ACK data messages:
 * outdated (update available) / unreadable / build-less firmware predates ACKs.
 */
export const ackSupportFor = (deviceId: string): AckSupport => {
  const s = useFirmwareStore.getState();
  if (s.boardDeviceId !== deviceId) return "unknown";
  if (s.updateAvailable === true || s.checkFailed) return "legacy";
  if (s.boardInfo) return asBuild(s.boardInfo.build) === null ? "legacy" : "expected";
  return "unknown";
};
setAckSupportResolver(ackSupportFor);
