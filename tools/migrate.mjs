// データの移行。既定では確認だけで、何も書かない
//   node tools/migrate.mjs --project demo-himawari            … 何が変わるかを見る
//   node tools/migrate.mjs --project <名前> --confirm <名前> --apply   … 書き込む
//   …に --owners <ファイル> を足すと、名前だけでは決まらない日誌の持ち主を指定できる（{"日誌の番号 または 書いた人の名前": "職員の番号"} の JSON）
//   …に --wide-until 2027-01-09 を足すと、その日が終わるまで、初めての端末からの間違いの上限を広げておく
//   …に --drop-pins を足すと、全員の控えがあることを確かめてから、職員情報の暗証番号の欄を消す
// PIN_PEPPER（サーバー機能と同じ値）を環境変数で渡す。何度実行しても結果は同じになる
import fs from 'fs';
import { pathToFileURL } from 'url';
import { getApps, initializeApp } from '../functions/node_modules/firebase-admin/lib/esm/app/index.js';
import { FieldValue, getFirestore } from '../functions/node_modules/firebase-admin/lib/esm/firestore/index.js';
import { staffIdFinder } from '../functions/owner.js';
import { checkPin, isPin, makeSecret } from '../functions/pin.js';

const STAMPED = ['h_entries', 'h_notices', 'homediary'];
const WIDE_DAYS = 3; // 切り替え直後は、初めての端末からの間違いの上限を広げる

export async function migrate({ project, confirm, pepper, apply = false, dropPins = false, skipSecrets = false, owners = {}, wideUntil }){
  if (!project) throw new Error('--project を指定してください');
  if (!project.startsWith('demo-') && confirm !== project) throw new Error('本番で実行する時は --confirm ' + project + ' も必要です');
  if (project.startsWith('demo-') && !process.env.FIRESTORE_EMULATOR_HOST) throw new Error('エミュレーターが指定されていません');
  if (!pepper) throw new Error('PIN_PEPPER がありません');
  const wideEnd = wideUntil && Date.parse(wideUntil + 'T00:00:00+09:00') + 86400000;
  if (wideUntil && !(/^\d{4}-\d{2}-\d{2}$/.test(wideUntil) && wideEnd)) throw new Error('--wide-until は 2027-01-09 の形の日付で指定してください');
  const app = getApps().find(a => a.name === 'migrate-' + project) || initializeApp({ projectId: project }, 'migrate-' + project);
  const db = getFirestore(app);
  const [users, secrets, conf, ...colls] = await Promise.all([db.collection('h_users').get(), db.collection('h_secrets').get(), db.doc('h_config/_limits').get(), ...STAMPED.map(c => db.collection(c).get())]);
  const people = users.docs.map(d => ({ ...d.data(), id: d.id })), kept = new Map(secrets.docs.map(d => [d.id, d.data()]));
  const find = staffIdFinder(people), known = new Set(people.map(u => u.id)), writes = [];
  const strangers = Object.values(owners).filter(id => !known.has(id));
  if (strangers.length) throw new Error('指定された持ち主が職員にいません: ' + strangers.join('、'));
  const report = { applied: apply, entries: { total: colls[0].size, toBind: 0, unknown: {}, unknownDrafts: 0, unknownList: [] }, stamps: { total: 0 }, secrets: { toCreate: 0, toUpdate: 0 }, weakUsers: [], missingPin: [], oddNames: people.filter(u => /[<>"'`\\]/.test(u.name)).map(u => u.name) };

  colls.forEach((snap, i) => snap.docs.forEach(d => {
    const v = d.data(), set = {};
    if (STAMPED[i] === 'h_entries' && !known.has(v.staffId)) {
      const owner = owners[d.id] || find(v.staff) || owners[v.staff];
      if (owner) { set.staffId = owner; report.entries.toBind++; }
      else { const name = v.staff || '（名前なし）'; report.entries.unknown[name] = (report.entries.unknown[name] || 0) + 1; report.entries.unknownList.push({ id: d.id, date: v.date, staff: name, draft: !!v.isDraft }); if (v.isDraft) report.entries.unknownDrafts++; }
    }
    // 更新時刻より後に、時刻を付けない古い画面から書かれた分も付け直す
    const stale = !v.updatedAt?.toMillis || d.updateTime.toMillis() - v.updatedAt.toMillis() > 1000;
    if (stale) report.stamps.total++;
    if (stale || set.staffId) writes.push(b => b.update(d.ref, { ...set, updatedAt: FieldValue.serverTimestamp() }, { lastUpdateTime: d.updateTime }));
  }));

  for (const u of people) {
    const cur = kept.get(u.id), pin = u.pin === undefined || u.pin === null ? '' : String(u.pin);
    if (!isPin(pin)) { if (!cur) report.missingPin.push(u.name); else if (cur.weak) report.weakUsers.push(u.name); continue; }
    if (cur && cur.source !== 'migrated') { if (cur.weak) report.weakUsers.push(u.name); continue; } // 新しい画面で変えた番号を守る
    const next = cur && checkPin(pin, cur, pepper) ? null : makeSecret(pin, 'migrated', pepper, cur?.cacheKey);
    if ((next || cur).weak) report.weakUsers.push(u.name);
    if (!next || skipSecrets) continue;
    report.secrets[cur ? 'toUpdate' : 'toCreate']++;
    writes.push(b => b.set(db.doc('h_secrets/' + u.id), next));
  }
  if (wideEnd || !conf.exists) writes.push(b => b.set(conf.ref, { wideUntil: wideEnd || Date.now() + WIDE_DAYS * 86400000 }));

  if (!apply) return report;
  for (let i = 0; i < writes.length; i += 300) {
    const batch = db.batch();
    writes.slice(i, i + 300).forEach(w => w(batch));
    await batch.commit();
  }
  if (dropPins) {
    const saved = new Set((await db.collection('h_secrets').get()).docs.map(d => d.id));
    const lacking = people.filter(u => !saved.has(u.id) && u.pin !== undefined);
    if (lacking.length) throw new Error('番号の控えがない職員がいるため、欄を消しません: ' + lacking.map(u => u.name).join('、'));
    const batch = db.batch();
    people.filter(u => u.pin !== undefined).forEach(u => batch.update(db.doc('h_users/' + u.id), { pin: FieldValue.delete() }));
    const sync = db.doc('h_config/_sync'), at = (await sync.get()).data()?.users || 0;
    batch.set(sync, { users: Math.max(Date.now(), at + 1) }, { merge: true }); // 端末に残る番号入りの職員情報を取り直させる
    await batch.commit();
    report.pinsDropped = true;
  }
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = n => { const i = process.argv.indexOf('--' + n); return i < 0 ? undefined : process.argv[i + 1]; }, has = n => process.argv.includes('--' + n);
  migrate({ project: arg('project'), confirm: arg('confirm'), pepper: process.env.PIN_PEPPER, apply: has('apply'), dropPins: has('drop-pins'),
    owners: arg('owners') ? JSON.parse(fs.readFileSync(arg('owners'), 'utf8')) : {}, wideUntil: arg('wide-until') })
    .then(r => console.log(JSON.stringify(r, null, 2)), e => { console.error('中止しました:', e.message); process.exitCode = 1; });
}
