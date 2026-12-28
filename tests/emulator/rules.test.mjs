// 権限の表。1行ずつ、データを入れ直してから試す
import assert from 'assert';
import { makeRunner } from '../helpers/app.mjs';
import { admin, asUser, emulatorSeed, resetDb } from './helpers.mjs';
const { test, finish } = makeRunner();

const OK = 200, NG = 403;
const check = (name, uid, op, want) => test(`${want === OK ? '○' : '×'} ${uid}: ${name}`, async () => {
  await resetDb();
  await new Promise(r => setTimeout(r, 20)); // 時計の目盛りより長く空け、更新時刻の偶然の一致を防ぐ
  const r = await op(asUser(uid));
  assert.equal(r.status, want, JSON.stringify(r.body).slice(0, 200));
});
const both = async (name, op, oks, ngs) => { for (const u of oks) await check(name, u, op, OK); for (const u of ngs) await check(name, u, op, NG); };

const ALL = ['u1', 'u2', 'u3', 'ua', 'ub', 'ud', 'ue'], MGR = ['u1', 'u2', 'u3'], NONMGR = ['ua', 'ud', 'ue'], OUT = [null, 'anon'];
const seed = emulatorSeed();
const now = '2026-12-03T00:00:00.000Z';

// 読み取り
for (const c of ['h_entries', 'h_notices', 'homediary', 'h_dayoff', 'h_users']) await both(c + ' の一覧', d => d.list(c), ['u1'], OUT);
for (const c of ['h_notices', 'homediary', 'h_dayoff', 'h_users']) await both(c + ' の一覧', d => d.list(c), ['ua', 'ue'], []);
for (const c of ['_sync', 'loginOrder']) await both('設定 ' + c, d => d.get('h_config/' + c), ['ua', 'u1'], OUT);
await both('失敗回数の設定', d => d.get('h_config/_limits'), [], ['ua', 'u1']);
for (const c of ['h_secrets', 'h_limits', 'h_devices', 'unknown']) {
  await both(c + ' を読む', d => d.get(c + '/ua'), [], ['u1', 'ua', null]);
  await both(c + ' に書く', d => d.set(c + '/ua', { x: 1 }, { stamp: false }), [], ['u1', 'ua', null]);
}
await both('日誌1001を読む', d => d.get('h_entries/1001'), ['ua', ...MGR], ['ub', 'ud', 'ue', ...OUT]);
await both('日誌の全件一覧', d => d.list('h_entries'), ['u2', 'u3'], ['ua', 'ud', 'ue']);
await both('自分の日誌の一覧', d => d.list('h_entries', ['staffId', 'EQUAL', 'ua']), ['ua'], ['ub']);

// 日誌の作成
const fresh = { ...seed.h_entries[1001], id: 1010, date: '2026-12-03' };
const make = (over, o) => d => d.create('h_entries/1010', { ...fresh, ...over }, o);
await both('日誌の作成', make({}), ['ua'], ['ub', 'u1', ...OUT]);
await both('他人の番号で作成', make({ staffId: 'ub', staff: '先生B' }), [], ['ua']);
await both('名前だけ偽って作成', make({ staff: '先生B' }), [], ['ua']);
await both('確認付きで作成', make({ confirmations: [{ userId: 'u1' }] }), [], ['ua']);
await both('コメント付きで作成', make({ comments: [{ userId: 'u1' }] }), [], ['ua']);
await both('更新時刻なしで作成', make({}, { stamp: false }), [], ['ua']);
await both('更新時刻を自分で決めて作成', make({ updatedAt: now }, { stamp: false }), [], ['ua']);

// 本文
await both('本文の変更', d => d.update('h_entries/1001', { activity: '直した', staff: '先生A', deleted: false }), ['ua'], ['ub', 'ud', 'u1', ...OUT]);
await both('持ち主の変更', d => d.update('h_entries/1001', { staffId: 'ub' }), [], ['ua', 'u1']);
await both('本文と確認を同時に変更', d => d.update('h_entries/1001', { activity: 'x', confirmations: [{ userId: 'u1' }] }), [], ['ua', 'u1']);
await both('更新時刻なしで変更', d => d.update('h_entries/1001', { activity: 'x' }, { stamp: false }), [], ['ua']);

// 確認・コメント・既読
await both('確認を付ける', d => d.update('h_entries/1001', { confirmations: [{ userId: 'u1' }] }), MGR, [...NONMGR, ...OUT]);
const c1 = { id: 1, userId: 'u1', text: '前のコメント' };
const comment = (list, before = []) => async d => { await admin.update('h_entries/1001', { comments: before }); return d.update('h_entries/1001', { comments: list }); };
const by = id => ({ id: 2, userId: id, userName: seed.h_users[id].name, role: seed.h_users[id].role, text: '追加' });
for (const u of ['ua', ...MGR]) await both('コメント', comment([c1, by(u)], [c1]), [u], []);
await both('最初のコメント', comment([by('ua')]), ['ua'], ['ub', 'ud', 'u1']);
for (const over of [{ userName: '園長' }, { role: 'principal' }, { text: 5 }]) await both('名乗りを偽ったコメント ' + Object.keys(over), comment([{ ...by('ua'), ...over }]), [], ['ua']);
for (const over of [{ id: 1002 }, { weather: { a: 1 } }, { activity: 5 }, { fiscalYear: 'x' }, { date: '<b>' }]) {
  await both('形の違う日誌の作成 ' + Object.keys(over), make(over), [], ['ua']);
  await both('形の違う日誌への変更 ' + Object.keys(over), d => d.update('h_entries/1001', over), [], ['ua']);
}
await both('既存のコメントの書き換え', comment([{ ...c1, text: '改ざん' }, by('ua')], [c1]), [], ['ua']);
await both('コメントの削除', comment([], [c1]), [], ['ua', 'u1']);
await both('コメントの既読（自分）', d => d.update('h_entries/1001', { commentReadBy: { ua: 1 } }), ['ua'], ['u1', 'ub']);

// ゴミ箱
const trash = id => d => d.update('h_entries/' + id, { deleted: true, deletedAt: now, deletedById: 'x', deletedByName: 'x' });
const trashBy = (path, u) => d => d.update(path, { deleted: true, deletedAt: now, deletedById: u, deletedByName: 'x' });
for (const u of ['ua', 'u1', 'u2']) await both('1001をゴミ箱へ', trashBy('h_entries/1001', u), [u], []);
await both('1001をゴミ箱へ', trashBy('h_entries/1001', 'ub'), [], ['ub']);
await both('削除者を偽る', trash(1001), [], ['ua', 'u1']);
await both('確認済みを本人が削除', trashBy('h_entries/1002', 'ub'), [], ['ub']);
await both('確認済みを管理者が削除', trashBy('h_entries/1002', 'u1'), ['u1'], []);
const restore = path => async d => { await admin.update(path, { deleted: true }); return d.update(path, { deleted: false, deletedAt: '', deletedById: '', deletedByName: '' }); };
await both('日誌の復元', restore('h_entries/1001'), MGR, ['ua', 'ud']);
await both('削除済みの本文変更', async d => { await admin.update('h_entries/1001', { deleted: true }); return d.update('h_entries/1001', { activity: 'x', deleted: false }); }, [], ['ua']);
for (const p of ['h_entries/1001', 'h_notices/n1', 'homediary/5001', 'h_users/ub', 'h_config/_sync']) await both(p + ' の完全削除', d => d.remove(p), [], ['u1', 'ua', null]);
await both('お休みの完全削除', d => d.remove('h_dayoff/off1'), MGR, NONMGR);

// お知らせ
const reader = u => ({ userId: u, userName: seed.h_users[u].name, role: seed.h_users[u].role });
const notice = u => ({ id: 9, title: 't', body: 'b', authorId: u, authorName: seed.h_users[u].name, authorRole: seed.h_users[u].role, readBy: [reader(u)] });
for (const u of ALL) await both('お知らせの投稿', d => d.create('h_notices/9', notice(u)), [u], []);
await both('作者を偽った投稿', d => d.create('h_notices/9', notice('u1')), [], ['ua', ...OUT]);
await both('お知らせの既読', d => d.update('h_notices/n1', { readBy: [reader('ub')] }), ['ub'], ['ua', ...OUT]);
await both('名乗りを偽った既読', d => d.update('h_notices/n1', { readBy: [{ ...reader('ub'), userName: '園長' }] }), [], ['ub']);
for (const over of [{ authorRole: 'principal' }, { id: 10 }, { title: 5 }, { readBy: [reader('u1')] }]) await both('形の違うお知らせ ' + Object.keys(over), d => d.create('h_notices/9', { ...notice('ua'), ...over }), [], ['ua']);
await both('お知らせの本文変更', d => d.update('h_notices/n1', { body: 'x' }), [], ['ub', 'u1']);
for (const u of ['ua', 'u1']) await both('お知らせの削除', trashBy('h_notices/n1', u), [u], []);
await both('お知らせの削除', trashBy('h_notices/n1', 'ub'), [], ['ub']);
await both('お知らせの復元', restore('h_notices/n1'), ['u1'], ['ua', 'ub']);

// ホーム日誌
await both('ホーム日誌の作成', d => d.create('homediary/5002', { id: 5002, content: 'x' }), ALL, OUT);
await both('番号の違うホーム日誌', d => d.create('homediary/5002', { id: 5001, content: 'x' }), [], ['ua']);
await both('ホーム日誌の変更', d => d.update('homediary/5001', { content: 'x' }), ['ua', 'ue'], OUT);
await both('ホーム日誌の上書き保存', d => d.set('homediary/5001', { ...seed.homediary[5001], content: 'x' }), ['ub'], []);
for (const u of MGR) await both('ホーム日誌の削除', trashBy('homediary/5001', u), [u], []);
await both('ホーム日誌の削除', trashBy('homediary/5001', 'ub'), [], ['ub']);
await both('ホーム日誌の復元', restore('homediary/5001'), ['u1'], ['ub']);

// お休み・職員・設定
await both('お休みの登録', d => d.set('h_dayoff/x', { id: 'x' }, { stamp: false }), MGR, [...NONMGR, ...OUT]);
await both('職員の変更', d => d.update('h_users/ub', { name: '新', role: 'junior', grade: 'junior', homeroom: false, writesDiary: true }, { stamp: false }), MGR, [...NONMGR, 'ub', ...OUT]);
await both('自分の役職を上げる', d => d.update('h_users/ua', { role: 'principal' }, { stamp: false }), [], ['ua', 'ud']);
await both('知らない役職', d => d.update('h_users/ub', { role: 'root' }, { stamp: false }), [], ['u1']);
await both('職員の直接追加', d => d.create('h_users/zz', { id: 'zz', name: 'z', role: 'free' }, { stamp: false }), [], ['u1', 'ua']);
await both('暗証番号の欄を足す', d => d.update('h_users/ub', { pin: '1' }, { stamp: false }), [], ['u1']);
await both('並び順', d => d.set('h_config/loginOrder', { order: ['ua'] }, { stamp: false }), MGR, NONMGR);
await both('更新の目印', d => d.update('h_config/_sync', { entries: 5 }, { stamp: false }), ALL, OUT);
await both('目印に知らない項目', d => d.update('h_config/_sync', { x: 5 }, { stamp: false }), [], ['ua']);
await both('目印に文字', d => d.update('h_config/_sync', { entries: '5' }, { stamp: false }), [], ['ua']);
await both('他の設定', d => d.set('h_config/_limits', { wideUntil: 1 }, { stamp: false }), [], ['u1']);

// 変更がすぐ効く
await test('職員を消すと、すぐ読めなくなる', async () => {
  await resetDb(); const d = asUser('ua');
  assert.equal((await d.get('h_entries/1001')).status, OK);
  await admin.remove('h_users/ua');
  assert.equal((await d.get('h_entries/1001')).status, NG);
});
await test('役職を変えると、すぐ全件を読めなくなる', async () => {
  await resetDb(); const d = asUser('u2');
  await admin.update('h_users/u2', { role: 'senior' }, { stamp: false });
  assert.equal((await d.list('h_entries')).status, NG);
});
await test('持ち主の決まらない日誌は管理者だけが読める', async () => {
  await resetDb(); const { staffId, ...e } = seed.h_entries[1001]; await admin.set('h_entries/1001', e);
  assert.deepEqual([(await asUser('ua').get('h_entries/1001')).status, (await asUser('u1').get('h_entries/1001')).status], [NG, OK]);
});
finish();
