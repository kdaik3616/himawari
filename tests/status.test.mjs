// 確認の分離・記入状況・お休みのテスト
import assert from 'assert/strict';
import { loadFunctions, makeRunner, memoryStorage } from './helpers/app.mjs';
import { startPreview } from './preview-server.mjs';

const { test, finish } = makeRunner();
const eq = assert.deepEqual;

// ===== 確認の分離 =====
{
  const users = [{ id: 'u1', name: '園長', role: 'principal' }, { id: 'u2', name: '副園長', role: 'vice_principal' }, { id: 'u3', name: '顧問', role: 'advisor' }];
  const at = '2026-11-06T03:00:00.000Z';
  const P = { userId: 'u1', role: 'principal', confirmedAt: at }, V = { userId: 'u2', role: 'vice_principal', confirmedAt: at }, A = { userId: 'u3', role: 'advisor', confirmedAt: at };
  const { confirmState, matchesConfirmFilter, confirmPillsHtml, buildConfirmBtn, ctx } = loadFunctions(['confirmState', 'matchesConfirmFilter', 'confirmPillsHtml', 'buildConfirmBtn'], { users, currentUser: users[1] });
  const e = (...confirmations) => ({ id: 1, confirmations });
  await test('片方だけでは完了にならない', () => eq([confirmState(e(P), users).complete, confirmState(e(V), users).complete], [false, false]));
  await test('園長と副園長がそろうと完了', () => assert.equal(confirmState(e(P, V), users).complete, true));
  await test('顧問の確認は完了の条件にならない', () => { const s = confirmState(e(P, A), users); eq([s.complete, s.advisor.userId], [false, 'u3']); });
  await test('役職の記録がない古い確認は職員情報で補う', () => assert.equal(confirmState(e({ userId: 'u2' }), users).vice_principal.userId, 'u2'));
  await test('確認の項目がない日誌でも動く', () => assert.equal(confirmState({}, users).complete, false));
  await test('絞り込み', () => {
    const hit = x => ['no_principal', 'no_vice', 'both', 'none'].filter(v => matchesConfirmFilter(x, users, v));
    eq(hit(e()), ['no_principal', 'no_vice', 'none']);
    eq(hit(e(P)), ['no_vice']);
    eq(hit(e(V)), ['no_principal']);
    eq(hit(e(P, V)), ['both']);
    eq(hit(e(A)), ['no_principal', 'no_vice', 'none']);
    eq(hit({ ...e(), isDraft: true }), []);
    assert.ok(matchesConfirmFilter({ ...e(), isDraft: true }, users, ''));
  });
  await test('園長と副園長を並べて表示し、顧問は確認がある時だけ出す', () => {
    const text = h => h.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
    assert.match(text(confirmPillsHtml(e(P))), /園長 ✓ 11\/6\|.*副園長 未確認/);
    assert.ok(!confirmPillsHtml(e(P)).includes('顧問'));
    assert.match(confirmPillsHtml(e(A)), /顧問 ✓/);
  });
  await test('園長が確認済みでも、副園長には確認ボタンが残る', () => assert.match(buildConfirmBtn(e(P)), /副園長として確認/));
  await test('自分が確認済みなら取消できるボタンになる', () => { ctx.currentUser = users[0]; assert.match(buildConfirmBtn(e(P)), /園長確認済み/); });
}

// ===== 祝日・記入状況の判定 =====
{
  const { jpHolidays, offInfo, buildStatusIndex, dayStatus, statusTargets, closedCandidates } = loadFunctions(['jpHolidays', 'offInfo', 'buildStatusIndex', 'dayStatus', 'statusTargets', 'closedCandidates']);
  await test('2026年の祝日がすべて一致する', () => eq([...jpHolidays(2026).keys()].sort(), [
    '2026-01-01', '2026-01-12', '2026-02-11', '2026-02-23', '2026-03-20', '2026-04-29', '2026-05-03', '2026-05-04', '2026-05-05', '2026-05-06',
    '2026-07-20', '2026-08-11', '2026-09-21', '2026-09-22', '2026-09-23', '2026-10-12', '2026-11-03', '2026-11-23']));
  await test('2027年の祝日がすべて一致する', () => eq([...jpHolidays(2027).keys()].sort(), [
    '2027-01-01', '2027-01-11', '2027-02-11', '2027-02-23', '2027-03-21', '2027-03-22', '2027-04-29', '2027-05-03', '2027-05-04', '2027-05-05',
    '2027-07-19', '2027-08-11', '2027-09-20', '2027-09-23', '2027-10-11', '2027-11-03', '2027-11-23']));

  const A = { id: 'ua', name: '先生A', role: 'senior', homeroom: true }, D = { id: 'ud', name: '先生D', role: 'free' }, N = { id: 'un', name: '先生N', role: 'junior' };
  const today = '2026-11-27';
  const rec = (staff, date, isDraft = false, id = staff + date) => ({ id, staff, date, isDraft });
  const index = buildStatusIndex([rec('先生A', '2026-11-02'), rec('先生A', '2026-11-06', true), rec('先生A', '2026-11-14'),
    rec('先生A', '2026-11-09', false, 'done'), rec('先生A', '2026-11-09', true, 'draft'), rec('先生A', '2026-11-10', true, 'draft'), rec('先生A', '2026-11-10', false, 'done'), rec('先生D', '2026-11-02')]);
  const dayoff = [{ id: 'l', type: 'leave', userId: 'ua', date: '2026-11-13' }, { id: 'c', type: 'closed', from: '2026-12-24', to: '2027-01-06', label: '冬休み' }];
  const k = (d, u = A) => dayStatus(d, u, index, dayoff, today).kind;
  await test('記録なしの平日は未記入、下書きは下書き', () => eq([k('2026-11-12'), k('2026-11-06'), k('2026-11-02')], ['missing', 'draft', 'done']));
  await test('同じ日に下書きと提出済みがあれば提出済み（順番によらない）', () => {
    for (const d of ['2026-11-09', '2026-11-10']) { const s = dayStatus(d, A, index, dayoff, today); eq([s.kind, s.id], ['done', 'done']); }
  });
  await test('土曜は、書けば提出済み・書かなければ休み', () => eq([k('2026-11-14'), k('2026-11-21')], ['done', 'off']));
  await test('祝日・個人の休み・休園日は休み', () => eq([k('2026-11-03'), k('2026-11-13'), k('2026-12-24')], ['off', 'off', 'off']));
  await test('個人の休みは本人だけに効く', () => assert.equal(k('2026-11-13', D), 'missing'));
  await test('今日と未来の未記入は空白', () => eq([k('2026-11-27'), k('2026-11-30')], ['', '']));
  await test('記入開始前は空白', () => assert.equal(k('2026-10-30'), ''));
  await test('記録が1件もない先生に未記入を付けない', () => eq([k('2026-11-12', N), k('2026-11-02', N)], ['', '']));
  await test('月と年をまたぐ休園日が両方に効く', () => {
    eq(['2026-12-23', '2026-12-24', '2027-01-06', '2027-01-07'].map(d => offInfo(d, 'ua', dayoff)?.label ?? null), [null, '冬休み', '冬休み', null]);
  });
  await test('一覧の対象は園長・顧問・副園長以外', () => {
    const all = [{ role: 'principal' }, { role: 'advisor' }, { role: 'vice_principal' }, A, D];
    eq(statusTargets(all, false), [A, D]); eq(statusTargets(all, true), [A]);
  });
  await test('全員が書いていない過去の平日だけを休園日の候補にする', () => {
    const list = [];
    for (let d = 2; d <= 26; d++) { const s = '2026-11-' + String(d).padStart(2, '0'); if (d !== 24) list.push(rec('先生A', s, d === 25)); }
    const idx = buildStatusIndex([...list, rec('先生D', '2026-11-02')]);
    eq(closedCandidates('2026-11', [A, D, N], idx, [], today), ['2026-11-24']);
    eq(closedCandidates('2026-11', [A, D, N], idx, [{ id: 'c', type: 'closed', from: '2026-11-24', to: '2026-11-24' }], today), []);
    eq(closedCandidates('2026-11', [A], idx, [{ id: 'l', type: 'leave', userId: 'ua', date: '2026-11-24' }], today), []);
  });
}
// ===== お休みデータの保存と同期 =====
{
  const quiet = { warn(){}, error(){}, log(){} }, noop = () => {};
  const leave = { id: 'leave_ub_2026-11-05', type: 'leave', userId: 'ub', date: '2026-11-05' };
  const srv = await startPreview({ seed: { h_config: [{ id: '_sync', entries: 1, dayoff: 5 }], h_dayoff: [leave] } });
  const device = (role = 'principal') => {
    const toasts = [];
    const app = loadFunctions(['fetchDayoff', 'addLeave', 'addClosed', 'removeDayoff', 'pollData', 'loadLocal', 'saveLocal'], {
      fetch: (u, o) => fetch(String(u).replace(/^https:\/\/[^/]+/, srv.base), o), localStorage: memoryStorage(), console: quiet,
      localSyncMeta: { entries: 1, notices: 0, homediary: 0, users: 0, loginOrder: 0, dayoff: 0 },
      dayoff: [], entries: [], users: [], notices: [], homeDiaryEntries: [], loginOrder: null, knownNoticeIds: null, currentView: 'entries',
      currentUser: { id: 'u1', name: '園長', role }, showToast: m => toasts.push(m), renderStatusView: noop });
    return { app, toasts, ids: () => app.ctx.dayoff.map(o => o.id) };
  };
  const stored = () => [...(srv.db.h_dayoff?.keys() || [])];
  const a = device(), b = device(), teacher = device('senior');
  await test('同期でお休みを取り込む', async () => { await a.app.pollData(); await b.app.pollData(); eq([a.ids(), b.ids()], [[leave.id], [leave.id]]); });
  await test('同じお休みを2回加えても1件', async () => {
    eq([await a.app.addLeave('ua', '2026-11-12'), await a.app.addLeave('ua', '2026-11-12')], [true, true]);
    eq(a.ids().sort(), ['leave_ua_2026-11-12', leave.id]); eq(stored().sort(), a.ids().sort());
  });
  await test('休園日を登録できる', async () => {
    assert.equal(await a.app.addClosed('2026-12-24', '2027-01-06', ''), true);
    const c = a.app.ctx.dayoff.find(o => o.type === 'closed');
    eq([c.from, c.to, c.label], ['2026-12-24', '2027-01-06', '休園日']);
    assert.equal(await a.app.removeDayoff(c.id), true);
  });
  await test('逆の期間や空の日付は保存しない', async () => {
    const n = stored().length;
    eq([await a.app.addClosed('2026-12-24', '2026-12-01', 'x'), await a.app.addClosed('', '2026-12-01', 'x')], [false, false]);
    assert.equal(stored().length, n);
  });
  await test('職員はお休みを変更できない', async () => {
    const n = stored().length;
    eq([await teacher.app.addLeave('ua', '2026-11-13'), await teacher.app.addClosed('2026-12-01', '2026-12-01', ''), await teacher.app.removeDayoff(leave.id)], [false, false, false]);
    assert.equal(stored().length, n);
  });
  await test('保存に失敗したら手元も変えず知らせる', async () => {
    srv.setFail(true); const before = a.ids();
    assert.equal(await a.app.addLeave('ua', '2026-11-20'), false);
    eq(a.ids(), before); assert.match(a.toasts.at(-1), /⚠️/); srv.setFail(false);
  });
  await test('最後の1件の取消も他の端末に伝わる', async () => {
    for (const id of a.ids()) await a.app.removeDayoff(id);
    await b.app.pollData(); eq(b.ids(), []);
  });
  await test('お休みを取得できない時は前回の内容を保ち、次回やり直す', async () => {
    await a.app.addLeave('ua', '2026-11-12'); await b.app.pollData(); await a.app.addLeave('ua', '2026-11-13');
    const at = b.app.ctx.localSyncMeta.dayoff, real = b.app.ctx.fetch;
    b.app.ctx.fetch = (u, o) => String(u).includes('/h_dayoff') ? Promise.resolve(new Response('{}', { status: 503 })) : real(u, o);
    await b.app.pollData(); eq([b.ids(), b.app.ctx.localSyncMeta.dayoff], [['leave_ua_2026-11-12'], at]);
    b.app.ctx.fetch = real; await b.app.pollData(); assert.equal(b.ids().length, 2);
  });
  await test('端末に保存し、次の起動で読み込む', () => {
    b.app.saveLocal(); const c = device(); c.app.ctx.localStorage._store.ls_dayoff = b.app.ctx.localStorage._store.ls_dayoff;
    c.app.loadLocal(); assert.equal(c.ids().length, 2);
  });
  await srv.close();
}

// ===== バックアップ =====
{
  const srv = await startPreview({ seed: {} }), noop = () => {};
  const { importJSON, exportJSON, ctx } = loadFunctions(['importJSON', 'exportJSON'], {
    fetch: (u, o) => fetch(String(u).replace(/^https:\/\/[^/]+/, srv.base), o), currentUser: { role: 'principal' }, localStorage: memoryStorage(),
    entries: [], users: [], notices: [], dayoff: [{ id: 'keep' }], localSyncMeta: {}, showToast: noop, renderYearTree: noop, renderLoginUsers: noop,
    FileReader: class { readAsText(t){ this.done = this.onload({ target: { result: t } }); ctx.last = this.done; } },
    URL: { createObjectURL: b => { ctx.blob = b; return ''; } }, document: { createElement: () => ({ click: noop }) } });
  await test('書き出しにお休みを含める', async () => { exportJSON(); eq(JSON.parse(await ctx.blob.text()).dayoff, [{ id: 'keep' }]); });
  await test('お休みのない以前のバックアップなら今のお休みを保つ', async () => {
    importJSON({ target: { files: ['{"entries":[]}'] } }); await ctx.last; eq(ctx.dayoff, [{ id: 'keep' }]);
  });
  await test('お休み入りのバックアップを読み込める', async () => {
    importJSON({ target: { files: ['{"dayoff":[{"id":"leave_x","type":"leave"}]}'] } }); await ctx.last;
    eq(ctx.dayoff.map(o => o.id), ['leave_x']); assert.ok(srv.db.h_dayoff.has('leave_x'));
  });
  await srv.close();
}
finish();
