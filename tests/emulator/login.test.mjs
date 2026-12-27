import assert from 'assert';
import crypto from 'crypto';
import { makeRunner } from '../helpers/app.mjs';
import { admin, callApi, client, emulatorSeed, exchange, refresh, resetDb, REAL_AUTH } from './helpers.mjs';
import { hashPin } from '../../functions/pin.js';
const { test, finish } = makeRunner();

const PINS = { u1: '7391', u2: '5820', ua: '4826', ub: '3947', ud: '6072', ue: '1234' };
const secret = (pin, weak = false) => { const salt = crypto.randomBytes(16).toString('hex'); return { salt, hash: hashPin(pin, salt, 'test-pepper'), cacheKey: crypto.randomBytes(32).toString('base64'), weak, source: 'migrated' }; };
const reset = (more = {}) => resetDb({ ...emulatorSeed(), h_secrets: Object.fromEntries(Object.entries(PINS).map(([u, p]) => [u, secret(p, p === '1234')])), ...more });
const login = (userId, pin, o = {}) => callApi('login', { userId, pin, device: o.device }, o);
const session = async (uid, pin = PINS[uid], o) => { const r = await login(uid, pin, o); assert.equal(r.status, 200, JSON.stringify(r.body)); const t = await exchange(r.body.token); return { ...r.body, idToken: t.idToken, refreshToken: t.refreshToken, db: client(t.idToken) }; };
const ip = n => '198.51.100.' + n;
const eq = assert.deepEqual;
const tick = () => new Promise(r => setTimeout(r, 1100)); // ログインの取り消しは秒単位で記録されるため
const WRONG = { status: 401, body: { error: 'wrong-pin' } };

await test('正しい番号で入ると、自分の日誌を読める', async () => {
  await reset(); const s = await session('ua');
  eq([(await s.db.get('h_entries/1001')).status, (await s.db.get('h_entries/1002')).status], [200, 403]);
  assert.ok(s.device.length >= 32 && Buffer.from(s.cacheKey, 'base64').length === 32);
});
await test('1234の人もそのまま入れる', async () => { await reset(); eq((await login('ue', '1234')).status, 200); });
await test('違う番号と、いない人は同じ返事', async () => {
  await reset(); eq(await login('ua', '0001'), WRONG); eq(await login('いない人', '0001'), WRONG);
});
await test('おかしな入力は断る', async () => {
  await reset(); for (const d of [{}, { userId: 'ua' }, { userId: ['ua'], pin: '4826' }, { userId: 'ua', pin: 4826 }, { userId: 'a/b', pin: '4826' }, { userId: 'ua', pin: '48261' }]) eq(await callApi('login', d), { status: 400, body: { error: 'bad-request' } });
});
await test('一覧に暗証番号と設定を含めない', async () => {
  await reset({ h_users: { ...emulatorSeed().h_users, ua: { ...emulatorSeed().h_users.ua, pin: '4826', writesDiary: true } } });
  await new Promise(r => setTimeout(r, 5100));
  const r = (await callApi('staffList')).body;
  eq(Object.keys(r.users.find(u => u.id === 'ua')).sort(), ['grade', 'homeroom', 'id', 'name', 'role']); eq(r.order[0], 'u1'); eq(r.users.length, 7);
});
await test('5回間違えると止まり、同じ回線の別の先生は入れる', async () => {
  await reset(); for (let i = 0; i < 5; i++) eq(await login('ua', '0001'), WRONG);
  const r = await login('ua', '4826'); eq([r.status, r.body.error], [429, 'locked']);
  const min = (r.body.retryAt - Date.now()) / 60000; assert.ok(min > 9 && min <= 10, String(min));
  eq((await login('ub', '3947')).status, 200);
});
await test('10分たつと入れる', async () => {
  await reset(); for (let i = 0; i < 5; i++) await login('ua', '0001');
  for (const d of (await admin.list('h_limits')).body) if (d.kind === 'quick') await admin.update('h_limits/' + d.key, { until: Date.now() - 1 }, { stamp: false });
  eq((await login('ua', '4826')).status, 200);
});
await test('同時に20件送っても、照合は5回まで', async () => {
  await reset(); const r = await Promise.all(Array.from({ length: 20 }, () => login('ua', '0001')));
  eq([r.filter(x => x.status === 401).length, r.filter(x => x.status === 429).length], [5, 15]);
});
await test('回線を変えても、初めての端末は1人1日10回まで', async () => {
  await reset(); for (let i = 0; i < 10; i++) eq(await login('ua', '0001', { ip: ip(i) }), WRONG);
  const r = await login('ua', '4826', { ip: ip(50) }); eq(r.status, 429); assert.ok(r.body.retryAt - Date.now() <= 86400000);
  eq((await login('ub', '3947', { ip: ip(50) })).status, 200);
});
const failMany = async n => { for (let i = 0; i < n; i++) eq(await login('x' + Math.floor(i / 5), '0001', { ip: ip(i) }), WRONG); };
await test('職員を変えても、全体で1日30回まで', async () => { await reset(); await failMany(30); eq((await login('ua', '4826')).status, 429); });
await test('切り替え直後は全体で100回まで', async () => {
  await reset(); await admin.set('h_config/_limits', { wideUntil: Date.now() + 1e6 }, { stamp: false });
  await failMany(31); eq((await login('ua', '4826')).status, 200);
});
await test('上限に達しても、使ったことのある端末は入れる', async () => {
  await reset(); const { device } = await session('ua'); await failMany(30);
  eq((await login('ua', '4826', { device })).status, 200);
  eq((await login('u1', '7391', { device })).status, 429); // 別の人には、初めての端末として数える
});
await test('一度使った端末でも、同じ人への間違いは1日30回まで。別の端末と別の人は止まらない', async () => {
  await reset(); const { device } = await session('ua');
  for (let i = 0; i < 30; i++) { eq(await login('ua', '0001', { device }), WRONG); if (i % 5 === 4) for (const d of (await admin.list('h_limits')).body) if (d.kind === 'quick') await admin.remove('h_limits/' + d.key); }
  const r = await login('ua', '4826', { device }); eq(r.status, 429); assert.ok(r.body.retryAt - Date.now() > 0);
  const boss = await session('u1'); eq((await callApi('limitStatus', {}, { token: boss.idToken })).body.lockedUserIds, ['ua']);
  eq([(await login('ua', '4826', { ip: ip(9) })).status, (await login('ub', '3947', { ip: ip(9) })).status], [200, 200]);
  await callApi('unlock', { userId: 'ua' }, { token: boss.idToken }); eq((await login('ua', '4826', { device })).status, 200);
});
await test('成功しても1日の失敗回数は減らない', async () => {
  await reset(); for (let i = 0; i < 9; i++) await login('ua', '0001', { ip: ip(i) });
  await session('ua', '4826', { ip: ip(60) }); await login('ua', '0001', { ip: ip(61) });
  eq((await login('ua', '4826', { ip: ip(62) })).status, 429);
});
await test('管理者が解除すると入れる。先生は解除できない', async () => {
  await reset(); const boss = await session('u1'), t = await session('ub'); await failMany(29); for (let i = 0; i < 5; i++) await login('ua', '0001');
  const st = (await callApi('limitStatus', {}, { token: boss.idToken })).body; eq([st.today, st.limit, st.weakUserIds], [30, 30, ['ue']]);
  eq((await callApi('unlock', { userId: 'ua' }, { token: t.idToken })).status, 403);
  eq((await callApi('unlock', { userId: 'ua' }, { token: boss.idToken })).status, 200);
  eq((await login('ua', '4826')).status, 200);
});
await test('停止中の人が管理者に分かる', async () => {
  await reset(); const boss = await session('u1'); for (let i = 0; i < 5; i++) await login('ua', '0001');
  eq((await callApi('limitStatus', {}, { token: boss.idToken })).body.lockedUserIds, ['ua']);
});
await test('自分の番号を変える', async () => {
  await reset(); const s = await session('ua'), o = { token: s.idToken }; await tick();
  eq(await callApi('changePin', { current: '0000', next: '9517', device: s.device }, o), WRONG);
  for (const next of ['1234', '4321', '7777', '12a4', '12345', '']) eq((await callApi('changePin', { current: '4826', next, device: s.device }, o)).body.error, 'weak-pin', next);
  const r = await callApi('changePin', { current: '4826', next: '9517', device: s.device }, o); eq(r.status, 200);
  eq((await client((await exchange(r.body.token)).idToken).get('h_entries/1001')).status, 200);
  eq([(await login('ua', '4826')).status, (await login('ua', '9517')).status], [401, 200]);
  eq((await callApi('changePin', { current: '9517', next: '8520' }, o)).status, 403); // 前の通行証は使えない
  eq((await callApi('changePin', { current: '9517', next: '8520' })).status, 403);
});
await test('管理者が仮の番号を出す', async () => {
  await reset(); const boss = await session('u1'), t = await session('ua'); await tick();
  eq((await callApi('resetPin', { userId: 'ub' }, { token: t.idToken })).status, 403);
  const { pin } = (await callApi('resetPin', { userId: 'ua' }, { token: boss.idToken })).body; assert.match(pin, /^\d{4}$/);
  eq([(await login('ua', '4826')).status, (await login('ua', pin)).status, (await callApi('changePin', { current: pin, next: '8520' }, { token: t.idToken })).status], [401, 200, 403]);
  eq((await callApi('resetPin', { userId: 'いない' }, { token: boss.idToken })).status, 400);
});
await test('職員を追加・削除する', async () => {
  await reset(); const boss = await session('u1');
  const n = (await callApi('createStaff', { name: '新しい先生', role: 'junior', grade: 'junior' }, { token: boss.idToken })).body;
  const s = await session(n.id, n.pin); eq((await s.db.list('h_notices')).status, 200);
  for (const d of [{ name: '', role: 'junior' }, { name: 'x', role: 'root' }]) eq((await callApi('createStaff', d, { token: boss.idToken })).status, 400);
  eq((await callApi('createStaff', { name: 'x', role: 'principal' }, { token: s.idToken })).status, 403);
  eq((await callApi('deleteStaff', { userId: n.id }, { token: boss.idToken })).status, 200);
  eq([(await login(n.id, n.pin)).status, (await s.db.list('h_notices')).status], [401, 403]);
  if (REAL_AUTH) eq((await refresh(s.refreshToken)).status, 400);
  eq((await admin.get('h_secrets/' + n.id)).status, 404);
  const vice = await session('u2'); eq((await callApi('deleteStaff', { userId: 'u1' }, { token: vice.idToken })).body.error, 'last-principal');
});
await test('バックアップを読み込む', async () => {
  await reset(); const boss = await session('u1'), free = await session('ud'), o = { token: boss.idToken };
  const data = { entries: [{ id: 2001, staff: '先生B', date: '2026-10-01', activity: '戻した日誌', updatedAt: 'x' }, { id: 2002, staff: '退職した先生', date: '2026-10-01' }], users: [{ id: 'old', name: '戻した先生', role: 'free', pin: '1234' }], homediary: [{ id: 7, content: 'h' }], dayoff: [{ id: 'd9' }], notices: [{ id: 8, title: 't' }] };
  eq((await callApi('importBackup', data, { token: free.idToken })).status, 403);
  eq(await callApi('importBackup', data, o), { status: 200, body: { ok: true, needPin: ['old'] } });
  const teacher = await session('ub'); eq((await teacher.db.get('h_entries/2001')).body.activity, '戻した日誌');
  eq('staffId' in (await admin.get('h_entries/2002')).body, false);
  eq('pin' in (await admin.get('h_users/old')).body, false);
  eq((await admin.list('h_entries', ['updatedAt', 'GREATER_THAN', 0])).status, 200);
  for (const bad of [{ secrets: [{ id: 'ua' }] }, { entries: [{ id: 'a/b' }] }, { entries: [{}] }, { entries: Array(201).fill({ id: 1 }) }, { users: [{ id: 'u1', name: '園長', role: 'free' }] }]) eq((await callApi('importBackup', bad, o)).status, 400, JSON.stringify(bad).slice(0, 60));
});
finish();
