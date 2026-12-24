// Tests for purchase goals in money/index.html. Run: node --test tests/*.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'money', 'index.html'), 'utf8').replace(/\r\n/g, '\n');
const ctx = { console };
vm.createContext(ctx);
for (const id of ['flow-engine', 'commit-engine', 'money-engine']) vm.runInContext(html.match(new RegExp(`<script id="${id}">([\\s\\S]*?)</script>`))[1], ctx);
const M = vm.runInContext('MoneyEngine', ctx), F = ctx.FlowEngine;
const plain = x => JSON.parse(JSON.stringify(x));
const code = c => e => e.code === c;
const T = '2026-12-10', at = n => M.D.addDays(T, n);

/** Allowance 50/day with a minimum of 20, spending wallet in riyals. */
function make({ spend = 2000, start = T } = {}) {
  const st = M.createState(T);
  st.flow.settings.startDate = start;
  st.money.opening = { date: start, amount: spend * 100 };
  return st;
}
const expense = (st, amount, date = T) => { const t = { id: F.uid(), type: 'expense', amount, date, note: '', created: 1 }; st.flow.transactions.push(t); return t; };
const day = (st, k, today = T) => M.flowResult(st, today).byKey[k];
// a refused change restores a copy of the data, so read the goal again after one
const live = (st, g) => st.goals.find(x => x.id === g.id);
const shoes = (st, target = 30000) => M.addGoal(st, { name: 'لبس وحذاء', note: 'للعيد', target }, T);

test('daily instalments: less to spend each day, the balance does not move, and it ends on time', () => {
  const st = make(), g = shoes(st);
  M.setGoalMethod(st, g.id, { amount: 1500, next: T }, T);
  M.runGoals(st, T);
  assert.equal(day(st, T).available, 3500);
  assert.equal(day(st, T).spent, 0);
  assert.equal(day(st, at(1)).available, 3500, 'coming days show it too');
  assert.equal(M.wallets(st, T).spend, 200000);
  assert.equal(M.wallets(st, T).reserved, 1500);
  assert.equal(M.goalForecast(st, T).eta[g.id], at(19), '300 / 15 = 20 days');
  M.runGoals(st, T);
  assert.equal(g.entries.length, 1, 'once a day');
  M.runGoals(st, at(25));
  assert.equal(M.goalSaved(g, at(25)), 30000);
  assert.equal(g.entries.length, 20);
  assert.equal(g.entries[19].date, at(19));
  assert.equal(M.flowResult(st, at(25)).byKey[at(20)].available, 5000, 'back to the full allowance');
});
test('an instalment waits rather than go under the daily minimum or cause a deficit', () => {
  const st = make(), g = shoes(st);
  expense(st, 80);                                   // 30 over → tomorrow has only 20
  M.setGoalMethod(st, g.id, { amount: 1500, next: T }, T);
  M.runGoals(st, T);
  assert.equal(g.entries.length, 0);
  assert.equal(g.method.skip.why, 'min');
  M.runGoals(st, at(2));
  assert.deepEqual(plain(g.entries.map(e => e.date)), [at(2)]);
  assert.equal(M.flowResult(st, at(2)).byKey[at(1)].deficit, 0);
  M.setGoalMethod(st, g.id, { amount: 3500, next: at(3) }, at(2));
  assert.equal(M.goalForecast(st, at(2)).eta[g.id], null, '35 a day can never fit above the minimum of 20');
});
test('an instalment is not reserved when the wallet has no money for it', () => {
  const st = make({ spend: 10 }), g = shoes(st);
  M.setGoalMethod(st, g.id, { amount: 1500, next: T }, T);
  M.runGoals(st, T);
  assert.equal(g.entries.length, 0);
  assert.equal(g.method.skip.why, 'cash');
  M.recordIncome(st, { amount: 10000, wallet: 'spend', commit: 0, spend: 10000, date: T, source: 'extra' }, T);
  M.runGoals(st, T);
  assert.equal(g.entries.length, 1, 'taken the same day once money arrives');
});
test('from surplus: capped, lowers the surplus by the same amount', () => {
  const st = make({ start: at(-4) }), g = shoes(st);
  assert.equal(M.flowResult(st, T).reserve, 20000);
  assert.throws(() => M.fundGoal(st, g.id, { from: 'surplus', amount: 20001 }, T), code('OVER_SURPLUS'));
  M.fundGoal(st, g.id, { from: 'surplus', amount: 12000 }, T);
  const r = M.flowResult(st, T);
  assert.equal(r.reserve, 8000);
  assert.equal(r.byKey[T].available, 5000);
  assert.equal(r.byKey[T].surplusOut, undefined);
  assert.equal(r.byKey[T].goalSurplus[0].amount, 12000);
});
test('free choice: any coming day, any amount that day has', () => {
  const st = make(), g = shoes(st);
  M.fundGoal(st, g.id, { from: 'day', amount: 3000, date: at(3) }, T);
  assert.equal(day(st, at(3)).available, 2000);
  assert.equal(M.goalSaved(g, T), 0, 'only scheduled until its day comes');
  assert.equal(M.wallets(st, T).reserved, 0);
  assert.equal(M.goalSaved(g, at(3)), 3000);
  assert.throws(() => M.fundGoal(st, g.id, { from: 'day', amount: 2001, date: at(3) }, T), code('OVER_DAY'));
  assert.throws(() => M.fundGoal(st, g.id, { from: 'day', amount: 100, date: at(-1) }, T), code('DATE'));
  assert.throws(() => M.fundGoal(st, g.id, { from: 'income', amount: 27001 }, T), code('OVER_GOAL'));
});
test('from an income: the daily plan is untouched; via the other wallet it waits for the transfer', () => {
  const st = make({ spend: 0 }), g = shoes(st);
  const a = M.recordIncome(st, { amount: 100000, wallet: 'spend', commit: 0, spend: 100000, goals: [{ id: g.id, amount: 10000 }], date: T, source: 'salary' }, T);
  assert.equal(M.wallets(st, T).reserved, 10000);
  assert.equal(day(st, T).available, 5000);
  assert.throws(() => M.editMove(st, a.income.id, { amount: 9000 }, T), code('SPLIT'));
  const b = M.recordIncome(st, { amount: 50000, wallet: 'commit', commit: 25000, spend: 25000, goals: [{ id: g.id, amount: 20000 }], date: T, source: 'extra', dist: 'none' }, T);
  assert.equal(M.goalSaved(live(st, g), T), 10000);
  M.confirmTransfer(st, b.transfer.id, T);
  assert.equal(M.goalSaved(live(st, g), T), 30000);
  M.deleteMove(st, b.transfer.id, T);
  assert.equal(M.goalSaved(live(st, g), T), 10000, 'the money left, so its reservation goes too');
  assert.throws(() => M.recordIncome(st, { amount: 5000, wallet: 'spend', commit: 4000, spend: 1000, goals: [{ id: g.id, amount: 2000 }], date: T }, T), code('SPLIT'));
});
test('buying: leaves the wallet once, no deficit on the day, never an expense', () => {
  const st = make(), g = shoes(st);
  M.fundGoal(st, g.id, { from: 'income', amount: 30000 }, T);
  expense(st, 10);
  const before = plain(M.flowResult(st, T).days);
  M.buyGoal(st, g.id, { price: 30000 }, T);
  assert.deepEqual(plain(M.flowResult(st, T).days), before);
  assert.equal(M.wallets(st, T).spend, 200000 - 1000 - 30000);
  assert.equal(M.wallets(st, T).reserved, 0);
  assert.equal(st.flow.transactions.length, 1);
  const row = M.ledger(st, 'spend').find(l => l.type === 'goalPay');
  assert.equal(row.amount, -30000);
  assert.throws(() => M.editMove(st, row.id, { amount: 1 }, T), code('LINKED'));
  M.deleteMove(st, row.id, T);
  assert.equal(live(st, g).status, 'open');
  assert.equal(M.wallets(st, T).reserved, 30000, 'undo puts the reservation back');
});
test('a lower price gives the rest back to its source; a higher one asks where from', () => {
  const st = make({ start: at(-4) }), g = shoes(st);
  M.fundGoal(st, g.id, { from: 'income', amount: 10000 }, T);
  M.fundGoal(st, g.id, { from: 'surplus', amount: 20000 }, T);
  assert.equal(M.flowResult(st, T).reserve, 0);
  assert.throws(() => M.buyGoal(st, g.id, { price: 31000 }, T), code('GOAL_SHORT'));
  assert.equal(live(st, g).status, 'open');
  const r = M.buyGoal(st, g.id, { price: 25000 }, T);
  assert.equal(r.returned, 5000);
  assert.equal(M.flowResult(st, T).reserve, 5000);
  assert.equal(M.wallets(st, T).spend, 175000);

  const s2 = make(), g2 = shoes(s2);
  M.fundGoal(s2, g2.id, { from: 'income', amount: 25000 }, T);
  M.buyGoal(s2, g2.id, { price: 32000, cover: 'day' }, T);
  assert.equal(day(s2, T).deficit, 2000, 'only the uncovered 70 is charged to the day, which had 50');
});
test('cancelling returns everything where it came from', () => {
  const st = make({ start: at(-4) }), g = shoes(st), before = plain(M.flowResult(st, T));
  M.fundGoal(st, g.id, { from: 'surplus', amount: 9000 }, T);
  M.fundGoal(st, g.id, { from: 'day', amount: 2000, date: T }, T);
  M.fundGoal(st, g.id, { from: 'day', amount: 2000, date: at(2) }, T);
  assert.equal(M.cancelGoal(st, g.id, T).returned, 11000);
  assert.deepEqual(plain(M.flowResult(st, T)), before);
  assert.equal(M.wallets(st, T).reserved, 0);
  M.removeGoal(st, g.id);
  assert.equal(st.goals.length, 0);
});
test('reserved money cannot be withdrawn or transferred, and does not hide a shortage', () => {
  const st = make({ spend: 1100 }), g = shoes(st);                 // 22 days × 50 = 1100: exactly enough
  assert.equal(M.spendNeed(st, T).level, 'ok');
  M.fundGoal(st, g.id, { from: 'income', amount: 30000 }, T);
  assert.equal(M.spendNeed(st, T).level, 'warn');
  assert.throws(() => M.addWithdraw(st, { wallet: 'spend', amount: 80001, date: T }, T), code('NOT_ENOUGH'));
  M.addWithdraw(st, { wallet: 'spend', amount: 80000, date: T }, T);
});
test('several goals at once share the room of a day; pausing stops one', () => {
  const st = make(), a = shoes(st), b = M.addGoal(st, { name: 'سماعة', target: 20000 }, T);
  M.setGoalMethod(st, a.id, { amount: 1500 }, T); M.setGoalMethod(st, b.id, { amount: 1000 }, T);
  assert.equal(M.dailyTotal(st), 2500);
  assert.ok(M.dailyTotal(st) > st.settings.goalAlert, 'over the 20 riyal alert');
  M.runGoals(st, T);
  assert.equal(day(st, T).available, 2500);
  M.pauseGoal(st, a.id, true, T);
  M.runGoals(st, at(1));
  assert.equal(a.entries.length, 1); assert.equal(b.entries.length, 2);
  M.pauseGoal(st, a.id, false, at(3)); M.runGoals(st, at(3));
  assert.deepEqual(plain(a.entries.map(e => e.date)), [T, at(3)], 'paused days are not charged later');
});
test('data from before the update opens unchanged; goals survive export and import', () => {
  const st = make(); expense(st, 12.5);
  const old = plain(st); old.version = 1; delete old.goals; delete old.settings.goalAlert;
  const up = M.normalizeState(old, T);
  assert.deepEqual(plain(up.money), plain(st.money)); assert.deepEqual(plain(up.flow), plain(st.flow));
  assert.deepEqual(plain(up.goals), []); assert.equal(up.settings.goalAlert, 2000);
  const g = shoes(up);
  M.setGoalMethod(up, g.id, { amount: 1500 }, T); M.runGoals(up, T);
  M.fundGoal(up, g.id, { from: 'income', amount: 5000 }, T);
  const g2 = M.addGoal(up, { name: 'كتاب', target: 4000 }, T); M.fundGoal(up, g2.id, { from: 'income', amount: 4000 }, T); M.buyGoal(up, g2.id, { price: 4000 }, T);
  assert.deepEqual(plain(M.normalizeState(plain(up), T)), plain(up));
});
test('random goals: the plan always equals the same money spent as expenses, and money is never invented', () => {
  let seed = 7; const rnd = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  for (let i = 0; i < 150; i++) {
    const st = make({ start: at(-6), spend: 5000 }), g = shoes(st, 100000), twin = make({ start: at(-6), spend: 5000 });
    for (let d = -6; d <= 0; d++) if (rnd(3)) { const a = rnd(90) + 1; expense(st, a, at(d)); expense(twin, a, at(d)); }
    const free = M.dayRoom(st, T, T);
    if (free > 1) { const a = 1 + rnd(free - 1); M.fundGoal(st, g.id, { from: 'day', amount: a, date: T }, T); expense(twin, a / 100, T); }
    const x = M.flowResult(st, T), y = M.flowResult(twin, T);
    assert.equal(x.reserve, y.reserve); assert.equal(x.outstanding, y.outstanding); assert.equal(x.month.net, y.month.net);
    const w = M.wallets(st, T);
    M.buyGoal(st, g.id, { price: 7000, cover: 'income' }, T);
    assert.equal(M.wallets(st, T).total, w.total - 7000);
  }
});
test('every reserved amount is a ledger row that names its goal, and never changes the balance', () => {
  const st = make({ start: at(-4) }), g = shoes(st);
  M.fundGoal(st, g.id, { from: 'surplus', amount: 5000 }, T); M.fundGoal(st, g.id, { from: 'day', amount: 1000, date: T }, T); M.fundGoal(st, g.id, { from: 'income', amount: 2000 }, T);
  const rows = M.ledger(st, 'spend'), saves = rows.filter(l => l.type === 'goalSave');
  assert.deepEqual(plain(saves.map(l => [l.goal.name, l.entry.from, l.amount]).sort((a, b) => a[2] - b[2])), [['لبس وحذاء', 'day', 1000], ['لبس وحذاء', 'income', 2000], ['لبس وحذاء', 'surplus', 5000]]);
  assert.equal(rows.filter(l => !l.held).reduce((t, l) => t + l.amount, 0), M.wallets(st, T).spend);
});
