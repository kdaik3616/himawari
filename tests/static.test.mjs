// コード全体の点検: 呼び先のない処理・使われていない宣言・Excel 出力
import { readFileSync } from 'fs';
import assert from 'assert/strict';
import { readApp, topLevelDeclarations, loadFunctions, makeRunner } from './helpers/app.mjs';

const { test, finish } = makeRunner();
const { html, script } = readApp();
const decls = topLevelDeclarations(script);

await test('画面から呼ぶ関数がすべて定義されている', () => {
  const missing = new Set();
  for (const [, code] of html.matchAll(/\son[a-z]+="([^"]+)"/g))
    for (const [, name] of code.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g))
      if (!decls.has(name) && !['if', 'confirm', 'alert', 'String'].includes(name)) missing.add(name);
  assert.deepEqual([...missing], []);
});
await test('使われていない最上位の宣言がない', () => {
  const words = html.match(/[\w$]+/g), count = new Map();
  for (const w of words) count.set(w, (count.get(w) || 0) + 1);
  assert.deepEqual([...decls.keys()].filter(n => count.get(n) < 2), []);
});
await test('使っていない html2pdf を読み込まない', () => assert.ok(!html.includes('html2pdf')));
await test('廃止した年度パネルが残っていない', () => assert.ok(!/year-panel|YearPanel|yp-close/.test(html)));

await test('記録一覧の表示はカード1種類だけ', () =>
  assert.deepEqual(html.match(/viewMode|view-mode|entry-table|multiday|tbl-select-all|cell-truncate/g), null));
await test('画面の版とキャッシュの版が同じ（開いたままの端末に更新案内を出すため）', () => {
  const sw = readFileSync(new URL('../service-worker.js', import.meta.url), 'utf8');
  assert.equal('himawari-' + script.match(/APP_VERSION = '([^']+)'/)[1], sw.match(/CACHE_NAME = '([^']+)'/)[1]);
});

await test('PIN変更の入力欄: 共通の見た目が当たり、数字キーボードが出て、数字以外は入らない', () => {
  assert.equal(html.match(/input\[type=text\],input\[type=password\],input\[type=date\]/g)?.length, 2);
  for (const id of ['pin-current', 'pin-new', 'pin-confirm']) {
    const tag = html.match(new RegExp(`<input[^>]*id="${id}"[^>]*>`))[0];
    assert.match(tag, /inputmode="numeric"/);
    assert.match(tag, /oninput="this\.value=this\.value\.replace\(\/\\D\/g,''\)"/);
  }
});

await test('見出しには必ず色の帯が付く（白い文字が白い背景に消えないように）', () =>
  assert.deepEqual(html.match(/class="section-header"[^\n]*/g), null));

await test('バックアップと Excel は管理者だけ。「更新を確認」は全員が使える', () => {
  const card = html.match(/<div class="section-card" id="backup-card" style="display:none;">[\s\S]*?id="data-stats"/)?.[0];
  assert.ok(card, 'バックアップの欄は、最初は隠しておく');
  assert.ok(!card.includes('manualCheckUpdate'));
  assert.equal(html.match(/onclick="manualCheckUpdate\(\)"/g).length, 1);
  for (const role of ['free', 'senior', 'head_teacher', 'part_time']) for (const name of ['exportJSON', 'importJSON', 'openExcelModal']) {
    const said = [];
    loadFunctions([name], { currentUser: { role }, showToast: m => said.push(m) })[name]({});
    assert.deepEqual(said, ['⚠️ 権限がありません'], role + ' ' + name);
  }
});

await test('Excel: 確認者・投稿者・役職の名前が正しく出る', () => {
  const at = '2026-11-06T03:00:00.000Z';
  const { buildExcelData } = loadFunctions(['buildExcelData'], { users: [{ name: '副園長さん', role: 'vice_principal' }] });
  const [head, row] = buildExcelData([{ date: '2026-11-05', staff: '副園長さん', confirmations: [{ userId: 'u1', userName: '園長さん', confirmedAt: at }], comments: [{ userName: '園長さん', text: '良いですね', createdAt: at }] }]);
  const cell = n => row[head.indexOf(n)];
  assert.match(cell('確認者'), /^園長さん\(/);
  assert.match(cell('コメント'), /園長さん: 良いですね/);
  assert.equal(cell('現在の担当'), '副園長');
});
await test('Excel: 退職した先生の日誌も選べて、担当は「退職など」と出る', () => {
  const list = [{ staff: '先生A', date: '2026-11-05' }, { staff: '辞めた先生', date: '2026-11-04' }, { staff: '辞めた先生', date: '2026-11-06' }, { staff: '下書きだけの人', isDraft: true }];
  const { buildExcelData, excelStaffNames } = loadFunctions(['buildExcelData', 'excelStaffNames'], { users: [{ name: '先生A', role: 'senior' }, { name: '先生B', role: 'free' }], entries: list });
  assert.deepEqual(excelStaffNames(), { current: ['先生A', '先生B'], past: ['辞めた先生'] });
  const [head, first] = buildExcelData(list.slice(0, 2));
  assert.equal(first[head.indexOf('担当者')], '辞めた先生');
  assert.equal(first[head.indexOf('現在の担当')], '退職など');
});
await test('Excel: 見出しの行は固定、ほかの行は折り返しの書式が付く', () => {
  const { excelSheetXml, excelStylesXml } = loadFunctions(['excelSheetXml', 'excelStylesXml']);
  const sheet = excelSheetXml('<sheetViews><sheetView workbookViewId="0"/></sheetViews><c r="A1" t="str"><v>a</v></c><c r="R1" t="str"/><c r="A2"><v>1</v></c><c r="B11" t="str"><v>&lt;c r="A1"</v></c>');
  assert.match(sheet, /<sheetView workbookViewId="0"><pane [^>]*topLeftCell="A2"[^>]*state="frozen"\/><\/sheetView>/);
  assert.deepEqual(sheet.match(/<c r="[A-Z]+\d+" s="\d"/g), ['<c r="A1" s="2"', '<c r="R1" s="2"', '<c r="A2" s="1"', '<c r="B11" s="1"']);
  const styles = excelStylesXml('<fonts count="1"><font/></fonts><fills count="2"><fill/><fill/></fills><borders count="1"><border/></borders><cellXfs count="1"><xf/></cellXfs>');
  for (const [tag, n] of [['fonts', 3], ['fills', 3], ['borders', 2], ['cellXfs', 3]]) assert.ok(styles.includes(`<${tag} count="${n}">`), tag);
  assert.equal(styles.match(/wrapText="1"/g).length, 2);
});
await test('PDFも印刷も、画像にする前に文字が収まるように整える', () => {
  for (const name of ['_savePDF', 'doPrint']) {
    const code = decls.get(name), fit = code.indexOf('layoutPrintPages(content)');
    assert.ok(fit > 0 && fit < code.indexOf('html2canvas(page'), name);
  }
  assert.match(html, /\.print-col-value\{font-size:calc\(6\.5pt \* var\(--fs,1\)\)/);
});
finish();
