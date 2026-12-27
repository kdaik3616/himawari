// 試験用サーバー: 偽の Firestore を内蔵し、本番のデータベースには接続しない
// 実行: node tests/preview-server.mjs  → http://localhost:5178
import http from 'http';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { ROOT, loadFunctions } from './helpers/app.mjs';

const { toFSFields, fromFSDoc } = loadFunctions(['toFSFields', 'fromFSDoc']);
const HOSTS = ['https://firestore.googleapis.com', 'https://identitytoolkit.googleapis.com', 'https://securetoken.googleapis.com', 'https://asia-northeast1-himawari-nisshi.cloudfunctions.net'];
const STAMPED = ['h_entries', 'h_notices', 'homediary'], MANAGERS = ['principal', 'vice_principal', 'advisor'];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg' };

export function defaultSeed(){
  const users = [
    { id: 'u1', name: '園長', role: 'principal', pin: '1111', grade: null },
    { id: 'u2', name: '副園長', role: 'vice_principal', pin: '2222', grade: null },
    { id: 'u3', name: '顧問', role: 'advisor', pin: '3333', grade: null },
    { id: 'ua', name: '先生A', role: 'senior', pin: '4444', grade: 'senior', homeroom: true },
    { id: 'ub', name: '先生B', role: 'middle', pin: '4444', grade: 'middle', homeroom: true },
    { id: 'uc', name: '先生C', role: 'junior', pin: '4444', grade: 'junior', homeroom: true },
    { id: 'ud', name: '先生D', role: 'free', pin: '4444', grade: null },
    { id: 'ue', name: '先生E', role: 'part_time', pin: '4444', grade: null },
    { id: 'uf', name: '先生F', role: 'free', pin: '4444', grade: null }
  ];
  const missing = { 先生A: ['2026-11-12', '2026-11-20', '2026-12-10'], 先生C: ['2026-11-04', '2026-11-05', '2026-11-11', '2026-11-13', '2026-12-02'], 先生E: ['2026-11-25'] };
  const drafts = { 先生A: ['2026-11-06', '2026-12-18'], 先生C: ['2026-11-09', '2026-11-10'] };
  const off = ['2026-11-03', '2026-11-23', '2026-11-24'];
  const entries = [];
  let id = 1000;
  for (let t = Date.UTC(2026, 10, 2); t <= Date.UTC(2026, 11, 22); t += 86400000) {
    const d = new Date(t), date = d.toISOString().slice(0, 10), dow = d.getUTCDay();
    if (dow === 0 || dow === 6 || off.includes(date)) continue;
    for (const staff of ['先生A', '先生B', '先生C', '先生D', '先生E']) {
      if (missing[staff]?.includes(date)) continue;
      const isDraft = !!drafts[staff]?.includes(date);
      const at = date + 'T08:00:00.000Z';
      const conf = (i, n, role) => ({ userId: i, userName: n, role, confirmedAt: at });
      const confirmations = isDraft || date > '2026-12-15' ? [] : date > '2026-12-08' ? [conf('u1', '園長', 'principal')] : [conf('u1', '園長', 'principal'), conf('u2', '副園長', 'vice_principal')];
      id++;
      entries.push({ id, staffId: users.find(u => u.name === staff).id, staff, date, weekday: '日月火水木金土'[dow] + '曜日', weather: '晴', fiscalYear: 2026, weeklyGoal: '見本の週のねらい', dailyGoal: '見本のねらい',
        activity: isDraft ? '下書きの中身' : '見本の活動', support: '見本の援助', mainActivity: '見本の主活動', absence: '', guardian: '', reflection: '見本の振り返り', episode: '',
        confirmations, comments: date === '2026-12-01' ? [{ id: 1, userId: 'u1', userName: '園長', role: 'principal', text: '見本のコメント', createdAt: at }] : [], isDraft, savedAt: at });
    }
  }
  return {
    h_users: users, h_entries: entries,
    h_notices: [{ id: 'n1', title: '見本のお知らせ', body: '本文', authorId: 'u1', authorName: '園長', authorRole: 'principal', ranges: ['all'], readBy: [], attachments: [], createdAt: '2026-12-01T00:00:00.000Z' }],
    h_config: [{ id: '_sync', entries: 1, notices: 1, users: 1, homediary: 1, loginOrder: 1 }, { id: 'loginOrder', order: ['u1', 'u2', 'u3', 'ua', 'ub', 'uc', 'ud', 'ue', 'uf'] }]
  };
}

// 権限の細かい確認は tests/emulator が受け持つ。ここでは画面の動きに必要な分だけを真似る
export async function startPreview({ port = 0, seed = defaultSeed() } = {}){
  const db = {}, pins = {}, misses = {}, revoked = new Set(), locked = new Set(), limit = { today: 0 };
  let tick = 0, fail = '', offset = 0;
  const now = () => Date.now() + offset;
  const stamp = () => new Date(now()).toISOString().replace('Z', String(++tick % 1000).padStart(3, '0') + 'Z');
  const save = (coll, id, fields) => {
    const at = stamp();
    if (STAMPED.includes(coll)) fields = { ...fields, updatedAt: { timestampValue: at } };
    (db[coll] ??= new Map()).set(String(id), { fields, updateTime: at });
  };
  const put = (coll, id, doc) => save(coll, id, toFSFields(doc));
  for (const [coll, docs] of Object.entries(seed)) for (const doc of docs) {
    const { id, pin, ...rest } = doc; // 設定の文書は本番と同じく id を持たない
    if (coll === 'h_users' && pin) pins[id] = pin;
    put(coll, id, coll === 'h_config' ? rest : { id, ...rest });
  }
  const get = (coll, id) => { const d = db[coll]?.get(String(id)); return d ? fromFSDoc(d) : null; };
  const list = coll => [...(db[coll]?.keys() || [])].map(k => get(coll, k));
  const setFail = v => { fail = v === true ? 'write' : v || ''; };
  const isManager = uid => MANAGERS.includes(get('h_users', uid)?.role);

  // サーバー機能の代わり
  const api = {
    staffList: () => ({ users: list('h_users').map(({ id, name, role, grade = null, homeroom }) => ({ id, name, role, grade, homeroom: !!homeroom })), order: get('h_config', 'loginOrder')?.order || [] }),
    login: ({ userId, pin }) => {
      if ((misses[userId] || 0) >= 5) throw [429, { error: 'locked', retryAt: Date.now() + 600000 }];
      if (pins[userId] !== pin) { misses[userId] = (misses[userId] || 0) + 1; throw [401, { error: 'wrong-pin' }]; }
      misses[userId] = 0; revoked.delete(userId);
      return { token: 'custom-' + userId, device: 'd'.repeat(64), cacheKey: Buffer.from(userId.padEnd(32, '.')).toString('base64') };
    },
    changePin: ({ current, next }, uid) => {
      if (/^(\d)\1{3}$|1234|4321/.test(next)) throw [400, { error: 'weak-pin' }];
      if (pins[uid] !== current) throw [401, { error: 'wrong-pin' }];
      pins[uid] = next; return { ok: true, token: 'custom-' + uid };
    },
    resetPin: ({ userId }) => ({ pin: pins[userId] = String(5000 + ++tick) }),
    unlock: ({ userId }) => { misses[userId] = 0; locked.delete(userId); return { ok: true }; },
    limitStatus: () => ({ today: limit.today, limit: 30, lockedUserIds: [...new Set([...locked, ...Object.keys(misses).filter(u => misses[u] >= 5)])], weakUserIds: Object.keys(pins).filter(u => pins[u] === '1234') }),
    createStaff: ({ name, role, grade, pin }) => {
      if (pin === '1234') throw [400, { error: 'weak-pin' }];
      const id = 'u' + Date.now() + ++tick; put('h_users', id, { id, name, role, grade }); return { id, pin: pins[id] = pin || String(5000 + tick) };
    },
    deleteStaff: ({ userId }) => {
      if (get('h_users', userId)?.role === 'principal' && list('h_users').filter(u => u.role === 'principal').length < 2) throw [400, { error: 'last-principal' }];
      db.h_users.delete(userId); return { ok: true };
    },
    importBackup: data => {
      const map = { entries: 'h_entries', users: 'h_users', notices: 'h_notices', dayoff: 'h_dayoff', homediary: 'homediary' };
      for (const [k, docs] of Object.entries(data)) for (const d of docs) put(map[k], d.id, d);
      return { ok: true, needPin: (data.users || []).map(u => u.id).filter(id => !pins[id]) };
    }
  };
  const FOR_MANAGERS = ['resetPin', 'unlock', 'limitStatus', 'createStaff', 'deleteStaff', 'importBackup'];
  const value = v => v && ('timestampValue' in v ? v.timestampValue : 'stringValue' in v ? v.stringValue : 'booleanValue' in v ? v.booleanValue : v.referenceValue);
  const select = q => {
    const coll = q.from[0].collectionId, filters = (q.where?.compositeFilter.filters || []).map(f => f.fieldFilter);
    const hit = d => filters.every(f => { const v = value(d.fields[f.field.fieldPath]), w = value(f.value); return f.op === 'EQUAL' ? v === w : v > (w.length === 24 ? w.replace('Z', '000Z') : w); });
    let rows = [...(db[coll] || [])].filter(([, d]) => hit(d)).map(([k, d]) => ({ name: `${coll}/${k}`, fields: d.fields, updateTime: d.updateTime }));
    const key = r => (q.orderBy?.length > 1 ? value(r.fields.updatedAt) + '|' : '') + r.name;
    rows.sort((x, y) => (key(x) < key(y) ? -1 : 1));
    if (q.startAt) { const from = q.startAt.values.map(value).join('|'); rows = rows.filter(r => key(r) > from); }
    return q.limit ? rows.slice(0, q.limit) : rows;
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const send = (code, body, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'Content-Security-Policy': "connect-src 'self'" }); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
    const error = (code, status) => send(code, { error: { code, status, message: status } });
    let raw = ''; for await (const c of req) raw += c;
    const uid = (req.headers.authorization || '').match(/^Bearer id-(.+)$/)?.[1];

    if (url.pathname === '/__fail') { setFail(url.searchParams.get('on') === '0' ? '' : url.searchParams.get('mode') || 'write'); return send(200, { fail }); }
    if (url.pathname === '/api') {
      const { action, ...data } = JSON.parse(raw);
      if (FOR_MANAGERS.includes(action) && !isManager(uid)) return send(403, { error: 'forbidden' });
      try { return send(200, api[action](data, uid)); } catch (e) { if (!Array.isArray(e)) throw e; return send(...e); }
    }
    if (url.pathname === '/v1/accounts:signInWithCustomToken') { const u = JSON.parse(raw).token.slice(7); return send(200, { idToken: 'id-' + u, refreshToken: 're-' + u, expiresIn: '3600' }); }
    if (url.pathname === '/v1/token') { const u = JSON.parse(raw).refresh_token.slice(3); return revoked.has(u) || !get('h_users', u) ? error(400, 'TOKEN_EXPIRED') : send(200, { id_token: 'id-' + u, refresh_token: 're-' + u, expires_in: '3600' }); }
    const m = url.pathname.match(/\/databases\/\(default\)\/documents(?::(\w+)|\/([^/]+)\/(.+))$/);
    if (m) {
      const verb = m[1], isWrite = verb === 'commit' || req.method === 'DELETE';
      if (fail === (isWrite ? 'write' : 'read')) return error(503, 'UNAVAILABLE');
      if (uid && !get('h_users', uid)) return error(403, 'PERMISSION_DENIED');
      if (verb === 'commit') {
        for (const w of JSON.parse(raw).writes) {
          const [coll, id] = w.update.name.split('/documents/')[1].split('/').map(decodeURIComponent), cur = db[coll]?.get(id), c = w.currentDocument || {};
          if (c.exists === true && !cur) return error(404, 'NOT_FOUND');
          if (c.updateTime && cur?.updateTime !== c.updateTime) return error(400, 'FAILED_PRECONDITION');
          const body = w.update.fields || {}, fields = w.updateMask ? { ...cur?.fields } : body;
          for (const f of w.updateMask?.fieldPaths || []) {
            const [top, sub] = f.replaceAll('`', '').split(/\.(.+)/);
            if (sub) fields[top] = { mapValue: { fields: { ...fields[top]?.mapValue?.fields, [sub]: body[top].mapValue.fields[sub] } } };
            else if (top in body) fields[top] = body[top]; else delete fields[top];
          }
          save(coll, id, fields);
        }
        return send(200, {});
      }
      if (verb) {
        const body = JSON.parse(raw), q = body.structuredQuery || body.structuredAggregationQuery.structuredQuery;
        const own = (q.where?.compositeFilter.filters || []).some(f => f.fieldFilter.field.fieldPath === 'staffId' && value(f.fieldFilter.value) === uid);
        if (uid && q.from[0].collectionId === 'h_entries' && !own && !isManager(uid) && get('h_users', uid).role !== 'free') return error(403, 'PERMISSION_DENIED');
        const rows = select(q), readTime = new Date(now()).toISOString();
        if (verb === 'runAggregationQuery') return send(200, [{ result: { aggregateFields: { n: { integerValue: String(rows.length) } } }, readTime }]);
        return send(200, rows.length ? rows.map(document => ({ document, readTime })) : [{ readTime }]);
      }
      const coll = m[2], id = decodeURIComponent(m[3]), cur = db[coll]?.get(id);
      if (req.method === 'DELETE') { db[coll]?.delete(id); return send(200, {}); }
      return cur ? send(200, { name: `${coll}/${id}`, fields: cur.fields, updateTime: cur.updateTime }) : error(404, 'NOT_FOUND');
    }
    const name = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    const file = path.join(ROOT, name);
    if (name === 'service-worker.js') return send(200, '', 'text/javascript'); // キャッシュしない空の代用品
    if (!file.startsWith(ROOT + path.sep) || !TYPES[path.extname(file)] || !fs.existsSync(file)) return send(404, '', 'text/plain');
    send(200, name === 'index.html' ? page() : fs.readFileSync(file), TYPES[path.extname(file)]);
  });
  function page(){
    let html = fs.readFileSync(process.env.PREVIEW_HTML || path.join(ROOT, 'index.html'), 'utf8');
    for (const h of HOSTS) {
      if (!html.includes(h)) throw new Error('本番の接続先を置き換えられないため中止します: ' + h);
      html = html.replaceAll(h, '');
    }
    return html;
  }
  page();
  await new Promise(r => server.listen(port, '127.0.0.1', r));
  return { url: `http://localhost:${server.address().port}`, base: `http://127.0.0.1:${server.address().port}`, db, get, list, put, setFail, pins, revoked, locked, limit,
    raw: (coll, id) => db[coll]?.get(String(id))?.fields, advance: ms => { offset += ms; },
    touchAll: () => { for (const coll of STAMPED) for (const [id, d] of db[coll] || []) save(coll, id, d.fields); },
    bump: field => { put('h_config', '_sync', { ...get('h_config', '_sync'), [field]: now() }); }, close: () => new Promise(r => { server.closeAllConnections(); server.close(r); }) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const s = await startPreview({ port: Number(process.env.PORT) || 5178 });
  console.log('試験用サーバー: ' + s.url);
}
