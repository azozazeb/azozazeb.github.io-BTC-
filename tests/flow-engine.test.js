// Tests for the calculation engine embedded in flow/index.html.
// Run: node --test tests/
'use strict';
const test = require('node:test');
const strict = require('node:assert/strict');
// engine objects come from another vm realm → compare structurally via JSON
const plain = x => JSON.parse(JSON.stringify(x));
const assert = Object.assign(Object.create(strict), { deepEqual: (a, b, m) => strict.deepEqual(plain(a), plain(b), m) });
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'flow', 'index.html'), 'utf8');
const src = html.match(/<script id="engine">([\s\S]*?)<\/script>/)[1];
const ctx = { console };
vm.createContext(ctx);
vm.runInContext(src, ctx);
const E = ctx.FlowEngine;
const { D } = E;

// 2026-11-20 is a Friday (week = Friday → Thursday). 2026-11-23 is a Monday.
const START = '2026-11-20';
const FAR = '2027-03-01'; // "today" far ahead so every test day is in the past

function mk(settings = {}) {
  const st = E.createState(START);
  Object.assign(st.settings, settings);
  return st;
}
let n = 0;
const exp = (st, date, amount, account = 'daily') => st.transactions.push({ id: 'e' + n++, type: 'expense', amount, date, note: '', account });
const avail = (r, k) => r.byKey[k].available / 100;
const run = (st, today = FAR) => E.compute(st, today);
const day = (k, i) => D.add(k, i);
const MON = '2026-11-23';

/* ------------------------------------------------------------------ */
test('no spending: every day gets the full base injection', () => {
  const r = run(mk());
  for (let i = 0; i < 10; i++) assert.equal(avail(r, day(START, i)), 50);
});

test('1) small overspend → deducted from next day only (default)', () => {
  const st = mk(); exp(st, MON, 65);
  const r = run(st);
  const d = r.byKey[MON];
  assert.equal(d.deficit, 1500);
  assert.deepEqual(d.allocs.map(a => [a.key, a.c]), [[day(MON, 1), 1500]]);
  assert.equal(avail(r, day(MON, 1)), 35);
  assert.equal(avail(r, day(MON, 2)), 50);
  // the deduction carries its source so the UI can say "بسبب تجاوز يوم الاثنين"
  assert.deepEqual(r.byKey[day(MON, 1)].deductions.map(x => [x.src, x.c]), [[MON, 1500]]);
});

test('2) large overspend, next-day mode, min ON (20): days stop at 20 and spill forward', () => {
  const st = mk(); exp(st, MON, 250); // deficit 200, capacity per day = 50-20 = 30
  const r = run(st);
  const got = [1, 2, 3, 4, 5, 6, 7, 8].map(i => avail(r, day(MON, i)));
  assert.deepEqual(got, [20, 20, 20, 20, 20, 20, 30, 50]);
  assert.equal(r.byKey[MON].extended, true);
  assert.equal(r.byKey[MON].unrecovered, 0);
  const total = r.byKey[MON].allocs.reduce((a, x) => a + x.c, 0);
  assert.equal(total, 20000);
});

test('3) large overspend, next-day mode, min OFF: days go down to 0', () => {
  const st = mk({ minDaily: { enabled: false, value: 20 } }); exp(st, MON, 250);
  const r = run(st);
  const got = [1, 2, 3, 4, 5].map(i => avail(r, day(MON, i)));
  assert.deepEqual(got, [0, 0, 0, 0, 50]);
});

test('4) large overspend spread over 3 days, min ON vs OFF', () => {
  const on = mk({ deficit: { mode: 'spread', days: 3 } }); exp(on, MON, 250);
  const rOn = run(on);
  // share 66.67 > capacity 30 → 30,30,30 inside the period, then 30,30,30,20 after it
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8].map(i => avail(rOn, day(MON, i))), [20, 20, 20, 20, 20, 20, 30, 50]);
  assert.equal(rOn.byKey[MON].allocs.filter(a => a.ext).length, 4);

  const off = mk({ deficit: { mode: 'spread', days: 3 }, minDaily: { enabled: false, value: 20 } }); exp(off, MON, 250);
  const rOff = run(off);
  // capacity 50 → 50,50,50 inside the period, remaining 50 on the 4th day
  assert.deepEqual([1, 2, 3, 4, 5].map(i => avail(rOff, day(MON, i))), [0, 0, 0, 0, 50]);
});

test('4b) spread with remainder is split to the halala and sums exactly', () => {
  const st = mk({ deficit: { mode: 'spread', days: 3 } }); exp(st, MON, 60); // deficit 10.00 / 3
  const r = run(st);
  assert.deepEqual(r.byKey[MON].allocs.map(a => a.c), [334, 333, 333]);
  assert.deepEqual([1, 2, 3].map(i => avail(r, day(MON, i))), [46.66, 46.67, 46.67]);
});

test('5) two consecutive overspends (next-day mode): the second is measured against the reduced day', () => {
  const st = mk(); exp(st, MON, 80); exp(st, day(MON, 1), 40);
  const r = run(st);
  assert.equal(r.byKey[MON].deficit, 3000);
  assert.equal(avail(r, day(MON, 1)), 20);           // 50 - 30
  assert.equal(r.byKey[day(MON, 1)].deficit, 2000);  // spent 40 of 20
  assert.equal(avail(r, day(MON, 2)), 30);           // 50 - 20
  assert.equal(avail(r, day(MON, 3)), 50);
});

test('5b) two consecutive overspends with spread(3): deductions stack per day', () => {
  const st = mk({ deficit: { mode: 'spread', days: 3 } }); exp(st, MON, 80); exp(st, day(MON, 1), 60);
  const r = run(st);
  // Day1 deficit 30 → 10 on each of D+1..D+3 ; D+1 available 40, spent 60 → deficit 20 → 6.67/6.67/6.66 on D+2..D+4
  assert.equal(avail(r, day(MON, 1)), 40);
  assert.equal(r.byKey[day(MON, 1)].deficit, 2000);
  assert.equal(avail(r, day(MON, 2)), 33.33);
  assert.equal(avail(r, day(MON, 3)), 33.33);
  assert.equal(avail(r, day(MON, 4)), 43.34);
});

test('5c) consecutive overspends respect the min floor across stacked deductions', () => {
  const st = mk(); exp(st, MON, 100); exp(st, day(MON, 1), 100);
  const r = run(st);
  // D: deficit 50 → 30 on D+1, 20 on D+2. D+1: available 20, spent 100 → deficit 80.
  // D+2 already has 20 deducted → only 10 more fits, then 30, 30, 10 …
  assert.equal(avail(r, day(MON, 1)), 20);
  assert.equal(r.byKey[day(MON, 1)].deficit, 8000);
  for (let i = 2; i <= 4; i++) assert.equal(avail(r, day(MON, i)), 20);
  assert.equal(avail(r, day(MON, 5)), 40);
  for (let i = 1; i <= 30; i++) assert.ok(avail(r, day(MON, i)) >= 20, 'never below min');
});

test('6) min toggle: same data, recalculated immediately', () => {
  const st = mk(); exp(st, MON, 150);
  const a = run(st);
  st.settings.minDaily.enabled = false;
  const b = run(st);
  assert.deepEqual([1, 2, 3, 4].map(i => avail(a, day(MON, i))), [20, 20, 20, 40]);
  assert.deepEqual([1, 2, 3].map(i => avail(b, day(MON, i))), [0, 0, 50]);
});

test('week mode: rest of current week (Fri→Thu); on Thursday falls back to next day', () => {
  const st = mk({ deficit: { mode: 'week', days: 7 } }); exp(st, MON, 80); // Tue, Wed, Thu remain
  const r = run(st);
  assert.deepEqual(r.byKey[MON].allocs.map(a => [a.key, a.c]), [['2026-11-24', 1000], ['2026-11-25', 1000], ['2026-11-26', 1000]]);
  const st2 = mk({ deficit: { mode: 'week', days: 7 } }); exp(st2, '2026-11-26', 60);
  const r2 = run(st2);
  assert.equal(r2.byKey['2026-11-26'].fallback, true);
  assert.equal(avail(r2, '2026-11-27'), 40);
});

test('manual dates, per-deficit override and later edit / cancel', () => {
  const st = mk(); exp(st, MON, 110); // deficit 60
  st.plans[MON] = { mode: 'manual', dates: ['2026-11-25', '2026-11-28'] };
  let r = run(st);
  assert.equal(avail(r, '2026-11-24'), 50);
  assert.equal(avail(r, '2026-11-25'), 20);
  assert.equal(avail(r, '2026-11-28'), 20);
  // edit later → spread over 14 days
  st.plans[MON] = { mode: 'spread', days: 14 };
  r = run(st);
  assert.equal(r.byKey[MON].allocs.length, 14);
  assert.equal(avail(r, '2026-11-25'), 45.71);
  // cancel → nothing deducted, weekly absorbs it
  st.plans[MON] = { mode: 'none' };
  r = run(st);
  assert.equal(r.byKey[MON].waived, 6000);
  for (let i = 1; i < 20; i++) assert.equal(avail(r, day(MON, i)), 50);
  // manual with extension after the last chosen day (min ON)
  st.plans[MON] = { mode: 'manual', dates: ['2026-11-25'] };
  r = run(st);
  assert.deepEqual(r.byKey[MON].allocs.map(a => [a.key, a.c, a.ext]), [['2026-11-25', 3000, false], ['2026-11-26', 3000, true]]);
});

test('default mode change applies to deficits without an override only', () => {
  const st = mk(); exp(st, MON, 80); exp(st, '2026-12-01', 80);
  st.plans[MON] = { mode: 'next' };
  st.settings.deficit = { mode: 'spread', days: 3 };
  const r = run(st);
  assert.equal(r.byKey[MON].allocs.length, 1);
  assert.equal(r.byKey['2026-12-01'].allocs.length, 3);
});

test('min value ≥ daily injection: nothing can be deducted → reported as unrecovered, no hang', () => {
  const st = mk({ minDaily: { enabled: true, value: 60 } }); exp(st, MON, 70);
  const r = run(st);
  assert.equal(r.byKey[MON].unrecovered, 2000);
  assert.equal(avail(r, day(MON, 1)), 50);
});

test('account flows: weekly injection on Friday, daily injection, overflow cascades up and out as saved', () => {
  const st = mk({ opening: { daily: 0, weekly: 0 } });
  let r = run(st, '2026-11-26'); // Thu, end of first week, no spending
  assert.deepEqual(r.balances, { daily: 10000, weekly: 25000 });
  assert.equal(r.saved.total, 0);
  r = run(st, '2026-11-27'); // next Friday: +350 → weekly 600 → 250 above cap leaves as saved
  assert.deepEqual(r.balances, { daily: 10000, weekly: 35000 });
  assert.equal(r.saved.total, 25000);
  assert.equal(r.saved.week, 25000);
});

test('overspend is fronted by the weekly account and repaid by future deductions', () => {
  const st = mk({ opening: { daily: 0, weekly: 350 } });
  exp(st, MON, 80); // deficit 30, repaid next day
  const r = run(st, '2026-11-24');
  const total = r.balances.daily + r.balances.weekly + r.saved.total;
  assert.equal(total, 35000 + r.injectedIn - 8000);
  assert.ok(r.balances.daily >= 0);
});

test('conservation holds with transfers and weekly-account expenses', () => {
  const st = mk();
  exp(st, MON, 120); exp(st, '2026-11-29', 30, 'weekly'); exp(st, '2026-12-02', 15);
  st.transactions.push({ id: 't1', type: 'transfer', amount: 40, date: '2026-11-28', from: 'weekly', to: 'daily', note: '' });
  const r = run(st, '2026-12-10');
  const total = r.balances.daily + r.balances.weekly + r.saved.total;
  assert.equal(total, 35000 + r.injectedIn - (120 + 30 + 15) * 100);
  assert.equal(r.injectedIn, 3 * 35000); // Fridays 20/11, 27/11, 4/12
  assert.ok(r.balances.daily <= r.caps.daily);
  assert.ok(r.balances.weekly <= r.caps.weekly);
});

test('weekly view: totals, rating and carried deficit', () => {
  const st = mk(); exp(st, '2026-11-26', 70); // Thursday overspend 20 → carried into next week
  const r = run(st);
  const w1 = r.weeks.find(w => w.start === START), w2 = r.weeks.find(w => w.start === '2026-11-27');
  assert.equal(w1.available, 35000);
  assert.equal(w1.spent, 7000);
  assert.equal(w1.carriedOut, 2000);
  assert.equal(w1.rating, 'good');
  assert.equal(w2.carriedIn, 2000);
  assert.equal(w2.available, 33000);
  const st2 = mk(); for (let i = 0; i < 7; i++) exp(st2, day(START, i), 48);
  assert.equal(run(st2).weeks[0].rating, 'fair');   // 96% ≥ 80%
  const st3 = mk(); for (let i = 0; i < 7; i++) exp(st3, day(START, i), 60);
  assert.equal(run(st3).weeks[0].rating, 'bad');
});

test('day status: warn at alert % of effective available, over above it', () => {
  const st = mk(); exp(st, MON, 40); exp(st, day(MON, 1), 39);
  const r = run(st);
  assert.equal(r.byKey[MON].status, 'warn');           // 40/50 = 80%
  assert.equal(r.byKey[day(MON, 1)].status, 'ok');    // 39/50 = 78%
  st.settings.alertPct = 70;
  assert.equal(run(st).byKey[day(MON, 1)].status, 'warn');
});

test('month net = allowance − spending of the current month up to today', () => {
  const st = mk(); exp(st, MON, 40); exp(st, '2026-11-29', 10, 'weekly'); exp(st, '2026-12-01', 10);
  const r = run(st, '2026-11-30'); // 20/11 … 30/11 = 11 days × 50
  assert.equal(r.month.available, 55000);
  assert.equal(r.month.spent, 4000);
  assert.equal(r.month.weeklySpent, 1000);
  assert.equal(r.month.net, 50000);
});

test('future days show projected deductions from today\'s overspend', () => {
  const st = mk({ deficit: { mode: 'spread', days: 3 } }); exp(st, MON, 80);
  const r = run(st, MON);
  assert.equal(r.byKey[day(MON, 1)].isFuture, true);
  assert.equal(avail(r, day(MON, 1)), 40);
  assert.ok(r.days.length >= 22);
});

test('normalizeState: rejects garbage, fills defaults, cleans transactions & plans', () => {
  assert.throws(() => E.normalizeState('x', START));
  assert.throws(() => E.normalizeState({ foo: 1 }, START));
  const s = E.normalizeState({ settings: { caps: { daily: 120, reserve: 3000 }, commitments: { amount: 5 } }, transactions: [
    { type: 'expense', amount: 5, date: '2026-11-21' }, { type: 'bogus', amount: 5, date: '2026-11-21' }, { type: 'expense', amount: -1, date: '2026-11-21' },
    { type: 'income', amount: 500, date: '2026-11-21', account: 'reserve' }, { type: 'expense', amount: 5, date: '2026-11-21', account: 'commitments' },
    { type: 'transfer', amount: 5, date: '2026-11-21', from: 'reserve', to: 'weekly' }, { type: 'transfer', amount: 5, date: '2026-11-21', from: 'weekly', to: 'daily' }
  ], plans: { '2026-11-21': { mode: 'spread', days: 999 }, bad: { mode: 'next' } } }, START);
  assert.equal(s.settings.caps.daily, 120);
  assert.equal(s.settings.caps.weekly, 350);
  // old data from the 4-account version: income, reserve/commitments items are dropped
  assert.equal(s.transactions.length, 2);
  assert.equal(s.settings.caps.reserve, undefined);
  assert.equal(s.settings.commitments, undefined);
  assert.equal(s.transactions[0].account, 'daily');
  assert.deepEqual({ ...s.plans['2026-11-21'] }, { mode: 'spread', days: 365 });
  assert.equal(Object.keys(s.plans).length, 1);
});

/* ---------------- automatic vs confirmed injections ---------------- */
test('auto injections on (default): balances unchanged, nothing pending', () => {
  const st = mk({ opening: { daily: 0, weekly: 0 } });
  const r = run(st, '2026-11-26');
  assert.deepEqual(r.balances, { daily: 10000, weekly: 25000 });
  assert.equal(r.pending.days.length + r.pending.weeks.length, 0);
  assert.equal(r.byKey['2026-11-23'].inject, 'auto');
});

test('manual daily injection: days wait for confirmation, from the switch-off date onward', () => {
  const st = mk({ opening: { daily: 0, weekly: 0 } });
  st.settings.autoInject = { daily: false, weekly: true, dailySince: '2026-11-23', weeklySince: '' };
  let r = run(st, '2026-11-24');
  // 20,21,22 auto (150 to daily); 23 and 24 pending
  assert.deepEqual(r.pending.days, ['2026-11-23', '2026-11-24']);
  assert.equal(r.pending.dailyTotal, 10000);
  assert.equal(r.balances.daily, 10000);           // 150 injected, 50 overflowed up to weekly
  assert.equal(r.balances.weekly, 35000 - 15000 + 5000);
  assert.equal(r.byKey['2026-11-25'].inject, 'future');
  // confirming a day moves its available amount (same as auto)
  st.confirmed.daily['2026-11-23'] = true;
  r = run(st, '2026-11-24');
  assert.equal(r.byKey['2026-11-23'].inject, 'confirmed');
  assert.deepEqual(r.pending.days, ['2026-11-24']);
  st.confirmed.daily['2026-11-24'] = true;
  const auto = mk({ opening: { daily: 0, weekly: 0 } });
  assert.deepEqual(run(st, '2026-11-24').balances, run(auto, '2026-11-24').balances);
});

test('manual daily injection amount follows the effective available (after deductions)', () => {
  const st = mk();
  st.settings.autoInject = { daily: false, weekly: true, dailySince: START, weeklySince: '' };
  exp(st, MON, 65); // deficit 15 → next day available 35
  const r = run(st, day(MON, 1));
  assert.ok(r.pending.days.includes(day(MON, 1)));
  const tue = r.byKey[day(MON, 1)];
  assert.equal(tue.available, 3500);
  assert.equal(tue.inject, 'pending');
});

test('manual weekly injection: Friday waits for confirmation; spending still recorded', () => {
  const st = mk({ opening: { daily: 0, weekly: 0 } });
  st.settings.autoInject = { daily: true, weekly: false, dailySince: '', weeklySince: START };
  let r = run(st, '2026-11-21');
  assert.deepEqual(r.pending.weeks, [START]);
  assert.equal(r.pending.weeklyTotal, 35000);
  assert.equal(r.balances.weekly, -10000);  // daily still fed from weekly → weekly goes negative until confirmed
  st.confirmed.weekly[START] = true;
  r = run(st, '2026-11-21');
  assert.equal(r.pending.weeks.length, 0);
  assert.equal(r.balances.weekly, 25000);
  assert.equal(r.weeks[0].inject, 'confirmed');
});

test('re-enabling auto injects everything that was pending', () => {
  const st = mk();
  st.settings.autoInject = { daily: false, weekly: false, dailySince: START, weeklySince: START };
  const off = run(st, '2026-11-24');
  assert.equal(off.pending.days.length, 5);
  assert.equal(off.pending.weeks.length, 1);
  st.settings.autoInject.daily = true; st.settings.autoInject.weekly = true;
  const on = run(st, '2026-11-24');
  assert.equal(on.pending.days.length + on.pending.weeks.length, 0);
  assert.deepEqual(on.balances, run(mk(), '2026-11-24').balances);
});

test('normalizeState keeps valid confirmations and drops junk', () => {
  const s = E.normalizeState({ settings: { autoInject: { daily: false, dailySince: 'x' } }, transactions: [],
    confirmed: { daily: { '2026-11-21': true, nope: true }, weekly: 'bad' } }, START);
  assert.deepEqual(s.confirmed, { daily: { '2026-11-21': true }, weekly: {} });
  assert.equal(s.settings.autoInject.daily, false);
  assert.equal(s.settings.autoInject.weekly, true);
  assert.equal(s.settings.autoInject.dailySince, '');
});
