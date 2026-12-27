// 職員管理とバックアップ（サーバー機能を通すもの）
import assert from 'assert';
import { startPreview } from './preview-server.mjs';
import { loadFunctions, makeRunner, memoryStorage } from './helpers/app.mjs';
const { test, finish } = makeRunner();
const eq = assert.deepEqual, noop = () => {};
const el = v => ({ value: v ?? '', innerHTML: '', textContent: '', style: {}, click: noop });

async function setup(uid = 'u1'){
  const srv = await startPreview(), els = {}, toasts = [], calls = [];
  const users = srv.list('h_users');
  const app = loadFunctions(['addUser', 'deleteUser', 'resetPin', 'unlockUser', 'changeRoleInline', 'renderUsersTable', 'refreshLimitStatus', 'closeTempPin', 'exportJSON', 'importJSON', 'markNoticeRead', 'saveHomeDiaryEntry', 'saveDraftHomeDiary', 'saveUserName', 'markCommentRead'], {
    fetch: async (u, o) => { const p = String(u).replace(/^https:\/\/[^/]+/, ''); if (p.startsWith('/api')) calls.push(JSON.parse(o.body)); return app.ctx.block?.(p, o) || fetch(srv.base + p, o); }, block: null,
    getFbAuthToken: async () => 'id-' + uid, users, currentUser: users.find(u => u.id === uid), entries: [], notices: [], dayoff: [], homeDiaryEntries: [], loginOrder: null, currentView: 'users', localStorage: memoryStorage(), console: { warn: noop, error: noop, log: noop },
    document: { getElementById: id => els[id] ??= el(), querySelector: () => null, querySelectorAll: () => [], createElement: () => el() }, URL: { createObjectURL: b => { app.ctx.blob = b; return ''; } },
    FileReader: class { readAsText(t){ app.ctx.reading = this.onload({ target: { result: t } }); } }, confirm: () => true, showToast: m => toasts.push(m), initDragAndDrop: noop, renderLoginUsers: noop, renderYearTree: noop, updateNoticeBadge: noop, renderEntries: noop, showUserUi: noop,
    pollData: async () => { app.ctx.polled = true; }, _buildHdEntry: () => ({ id: 77, date: '2026-12-01' }), _resetHdForm: () => { app.ctx.cleared = true; }, hdShowTab: noop });
  return { srv, app, els, toasts, calls, load: async d => { app.importJSON({ target: { files: [JSON.stringify(d)] } }); await app.ctx.reading; } };
}
const with1 = (name, fn, uid) => test(name, async () => { const s = await setup(uid); try { await fn(s); } finally { await s.srv.close(); } });

await with1('PINを初期化すると、仮の番号を1回だけ出す', async ({ srv, app, els }) => {
  await app.resetPin('ua'); const pin = srv.pins.ua; assert.notEqual(pin, '4444'); assert.ok(els['temp-pin-text'].textContent.includes(pin)); eq(els['temp-pin'].style.display, 'flex');
  app.closeTempPin(); eq([els['temp-pin-text'].textContent, els['temp-pin'].style.display], ['', 'none']);
});
await with1('職員を追加すると、入れる番号が出る', async ({ srv, app, els, toasts }) => {
  els['new-user-name'] = el('新しい先生'); els['new-user-grade'] = el('junior'); els['new-user-role'] = el('junior'); await app.addUser();
  const u = app.ctx.users.at(-1); eq([u.name, 'pin' in u], ['新しい先生', false]); assert.ok(els['temp-pin-text'].textContent.includes(srv.pins[u.id])); assert.ok(srv.db.h_users.has(u.id));
  els['new-user-name'] = el('別の先生'); els['new-user-pin'] = el('1234'); await app.addUser(); assert.match(toasts.at(-1), /推測されやすい/);
});
await with1('職員を削除する。最後の園長は消せない', async ({ srv, app, toasts }) => {
  await app.deleteUser('ua'); assert.ok(!srv.db.h_users.has('ua')); assert.ok(!app.ctx.users.some(u => u.id === 'ua'));
  await app.deleteUser('u1'); assert.match(toasts.at(-1), /園長が1人もいなく/); assert.ok(srv.db.h_users.has('u1'));
});
await with1('推測しやすい番号の人と停止中の人が分かり、解除できる', async ({ srv, app, els, calls }) => {
  srv.pins.ue = '1234'; srv.locked.add('ua'); srv.limit.today = 30; await app.refreshLimitStatus();
  const row = id => els['users-table-wrap'].innerHTML.split('data-uid="').find(h => h.startsWith(id + '"'));
  assert.match(row('ue'), /推測しやすいPIN/); assert.match(row('ua'), /unlockUser\('ua'\)/); assert.doesNotMatch(row('ub'), /unlockUser|推測しやすい/);
  assert.match(els['limit-notice'].innerHTML, /30/); await app.unlockUser('ua'); eq(calls.find(c => c.action === 'unlock').userId, 'ua'); assert.doesNotMatch(row('ua'), /unlockUser/);
});
await with1('最後の園長の役職は変えられず、失敗したら元に戻る', async ({ app, els, toasts }) => {
  const role = id => app.ctx.users.find(u => u.id === id).role;
  els['drs-u1'] = el('senior'); await app.changeRoleInline('u1'); eq(role('u1'), 'principal'); assert.match(toasts.at(-1), /園長が1人もいなく/);
  app.ctx.block = p => p.includes(':commit') ? new Response('{}', { status: 503 }) : null; els['drs-ua'] = el('junior'); await app.changeRoleInline('ua'); eq(role('ua'), 'senior');
});
await with1('書き出しにホーム日誌を含め、番号や鍵を含めない', async ({ app }) => {
  app.ctx.homeDiaryEntries = [{ id: 5 }]; app.ctx.users = [{ id: 'ua', name: 'A', role: 'senior', pin: '4444' }]; app.exportJSON(); const d = JSON.parse(await app.ctx.blob.text());
  eq(Object.keys(d).sort(), ['dayoff', 'entries', 'homediary', 'notices', 'users']); eq(d.homediary, [{ id: 5 }]); eq('pin' in d.users[0], false);
});
await with1('読み込みは200件ずつ送り、職員を先に送る', async ({ srv, app, calls, toasts }) => {
  await (async () => { app.importJSON({ target: { files: [JSON.stringify({ entries: Array.from({ length: 450 }, (_, i) => ({ id: i + 1, staff: '先生A', date: '2026-01-01' })), users: [{ id: 'n1', name: '新', role: 'free' }] })] } }); await app.ctx.reading; })();
  const imp = calls.filter(c => c.action === 'importBackup'); eq(imp.map(c => [c.users?.length || 0, c.entries?.length || 0]), [[1, 0], [0, 200], [0, 200], [0, 50]]);
  assert.match(toasts.at(-1), /451件/); assert.match(toasts.at(-1), /PIN/); assert.ok(app.ctx.polled); assert.ok(srv.raw('h_entries', 450));
});
await with1('古いバックアップにない種類には触れない', async ({ calls, load }) => { await load({ entries: [{ id: 1, staff: '先生A', date: '2026-01-01' }] }); eq(calls.filter(c => c.action === 'importBackup').map(c => Object.keys(c)), [['action', 'entries']]); });
await with1('大きい添付は小分けにする', async ({ app, calls }) => {
  app.importJSON({ target: { files: [JSON.stringify({ notices: Array.from({ length: 8 }, (_, i) => ({ id: i + 1, title: 't', body: 'x'.repeat(1e6) })) })] } }); await app.ctx.reading;
  assert.ok(calls.filter(c => c.action === 'importBackup').every(c => JSON.stringify(c).length < 5e6));
});
await with1('途中で失敗したら、何件入ったかを出す', async ({ app, load, toasts }) => {
  let n = 0; app.ctx.block = p => p.startsWith('/api') && ++n === 2 ? new Response('{}', { status: 500 }) : null;
  await load({ entries: Array.from({ length: 300 }, (_, i) => ({ id: i + 1, staff: '先生A', date: '2026-01-01' })) }); assert.match(toasts.at(-1), /300件のうち200件/);
});
await with1('フリーの先生は読み込めない', async ({ load, calls, toasts }) => { await load({ entries: [{ id: 1 }] }); eq(calls, []); assert.match(toasts.at(-1), /権限/); }, 'ud');
await with1('お知らせの既読は、他の人の分を残して足す', async ({ srv, app }) => {
  srv.put('h_notices', 'n1', { id: 'n1', title: 't', readBy: [{ userId: 'ub' }] }); app.ctx.notices = [{ id: 'n1', title: 't', readBy: [] }]; await app.markNoticeRead('n1');
  eq(srv.get('h_notices', 'n1').readBy.map(r => r.userId), ['ub', 'u1']); eq(app.ctx.notices[0].readBy.length, 2);
});
await with1('コメントの既読は、自分の分だけを書く', async ({ srv, app }) => {
  srv.put('h_entries', 1, { id: 1, commentReadBy: { ub: 3 }, comments: [1] }); app.ctx.entries = [{ id: 1, comments: [1] }]; await app.markCommentRead(1); eq(srv.get('h_entries', 1).commentReadBy, { ub: 3, u1: 1 });
});
await with1('ホーム日誌の保存に失敗したら、完了と出さず入力を残す', async ({ app, toasts }) => {
  app.ctx.block = p => p.includes(':commit') ? new Response('{}', { status: 503 }) : null; await app.saveHomeDiaryEntry(); assert.match(toasts.at(-1), /⚠️/); eq(app.ctx.cleared, undefined);
  app.ctx.block = null; await app.saveHomeDiaryEntry(); assert.match(toasts.at(-1), /確定保存しました/); eq(app.ctx.cleared, true);
});
await with1('ホーム日誌の下書きの保存に失敗したら、手元の一覧も変えない', async ({ app, toasts }) => {
  app.ctx.homeDiaryEntries = [{ id: 77, date: '2026-12-01', snackMenu: '前の内容' }]; app.ctx._buildHdEntry = () => ({ id: 77, date: '2026-12-01', snackMenu: '新しい内容' });
  app.ctx.block = p => p.includes(':commit') ? new Response('{}', { status: 503 }) : null; await app.saveDraftHomeDiary(); assert.match(toasts.at(-1), /⚠️/); eq(app.ctx.homeDiaryEntries[0].snackMenu, '前の内容');
  app.ctx.block = null; await app.saveDraftHomeDiary(); eq(app.ctx.homeDiaryEntries[0].snackMenu, '新しい内容');
});
await with1('名前に画面を壊す記号は使えない', async ({ app, els, toasts }) => {
  els['dni-ua'] = el('先生<b>'); await app.saveUserName('ua'); assert.match(toasts.at(-1), /記号/); eq(app.ctx.users.find(u => u.id === 'ua').name, '先生A');
});
finish();
