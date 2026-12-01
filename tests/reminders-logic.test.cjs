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
  assert.deepEqual(plain(logic.rollSheets(old, null, '2026-11-28').today), { date: '2026-11-28', resolved: {} });
  assert.equal(logic.rollSheets(old, null, '2026-11-27').today, old);
});

test('an answer is recorded on the sheet of the dose\'s own day, never the next day', () => {
  const sheets = { today: { date: '2026-11-28', resolved: {} }, prev: null };
  // Opened on the 28th, answered on the 28th.
  assert.deepEqual(plain(logic.answerDose(sheets, 2, 'taken', '2026-11-28')),
    { today: { date: '2026-11-28', resolved: { 2: 'taken' } }, prev: null });
  // Opened on the 28th at 23:50, answered at 00:10 on the 29th: it goes on
  // the 28th's sheet, tonight's evening dose (29th) stays unanswered.
  const after = logic.rollSheets(sheets.today, null, '2026-11-29');
  assert.deepEqual(plain(after), { today: { date: '2026-11-29', resolved: {} }, prev: { date: '2026-11-28', resolved: {} } });
  const answered = logic.answerDose(after, 2, 'taken', '2026-11-28');
  assert.deepEqual(plain(answered.today), { date: '2026-11-29', resolved: {} });
  assert.deepEqual(plain(answered.prev), { date: '2026-11-28', resolved: { 2: 'taken' } });
  assert.equal(logic.isAnswered(answered, 2, '2026-11-28'), true);
  assert.equal(logic.isAnswered(answered, 2, '2026-11-29'), false);
  // Older than yesterday: no sheet, nothing changes.
  assert.equal(logic.answerDose(after, 2, 'taken', '2026-11-27'), after);
});

test('the day roll keeps yesterday\'s sheet only', () => {
  const d27 = { date: '2026-11-27', resolved: { 0: 'taken' } };
  const d28 = { date: '2026-11-28', resolved: { 1: 'skipped' } };
  assert.deepEqual(plain(logic.rollSheets(d28, d27, '2026-11-29')), { today: { date: '2026-11-29', resolved: {} }, prev: d28 });
  assert.deepEqual(plain(logic.rollSheets(d27, null, '2026-11-29')), { today: { date: '2026-11-29', resolved: {} }, prev: null });
  const same = logic.rollSheets(d28, d27, '2026-11-28');
  assert.equal(same.today, d28);
  assert.equal(same.prev, d27);
  // Restart after midnight: the persisted "today" sheet is yesterday's.
  assert.equal(logic.rollSheets({ date: '2026-11-29', resolved: {} }, d28, '2026-11-29').prev, d28);
  assert.equal(logic.rollSheets({ date: '2026-11-30', resolved: {} }, d28, '2026-11-30').prev, null);
});

test('undo removes only an answer that is still on its day\'s sheet', () => {
  const sheet = { date: '2026-11-28', resolved: { 0: 'taken', 1: 'skipped' } };
  const prev = { date: '2026-11-27', resolved: { 2: 'taken' } };
  const sheets = { today: sheet, prev };
  assert.deepEqual(plain(logic.answerDose(sheets, 1, null, '2026-11-28').today), { date: '2026-11-28', resolved: { 0: 'taken' } });
  assert.deepEqual(plain(logic.answerDose(sheets, 2, null, '2026-11-27')), { today: sheet, prev: { date: '2026-11-27', resolved: {} } });
  assert.equal(logic.answerDose(sheets, 1, null, '2026-11-26'), sheets);
  assert.deepEqual([...logic.resolvedSlotList(sheet)], [0, 1]);
});

// ─── Which day a reminder belongs to ─────────────────────────────────────────

test('calendar day helpers', () => {
  assert.equal(logic.dayKeyOf(at(0, 0, 0, 2)), '2026-11-02');
  assert.equal(logic.previousDay('2026-12-02'), '2026-12-01');
  assert.equal(logic.previousDay('2026-12-01'), '2026-11-30');
  assert.equal(logic.previousDay('2027-01-01'), '2026-12-31');
  assert.equal(logic.minutesSinceOccurrence('2026-11-28', 23 * 60 + 58, at(0, 8, 0, 29)), 10);
  assert.equal(logic.minutesSinceOccurrence('2026-11-28', 8 * 60, at(7, 30)), -30);
});

test('a reminder firing after midnight is for yesterday\'s dose of that time', () => {
  const evening = 23 * 60 + 58;
  // Re-notify of the 23:58 dose at 00:08 → the 28th, not the 29th.
  assert.equal(logic.occurrenceDayFor(evening, at(0, 8, 0, 29)), '2026-11-28');
  assert.equal(logic.occurrenceDayFor(evening, at(23, 58, 0, 28)), '2026-11-28');
  // Delivered a moment before the minute: still that dose.
  assert.equal(logic.occurrenceDayFor(8 * 60 + 30, at(8, 29, 59, 28) + 500), '2026-11-28');
  assert.equal(logic.occurrenceDayFor(8 * 60 + 30, at(8, 0, 0, 28)), '2026-11-27');
  assert.equal(logic.occurrenceDayFor(null, at(9, 0, 0, 28)), '2026-11-28');
});

test('yesterday\'s dose can be asked about only within the catch-up window', () => {
  const evening = 23 * 60 + 58;
  assert.equal(logic.canAskFor('2026-11-29', '2026-11-29', evening, at(0, 8, 0, 29), 180), true);
  assert.equal(logic.canAskFor('2026-11-28', '2026-11-29', evening, at(0, 8, 0, 29), 180), true);
  assert.equal(logic.canAskFor('2026-11-28', '2026-11-29', evening, at(3, 0, 0, 29), 180), false); // 182 min
  assert.equal(logic.canAskFor('2026-11-28', '2026-11-29', 8 * 60, at(9, 0, 0, 29), 180), false); // 25 h
  assert.equal(logic.canAskFor('2026-11-27', '2026-11-29', evening, at(0, 8, 0, 29), 180), false);
  assert.equal(logic.canAskFor('2026-11-28', '2026-11-29', null, at(0, 8, 0, 29), 180), false);
});

// ─── Pending queue ───────────────────────────────────────────────────────────

test('pending alerts queue once per dose (slot AND day), in order, skipping ones no longer askable', () => {
  let q = [];
  const a = (slot, date = '2026-11-28') => ({ slot, date });
  for (const p of [a(2), a(0), a(2), a(0, '2026-11-27')]) q = logic.enqueuePending(q, p);
  assert.deepEqual(plain(q), [a(2), a(0), a(0, '2026-11-27')]);
  const r = logic.takePending(q, (p) => p.slot !== 2);
  assert.deepEqual(plain(r.next), a(0));
  assert.deepEqual(plain(r.rest), [a(0, '2026-11-27')]);
  assert.equal(logic.takePending([], () => true).next, null);
  assert.deepEqual(plain(logic.dropPending(q, a(0))), [a(2), a(0, '2026-11-27')]);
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

test('a re-notify after midnight belongs to yesterday\'s dose; yesterday\'s answer stops it', () => {
  // Evening 23:58 on the 28th, answered at 00:00:41 on the 29th; then the app
  // pushes the 29th's (empty) sheet. The 00:08 re-notify must stay silent.
  let book = {};
  book = sched.setResolvedDay(book, '2026-11-28', [2]);
  book = sched.setResolvedDay(book, '2026-11-29', []);
  const isResolved = (day) => sched.isResolvedOn(book, 2, day);
  const followUp = sched.decideFollowUp({ hour: 23, minute: 58, now: at(0, 8, 0, 29), occurrence: '2026-11-28@23:58', isResolved });
  assert.deepEqual(plain(followUp), { post: false, day: '2026-11-28' });
  // Tonight's evening dose (29th) is NOT answered: it still rings.
  const tonight = sched.decideDailyFire({ hour: 23, minute: 58, now: at(23, 58, 0, 29), lastFired: '2026-11-28@23:58', isResolved });
  assert.equal(tonight.post, true);
  assert.equal(tonight.key, '2026-11-29@23:58');
  // Unanswered: the re-notify posts, as yesterday's dose.
  assert.deepEqual(plain(sched.decideFollowUp({ hour: 23, minute: 58, now: at(0, 8, 0, 29), occurrence: '2026-11-28@23:58', isResolved: () => false })),
    { post: true, day: '2026-11-28' });
});

test('answers are kept per day (newest three) and cancel only that day\'s reminder', () => {
  let book = {};
  for (const d of ['2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29']) book = sched.setResolvedDay(book, d, [0]);
  assert.deepEqual(Object.keys(book).sort(), ['2026-11-27', '2026-11-28', '2026-11-29']);
  book = sched.setResolvedDay(book, '2026-11-29', [2, 1]);
  assert.deepEqual(plain(book['2026-11-29']), [1, 2]);
  assert.equal(sched.isResolvedOn(book, 0, '2026-11-28'), true);
  assert.equal(sched.isResolvedOn(book, 0, '2026-11-29'), false);
  // Yesterday's answer: yesterday's follow-up / notification goes, today's stays.
  assert.equal(sched.cancelsForDay('2026-11-28', '2026-11-29', '2026-11-28'), true);
  assert.equal(sched.cancelsForDay('2026-11-29', '2026-11-29', '2026-11-28'), false);
  // Armed / posted by an older build (no day recorded): the slot's latest dose.
  assert.equal(sched.cancelsForDay(null, '2026-11-28', '2026-11-28'), true);
  assert.equal(sched.cancelsForDay(null, '2026-11-29', '2026-11-28'), false);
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
