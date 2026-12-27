// 変わった記録だけを読む・端末内の暗号化・日誌の持ち主
import assert from 'assert';
import { startPreview } from './preview-server.mjs';
import { loadFunctions, makeRunner, memoryStorage } from './helpers/app.mjs';
const { test, finish } = makeRunner();
const eq = assert.deepEqual, noop = () => {}, quiet = { warn: noop, error: noop, log: noop };

const U = [{ id: 'u1', name: '園長', role: 'principal', pin: '1' }, { id: 'ua', name: '先生A', role: 'senior', pin: '1' }, { id: 'ub', name: '先生B', role: 'middle', pin: '1' }, { id: 'ud', name: '先生D', role: 'free', pin: '1' }];
const E = (id, staffId, more) => ({ id, staffId, staff: U.find(u => u.id === staffId)?.name || '退職', date: '2026-12-' + String(id % 28 + 1).padStart(2, '0'), fiscalYear: 2026, activity: '本文' + id, ...more });
const seed = (entries = [E(1, 'ua'), E(2, 'ub'), E(3, 'ua')]) => ({ h_users: U, h_entries: entries, h_notices: [], homediary: [], h_dayoff: [], h_config: [{ id: '_sync', entries: 1, notices: 1, users: 1, homediary: 1, loginOrder: 1, dayoff: 1 }] });
function device(srv, uid, { idb = new Map(), store = memoryStorage() } = {}){
  const reqs = [];
  const app = loadFunctions(['pollData', 'touchSync', 'saveLocal', 'openVault', 'loadVault', 'closeVault', 'flushVault', 'fsUpdateFields', 'fsSoftDelete', 'ownsEntry', 'canViewEntry', 'canDeleteEntry', 'fsUpdateLatest', 'resetData', 'postNotice', 'saveEntry'], {
    fetch: async (u, o) => { const path = String(u).replace(/^https:\/\/[^/]+/, ''); const b = o?.body ? JSON.parse(o.body) : {}; const r = app.ctx.block?.(path, b) || await fetch(srv.base + path, o);
      const q = b.structuredQuery; if (q) reqs.push({ coll: q.from[0].collectionId, text: JSON.stringify(q), rows: (await r.clone().json().catch(() => [])).filter?.(x => x.document).length }); return r; },
    getFbAuthToken: async () => 'id-' + uid, block: null, pullMeta: { since: {}, counted: {}, scope: '' }, _lastWrite: 0, localStorage: store, console: quiet, document: { getElementById: () => null, querySelectorAll: () => [] },
    currentUser: { ...U.find(u => u.id === uid) }, users: U.map(({ pin, ...u }) => u), entries: [], notices: [], dayoff: [], homeDiaryEntries: [], loginOrder: null, currentView: '',
    idbGet: async k => idb.get(k), idbSet: async (k, v) => { idb.set(k, v); }, idbDel: async k => { idb.delete(k); },
    renderLoginUsers: noop, renderUsersTable: noop, renderYearTree: noop, renderYearTabs: noop, renderEntries: noop, populatePcFilters: noop, updateNoticeBadge: noop, renderNotices: noop, renderHomeDiaryList: noop, renderStatusView: noop, refreshCommentLists: noop, isCommentInputActive: () => false, showToast: noop, showNoticeAlert: noop, onUserChanged: () => { app.ctx.userChanged = true; }, logout: () => { app.ctx.loggedOut = true; app.ctx.currentUser = null; }
  });
  return { app, reqs, idb, store, ids: () => app.ctx.entries.map(e => e.id).sort((a, b) => a - b), entryReads: () => reqs.filter(r => r.coll === 'h_entries') };
}
const with1 = (name, fn, s) => test(name, async () => { const srv = await startPreview({ seed: s || seed() }); try { await fn(srv); } finally { await srv.close(); } });

await with1('先生は自分の分、管理者とフリーは全員分を受け取る', async srv => {
  for (const [uid, ids] of [['ua', [1, 3]], ['u1', [1, 2, 3]], ['ud', [1, 2, 3]]]) { const d = device(srv, uid); await d.app.pollData(); eq(d.ids(), ids, uid); }
});
await with1('変化がなければ記録を読まない', async srv => {
  const d = device(srv, 'u1'); await d.app.pollData(); const n = d.reqs.length; await d.app.pollData(); eq(d.reqs.length, n);
});
await with1('2回目からは変わった分だけ。追加・変更・削除・復元が反映される', async srv => {
  srv.advance(-3600e3); srv.touchAll(); srv.advance(3600e3); // 今ある日誌は1時間前のもの
  const d = device(srv, 'u1'), w = device(srv, 'ua'); await d.app.pollData(); await w.app.pollData(); srv.advance(120e3);
  const step = async fn => { await fn(); await w.app.touchSync("entries"); d.reqs.length = 0; await d.app.pollData(); srv.advance(120e3); return d.entryReads().every(r => r.rows <= 2) && d.entryReads().length; }; // 1件＋重ねて読む分
  eq(await step(() => w.app.fsUpdateFields('h_entries', '1', { activity: '直した' })), 1); eq(d.app.ctx.entries.find(e => e.id === 1).activity, '直した');
  eq(await step(async () => srv.put('h_entries', 9, E(9, 'ub'))), 1); eq(d.ids(), [1, 2, 3, 9]);
  eq(await step(() => w.app.fsSoftDelete('h_entries', '3', true)), 1); eq(d.ids(), [1, 2, 9]);
  eq(await step(() => w.app.fsSoftDelete('h_entries', '3', false)), 1); eq(d.ids(), [1, 2, 3, 9]);
});
await with1('途中で失敗したら、一覧も時刻も進めず次に取り直す', async srv => {
  const d = device(srv, 'u1'); await d.app.pollData(); srv.advance(120e3);
  srv.put('h_entries', 700, E(700, 'ub')); await d.app.touchSync('users'); srv.bump('entries');
  d.app.ctx.block = p => p.includes(':runQuery') ? new Response('{}', { status: 503 }) : null; await d.app.pollData(); eq(d.ids(), [1, 2, 3]);
  d.app.ctx.block = null; await d.app.pollData(); eq(d.ids(), [1, 2, 3, 700]);
});
await with1('300件を超えても全部受け取り、2ページ目で失敗したら使わない', async srv => {
  const d = device(srv, 'u1'); let n = 0;
  d.app.ctx.block = (p, b) => b.structuredQuery?.from[0].collectionId === 'h_entries' && ++n === 2 ? new Response('{}', { status: 503 }) : null;
  await d.app.pollData(); eq(d.ids().length, 0); await d.app.pollData(); eq(d.ids().length, 650);
}, seed(Array.from({ length: 650 }, (_, i) => E(i + 1, 'ub'))));
await with1('1日1回、件数が違えば全件を取り直す', async srv => {
  const d = device(srv, 'u1'); await d.app.pollData(); srv.db.h_entries.delete('2'); // 印を残さず消えた場合
  d.reqs.length = 0; await d.app.pollData(); eq(d.reqs.length, 0);
  d.app.ctx.pullMeta.counted.entries = '2026-01-01'; await d.app.pollData(); eq(d.ids(), [1, 3]);
  eq(d.app.ctx.pullMeta.counted.entries, d.app.ctx.pullMeta.counted.notices);
});
await with1('役職が変わったら、前の一覧を捨てて取り直す', async srv => {
  const d = device(srv, 'u1'); await d.app.pollData(); eq(d.ids().length, 3);
  srv.put('h_users', 'u1', { ...U[0], role: 'senior' }); srv.bump('users'); await d.app.pollData();
  eq([d.app.ctx.currentUser.role, d.ids(), d.app.ctx.userChanged], ['senior', [], true]);
});
await with1('自分が削除されたらログアウトする。通信の失敗では続ける', async srv => {
  const d = device(srv, 'ua'); await d.app.pollData();
  srv.setFail('read'); await d.app.pollData(); srv.setFail(false); eq(d.app.ctx.loggedOut, undefined); eq(d.ids(), [1, 3]);
  srv.db.h_users.delete('ua'); await d.app.pollData(); eq(d.app.ctx.loggedOut, true);
});
await with1('受け取っている間に保存した分を、古い一覧で消さない', async srv => {
  const d = device(srv, 'u1'), text = () => d.app.ctx.entries.find(e => e.id === 1).activity; await d.app.pollData();
  srv.put('h_entries', 1, E(1, 'ua', { activity: '受信した分' })); srv.bump('entries');
  d.app.ctx.block = (p, b) => { if (b.structuredQuery) d.app.ctx._lastWrite = Date.now() + 1; return null; };
  await d.app.pollData(); eq(text(), '本文1'); d.app.ctx.block = null; d.app.ctx._lastWrite = 0; await d.app.pollData(); eq(text(), '受信した分');
});
await with1('書いた時刻はサーバーが付け、競合したらやり直す', async srv => {
  const d = device(srv, 'u1'); await d.app.fsUpdateFields('h_entries', '1', { activity: 'x', updatedAt: 'うそ' }); assert.ok(Date.parse(srv.raw('h_entries', 1).updatedAt.timestampValue) > 0);
  let n = 0; const list = await d.app.fsUpdateLatest('h_entries', '1', 'comments', c => { if (!n++) srv.put('h_entries', 1, { ...E(1, 'ua'), comments: ['先'] }); return [...(c || []), '後']; }); eq(list, ['先', '後']);
});

// 端末内の保存
const KEY = Buffer.alloc(32, 7).toString('base64'), OTHER = Buffer.alloc(32, 8).toString('base64');
await with1('端末には暗号化して保存し、開き直すと変わった分だけ読む', async srv => {
  const d = device(srv, 'ua'); await d.app.openVault('ua', KEY); await d.app.pollData(); await d.app.flushVault();
  const box = d.idb.get('data:ua'); assert.ok(!Buffer.from(box.data).toString().includes('本文')); eq(Object.keys(d.store._store), []);
  const again = device(srv, 'ua', d); assert.equal(await again.app.openVault('ua'), true); await again.app.loadVault(); eq(again.ids(), [1, 3]);
  await again.app.pollData(); eq(again.reqs.length, 0);
});
await with1('別の鍵では読めず、空として始める', async srv => {
  const d = device(srv, 'ua'); await d.app.openVault('ua', KEY); await d.app.pollData(); await d.app.flushVault();
  const x = device(srv, 'ua', d); await x.app.openVault('ua', OTHER); await x.app.loadVault(); eq(x.ids(), []); await x.app.pollData(); eq(x.ids(), [1, 3]);
});
await with1('閉じた後に、遅れた保存が書き込まれない', async srv => {
  const d = device(srv, 'ua'); await d.app.openVault('ua', KEY); await d.app.pollData(); d.app.saveLocal(); await d.app.closeVault(); d.app.resetData(); await new Promise(r => setTimeout(r, 400));
  eq([...d.idb.keys()], []); assert.equal(await d.app.openVault('ua'), false);
});
await with1('保存に失敗しても、画面は動く', async srv => {
  const d = device(srv, 'ua'); d.app.ctx.idbSet = async () => { throw new Error('容量不足'); };
  await d.app.openVault('ua', KEY); await d.app.pollData(); await d.app.flushVault(); eq(d.ids(), [1, 3]);
});

await with1('自分が投稿したお知らせが、すぐ自分の一覧に出る', async srv => {
  const d = device(srv, 'ua'), v = { value: '件名' }; await d.app.pollData(); Object.assign(d.app.ctx, { document: { getElementById: () => v, querySelectorAll: () => [] }, noticeSelectedRanges: new Set(['all']), _noticeFiles: [], renderNoticeFilePreview: noop, toggleNoticeForm: noop, showToast: noop, knownNoticeIds: new Set(), showNoticeAlert: () => assert.fail('自分の投稿を新着と知らせない') });
  await d.app.postNotice(); eq(d.app.ctx.notices.map(n => n.title), ['件名']); await d.app.pollData(); eq(d.app.ctx.notices.length, 1);
});
{
  const form = d => { const els = {}, v = { 'input-date': '2026-12-02', 'input-activity': '続き' }, toasts = []; Object.assign(d.app.ctx, { document: { getElementById: id => els[id] ??= { value: v[id] || '', style: {}, classList: { add: noop, remove: noop }, querySelector: () => null }, querySelectorAll: () => [] }, showToast: m => toasts.push(m) }); return { els, toasts }; };
  await with1('日誌をまだ受け取れていない時は、二重に作らず、文章を残す', async srv => {
    const d = device(srv, 'ua'), { els, toasts } = form(d); d.app.ctx.block = (p, b) => b.structuredQuery?.from[0].collectionId === 'h_entries' ? new Response('{}', { status: 503 }) : null;
    await d.app.pollData(); assert.match(toasts.at(-1), /日誌を読み込めません/); const n = toasts.length; await d.app.pollData(); eq(toasts.length, n);
    await d.app.saveEntry(); assert.match(toasts.at(-1), /⚠️/); eq([d.app.ctx.document.getElementById('input-activity').value, srv.list('h_entries').length], ['続き', 3]);
    d.app.ctx.block = null; await d.app.saveEntry(); assert.match(toasts.at(-1), /提出しました/); eq([srv.list('h_entries').length, srv.get('h_entries', 1).activity], [3, '続き']);
  });
}

// 持ち主
await with1('名前を変えても過去の日誌が残り、同じ名前の別人は触れない', async srv => {
  srv.put('h_users', 'ua', { ...U[1], name: '新しい名前' }); const d = device(srv, 'ua'); await d.app.pollData();
  eq(d.app.ctx.entries.map(e => e.staff), ['新しい名前', '新しい名前']);
  const twin = { id: 'uz', name: '新しい名前', role: 'senior' }, e = d.app.ctx.entries[0];
  eq([d.app.ownsEntry(d.app.ctx.currentUser, e), d.app.ownsEntry(twin, e), d.app.canViewEntry(twin, e), d.app.canDeleteEntry(twin, e)], [true, false, false, false]);
});
await with1('持ち主の決まらない日誌は、管理者だけに名前のまま出る', async srv => {
  const d = device(srv, 'u1'), t = device(srv, 'ua'); await d.app.pollData(); await t.app.pollData(); eq(d.app.ctx.entries.map(e => e.staff), ['退職した先生']); eq(t.ids(), []);
}, seed([{ id: 5, staff: '退職した先生', date: '2026-01-01', fiscalYear: 2025 }]));
finish();
