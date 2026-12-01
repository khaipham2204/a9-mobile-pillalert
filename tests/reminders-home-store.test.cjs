// store/homeStore.ts with a fake clock, fake timers and fake native helpers:
// due window, midnight, snooze, pending queue, edit mode, draft times, undo.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');

function load(file, mocks = {}, globals = {}) {
  const module = { exports: {} };
  const output = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  vm.runInNewContext(output.outputText, { module, exports: module.exports,
    require: (id) => Object.hasOwn(mocks, id) ? mocks[id] : require(id),
    console, Math, ...globals }, { filename: file });
  return module.exports;
}
const plain = (v) => JSON.parse(JSON.stringify(v));
const pad = (n) => String(n).padStart(2, '0');
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const FIELDS = ['morning', 'noon', 'evening'];
const PLAN = [{ name: 'Slot #1', morning: 1, noon: 1, evening: 2 }];
const types = load('components/home/types.ts');
const logic = load('components/home/reminderLogic.ts');

function homeFixture({ now, times = ['08:30', '12:30', '18:30'], plan = PLAN, slotState, firstLaunchDone = true } = {}) {
  let clock = now.getTime();
  const FakeDate = class extends Date {
    constructor(...a) { if (a.length) super(...a); else super(clock); }
    static now() { return clock; }
  };
  let timers = [], seq = 0;
  const setTimeout = (fn, ms = 0) => { const id = ++seq; timers.push({ id, fn, at: clock + ms }); return id; };
  const clearTimeout = (id) => { timers = timers.filter((t) => t.id !== id); };
  const calls = { speak: [], sync: [], answered: [], snooze: [], sent: [] };
  const stored = {};
  const ble = { connected: true, result: true };

  const helpers = {
    activeSlots: (data) => FIELDS.map((f) => data.some((d) => d[f] > 0)),
    hasCompletedFirstLaunch: () => firstLaunchDone,
    markFirstLaunchDone() { firstLaunchDone = true; },
    loadDrugData: () => plan,
    loadHistory: () => [],
    loadNotes: () => ({}),
    loadPhotos: () => ({}),
    loadSlotState: () => slotState ?? { date: dayKey(new FakeDate()), resolved: {} },
    loadTimes: () => times,
    minutesOfDay: (d = new FakeDate()) => d.getHours() * 60 + d.getMinutes(),
    scheduleSnoozeReminder: async (slot, atMs) => { calls.snooze.push([slot, atMs]); },
    speakDoseReminder: (slot) => calls.speak.push(slot),
    syncAnsweredReminders: async (day, slots) => { calls.answered.push([day, [...slots]]); },
    syncSlotNotifications: async (t, a) => { calls.sync.push([[...t], [...a]]); return true; },
    timeToMinutes: (t) => { const m = /^(\d{1,2}):(\d{2})$/.exec(t); return m ? +m[1] * 60 + +m[2] : null; },
    todayKey: () => dayKey(new FakeDate()),
  };
  const { useHomeStore } = load('store/homeStore.ts', {
    '@/components/home/helpers': helpers,
    '@/components/home/reminderLogic': logic,
    '@/components/home/types': types,
    '@/constants/theme': { BLE_DATA_TYPE: { EVENT: 'event' }, BLE_EVENT_TYPE: { SETTING_ALARM_TIME: 'alarm-time' } },
    '@/store/bluetoothStore': { useBluetoothStore: { getState: () => ({
      connectedDevice: ble.connected ? { id: 'box' } : null,
      sendPayload: async (p) => { calls.sent.push(plain(p)); return ble.result; },
      error: null,
    }) } },
    '@/store/storage': { storage: { set: (k, v) => { stored[k] = v; } } },
    '@/utils/NavigationService': { navigate() {} },
    'expo-speech': { stop() {} },
  }, { Date: FakeDate, setTimeout, clearTimeout });

  const store = useHomeStore;
  return {
    store, calls, stored, ble,
    s: () => store.getState(),
    setClock(d) { clock = d.getTime(); },
    advance(ms) { clock += ms; },
    /** Run every due timer (and the ones they schedule), letting promises settle. */
    async flush() {
      for (let i = 0; i < 50; i++) {
        await new Promise((r) => global.setImmediate(r));
        const due = timers.filter((t) => t.at <= clock + 1_000);
        if (!due.length) return;
        timers = timers.filter((t) => !due.includes(t));
        due.forEach((t) => t.fn());
      }
    },
  };
}

const D = (h, m, day = 28) => new Date(2026, 10, day, h, m);

test('the clock check raises the latest due slot and speaks it', () => {
  const f = homeFixture({ now: D(13, 0) });
  f.s().checkDoseAlerts();
  assert.equal(f.s().doseAlertIndex, 1);
  assert.equal(f.s().doseAlertDate, '2026-11-28');
  assert.deepEqual(f.calls.speak, [1]);
});

test('past the catch-up window nothing is raised, except on the very first launch', () => {
  const later = homeFixture({ now: D(16, 0) });
  later.s().checkInitialDoseAlert();
  assert.equal(later.s().doseAlertIndex, null);
  const fresh = homeFixture({ now: D(16, 0), firstLaunchDone: false });
  fresh.s().checkInitialDoseAlert();
  assert.equal(fresh.s().doseAlertIndex, 1);
});

test('a dose time without tablets never alerts', () => {
  const f = homeFixture({ now: D(13, 0), times: ['11:00', '12:30', '18:30'], plan: [{ name: 'A', morning: 1, noon: 0, evening: 0 }] });
  f.s().checkDoseAlerts();
  assert.equal(f.s().doseAlertIndex, 0);
  f.s().handleDoseSkip();
  f.s().openDoseAlert(1);
  assert.equal(f.s().doseAlertIndex, null);
});

test('yesterday\'s answers do not silence today', () => {
  const f = homeFixture({ now: D(18, 40), slotState: { date: '2026-11-27', resolved: { 2: 'taken' } } });
  f.s().checkDoseAlerts();
  assert.equal(f.s().doseAlertIndex, 2);
  assert.equal(f.s()._slotState.date, '2026-11-28');
});

test('an evening alert answered after midnight is recorded for the evening it belongs to', () => {
  const f = homeFixture({ now: D(23, 50), times: ['08:30', '12:30', '23:30'] });
  f.s().checkDoseAlerts();
  assert.equal(f.s().doseAlertIndex, 2);
  f.setClock(D(0, 10, 29));
  f.s().handleDoseConfirm('evening', [{ name: 'Slot #1', qty: 2 }]);
  const rec = f.s().history[0];
  assert.equal(rec.scheduledFor, '2026-11-28');
  // Today's (29th) sheet is fresh: tonight's evening dose is still to come.
  assert.deepEqual(plain(f.s()._slotState), { date: '2026-11-29', resolved: {} });
});

test('Taken resolves the slot, tells native, and offers Undo that asks again', async () => {
  const f = homeFixture({ now: D(13, 0), times: ['11:00', '12:30', '18:30'] });
  f.s().checkDoseAlerts();
  f.s().handleDoseConfirm('noon', [{ name: 'Slot #1', qty: 1 }]);
  assert.equal(f.s().history.length, 1);
  assert.equal(f.s()._slotState.resolved[1], 'taken');
  assert.equal(f.s().snackbar.undo, true);
  assert.deepEqual(plain(f.calls.answered.at(-1)), ['2026-11-28', [1]]);
  await f.flush();
  assert.equal(f.s().doseAlertIndex, 0); // the flush moves on to the 11:00 dose
  f.s().handleDoseSkip();
  f.s().undoLastAnswer(); // undo the skip of 11:00
  assert.equal(f.s()._slotState.resolved[0], undefined);
  assert.equal(f.s().doseAlertIndex, 0);
  assert.equal(f.s().snackbar, null);
});

test('Remind me later: quiet for the snooze, a native alarm is armed, then asked again', () => {
  const f = homeFixture({ now: D(13, 0), times: ['11:00', '12:30', '18:30'] });
  f.s().checkDoseAlerts();
  f.s().snoozeDoseAlert();
  assert.equal(f.s().doseAlertIndex, null);
  assert.equal(f.calls.snooze.length, 1);
  assert.equal(f.calls.snooze[0][0], 1);
  assert.equal(f.calls.snooze[0][1], D(13, 5).getTime());
  assert.match(f.s().snackbar.text, /13:05/);
  assert.equal(f.s().snackbar.undo, false);
  f.s().checkDoseAlerts();
  assert.equal(f.s().doseAlertIndex, 0); // 12:30 snoozed → the older due 11:00 dose
  f.s().snoozeDoseAlert();
  f.advance(5 * 60_000);
  f.s().checkDoseAlerts();
  assert.equal(f.s().doseAlertIndex, 1);
});

test('alerts arriving behind another popup queue up and come one after another', async () => {
  const f = homeFixture({ now: D(19, 0) });
  f.s().openLabelPicker('Slot #1');
  for (const s of [2, 1, 2]) f.s().openDoseAlert(s);
  assert.equal(f.s().doseAlertIndex, null);
  assert.deepEqual([...f.s()._pendingDoseAlerts], [2, 1]);
  f.s().closeLabelPicker();
  await f.flush();
  assert.equal(f.s().doseAlertIndex, 2);
  f.s().handleDoseSkip();
  f.s().dismissSnackbar();
  await f.flush();
  assert.equal(f.s().doseAlertIndex, 1);
});

test('a disclaimer on screen holds dose alerts until it closes', async () => {
  const f = homeFixture({ now: D(13, 0) });
  f.s().pushExternalModal();
  f.s().openDoseAlert(1);
  f.s().checkDoseAlerts();
  assert.equal(f.s().doseAlertIndex, null);
  f.s().popExternalModal();
  await f.flush();
  assert.equal(f.s().doseAlertIndex, 1);
});

test('edit mode does not block a due dose; the edit is still there afterwards', async () => {
  const f = homeFixture({ now: D(13, 0), times: ['11:00', '12:30', '18:30'] });
  f.s().setEditing(true);
  f.s().increment(0, 'morning');
  f.s().checkDoseAlerts();
  assert.equal(f.s().doseAlertIndex, 1);
  f.s().handleDoseConfirm('noon', []);
  assert.equal(f.s().editing, true);
  assert.equal(f.s().data[0].morning, 2);
  // An open edit popup (tablet counter) does hold the alert.
  await f.flush();
  assert.equal(f.s().doseAlertIndex, 0);
  f.s().handleDoseSkip();
  f.s().openQtyPopup(0, 'noon');
  f.s().undoLastAnswer();
  assert.equal(f.s().doseAlertIndex, null);
  assert.deepEqual([...f.s()._pendingDoseAlerts], [0]);
});

test('time edits stay a draft until the pillbox ACKs the save; Undo restores them', async () => {
  const f = homeFixture({ now: D(7, 0) });
  f.s().setTimes(['01:00', '02:00', '03:00']); // not editing: ignored
  assert.deepEqual([...f.s().times], ['08:30', '12:30', '18:30']);

  f.s().setEditing(true);
  f.s().setTimes((prev) => prev.map((t, i) => (i === 0 ? '09:00' : t)));
  assert.deepEqual([...f.s().draftTimes], ['09:00', '12:30', '18:30']);
  assert.deepEqual([...f.s().times], ['08:30', '12:30', '18:30']);
  await f.flush();
  assert.equal(f.calls.sync.length, 0); // nothing re-armed from a draft
  assert.equal(f.stored['home:time'], undefined); // drafts are not persisted

  f.s().revertPendingEdit();
  assert.equal(f.s().draftTimes, null);
  assert.equal(f.s().editing, false);

  f.s().setEditing(true);
  f.s().setTimes((prev) => ['09:00', prev[1], prev[2]]);
  f.ble.result = false;
  await f.s().handleSave();
  assert.ok(f.s().sendError);
  assert.deepEqual([...f.s().times], ['08:30', '12:30', '18:30']);
  assert.equal(f.calls.sent[0].message.time[0], '09:00');

  f.s().dismissSendError();
  f.ble.result = true;
  await f.s().handleSave();
  assert.deepEqual([...f.s().times], ['09:00', '12:30', '18:30']);
  assert.equal(f.s().draftTimes, null);
  assert.equal(f.s().editing, false);
  assert.equal(f.stored['home:time'], JSON.stringify(['09:00', '12:30', '18:30']));
  await f.flush();
  assert.equal(f.calls.sync.length, 1); // one re-arm from committed times + plan
  assert.deepEqual(f.calls.sync[0][0], ['09:00', '12:30', '18:30']);
});

test('saving without the pillbox connected commits nothing', async () => {
  const f = homeFixture({ now: D(7, 0) });
  f.ble.connected = false;
  f.s().setEditing(true);
  f.s().setTimes(['10:00', '12:30', '18:30']);
  await f.s().handleSave();
  assert.equal(f.s().bluetoothRequiredPromptVisible, true);
  assert.deepEqual([...f.s().times], ['08:30', '12:30', '18:30']);
});

test('a notification for a dose already on screen or answered does nothing', () => {
  const f = homeFixture({ now: D(13, 0) });
  f.s().openDoseAlert(1);
  f.s().openDoseAlert(1);
  assert.deepEqual([...f.s()._pendingDoseAlerts], []);
  f.s().handleDoseConfirm('noon', []);
  f.s().dismissSnackbar();
  f.s().openDoseAlert(1);
  assert.equal(f.s().doseAlertIndex, null);
});
