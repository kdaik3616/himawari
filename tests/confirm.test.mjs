// 確認・保存・同期のテスト（試験用サーバーの偽 Firestore に対して実行）
import assert from 'assert/strict';
import { loadFunctions, makeRunner, memoryStorage } from './helpers/app.mjs';
import { startPreview } from './preview-server.mjs';

const { test, finish } = makeRunner();
const principal = { id: 'u1', name: '園長', role: 'principal' };
const vice = { id: 'u2', name: '副園長', role: 'vice_principal' };
const T = '2026-11-27T01:00:00.000Z';
const ENTRY = { id: 1, staff: '先生A', date: '2026-11-05', confirmations: [], comments: [], isDraft: false };
const quiet = { warn(){}, error(){}, log(){} };

async function setup(names, { entry = {}, sync = {}, globals = {} } = {}){
  const srv = await startPreview({ seed: { h_entries: [{ ...ENTRY, ...entry }], h_config: [{ id: '_sync', entries: 100, ...sync }], h_users: [principal, vice] } });
  const toasts = [];
  const app = loadFunctions(names, {
    fetch: (u, o) => fetch(String(u).replace(/^https:\/\/[^/]+/, srv.base), o),
    localStorage: memoryStorage(), console: quiet, currentUser: principal,
    localSyncMeta: { entries: 100, notices: 0, homediary: 0, users: 0, loginOrder: 0, dayoff: 0 },
    showToast: m => toasts.push(m), ...globals });
  return { srv, app, toasts };
}
const ids = srv => srv.get('h_entries', 1).confirmations.map(c => c.userId);

{
  const { srv, app } = await setup(['fsUpdateLatest', 'fsUpdateField', 'fsUpdateFields', 'fsDelete', 'applyConfirmation']);
  await test('ほぼ同時の確認が両方残る', async () => {
    await Promise.all([principal, vice].map(u => app.fsUpdateLatest('h_entries', '1', 'confirmations', c => app.applyConfirmation(c, u, true, T))));
    assert.deepEqual(ids(srv).sort(), ['u1', 'u2']);
  });
  await test('同じ人の確認は二重にならない', async () => {
    await app.fsUpdateLatest('h_entries', '1', 'confirmations', c => app.applyConfirmation(c, vice, true, T));
    assert.equal(ids(srv).length, 2);
  });
  await test('取消は自分の分だけ', async () => {
    const v = await app.fsUpdateLatest('h_entries', '1', 'confirmations', c => app.applyConfirmation(c, principal, false, T));
    assert.deepEqual(ids(srv), ['u2']);
    assert.deepEqual(v.map(c => c.userId), ['u2']);
  });
  await test('部分更新は他の項目を消さない', async () => {
    await app.fsUpdateFields('h_entries', '1', { activity: '新しい', support: '援助' });
    assert.equal(srv.get('h_entries', 1).staff, '先生A');
    assert.equal(srv.get('h_entries', 1).activity, '新しい');
  });
  await test('書き込み・削除の拒否は例外になる', async () => {
    srv.setFail(true);
    await assert.rejects(app.fsUpdateField('h_entries', '1', 'comments', []));
    await assert.rejects(app.fsDelete('h_entries', '1'));
  });
  await test('最新を取得できない時は書き込まない', async () => {
    srv.setFail('read');
    await assert.rejects(app.fsUpdateLatest('h_entries', '1', 'confirmations', () => []));
    srv.setFail(false);
    assert.deepEqual(ids(srv), ['u2']);
  });
  await srv.close();
}

{
  const { srv, app } = await setup(['touchSync'], { sync: { entries: 200 } });
  await test('他端末の未取得の変更を飛ばさない', async () => {
    await app.touchSync('entries');
    assert.equal(app.ctx.localSyncMeta.entries, 100);
    assert.ok(srv.get('h_config', '_sync').entries > 200);
  });
  await test('未取得の変更がなければ手元の同期時刻も進む', async () => {
    app.ctx.localSyncMeta.entries = srv.get('h_config', '_sync').entries;
    await app.touchSync('entries');
    assert.equal(app.ctx.localSyncMeta.entries, srv.get('h_config', '_sync').entries);
  });
  await srv.close();
}

{
  const noop = () => {};
  const { srv, app } = await setup(['pollData'], { sync: { entries: 300 }, globals: {
    entries: [ENTRY], users: [], notices: [], homeDiaryEntries: [], loginOrder: null, currentView: 'entries', knownNoticeIds: null,
    saveLocal: noop, renderYearTree: noop, renderEntries: noop, populatePcFilters: noop, isCommentInputActive: () => false,
    fetchEntries: async () => [] } });
  await test('日誌の取得に失敗したら同期済みにしない', async () => {
    await app.pollData();
    assert.equal(app.ctx.localSyncMeta.entries, 100);
  });
  await srv.close();
}

{
  const noop = () => {};
  const other = { userId: 'u2', userName: '副園長', role: 'vice_principal', confirmedAt: T };
  const input = { value: '新しいコメント' };
  const { srv, app, toasts } = await setup(['confirmEntry', 'addComment'], { entry: { confirmations: [other], comments: [{ id: 1, text: '先のコメント' }] }, globals: {
    entries: [{ ...ENTRY }], saveLocal: noop, renderEntries: noop, refreshCommentLists: noop, confirm: () => true,
    document: { getElementById: () => input } } });
  await test('画面が古くても、確認で相手の確認を消さない', async () => {
    await app.confirmEntry(1);
    assert.deepEqual(ids(srv).sort(), ['u1', 'u2']);
    assert.equal(app.ctx.entries[0].confirmations.length, 2);
  });
  await test('画面が古くても、コメントで先のコメントを消さない', async () => {
    await app.addComment(1);
    assert.deepEqual(srv.get('h_entries', 1).comments.map(c => c.text), ['先のコメント', '新しいコメント']);
  });
  await test('コメントの保存に失敗したら文章を戻す', async () => {
    srv.setFail(true); input.value = '消えないで';
    await app.addComment(1);
    assert.equal(input.value, '消えないで');
    assert.match(toasts.at(-1), /⚠️/);
  });
  await srv.close();
}
finish();
