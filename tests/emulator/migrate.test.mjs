import assert from 'assert';
import { makeRunner } from '../helpers/app.mjs';
import { admin, asUser, callApi, emulatorSeed, resetDb, startApi, PROJECT } from './helpers.mjs';
const { test, finish } = makeRunner();
const eq = assert.deepEqual;
await startApi(); // 接続先をエミュレーターに向ける
const { migrate } = await import('../../tools/migrate.mjs');
const run = (o = {}) => migrate({ project: PROJECT, pepper: 'test-pepper', ...o });
const login = (userId, pin) => callApi('login', { userId, pin }).then(r => r.status);

// 今の本番と同じ形（番号は職員情報の中、持ち主は名前だけ、更新時刻なし）
const oldSeed = () => {
  const s = emulatorSeed(), pins = { u1: '7391', u2: '5820', u3: '8264', ua: '4826', ub: 3947, ud: '6072', ue: '1234' };
  for (const [u, pin] of Object.entries(pins)) s.h_users[u].pin = pin;
  for (const e of Object.values(s.h_entries)) delete e.staffId;
  s.h_entries[1004] = { id: 1004, staff: '退職した先生', date: '2025-05-01' };
  s.h_entries[1005] = { id: 1005, date: '2025-05-02' }; // 名前の欄がない
  s.h_users.tw1 = { id: 'tw1', name: '同姓同名', role: 'junior', pin: '9081' }; s.h_users.tw2 = { id: 'tw2', name: '同姓同名', role: 'senior', pin: '9082' };
  s.h_entries[1006] = { id: 1006, staff: '同姓同名', date: '2025-05-03' };
  return s;
};
const strip = list => list.map(({ updatedAt, staffId, ...e }) => JSON.stringify(e)).sort();

await test('確認だけの時は、何も書かない', async () => {
  await resetDb(oldSeed()); const before = JSON.stringify((await admin.list('h_entries')).body); const r = await run();
  eq([JSON.stringify((await admin.list('h_entries')).body), (await admin.list('h_secrets')).body.length], [before, 0]);
  eq([r.applied, r.entries.toBind, r.secrets.toCreate, r.weakUsers], [false, 3, 9, ['先生E']]);
  eq(r.entries.unknown, { 退職した先生: 1, '（名前なし）': 1, 同姓同名: 1 });
});
await test('持ち主・更新時刻・番号の控えを足し、中身は変えない', async () => {
  await resetDb(oldSeed()); const before = strip((await admin.list('h_entries')).body); await run({ apply: true });
  const after = (await admin.list('h_entries')).body; eq(strip(after), before);
  eq(Object.fromEntries(after.map(e => [e.id, e.staffId])), { 1001: 'ua', 1002: 'ub', 1003: 'ua', 1004: undefined, 1005: undefined, 1006: undefined });
  for (const c of ['h_entries', 'h_notices', 'homediary']) assert.ok((await admin.list(c)).body.every(d => d.updatedAt), c);
  eq([await login('ua', '4826'), await login('ub', '3947'), await login('ue', '1234'), await login('ua', '0001')], [200, 200, 200, 401]);
  eq((await admin.get('h_secrets/ue')).body.weak, true); eq((await asUser('ua').get('h_entries/1001')).status, 200);
  assert.ok((await admin.get('h_config/_limits')).body.wideUntil > Date.now() + 2 * 86400000);
});
await test('2回目は変更なし。後から古い画面で書いた分だけを直す', async () => {
  await resetDb(oldSeed()); await run({ apply: true }); const again = await run({ apply: true });
  eq([again.entries.toBind, again.stamps.total, again.secrets.toCreate, again.secrets.toUpdate], [0, 0, 0, 0]);
  await admin.set('h_entries/1010', { id: 1010, staff: '先生A', date: '2026-12-26' }, { stamp: false }); const r = await run({ apply: true });
  eq([r.entries.toBind, r.stamps.total], [1, 1]); eq((await admin.get('h_entries/1010')).body.staffId, 'ua');
});
await test('古い画面での編集も、次の受信で届くようにする', async () => {
  await resetDb(oldSeed()); await run({ apply: true }); const at = (await admin.get('h_entries/1001')).body.updatedAt;
  await new Promise(r => setTimeout(r, 1500)); await admin.update('h_entries/1001', { activity: '古い画面で編集' }, { stamp: false });
  const r = await run({ apply: true }); eq(r.stamps.total, 1); assert.ok((await admin.get('h_entries/1001')).body.updatedAt > at);
});
await test('新しい画面で変えた番号を、上書きしない', async () => {
  await resetDb(oldSeed()); await run({ apply: true });
  await admin.update('h_secrets/ua', { source: 'user' }, { stamp: false }); await admin.update('h_users/ua', { pin: '1111' }, { stamp: false }); await admin.update('h_users/ub', { pin: '2580' }, { stamp: false });
  const r = await run({ apply: true }); eq(r.secrets.toUpdate, 1); eq([await login('ua', '4826'), await login('ub', '2580')], [200, 200]);
});
await test('番号の欄は、全員の控えがある時だけ消す', async () => {
  await resetDb(oldSeed()); await run({ apply: true }); await admin.remove('h_secrets/ub'); await assert.rejects(run({ apply: true, dropPins: true, skipSecrets: true }), /控え/);
  assert.equal((await admin.get('h_users/ua')).body.pin, '4826'); await run({ apply: true }); await run({ apply: true, dropPins: true });
  assert.ok((await admin.list('h_users')).body.every(u => !('pin' in u))); eq(await login('ub', '3947'), 200);
  const r = await run({ apply: true }); eq([r.secrets.toCreate, r.missingPin], [0, []]);
});
await test('番号が正しくない職員は、止まらずに知らせる', async () => {
  const s = oldSeed(); s.h_users.ua.pin = '12'; delete s.h_users.ub.pin; await resetDb(s); eq((await run({ apply: true })).missingPin.sort(), ['先生A', '先生B']);
});
await test('同姓同名の日誌は、指定した人に渡せる。渡す先がいなければ何も書かない', async () => {
  const s = oldSeed(); s.h_entries[1007] = { id: 1007, staff: '同姓同名', date: '2025-05-04', isDraft: true }; await resetDb(s);
  const r = await run(); eq(r.entries.unknownDrafts, 1); eq(r.entries.unknownList.map(e => e.id).sort(), ['1004', '1005', '1006', '1007']);
  await assert.rejects(run({ apply: true, owners: { 1006: 'いない人' } }), /いない人/); eq((await admin.list('h_secrets')).body.length, 0);
  await run({ apply: true, owners: { 1006: 'tw1', 同姓同名: 'tw2' } }); const get = async id => (await admin.get('h_entries/' + id)).body; eq([(await get(1006)).staffId, (await get(1007)).staffId, (await get(1001)).staffId], ['tw1', 'tw2', 'ua']);
});
await test('切り替え直後に広げる期限を、日付で決められる', async () => {
  await resetDb(oldSeed()); await run({ apply: true }); await run({ apply: true, wideUntil: '2027-01-09' }); eq((await admin.get('h_config/_limits')).body.wideUntil, Date.parse('2027-01-10T00:00:00+09:00'));
  await assert.rejects(run({ wideUntil: '1月9日' }), /日付/);
});
await test('番号の欄を消したら、端末に職員情報を取り直させる', async () => {
  await resetDb(oldSeed()); await run({ apply: true }); const at = (await admin.get('h_config/_sync')).body; await run({ apply: true, dropPins: true }); const now = (await admin.get('h_config/_sync')).body;
  assert.ok(now.users > at.users); eq(now.entries, at.entries);
});
await test('本番の名前は、確認の言葉なしでは動かない', async () => { await assert.rejects(migrate({ project: 'himawari-nisshi', pepper: 'x', apply: true }), /confirm/); });
finish();
