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

  const A = { id: 'ua', name: '先生A', role: 'senior', homeroom: true }, D = { id: 'ud', name: '先生D', role: 'junior' }, N = { id: 'un', name: '先生N', role: 'junior' };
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
  await test('アルバイトと「管理」グループは対象外、個別に「日誌あり」にした人は対象', () => {
    const roles = ['principal', 'advisor', 'vice_principal', 'head_teacher', 'asst_head', 'free', 'part_time'].map(role => ({ id: role, role }));
    eq(statusTargets(roles, false), []);
    const on = { id: 's', role: 'head_teacher', writesDiary: true }, off = { id: 'x', role: 'senior', writesDiary: false };
    const freeInClass = { id: 'f', role: 'free', grade: 'senior' }, movedPartTime = { id: 'p', role: 'part_time', grade: 'junior' };
    eq(statusTargets([on, off, freeInClass, movedPartTime], false), [on, freeInClass]);
  });
  await test('対象外の人には、過去に書いた日があっても × を付けない', () => {
    const P = { id: 'p', name: '先生A', role: 'part_time' };
    assert.equal(k('2026-11-12', { ...A, role: 'senior' }), 'missing');
    assert.equal(k('2026-11-12', P), '');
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
// ===== 職員のカレンダー =====
{
  const me = { id: 'ua', name: '先生<b>', role: 'senior' };
  const E = (id, date, isDraft = false, staff = me.name) => ({ id, staff, date, isDraft, activity: '保存済み' });
  const els = {};
  const document = { getElementById: id => els[id] ??= { value: '' } };
  let answer = false, asked = 0; const views = [];
  const app = loadFunctions(['statusCalendarHtml', 'openInputFor', 'localDateStr'], {
    currentUser: me, users: [me], entries: [E(1, '2026-11-02'), E(2, '2026-11-06', true)], dayoff: [], document,
    confirm: () => { asked++; return answer; }, showView: v => views.push(v), updateWeekday(){} });
  const cell = (html, date) => html.match(new RegExp(`<(button|div)[^>]*data-date="${date}"[^>]*>`));
  await test('カレンダーに未記入と下書きの日数が出る', () => {
    const h = app.statusCalendarHtml(me, '2026-11', false);
    assert.match(h, /未記入<strong>17<\/strong>日/); assert.match(h, /下書き<strong>1<\/strong>日/);
  });
  await test('自分の未記入の日は押せる。閲覧のみなら押せない', () => {
    assert.equal(cell(app.statusCalendarHtml(me, '2026-11', false), '2026-11-12')[1], 'button');
    assert.equal(cell(app.statusCalendarHtml(me, '2026-11', true), '2026-11-12')[1], 'div');
  });
  await test('祝日は「祝」と出る', () => assert.match(app.statusCalendarHtml(me, '2026-11', false), /data-date="2026-11-03"[^>]*>3<i>祝/));
  await test('氏名を HTML として扱わない', () => assert.ok(!app.statusCalendarHtml(me, '2026-11', true).includes('<b>')));
  await test('記録が1件もない先生には日数の代わりに案内を出す', () => {
    const h = app.statusCalendarHtml({ id: 'x', name: '新任', role: 'junior' }, '2026-11', false);
    assert.match(h, /まだ記録がありません/); assert.ok(!h.includes('×'));
  });
  await test('入力中の文章があり、確認を断ると何も変えない', () => {
    els['input-date'] = { value: '2026-11-10' }; els['input-activity'] = { value: '書きかけ' };
    app.openInputFor('2026-11-12');
    eq([els['input-date'].value, els['input-activity'].value, views.length, asked], ['2026-11-10', '書きかけ', 0, 1]);
  });
  await test('確認して進むと、入力欄を空にしてその日付を開く', () => {
    answer = true; app.openInputFor('2026-11-12');
    eq([els['input-date'].value, els['input-activity'].value, views], ['2026-11-12', '', ['input']]);
  });
  await test('保存済みと同じ内容なら確認しない', () => {
    asked = 0; els['input-date'].value = '2026-11-06'; els['input-activity'].value = '保存済み';
    app.openInputFor('2026-11-12'); assert.equal(asked, 0);
  });
  await test('同じ日付の書きかけは、消さずに入力画面を開く', () => {
    asked = 0; els['input-activity'].value = '書きかけ'; app.openInputFor('2026-11-12');
    eq([asked, els['input-activity'].value], [0, '書きかけ']);
  });
}

// ===== 管理者の一覧 =====
{
  const U = (id, name, role, homeroom) => ({ id, name, role, homeroom });
  const users = [U('u1', '園長さん', 'principal'), U('u2', '副園長さん', 'vice_principal'), U('u3', '顧問さん', 'advisor'),
    U('ua', '先生A', 'senior', true), U('ub', '先生B', 'middle', true), U('uc', '先生<i>', 'junior', true), U('ud', '先生D', 'junior'), U('un', '新任', 'junior'), U('up', 'バイト', 'part_time'), U('uh', '主任', 'head_teacher')];
  const list = [];
  for (const u of ['先生A', '先生B', '先生<i>', '先生D']) for (const d of ['02', '04', '05']) if (!(u === '先生B' && d === '04')) list.push({ id: u + d, staff: u, date: '2026-11-' + d, isDraft: u === '先生D' && d === '05' });
  const { statusTableHtml, ctx } = loadFunctions(['statusTableHtml'], { users, currentUser: users[0], entries: list, dayoff: [{ id: 'leave_ub_2026-11-06', type: 'leave', userId: 'ub', date: '2026-11-06' }], loginOrder: ['ud', 'ua'] });
  const rows = h => [...h.matchAll(/<tr data-row="(\w+)">([\s\S]*?)<\/tr>/g)].map(m => ({ id: m[1], html: m[2] }));
  const all = rows(statusTableHtml('2026-11', false));
  await test('園長・顧問・副園長の行はなく、職員の並び順に従う', () => eq(all.map(r => r.id), ['ud', 'ua', 'ub', 'uc', 'un']));
  await test('担任のみに絞れる', () => eq(rows(statusTableHtml('2026-11', true)).map(r => r.id), ['ua', 'ub', 'uc']));
  await test('右端の未記入日数が × の数と一致する', () => {
    for (const r of all.filter(r => r.id !== 'un')) { const n = r.html.split('>×<').length - 1; assert.ok(n > 0); assert.match(r.html, new RegExp('>' + n + '日</td>')); }
  });
  await test('記録のない先生は × を並べず「記録なし」', () => { const r = all.find(r => r.id === 'un'); assert.ok(!r.html.includes('×')); assert.match(r.html, /記録なし/); });
  await test('× はお休みに、個人の休みは取消に、下書きは案内だけになる', () => {
    const act = (id, d) => all.find(r => r.id === id).html.match(new RegExp(`data-act="(\\w*)"[^>]*data-date="2026-11-${d}"`))?.[1];
    eq([act('ub', '04'), act('ub', '06'), act('ud', '05'), act('ua', '02'), act('ua', '03')], ['leave', 'unleave', 'draftinfo', 'open', undefined]);
  });
  await test('氏名を HTML として扱わない', () => assert.ok(!statusTableHtml('2026-11', false).includes('<i>')));
  await test('担任のみの表示中も、休園日の候補は全員で判定する', () => {
    ctx.entries = [...list, { id: 'x', staff: '先生D', date: '2026-11-09', isDraft: false }];
    assert.ok(!statusTableHtml('2026-11', true).includes('data-act="closeday" data-date="2026-11-09"'));
    assert.ok(statusTableHtml('2026-11', true).includes('data-act="closeday" data-date="2026-11-10"'));
  });
  await test('管理者以外には何も出さない', () => { ctx.currentUser = users[3]; assert.equal(statusTableHtml('2026-11', false), ''); });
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

// ===== 日誌あり・なし =====
{
  const users = [{ id: 'u1', name: '園長', role: 'principal' }, { id: 's', name: '主任', role: 'head_teacher' }], noop = () => {}, sent = [];
  let fail = false;
  const { toggleWritesDiary, writesDiary } = loadFunctions(['toggleWritesDiary', 'writesDiary'], { users, currentUser: users[0], saveLocal: noop, renderUsersTable: noop,
    localStorage: memoryStorage(), touchSync: noop, showToast: noop, fsUpdateField: async (...a) => { if (fail) throw new Error('x'); sent.push(a.slice(1)); } });
  await test('管理者が「日誌あり」に切り替え、もう一度押すと戻る', async () => {
    await toggleWritesDiary('s'); assert.equal(writesDiary(users[1]), true);
    await toggleWritesDiary('s'); assert.equal(writesDiary(users[1]), false);
    eq(sent, [['s', 'writesDiary', true], ['s', 'writesDiary', false]]);
  });
  await test('保存に失敗したら元に戻す', async () => { fail = true; await toggleWritesDiary('s'); assert.equal(writesDiary(users[1]), false); });
}
{
  const me = { id: 's', name: '清書先生', role: 'principal', writesDiary: true };
  const { statusCalendarHtml, showsStatus } = loadFunctions(['statusCalendarHtml', 'showsStatus'], { currentUser: me, users: [me], dayoff: [], entries: [{ id: 1, staff: me.name, date: '2026-11-02' }] });
  await test('日誌を書く管理者は、自分のカレンダーから書けて一覧にも戻れる', () => {
    const h = statusCalendarHtml(me, '2026-11', false);
    assert.match(h, /data-act="write"/); assert.match(h, /data-act="back"/);
  });
  await test('記入状況のメニューは、管理者と日誌を書く人にだけ出す', () =>
    eq([me, { role: 'principal' }, { role: 'senior' }, { role: 'part_time' }, { role: 'free' }].map(showsStatus), [true, true, true, false, false]));
}
finish();
