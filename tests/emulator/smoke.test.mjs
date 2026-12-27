import assert from 'assert';
import { makeRunner } from '../helpers/app.mjs';
import { admin, callApi, resetDb, DEPLOYED, PROJECT } from './helpers.mjs';
const { test, finish } = makeRunner();

await test('架空の職員を読める（管理者権限）', async () => {
  await resetDb();
  assert.equal((await admin.get('h_users/ua')).body.name, '先生A');
});
await test('api が応答する', async () => {
  const r = await callApi('ping', {}, { url: DEPLOYED });
  assert.deepEqual([r.status, r.body], [200, { ok: true }]);
});
await test('知らない操作は断る', async () => {
  for (const a of ['nope', 'constructor', '__proto__']) assert.deepEqual(await callApi(a, {}, { url: DEPLOYED }), { status: 400, body: { error: 'bad-request' } });
});
await test('本番の project を使わない', () => assert.ok(PROJECT.startsWith('demo-')));
finish();
