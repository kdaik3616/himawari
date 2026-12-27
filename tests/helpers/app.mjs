// index.html から実物の関数を取り出して試すための道具（写しを試さないため）
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export function readApp(){
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').replace(/\r\n/g, '\n');
  const script = [...html.matchAll(/<script>\n([\s\S]*?)<\/script>/g)].map(m => m[1]).find(s => s.includes('const FB_PROJECT'));
  if (!script) throw new Error('index.html の本体スクリプトが見つかりません');
  return { html, script };
}

function compiles(code){
  try { new Function(code); return true; } catch { return false; }
}

// 最上位の宣言を {名前: コード} で返す。構文として閉じる行までを1つの宣言とみなす
export function topLevelDeclarations(script = readApp().script){
  const lines = script.split('\n');
  const out = new Map();
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(?:async function|function|const|let)\s+([\w$]+)/);
    if (!m) continue;
    let code = '', j = i;
    for (; j < lines.length; j++) {
      code += lines[j] + '\n';
      if (/[;}]\s*(\/\/.*|\/\*.*)?$/.test(lines[j]) && compiles(code)) break;
    }
    if (j === lines.length) throw new Error('宣言の終わりが見つかりません: ' + m[1]);
    out.set(m[1], code);
    i = j;
  }
  return out;
}

// names と、それが使う宣言を取り出して実行する。globals は同名の宣言より優先され、返り値の ctx で読み書きできる
export function loadFunctions(names, globals = {}){
  const decls = topLevelDeclarations();
  const need = new Set();
  const visit = n => {
    if (need.has(n) || n in globals) return;
    need.add(n);
    for (const w of new Set(decls.get(n).match(/[\w$]+/g))) if (decls.has(w)) visit(w);
  };
  for (const n of names) {
    if (!decls.has(n)) throw new Error('関数が見つかりません: ' + n);
    visit(n);
  }
  const code = [...decls].filter(([n]) => need.has(n)).map(([, c]) => c).join('\n');
  const api = new Function('ctx', `with(ctx){\n${code}\nreturn {${names.join(',')}};\n}`)(globals);
  api.ctx = globals;
  return api;
}

export function makeRunner(){
  let passed = 0, failed = 0, seen = 0;
  const [part, parts] = (process.env.PART || '1/1').split('/').map(Number); // 例: PART=2/3 で3組のうち2組目だけ
  return {
    async test(name, fn){
      if (seen++ % parts !== part - 1) return;
      const at = Date.now();
      try { await fn(); passed++; const s = (Date.now() - at) / 1000; console.log('✅', name + (s > 3 ? `（${s.toFixed(1)}秒）` : '')); }
      catch (e) { failed++; console.error('❌', name + ':', e.message); }
    },
    finish(){
      console.log(`テスト結果: ${passed} 件成功 / ${passed + failed} 件実行`);
      if (failed) process.exitCode = 1;
    }
  };
}

export function memoryStorage(init = {}){
  const s = { ...init };
  return { getItem: k => s[k] ?? null, setItem: (k, v) => { s[k] = String(v); }, removeItem: k => { delete s[k]; }, _store: s };
}
