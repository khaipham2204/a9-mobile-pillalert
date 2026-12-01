// Pure reminder rules: components/home/reminderLogic.ts and the JS mirror of
// the Kotlin alarm rules (modules/pillalert-alarms/schedule.ts).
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
    Date, Math, console, ...globals }, { filename: file });
  return module.exports;
}
const plain = (v) => JSON.parse(JSON.stringify(v));

const logic = load('components/home/reminderLogic.ts');
const sched = load('modules/pillalert-alarms/schedule.ts');

const at = (h, m, s = 0, day = 28) => new Date(2026, 10, day, h, m, s).getTime();

// ─── Due window ──────────────────────────────────────────────────────────────

const due = (over) => logic.pickDueSlot({
  slotMinutes: [690, 750, 1110], active: [true, true, true], resolved: {},
  snoozedUntil: {}, nowMs: at(13, 0), nowMin: 13 * 60, catchUpCap: 180, ...over,
});

test('due window: the latest due slot wins; future and too-late slots never do', () => {
  assert.equal(due({}), 1); // 11:30 and 12:30 due → 12:30
  assert.equal(due({ nowMin: 12 * 60 + 29 }), 0); // 12:30 not yet due
  assert.equal(due({ nowMin: 16 * 60 }), -1); // 12:30 is 210 min late > 180
  assert.equal(due({ nowMin: 16 * 60, catchUpCap: Infinity }), 1); // first launch
  assert.equal(due({ active: [true, false, true] }), 0); // no tablets at noon
  assert.equal(due({ slotMinutes: [690, null, 1110] }), 0); // junk time
});

test('answered and snoozed slots are not due', () => {
  assert.equal(due({ resolved: { 1: 'taken' } }), 0);
  assert.equal(due({ snoozedUntil: { 1: at(13, 5) } }), 0);
  assert.equal(due({ snoozedUntil: { 1: at(12, 59) } }), 1); // snooze over
});

// ─── Day sheet ───────────────────────────────────────────────────────────────

test('a new day starts with a clean answer sheet', () => {
  const old = { date: '2026-11-27', resolved: { 0: 'taken' } };
  assert.deepEqual(plain(logic.rollOverDay(old, '2026-11-28')), { date: '2026-11-28', resolved: {} });
  assert.equal(logic.rollOverDay(old, '2026-11-27'), old);
});

test('an answer is recorded for the day the alert opened, not the day it was given', () => {
  const sheet = { date: '2026-11-28', resolved: {} };
  // Opened on the 28th, answered on the 28th.
  assert.deepEqual(plain(logic.resolveSlotForDate(sheet, 2, 'taken', '2026-11-28', '2026-11-28')),
    { date: '2026-11-28', resolved: { 2: 'taken' } });
  // Opened on the 28th at 23:50, answered at 00:10 on the 29th: tonight's
  // evening dose (29th) must stay unanswered.
  assert.deepEqual(plain(logic.resolveSlotForDate(sheet, 2, 'taken', '2026-11-28', '2026-11-29')),
    { date: '2026-11-29', resolved: {} });
});

test('undo removes only an answer that is still on the sheet', () => {
  const sheet = { date: '2026-11-28', resolved: { 0: 'taken', 1: 'skipped' } };
  assert.deepEqual(plain(logic.unresolveSlot(sheet, 1, '2026-11-28')), { date: '2026-11-28', resolved: { 0: 'taken' } });
  assert.equal(logic.unresolveSlot(sheet, 1, '2026-11-27'), sheet);
  assert.deepEqual([...logic.resolvedSlotList(sheet)], [0, 1]);
});

// ─── Pending queue ───────────────────────────────────────────────────────────

test('pending alerts queue once each, in order, skipping ones no longer askable', () => {
  let q = [];
  for (const s of [2, 0, 2]) q = logic.enqueuePending(q, s);
  assert.deepEqual([...q], [2, 0]);
  const r = logic.takePending(q, (s) => s !== 2);
  assert.equal(r.slot, 0);
  assert.deepEqual([...r.rest], []);
  assert.equal(logic.takePending([], () => true).slot, null);
});

// ─── Draft times ─────────────────────────────────────────────────────────────

test('time validation and changed slots', () => {
  for (const t of ['00:00', '8:05', '23:59']) assert.equal(logic.isValidTime(t), true);
  for (const t of ['24:00', '08:60', 'bad', null, '-1:00']) assert.equal(logic.isValidTime(t), false);
  assert.deepEqual([...logic.changedSlots(['08:30', '12:30', '18:30'], ['08:30', '13:00', '18:30'])], [1]);
});

// ─── iOS notification date ───────────────────────────────────────────────────

test('notification dates in seconds (iOS) are normalised to ms', () => {
  const ms = at(8, 30);
  assert.equal(logic.normalizeNotificationTime(ms / 1000), ms);
  assert.equal(logic.normalizeNotificationTime(ms), ms);
  for (const v of [undefined, null, NaN, 0, -5, '123']) assert.equal(logic.normalizeNotificationTime(v), null);
});

// ─── Minute-aligned ticks ────────────────────────────────────────────────────

test('ticks land just after the minute boundary and never more than 30 s apart', () => {
  assert.equal(logic.nextTickDelay(at(8, 29, 45)), 15_250);
  assert.equal(logic.nextTickDelay(at(8, 29, 10)), 30_000); // capped
  assert.equal(logic.nextTickDelay(at(8, 29, 59) + 900), 350);
  assert.equal(logic.nextTickDelay(at(8, 30, 0)), 30_000);
  // Walk 5 minutes of ticks: every minute boundary is hit within 250 ms.
  let t = at(8, 29, 7) + 123;
  const hits = [];
  while (t < at(8, 34, 0)) {
    t += logic.nextTickDelay(t);
    if (t % 60_000 <= 250) hits.push(new Date(t).getMinutes());
  }
  assert.deepEqual(hits, [30, 31, 32, 33, 34]);
});

// ─── Reminder health banner ──────────────────────────────────────────────────

test('reminder issues: notifications first, channel only if notifications are on, then exact alarms', () => {
  const ok = { notifications: true, channel: true, exactAlarms: true, dndAccess: null };
  assert.deepEqual([...logic.reminderIssues(ok)], []);
  assert.deepEqual([...logic.reminderIssues({ ...ok, notifications: false, channel: false })], ['notifications']);
  assert.deepEqual([...logic.reminderIssues({ ...ok, channel: false, exactAlarms: false })], ['channel', 'exactAlarms']);
});

// ─── Native alarm rules (mirror of Reminders.kt ReminderTime) ────────────────

test('next trigger is strictly in the future; last occurrence is today or yesterday', () => {
  assert.equal(sched.nextTrigger(8, 30, at(8, 29)), at(8, 30));
  assert.equal(sched.nextTrigger(8, 30, at(8, 30)), at(8, 30, 0, 29));
  assert.equal(sched.lastOccurrenceAt(8, 30, at(9, 0)), at(8, 30));
  assert.equal(sched.lastOccurrenceAt(23, 0, at(0, 30, 0, 29)), at(23, 0, 0, 28));
  assert.equal(sched.occurrenceKey('2026-11-28', 8, 5), '2026-11-28@08:05');
});

test('a daily alarm posts once per occurrence, even when woken a little early', () => {
  const none = () => false;
  const first = sched.decideDailyFire({ hour: 8, minute: 30, now: at(8, 29, 59) + 980, lastFired: null, isResolved: none });
  assert.deepEqual(plain(first), { post: true, key: '2026-11-28@08:30', markFired: true });
  const again = sched.decideDailyFire({ hour: 8, minute: 30, now: at(8, 30, 5), lastFired: first.key, isResolved: none });
  assert.equal(again.post, false);
  // Answered today already (dose moved later after being taken): no post.
  const answered = sched.decideDailyFire({ hour: 10, minute: 0, now: at(10, 0), lastFired: null, isResolved: (d) => d === '2026-11-28' });
  assert.equal(answered.post, false);
  // Moved to a new time the same day: a new occurrence, it rings again.
  assert.equal(sched.decideDailyFire({ hour: 10, minute: 0, now: at(10, 0), lastFired: first.key, isResolved: none }).post, true);
});

test('boot catch-up posts a recently missed dose once, never an old or answered one', () => {
  const none = () => false;
  const base = { hour: 8, minute: 30, lastFired: null, isResolved: none };
  assert.equal(sched.decideCatchUp({ ...base, now: at(10, 0) }).post, true);
  assert.equal(sched.decideCatchUp({ ...base, now: at(11, 31) }).post, false); // > 3 h
  assert.equal(sched.decideCatchUp({ ...base, now: at(10, 0), lastFired: '2026-11-28@08:30' }).post, false);
  assert.equal(sched.decideCatchUp({ ...base, now: at(10, 0), isResolved: () => true }).post, false);
  // 23:00 dose, phone back on at 00:30: yesterday's occurrence is caught up.
  const late = sched.decideCatchUp({ ...base, hour: 23, minute: 0, now: at(0, 30, 0, 29) });
  assert.deepEqual(plain(late), { post: true, key: '2026-11-28@23:00' });
});

test('snooze / re-notify only fire for the occurrence they were armed for', () => {
  const occ = '2026-11-28@23:30';
  assert.equal(sched.followUpIsCurrent({ hour: 23, minute: 30, now: at(0, 5, 0, 29), occurrence: occ }), true);
  assert.equal(sched.followUpIsCurrent({ hour: 22, minute: 0, now: at(23, 40), occurrence: occ }), false); // moved
  assert.equal(sched.followUpIsCurrent({ hour: 23, minute: 30, now: at(23, 35, 0, 29), occurrence: occ }), false); // next day
  assert.equal(sched.MAX_RENOTIFY, 3);
  assert.equal(sched.RENOTIFY_MS, 10 * 60 * 1000);
});

// ─── startMinuteTicker (today.ts) ────────────────────────────────────────────

test('the in-app ticker re-arms a one-shot timer aligned to the minute', () => {
  let clock = at(8, 29, 45);
  const timers = [];
  const FakeDate = class extends Date {
    constructor(...a) { if (a.length) super(...a); else super(clock); }
    static now() { return clock; }
  };
  const today = load('components/home/today.ts', {
    './helpers': { minutesOfDay() {}, timeToMinutes() {}, todayKey() {} },
    './types': load('components/home/types.ts'),
    './reminderLogic': logic,
    react: { useEffect() {}, useState: (v) => [v, () => {}] },
  }, {
    Date: FakeDate,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {},
  });
  const ticks = [];
  const stop = today.startMinuteTicker(() => ticks.push(new FakeDate(clock).getMinutes()));
  assert.equal(timers[0].ms, 15_250);
  clock += timers[0].ms; timers[0].fn();
  assert.deepEqual(ticks, [30]);
  assert.equal(timers[1].ms, 30_000);
  stop();
  clock += timers[1].ms; timers[1].fn();
  assert.deepEqual(ticks, [30]); // stopped
});
