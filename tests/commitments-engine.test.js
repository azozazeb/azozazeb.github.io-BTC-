// Tests for the calculation engine embedded in commitments/index.html.
// Run: node --test tests/
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const file = process.env.ENGINE_SRC || path.join(__dirname, '..', 'commitments', 'index.html');
const raw = fs.readFileSync(file, 'utf8');
const m = raw.match(/<script id="engine">([\s\S]*?)<\/script>/);
const src = (m ? m[1] : raw) + '\n;globalThis.CommitEngine = CommitEngine;';
const ctx = { console };
vm.createContext(ctx);
vm.runInContext(src, ctx);
const E = ctx.CommitEngine;
const { D } = E;
const plain = x => JSON.parse(JSON.stringify(x));

const TODAY = '2026-12-01';

function stateWith(items, settings = {}) {
  const st = E.createState();
  Object.assign(st.settings, settings);
  for (const it of items) E.addItem(st, it, TODAY);
  return st;
}
const calc = (st, i = 0, today = TODAY) => E.computeItem(st.items[i], st.settings, today);
const annual = (o = {}) => Object.assign({ name: 'تأمين', category: 'insurance', amount: 2400, cycle: 12, saved: 0, priority: 'essential' }, o);

/* ------------------------------------------------------------------ dates */
test('addMonths keeps the anchor day across short months', () => {
  assert.equal(D.addMonths('2027-01-31', 1, 31), '2027-02-28');
  assert.equal(D.addMonths('2027-02-28', 1, 31), '2027-03-31');
  assert.equal(D.addMonths('2026-12-15', -12), '2025-12-15');
  assert.equal(D.addMonths('2026-11-30', 3, 30), '2027-02-28');
});

test('monthsLeft counts monthly saving opportunities before the due date', () => {
  assert.equal(E.monthsLeft(TODAY, '2027-12-01'), 12);   // exactly a year
  assert.equal(E.monthsLeft(TODAY, '2027-02-11'), 3);    // Dec, Jan, Feb 1
  assert.equal(E.monthsLeft(TODAY, '2026-12-20'), 1);    // under a month
  assert.equal(E.monthsLeft(TODAY, TODAY), 0);
  assert.equal(E.monthsLeft(TODAY, '2026-11-20'), 0);
});

/* --------------------------------------------- 1) annual, due date far away */
test('annual far away: fixed = amount/12, flexible spreads over remaining months', () => {
  const st = stateWith([annual({ nextDue: '2027-12-01', method: 'fixed' }), annual({ nextDue: '2027-12-01', method: 'due' }),
    annual({ nextDue: '2027-10-01', method: 'due', saved: 400 })]);
  const a = calc(st, 0), b = calc(st, 1), c = calc(st, 2);
  assert.equal(a.monthly, 200);
  assert.equal(b.monthly, 200);               // 2400 / 12
  assert.equal(c.monthsLeft, 10);
  assert.equal(c.monthly, 200);               // (2400 − 400) / 10
  assert.equal(a.status, 'ok');
  assert.equal(a.immediate, false);
  assert.equal(a.annual, 2400);
});

/* -------------------------------------------- 2) annual, due date is close */
test('annual close: flexible rises, fixed stays stable but flags "behind"', () => {
  const st = stateWith([annual({ nextDue: '2027-02-11', saved: 600, method: 'due' }), annual({ nextDue: '2027-02-11', saved: 600, method: 'fixed' })]);
  const flex = calc(st, 0), fixed = calc(st, 1);
  assert.equal(flex.monthsLeft, 3);
  assert.equal(flex.monthly, 600);            // (2400 − 600) / 3
  assert.equal(fixed.monthly, 200);
  assert.equal(fixed.behind, true);
  assert.equal(fixed.dueMonthly, 600);
});

test('due in under a month: the whole remainder is needed now', () => {
  const st = stateWith([annual({ nextDue: '2026-12-11', saved: 700, amount: 1200 })]);
  const c = calc(st);
  assert.equal(c.immediate, true);
  assert.equal(c.monthly, 500);
  assert.equal(c.dueNow, 500);
  assert.equal(c.daysLeft, 10);
  assert.equal(c.status, 'warn');             // within 14 days, not within 7
  assert.equal(calc(st, 0, '2026-12-05').status, 'danger'); // 6 days left
});

test('warning thresholds follow the settings', () => {
  const st = stateWith([annual({ nextDue: '2026-12-21' })], { warnDays: 30, urgentDays: 3 });
  assert.equal(calc(st).status, 'warn');
  st.settings.warnDays = 14;
  assert.equal(calc(st).status, 'ok');
});

/* ---------------------------------------------------- 3) fully saved = ready */
test('fully saved: requirement is zero and status is ready', () => {
  const st = stateWith([annual({ nextDue: '2026-12-05', saved: 2400 }), annual({ nextDue: '2027-06-01', saved: 2500, method: 'fixed' })]);
  for (const i of [0, 1]) {
    const c = calc(st, i);
    assert.equal(c.monthly, 0);
    assert.equal(c.ready, true);
    assert.equal(c.status, 'ready');
    assert.equal(c.dueNow, 0);
  }
});

/* -------------------------------------------------------- 4) overdue unpaid */
test('overdue and unpaid: red, remainder due immediately, shows in this month', () => {
  const st = stateWith([annual({ nextDue: '2026-11-25', saved: 1000 })]);
  const c = calc(st);
  assert.equal(c.overdue, true);
  assert.equal(c.daysLeft, -6);
  assert.equal(c.status, 'danger');
  assert.equal(c.monthly, 1400);
  const sum = E.summarize(st, TODAY);
  assert.equal(sum.attention.length, 1);
  assert.equal(sum.dueSoon.length, 1);
  const sch = E.schedule(st, TODAY);
  assert.equal(sch.months[0].items[0].overdue, true);
  assert.equal(sch.months[11].items.length, 1); // next year's occurrence: 2027-11-25
  assert.equal(sch.months[11].items[0].date, '2027-11-25');
});

test('overdue even when fully saved is still red until paid', () => {
  const st = stateWith([annual({ nextDue: '2026-11-25', saved: 2400 })]);
  assert.equal(calc(st).status, 'danger');
});

/* ------------------------------------------------ 5) renewal at higher price */
test('editing the amount records the price change and the +12% indicator', () => {
  const st = stateWith([annual({ amount: 2140, nextDue: '2027-03-01' }), annual({ name: 'ب', amount: 300, nextDue: '2027-03-01' })]);
  const { change } = E.updateItem(st, st.items[0].id, { amount: 2400 }, '2026-06-01');
  assert.deepEqual(plain(change), { date: '2026-06-01', from: 2140, to: 2400, pct: 12.1 });
  const p = E.priceChange(st.items[0], TODAY);
  assert.equal(p.scope, 'year');
  assert.equal(Math.round(p.pct), 12);
  assert.equal(p.diff, 260);
  E.updateItem(st, st.items[1].id, { amount: 360 }, '2026-10-01');
  const top = E.summarize(st, TODAY).topIncreases.map(r => r.item.name);
  assert.deepEqual(plain(top), ['ب', 'تأمين']);       // +20% before +12%
  // a change older than a year is reported as "since last change"
  assert.equal(E.priceChange(st.items[0], '2027-08-01').scope, 'last');
  // no history → no badge
  assert.equal(E.priceChange(E.normalizeItem(annual()), TODAY), null);
});

test('paying a renewal at a higher price can adopt it as the new amount', () => {
  const st = stateWith([annual({ amount: 2140, saved: 2140, nextDue: '2026-12-10' })]);
  const id = st.items[0].id;
  const pay = E.markPaid(st, id, { date: '2026-12-09', amount: 2400, adopt: true }, TODAY);
  const it = st.items[0];
  assert.equal(pay.deducted, 2140);
  assert.equal(it.saved, 0);
  assert.equal(it.amount, 2400);
  assert.equal(it.nextDue, '2027-12-10');
  assert.equal(it.priceHistory.length, 1);
  assert.equal(E.priceChange(it, TODAY).pct, 12.1);
});

/* ------------------------------------------------------- 6) pause optional */
test('pausing an optional item removes it from totals and shows the saving', () => {
  const st = stateWith([
    annual({ nextDue: '2027-12-01' }),                                           // 200/mo essential
    { name: 'بث', category: 'subs', amount: 45, cycle: 1, nextDue: '2026-12-20', priority: 'optional' },
    { name: 'نادي', category: 'subs', amount: 450, cycle: 3, nextDue: '2027-03-01', priority: 'optional', method: 'fixed' },
  ]);
  let s = E.summarize(st, TODAY).totals;
  assert.equal(s.essential, 200);
  assert.equal(s.optional, 195);              // 45 now + 450/3
  assert.equal(s.monthly, 395);
  assert.deepEqual(plain(s.optionalSavings), { monthly: 195, yearly: 2340 });
  assert.deepEqual(plain(E.pauseSavings(st.items[2])), { monthly: 150, yearly: 1800 });

  E.setStatus(st, st.items[2].id, 'paused');
  s = E.summarize(st, TODAY).totals;
  assert.equal(s.optional, 45);
  assert.equal(s.monthly, 245);
  assert.equal(s.annual, 2400 + 540);
  assert.equal(calc(st, 2).status, 'paused');
  assert.equal(calc(st, 2).monthly, 0);
  assert.equal(E.filterRows(E.summarize(st, TODAY).rows, {}).length, 2);
  assert.equal(E.filterRows(E.summarize(st, TODAY).rows, { showPaused: true, priority: 'optional' }).length, 2);
});

/* ------------------------------------------------------------ payments flow */
test('mark paid deducts saved, moves the date one cycle, delete-latest undoes it', () => {
  const st = stateWith([{ name: 'إيجار', amount: 3000, cycle: 1, nextDue: '2027-01-31', saved: 1000, category: 'housing' }]);
  const it = st.items[0];
  const p1 = E.markPaid(st, it.id, { date: '2027-01-30', amount: 3000 }, TODAY);
  assert.equal(it.saved, 0);
  assert.equal(p1.deducted, 1000);
  assert.equal(it.nextDue, '2027-02-28');
  E.markPaid(st, it.id, {}, TODAY);
  assert.equal(it.nextDue, '2027-03-31');     // anchor day 31 restored
  const p2 = it.payments[1];
  assert.equal(E.deletePayment(st, it.id, p2.id).reverted, true);
  assert.equal(it.nextDue, '2027-02-28');
  // deleting an older (non-latest) record only removes the record
  E.markPaid(st, it.id, {}, TODAY);
  assert.equal(E.deletePayment(st, it.id, p1.id).reverted, false);
  assert.equal(it.nextDue, '2027-03-31');
  assert.equal(it.payments.length, 1);
});

test('editing a payment amount keeps saved consistent', () => {
  const st = stateWith([annual({ saved: 2400, nextDue: '2026-12-10' })]);
  const it = st.items[0];
  const p = E.markPaid(st, it.id, { amount: 2000 }, TODAY);
  assert.equal(it.saved, 400);
  E.editPayment(st, it.id, p.id, { amount: 2300 });
  assert.equal(it.saved, 100);
  assert.equal(p.deducted, 2300);
  E.editPayment(st, it.id, p.id, { amount: 1000, date: '2026-12-08' });
  assert.equal(it.saved, 1400);
  assert.equal(p.date, '2026-12-08');
});

test('deleting a payment that adopted a new price restores the old price', () => {
  const st = stateWith([annual({ amount: 2140, saved: 2140, nextDue: '2026-12-10' })]);
  const it = st.items[0];
  const p = E.markPaid(st, it.id, { amount: 2400, adopt: true }, TODAY);
  E.deletePayment(st, it.id, p.id);
  assert.equal(it.amount, 2140);
  assert.equal(it.saved, 2140);
  assert.equal(it.priceHistory.length, 0);
  assert.equal(it.nextDue, '2026-12-10');
});

/* --------------------------------------------------------- 12-month table */
test('schedule places occurrences per month and flags heavy months', () => {
  const st = stateWith([
    { name: 'إيجار', amount: 1000, cycle: 1, nextDue: '2026-12-27' },
    annual({ nextDue: '2027-03-15' }),                                   // 2400 once
    { name: 'ربعي', amount: 300, cycle: 3, nextDue: '2027-01-10' },
  ], { heavyPct: 25 });
  const s = E.schedule(st, TODAY);
  assert.equal(s.months.length, 12);
  assert.equal(s.months[0].key, '2026-12');
  assert.equal(s.avg, E.round2((12000 + 2400 + 1200) / 12));          // 1300
  assert.equal(s.threshold, 1625);
  const totals = s.months.map(m => m.total);
  assert.deepEqual(plain(totals), [1000, 1300, 1000, 3400, 1300, 1000, 1000, 1300, 1000, 1000, 1300, 1000]);
  assert.deepEqual(plain(s.months.map(m => m.heavy)), plain(totals.map(t => t > 1625)));
  assert.equal(s.heavyCount, 1);
});

/* ---------------------------------------------------------- totals & misc */
test('summary totals, saved progress and attention list', () => {
  const st = E.demoState(TODAY);
  const s = E.summarize(st, TODAY);
  assert.equal(s.totals.activeCount, 6);
  assert.equal(s.totals.monthly, E.round2(s.totals.essential + s.totals.optional));
  assert.equal(s.attention.length, 2);        // fee in 10 days (orange) + streaming in 5 days (red)
  assert.deepEqual(plain(s.attention.map(r => r.c.status)), ['danger', 'warn']);
  assert.ok(s.totals.savedProgress > 0 && s.totals.savedProgress < 1);
  assert.equal(s.topIncreases[0].item.name, 'تخزين سحابي سنوي');
  assert.equal(Math.round(s.topIncreases[1].price.pct), 12);
  assert.equal(s.rows.find(r => r.item.name === 'تخزين سحابي سنوي').c.status, 'ready');
});

test('sorting by due date, amount and priority', () => {
  const st = E.demoState(TODAY);
  const rows = E.summarize(st, TODAY).rows;
  const names = mode => E.sortRows(rows, mode).map(r => r.item.name);
  assert.equal(names('due')[0], 'اشتراك منصة البث');
  assert.equal(names('amount')[0], 'إيجار الشقة');
  const pr = E.sortRows(rows, 'priority').map(r => r.item.priority);
  assert.deepEqual(plain(pr), ['essential', 'essential', 'essential', 'optional', 'optional', 'optional']);
});

test('import validation and normalisation', () => {
  assert.throws(() => E.normalizeState({ foo: 1 }));
  const st = E.normalizeState({ settings: { warnDays: '20', theme: 'x' }, items: [{ name: ' ', amount: '99.999', cycle: 0, nextDue: 'bad', category: 'zzz' }] }, TODAY);
  assert.equal(st.settings.warnDays, 20);
  assert.equal(st.settings.theme, 'auto');
  const it = st.items[0];
  assert.equal(it.name, 'بدون اسم');
  assert.equal(it.amount, 100);
  assert.equal(it.cycle, 1);
  assert.equal(it.nextDue, TODAY);
  assert.equal(it.category, 'other');
  // round-trip of a full state is stable
  const demo = E.demoState(TODAY);
  assert.deepEqual(plain(E.normalizeState(plain(demo), TODAY)), plain(demo));
});

test('requirements round up to the halala', () => {
  const st = stateWith([{ name: 'x', amount: 1000, cycle: 3, nextDue: '2027-03-01', method: 'fixed' }]);
  assert.equal(calc(st).monthly, 333.34);
});

/* ------------------------------------------------- commitments account (wallet) */
test('wallet: balance, allocated, surplus and shares per commitment', () => {
  const st = E.demoState(TODAY);
  const w = E.walletSummary(st, TODAY);
  assert.equal(w.deposits, 4000);
  assert.equal(w.allocated, 3310);
  assert.equal(w.balance, 4000);
  assert.equal(w.surplus, 690);
  assert.equal(w.surplusPct, 17.3);
  assert.equal(w.shares[0].name, 'إيجار الشقة');
  assert.equal(w.shares[0].pct, 37.5);           // 1500 / 4000
  assert.equal(w.injectedThisMonth, 2000);       // only the deposit dated this month
});

test('wallet: paying from the account lowers the balance; excess comes from surplus', () => {
  const st = E.createState();
  E.addTx(st, { type: 'deposit', amount: 2000 }, TODAY);
  const it = E.addItem(st, annual({ amount: 1200, saved: 1000, nextDue: '2026-12-10' }), TODAY);
  assert.equal(it._funded, 0);                   // 1,000 came from the 2,000 deposited
  assert.equal(E.walletBalance(st).surplus, 1000);
  const p = E.markPaid(st, it.id, { amount: 1300 }, TODAY);
  const w = E.walletBalance(st);
  assert.equal(w.balance, 700);
  assert.equal(w.allocated, 0);
  assert.equal(w.surplus, 700);                  // 1000 − (1300 − 1000)
  E.deletePayment(st, it.id, p.id);              // undo restores everything
  assert.deepEqual(plain(E.walletBalance(st)), { deposits: 2000, withdrawals: 0, paid: 0, balance: 2000, allocated: 1000, surplus: 1000 });
  // paid from outside: the allocated money is released to the surplus
  E.markPaid(st, it.id, { amount: 1200, fromWallet: false }, TODAY);
  assert.equal(E.walletBalance(st).balance, 2000);
  assert.equal(E.walletBalance(st).surplus, 2000);
});

test('wallet: allocating more than the surplus injects only the shortfall', () => {
  const st = E.createState();
  E.addTx(st, { type: 'deposit', amount: 300, note: 'x' }, TODAY);
  const it = E.addItem(st, annual({ nextDue: '2027-06-01' }), TODAY);
  const r = E.allocate(st, it.id, 500, TODAY);
  assert.deepEqual(plain(r), { amount: 500, injected: 200 });
  assert.equal(E.walletBalance(st).surplus, 0);
  assert.equal(E.unallocate(st, it.id, 9999), 500);
  assert.equal(E.walletBalance(st).surplus, 500);
  // adding an item with existing savings injects what the surplus cannot cover
  const it2 = E.addItem(st, annual({ saved: 800, nextDue: '2027-06-01' }), TODAY);
  assert.equal(it2._funded, 300);
  assert.equal(E.walletBalance(st).surplus, 0);
  // raising saved via edit does the same
  const { funded } = E.updateItem(st, it2.id, { saved: 900 }, TODAY);
  assert.equal(funded, 100);
  assert.ok(!('_funded' in JSON.parse(JSON.stringify(it2))));
});

test('wallet: distributing surplus for this month or nearest due', () => {
  const st = E.createState();
  E.addTx(st, { type: 'deposit', amount: 1000 }, TODAY);
  E.addItem(st, annual({ name: 'سنوي', nextDue: '2027-12-01' }), TODAY);                         // 200/mo
  E.addItem(st, { name: 'رسوم', amount: 500, cycle: 12, nextDue: '2026-12-20' }, TODAY);          // 500 now
  E.addItem(st, { name: 'ربعي', amount: 600, cycle: 3, nextDue: '2027-03-01', method: 'fixed' }, TODAY); // 200/mo
  const m = E.planDistribution(st, TODAY, 'month');
  assert.deepEqual(plain(m.allocations.map(a => [a.name, a.amount])), [['رسوم', 500], ['ربعي', 200], ['سنوي', 200]]);
  assert.equal(m.left, 100);
  const d = E.planDistribution(st, TODAY, 'due');
  assert.deepEqual(plain(d.allocations.map(a => [a.name, a.amount, a.full])), [['رسوم', 500, true], ['ربعي', 500, false]]);
  E.applyDistribution(st, m.allocations, TODAY);
  assert.equal(E.walletBalance(st).surplus, 100);
  assert.equal(st.items[1].saved, 500);
});

test('wallet: next-month coverage and commitments the surplus can close', () => {
  const st = E.createState();
  E.addTx(st, { type: 'deposit', amount: 1600 }, TODAY);
  E.addItem(st, { name: 'إيجار', amount: 1000, cycle: 1, nextDue: '2026-12-27', saved: 1000 }, TODAY);
  E.addItem(st, { name: 'رخصة', amount: 300, cycle: 12, nextDue: '2027-05-01', saved: 100 }, TODAY);
  E.addItem(st, { name: 'بث', amount: 40, cycle: 1, nextDue: '2026-12-15' }, TODAY);
  const w = E.walletSummary(st, TODAY);
  assert.equal(w.surplus, 500);
  // January: rent 1,000 (fully uncovered: current savings go to December) + streaming 40
  assert.equal(w.nextMonth.key, '2027-01');
  assert.equal(w.nextMonth.uncovered, 1040);
  assert.equal(Math.round(w.nextMonth.cover * 100), 48);
  // annual licence (200 left) listed before the monthly streaming (40)
  assert.deepEqual(plain(w.closable.map(c => [c.name, c.remaining])), [['رخصة', 200], ['بث', 40]]);
});

test('wallet: old data without an account opens it with what is already saved', () => {
  const st = E.normalizeState({ items: [annual({ saved: 700, nextDue: '2027-06-01' }), annual({ saved: 300, nextDue: '2027-06-01' })] }, TODAY);
  assert.equal(st.wallet.transactions.length, 1);
  assert.equal(st.wallet.transactions[0].amount, 1000);
  assert.equal(E.walletBalance(st).surplus, 0);
  // edit / delete ledger entries, withdrawals reduce the balance
  const t = E.addTx(st, { type: 'withdraw', amount: 100 }, TODAY);
  assert.equal(E.walletBalance(st).surplus, -100);  // deficit
  E.editTx(st, t.id, { amount: 50 });
  assert.equal(E.walletBalance(st).balance, 950);
  E.deleteTx(st, t.id);
  assert.equal(E.walletBalance(st).balance, 1000);
  assert.throws(() => E.addTx(st, { type: 'deposit', amount: 0 }, TODAY));
});

test('wallet: deleting a commitment keeps the balance (its payments become withdrawals)', () => {
  const st = E.createState();
  E.addTx(st, { type: 'deposit', amount: 1000 }, TODAY);
  const it = E.addItem(st, annual({ amount: 400, saved: 400, nextDue: '2026-12-10' }), TODAY);
  E.markPaid(st, it.id, {}, TODAY);
  E.allocate(st, it.id, 100, TODAY);
  assert.equal(E.walletBalance(st).balance, 600);
  E.removeItem(st, it.id);
  assert.deepEqual(plain([E.walletBalance(st).balance, E.walletBalance(st).surplus]), [600, 600]);
});

test('wallet: opening balances and pre-existing savings do not count as this month’s injection', () => {
  const st = E.normalizeState({ items: [annual({ saved: 700, nextDue: '2027-06-01' })] }, TODAY);
  E.addItem(st, annual({ saved: 300, nextDue: '2027-06-01' }), TODAY);
  assert.equal(E.walletSummary(st, TODAY).injectedThisMonth, 0);
  E.allocate(st, st.items[0].id, 50, TODAY);               // a direct top-up is a real injection
  E.addTx(st, { type: 'deposit', amount: 400 }, TODAY);
  assert.equal(E.walletSummary(st, TODAY).injectedThisMonth, 450);
  // flag survives export/import
  assert.equal(E.normalizeState(plain(st), TODAY).wallet.transactions[0].opening, true);
});

/* ------------------------------------------------------------- one-time */
const once = (o = {}) => Object.assign({ name: 'رسوم رخصة', category: 'gov', amount: 1200, oneTime: true, cycle: 12, saved: 0, priority: 'essential', nextDue: '2027-03-15' }, o);

test('one-time: always uses the due-date method and is not a yearly cost', () => {
  const st = stateWith([once({ method: 'fixed', saved: 300 })], { defaultMethod: 'fixed' });
  const it = st.items[0];
  assert.equal(it.cycle, 1);
  const c = calc(st);
  assert.equal(c.method, 'due');
  assert.equal(c.monthsLeft, 4);                 // Dec, Jan, Feb, Mar
  assert.equal(c.monthly, 225);                  // (1200 − 300) / 4
  assert.equal(c.fixedMonthly, 225);
  assert.equal(c.annual, 0);
  assert.equal(E.itemCycleLabel(it), 'مرة واحدة');
  const t = E.summarize(st, TODAY).totals;
  assert.deepEqual(plain([t.monthly, t.annual]), [225, 0]);
});

test('one-time: within a month the whole remainder is immediate', () => {
  const st = stateWith([once({ nextDue: '2026-12-20', saved: 200 })]);
  const c = calc(st);
  assert.equal(c.immediate, true);
  assert.equal(c.monthly, 1000);
});

test('one-time: paying it moves it to done (no next cycle) and out of totals; undo restores it', () => {
  const st = stateWith([once({ saved: 1200 }), annual({ nextDue: '2027-12-01' })]);
  const it = st.items[0];
  const pay = E.markPaid(st, it.id, {}, '2027-03-10');
  assert.equal(it.status, 'done');
  assert.equal(it.doneAt, '2027-03-10');
  assert.equal(it.nextDue, '2027-03-15');        // not advanced
  assert.equal(it.saved, 0);
  const c = calc(st);
  assert.deepEqual(plain([c.status, c.monthly, c.remaining, c.overdue]), ['done', 0, 0, false]);
  const sum = E.summarize(st, TODAY);
  assert.equal(sum.totals.doneCount, 1);
  assert.equal(sum.totals.activeCount, 1);
  assert.equal(sum.totals.pausedCount, 0);
  assert.ok(!sum.attention.some(r => r.item.id === it.id));
  // hidden from the list unless asked
  assert.equal(E.filterRows(sum.rows, {}).length, 1);
  assert.equal(E.filterRows(sum.rows, { showDone: true }).length, 2);
  assert.equal(E.filterRows(sum.rows, { cycle: 'once', showDone: true }).length, 1);
  assert.equal(E.filterRows(sum.rows, { cycle: '12' }).length, 1);
  // pause/resume cannot reopen it
  E.setStatus(st, it.id, 'active');
  assert.equal(it.status, 'done');
  // survives export/import
  const back = E.normalizeState(plain(st), TODAY).items[0];
  assert.deepEqual(plain([back.oneTime, back.status, back.doneAt]), [true, 'done', '2027-03-10']);
  // deleting the payment undoes it
  assert.equal(E.deletePayment(st, it.id, pay.id).reverted, true);
  assert.deepEqual(plain([it.status, it.saved, it.doneAt, it.nextDue]), ['active', 1200, null, '2027-03-15']);
});

test('one-time: appears once in the 12-month plan and does not raise the monthly average', () => {
  const st = stateWith([once(), annual({ amount: 1200, nextDue: '2027-06-01' })]);
  const s = E.schedule(st, TODAY);
  const hits = s.months.filter(m => m.items.some(x => x.name === 'رسوم رخصة'));
  assert.deepEqual(plain(hits.map(m => m.key)), ['2027-03']);
  assert.equal(s.avg, 100);                      // only the annual 1200 / 12
  // overdue one-time: shows in the current month only
  const st2 = stateWith([once({ nextDue: '2026-11-01' })]);
  const s2 = E.schedule(st2, TODAY);
  assert.equal(s2.months.reduce((n, m) => n + m.items.length, 0), 1);
  assert.equal(s2.months[0].items[0].overdue, true);
});

test('one-time: switching it to a recurring cycle reactivates a done item', () => {
  const st = stateWith([once({ saved: 1200 })]);
  const it = st.items[0];
  E.markPaid(st, it.id, {}, TODAY);
  E.updateItem(st, it.id, { oneTime: false, cycle: 12 }, TODAY);
  assert.deepEqual(plain([it.oneTime, it.status, it.cycle]), [false, 'active', 12]);
});

/* ------------------------------------------------------------- skip cycle */
test('skip cycle: moves the due date one cycle, keeps savings and the account untouched', () => {
  const st = E.createState();
  E.addTx(st, { type: 'deposit', amount: 500 }, TODAY);
  const it = E.addItem(st, annual({ name: 'بث', amount: 50, cycle: 1, saved: 30, nextDue: '2026-12-05', priority: 'optional' }), TODAY);
  const before = plain(E.walletBalance(st));
  const pay = E.skipCycle(st, it.id, TODAY);
  assert.equal(it.nextDue, '2027-01-05');
  assert.equal(it.saved, 30);
  assert.deepEqual(plain(E.walletBalance(st)), before);
  assert.deepEqual(plain([pay.skipped, pay.amount, pay.deducted, pay.fromWallet, pay.dueDate]), [true, 0, 0, false, '2026-12-05']);
  // a skip is not a paid amount; editing its amount is ignored
  E.editPayment(st, it.id, pay.id, { amount: 99 });
  assert.equal(pay.amount, 0);
  // survives export/import
  assert.equal(E.normalizeState(plain(st), TODAY).items[0].payments[0].skipped, true);
  // deleting it undoes the skip
  assert.equal(E.deletePayment(st, it.id, pay.id).reverted, true);
  assert.deepEqual(plain([it.nextDue, it.saved, it.payments.length]), ['2026-12-05', 30, 0]);
});

test('skip cycle: not allowed for one-time or paused commitments', () => {
  const st = stateWith([once(), annual()]);
  assert.throws(() => E.skipCycle(st, st.items[0].id, TODAY));
  E.setStatus(st, st.items[1].id, 'paused');
  assert.throws(() => E.skipCycle(st, st.items[1].id, TODAY));
});
