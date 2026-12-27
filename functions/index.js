// ひまわり幼稚園 保育日誌システムのサーバー機能（入口）
import { onRequest } from 'firebase-functions/v2/https';
import { actions } from './actions.js';
import { PIN_PEPPER } from './pin.js';

const ORIGINS = ['https://kdaik3616.github.io', /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/];

export const api = onRequest(
  // 実行用アカウントは、必要な権限だけを最初から持つ Firebase のもの（既定のものは権限が広すぎる）
  { region: 'asia-northeast1', serviceAccount: 'firebase-adminsdk-fbsvc@himawari-nisshi.iam.gserviceaccount.com', maxInstances: 3, memory: '256MiB', timeoutSeconds: 60, cors: ORIGINS, invoker: 'public', secrets: [PIN_PEPPER] },
  async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const { action, ...data } = req.body && typeof req.body === 'object' ? req.body : {};
    if (req.method !== 'POST' || typeof action !== 'string' || !Object.hasOwn(actions, action)) return res.status(400).json({ error: 'bad-request' });
    try {
      const token = (req.get('authorization') || '').replace(/^Bearer /, '');
      // 前の方の値は利用者が偽れるため、Google の入口が最後に付けた値を使う
      const ip = (req.get('x-forwarded-for') || req.ip || '').split(',').pop().trim();
      res.json(await actions[action](data, { token, ip }));
    } catch (e) {
      if (e.http) return res.status(e.http).json({ error: e.code, ...e.extra });
      console.error('api', action, e.code || e.name); // 番号や通行証を残さないよう、内容は書かない
      res.status(500).json({ error: 'internal' });
    }
  }
);
