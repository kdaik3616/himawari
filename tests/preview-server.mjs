// 試験用サーバー: 偽の Firestore を内蔵し、本番のデータベースには接続しない
// 実行: node tests/preview-server.mjs  → http://localhost:5178
import http from 'http';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { ROOT, loadFunctions } from './helpers/app.mjs';

const { toFSFields, fromFSDoc } = loadFunctions(['toFSFields', 'fromFSDoc']);
const HOSTS = ['https://firestore.googleapis.com', 'https://identitytoolkit.googleapis.com'];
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
      entries.push({ id, staff, date, weekday: '日月火水木金土'[dow] + '曜日', weather: '晴', fiscalYear: 2026, weeklyGoal: '見本の週のねらい', dailyGoal: '見本のねらい',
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

export async function startPreview({ port = 0, seed = defaultSeed() } = {}){
  const db = {};
  let tick = 0, fail = '';
  const put = (coll, id, fields) => { (db[coll] ??= new Map()).set(String(id), { fields, updateTime: new Date(1.7e12 + ++tick).toISOString() }); };
  for (const [coll, docs] of Object.entries(seed)) for (const doc of docs) {
    const { id, ...rest } = doc; // 設定の文書は本番と同じく id を持たない
    put(coll, id, toFSFields(coll === 'h_config' ? rest : doc));
  }
  const get = (coll, id) => { const d = db[coll]?.get(String(id)); return d ? fromFSDoc(d) : null; };
  const setFail = v => { fail = v === true ? 'write' : v || ''; };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const send = (code, body, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'Content-Security-Policy': "connect-src 'self'" }); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
    const error = (code, status) => send(code, { error: { code, status, message: status } });
    let raw = ''; for await (const c of req) raw += c;

    if (url.pathname === '/__fail') { setFail(url.searchParams.get('on') === '0' ? '' : url.searchParams.get('mode') || 'write'); return send(200, { fail }); }
    if (url.pathname.startsWith('/v1/accounts')) return send(200, { idToken: 'test', expiresIn: '3600' });
    const m = url.pathname.match(/\/databases\/\(default\)\/documents\/([^/]+)(?:\/(.+))?$/);
    if (m) {
      const coll = m[1], id = m[2] && decodeURIComponent(m[2]);
      const view = (k, d) => ({ name: `${coll}/${k}`, fields: d.fields, updateTime: d.updateTime });
      if (fail === (req.method === 'GET' ? 'read' : 'write')) return error(503, 'UNAVAILABLE');
      const cur = id && db[coll]?.get(id);
      if (req.method === 'GET') {
        if (!id) return send(200, { documents: [...(db[coll] || [])].map(([k, d]) => view(k, d)) });
        return cur ? send(200, view(id, cur)) : error(404, 'NOT_FOUND');
      }
      if (req.method === 'DELETE') { db[coll]?.delete(id); return send(200, {}); }
      const q = url.searchParams, want = q.get('currentDocument.updateTime');
      if (q.get('currentDocument.exists') === 'true' && !cur) return error(404, 'NOT_FOUND');
      if (want && cur?.updateTime !== want) return error(400, 'FAILED_PRECONDITION');
      const body = JSON.parse(raw).fields || {}, mask = q.getAll('updateMask.fieldPaths');
      const fields = mask.length ? { ...cur?.fields } : body;
      for (const f of mask) { if (f in body) fields[f] = body[f]; else delete fields[f]; }
      put(coll, id, fields);
      return send(200, view(id, db[coll].get(id)));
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
  return { url: `http://localhost:${server.address().port}`, base: `http://127.0.0.1:${server.address().port}`, db, get, setFail, close: () => new Promise(r => { server.closeAllConnections(); server.close(r); }) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const s = await startPreview({ port: Number(process.env.PORT) || 5178 });
  console.log('試験用サーバー: ' + s.url);
}
