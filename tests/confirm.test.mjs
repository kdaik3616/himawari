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
    fetchEntries: async () => null } });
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

{
  // 早朝の日付ずれは日本時間でだけ起きるため、時間帯を固定した子プロセスで試す
  const { execFileSync } = await import('child_process');
  const run = expr => execFileSync(process.execPath, ['--input-type=module', '-e',
    `import { loadFunctions } from ${JSON.stringify(new URL('./helpers/app.mjs', import.meta.url).href)};
     const { localDateStr } = loadFunctions(['localDateStr']); console.log(${expr});`], { env: { ...process.env, TZ: 'Asia/Tokyo' } }).toString().trim();
  await test('朝8時半でも今日の日付になる', () =>
    assert.equal(run("localDateStr(new Date('2026-11-05T08:30:00+09:00'))"), '2026-11-05'));
  await test('月初の0時が前月末にならない', () =>
    assert.equal(run('localDateStr(new Date(2026,10,1))'), '2026-11-01'));
}

{
  const noop = () => {};
  const form = (over = {}) => {
    const els = {};
    const v = { date: '2026-11-05', weekday: '木曜日', weather: '晴', activity: '書き直した活動', ...over };
    return { els, getElementById: id => els[id] ??= { value: v[id.replace('input-', '')] || '', disabled: false }, querySelectorAll: () => [] };
  };
  const make = (doc, opt) => setup(['saveEntry'], { ...opt, globals: { document: doc, entries: opt?.entries ?? [{ ...ENTRY, fiscalYear: 2026 }],
    currentUser: { id: 'ua', name: '先生A', role: 'senior' }, currentView: 'input', saveLocal: noop, renderYearTree: noop, renderYearTabs: noop, renderEntries: noop } });

  const doc = form();
  const server = { confirmations: [{ userId: 'u1' }], comments: [{ id: 9 }], commentReadBy: { ua: 1 } };
  const a = await make(doc, { entry: server });
  await test('再編集しても、サーバーにだけある確認・コメント・既読が残る', async () => {
    await a.app.saveEntry();
    const d = a.srv.get('h_entries', 1);
    assert.equal(d.activity, '書き直した活動');
    assert.deepEqual([d.confirmations, d.comments, d.commentReadBy], [server.confirmations, server.comments, server.commentReadBy]);
    assert.equal(doc.els['input-activity'].value, '');
    assert.match(a.toasts.at(-1), /提出しました/);
  });
  await a.srv.close();

  const doc2 = form({ date: '2026-11-06' });
  const b = await make(doc2, { entries: [] });
  await test('保存に失敗したら入力欄を残し、提出したと表示しない', async () => {
    b.srv.setFail(true);
    await b.app.saveEntry();
    assert.equal(doc2.els['input-activity'].value, '書き直した活動');
    assert.ok(!b.toasts.some(t => /提出しました/.test(t)));
    assert.match(b.toasts.at(-1), /サーバーに保存できませんでした/);
  });
  await test('失敗のあと、もう一度提出すると1件だけ保存される', async () => {
    b.srv.setFail(false);
    await b.app.saveEntry();
    assert.equal([...b.srv.db.h_entries.keys()].filter(k => b.srv.get('h_entries', k).date === '2026-11-06').length, 1);
    assert.match(b.toasts.at(-1), /提出しました/);
  });
  await b.srv.close();
}

{
  const noop = () => {};
  const els = { 'input-date': { value: '2026-11-06' }, 'input-activity': { value: '書いた活動' } };
  const doc = { getElementById: id => els[id] ??= { value: '' }, querySelectorAll: () => [] };
  const { srv, app, toasts } = await setup(['saveEntry', 'hasUnsavedInput', 'buildStatusIndex'], { globals: { document: doc, entries: [],
    currentUser: { id: 'ua', name: '先生A', role: 'senior' }, currentView: 'input', saveLocal: noop, renderYearTree: noop, renderYearTabs: noop, renderEntries: noop } });
  await test('送信中と失敗後は、まだ保存していない文章として扱う', async () => {
    srv.setFail(true);
    const p = app.saveEntry();
    assert.equal(app.hasUnsavedInput(), true);
    await p;
    assert.equal(app.hasUnsavedInput(), true);
    assert.equal(app.ctx.entries.length, 0); // 記入状況で ○ にしない
  });
  await test('応答だけ届かなかった場合に再提出しても二重にならない', async () => {
    srv.setFail(false);
    const real = app.ctx.fetch;
    app.ctx.fetch = async (u, o) => { const r = await real(u, o); if (o?.method === 'PATCH') throw new TypeError('切断'); return r; };
    await app.saveEntry();
    app.ctx.fetch = real;
    await new Promise(r => setTimeout(r, 5));
    await app.saveEntry();
    assert.equal([...srv.db.h_entries.keys()].filter(k => srv.get('h_entries', k).date === '2026-11-06').length, 1);
    assert.match(toasts.at(-1), /提出しました/);
  });
  await test('送信中に書き足した文章は消えない', async () => {
    els['input-date'].value = '2026-11-09'; els['input-activity'].value = '最初の文章';
    const p = app.saveEntry();
    els['input-activity'].value = '最初の文章と続き';
    await p;
    assert.equal(els['input-activity'].value, '最初の文章と続き');
  });
  await srv.close();
}
{
  const { srv, app } = await setup(['fetchEntries'], { globals: { document: { getElementById: () => null } } });
  for (let i = 2; i <= 301; i++) srv.db.h_entries.set(String(i), srv.db.h_entries.get('1'));
  const real = app.ctx.fetch;
  await test('日誌の取得が途中で失敗したら、一部だけを全件として扱わない', async () => {
    app.ctx.fetch = async (u, o) => String(u).includes('pageToken') ? new Response('{}', { status: 503 })
      : new Response(JSON.stringify({ ...await (await real(u, o)).json(), nextPageToken: 'x' }));
    assert.equal(await app.fetchEntries(), null);
    assert.equal(app.ctx.localStorage.getItem('cache_h_entries'), null);
  });
  await srv.close();
}
{
  const store = memoryStorage();
  store.setItem('ls_syncMeta', JSON.stringify({ entries: 5, dayoff: 9, homediary: 7 }));
  store.setItem('ls_dayoff', '[]');
  const app = loadFunctions(['restoreSyncMeta'], { localStorage: store, localSyncMeta: { entries: 0, dayoff: 0, homediary: 0 } });
  await test('お休みとホーム日誌は起動のたびに取り直す', () => {
    app.restoreSyncMeta();
    assert.deepEqual({ ...app.ctx.localSyncMeta }, { entries: 5, dayoff: 0, homediary: 0 });
  });
}
finish();
