// Tests for money/index.html: MoneyEngine (wallets, income, transfers, import)
// and the two embedded engines. Run: node --test tests/*.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const read = f => fs.readFileSync(path.join(__dirname, '..', f, 'index.html'), 'utf8').replace(/\r\n/g, '\n');   // Windows checkouts may use CRLF
const html = read('money');
const script = (src, id) => (src.match(new RegExp(`<script id="${id}">([\\s\\S]*?)</script>`)) || [])[1];
const ctx = { console };
vm.createContext(ctx);
for (const id of ['flow-engine', 'commit-engine', 'money-engine']) vm.runInContext(script(html, id), ctx);
vm.runInContext('globalThis.CommitEngine = CommitEngine; globalThis.MoneyEngine = MoneyEngine;', ctx);
const { FlowEngine: F, CommitEngine: C, MoneyEngine: M } = ctx;
const plain = x => JSON.parse(JSON.stringify(x));
const code = c => e => e.code === c;

const TODAY = '2026-12-10';           // 22 days left in December, counting today
/** Spending wallet `spend` riyals, commitments wallet `commit` riyals, allowance 50/day. */
function make({ spend = 0, commit = 0, items = [], start = '2026-12-10', today = TODAY } = {}) {
  const st = M.createState(today);
  st.flow.settings.startDate = start;
  st.money.opening = { date: start, amount: spend * 100 };
  if (commit) M.reconcile(st, 'commit', commit * 100, today, today);
  for (const it of items) M.addItem(st, Object.assign({ category: 'other', cycle: 1, saved: 0, priority: 'essential' }, it), today, { source: 'outside' });
  return st;
}
const expense = (st, amount, date = TODAY) => { const t = { id: F.uid(), type: 'expense', amount, date, note: '', created: 1 }; st.flow.transactions.push(t); return t; };
const W = (st, today = TODAY) => M.wallets(st, today);
const rent = (o = {}) => Object.assign({ name: 'إيجار', amount: 3000, nextDue: '2026-12-27' }, o);
const gym = (o = {}) => Object.assign({ name: 'نادي', amount: 400, nextDue: '2026-12-20', priority: 'optional' }, o);

/* ------------------------------------------------------------ embedded engines */
test('embedded FlowEngine and CommitEngine are exact copies of the two apps', () => {
  assert.equal(script(html, 'flow-engine'), script(read('flow'), 'engine'));
  assert.equal(script(html, 'commit-engine'), script(read('commitments'), 'engine'));
});
test('the page has no external links', () => {
  const urls = (html.match(/https?:\/\/[^\s"'`)<]+/g) || []).filter(u => !u.startsWith('http://www.w3.org/'));
  assert.deepEqual(urls, []);
});

/* ------------------------------------------------------------ spending wallet */
test('an expense is deducted; editing and deleting it corrects the balance', () => {
  const st = make({ spend: 1000 });
  const t = expense(st, 120.55);
  assert.equal(W(st).spend, 87945);
  t.amount = 20.05;
  assert.equal(W(st).spend, 97995);
  st.flow.transactions = [];
  assert.equal(W(st).spend, 100000);
});
test('expenses older than the opening date are not deducted; the same day is', () => {
  const st = make({ spend: 500, start: '2026-12-01' });
  st.money.opening.date = '2026-12-05';
  expense(st, 100, '2026-12-04'); expense(st, 30, '2026-12-05'); expense(st, 7, '2026-12-20');
  assert.equal(W(st).spend, 47000, 'future expenses wait for their day');
  assert.equal(M.ledger(st, 'spend').find(l => l.amount === -10000).ignored, true);
});
test('opening balance entered as end-of-day does not deduct that day twice', () => {
  const st = make();
  expense(st, 40);
  M.setOpening(st, TODAY, 96000, TODAY, true);
  assert.equal(W(st).spend, 96000);
  M.setOpening(st, TODAY, 96000, TODAY, false);
  assert.equal(W(st).spend, 92000);
});
test('balance formula: opening + income + in − expenses − out − withdrawals', () => {
  const st = make({ spend: 1000, commit: 500 });
  M.recordIncome(st, { amount: 20000, wallet: 'spend', commit: 0, spend: 20000, date: TODAY, source: 'extra' }, TODAY);
  M.addTransfer(st, { from: 'commit', amount: 10000, date: TODAY, done: true }, TODAY);
  M.addTransfer(st, { from: 'spend', amount: 5000, date: TODAY, done: true }, TODAY);
  M.addWithdraw(st, { wallet: 'spend', amount: 2500, date: TODAY }, TODAY);
  expense(st, 60);
  assert.equal(W(st).spend, 100000 + 20000 + 10000 - 5000 - 2500 - 6000);
  assert.equal(M.ledger(st, 'spend').reduce((t, l) => t + (l.pending || l.ignored ? 0 : l.amount), 0), W(st).spend, 'the ledger adds up to the balance');
});
test('reconcile records the difference as a visible adjustment, in both wallets', () => {
  const st = make({ spend: 1000, commit: 300 });
  expense(st, 100);
  const a = M.reconcile(st, 'spend', 87550, TODAY, TODAY);
  assert.equal(a.diff, -2450); assert.equal(W(st).spend, 87550);
  const b = M.reconcile(st, 'commit', 31025, TODAY, TODAY);
  assert.equal(b.diff, 1025); assert.equal(W(st).commit, 31025);
  assert.equal(M.ledger(st, 'spend').filter(l => l.type === 'adjust').length, 1);
  assert.equal(M.reconcile(st, 'spend', 87550, TODAY, TODAY).move, null, 'no move when it already matches');
});
test('withdrawals and transfers cannot take more than the wallet holds, nor use a future date', () => {
  const st = make({ spend: 100 });
  assert.throws(() => M.addWithdraw(st, { wallet: 'spend', amount: 10001, date: TODAY }, TODAY), code('NOT_ENOUGH'));
  assert.throws(() => M.addTransfer(st, { from: 'spend', amount: 10001, date: TODAY, done: true }, TODAY), code('NOT_ENOUGH'));
  assert.throws(() => M.addWithdraw(st, { wallet: 'spend', amount: 100, date: '2026-12-11' }, TODAY), code('DATE'));
  assert.throws(() => M.addTransfer(st, { from: 'spend', amount: 100, date: '2026-12-09', done: true }, TODAY), code('BEFORE_OPENING'));
  assert.equal(st.money.moves.length, 0);
});

/* ------------------------------------------------------------ transfers */
test('transfer: pending changes nothing, confirming moves it, deleting restores it', () => {
  const st = make({ spend: 1000, commit: 200 });
  const t = M.addTransfer(st, { from: 'spend', amount: 30000, date: TODAY }, TODAY);
  assert.deepEqual([W(st).spend, W(st).commit], [100000, 20000]);
  assert.equal(W(st).spendFree, 70000, 'but it is reserved');
  M.confirmTransfer(st, t.id, TODAY);
  assert.deepEqual([W(st).spend, W(st).commit, W(st).total], [70000, 50000, 120000]);
  const inBoth = ['spend', 'commit'].map(w => M.ledger(st, w).find(l => l.id === t.id).amount);
  assert.deepEqual(inBoth, [-30000, 30000]);
  M.editMove(st, t.id, { amount: 10000 }, TODAY);
  assert.deepEqual([W(st).spend, W(st).commit], [90000, 30000]);
  M.deleteMove(st, t.id, TODAY);
  assert.deepEqual([W(st).spend, W(st).commit], [100000, 20000]);
});
test('deleting a confirmed transfer also takes back the savings it funded', () => {
  const st = make({ spend: 5000, items: [rent()] });
  const t = M.addTransfer(st, { from: 'spend', amount: 100000, date: TODAY, done: true, dist: 'month' }, TODAY);
  assert.equal(st.commit.items[0].saved, 1000);
  M.deleteMove(st, t.id, TODAY);
  assert.equal(st.commit.items[0].saved, 0);
  assert.equal(W(st).commitSurplus, 0);
});
test('a transfer is neither income nor expense', () => {
  const st = make({ spend: 1000 });
  const before = plain(F.compute(st.flow, TODAY));
  M.addTransfer(st, { from: 'spend', amount: 40000, date: TODAY, done: true }, TODAY);
  assert.deepEqual(plain(M.flowResult(st, TODAY)), before);
  assert.equal(st.money.moves.filter(m => m.kind === 'income').length, 0);
});
test('the total of the two wallets never changes because of a confirmed transfer (random)', () => {
  let seed = 7; const rnd = n => (seed = seed * 48271 % 2147483647) % n;
  for (let round = 0; round < 60; round++) {
    const st = make({ spend: 500 + rnd(3000), commit: rnd(3000), items: [rent(), gym()] });
    for (let i = 0; i < 25; i++) {
      if (rnd(3) === 0) expense(st, 1 + rnd(9000) / 100);
      const total = W(st).total, from = rnd(2) ? 'spend' : 'commit';
      let t = null;
      try { t = M.addTransfer(st, { from, amount: 1 + rnd(90000), date: TODAY, done: rnd(2) === 1, dist: ['month', 'due', undefined][rnd(3)] }, TODAY); } catch (e) { assert.equal(e.code, 'NOT_ENOUGH'); }
      assert.equal(W(st).total, total);
      if (!t) continue;
      try {
        if (t.status === 'pending') M.confirmTransfer(st, t.id, TODAY);
        assert.equal(W(st).total, total);
        if (rnd(2)) M.editMove(st, t.id, { amount: 1 + rnd(90000) }, TODAY);
        assert.equal(W(st).total, total);
        if (rnd(3) === 0) M.deleteMove(st, t.id, TODAY);
      } catch (e) { assert.equal(e.code, 'NOT_ENOUGH'); }
      assert.equal(W(st).total, total);
    }
  }
});

/* ------------------------------------------------------------ surplus of the daily plan */
function saver() {                      // 9 finished days, 20 of 50 spent each → 270 surplus
  const st = make({ spend: 1000, start: '2026-12-01' });
  for (let d = 1; d <= 9; d++) expense(st, 20, `2026-12-0${d}`);
  return st;
}
test('surplus transfer: capped by surplus and wallet, lowers the surplus by the same amount', () => {
  const st = saver();
  assert.equal(M.flowResult(st, TODAY).reserve, 27000);
  assert.equal(M.maxSurplusTransfer(st, TODAY), 27000);
  assert.throws(() => M.addTransfer(st, { from: 'spend', amount: 27001, date: TODAY, done: true, fromSurplus: true }, TODAY), code('OVER_SURPLUS'));
  const p = M.addTransfer(st, { from: 'spend', amount: 10000, date: TODAY, fromSurplus: true }, TODAY);
  assert.equal(M.flowResult(st, TODAY).reserve, 27000, 'pending: not yet');
  assert.equal(M.maxSurplusTransfer(st, TODAY), 17000, 'but already promised');
  M.confirmTransfer(st, p.id, TODAY);
  const r = M.flowResult(st, TODAY);
  assert.equal(r.reserve, 17000);
  assert.equal(r.byKey[TODAY].spent, 0, 'not an expense');
  assert.equal(r.month.spent, 18000);
  M.reconcile(st, 'spend', 5000, TODAY, TODAY);
  assert.equal(M.maxSurplusTransfer(st, TODAY), 5000, 'the wallet is the smaller one now');
  M.deleteMove(st, p.id, TODAY);
  assert.equal(M.flowResult(st, TODAY).reserve, 27000);
});
test('money given away is not there to cover the next deficit', () => {
  const st = saver();
  M.addTransfer(st, { from: 'spend', amount: 27000, date: TODAY, done: true, fromSurplus: true }, TODAY);
  expense(st, 80);
  const d = M.flowResult(st, TODAY).byKey[TODAY];
  assert.deepEqual([d.deficit, d.fromReserve, d.distributed], [3000, 0, 3000]);
});
test('an older expense added later: the uncovered part of the transfer is recovered from coming days', () => {
  const st = saver();
  M.addTransfer(st, { from: 'spend', amount: 27000, date: TODAY, done: true, fromSurplus: true }, TODAY);
  expense(st, 10, '2026-12-05');
  const r = M.flowResult(st, TODAY);
  assert.equal(r.reserve, 0);
  assert.equal(r.byKey[TODAY].surplusShort, 1000);
  assert.equal(r.byKey[TODAY].spent, 0);
});
test('weeks, month, events and totals are computed exactly as FlowEngine does (random)', () => {
  let seed = 11; const rnd = n => (seed = seed * 48271 % 2147483647) % n;
  for (let i = 0; i < 80; i++) {
    const st = make({ start: '2026-11-01' });
    st.flow.settings.deficit = { mode: ['next', 'spread', 'week'][i % 3], days: 4 };
    for (let d = 0; d < 42; d++) if (rnd(4)) expense(st, 1 + rnd(rnd(6) ? 70 : 260), F.D.add('2026-11-01', d));
    const r = F.compute(st.flow, TODAY), a = M.aggregate(r.days, st.flow.settings, TODAY);
    for (const k of ['weeks', 'month', 'events', 'totals']) assert.deepEqual(plain(a[k]), plain(r[k]), k);
  }
});

/* ------------------------------------------------------------ financial month and needs */
test('financial month starts on the chosen day', () => {
  const p = (t, d) => { const x = M.period(t, d); return [x.start, x.end, x.daysAfterToday]; };
  assert.deepEqual(p('2026-12-10', 1), ['2026-12-01', '2026-12-31', 21]);
  assert.deepEqual(p('2026-12-26', 27), ['2026-11-27', '2026-12-26', 0]);
  assert.deepEqual(p('2026-12-27', 27), ['2026-12-27', '2027-01-26', 30]);
  assert.deepEqual(p('2027-02-10', 31), ['2027-01-31', '2027-02-27', 17]);
  assert.deepEqual(p('2027-02-28', 31), ['2027-02-28', '2027-03-30', 30]);
});
test('spending need: allowance × remaining days − balance, today counts for what is left of it', () => {
  const st = make({ spend: 300 });
  assert.equal(M.spendNeed(st, TODAY).need, 22 * 5000);
  assert.equal(M.spendNeed(st, TODAY).gap, 22 * 5000 - 30000);
  expense(st, 30);
  assert.equal(M.spendNeed(st, TODAY).gap, 22 * 5000 - 30000, 'spending inside the allowance changes nothing');
});
test('sufficiency alert: red under 7 days or negative, orange under the month, else fine', () => {
  const level = spend => M.spendNeed(make({ spend }), TODAY).level;
  assert.deepEqual([1100, 1099, 350, 349, 0, -5].map(level), ['ok', 'warn', 'warn', 'bad', 'bad', 'bad']);
});
test('what is still required this month is not counted twice after a partial payment in', () => {
  const st = make({ spend: 5000, items: [rent()] });
  assert.equal(M.commitNeed(st, TODAY).gap, 300000);
  M.addTransfer(st, { from: 'spend', amount: 150000, date: TODAY, done: true, dist: 'month' }, TODAY);
  assert.equal(st.commit.items[0].saved, 1500);
  assert.equal(M.commitNeed(st, TODAY).gap, 150000);
});
test('a yearly commitment asks for one share per month, and paying ends this month’s need', () => {
  const st = make({ spend: 9000, items: [rent({ name: 'تأمين', cycle: 12, amount: 1200, nextDue: '2027-11-15' })] });
  assert.equal(M.commitNeed(st, TODAY).total, 10000);
  M.allocate(st, st.commit.items[0].id, 10000, TODAY, { source: 'spend' });
  assert.equal(M.commitNeed(st, TODAY).total, 0);
  assert.equal(M.commitNeed((M.syncBaselines(st, '2027-01-02'), st), '2027-01-02').total, 10000, 'next month asks again');
  const s2 = make({ commit: 3000, items: [rent()] });
  M.markPaid(s2, s2.commit.items[0].id, { amount: 3000 }, TODAY);
  assert.equal(M.commitNeed(s2, TODAY).total, 0, 'next rent belongs to next month');
});

/* ------------------------------------------------------------ income */
const two = () => make({ items: [rent(), gym()] });   // needs: commitments 3400, spending 1100
test('income that is enough: needs covered, the rest is extra, shares add up', () => {
  const p = M.planIncome(two(), 500000, TODAY);
  assert.equal(p.enough, true);
  for (const k of M.PRIORITIES) {
    const o = p.options[k];
    assert.deepEqual([o.commit, o.spend, o.extra, o.commitShort, o.spendShort, o.uncovered.length], [340000, 110000, 50000, 0, 0, 0]);
  }
});
test('income that is not enough: commitments first', () => {
  const o = M.planIncome(two(), 360000, TODAY).options.commit;
  assert.deepEqual([o.commit, o.spend, o.commitShort, o.spendShort, o.spendShortDays], [340000, 20000, 0, 90000, 18]);
  assert.equal(o.uncovered.length, 0);
});
test('income that is not enough: spending first', () => {
  const o = M.planIncome(two(), 360000, TODAY).options.spend;
  assert.deepEqual([o.commit, o.spend, o.commitShort, o.spendShort], [250000, 110000, 90000, 0]);
  assert.deepEqual(plain(o.uncovered.map(u => [u.name, u.missing])), [['إيجار', 90000]]);
});
test('income that is not enough: essentials, then spending, then optional', () => {
  const p = M.planIncome(two(), 420000, TODAY), o = p.options.essential;
  assert.deepEqual([o.commit, o.spend, o.commitShort, o.spendShort], [310000, 110000, 30000, 0]);
  assert.deepEqual(plain(o.uncovered.map(u => [u.name, u.missing])), [['نادي', 30000]]);
  const low = M.planIncome(two(), 320000, TODAY).options.essential;
  assert.deepEqual([low.commit, low.spend], [300000, 20000]);
});
test('income that is not enough: manual split, any amounts that add up to the income', () => {
  const st = two(), e = M.splitEffect(st, TODAY, 100000, 260000, 'manual');
  assert.deepEqual([e.commitShort, e.spendShort], [240000, 0]);
  assert.throws(() => M.recordIncome(st, { amount: 360000, wallet: 'commit', commit: 100000, spend: 250000, date: TODAY }, TODAY), code('SPLIT'));
  assert.equal(st.money.moves.length, 0);
  M.recordIncome(st, { amount: 360000, wallet: 'commit', commit: 100000, spend: 260000, date: TODAY }, TODAY);
  assert.equal(M.pendingOut(st, 'commit'), 260000);
});
test('income landing in spending: the other share waits as a pending transfer, then funds commitments', () => {
  const st = two(), total0 = W(st).total;
  const { transfer } = M.recordIncome(st, { amount: 500000, wallet: 'spend', commit: 340000, spend: 160000, date: TODAY, source: 'salary', dist: 'month' }, TODAY);
  assert.deepEqual([W(st).spend, W(st).commit], [500000, 0]);
  const again = M.planIncome(st, 100000, TODAY);
  assert.deepEqual([again.commitNeed, again.spendNeed], [0, 0], 'a waiting transfer is not proposed again');
  M.confirmTransfer(st, transfer.id, TODAY);
  assert.deepEqual([W(st).spend, W(st).commit, W(st).total], [160000, 340000, total0 + 500000]);
  assert.deepEqual(plain(st.commit.items.map(i => i.saved)), [3000, 400]);
});
test('income landing in commitments keeps the spending share out of the free surplus', () => {
  const st = two();
  const { income, transfer } = M.recordIncome(st, { amount: 500000, wallet: 'commit', commit: 390000, spend: 110000, date: TODAY, dist: 'month' }, TODAY);
  assert.deepEqual([W(st).commitSurplus, W(st).commitFree], [160000, 50000]);
  assert.throws(() => M.allocate(st, st.commit.items[0].id, 60000, TODAY), code('NEED_FUNDS'));
  M.deleteMove(st, income.id, TODAY);
  assert.equal(st.money.moves.some(m => m.id === transfer.id), false, 'its pending transfer goes with it');
  assert.deepEqual([W(st).commit, W(st).commitSurplus, st.commit.items[0].saved], [0, 0, 0]);
});

/* ------------------------------------------------------------ no money from nowhere */
test('raising savings beyond the surplus asks for a source; nothing changes until then', () => {
  const st = make({ spend: 1000, commit: 100, items: [rent()] }), id = st.commit.items[0].id, before = plain(st);
  for (const op of [() => M.updateItem(st, id, { saved: 400 }, TODAY), () => M.allocate(st, id, 40000, TODAY), () => M.addItem(st, { name: 'x', amount: 500, nextDue: '2027-01-01', saved: 400 }, TODAY)]) {
    assert.throws(op, e => e.code === 'NEED_FUNDS' && e.short === 30000);
    assert.deepEqual(plain(st), before);
  }
  const total = W(st).total;
  M.updateItem(st, id, { saved: 400 }, TODAY, { source: 'spend' });
  assert.deepEqual([W(st).spend, W(st).commit, W(st).total, st.commit.items[0].saved], [70000, 40000, total, 400]);
  M.allocate(st, id, 5000, TODAY, { source: 'outside' });
  assert.deepEqual([W(st).commit, W(st).total], [45000, total + 5000]);
  assert.equal(st.money.moves[st.money.moves.length - 1].kind, 'income');
  assert.throws(() => M.allocate(st, id, 9000000, TODAY, { source: 'spend' }), code('NOT_ENOUGH'));
});
test('paying a commitment is never a daily expense', () => {
  const st = make({ spend: 5000, commit: 3000, items: [rent(), gym()] });
  const plan = plain(M.flowResult(st, TODAY)), [r, g] = st.commit.items.map(i => i.id);
  M.markPaid(st, r, { amount: 3000 }, TODAY);
  assert.deepEqual([W(st).spend, W(st).commit], [500000, 0]);
  const p = M.markPaid(st, g, { amount: 400, fromWallet: false, fromSpend: true }, TODAY);
  assert.deepEqual([W(st).spend, W(st).commit], [460000, 0]);
  assert.deepEqual(plain(M.flowResult(st, TODAY)), plan);
  assert.equal(st.flow.transactions.length, 0);
  M.editPayment(st, g, p.id, { amount: 450 }, TODAY);
  assert.equal(W(st).spend, 455000);
  assert.throws(() => M.deleteMove(st, M.payLink(st, p.id).id, TODAY), code('LINKED'));
  M.deletePayment(st, g, p.id, TODAY);
  assert.equal(W(st).spend, 500000);
});
test('paid from outside both wallets: no balance changes', () => {
  const st = make({ spend: 100, items: [gym()] });
  M.markPaid(st, st.commit.items[0].id, { amount: 400, fromWallet: false }, TODAY);
  assert.deepEqual([W(st).spend, W(st).commit], [10000, 0]);
});
test('paying more than the account can cover asks for a source, or records the deficit openly', () => {
  const st = make({ spend: 5000, commit: 100, items: [gym()] }), id = st.commit.items[0].id;
  assert.throws(() => M.markPaid(st, id, { amount: 400 }, TODAY), e => e.code === 'NEED_FUNDS' && e.short === 30000);
  assert.equal(st.commit.items[0].payments.length, 0);
  const st2 = M.normalizeState(plain(st), TODAY);
  M.markPaid(st, id, { amount: 400 }, TODAY, { source: 'spend' });
  assert.deepEqual([W(st).spend, W(st).commit], [470000, 0]);
  M.markPaid(st2, id, { amount: 400, acceptDeficit: true }, TODAY);
  assert.equal(W(st2).commit, -30000);
});
test('deleting a commitment keeps the account balance', () => {
  const st = make({ commit: 3000, items: [rent()] });
  M.markPaid(st, st.commit.items[0].id, { amount: 1000 }, TODAY);
  M.removeItem(st, st.commit.items[0].id, TODAY);
  assert.equal(W(st).commit, 200000);
});

/* ------------------------------------------------------------ data */
test('importing the two apps loses nothing and leaves the originals untouched', () => {
  const flow = F.createState('2026-11-01');
  Object.assign(flow.settings, { dailyInjection: 75, openingReserve: 12.5, theme: 'dark' });
  flow.transactions.push({ id: 'a', type: 'expense', amount: 90.25, date: '2026-12-02', note: 'بقالة', created: 5 }, { id: 'b', type: 'expense', amount: 10, date: '2026-12-09', note: '', created: 6 });
  flow.plans['2026-12-02'] = { mode: 'manual', dates: ['2026-12-04'] };
  const commit = C.demoState(TODAY);
  C.markPaid(commit, commit.items[0].id, { amount: 3100, adopt: true }, TODAY);
  C.skipCycle(commit, commit.items[2].id, TODAY);
  C.addTx(commit, { type: 'withdraw', amount: 20.5, note: 'سحب' }, TODAY);
  const f0 = JSON.stringify(flow), c0 = JSON.stringify(commit);
  const st = M.importLegacy(flow, commit, TODAY);
  assert.equal(JSON.stringify(flow), f0); assert.equal(JSON.stringify(commit), c0);
  assert.deepEqual(plain(st.flow), JSON.parse(f0));
  assert.deepEqual(plain(st.commit.items), JSON.parse(c0).items);
  assert.deepEqual(plain(st.commit.settings), JSON.parse(c0).settings);
  assert.deepEqual(plain(M.commitView(st).wallet), JSON.parse(c0).wallet);
  assert.deepEqual(plain(C.walletBalance(M.commitView(st))), plain(C.walletBalance(commit)));
  assert.deepEqual(plain(M.flowResult(st, TODAY)), plain(F.compute(flow, TODAY)));
  assert.equal(st.settings.theme, 'dark');
  assert.deepEqual(plain(M.normalizeState(plain(st), TODAY)), plain(Object.assign(st, { setup: { done: false } })), 'export → import is lossless');
});
test('import summary recognises each file and the sample data', () => {
  const demo = C.demoState(TODAY), flow = F.createState(TODAY);
  assert.deepEqual([demo, flow, M.createState(TODAY), { a: 1 }, null].map(M.detect), ['commit', 'flow', 'mali', null, null]);
  const s = M.inspectLegacy(Object.assign(flow, { transactions: [{ type: 'income', amount: 5, date: TODAY }, { type: 'expense', amount: 5, date: TODAY }] }), demo, TODAY);
  assert.deepEqual([s.flow.count, s.flow.skipped, s.commit.count, s.commit.demo, s.commit.balance], [1, 1, 6, true, 400000]);
  assert.equal(M.inspectLegacy(null, { items: [rent()] }, TODAY).commit.demo, false);
  assert.throws(() => M.normalizeState({ items: [] }, TODAY), code('INVALID'));
});
test('backup reminder after 30 days, only when there is data', () => {
  const st = make({ items: [rent()] });
  assert.equal(M.backupDue(st, '2027-01-08'), false);
  assert.equal(M.backupDue(st, '2027-01-09'), true);
  st.backup.last = '2027-01-05';
  assert.equal(M.backupDue(st, '2027-01-09'), false);
  assert.equal(M.backupDue(M.createState(TODAY), '2027-06-01'), false);
});
