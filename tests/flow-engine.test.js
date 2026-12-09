// Tests for the calculation engine embedded in flow/index.html.
// Run: node --test tests/flow-engine.test.js
'use strict';
const test = require('node:test');
const strict = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// engine objects come from another vm realm → compare structurally via JSON
const plain = x => JSON.parse(JSON.stringify(x));
const assert = Object.assign(Object.create(strict), { deepEqual: (a, b, m) => strict.deepEqual(plain(a), plain(b), m) });

const html = fs.readFileSync(path.join(__dirname, '..', 'flow', 'index.html'), 'utf8');
const src = html.match(/<script id="engine">([\s\S]*?)<\/script>/)[1];
const ctx = { console };
vm.createContext(ctx);
vm.runInContext(src, ctx);
const E = ctx.FlowEngine;
const { D } = E;

// 2026-11-20 is a Friday (week = Friday → Thursday). 2026-11-23 is a Monday.
const FRI = '2026-11-20';
const MON = '2026-11-23';
const day = (k, i) => D.add(k, i);

// Most deficit tests start on MON and use "today" = the last day with spending, so the
// following days are still in the future (no surplus yet) and only the distribution shows.
function mk(settings = {}, start = MON) {
  const st = E.createState(start);
  Object.assign(st.settings, settings);
  return st;
}
let n = 0;
const exp = (st, date, amount) => st.transactions.push({ id: 'e' + n++, type: 'expense', amount, date, note: '' });
const avail = (r, k) => r.byKey[k].available / 100;
const run = (st, today) => E.compute(st, today);

/* ------------------------------------------------------------------ deficit distribution */
test('no spending: every day gets the full daily allowance', () => {
  const r = run(mk(), MON);
  for (let i = 0; i < 10; i++) assert.equal(avail(r, day(MON, i)), 50);
});

test('1) small overspend → deducted from next day only (default)', () => {
  const st = mk(); exp(st, MON, 65);
  const r = run(st, MON);
  const d = r.byKey[MON];
  assert.equal(d.deficit, 1500);
  assert.deepEqual(d.allocs.map(a => [a.key, a.c]), [[day(MON, 1), 1500]]);
  assert.equal(avail(r, day(MON, 1)), 35);
  assert.equal(avail(r, day(MON, 2)), 50);
  assert.deepEqual(r.byKey[day(MON, 1)].deductions.map(x => [x.src, x.c]), [[MON, 1500]]);
});

test('2) large overspend, min ON (20): days stop at 20 and spill forward', () => {
  const st = mk(); exp(st, MON, 250);
  const r = run(st, MON);
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8].map(i => avail(r, day(MON, i))), [20, 20, 20, 20, 20, 20, 30, 50]);
  assert.equal(r.byKey[MON].extended, true);
  assert.equal(r.outstanding, 20000);
});

test('3) large overspend, min OFF: days go down to 0', () => {
  const st = mk({ minDaily: { enabled: false, value: 20 } }); exp(st, MON, 250);
  const r = run(st, MON);
  assert.deepEqual([1, 2, 3, 4, 5].map(i => avail(r, day(MON, i))), [0, 0, 0, 0, 50]);
});

test('4) spread over 3 days, min ON vs OFF', () => {
  const on = mk({ deficit: { mode: 'spread', days: 3 } }); exp(on, MON, 250);
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8].map(i => avail(run(on, MON), day(MON, i))), [20, 20, 20, 20, 20, 20, 30, 50]);
  const off = mk({ deficit: { mode: 'spread', days: 3 }, minDaily: { enabled: false, value: 20 } }); exp(off, MON, 250);
  assert.deepEqual([1, 2, 3, 4, 5].map(i => avail(run(off, MON), day(MON, i))), [0, 0, 0, 0, 50]);
});

test('4b) spread with remainder is split to the halala', () => {
  const st = mk({ deficit: { mode: 'spread', days: 3 } }); exp(st, MON, 60);
  const r = run(st, MON);
  assert.deepEqual(r.byKey[MON].allocs.map(a => a.c), [334, 333, 333]);
});

test('5) two consecutive overspends: the second is measured against the reduced day', () => {
  const st = mk(); exp(st, MON, 80); exp(st, day(MON, 1), 40);
  const r = run(st, day(MON, 1));
  assert.equal(avail(r, day(MON, 1)), 20);
  assert.equal(r.byKey[day(MON, 1)].deficit, 2000);
  assert.equal(avail(r, day(MON, 2)), 30);
});

test('5b) consecutive overspends respect the min floor across stacked deductions', () => {
  const st = mk(); exp(st, MON, 100); exp(st, day(MON, 1), 100);
  const r = run(st, day(MON, 1));
  assert.equal(r.byKey[day(MON, 1)].deficit, 8000);
  for (let i = 2; i <= 4; i++) assert.equal(avail(r, day(MON, i)), 20);
  assert.equal(avail(r, day(MON, 5)), 40);
});

test('6) min toggle recalculates immediately', () => {
  const st = mk(); exp(st, MON, 150);
  const a = run(st, MON);
  st.settings.minDaily.enabled = false;
  const b = run(st, MON);
  assert.deepEqual([1, 2, 3, 4].map(i => avail(a, day(MON, i))), [20, 20, 20, 40]);
  assert.deepEqual([1, 2, 3].map(i => avail(b, day(MON, i))), [0, 0, 50]);
});

test('week mode, manual dates, none, and per-deficit override', () => {
  const st = mk({ deficit: { mode: 'week', days: 7 } }); exp(st, MON, 80);
  assert.deepEqual(run(st, MON).byKey[MON].allocs.map(a => a.key), ['2026-11-24', '2026-11-25', '2026-11-26']);
  st.plans[MON] = { mode: 'manual', dates: ['2026-11-25', '2026-11-28'] };
  let r = run(st, MON);
  assert.equal(avail(r, '2026-11-25'), 35); assert.equal(avail(r, '2026-11-28'), 35);
  st.plans[MON] = { mode: 'none' };
  r = run(st, MON);
  assert.equal(r.byKey[MON].waived, 3000);
  assert.equal(avail(r, day(MON, 1)), 50);
  // Thursday in week mode falls back to the next day
  const th = mk({ deficit: { mode: 'week', days: 7 } }, '2026-11-26'); exp(th, '2026-11-26', 60);
  assert.equal(run(th, '2026-11-26').byKey['2026-11-26'].fallback, true);
});

/* ------------------------------------------------------------------ surplus → covers deficit, then reserve */
test('surplus of a finished day reduces the deficit from its last deducted day backwards', () => {
  const st = mk({ deficit: { mode: 'spread', days: 3 } });
  exp(st, MON, 80);            // deficit 30 → 10 on each of the next 3 days (available 40)
  exp(st, day(MON, 1), 20);    // spent 20 of 40 → surplus 20
  let r = run(st, day(MON, 1)); // MON+1 is today → its surplus is not final yet
  assert.equal(r.byKey[day(MON, 1)].surplus, 0);
  assert.equal(avail(r, day(MON, 2)), 40);
  r = run(st, day(MON, 2));     // MON+1 finished
  const d1 = r.byKey[day(MON, 1)];
  assert.equal(d1.surplus, 2000);
  assert.deepEqual(d1.covers.map(c => [c.key, c.c]), [[day(MON, 3), 1000], [day(MON, 2), 1000]]);
  assert.equal(d1.toReserve, 0);
  assert.equal(avail(r, day(MON, 2)), 50);
  assert.equal(avail(r, day(MON, 3)), 50);
  assert.equal(r.reserve, 0);
  assert.equal(r.outstanding, 0);
  // the overspend day knows its deficit was recovered: 10 by deduction on MON+1, 20 by surplus
  assert.equal(r.byKey[MON].recovered, 2000);
});

test('surplus partly covers, the rest of the deficit is still deducted', () => {
  const st = mk(); exp(st, MON, 150);        // deficit 100 → 30,30,30,10 (min 20)
  exp(st, day(MON, 1), 5);                    // available 20, spent 5 → surplus 15
  const r = run(st, day(MON, 2));
  assert.equal(r.byKey[day(MON, 1)].surplus, 1500);
  // last deducted day first: MON+4's 10 is cancelled, then 5 of MON+3's 30
  assert.equal(avail(r, day(MON, 4)), 50);
  assert.equal(avail(r, day(MON, 3)), 25);
  assert.equal(avail(r, day(MON, 2)), 20);    // nearest day keeps its deduction
  assert.deepEqual(r.byKey[day(MON, 1)].covers.map(c => [c.key, c.c]), [[day(MON, 4), 1000], [day(MON, 3), 500]]);
  assert.equal(r.outstanding, 2500);          // 25 (MON+3) still waiting, MON+2 is today
});

test('surplus with no deficit accumulates as the emergency reserve', () => {
  const st = mk(); exp(st, MON, 40); exp(st, day(MON, 1), 30);
  const r = run(st, day(MON, 3));             // MON (10) + MON+1 (20) + MON+2 (50) finished
  assert.equal(r.reserve, 8000);
  assert.equal(r.byKey[day(MON, 2)].toReserve, 5000);
});

test('a new deficit is paid from the emergency reserve first', () => {
  const st = mk();
  exp(st, MON, 40); exp(st, day(MON, 1), 40); exp(st, day(MON, 2), 40); // reserve 30
  exp(st, day(MON, 3), 70);                                              // deficit 20 → reserve covers all
  let r = run(st, day(MON, 3));
  const d = r.byKey[day(MON, 3)];
  assert.equal(d.deficit, 2000);
  assert.equal(d.fromReserve, 2000);
  assert.equal(d.allocs.length, 0);
  assert.equal(r.reserve, 1000);
  assert.equal(avail(r, day(MON, 4)), 50);
  // bigger deficit: reserve 30 covers part, the rest goes to the next day
  st.transactions[3].amount = 95;            // deficit 45 → 30 from reserve, 15 deducted
  r = run(st, day(MON, 3));
  assert.equal(r.byKey[day(MON, 3)].fromReserve, 3000);
  assert.equal(avail(r, day(MON, 4)), 35);
  assert.equal(r.reserve, 0);
  assert.equal(r.outstanding, 1500);
});

test('opening emergency reserve is used for the first deficit', () => {
  const st = mk({ openingReserve: 100 }); exp(st, MON, 80);
  const r = run(st, MON);
  assert.equal(r.byKey[MON].fromReserve, 3000);
  assert.equal(r.reserve, 7000);
  assert.equal(avail(r, day(MON, 1)), 50);
});

test('events list deficits and surpluses in order; totals ignore future days', () => {
  const st = mk(); exp(st, MON, 70); exp(st, day(MON, 1), 10); exp(st, day(MON, 5), 99);
  const r = run(st, day(MON, 3));
  const past = r.events.filter(e => e.key <= day(MON, 3));
  assert.deepEqual(past.map(e => [e.type, e.key]), [['deficit', MON], ['surplus', day(MON, 1)], ['surplus', day(MON, 2)]]);
  assert.equal(r.totals.deficitCount, 1);
  assert.equal(r.totals.surplusCount, 2);
});

/* ------------------------------------------------------------------ weeks, month, status */
test('weekly view: totals, rating and carried deficit; reserve covers it when available', () => {
  // started on Thursday → no reserve yet: Thursday's overspend is carried into next week
  const st = mk({}, '2026-11-26'); exp(st, '2026-11-26', 70);
  const r = run(st, '2026-11-26');
  const w1 = r.weeks.find(w => w.start === FRI), w2 = r.weeks.find(w => w.start === '2026-11-27');
  assert.equal(w1.spent, 7000);
  assert.equal(w1.carriedOut, 2000);
  assert.equal(w1.rating, 'bad');
  assert.equal(w2.carriedIn, 2000);
  // started on Friday → the 6 finished days left 300 in reserve, which pays Thursday's overspend
  const st2 = mk({}, FRI); exp(st2, '2026-11-26', 70);
  const r2 = run(st2, '2026-11-26');
  assert.equal(r2.byKey['2026-11-26'].fromReserve, 2000);
  assert.equal(r2.weeks[0].carriedOut, 0);
  assert.equal(r2.weeks[0].toReserve, 30000);
  assert.equal(r2.reserve, 28000);
});

test('day status: warn at alert % of available, over above it', () => {
  const st = mk(); exp(st, MON, 40); exp(st, day(MON, 1), 39);
  const r = run(st, day(MON, 1));
  assert.equal(r.byKey[MON].status, 'warn');
  assert.equal(r.byKey[day(MON, 1)].status, 'ok');
});

test('month net = allowance − spending of the current month up to today', () => {
  const st = mk({}, FRI); exp(st, MON, 40); exp(st, '2026-12-01', 10);
  const r = run(st, '2026-11-30'); // 20/11 … 30/11 = 11 days × 50
  assert.deepEqual(r.month, { available: 55000, spent: 4000, net: 51000 });
});

/* ------------------------------------------------------------------ data */
test('normalizeState: drops wallets/transfers/income from older versions, keeps expenses', () => {
  assert.throws(() => E.normalizeState('x', MON));
  const s = E.normalizeState({ settings: { caps: { daily: 120 }, opening: { daily: 5 }, autoInject: { daily: false }, deficit: { mode: 'spread', days: 3 } },
    transactions: [
      { type: 'expense', amount: 5, date: '2026-11-21', account: 'daily' },
      { type: 'expense', amount: 7, date: '2026-11-21', account: 'weekly' },
      { type: 'transfer', amount: 5, date: '2026-11-21', from: 'weekly', to: 'daily' },
      { type: 'income', amount: 500, date: '2026-11-21' }, { type: 'expense', amount: -1, date: '2026-11-21' }
    ], plans: { '2026-11-21': { mode: 'spread', days: 999 } }, confirmed: { daily: {} } }, MON);
  assert.equal(s.transactions.length, 2);
  assert.equal(s.transactions[1].account, undefined);
  assert.equal(s.settings.caps, undefined);
  assert.equal(s.settings.autoInject, undefined);
  assert.equal(s.confirmed, undefined);
  assert.deepEqual(s.settings.deficit, { mode: 'spread', days: 3 });
  assert.deepEqual(s.plans['2026-11-21'], { mode: 'spread', days: 365 });
});
