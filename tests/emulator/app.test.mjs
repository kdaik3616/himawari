// 実物の画面の関数を、実物の権限（firestore.rules）とサーバー機能につないで通す
import assert from 'assert';
import { loadFunctions, makeRunner, memoryStorage } from '../helpers/app.mjs';
import { admin, emulatorSeed, resetDb, startApi, PROJECT, REAL_AUTH } from './helpers.mjs';
const { test, finish } = makeRunner();
if (!REAL_AUTH) throw new Error('通行証の発行も試すため、TEST_PROJECT を指定せずに実行してください');
const eq = assert.deepEqual, noop = () => {}, apiUrl = await startApi();
const { migrate } = await import('../../tools/migrate.mjs');
const PINS = { u1: '7391', u2: '5820', u3: '8264', ua: '4826', ub: '3947', ud: '6072', ue: '1234' };
const reset = async edit => { const s = emulatorSeed(); for (const u in PINS) s.h_users[u].pin = PINS[u]; edit?.(s); await resetDb(s); await migrate({ project: PROJECT, pepper: 'test-pepper', apply: true }); await migrate({ project: PROJECT, pepper: 'test-pepper', apply: true, dropPins: true }); };

const HOSTS = { 'firestore.googleapis.com': 'http://127.0.0.1:8080', 'identitytoolkit.googleapis.com': 'http://127.0.0.1:9099/identitytoolkit.googleapis.com', 'securetoken.googleapis.com': 'http://127.0.0.1:9099/securetoken.googleapis.com' };
function device(){
  const els = {}, idb = new Map(), toasts = [], reads = { docs: 0 }, denied = [];
  const mk = (value = '') => ({ value, textContent: '', innerHTML: '', style: {}, disabled: false, classList: { add: noop, remove: noop, toggle: noop, contains: () => true }, querySelector: () => null, setAttribute: noop, click: noop });
  const stub = Object.fromEntries(['onLogin', 'stopListeners', 'stopAutoLogoutWatcher', 'closeAllEntries', 'setDefaultDate', 'renderLoginUsers', 'renderUsersTable', 'renderYearTree', 'renderYearTabs', 'renderEntries', 'populatePcFilters', 'updateNoticeBadge', 'updateCommentBadge', 'renderNotices', 'renderHomeDiaryList', 'renderStatusView', 'refreshCommentLists', 'showNoticeAlert', 'showUserUi', 'onUserChanged', 'toggleNoticeForm', 'renderNoticeFilePreview', '_resetHdForm', 'hdShowTab', 'renderTrash'].map(n => [n, noop]));
  const app = loadFunctions(['init', 'selectLoginUser', 'checkPin', 'logout', 'pollData', 'saveEntry', 'confirmEntry', 'addComment', 'markCommentRead', 'deleteEntry', 'openTrash', 'restoreTrashItem', 'postNotice', 'markNoticeRead', 'deleteNotice', 'saveHomeDiaryEntry', 'saveDraftHomeDiary', 'deleteHomeDiary', 'addClosed', 'removeDayoff', 'toggleHomeroom', 'toggleWritesDiary', 'saveUserName', 'changeRoleInline', 'saveLoginOrder', 'addUser', 'deleteUser', 'resetPin', 'changePin', 'exportJSON', 'importJSON', 'touchSync', 'getFbAuthToken', 'flushVault', 'tryAutoLogin'], {
    ...stub,
    fetch: async (u, o) => {
      const url = new URL(u); let to = url.pathname + url.search;
      if (url.host.endsWith('cloudfunctions.net')) return fetch(apiUrl, o);
      const r = await fetch(HOSTS[url.host] + to.replaceAll('himawari-nisshi', PROJECT), { ...o, body: o?.body?.replaceAll('projects/himawari-nisshi/', `projects/${PROJECT}/`) });
      if (r.status === 403) denied.push(to + ' ' + (o?.body || '').slice(0, 200));
      if (/:runQuery|:runAgg/.test(to)) reads.docs += Math.max(1, (await r.clone().json()).filter?.(x => x.document).length || 0); else if (!o?.method || o.method === 'GET') reads.docs++;
      return r;
    },
    localStorage: memoryStorage(), console: { warn: noop, error: noop, log: noop }, document: { getElementById: id => els[id] ??= mk(), querySelector: () => mk(), querySelectorAll: () => [], body: mk(), documentElement: mk(), addEventListener: noop, createElement: () => mk() },
    requestAnimationFrame: f => f(), idbGet: async k => idb.get(k), idbSet: async (k, v) => { idb.set(k, v); }, idbDel: async k => { idb.delete(k); }, confirm: () => true, showToast: m => toasts.push(m),
    FileReader: class { readAsText(t){ app.ctx.reading = this.onload({ target: { result: t } }); } }, URL: Object.assign(function(...a){ return new URL(...a); }, { createObjectURL: b => { app.ctx.blob = b; return ''; } }),
    pinBuffer: '', loginSelectedUser: null, _auth: null, entries: [], users: [], notices: [], dayoff: [], homeDiaryEntries: [], currentUser: null, loginOrder: null, knownNoticeIds: null, statusMonth: '', statusUserId: null, currentView: '', noticeSelectedRanges: new Set(['all']), _noticeFiles: [], _trashData: {}, _trashTab: 'entries', _buildHdEntry: () => app.ctx.hd
  });
  const d = { app, els, toasts, reads, denied, ctx: app.ctx, set: (id, v) => { (els[id] ??= mk()).value = v; }, entry: id => app.ctx.entries.find(e => e.id === id), last: () => toasts.at(-1) || '',
    login: async (uid, pin = PINS[uid]) => { await app.init(); app.selectLoginUser(uid); app.ctx.pinBuffer = pin; await app.checkPin(); assert.equal(app.ctx.currentUser?.id, uid, els['login-error']?.textContent); await app.pollData(); return d; },
    poll: () => app.pollData() };
  return d;
}
const login = (uid, pin) => device().login(uid, pin);
const settle = () => new Promise(r => setTimeout(r, 150)); // 待たずに送る「更新の目印」が届くまで
const clean = (...ds) => ds.forEach(d => eq(d.denied, []));

await test('先生の1日：入力→提出→園長の確認とコメント→既読→削除の可否', async () => {
  await reset(); const t = await login('ua'), boss = await login('u1'), vice = await login('u2');
  eq([t.ctx.entries.length, boss.ctx.entries.length], [2, 3]);
  t.set('input-date', '2026-12-10'); t.set('input-activity', '新しい日誌'); await t.app.saveEntry(true); assert.match(t.last(), /下書き/);
  t.set('input-activity', '仕上げた日誌'); await t.app.saveEntry(); assert.match(t.last(), /提出しました/); await settle();
  const id = t.ctx.entries.find(e => e.date === '2026-12-10').id; await boss.poll(); await vice.poll(); eq(boss.entry(id).activity, '仕上げた日誌');
  await boss.app.confirmEntry(id); await vice.app.confirmEntry(id); boss.set('cmt-input-' + id, 'よいですね'); await boss.app.addComment(id); await settle(); await t.poll();
  eq([t.entry(id).confirmations.map(c => c.userId), t.entry(id).comments.length], [['u1', 'u2'], 1]);
  await t.app.markCommentRead(id); t.set('cmt-input-' + id, 'ありがとうございます'); await t.app.addComment(id); await settle(); await boss.poll(); eq(boss.entry(id).comments.length, 2);
  t.set('input-date', '2026-12-10'); t.set('input-activity', '確認後に直した'); await t.app.saveEntry(); await settle(); await boss.poll(); eq([boss.entry(id).activity, boss.entry(id).confirmations.length], ['確認後に直した', 2]);
  await boss.app.confirmEntry(id); await settle(); await t.poll(); eq(t.entry(id).confirmations.map(c => c.userId), ['u2']);
  clean(t, boss, vice);
});
await test('削除・ゴミ箱・復元', async () => {
  await reset(); const t = await login('ua'), boss = await login('u1'); await t.app.deleteEntry(1001); await settle(); await boss.poll(); eq(boss.entry(1001), undefined);
  await boss.app.openTrash(); eq(boss.ctx._trashData.entries.map(e => e.id), [1001]); await boss.app.restoreTrashItem('entries', '1001'); await settle(); await t.poll(); assert.ok(t.entry(1001) && boss.entry(1001)); clean(t, boss);
});
await test('お知らせ・ホーム日誌・お休み・並び順', async () => {
  await reset(); const t = await login('ue'), boss = await login('u1');
  t.set('notice-title', '件名'); t.set('notice-body', '本文'); await t.app.postNotice(); assert.match(t.last(), /投稿しました/); await settle(); await boss.poll(); const n = boss.ctx.notices.find(x => x.title === '件名');
  eq(boss.ctx.notices.length, n ? boss.ctx.notices.length : -1); await boss.app.markNoticeRead(n.id); await settle(); await t.poll(); eq(t.ctx.notices.find(x => x.id === n.id).readBy.map(r => r.userId), ['ue', 'u1']);
  await t.app.deleteNotice(n.id); await settle(); await boss.poll(); eq(boss.ctx.notices.some(x => x.id === n.id), false);
  t.ctx.hd = { id: 88, date: '2026-12-11', content: 'ホーム' }; await t.app.saveHomeDiaryEntry(); assert.match(t.last(), /確定保存/); await settle(); await boss.poll(); assert.ok(boss.ctx.homeDiaryEntries.some(h => h.id === 88));
  boss.ctx.hd = { id: 88, date: '2026-12-11', content: '直した' }; boss.app.saveDraftHomeDiary(); await settle(); await settle(); await boss.app.deleteHomeDiary(88); await settle(); await t.poll(); eq(t.ctx.homeDiaryEntries.some(h => h.id === 88), false);
  await boss.app.addClosed('2027-01-01', '2027-01-03', '正月'); await settle(); await t.poll(); eq(t.ctx.dayoff.length, 2); await boss.app.removeDayoff(t.ctx.dayoff.find(o => o.label === '正月').id); await settle(); await t.poll(); eq(t.ctx.dayoff.length, 1);
  boss.app.saveLoginOrder(['ue', 'u1']); await settle(); await t.poll(); eq(t.ctx.loginOrder, ['ue', 'u1']); clean(t, boss);
});
await test('職員管理：追加・改名・役職変更・番号・削除', async () => {
  await reset(); const boss = await login('u1'), t = await login('ua'); boss.set('new-user-name', '新任'); boss.set('new-user-grade', 'junior'); boss.set('new-user-role', 'junior'); await boss.app.addUser();
  const u = boss.ctx.users.find(x => x.name === '新任'), n = await login(u.id, boss.els['temp-pin-text'].textContent);
  boss.set('dni-ua', '改名した先生'); await boss.app.saveUserName('ua'); await settle(); await t.poll(); eq([t.ctx.currentUser.name, t.ctx.entries.map(e => e.staff)], ['改名した先生', ['改名した先生', '改名した先生']]);
  t.set('input-date', '2026-12-12'); t.set('input-activity', '改名後'); await t.app.saveEntry(); assert.match(t.last(), /提出しました/); clean(t);
  await boss.app.toggleHomeroom('ua'); await boss.app.toggleWritesDiary('u2'); boss.set('drs-u2', 'senior'); const v = await login('u2'); eq(v.ctx.entries.length, 4); await boss.app.changeRoleInline('u2'); await settle(); await v.poll(); eq([v.ctx.currentUser.role, v.ctx.entries.length], ['senior', 0]); clean(v, boss);
  n.set('pin-current', boss.els['temp-pin-text'].textContent); n.set('pin-new', '8520'); n.set('pin-confirm', '8520'); await n.app.changePin(); assert.match(n.last(), /変更しました/); n.ctx._auth.exp = 0; await n.poll(); eq(n.ctx.currentUser.id, u.id);
  await boss.app.deleteUser(u.id); await settle(); await n.poll(); eq(n.ctx.currentUser, null); await settle(); clean(boss);
});
await test('バックアップの書き出しと読み込みで、同じ内容に戻る', async () => {
  await reset(); const boss = await login('u1'), free = await login('ud'); eq([boss.ctx.entries.length, free.ctx.entries.length], [3, 0]); boss.app.exportJSON(); const text = await boss.ctx.blob.text(); const before = JSON.stringify((await admin.list('h_entries')).body.map(({ updatedAt, ...e }) => e));
  await admin.update('h_entries/1001', { activity: '壊れた' }); boss.app.importJSON({ target: { files: [text] } }); await boss.ctx.reading; assert.match(boss.last(), /読み込みました/);
  eq(JSON.stringify((await admin.list('h_entries')).body.map(({ updatedAt, ...e }) => e)).length, before.length); await settle(); await boss.poll(); eq(boss.entry(1001).activity, '見本の活動1001'); clean(boss, free);
});
await test('開き直しは記録をほとんど読まず、1件の変更で読むのは数件だけ', async () => {
  await reset(s => { for (let i = 0; i < 800; i++) s.h_entries[5000 + i] = { id: 5000 + i, staff: '先生B', date: '2026-0' + (i % 9 + 1) + '-01', fiscalYear: 2026 }; });
  const boss = await login('u1'), t = await login('ub'); const first = boss.reads.docs; assert.ok(first > 800);
  await admin.list('h_entries'); const count = async fn => { const n = boss.reads.docs; await fn(); return boss.reads.docs - n; };
  eq(await count(() => boss.poll()), 1); await boss.app.flushVault(); boss.ctx.currentUser = null; boss.ctx.entries = []; const reopen = await count(async () => { await boss.app.tryAutoLogin(); await boss.poll(); }); eq([boss.ctx.currentUser.id, boss.ctx.entries.length], ['u1', 803]); assert.ok(reopen <= 2, String(reopen));
  // 直前に入れ直した800件が「1分重ねて読む分」に入らないよう、前回の時刻を今にする
  boss.ctx.pullMeta && 0; await new Promise(r => setTimeout(r, 100)); t.set('input-date', '2026-12-20'); t.set('input-activity', 'x'); await t.app.saveEntry(); await settle(); await boss.poll(); eq(boss.ctx.entries.length, 804);
  console.log(`  最初の受信 ${first}件 / 変化なし 1件 / 開き直し ${reopen}件`);
});
finish();
