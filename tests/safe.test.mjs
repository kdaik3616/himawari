// 他の人の端末で動く文字を埋め込ませない
import assert from 'assert';
import { loadFunctions, makeRunner } from './helpers/app.mjs';
const { test, finish } = makeRunner();
const eq = assert.deepEqual, noop = () => {}, X = `<img src=x onerror="a('1')">`;
const app = loadFunctions(['esc', 'safeDoc', 'renderEntryCard', 'buildNoticeCard', 'buildPrintDay', '_buildHdpHTML', 'applyUsers'], {
  users: [{ id: 'u1', name: '園長', role: 'principal' }], currentUser: { id: 'u1', name: '園長', role: 'principal' }, entries: [], notices: [], homeDiaryEntries: [], loginOrder: null, dayoff: [],
  document: { getElementById: () => null, querySelectorAll: () => [] }, renderUsersTable: noop, onUserChanged: noop, applyEntries: noop, currentView: '' });
const everywhere = (coll, d) => app.safeDoc(coll, d);
const clean = html => { assert.ok(!html.includes('<img'), html.slice(Math.max(0, html.indexOf('<img') - 80), html.indexOf('<img') + 60)); assert.ok(!/onclick="[^"]*alert\(/.test(html)); };
const TEXT = ['weeklyGoal', 'dailyGoal', 'activity', 'support', 'mainActivity', 'absence', 'guardian', 'reflection', 'episode'];

await test('esc は引用符も無害にし、文字以外でも止まらない', () => { eq(app.esc(`<a b="c" d='e'>&\n`), '&lt;a b=&quot;c&quot; d=&#39;e&#39;&gt;&amp;<br>'); eq([app.esc(5), app.esc(0), app.esc(null), app.esc({})], ['5', '0', '', '[object Object]']); });
await test('日誌の全項目に埋め込まれても、一覧と印刷に出ない', () => {
  const e = everywhere('h_entries', { id: 'alert(1)', staffId: X, staff: X, date: X, weekday: X, weather: X, fiscalYear: X, savedAt: X, submittedAt: X, ...Object.fromEntries(TEXT.map(k => [k, X])),
    confirmations: [{ userId: X, userName: X, role: X, confirmedAt: X }], comments: [{ id: X, userId: X, userName: X, role: X, text: X, createdAt: X }] });
  clean(app.renderEntryCard(e)); clean(app.buildPrintDay(e)); assert.ok(app.renderEntryCard(e).includes('&lt;img'));
});
await test('お知らせの全項目に埋め込まれても出ない', () => clean(app.buildNoticeCard(everywhere('h_notices', { id: X, title: X, body: X, authorId: X, authorName: X, authorRole: X, createdAt: X, ranges: [X], readBy: [{ userId: 'u1', userName: X, role: X, readAt: X }], attachments: [{ name: X, type: X, size: X, base64: X }] }))));
await test('ホーム日誌の印刷に出ない', () => {
  const d = everywhere('homediary', { id: 7, date: '2026-12-01', weekday: X, weather: X, earlyStaff: X, lateStaff: X, snackMenu: X, headcountManual: X, headcount1530: X, activities: { '14:30': { junior: X, middle: X, senior: X }, '15:30': { all: X } }, ...Object.fromEntries(['sharedInfo', 'fromSchool', 'fromParents', 'lostItems', 'childrenNotes', 'earlyDutyStaff', 'lateDutyStaff', 'mainDutyStaff'].map(k => [k, X])) });
  app.ctx.homeDiaryEntries = [d]; clean(app._buildHdpHTML(7).html);
});
await test('ふつうの文章は、記号も改行もそのまま残る', () => { const e = { id: 1, staffId: 'ua', activity: `「やった!」と<3回> "声" & 笑顔\n2行目`, comments: [{ text: `it's` }] }; eq({ ...everywhere('h_entries', e) }, e); assert.match(app.buildPrintDay({ ...e, date: '2026-12-01' }), /笑顔\n2行目/); });
await test('職員情報に番号が残っていても、端末には持たない', () => { const u = everywhere('h_users', { id: 'ua', name: `先生${X}`, role: 'senior', pin: '4826' }); eq('pin' in u, false); assert.ok(!/[<>"'`]/.test(u.name)); });
finish();
