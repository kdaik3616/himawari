# 確認の分離・記入状況・スリム化 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 園長・副園長の確認を別々に扱い、日誌の記入状況を職員はカレンダー・管理者は一覧で見られるようにし、不要なコードを取り除く。

**Architecture:** アプリ本体は今までどおり `index.html` 1ファイル。判定処理は画面に触れない関数として書き、テストは `index.html` から実物の関数を取り出して実行する。画面確認は、本番に接続できない試験用サーバー（偽の Firestore 付き）で行う。

**Tech Stack:** 素の HTML/CSS/JavaScript、Firestore REST API、Node.js（テストのみ。追加パッケージなし）

**Spec:** `docs/superpowers/specs/2026-12-27-diary-status-and-confirm-design.md`
**画面見本:** `docs/mockups/2026-12-27-画面見本.html`（配色・並び・文言の基準）

## Global Constraints

- 本番のデータベースには読み書きしない。画面確認は必ず Task 1 の試験用サーバーで行う。
- 日誌のデータ形式は変えない。過去の確認記録はそのまま使う。
- 1ファイル構成は変えない。npm パッケージは追加しない。
- 管理者に下書きの中身を見せない。職員に他の先生の状況を見せない。
- 記号は ○（提出済み）△（下書き）×（未記入）休（お休み）。優先順位は ○・△ ＞ 休 ＞ ×。
- 作業は `feature/diary-status-confirm` ブランチで行う。`.claude/settings.local.json` と `cors.json` はコミットしない。
- push・デプロイはしない（別途承認後）。
- 行番号はコミット `c46bf8f` 時点のもの。ずれたら関数名で探す。
- 画面に出す氏名・名称は `esc()` を通す。`onclick` に氏名を埋め込まず、`data-*` に ID と日付を入れる。

## Review Focus

1. 入力途中の文章がある時に × を押す → 確認なしに消えない（Task 6）
2. お休み情報の取得に失敗する → 前回の内容を保ち、全員が × にならない（Task 5）
3. 同じ日に下書きと提出済みが両方ある → ○ になる（Task 4）
4. 休園日の開始と終了が逆、または月をまたぐ → 逆は登録を断り、月またぎは両方の月に効く（Task 4・7）
5. 保存中に通信が切れる → 入力欄の文章が残り、もう一度提出できる（Task 3）

## ファイル構成

| ファイル | 役割 |
|---|---|
| `index.html` | アプリ本体（変更） |
| `tests/helpers/app.mjs` | `index.html` から関数を取り出す（新規） |
| `tests/preview-server.mjs` | 偽の Firestore 付き試験用サーバー（新規） |
| `tests/test.mjs` | 既存テスト。写しの関数を実物に置換（変更） |
| `tests/confirm.test.mjs` `tests/status.test.mjs` `tests/static.test.mjs` | 新しいテスト（新規） |
| `.claude/launch.json` | 試験用サーバーの起動設定（新規） |
| `service-worker.js` `firebase.json` | キャッシュ名、公開対象外の追加（変更） |

---

### Task 1: 安全に確かめる土台

**Files:** Create `tests/helpers/app.mjs`, `tests/preview-server.mjs`, `.claude/launch.json` ／ Modify `tests/test.mjs:33-210,470-492`

**Interfaces (Produces):**
- `loadFunctions(names: string[], globals?: object): object` — `index.html` の最上位の `function` / `async function` / `const` を名前で取り出し、`node:vm` で実行して返す。`globals` は `entries` などの代わりになり、返り値の `ctx` で読み書きできる。名前が見つからなければ例外。
- `startPreview({port=0, seed?}): Promise<{url, db, setFail(bool), close()}>` — `db` は `{collection: Map<id, fields>}`。

- [ ] **Step 1:** ブランチ `feature/diary-status-confirm` を作り、設計書・見本・この計画をコミットする。
- [ ] **Step 2:** `loadFunctions` を実装する。関数の終わりは、文字列・テンプレート・コメント・正規表現を考慮した括弧の対応で判定する（`showView` は行頭 `}` を途中に含むため、行頭判定は使わない）。
- [ ] **Step 3:** `tests/test.mjs` のセクション1〜4の写しの関数を `loadFunctions` に置き換える。`getOrderedUsers` の試験は実物の引数なし・状態参照の形に合わせる。セクション9は Task 2 で置き換えるため削除する。
- [ ] **Step 4:** 次のテストを加え、`node tests/test.mjs` が全件合格することを確認する。
```js
test('isAdmin: 顧問も管理者', () => assert.ok(isAdmin({role:'advisor'})));
test('canViewEntry: 他人の下書きは園長にも見せない', () =>
  assert.equal(canViewEntry({role:'principal',name:'園長'},{staff:'先生A',isDraft:true}), false));
```
- [ ] **Step 5:** `preview-server.mjs` を実装する。
  - 配信時に `https://firestore.googleapis.com` と `https://identitytoolkit.googleapis.com` を空文字へ置換する。どちらかが見つからなければ起動を中止する。
  - 応答ヘッダー `Content-Security-Policy: connect-src 'self'` を付け、本番への通信をブラウザ側でも止める。`/service-worker.js` は 404 を返す。
  - 対応: 匿名認証、一覧、1件取得（`updateTime` 付き）、PATCH（`updateMask.fieldPaths`、`currentDocument.updateTime`、`currentDocument.exists`）、DELETE。条件不一致は 400 `FAILED_PRECONDITION`。`setFail(true)` または `/__fail?on=1` の間、書き込みは 503。
  - 初期データは架空の「園長」「副園長」「顧問」「先生A〜E」（A〜C は `homeroom:true`）と、2026年11・12月の日誌・下書き・確認・コメント。PIN は試験用の値を初期データに書く。
- [ ] **Step 6:** `.claude/launch.json` に名前 `himawari-preview`、`node tests/preview-server.mjs`、ポート 5178 を登録して起動し、園長と先生A でログインできること、通信先が localhost だけであることを確認する。CDN の読み込みは除く。
- [ ] **Step 7:** Commit `test: 実物の関数を試すテストと試験用サーバーを追加`

### Task 2: サーバー保存の土台と確認の保存

**Files:** Modify `index.html:2052-2194,2444-2451,3399-3430,3490-3508,4377-4425` ／ Create `tests/confirm.test.mjs`

**Interfaces (Produces):**
- `fsUpdateFields(coll, docId, fields): Promise<void>` — 複数項目の部分更新。失敗時は例外。
- `fsUpdateField(coll, docId, fieldName, value)` — 形は同じ。`fsUpdateFields` を呼ぶ。
- `fsUpdateLatest(coll, docId, fieldName, fn): Promise<value>` — 最新を取得し `fn(現在値)` を `currentDocument.updateTime` 付きで保存。`FAILED_PRECONDITION` は取得からやり直し、最大3回。取得失敗は例外で、書き込まない。
- `applyConfirmation(confs, user, add: boolean, nowIso): Array` — 自分の分だけを加除。同じ人を二重に加えない。
- `touchSync(field): Promise<void>` — 下記 Step 4。

- [ ] **Step 1:** 試験用サーバーに対する失敗するテストを書く（`fetch` は試験用 URL に向ける）。
```js
await testAsync('ほぼ同時の確認が両方残る', async () => {
  await Promise.all([
    app.fsUpdateLatest('h_entries','1','confirmations', c=>app.applyConfirmation(c,principal,true,T)),
    app.fsUpdateLatest('h_entries','1','confirmations', c=>app.applyConfirmation(c,vice,true,T))]);
  assert.deepEqual(ids(db,'1').sort(), ['u1','u2']);
});
await testAsync('取消は自分の分だけ', async () => { /* 上の続き: principal を add=false */
  assert.deepEqual(ids(db,'1'), ['u2']); });
await testAsync('書き込み拒否は例外になる', async () => {
  srv.setFail(true); await assert.rejects(app.fsUpdateField('h_entries','1','comments',[])); });
```
- [ ] **Step 2:** `node tests/confirm.test.mjs` が「関数が見つからない」で失敗することを確認する。
- [ ] **Step 3:** 上の関数を実装する。`fsDelete` も応答が失敗なら例外にする。学年のドラッグ変更など、既存の呼び出し元が例外を受けて通知することを確認する。
- [ ] **Step 4:** `touchSync` を直す。`_sync` を読み、サーバーの値が手元の `localSyncMeta[field]` より新しければ手元の値は進めない（次の同期で他端末の変更を取り込む）。書く値は `Math.max(Date.now(), サーバー値+1)`。読めなかった時も手元の値は進めない。テスト名「他端末の未取得の変更を飛ばさない」。
- [ ] **Step 5:** `pollData` で、`needEntries` なのに取得結果が空だった時は `localSyncMeta.entries` を進めない。
- [ ] **Step 6:** `confirmEntry` と `addComment` を `fsUpdateLatest` に替える。押した時点の表示から追加・取消を決め、保存後に戻り値を手元へ反映する。失敗時はコメント欄の文章を戻す。
- [ ] **Step 7:** テスト合格を確認し、Commit `fix: 同時確認で片方が消える問題と保存失敗の見逃しを修正`

### Task 3: 日誌の保存と日付

**Files:** Modify `index.html:3019-3023,3046-3106,4120,5043-5048` ／ Test `tests/confirm.test.mjs`

**Interfaces (Produces):** `localDateStr(d = new Date()): string` — 端末の時刻での `YYYY-MM-DD`。

- [ ] **Step 1:** 失敗するテストを書く。子プロセスを `TZ=Asia/Tokyo` で実行する。
```js
assert.equal(localDateStr(new Date('2026-11-05T08:30:00+09:00')), '2026-11-05');
assert.equal(localDateStr(new Date(2026,10,1)), '2026-11-01');
```
- [ ] **Step 2:** 実装し、`toISOString().split('T')[0]` の4か所（3021・4120・5047・5048）を置き換える。
- [ ] **Step 3:** `saveEntry` の失敗するテストを書く（入力欄は簡単な代用品）。
  - 「再編集しても、サーバーにだけある確認・コメント・既読が残る」
  - 「保存失敗時は入力欄が消えず、`提出しました` を表示しない」
- [ ] **Step 4:** `saveEntry` を直す。
  - 新規は `fsSet`、既存は `fsUpdateFields` で `confirmations`・`comments`・`commentReadBy` を除いて保存する。手元は `{...existing, ...entry}`。
  - サーバー保存を待ってから成功表示・入力欄の消去・`touchSync` を行う。
  - 失敗時の文言: `⚠️ サーバーに保存できませんでした。通信を確認して、もう一度お試しください`
  - 保存中は提出・下書きボタンを押せなくする。
- [ ] **Step 5:** テスト合格を確認し、Commit `fix: 日誌の保存失敗と日付ずれを修正`

### Task 4: 確認表示の分離と記入状況の判定

**Files:** Modify `index.html:1753-1757,3160-3168,3230-3233,3308-3397,4243-4366` ／ Create `tests/status.test.mjs`

**Interfaces (Produces):**
- `confirmState(entry, users): {principal, vice_principal, advisor, complete}` — 各値は確認1件か `null`。役職は `c.role`、なければ `users` から補う。`complete` は園長と副園長の両方。
- `matchesConfirmFilter(entry, users, value): boolean` — `''|'no_principal'|'no_vice'|'both'|'none'`。値がある時、下書きは対象外。`none` は園長・副園長とも未確認。
- `confirmPillsHtml(entry): string`
- `jpHolidays(year): Map<string,string>` — 日付→名称
- `offInfo(date, userId, dayoff): null | {kind:'weekend'|'holiday'|'closed'|'leave', label, id?}`
- `buildStatusIndex(entries): Map<staff, {start, days: Map<date,{kind:'done'|'draft', id}>}>`
- `dayStatus(date, user, index, dayoff, today): {kind:'done'|'draft'|'off'|'missing'|'', id?, off?}`
- `statusTargets(users, homeroomOnly): User[]` — 園長・顧問・副園長を除く
- `closedCandidates(month, targets, index, dayoff, today): string[]` — 過去の書くべき日のうち、記入開始済みで個人の休でない対象者が1人以上いて、対象者の記録（下書き含む）が1件もない日

- [ ] **Step 1:** 失敗するテストを書く。主な確認内容:
```js
// 確認
assert.equal(confirmState({confirmations:[{userId:'u1',role:'principal'}]},[]).complete, false);
assert.equal(confirmState({confirmations:[{userId:'u2'}]},[{id:'u2',role:'vice_principal'}]).vice_principal.userId, 'u2');
assert.ok(matchesConfirmFilter(onlyPrincipal, [], 'no_vice'));
assert.ok(!matchesConfirmFilter(onlyPrincipal, [], 'none'));
// 祝日: 2026-05-06 振替, 2026-09-22 国民の休日, 2026-09-23 秋分, 2026-11-23, 2027-03-22 振替
for (const d of ['2026-05-06','2026-09-22','2026-09-23','2026-11-23']) assert.ok(jpHolidays(2026).has(d));
assert.ok(jpHolidays(2027).has('2027-03-22'));
assert.ok(!jpHolidays(2026).has('2026-11-24'));
// 判定（today='2026-11-27'、最初の記録は 11-02）
//  11-12 記録なし→missing / 11-06 下書き→draft / 同日に下書きと提出済み→done
//  11-14(土) 記録あり→done、なし→off / 個人の休→off / 休園日→off
//  11-27・11-30→'' / 10-30（開始前）→'' / 記録0件の先生は全平日 ''
//  休園日 2026-12-24〜2027-01-06 は両方の月で off
// 候補: 全員未記入の 11-24 だけが返る。対象者全員が個人の休の日は返らない
```
- [ ] **Step 2:** 失敗を確認し、実装して合格させる。春分日は `floor(20.8431+0.242194*(y-1980)-floor((y-1980)/4))`、秋分日は同式の定数 `23.2488`。対象年は 1980〜2099。
- [ ] **Step 3:** カード・テーブル・横並びに `confirmPillsHtml` を使う。
  - 表示は `園長 ✓ 11/6`／`園長 未確認`、`副園長 …`。顧問は確認がある時だけ `顧問 ✓ 11/6`。
  - 3表示とも、管理者自身が未確認なら `✔ 園長として確認`、確認済みなら `✓ 園長確認済み`（押すと取消）を出す。役職名は本人のもの。
  - `complete` なら緑、それ以外はオレンジ。下書きには出さない。
- [ ] **Step 4:** 絞り込みの選択肢を `全て／園長が未確認／副園長が未確認／両方確認済み／どちらも未確認` に替え、0件時の条件表示も合わせる。
- [ ] **Step 5:** 試験用サーバーで、別々のタブから園長と副園長が確認し、3表示・取消・絞り込みを確かめる。先に片方が確認しても、もう片方のボタンが残ること。
- [ ] **Step 6:** Commit `feat: 園長と副園長の確認を別々に表示`

### Task 5: お休みデータの保存と同期

**Files:** Modify `index.html:1956-1963,2281-2345,2379-2406,4115-4152,4377-4493` ／ Test `tests/status.test.mjs`

**Interfaces (Produces):**
- 状態 `let dayoff = []`、定数 `COLL_DAYOFF = 'h_dayoff'`
- `fetchDayoff(): Promise<Array|null>` — 失敗は `null`、0件は `[]`
- `addLeave(userId, date)`、`addClosed(from, to, label)`、`removeDayoff(id)`: `Promise<boolean>` — 管理者以外は `false`。サーバー保存後に手元へ反映し、`touchSync('dayoff')`。失敗は通知して `false`。
- 形: `{id:'closed_<時刻>', type:'closed', from, to, label}`／`{id:'leave_<userId>_<date>', type:'leave', userId, date}`

- [ ] **Step 1:** 失敗するテストを書く: 追加・取消がサーバーに反映される／同じ休を2回加えても1件／`from > to` は `false` で保存しない／取得失敗時に `dayoff` が変わらない／最後の1件の取消が他端末に反映され `[]` になる／職員は変更できない。
- [ ] **Step 2:** 実装する。`fsGetAll(coll, {strict:true})` は途中でも失敗したら例外にする。引数なしの動きは変えない。
- [ ] **Step 3:** `localSyncMeta` と `pollData` に `dayoff` を加える。`null` の時は同期時刻を進めない。`saveLocal`／`loadLocal` は `ls_dayoff` を使い、`ls_dayoff` がない端末では `localSyncMeta.dayoff=0` にする。
- [ ] **Step 4:** バックアップの書き出しに `dayoff` を加える。読み込みでは、`dayoff` のない以前のファイルなら今のお休みを保つ。
- [ ] **Step 5:** テスト合格を確認し、Commit `feat: お休みデータの保存と同期を追加`

### Task 6: 職員のカレンダー

**Files:** Modify `index.html`（ナビ `1468-1510`、ビュー追加 `view-files` の後、`2653-2732,2934-3017`、CSS、`pollData` の再描画）

**Interfaces:**
- Consumes: Task 4 の判定関数、Task 5 の `dayoff`
- Produces: ビュー ID `status`、状態 `statusMonth`（`YYYY-MM`、初期値は今月）・`statusUserId`（管理者が見ている先生、通常 `null`）、`renderStatusView()`、`statusCalendarHtml(user, month, readOnly): string`、`openInputFor(date)`、`openEntryFor(staff, date)`

- [ ] **Step 1:** 失敗するテストを書く: `statusCalendarHtml` の `readOnly=true` では × が押せない要素になる／氏名 `<b>` がそのまま HTML にならない／`openInputFor` は入力中の文章があり確認を断ると、日付も文章も変えない。
- [ ] **Step 2:** PC の上部メニュー、サイドバー、スマホ下部メニューに `📅 記入状況` を加える。`_validViews` とタイトル一覧にも加える。管理者のスマホは項目が7つになるため、375px で文字が重ならないよう選択中アイコンの余白を縮める。
- [ ] **Step 3:** 見本1のとおりカレンダーを実装する。押した時の動き:
  - × と今日の空白 → `openInputFor`。文章が残っていれば `入力中の内容があります。消して別の日を開きますか？` と確認する。
  - △ → 本人の `editEntry(id)`。同じく確認する。管理者には `下書きがあります（中身は本人だけが見られます）` と出すだけ。
  - ○ → `openEntryFor`。職員名と日付で絞った記録一覧を開き、一覧から離れたらその絞り込みを解除する。
  - 休・未来・開始前 → 何もしない。祝日は `祝` と表示する。
- [ ] **Step 4:** 記録が0件の先生には、日数の代わりに `まだ記録がありません` と出す。× は並べない。
- [ ] **Step 5:** 日誌・お休みの同期後、表示中なら `renderStatusView()` を呼ぶ。スクロール位置は保つ。
- [ ] **Step 6:** 試験用サーバーで先生A として 375px と PC 幅を確認する。前月・翌月、年またぎ、× からの提出で ○ に変わること、他の先生の情報が画面に出ないこと。
- [ ] **Step 7:** Commit `feat: 職員用の記入状況カレンダーを追加`

### Task 7: 管理者の一覧とお休みの登録

**Files:** Modify `index.html`（`renderStatusView`、休園日の登録画面、CSS）

**Interfaces:**
- Consumes: `statusCalendarHtml`、`addLeave`、`addClosed`、`removeDayoff`、`closedCandidates`、`getOrderedUsers`
- Produces: `statusTableHtml(month, homeroomOnly): string`

- [ ] **Step 1:** 失敗するテストを書く: 園長・顧問・副園長の行がない／担任のみで A〜C だけ／未記入日数が × の数と一致／0件の先生は `記録なし`／管理者以外では空文字を返す。
- [ ] **Step 2:** 見本2のとおり一覧を実装する。先生名の列は横スクロールしても固定、未記入日数は右端。並びは `getOrderedUsers()`。
- [ ] **Step 3:** 動き: × → `addLeave`、個人の休 → `removeDayoff`、○ → `openEntryFor`、△ → 案内のみ、先生名 → 閲覧のみのカレンダーと `◀ 一覧へ戻る`。処理中の再押下は無視する。
- [ ] **Step 4:** 休園日の登録画面を作る。開始日・終了日・名称（空なら `休園日`）と、登録済みの一覧・削除ボタン。逆の期間は `⚠️ 期間の指定が逆です`。削除前に確認する。
- [ ] **Step 5:** `closedCandidates` の候補を表の上に出し、`休園日にする` で1日分を登録する。候補の判定は「担任のみ」の表示中でも全対象者で行う。
- [ ] **Step 6:** 試験用サーバーで PC 幅と 375px を確認する。別タブの先生のカレンダーに、登録した休が次の同期で出ること。
- [ ] **Step 7:** Commit `feat: 管理者用の記入状況一覧とお休み登録を追加`

### Task 8: スリム化

**Files:** Modify `index.html` ／ Create `tests/static.test.mjs`

- [ ] **Step 1:** 失敗するテストを書く: (a) `onclick`・`onchange` などから呼ぶ関数がすべて定義されている、(b) 定義だけで使われていない最上位の関数・変数がない、(c) `html2pdf` を含まない。変更前に (b)(c) が失敗することを確認する。
- [ ] **Step 2:** 削除する。
  - 関数・変数: `saveStorage` `initDefaultUsers` `getWeek` `moveUserOrder` `changeRole` `canPrint` `NOTICE_FULL_ACCESS` `ROLE_ORDER` `HD_TIMES`
  - 旧年度パネル: `toggleYearPanel` `closeYearPanel` `renderYearPanelTree` `toggleYearInPanel` `selectFilterMobile` `yearPanelOpen`、`#year-panel` の HTML と CSS。`bnavTap` は `showView(id)` だけにする。
  - `renderEntriesWeekly` の `headerCells` `dataCells` `confirmLabel` `confirmCells` `dayColumns`
  - html2pdf の読み込みと `_savePDF` 内の存在確認
- [ ] **Step 3:** CSS を削除する: `login-logo-icon` `sort-order-btn` `app-header-flower` `app-title` `app-title-sub` `sidebar-top` `sidebar-flower` `staff-chips` `staff-chip` `chip-del` `add-row` `user-table` `notice-meta` `notice-range` `hdp-snack` `hd-headcount-row`。複数指定の行では該当部分だけを外す。`avatar-*` `role-*` `selected-early/late/main` は実行時に使うため残す。
- [ ] **Step 4:** Excel を直す。`buildExcelData` の氏名は `userName` を優先し、役職表に `vice_principal:'副園長'` `advisor:'顧問'` `part_time:'アルバイト'` を加える。テスト: 確認者欄が `園長(` で始まり `[object Object]` を含まない／コメント欄に投稿者名が出る／副園長の役職が `副園長`。
- [ ] **Step 5:** 全テストを実行する。試験用サーバーで、変更前（`c46bf8f`）と変更後の主要画面・PDF・印刷・Excel を見比べ、意図した違いだけであることを確認する。
- [ ] **Step 6:** `index.html` の行数・容量の変更前後を記録し、Commit `refactor: 未使用コードと不要なライブラリを削除`

### Task 9: 仕上げの確認

**Files:** Modify `service-worker.js:2`, `firebase.json`

- [ ] **Step 1:** `CACHE_NAME` を `himawari-20261227-001` にする（公開日が変わればその日付）。`firebase.json` の `ignore` に `docs/**` と `tests/**` を加える。
- [ ] **Step 2:** `node tests/test.mjs`、`confirm`、`status`、`static` の4本がすべて終了コード0であること。
- [ ] **Step 3:** 試験用サーバーで通しで確認する。園長・副園長・顧問・担任・担任以外 × PC と 375px。ログイン、入力、下書き、提出、編集、確認、取消、コメント、削除と復元、お知らせ、ホーム日誌、記入状況、PDF、印刷、Excel、バックアップの書き出しと読み込み。ブラウザのエラーが0件であること。
- [ ] **Step 4:** 設計書の「失敗とみなす状態」を1つずつ確かめ、結果を報告する。
- [ ] **Step 5:** Commit `chore: 公開準備`。push とデプロイの前に承認をもらう。
