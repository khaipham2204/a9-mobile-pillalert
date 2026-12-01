// BLE data channel + reconnect + OTA tests. `npm run test:reliability` runs every
// tests/*.test.cjs file; can also run alone: node --test tests/ble-reliability.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const base64 = { encode: (s) => Buffer.from(s, 'binary').toString('base64'), decode: (s) => Buffer.from(s, 'base64').toString('binary') };

function load(file, mocks = {}, globals = {}) {
  const module = { exports: {} };
  const output = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  vm.runInNewContext(output.outputText, { module, exports: module.exports,
    require: (id) => Object.hasOwn(mocks, id) ? mocks[id] : require(id),
    setTimeout, clearTimeout, console, Buffer, Uint8Array, DataView, ...globals }, { filename: file });
  return module.exports;
}

function createStore(init) {
  let state;
  const get = () => state;
  const set = (patch) => { state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) }; };
  const store = (selector = (s) => s) => selector(state);
  Object.assign(store, { getState: get, setState: set });
  state = init(set, get);
  return store;
}

const flush = async (n = 30) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const quietConsole = { ...console, warn() {}, log() {} };

// ─── BLE fixture: fake ble-plx manager + a board that reassembles and ACKs ───

const SERVICE = '12345678-1234-1234-1234-1234567890ab';
const DATA_CHAR = 'abcdefab-1234-5678-1234-abcdefabcdef';
const BT = { PoweredOn: 'PoweredOn', PoweredOff: 'PoweredOff', Unauthorized: 'Unauthorized', Unknown: 'Unknown', Resetting: 'Resetting' };

function bleFixture({ mtu = 247, saved = null, ack = 'ok', globals = {} } = {}) {
  const timers = new Map(); let nextTimer = 0;
  const fakeSetTimeout = (fn, ms = 0) => { const id = ++nextTimer; timers.set(id, { fn, ms }); return id; };
  const fakeClearTimeout = (id) => { timers.delete(id); };
  const kv = new Map(saved ? [['ble.lastDevice', JSON.stringify(saved)]] : []);
  const storage = { getString: (k) => kv.get(k), set: (k, v) => kv.set(k, v), remove: (k) => kv.delete(k) };
  const appListeners = [];
  const appState = { currentState: 'active', addEventListener: (_e, cb) => { appListeners.push(cb); return { remove() {} }; } };
  const intents = [];
  let stateCb = null; let btState = BT.PoweredOn;
  const devices = new Map(); const monitors = new Map(); const disconnects = [];
  const cancelled = []; const writes = []; const messages = []; const connectOptions = [];
  const rx = new Map(); let connectCalls = 0; let scans = 0;
  const board = { ack, writeError: null };
  const notify = (id, obj) => monitors.get(id)?.(null, { value: Buffer.from(`${JSON.stringify(obj)}\n`).toString('base64') });
  const manager = {
    onStateChange: (cb, emit) => { stateCb = cb; if (emit) cb(btState); return { remove() {} }; },
    state: async () => btState,
    isDeviceConnected: async (id) => devices.get(id)?.online === true,
    connectToDevice: async (id, options) => {
      connectCalls++; connectOptions.push(options);
      const d = devices.get(id);
      if (!d || d.unreachable) throw new Error('out of range');
      if (d.hang) await d.hang;
      d.online = true; return d;
    },
    requestMTUForDevice: async () => ({ mtu }),
    startDeviceScan: () => { scans++; }, stopDeviceScan() {},
    cancelDeviceConnection: async (id) => { cancelled.push(id); const d = devices.get(id); if (d) d.online = false; },
    writeCharacteristicWithResponseForDevice: async (id, _s, _c, b64) => {
      const bytes = Buffer.from(b64, 'base64');
      writes.push({ id, bytes, monitored: monitors.has(id) });
      if (board.writeError) throw new Error(board.writeError);
      const buf = Buffer.concat([rx.get(id) ?? Buffer.alloc(0), bytes]);
      const end = buf.indexOf(0x0a);
      if (end < 0) { rx.set(id, buf); return; }
      rx.set(id, buf.subarray(end + 1));
      const msg = JSON.parse(buf.subarray(0, end).toString('utf8'));
      messages.push(msg);
      const mode = typeof board.ack === 'function' ? board.ack(msg) : board.ack;
      if (mode === 'none') return;
      const reply = mode === 'ok' ? { type: 'ack', id: msg.timestamp, ok: true }
        : mode === 'wrong-id' ? { type: 'ack', id: msg.timestamp - 1, ok: true }
          : { type: 'ack', id: msg.timestamp, ok: false, error: 'bad slot' };
      Promise.resolve().then(() => notify(id, reply));
    },
    onDeviceDisconnected: (id, cb) => { const sub = { id, cb, active: true }; disconnects.push(sub); return { remove() { sub.active = false; } }; },
  };
  const rn = {
    AppState: appState, Platform: { OS: 'android', Version: 33 },
    PermissionsAndroid: {
      PERMISSIONS: { BLUETOOTH_SCAN: 'scan', BLUETOOTH_CONNECT: 'connect', ACCESS_FINE_LOCATION: 'location' },
      RESULTS: { GRANTED: 'granted', NEVER_ASK_AGAIN: 'never_ask_again' },
      requestMultiple: async (list) => Object.fromEntries(list.map((p) => [p, 'granted'])),
      check: async () => true,
    },
    Linking: { sendIntent: async (action) => { intents.push(action); }, openSettings: async () => { intents.push('app-settings'); } },
  };
  const module = load('store/bluetoothStore.ts', {
    '@/constants/theme': { BLE_DATA_TYPE: { EVENT: 'event' }, BLE_EVENT_TYPE: { SETTING_TIME: 'SETTING_TIME', SETTING_ALARM_TIME: 'SETTING_ALARM_TIME' } },
    '@/store/storage': { storage }, '@/utils/NavigationService': { navigate() {} }, 'base-64': base64,
    'react-native': rn,
    'react-native-ble-plx': { BleManager: function () { return manager; }, State: BT },
    zustand: { create: createStore },
  }, { setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout, console: quietConsole, ...globals });
  const store = module.useBluetoothStore;
  const device = (id, extra = {}) => {
    const d = { id, name: 'PillAlert', mtu: 23, online: false, ...extra,
      discoverAllServicesAndCharacteristics: async () => d,
      services: async () => (d.foreign ? [{ uuid: '0000180d-0000-1000-8000-00805f9b34fb' }] : [{ uuid: SERVICE }]),
      characteristicsForService: async () => [{ uuid: DATA_CHAR, isWritableWithResponse: true, isNotifiable: true }],
      monitorCharacteristicForService: (_s, _c, cb) => { monitors.set(id, cb); return { remove() { if (monitors.get(id) === cb) monitors.delete(id); } }; },
    };
    devices.set(id, d); return d;
  };
  const f = {
    module, store, device, timers, devices, disconnects, cancelled, writes, messages, intents, kv, board, appListeners,
    connectOptions, calls: () => connectCalls, scans: () => scans, notify,
    notifyRaw: (id, bytes) => monitors.get(id)?.(null, { value: Buffer.from(bytes).toString('base64') }),
    init: () => store.getState().init(),
    setBt(state) { btState = state; stateCb?.(state); },
    setApp(state) { appState.currentState = state; appListeners.forEach((cb) => cb(state)); },
    drop(id) { devices.get(id).online = false; disconnects.filter((s) => s.id === id && s.active).forEach((s) => s.cb()); },
    timerDelays: () => [...timers.values()].map((t) => t.ms),
    /** Runs the oldest pending timer with this delay (or any), then lets promises settle. */
    async run(ms) {
      const entry = [...timers.entries()].find(([, t]) => ms === undefined || t.ms === ms);
      assert.ok(entry, `no pending timer${ms === undefined ? '' : ` with ${ms} ms`} (have ${f.timerDelays()})`);
      timers.delete(entry[0]); entry[1].fn(); await flush();
    },
    async runAll(ms) {
      const ids = [...timers.entries()].filter(([, t]) => t.ms === ms).map(([id]) => id);
      assert.ok(ids.length, `no pending timer with ${ms} ms`);
      for (const id of ids) { const t = timers.get(id); timers.delete(id); t?.fn(); }
      await flush();
    },
    async connect(id, options) { const ok = await store.getState().connectToDevice(devices.get(id) ?? device(id), options); await flush(); return ok; },
  };
  return f;
}
const RECONNECT_DELAYS = [1000, 2000, 4000, 8000, 16000, 30000];
const reconnectTimers = (f) => f.timerDelays().filter((ms) => RECONNECT_DELAYS.includes(ms));

// ─── Contract A: framing, chunking, UTF-8 ────────────────────────────────────

const VIETNAMESE = 'Uống 2 viên lúc 8 giờ sáng — Nguyễn Thị Ánh 💊 (thuốc huyết áp)';

test('UTF-8 codec round-trips Vietnamese text and matches TextEncoder / Buffer bytes', () => {
  const manual = bleFixture().module;
  const native = bleFixture({ globals: { TextEncoder } }).module;
  const bytes = manual.utf8Encode(VIETNAMESE);
  assert.deepEqual(Buffer.from(bytes), Buffer.from(VIETNAMESE, 'utf8'));
  assert.deepEqual(Buffer.from(native.utf8Encode(VIETNAMESE)), Buffer.from(VIETNAMESE, 'utf8'));
  assert.equal(manual.utf8Decode(bytes), VIETNAMESE);
  assert.equal(manual.utf8Decode(Uint8Array.from([0x41, 0xe1, 0xbb])), 'A�');
  // base64 for ble-plx carries the UTF-8 bytes (old btoa(JSON) threw on these characters)
  assert.equal(manual.bytesToBase64(bytes), Buffer.from(VIETNAMESE, 'utf8').toString('base64'));
});

test('messages are framed with "\\n" and chunked to MTU-3 (20 when unknown)', () => {
  const { module: m } = bleFixture();
  assert.equal(m.chunkSizeForMtu(247), 244);
  assert.equal(m.chunkSizeForMtu(185), 182);
  assert.equal(m.chunkSizeForMtu(23), 20);
  assert.equal(m.chunkSizeForMtu(undefined), 20);
  assert.equal(m.chunkSizeForMtu(null), 20);
  const frame = m.frameMessage({ note: VIETNAMESE });
  assert.equal(frame[frame.length - 1], 0x0a);
  const chunks = m.chunkBytes(frame, 20);
  assert.ok(chunks.every((c) => c.length <= 20));
  assert.deepEqual(Buffer.concat(chunks.map((c) => Buffer.from(c))), Buffer.from(frame));
});

test('sendPayload writes framed UTF-8 chunks sequentially and the board reassembles them', async () => {
  for (const mtu of [23, 247]) {
    const f = bleFixture({ mtu }); f.init();
    assert.equal(await f.connect('a'), true);
    const sent = f.writes.length;
    const note = VIETNAMESE.repeat(8);
    const ok = await f.store.getState().sendPayload({ type: 'event', message: { name: 'SETTING_ALARM_TIME', note } });
    assert.equal(ok, true);
    const pieces = f.writes.slice(sent);
    assert.ok(pieces.length > 1, 'long message must be split');
    assert.ok(pieces.every((w) => w.bytes.length <= mtu - 3), `chunks must fit MTU ${mtu}`);
    assert.equal(f.messages.at(-1).data.message.note, note);
  }
});

// ─── Contract B: ACK ─────────────────────────────────────────────────────────

test('notification monitor is active before the first (clock) message on connect', async () => {
  const f = bleFixture(); f.init();
  await f.connect('a');
  assert.equal(f.messages[0].data.message.name, 'SETTING_TIME');
  assert.equal(f.writes[0].monitored, true);
});

test('sendPayload resolves true only on the matching ok ACK', async () => {
  const f = bleFixture(); f.init(); await f.connect('a');
  assert.equal(await f.store.getState().sendPayload({ type: 'event', message: { n: 1 } }), true);
  assert.equal(f.timerDelays().includes(8000), false, 'ACK timer is cleared');

  f.board.ack = 'error';
  assert.equal(await f.store.getState().sendPayload({ type: 'event', message: { n: 2 } }), false);
  assert.match(f.store.getState().error, /rejected.*bad slot/);
});

test('missing or mismatched ACK times out as a failure (no write-only success)', async () => {
  const f = bleFixture(); f.init(); await f.connect('a');
  for (const mode of ['none', 'wrong-id']) {
    f.board.ack = mode;
    const pending = f.store.getState().sendPayload({ type: 'event', message: { mode } });
    let settled = false; pending.then(() => { settled = true; });
    await flush();
    assert.equal(settled, false, 'must wait for the ACK');
    await f.run(8000);
    assert.equal(await pending, false);
    assert.match(f.store.getState().error, /didn't confirm/);
  }
});

test('write failure and disconnect while waiting both resolve false', async () => {
  const f = bleFixture(); f.init(); await f.connect('a');
  f.board.writeError = 'GATT 133';
  assert.equal(await f.store.getState().sendPayload({ type: 'event', message: {} }), false);
  assert.match(f.store.getState().error, /GATT 133/);
  f.board.writeError = null; f.board.ack = 'none';
  const pending = f.store.getState().sendPayload({ type: 'event', message: {} });
  await flush(); f.drop('a');
  assert.equal(await pending, false);
});

test('legacy boards (no ACK support) fall back to the write acknowledgement after a short wait', async () => {
  const f = bleFixture({ ack: 'none' }); f.init(); await f.connect('a');
  f.module.setAckSupportResolver(() => 'legacy');
  const pending = f.store.getState().sendPayload({ type: 'event', message: {} });
  await flush();
  await f.run(1500);
  assert.equal(await pending, true);

  // Unknown at send time, known legacy by the timeout → accepted (and logged)
  let support = 'unknown';
  f.module.setAckSupportResolver(() => support);
  const later = f.store.getState().sendPayload({ type: 'event', message: {} });
  await flush(); support = 'legacy';
  await f.runAll(8000); // also times out the clock sync sent on connect
  assert.equal(await later, true);

  // A board that has ACKed on this connection is never treated as legacy
  f.module.setAckSupportResolver(() => 'unknown');
  f.board.ack = 'ok';
  assert.equal(await f.store.getState().sendPayload({ type: 'event', message: {} }), true);
  f.module.setAckSupportResolver(() => 'legacy');
  f.board.ack = 'none';
  const strict = f.store.getState().sendPayload({ type: 'event', message: {} });
  await flush();
  assert.equal(f.timerDelays().includes(1500), false);
  await f.run(8000);
  assert.equal(await strict, false);
});

test('a failed clock sync on connect is retried once silently (no global alert)', async () => {
  const f = bleFixture({ ack: 'none' }); f.init();
  assert.equal(await f.connect('a'), true);
  await f.run(8000); // first SETTING_TIME times out
  await f.run(2000); // retry delay
  await f.run(8000); // retry times out
  assert.equal(f.messages.filter((m) => m.data.message.name === 'SETTING_TIME').length, 2);
  assert.equal(f.store.getState().error, null);
  assert.equal(f.store.getState().connectedDevice.id, 'a');
});

test('non-ACK notifications are still kept as UTF-8 received messages', async () => {
  const f = bleFixture(); f.init(); await f.connect('a');
  f.notify('a', { type: 'status', text: 'Đã uống' });
  const received = f.store.getState().receivedMessages;
  assert.equal(received.length, 1);
  assert.equal(JSON.parse(received[0].data).text, 'Đã uống');
});

// ─── Issue 7: reconnect forever (foreground), persisted target ──────────────

test('automatic reconnect keeps going past five attempts with capped backoff', async () => {
  const f = bleFixture(); f.init(); await f.connect('a');
  f.devices.get('a').unreachable = true;
  f.drop('a');
  assert.equal(f.store.getState().reconnecting, true);
  const seen = [];
  for (let i = 0; i < 12; i++) {
    const [delay] = reconnectTimers(f);
    assert.ok(delay, `attempt ${i + 1} must be scheduled`);
    seen.push(delay);
    await f.run(delay);
    if (f.timerDelays().includes(5000)) await f.run(5000); // short fallback scan
  }
  assert.equal(f.calls() - 1, 12);
  assert.ok(seen.every((d) => d <= 30000));
  assert.equal(Math.max(...seen), 30000);
  assert.ok(f.scans() >= 3, 'falls back to a short scan now and then');
  assert.equal(reconnectTimers(f).length, 1, 'still retrying');
  f.devices.get('a').unreachable = false;
  await f.run(reconnectTimers(f)[0]);
  assert.equal(f.store.getState().connectedDevice.id, 'a');
  assert.equal(f.store.getState().reconnecting, false);
});

test('reconnect pauses while Bluetooth is off / app in background and resumes after', async () => {
  const f = bleFixture(); f.init(); await f.connect('a');
  f.devices.get('a').unreachable = true;
  f.drop('a');
  assert.equal(reconnectTimers(f).length, 1);
  f.setBt(BT.PoweredOff);
  assert.equal(reconnectTimers(f).length, 0);
  assert.equal(f.store.getState().reconnecting, false);
  assert.equal(f.store.getState().bluetoothEnabled, false);
  f.setBt(BT.PoweredOn);
  assert.deepEqual(reconnectTimers(f), [1000]);
  f.setApp('background');
  assert.equal(reconnectTimers(f).length, 0);
  f.setApp('active');
  assert.deepEqual(reconnectTimers(f), [1000]);
});

test('the last connected box is persisted and reconnected by id on app start', async () => {
  const first = bleFixture(); first.init(); await first.connect('box-1');
  assert.deepEqual(JSON.parse(first.kv.get('ble.lastDevice')), { id: 'box-1', name: 'PillAlert' });

  const f = bleFixture({ saved: { id: 'box-1', name: 'PillAlert' } });
  f.device('box-1');
  f.init();
  assert.equal(f.store.getState().reconnecting, true);
  assert.equal(f.store.getState().reconnectName, 'PillAlert');
  await f.run(1000);
  assert.equal(f.store.getState().connectedDevice.id, 'box-1');
  assert.equal(f.connectOptions[0].timeout, 15000);
});

test('manual disconnect forgets the box: no reconnect now or on next start', async () => {
  const f = bleFixture(); f.init(); await f.connect('a');
  const old = f.disconnects[0];
  await f.store.getState().disconnectDevice();
  old.cb();
  assert.equal(f.timers.size, 0);
  assert.equal(f.store.getState().connectedDevice, null);
  assert.equal(f.kv.has('ble.lastDevice'), false);
});

test('reconnect target is only set after a successful connect', async () => {
  const f = bleFixture(); f.init();
  f.device('wrong', { foreign: true });
  assert.equal(await f.connect('wrong'), false);
  assert.match(f.store.getState().error, /PillAlert data service/);
  assert.equal(reconnectTimers(f).length, 0, 'no silent retries for a failed first connect');
  assert.equal(f.kv.has('ble.lastDevice'), false);
  assert.ok(f.cancelled.includes('wrong'));

  await f.connect('a');
  // Picking a wrong box afterwards doesn't retry either box silently
  assert.equal(await f.connect('wrong'), false);
  assert.equal(reconnectTimers(f).length, 0);
  assert.equal(f.store.getState().connectedDevice, null, 'switching clears the old box');
});

// ─── Issue 20: connection races ──────────────────────────────────────────────

test('a superseded connect cancels its native connection', async () => {
  const f = bleFixture(); f.init();
  let release; f.device('a', { hang: new Promise((r) => { release = r; }) });
  const first = f.store.getState().connectToDevice(f.devices.get('a'));
  await flush();
  assert.equal(f.store.getState().connectingId, 'a');
  assert.equal(await f.connect('b'), true);
  release(); assert.equal(await first, false); await flush();
  assert.equal(f.store.getState().connectedDevice.id, 'b');
  assert.ok(f.cancelled.includes('a'));
  assert.equal(f.devices.get('a').online, false);
});

test('disconnectDevice cancels a connect that is still in progress', async () => {
  const f = bleFixture(); f.init();
  let release; f.device('a', { hang: new Promise((r) => { release = r; }) });
  const pending = f.store.getState().connectToDevice(f.devices.get('a'));
  await flush();
  await f.store.getState().disconnectDevice();
  assert.ok(f.cancelled.includes('a'));
  release(); assert.equal(await pending, false); await flush();
  assert.equal(f.store.getState().connectedDevice, null);
  assert.equal(f.devices.get('a').online, false);
  assert.equal(f.store.getState()._connecting, false);
});

test('a drop during setup is detected (listener registered right after connect)', async () => {
  const f = bleFixture(); f.init();
  const d = f.device('a');
  d.discoverAllServicesAndCharacteristics = async () => { f.drop('a'); return d; };
  assert.equal(await f.connect('a', { navigateOnSuccess: false }), false);
  assert.equal(f.store.getState().connectedDevice, null);
});

test('disconnect listener removes itself when it fires', async () => {
  const f = bleFixture(); f.init(); await f.connect('a');
  const sub = f.disconnects[0];
  f.drop('a');
  assert.equal(sub.active, false);
});

test('checking an already connected device keeps its disconnect listener valid', async () => {
  const f = bleFixture(); f.init(); const d = f.device('a');
  await f.connect('a'); await f.store.getState().connectToDevice(d); await flush();
  f.drop('a');
  assert.equal(reconnectTimers(f).length, 1);
});

test('late old-device disconnect cannot clear the newly selected device', async () => {
  const f = bleFixture(); f.init(); await f.connect('a');
  const old = f.disconnects[0]; await f.connect('b'); old.cb();
  assert.equal(f.store.getState().connectedDevice.id, 'b');
});

test('OTA expected reboot suppresses automatic reconnect until OTA releases ownership', async () => {
  const f = bleFixture(); f.init(); await f.connect('a');
  f.store.getState().expectDisconnect(true); f.drop('a');
  assert.equal(reconnectTimers(f).length, 0);
  assert.equal(f.store.getState().error, null);
  f.store.getState().expectDisconnect(false);
  assert.equal(reconnectTimers(f).length, 1);
});

test('a box that drops and auto-reconnects raises no blocking error; a failed user connect still does', async () => {
  const f = bleFixture(); f.init(); await f.connect('a');
  f.devices.get('a').unreachable = true; // board reset / out of range
  f.drop('a');
  assert.equal(f.store.getState().error, null, 'no "disconnected" alert while reconnecting');
  assert.equal(f.store.getState().reconnecting, true); // Home shows "Reconnecting…"
  f.devices.get('a').unreachable = false;
  await f.run(reconnectTimers(f)[0]);
  assert.equal(f.store.getState().connectedDevice.id, 'a');
  assert.equal(f.store.getState().error, null);
  // Something the user did that failed is still reported.
  f.device('b', { unreachable: true });
  assert.equal(await f.connect('b'), false);
  assert.match(f.store.getState().error, /out of range/);
});

test('connecting from the device screen goes BACK to Today instead of stacking a second one', () => {
  const { StackRouter } = require('@react-navigation/routers');
  const sent = [];
  const nav = load('utils/NavigationService.ts', {
    '@react-navigation/native': { createNavigationContainerRef: () => ({
      isReady: () => true,
      navigate: (name, params, options) => sent.push({ type: 'NAVIGATE', payload: { name, params, ...options } }),
    }) },
  });
  nav.navigate('Tabs');
  // The root stack: Today (Tabs) with "Connect your pillbox" pushed on top.
  const router = StackRouter({});
  const options = { routeNames: ['Tabs', 'BleDevices', 'Camera'], routeParamList: {}, routeGetIdList: {} };
  let state = router.getInitialState(options);
  state = router.getStateForAction(state, { type: 'NAVIGATE', payload: { name: 'BleDevices' } }, options);
  assert.deepEqual(state.routes.map((r) => r.name), ['Tabs', 'BleDevices']);
  state = router.getStateForAction(state, sent[0], options);
  // The device screen (and its Bluetooth alerts) is gone, one Today only.
  assert.deepEqual(state.routes.map((r) => r.name), ['Tabs']);
});

test('dropConnection (after OTA COMMIT) cancels the link but keeps the reconnect target', async () => {
  const f = bleFixture(); f.init(); await f.connect('a');
  f.store.getState().expectDisconnect(true);
  await f.store.getState().dropConnection();
  assert.ok(f.cancelled.includes('a'));
  assert.equal(f.store.getState().connectedDevice, null);
  assert.equal(f.kv.has('ble.lastDevice'), true);
  f.store.getState().expectDisconnect(false);
  assert.equal(reconnectTimers(f).length, 1);
});

// ─── Issue 26: Bluetooth on / permission ─────────────────────────────────────

test('turning Bluetooth on sends the Android intent and scan does not hang on it', async () => {
  const f = bleFixture(); f.init();
  f.setBt(BT.PoweredOff);
  await f.store.getState().startScan(); // resolves immediately
  await flush();
  assert.deepEqual(f.intents, ['android.bluetooth.adapter.action.REQUEST_ENABLE']);
  assert.equal(f.store.getState().scanning, false);
  f.setBt(BT.PoweredOn); await flush();
  assert.equal(f.store.getState().scanning, true, 'scan starts once Bluetooth is on');
});

test('Unauthorized is a permission problem, not "Bluetooth off"', async () => {
  const f = bleFixture(); f.init();
  f.setBt(BT.Unauthorized);
  assert.equal(f.store.getState().bluetoothUnauthorized, true);
  assert.equal(f.store.getState().bluetoothEnabled, null);
});

// ─── Firmware store (OTA) ────────────────────────────────────────────────────

const OP = { BEGIN: 1, FILE: 2, DATA: 3, END: 4, COMMIT: 5, ABORT: 6, INFO: 7 };
const codec = {
  base64ToBytes: (b) => new Uint8Array(Buffer.from(b, 'base64')),
  bytesToBase64: (b) => Buffer.from(b).toString('base64'),
  utf8Encode: (s) => new Uint8Array(Buffer.from(s, 'utf8')),
  utf8Decode: (b) => Buffer.from(b).toString('utf8'),
};
const bundleFile = (name, text, crc) => ({ name, size: Buffer.byteLength(text), crc, base64: Buffer.from(text).toString('base64') });

/**
 * A simulated board speaking firmware/ota.py's protocol. Replies are notified
 * synchronously inside the write (like a fast board). `hooks` can inject faults.
 */
function otaFixture({ board = {}, bundle, hooks = {} } = {}) {
  const FIRMWARE_BUNDLE = bundle ?? { version: 'v2', build: 200, files: [bundleFile('app.py', 'x'.repeat(600), 11), bundleFile('ble.py', 'y'.repeat(300), 22)] };
  const state = { version: 'v1', build: 100, state: 'ok', crcs: { 'app.py': 1, 'ble.py': 2 }, ...board };
  const ops = []; const infoQueries = []; const monitors = new Map(); let session = null; let lastAck = null;
  const reply = (id, op, status, payload = Buffer.alloc(0)) =>
    monitors.get(id)?.(null, { value: Buffer.concat([Buffer.from([op, status]), payload]).toString('base64') });
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  let bt;
  const manager = {
    monitorCharacteristicForDevice: (id, _s, _c, cb) => { monitors.set(id, cb); return { remove() { if (monitors.get(id) === cb) monitors.delete(id); } }; },
    readCharacteristicForDevice: async () => { throw new Error('read not supported'); },
    requestMTUForDevice: async () => ({ mtu: 247 }),
    writeCharacteristicWithResponseForDevice: async (id, _s, _c, b64) => {
      const data = Buffer.from(b64, 'base64'); const op = data[0]; const payload = data.subarray(1);
      ops.push(op);
      if (hooks.beforeOp?.(op, payload, { reply: (...a) => reply(id, ...a), u32, session }) === 'swallow') return;
      if (op === OP.INFO) {
        const names = JSON.parse(payload.toString());
        infoQueries.push(names);
        if (typeof hooks.infoFails === 'function' ? hooks.infoFails() : hooks.infoFails) return reply(id, op, 1, Buffer.from('MemoryError'));
        const crcs = Object.fromEntries(names.filter((n) => n in state.crcs).map((n) => [n, state.crcs[n]]));
        const info = { version: state.version, state: state.state, crcs };
        if (state.build !== undefined) info.build = state.build;
        // The board confirms a trial version on an INFO request (after ~5 s uptime)
        if (state.state === 'trial' && infoQueries.length > (hooks.confirmAfter ?? 0)) state.state = 'ok';
        return reply(id, op, 0, Buffer.from(JSON.stringify(info)));
      }
      if (op === OP.BEGIN) { session = { meta: JSON.parse(payload.toString()), files: [] }; return reply(id, op, 0); }
      if (op === OP.FILE) { session.file = { ...JSON.parse(payload.toString()), received: 0 }; return reply(id, op, 0); }
      if (op === OP.DATA) {
        const offset = payload.readUInt32LE(0); const chunk = payload.subarray(4);
        if (offset === session.file.received) session.file.received += chunk.length;
        else if (offset > session.file.received) return reply(id, op, 1, Buffer.from('Offset'));
        if (hooks.duplicateAcks && lastAck !== null) reply(id, op, 0, u32(lastAck)); // late ack of the previous chunk
        lastAck = session.file.received;
        return reply(id, op, 0, u32(session.file.received));
      }
      if (op === OP.END) { session.files.push(session.file.name); hooks.onEnd?.(session); return reply(id, op, 0); }
      if (op === OP.COMMIT) {
        for (const f of FIRMWARE_BUNDLE.files) if (session.files.includes(f.name)) state.crcs[f.name] = f.crc;
        Object.assign(state, { version: session.meta.version, build: session.meta.build, state: 'trial' });
        reply(id, op, 0);
        bt.state.connectedDevice = null; // board resets
        return;
      }
      if (op === OP.ABORT) { session = null; return reply(id, op, 0); }
    },
  };
  bt = {
    state: {
      connectedDevice: { id: 'box', mtu: 247 },
      expectDisconnect() {}, dropConnection: async () => { bt.state.connectedDevice = null; },
      abortConnect: async () => {},
      connectToDevice: async (d) => { bt.state.connectedDevice = { id: d.id, mtu: 247 }; return true; },
    },
  };
  const useBluetoothStore = { getState: () => bt.state };
  let resolver = null;
  const fast = new Map(); let n = 0;
  const m = load('store/firmwareStore.ts', {
    '@/constants/firmwareBundle': { FIRMWARE_BUNDLE },
    '@/store/bluetoothStore': { manager, BLE_SERVICE_UUID: 'svc', BLE_OTA_CHAR_UUID: 'ota', useBluetoothStore, setAckSupportResolver: (fn) => { resolver = fn; }, ...codec },
    'react-native': { Platform: { OS: 'android' } }, 'react-native-ble-plx': {}, zustand: { create: createStore },
  }, {
    console: quietConsole,
    // Sleeps and timeouts run "immediately" (after pending I/O); replies come synchronously first.
    setTimeout: (fn) => { const id = ++n; fast.set(id, setImmediate(() => { fast.delete(id); fn(); })); return id; },
    clearTimeout: (id) => { if (fast.has(id)) { clearImmediate(fast.get(id)); fast.delete(id); } },
  });
  return { m, store: m.useFirmwareStore, ops, infoQueries, state, bt, resolver: () => resolver, FIRMWARE_BUNDLE };
}

test('build comparison: newer bundle updates, newer board is never downgraded, missing build uses CRCs', () => {
  const { m } = otaFixture();
  const bundle = { build: 200, files: [{ name: 'app.py', crc: 1 }] };
  const differs = { crcs: { 'app.py': 9 } };
  assert.deepEqual({ ...m.decideUpdate({ ...differs, build: 100 }, bundle) }, { differs: true, updateAvailable: true, boardNewer: false });
  assert.deepEqual({ ...m.decideUpdate({ ...differs, build: 300 }, bundle) }, { differs: true, updateAvailable: false, boardNewer: true });
  assert.deepEqual({ ...m.decideUpdate({ ...differs, build: null }, bundle) }, { differs: true, updateAvailable: true, boardNewer: false });
  assert.deepEqual({ ...m.decideUpdate({ ...differs }, bundle) }, { differs: true, updateAvailable: true, boardNewer: false });
  assert.deepEqual({ ...m.decideUpdate({ crcs: { 'app.py': 1 }, build: 100 }, bundle) }, { differs: false, updateAvailable: false, boardNewer: false });
  assert.deepEqual({ ...m.decideUpdate({ crcs: { 'app.py': 1 } }, bundle) }, { differs: false, updateAvailable: false, boardNewer: false });
});

test('a board with a newer build shows "newer" and is not locked or downgraded', async () => {
  const f = otaFixture({ board: { build: 999 } });
  await f.store.getState().checkForUpdate();
  assert.equal(f.store.getState().updateAvailable, false);
  assert.equal(f.store.getState().boardNewer, true);
  await f.store.getState().startUpdate();
  assert.equal(f.ops.includes(OP.BEGIN), false);
  assert.equal(f.store.getState().status, 'idle');
});

test('full OTA sends BEGIN with build, tolerates duplicate DATA acks, drops the link and confirms', async () => {
  const f = otaFixture({ hooks: { duplicateAcks: true } });
  let dropped = false; const drop = f.bt.state.dropConnection;
  f.bt.state.dropConnection = async () => { dropped = true; await drop(); };
  await f.store.getState().startUpdate();
  const s = f.store.getState();
  assert.equal(s.status, 'done', s.error);
  assert.equal(dropped, true);
  assert.equal(f.state.version, 'v2'); assert.equal(f.state.build, 200); assert.equal(f.state.state, 'ok');
  assert.equal(s.boardInfo.build, 200);
});

test('cancel requested during the last file aborts before COMMIT', async () => {
  let f;
  f = otaFixture({ hooks: { onEnd: (session) => { if (session.files.length === 2) f.store.getState().cancelUpdate(); } } });
  await f.store.getState().startUpdate();
  assert.equal(f.store.getState().status, 'error');
  assert.match(f.store.getState().error, /cancelled/);
  assert.equal(f.ops.includes(OP.COMMIT), false);
  assert.equal(f.ops.at(-1), OP.ABORT);
  assert.equal(f.state.version, 'v1');
});

test('matching CRCs on a board still in trial waits for confirmation instead of "up to date"', async () => {
  const f = otaFixture({ hooks: { confirmAfter: 2 }, board: { version: 'v2', build: 200, state: 'trial', crcs: { 'app.py': 11, 'ble.py': 22 } } });
  await f.store.getState().startUpdate();
  assert.equal(f.store.getState().status, 'done');
  assert.match(f.store.getState().message, /confirmed/);
  assert.equal(f.state.state, 'ok');
  assert.equal(f.ops.includes(OP.BEGIN), false);
});

test('unreadable INFO offers a full reinstall that sends every file without INFO', async () => {
  const f = otaFixture({ hooks: { infoFails: true } });
  await f.store.getState().startUpdate();
  assert.equal(f.store.getState().status, 'error');
  assert.equal(f.store.getState().reinstallSuggested, true);
  f.store.getState().reset();

  // INFO fails until the new firmware is installed (old ble_server.py + crash trace)
  const g = otaFixture({ hooks: { infoFails: () => g.state.version === 'v1' } });
  g.state.crcs = { 'app.py': 11 }; // already matching — a reinstall still sends everything
  const infoBefore = g.infoQueries.length;
  const update = g.store.getState().startUpdate({ reinstall: true });
  await new Promise((r) => setImmediate(r));
  assert.equal(g.infoQueries.length, infoBefore, 'no INFO before BEGIN');
  await update;
  const begin = g.ops.indexOf(OP.BEGIN);
  assert.ok(begin >= 0);
  assert.equal(g.ops.slice(0, begin).includes(OP.INFO), false);
  assert.equal(g.ops.filter((op) => op === OP.FILE).length, 2);
  assert.ok(g.ops.includes(OP.COMMIT));
});

test('INFO replies naming files that were not requested are ignored (late reply)', async () => {
  const f = otaFixture({ hooks: {
    beforeOp: (op, payload, { reply }) => {
      if (op !== OP.INFO) return;
      const names = JSON.parse(payload.toString());
      if (names[0] === 'ble.py') reply(OP.INFO, 0, Buffer.from(JSON.stringify({ version: 'v1', build: 100, state: 'ok', crcs: { 'app.py': 1 } })));
    },
  } });
  const channel = new f.m.OtaChannel('box'); channel.open();
  const info = await channel.info(['app.py', 'ble.py']);
  channel.close();
  assert.deepEqual({ ...info.crcs }, { 'app.py': 1, 'ble.py': 2 });
});

test('waitForConfirm refuses a different connected box', async () => {
  const f = otaFixture();
  f.bt.state.connectToDevice = async () => { f.bt.state.connectedDevice = { id: 'other-box', mtu: 247 }; return true; };
  await f.store.getState().startUpdate();
  assert.equal(f.store.getState().status, 'error');
  assert.match(f.store.getState().error, /different pillbox/);
});

test('checkForUpdate single-flight is keyed by device (a new box gets its own check)', async () => {
  const f = otaFixture({ board: { build: 100 } });
  const first = f.store.getState().checkForUpdate();
  assert.equal(f.store.getState().checkForUpdate(), first, 'same box shares the check');
  f.bt.state.connectedDevice = { id: 'box-2', mtu: 247 };
  const second = f.store.getState().checkForUpdate();
  assert.notEqual(second, first);
  await Promise.all([first, second]);
  assert.equal(f.store.getState().boardDeviceId, 'box-2');
  assert.equal(f.store.getState().updateAvailable, true);
  assert.equal(f.store.getState().checking, false);
});

test('ACK support follows the firmware check (outdated / unreadable / build-less = legacy)', async () => {
  const f = otaFixture({ board: { build: 100 } });
  const resolve = f.resolver();
  assert.equal(resolve('box'), 'unknown');
  await f.store.getState().checkForUpdate();
  assert.equal(resolve('box'), 'legacy', 'update available → legacy');
  assert.equal(resolve('other'), 'unknown');

  const g = otaFixture({ board: { build: 200, crcs: { 'app.py': 11, 'ble.py': 22 } } });
  await g.store.getState().checkForUpdate();
  assert.equal(g.resolver()('box'), 'expected');

  const h = otaFixture({ board: { build: undefined, crcs: { 'app.py': 11, 'ble.py': 22 } } });
  await h.store.getState().checkForUpdate();
  assert.equal(h.resolver()('box'), 'legacy', 'no build in INFO = firmware before ACKs');
});

test('a trial board confirming between per-file INFO queries is not "firmware changed"', async () => {
  const f = otaFixture({ board: { version: 'v2', build: 200, state: 'trial', crcs: { 'app.py': 11, 'ble.py': 22 } } });
  await f.store.getState().checkForUpdate();
  assert.equal(f.store.getState().checkFailed, false);
  assert.equal(f.store.getState().boardInfo.state, 'ok');
  assert.equal(f.store.getState().updateAvailable, false);
});

test('an ACK split over several 20-byte notifications is reassembled', async () => {
  const f = bleFixture({ mtu: 23, ack: 'none' }); f.init(); await f.connect('a');
  f.module.setAckSupportResolver(() => 'unknown');
  const pending = f.store.getState().sendPayload({ type: 'event', message: { note: 'Đã uống' } });
  await flush();
  const msg = f.messages.at(-1);
  const line = Buffer.from(`${JSON.stringify({ type: 'ack', id: msg.timestamp, ok: true })}\n`);
  for (let i = 0; i < line.length; i += 20) {
    f.notifyRaw('a', line.subarray(i, i + 20));
  }
  assert.equal(await pending, true);
});
