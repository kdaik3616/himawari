// 暗証番号のハッシュ化と照合
import crypto from 'crypto';
import { defineSecret } from 'firebase-functions/params';

export const PIN_PEPPER = defineSecret('PIN_PEPPER'); // サーバーだけが知る値。データベースが漏れても番号を割り出せないようにする

export const isPin = v => typeof v === 'string' && /^\d{4}$/.test(v);
export const isWeak = pin => pin === '1234' || pin === '4321' || /^(\d)\1{3}$/.test(pin);

export function hashPin(pin, salt, pepper){
  const keyed = crypto.createHmac('sha256', pepper).update(pin).digest();
  return crypto.scryptSync(keyed, Buffer.from(salt, 'hex'), 32, { N: 16384, r: 8, p: 1 }).toString('hex');
}
const DUMMY = { salt: '00'.repeat(16), hash: '00'.repeat(32) };
// 職員がいない時も同じだけ計算し、返事の速さで有無を悟られないようにする
export function checkPin(pin, secret, pepper){
  const s = secret || DUMMY;
  const same = crypto.timingSafeEqual(Buffer.from(hashPin(pin, s.salt, pepper), 'hex'), Buffer.from(s.hash, 'hex'));
  return !!secret && same;
}
export function newPin(){
  for (;;) {
    const pin = String(crypto.randomInt(10000)).padStart(4, '0');
    if (!isWeak(pin)) return pin;
  }
}
// h_secrets に入れる内容。cacheKey は端末内の保存を暗号化する鍵
export function makeSecret(pin, source, pepper, cacheKey){
  const salt = crypto.randomBytes(16).toString('hex');
  return { salt, hash: hashPin(pin, salt, pepper), cacheKey: cacheKey || crypto.randomBytes(32).toString('base64'), weak: isWeak(pin), source };
}
