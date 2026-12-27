// ログインと通行証（実物の index.html の関数を、偽のサーバーで試す）
import assert from 'assert';
import { startPreview } from './preview-server.mjs';
import { loadFunctions, makeRunner, memoryStorage, readApp } from './helpers/app.mjs';
const { test, finish } = makeRunner();
const eq = assert.deepEqual, noop = () => {};

const el = () => ({ textContent: '', value: '', innerHTML: '', style: {}, classList: { add: noop, remove: noop, toggle: noop, contains: () => true } });
async function setup(more = {}){
  const srv = await startPreview(), log = [], els = {}, idb = new Map();
  const store = more.store || memoryStorage();
  const app = loadFunctions(['init', 'selectLoginUser', 'pinInput', 'checkPin', 'tryAutoLogin', 'getFbAuthToken', 'logout', 'changePin', 'fsGet', 'callApi'], {
    fetch: async (u, o) => {
      const path = String(u).replace(/^https:\/\/[^/]+/, ''), body = o?.body ? JSON.parse(o.body) : {};
      log.push(path.startsWith('/api') ? 'api:' + body.action : path.startsWith('/v1/token') ? 'token' : path.startsWith('/v1/accounts') ? path.match(/accounts:(\w+)/)[1] : 'db:' + (path.match(/documents[:/](\w+)/)?.[1]));
      if (app.ctx.offline) throw new TypeError('切断');
      return fetch(srv.base + path, o);
    },
    offline: false, localStorage: store, console: { warn: noop, error: noop, log: noop },
    document: { getElementById: id => els[id] ??= el(), querySelector: () => el(), querySelectorAll: () => [], body: el(), documentElement: el(), addEventListener: noop },
    requestAnimationFrame: f => f(), onLogin: () => log.push('onLogin'), stopListeners: noop, stopAutoLogoutWatcher: noop, closeAllEntries: noop, showToast: m => log.push(m), setDefaultDate: noop,
    idbGet: async k => idb.get(k), idbSet: async (k, v) => { idb.set(k, v); }, idbDel: async k => { idb.delete(k); },
    pinBuffer: '', loginSelectedUser: null, _auth: null,
    entries: [], users: [], notices: [], dayoff: [], homeDiaryEntries: [], currentUser: null, loginOrder: null, statusMonth: '', statusUserId: null,
    ...more.globals
  });
  const type = async (uid, pin) => { app.selectLoginUser(uid); app.ctx.pinBuffer = pin; await app.checkPin(); };
  return { srv, app, log, els, store, idb, type };
}
const with1 = (name, fn, more) => test(name, async () => { const s = await setup(more); try { await s.app.init(); await fn(s); } finally { await s.srv.close(); } });

await with1('ログイン前は職員の一覧だけを受け取る', async ({ app, log, store }) => {
  eq(log, ['api:staffList']); eq(app.ctx.users.length, 9); assert.ok(app.ctx.users.every(u => !('pin' in u)));
  assert.ok(!Object.values(store._store).join().includes('pin'));
});
await with1('正しい番号で入り、番号をどこにも残さない', async ({ app, log, store, idb, type }) => {
  await type('ua', '4444');
  eq(app.ctx.currentUser.id, 'ua'); assert.ok(log.includes('onLogin')); assert.ok(!log.includes('signUp'));
  assert.ok(!JSON.stringify(store._store).includes('4444')); assert.equal(await app.getFbAuthToken(), 'id-ua');
  assert.ok([...idb.values()].some(k => k?.type === 'secret' && k.extractable === false));
});
await with1('失敗の理由ごとに案内し、入力は空に戻る', async ({ app, els, type }) => {
  const msg = () => els['login-error'].textContent;
  await type('ua', '0000'); assert.match(msg(), /PINが違います/); eq(app.ctx.pinBuffer, ''); eq(app.ctx.currentUser, null);
  app.ctx.offline = true; await type('ua', '4444'); assert.match(msg(), /通信を確認/); app.ctx.offline = false;
  for (let i = 0; i < 4; i++) await type('ua', '0000');
  await type('ua', '4444'); assert.match(msg(), /あと10分/); eq(app.ctx.currentUser, null);
});
await with1('確認中の連打で2回送らない', async ({ app, log }) => {
  app.selectLoginUser('ua'); app.ctx.pinBuffer = '4444'; await Promise.all([app.checkPin(), app.checkPin(), app.checkPin()]);
  eq(log.filter(x => x === 'api:login').length, 1);
});
await with1('1234の人も、変更画面なしで入れる', async ({ srv, app, type }) => {
  srv.pins.ue = '1234'; await type('ue', '1234'); eq(app.ctx.currentUser.id, 'ue');
});
await with1('同時に求められても、通行証の更新は1回', async ({ app, log, type }) => {
  await type('ua', '4444'); app.ctx._auth.exp = 0;
  await Promise.all([app.getFbAuthToken(), app.getFbAuthToken(), app.getFbAuthToken()]);
  eq(log.filter(x => x === 'token').length, 1);
});
await with1('更新を断られたらログアウト、通信の失敗では続ける', async ({ srv, app, type }) => {
  await type('ua', '4444'); app.ctx._auth.exp = 0; app.ctx.offline = true;
  await assert.rejects(app.getFbAuthToken()); eq(app.ctx.currentUser.id, 'ua'); app.ctx.offline = false;
  srv.revoked.add('ua'); await assert.rejects(app.getFbAuthToken()); eq(app.ctx.currentUser, null);
});
await with1('開き直しても入ったまま。24時間・30分・鍵なしでは入らない', async s => {
  await s.type('ua', '4444'); const { app, store, idb } = s;
  const reopen = async () => { app.ctx.currentUser = null; await app.tryAutoLogin(); return app.ctx.currentUser?.id || null; };
  eq(await reopen(), 'ua');
  const ses = JSON.parse(store._store.ls_session), key = idb.get('key:ua');
  store.setItem('ls_lastActiveAt', Date.now() - 31 * 60000); eq(await reopen(), null); eq(idb.has('key:ua'), false);
  idb.set('key:ua', key); store.setItem('ls_session', JSON.stringify({ ...ses, loginAt: Date.now() - 25 * 3600000 })); eq(await reopen(), null);
  idb.delete('key:ua'); store.setItem('ls_session', JSON.stringify(ses)); eq(await reopen(), null); eq(store.getItem('ls_session'), null);
});
await with1('ログアウトで記録・通行証・鍵が消え、端末の印は残る', async ({ app, store, idb, type }) => {
  await type('ua', '4444'); app.ctx.entries = [{ id: 1, activity: '秘密' }]; app.logout(); await new Promise(r => setTimeout(r, 20));
  eq([app.ctx.entries, app.ctx.currentUser, app.ctx._auth, store.getItem('ls_session'), idb.has('key:ua')], [[], null, null, null, false]);
  assert.ok(store.getItem('ls_device')); assert.ok(app.ctx.users.length);
});
await with1('自分の番号を変えても、ログインしたまま続けられる', async ({ srv, app, log, els, type }) => {
  await type('ua', '4444');
  const change = async (a, b, c) => { ['current', 'new', 'confirm'].forEach((k, i) => { (els['pin-' + k] ??= el()).value = [a, b, c][i]; }); await app.changePin(); return log.at(-1); };
  assert.match(await change('4444', '9517', '9518'), /一致しません/);
  assert.match(await change('4444', '1234', '1234'), /推測されやすい/);
  assert.match(await change('0000', '9517', '9517'), /現在のPINが違います/);
  assert.match(await change('4444', '9517', '9517'), /変更しました/);
  eq(srv.pins.ua, '9517'); app.ctx._auth.exp = 0; await app.getFbAuthToken(); eq(app.ctx.currentUser.id, 'ua');
});
await test('以前の版が残した記録と番号を、最初に消す', async () => {
  const old = { ls_users: '[{"pin":"4444"}]', ls_entries: '[1]', cache_h_users: '{}', cache_homediary: '{}', ls_dayoff: '[]', ls_syncMeta: '{}', 'hoiku-entries-v4': '[1]', ls_session: '{"userId":"ua","loginAt":' + Date.now() + '}', ls_pageSize: '50' };
  const s = await setup({ store: memoryStorage(old) }); await s.app.init(); await s.srv.close();
  eq(Object.keys(s.store._store).sort(), ['ls_pageSize', 'ls_staffList']); eq(s.app.ctx.currentUser, null);
});
await test('通信できない時も、前回の一覧でログイン画面を出す', async () => {
  const s = await setup({ store: memoryStorage({ ls_staffList: JSON.stringify({ users: [{ id: 'ua', name: '先生A', role: 'senior' }], order: ['ua'] }) }) });
  s.app.ctx.offline = true; await s.app.init(); await s.srv.close(); eq(s.app.ctx.users.map(u => u.id), ['ua']);
});
await test('ログアウトすると、出したままの仮の番号も消える', () => assert.match(readApp().script.match(/^function logout\([\s\S]*?\n}\n/m)[0], /closeTempPin\(\)/));
finish();
