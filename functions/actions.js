// 端末から呼べる操作。ここに書いた確認だけが、暗証番号と職員の追加・削除を守る
import crypto from 'crypto';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import * as limit from './limit.js';
import { staffIdFinder } from './owner.js';
import { PIN_PEPPER, checkPin, isPin, isWeak, makeSecret, newPin } from './pin.js';

initializeApp();
const db = getFirestore(), auth = getAuth();
const MANAGERS = ['principal', 'vice_principal', 'advisor'];
const ROLES = [...MANAGERS, 'head_teacher', 'asst_head', 'senior', 'middle', 'junior', 'sesame', 'staff', 'free', 'part_time'];
const GRADES = [null, 'mgmt', 'senior', 'middle', 'junior', 'sesame', 'other', 'free', 'part_time'];
const USER_FIELDS = ['id', 'name', 'role', 'grade', 'homeroom', 'writesDiary'];

const fail = (http, code, extra) => Object.assign(new Error(code), { http, code, extra });
const bad = (code = 'bad-request') => fail(400, code);
const isId = v => typeof v === 'string' && v.length > 0 && v.length <= 100 && !v.includes('/') && v !== '.' && v !== '..' && !/^__.*__$/.test(v);
const isDevice = v => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const isName = v => typeof v === 'string' && v.trim().length > 0 && v.length <= 50 && !/[<>"'`\\]/.test(v); // 画面に埋め込むため
const user = id => db.doc('h_users/' + id), secret = id => db.doc('h_secrets/' + id);

async function caller(token){
  let uid;
  try { uid = (await auth.verifyIdToken(token, true)).uid; } catch { throw fail(403, 'forbidden'); }
  const me = (await user(uid).get()).data();
  if (!me) throw fail(403, 'forbidden');
  return { uid, me };
}
async function manager(token){
  const c = await caller(token);
  if (!MANAGERS.includes(c.me.role)) throw fail(403, 'forbidden');
  return c;
}
async function verify(userId, pin, { ip, device }){
  const slot = await limit.reserve(db, { userId, ip, device });
  if (slot.retryAt) throw fail(429, 'locked', { retryAt: slot.retryAt });
  const [u, s] = await Promise.all([user(userId).get(), secret(userId).get()]);
  if (!checkPin(pin, u.exists && s.exists ? s.data() : null, PIN_PEPPER.value())) throw fail(401, 'wrong-pin');
  await slot.release();
  return s.data();
}
// 番号が変わったら、ほかの端末の信用とログイン状態を取り消す
async function forget(userId, keepDevice){
  const keep = keepDevice && limit.sha(keepDevice);
  const devices = await db.collection('h_devices').where('userIds', 'array-contains', userId).get();
  await Promise.all(devices.docs.filter(d => d.id !== keep).map(d => d.ref.update({ userIds: FieldValue.arrayRemove(userId) })));
  await auth.revokeRefreshTokens(userId).catch(e => { if (e.code !== 'auth/user-not-found') throw e; });
}
async function setPin(userId, pin, source){
  const cur = (await secret(userId).get()).data();
  await secret(userId).set(makeSecret(pin, source, PIN_PEPPER.value(), cur?.cacheKey));
}
async function existing(userId){
  if (!isId(userId)) throw bad();
  const u = await user(userId).get();
  if (!u.exists) throw bad();
  return u.data();
}

let listCache = null;
async function staffList(){
  if (listCache && Date.now() - listCache.at < 5000) return listCache.value;
  const [us, order] = await Promise.all([db.collection('h_users').get(), db.doc('h_config/loginOrder').get()]);
  const users = us.docs.map(d => { const u = d.data(); return { id: d.id, name: u.name || '', role: u.role || '', grade: u.grade ?? null, homeroom: !!u.homeroom }; });
  listCache = { at: Date.now(), value: { users, order: order.data()?.order || [] } };
  return listCache.value;
}

async function login({ userId, pin, device }, { ip }){
  if (!isId(userId) || !isPin(pin)) throw bad();
  const s = await verify(userId, pin, { ip, device: isDevice(device) ? device : '' });
  // 端末の印はサーバーが作ったものだけを使い続ける。端末が勝手に決めた値は受け取らない
  const mark = isDevice(device) && (await db.doc('h_devices/' + limit.sha(device)).get()).exists ? device : crypto.randomBytes(32).toString('hex');
  await db.doc('h_devices/' + limit.sha(mark)).set({ userIds: FieldValue.arrayUnion(userId), usedAt: Date.now() }, { merge: true });
  return { token: await auth.createCustomToken(userId), device: mark, cacheKey: s.cacheKey };
}

async function changePin({ current, next, device }, { token, ip }){
  const { uid } = await caller(token);
  if (!isPin(next) || isWeak(next)) throw bad('weak-pin');
  if (!isPin(current)) throw bad();
  const mark = isDevice(device) ? device : '';
  await verify(uid, current, { ip, device: mark });
  await setPin(uid, next, 'user');
  await forget(uid, mark);
  return { ok: true, token: await auth.createCustomToken(uid) };
}

async function resetPin({ userId }, { token }){
  await manager(token);
  await existing(userId);
  const pin = newPin();
  await setPin(userId, pin, 'reset');
  await forget(userId);
  await limit.unlock(db, userId);
  return { pin };
}

async function unlock({ userId }, { token }){
  await manager(token);
  await existing(userId);
  await limit.unlock(db, userId);
  return { ok: true };
}

async function limitStatus(_, { token }){
  await manager(token);
  const [s, weak] = await Promise.all([limit.status(db), db.collection('h_secrets').where('weak', '==', true).get()]);
  return { ...s, weakUserIds: weak.docs.map(d => d.id) };
}

async function createStaff({ name, role, grade = null, pin }, { token }){
  await manager(token);
  if (!isName(name) || !ROLES.includes(role) || !GRADES.includes(grade)) throw bad();
  if (pin !== undefined && (!isPin(pin) || isWeak(pin))) throw bad('weak-pin');
  const id = 'u' + Date.now(), given = pin ?? newPin();
  await secret(id).set(makeSecret(given, 'reset', PIN_PEPPER.value()));
  await user(id).create({ id, name: name.trim(), role, grade });
  listCache = null;
  return { id, pin: given };
}

async function deleteStaff({ userId }, { token }){
  await manager(token);
  await existing(userId);
  await db.runTransaction(async tx => {
    const heads = await tx.get(db.collection('h_users').where('role', '==', 'principal'));
    if (heads.size === 1 && heads.docs[0].id === userId) throw bad('last-principal');
    tx.delete(user(userId));
    tx.delete(secret(userId));
  });
  await forget(userId);
  await auth.deleteUser(userId).catch(e => { if (e.code !== 'auth/user-not-found') throw e; });
  listCache = null;
  return { ok: true };
}

const IMPORTS = { entries: 'h_entries', users: 'h_users', notices: 'h_notices', dayoff: 'h_dayoff', homediary: 'homediary' };
async function importBackup(data, { token }){
  await manager(token);
  const items = [];
  for (const [kind, list] of Object.entries(data)) {
    if (!Object.hasOwn(IMPORTS, kind) || !Array.isArray(list)) throw bad();
    for (const d of list) {
      const id = String(d?.id ?? '');
      if (!d || typeof d !== 'object' || Array.isArray(d) || !isId(id)) throw bad();
      items.push({ kind, id, d });
    }
  }
  if (items.length > 200) throw bad();
  const users = new Map((await db.collection('h_users').get()).docs.map(d => [d.id, { ...d.data(), id: d.id }]));
  for (const x of items.filter(x => x.kind === 'users')) {
    if (!isName(x.d.name) || !ROLES.includes(x.d.role)) throw bad();
    x.d = Object.fromEntries(USER_FIELDS.filter(f => x.d[f] !== undefined).map(f => [f, x.d[f]])); // 暗証番号などは受け取らない
    x.d.id = x.id;
    users.set(x.id, x.d);
  }
  if (![...users.values()].some(u => u.role === 'principal')) throw bad('last-principal');
  const find = staffIdFinder(users.values());
  const batch = db.batch();
  for (const { kind, id, d } of items) {
    const doc = { ...d };
    if (kind === 'entries' && !users.has(doc.staffId)) {
      delete doc.staffId;
      const owner = find(doc.staff);
      if (owner) doc.staffId = owner;
    }
    if (['entries', 'notices', 'homediary'].includes(kind)) doc.updatedAt = FieldValue.serverTimestamp();
    batch.set(db.doc(`${IMPORTS[kind]}/${id}`), doc);
  }
  await batch.commit();
  listCache = null;
  const ids = items.filter(x => x.kind === 'users').map(x => x.id);
  const has = ids.length ? await db.getAll(...ids.map(secret)) : [];
  return { ok: true, needPin: ids.filter((_, i) => !has[i].exists) };
}

export const actions = { ping: async () => ({ ok: true }), staffList, login, changePin, resetPin, unlock, limitStatus, createStaff, deleteStaff, importBackup };
