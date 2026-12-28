// 書きかけの文章: 次の人に見せず、同じ人には戻し、更新の前に知らせる
import assert from 'assert';
import { loadFunctions, makeRunner } from './helpers/app.mjs';
const { test, finish } = makeRunner();
const eq = assert.deepEqual, noop = () => {};

function setup(){
  const els = {}, toasts = [], asked = [];
  const el = id => ({ id, value: '', defaultValue: '', textContent: '', innerHTML: '', style: {}, classList: { add: noop, remove: noop, toggle: noop } });
  const app = loadFunctions(['logout', 'restoreTyped', 'hasAnyUnsaved', 'forceReload', 'hdInitActivityTable'], {
    document: { getElementById: id => els[id] ??= el(id), querySelector: () => el(), querySelectorAll: () => [], body: el() },
    localStorage: { removeItem: noop, getItem: () => null, setItem: noop }, showToast: m => toasts.push(m), confirm: m => { asked.push(m); return app.ctx.answer; }, answer: false,
    window: {}, location: { pathname: '/app/', href: '' }, closeTempPin: noop, stopAutoLogoutWatcher: noop, closeAllEntries: noop, closeVault: noop, stopListeners: noop,
    readStaffList: () => null, renderLoginUsers: noop, refreshStaffList: noop, updateWeekday: noop, hdRenderDutySelect: noop, hdUpdateTotal: noop, renderNoticeFilePreview: noop,
    entries: [], users: [], homeDiaryEntries: [], currentUser: { id: 'ud', name: '先生D' }
  });
  const v = id => app.ctx.document.getElementById(id).value, set = (id, x) => { app.ctx.document.getElementById(id).value = x; };
  const login = id => { app.ctx.currentUser = { id, name: id }; app.restoreTyped(); };
  return { app, v, set, login, toasts, asked };
}

await test('日誌: 次の人には見えず、同じ人が入り直すと日付ごと戻る', () => {
  const { app, v, set, login, toasts } = setup();
  set('input-date', '2026-12-10'); set('input-activity', '先生Dの文章'); app.logout();
  eq(v('input-activity'), ''); assert.match(toasts.at(-1), /同じ人がもう一度ログイン/);
  login('uf'); eq([v('input-activity'), v('input-date')], ['', '']); app.logout();
  login('ud'); eq([v('input-activity'), v('input-date')], ['先生Dの文章', '2026-12-10']);
  set('input-activity', ''); app.logout(); login('ud'); eq(v('input-activity'), ''); // 一度戻したら、2回は戻さない
});
await test('ホーム日誌とお知らせも同じ', () => {
  const { app, v, set, login } = setup();
  set('hd-children-notes', '様子'); set('hd-14-30-junior', '年少の活動'); set('notice-body', 'お知らせの下書き'); app.logout();
  eq(['hd-children-notes', 'hd-14-30-junior', 'notice-body'].map(v), ['', '', '']);
  login('uf'); eq(v('hd-children-notes'), ''); app.logout();
  login('ud'); eq(['hd-children-notes', 'hd-14-30-junior', 'notice-body'].map(v), ['様子', '年少の活動', 'お知らせの下書き']);
});
await test('PINの欄は消すだけで、覚えない', () => {
  const { app, v, set, login } = setup();
  for (const id of ['pin-current', 'pin-new', 'pin-confirm', 'new-user-pin']) set(id, '1928');
  app.logout(); login('ud'); eq(['pin-current', 'pin-new', 'pin-confirm', 'new-user-pin'].map(v), ['', '', '', '']);
});
await test('保存済みの日誌を開いていただけなら、消すだけで案内も出さない', () => {
  const { app, v, set, login, toasts } = setup();
  app.ctx.entries = [{ id: 1, staffId: 'ud', staff: '先生D', date: '2026-12-10', activity: '保存済み' }];
  set('input-date', '2026-12-10'); set('input-activity', '保存済み'); app.logout();
  eq([v('input-activity'), toasts.length], ['', 0]); login('ud'); eq(v('input-activity'), '');
});
await test('更新: 書きかけがあれば確かめ、断れば更新しない。なければそのまま更新', () => {
  const { app, set, asked } = setup(), at = () => app.ctx.location.href;
  set('hd-shared', '共有'); eq(app.hasAnyUnsaved(), true); app.forceReload(); eq([asked.length, at()], [1, '']); assert.match(asked[0], /消えます/);
  app.ctx.answer = true; app.forceReload(); assert.match(at(), /nocache/);
  const b = setup(); eq(b.app.hasAnyUnsaved(), false); b.app.forceReload(); eq(b.asked.length, 0); assert.match(b.app.ctx.location.href, /nocache/);
});
finish();
