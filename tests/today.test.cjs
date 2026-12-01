const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');

function load(file, mocks = {}) {
  const module = { exports: {} };
  const output = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  vm.runInNewContext(output.outputText, { module, exports: module.exports,
    require: (id) => Object.hasOwn(mocks, id) ? mocks[id] : require(id) }, { filename: file });
  return module.exports;
}

const pad = (n) => String(n).padStart(2, '0');
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const NOW = new Date(2026, 10, 28, 13, 0); // 13:00

// helpers.ts pulls in native modules; give today.ts only the pure time helpers.
const helpers = {
  minutesOfDay: (d = new Date()) => d.getHours() * 60 + d.getMinutes(),
  timeToMinutes: (t) => { const m = /^(\d{1,2}):(\d{2})$/.exec(t); return m ? +m[1] * 60 + +m[2] : null; },
  todayKey: () => dayKey(NOW),
};
const today = load('components/home/today.ts', {
  './helpers': helpers,
  './types': load('components/home/types.ts'),
  './reminderLogic': load('components/home/reminderLogic.ts'),
  react: { useEffect() {}, useState: (v) => [typeof v === 'function' ? v() : v, () => {}] },
});

const TIMES = ['08:30', '12:30', '18:30'];
const PLAN = [
  { name: 'Slot #1', morning: 1, noon: 0, evening: 2 },
  { name: 'Slot #2', morning: 0, noon: 1, evening: 0 },
];
const state = (resolved = {}, date = dayKey(NOW)) => ({ date, resolved });

test('each dose time gets taken / due / upcoming from the answers and the clock', () => {
  const day = today.summarizeDay(TIMES, PLAN, state({ 0: 'taken' }), NOW);
  assert.deepEqual([...day.map((s) => s.status)], ['taken', 'due', 'upcoming']);
  assert.deepEqual(JSON.parse(JSON.stringify(day[2].pills)), [{ name: 'Slot #1', qty: 2 }]);
});

test('answers from yesterday do not mark today\'s doses as taken', () => {
  const day = today.summarizeDay(TIMES, PLAN, state({ 0: 'taken' }, '2026-11-27'), NOW);
  assert.equal(day[0].status, 'missed'); // 08:30 is past the 180 min catch-up window
});

test('a dose waiting for an answer comes before a later one', () => {
  const next = today.pickNextDose(today.summarizeDay(TIMES, PLAN, state({ 0: 'taken' }), NOW));
  assert.equal(next.slot.index, 1);
  assert.equal(next.tomorrow, false);
});

test('when today is finished the next dose is tomorrow\'s first one with tablets', () => {
  const late = new Date(2026, 10, 28, 22, 0);
  const day = today.summarizeDay(TIMES, PLAN, state({ 0: 'taken', 1: 'skipped', 2: 'taken' }), late);
  const next = today.pickNextDose(day);
  assert.equal(next.slot.index, 0);
  assert.equal(next.tomorrow, true);
  assert.equal(today.formatCountdown(next.slot.minutes, true, late), 'in 10 h 30 min');
});

test('dose times without tablets are never offered as the next dose', () => {
  const plan = [{ name: 'Slot #1', morning: 0, noon: 0, evening: 1 }];
  const next = today.pickNextDose(today.summarizeDay(TIMES, plan, state(), NOW));
  assert.equal(next.slot.index, 2);
  assert.equal(today.pickNextDose(today.summarizeDay(TIMES, [{ name: 'x', morning: 0, noon: 0, evening: 0 }], state(), NOW)), null);
});

test('countdown wording', () => {
  assert.equal(today.formatCountdown(13 * 60 + 45, false, NOW), 'in 45 min');
  assert.equal(today.formatCountdown(15 * 60, false, NOW), 'in 2 h');
  assert.equal(today.tabletsLabel(1), '1 tablet');
  assert.equal(today.tabletsLabel(3), '3 tablets');
});

// Reminder tests live in their own files; the npm script runs this one.
require('./reminders-logic.test.cjs');
require('./reminders-home-store.test.cjs');
