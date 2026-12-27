// 暗証番号の総当たりを防ぐ回数制限
import crypto from 'crypto';

export const QUICK_MAX = 5, QUICK_MS = 10 * 60 * 1000;
export const STAFF_MAX = 10, ALL_MAX = 30, ALL_MAX_WIDE = 100, DEVICE_MAX = 30;
const DAY = 86400000, JST = 9 * 3600000;

export const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const dayNo = now => Math.floor((now + JST) / DAY);
const allMax = (conf, now) => (conf?.wideUntil > now ? ALL_MAX_WIDE : ALL_MAX);

function refs(db, userId, now){
  const col = db.collection('h_limits'), d = dayNo(now);
  return { col, staff: col.doc(sha(`staff|${d}|${userId}`)), all: col.doc('all-' + d), conf: db.doc('h_config/_limits') };
}

// 照合の前に1回分を数える（同時に大量に送られても上限を超えないように）。返り値の release は成功時に呼ぶ
export async function reserve(db, { userId, ip, device }){
  const now = Date.now(), r = refs(db, userId, now);
  const devRef = device ? db.doc('h_devices/' + sha(device)) : null;
  const known = devRef ? !!(await devRef.get()).data()?.userIds?.includes(userId) : false;
  const quick = r.col.doc(sha(known ? `device|${userId}|${device}` : `ip|${userId}|${ip}`));
  // 一度使った端末でも、置いてある端末から何日もかけて試されないように
  const daily = known ? r.col.doc(sha(`deviceDay|${dayNo(now)}|${userId}|${device}`)) : r.staff;
  const midnight = (dayNo(now) + 1) * DAY - JST;
  const retryAt = await db.runTransaction(async tx => {
    const [q, s, a, c] = (await tx.getAll(quick, daily, r.all, r.conf)).map(d => d.data());
    const count = q && q.until > now ? q.count : 0;
    if (count >= QUICK_MAX) return q.until;
    if (known) {
      if ((s?.count || 0) >= DEVICE_MAX) return midnight;
      tx.set(daily, { kind: 'deviceDay', key: daily.id, userId, count: (s?.count || 0) + 1, until: midnight });
    } else {
      if ((s?.count || 0) >= STAFF_MAX || (a?.count || 0) >= allMax(c, now)) return midnight;
      tx.set(r.staff, { kind: 'staff', key: r.staff.id, userId, count: (s?.count || 0) + 1, until: midnight });
      tx.set(r.all, { kind: 'all', key: r.all.id, count: (a?.count || 0) + 1, until: midnight });
    }
    tx.set(quick, { kind: 'quick', key: quick.id, userId, count: count + 1, until: now + QUICK_MS });
    return 0;
  });
  return { retryAt, known, release: async () => {
    await db.runTransaction(async tx => {
      const [s, a] = (await tx.getAll(daily, r.all)).map(d => d.data());
      tx.delete(quick);
      if (s) tx.update(daily, { count: Math.max(0, s.count - 1) });
      if (a && !known) tx.update(r.all, { count: Math.max(0, a.count - 1) });
    });
    const old = await r.col.where('until', '<', now - DAY).limit(20).get(); // 古い記録の掃除
    await Promise.all(old.docs.map(d => d.ref.delete()));
  } };
}

export async function unlock(db, userId){
  const r = refs(db, userId, Date.now());
  const mine = await r.col.where('userId', '==', userId).get();
  await Promise.all([r.all.delete(), ...mine.docs.map(d => d.ref.delete())]);
}

export async function status(db){
  const now = Date.now(), r = refs(db, '', now);
  const [all, conf, live] = await Promise.all([r.all.get(), r.conf.get(), r.col.where('until', '>', now).get()]);
  const locked = live.docs.map(d => d.data()).filter(d => d.count >= { quick: QUICK_MAX, staff: STAFF_MAX, deviceDay: DEVICE_MAX }[d.kind]);
  return { today: all.data()?.count || 0, limit: allMax(conf.data(), now), lockedUserIds: [...new Set(locked.map(d => d.userId))] };
}
