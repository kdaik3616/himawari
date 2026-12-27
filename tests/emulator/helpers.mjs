// エミュレーター（練習用データベース）で試すための道具。本番の project には接続しない
import fs from 'fs';
import path from 'path';
import { loadFunctions, ROOT } from '../helpers/app.mjs';

// 組ごとに別の練習用データベースを使うと、並行して実行できる（demo- で始まる名前は本番につながらない）
export const PROJECT = process.env.TEST_PROJECT || 'demo-himawari';
if (!PROJECT.startsWith('demo-')) throw new Error('練習用ではない project です: ' + PROJECT);
const FS = 'http://127.0.0.1:8080';
const AUTH = 'http://127.0.0.1:9099';
const DOCS = `${FS}/v1/projects/${PROJECT}/databases/(default)/documents`;
const NAME = p => `projects/${PROJECT}/databases/(default)/documents/${p}`;
const { toFSFields, fromFSDoc } = loadFunctions(['toFSFields', 'fromFSDoc']);

async function send(url, method, token, body){
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const r = await fetch(url, { method, headers, body: body && JSON.stringify(body) });
  const json = await r.json().catch(() => ({}));
  return { status: r.status, body: json };
}

// 署名のない通行証。エミュレーターだけが受け付ける
export function fakeToken(uid){
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  return b64({ alg: 'none', typ: 'JWT' }) + '.' + b64({
    iss: 'https://securetoken.google.com/' + PROJECT, aud: PROJECT, sub: uid, user_id: uid,
    auth_time: now, iat: now, exp: now + 3600, firebase: { sign_in_provider: 'custom', identities: {} }
  }) + '.';
}

export function client(token){
  const commit = (path, data, { mask, stamp = true, exists } = {}) => {
    const w = { update: { name: NAME(path), fields: toFSFields(data) } };
    if (mask) w.updateMask = { fieldPaths: mask };
    if (stamp) w.updateTransforms = [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }];
    if (exists !== undefined) w.currentDocument = { exists };
    return send(DOCS + ':commit', 'POST', token, { writes: [w] });
  };
  return {
    async get(path){
      const r = await send(`${DOCS}/${path}`, 'GET', token);
      return r.status === 200 ? { status: 200, body: fromFSDoc(r.body) } : r;
    },
    // where: [項目, 'EQUAL' など, 値] の配列
    async list(coll, ...where){
      const filters = where.map(([f, op, v]) => ({ fieldFilter: { field: { fieldPath: f }, op, value: toFSFields({ v }).v } }));
      const q = { from: [{ collectionId: coll }] };
      if (filters.length) q.where = { compositeFilter: { op: 'AND', filters } };
      const r = await send(DOCS + ':runQuery', 'POST', token, { structuredQuery: q });
      return r.status === 200 ? { status: 200, body: r.body.filter(x => x.document).map(x => fromFSDoc(x.document)) } : r;
    },
    create: (path, data, o) => commit(path, data, { exists: false, ...o }),
    set: (path, data, o) => commit(path, data, o),
    update: (path, fields, o) => commit(path, fields, { mask: Object.keys(fields), exists: true, ...o }),
    remove: path => send(`${DOCS}/${path}`, 'DELETE', token)
  };
}
export const admin = client('owner');
export const asUser = uid => client(uid === null ? '' : fakeToken(uid));

// サーバー機能の実物を、この中で1つだけ動かす（本番と同じく、1つのプロセスが同時に複数の依頼を受ける）
let apiUrl = null;
export function startApi(){
  return apiUrl ??= (async () => {
    Object.assign(process.env, { GCLOUD_PROJECT: PROJECT, FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080', FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099', PIN_PEPPER: 'test-pepper' });
    const { api } = await import('../../functions/index.js');
    const { default: express } = await import('../../functions/node_modules/express/index.js');
    const app = express().use(express.json({ limit: '32mb' })).use(api);
    const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    server.unref();
    return 'http://127.0.0.1:' + server.address().port;
  })();
}
export const DEPLOYED = `http://127.0.0.1:5001/${PROJECT}/asia-northeast1/api`; // エミュレーターが読み込んだ方

export async function callApi(action, data = {}, { token, ip = '203.0.113.1', url } = {}){
  const headers = { 'Content-Type': 'application/json', 'X-Forwarded-For': ip };
  if (token) headers.Authorization = 'Bearer ' + token;
  const r = await fetch(url || await startApi(), { method: 'POST', headers, body: JSON.stringify({ action, ...data }) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
// サーバーが返した通行証を、データベースに使える通行証へ替える
export const REAL_AUTH = PROJECT === 'demo-himawari';
export async function exchange(token){
  if (!REAL_AUTH) { // 通行証の発行所は project を分けられないため、組分けして実行する時は同じ内容の通行証を自分で作る
    const { uid } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));
    await send(`${AUTH}/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts`, 'POST', 'owner', { localId: uid });
    return { idToken: fakeToken(uid), refreshToken: '' };
  }
  const r = await send(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=x`, 'POST', '', { token, returnSecureToken: true });
  if (r.status !== 200) throw new Error('通行証を交換できません: ' + JSON.stringify(r.body));
  return r.body;
}
export const refresh = refreshToken => send(`${AUTH}/securetoken.googleapis.com/v1/token?key=x`, 'POST', '', { grant_type: 'refresh_token', refresh_token: refreshToken });

export function emulatorSeed(){
  const at = '2026-12-01T08:00:00.000Z';
  const user = (id, name, role, more = {}) => ({ id, name, role, grade: null, ...more });
  const entry = (id, staffId, staff, date, more = {}) => ({ id, staffId, staff, date, fiscalYear: 2026, activity: '見本の活動' + id, isDraft: false, confirmations: [], comments: [], savedAt: at, ...more });
  return {
    h_users: {
      u1: user('u1', '園長', 'principal'), u2: user('u2', '副園長', 'vice_principal'), u3: user('u3', '顧問', 'advisor'),
      ua: user('ua', '先生A', 'senior', { grade: 'senior', homeroom: true }), ub: user('ub', '先生B', 'middle', { grade: 'middle', homeroom: true }),
      ud: user('ud', '先生D', 'free'), ue: user('ue', '先生E', 'part_time')
    },
    h_entries: {
      1001: entry(1001, 'ua', '先生A', '2026-12-01'),
      1002: entry(1002, 'ub', '先生B', '2026-12-01', { confirmations: [{ userId: 'u1', userName: '園長', role: 'principal', confirmedAt: at }] }),
      1003: entry(1003, 'ua', '先生A', '2026-12-02', { isDraft: true })
    },
    h_notices: { n1: { id: 'n1', title: '見本のお知らせ', body: '本文', authorId: 'ua', authorName: '先生A', ranges: ['all'], readBy: [], deleted: false } },
    homediary: { 5001: { id: 5001, date: '2026-12-01', staff: '先生B', content: '見本', deleted: false } },
    h_dayoff: { off1: { id: 'off1', kind: 'closed', from: '2026-12-29', to: '2026-12-31', label: '冬休み' } },
    h_config: { _sync: { entries: 1, notices: 1, users: 1, homediary: 1, loginOrder: 1 }, loginOrder: { order: ['u1', 'u2', 'u3', 'ua', 'ub', 'ud', 'ue'] } }
  };
}
let rulesLoaded = false;
export async function resetDb(seed = emulatorSeed()){
  if (!rulesLoaded) {
    const content = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');
    const r = await send(`${FS}/emulator/v1/projects/${PROJECT}:securityRules`, 'PUT', 'owner', { rules: { files: [{ name: 'firestore.rules', content }] } });
    if (r.status !== 200) throw new Error('権限の書き方に誤りがあります: ' + JSON.stringify(r.body));
    rulesLoaded = true;
  }
  await send(`${FS}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, 'DELETE', 'owner');
  const writes = [];
  for (const [coll, docs] of Object.entries(seed)) for (const [id, data] of Object.entries(docs)) {
    const w = { update: { name: NAME(`${coll}/${id}`), fields: toFSFields(data) } };
    if (['h_entries', 'h_notices', 'homediary'].includes(coll)) w.updateTransforms = [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }];
    writes.push(w);
  }
  for (let i = 0; i < writes.length; i += 400) {
    const r = await send(DOCS + ':commit', 'POST', 'owner', { writes: writes.slice(i, i + 400) });
    if (r.status !== 200) throw new Error('架空データを入れられません: ' + JSON.stringify(r.body));
  }
}
