// 記録一覧の折りたたみのテスト
import assert from 'assert/strict';
import { loadFunctions, makeRunner } from './helpers/app.mjs';

const { test, finish } = makeRunner();
const noop = () => {};
const make = (over = {}) => {
  const els = {};
  const el = id => els[id] ??= { value: '', cls: new Set(), attrs: {}, classList: { toggle(c, on){ on ? els[id].cls.add(c) : els[id].cls.delete(c); } },
    querySelector: () => ({ setAttribute: (k, v) => { els[id].attrs[k] = v; } }) };
  const app = loadFunctions(['renderEntryCard', 'renderEntriesTable', 'toggleEntry', 'openEntryFor', 'markCommentRead', 'closeAllEntries'], {
    document: { getElementById: id => /^(card|row)-/.test(id) || els[id] ? el(id) : null, querySelectorAll: () => [] },
    users: [], currentUser: { id: 'u1', name: '園長', role: 'principal' },
    entries: [{ id: 1, staff: '先生A', date: '2026-11-05', weather: '晴', fiscalYear: 2026, activity: '<b>どんぐり拾い</b>', reflection: '最後の一文', comments: [{ userName: '園長', role: 'principal', text: 'よい', createdAt: '2026-11-05T09:00:00Z' }] },
      { id: 2, staff: '先生B', date: '2026-11-05', weather: '晴', fiscalYear: 2026 }],
    clearFilters: noop, populateStaffSearchSelect: noop, showView: noop, saveLocal: noop, renderEntries: noop, showToast: noop, touchSync: noop, fsUpdateField: async () => {}, ...over });
  const card = i => app.renderEntryCard(app.ctx.entries[i]);
  const folded = i => /class="entry-card [^"]*folded/.test(card(i));
  return { app, els, card, folded };
};

await test('最初はたたまれていて、冒頭とコメント数だけが見える', () => {
  const { card, folded } = make();
  assert.ok(folded(0));
  const toggle = card(0).match(/<button class="entry-toggle"[\s\S]*?<\/button>/)[0];
  assert.match(toggle, /aria-expanded="false"/);
  assert.match(toggle, /&lt;b&gt;どんぐり拾い/);
  assert.match(toggle, /💬 1/);
  assert.ok(!toggle.includes('最後の一文'));
});
await test('押すとその1件だけ開き、描き直しても開いたまま。もう一度押すとたたむ', () => {
  const { app, els, folded } = make();
  app.toggleEntry(1);
  assert.ok(!els['card-1'].cls.has('folded'));
  assert.equal(els['card-1'].attrs['aria-expanded'], 'true');
  assert.deepEqual([folded(0), folded(1)], [false, true]);
  app.toggleEntry(1);
  assert.ok(els['card-1'].cls.has('folded'));
  assert.ok(folded(0));
});
await test('本文が空の日誌でも表示できる', () => assert.match(make().card(1), /（記録なし）/));
await test('記入状況の ○ から開いた日誌は、全文が見える', () => {
  const { app, folded } = make();
  app.openEntryFor('先生A', '2026-11-05');
  assert.deepEqual([folded(0), folded(1)], [false, true]);
});
await test('新着コメントを押すと、コメントが見えるように開く', async () => {
  const { app, folded } = make();
  await app.markCommentRead(1);
  assert.ok(!folded(0));
});
await test('テーブル表示でも1行ずつ全文を開ける', () => {
  const { app } = make();
  const row = () => app.renderEntriesTable(app.ctx.entries).match(/<tr class="([^"]*)" id="row-1"/)[1];
  assert.ok(!/expanded/.test(row()));
  app.toggleEntry(1);
  assert.match(row(), /expanded/);
});
await test('ログアウトすると、次の人にはたたんだ状態で出る', () => {
  const { app, folded } = make();
  app.toggleEntry(1); app.closeAllEntries();
  assert.ok(folded(0));
});
finish();
