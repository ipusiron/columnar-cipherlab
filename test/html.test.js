import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { initLab, loadLabCipher } from '../js/lab.js';

const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const html = read('index.html');
const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]));

test('CSP は meta で設定し、インラインと eval を許さない', () => {
  const m = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
  assert.ok(m, 'CSP の meta がない');
  const csp = m[1];
  for (const d of ["default-src 'self'", "script-src 'self'", "style-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'none'"]) {
    assert.ok(csp.includes(d), d);
  }
  assert.ok(!csp.includes('unsafe-inline'), 'unsafe-inline');
  assert.ok(!csp.includes('unsafe-eval'), 'unsafe-eval');
  // frame-ancestors は meta では効かないので書かない
  assert.ok(!csp.includes('frame-ancestors'));
  assert.match(html, /<meta name="referrer" content="no-referrer">/);
});

test('インラインのスクリプト・スタイル・イベント属性がない', () => {
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/.test(html), 'src のない script');
  assert.ok(!/<style[\s>]/.test(html), 'style 要素');
  assert.ok(!/\sstyle="/.test(html), 'style 属性');
  assert.ok(!/\son[a-z]+="/i.test(html), 'イベント属性');
  assert.match(html, /<script type="module" src="js\/main\.js"><\/script>/);
  assert.match(html, /<noscript>/);
});

test('新しいタブで開くリンクは rel="noopener noreferrer"', () => {
  const links = [...html.matchAll(/<a\s[^>]*target="_blank"[^>]*>/g)].map(m => m[0]);
  assert.ok(links.length >= 1);
  for (const a of links) assert.match(a, /rel="noopener noreferrer"/, a);
});

test('ボタンはすべて type を持つ', () => {
  for (const b of html.matchAll(/<button\b[^>]*>/g)) assert.match(b[0], /\stype="button"/, b[0]);
});

test('スクリプトが参照する id は index.html にある', () => {
  const jsFiles = readdirSync(new URL('../js/', import.meta.url)).filter(f => f.endsWith('.js'));
  let count = 0;
  for (const f of jsFiles) {
    const src = read(`js/${f}`);
    for (const m of src.matchAll(/(?:getElementById|\$)\('([\w-]+)'\)/g)) {
      assert.ok(ids.has(m[1]), `${f}: ${m[1]}`);
      count++;
    }
  }
  assert.ok(count >= 60, `参照の件数 ${count}`);
});

test('ラベルの for とタブの aria-controls の行き先がある', () => {
  for (const m of html.matchAll(/<label[^>]*\sfor="([^"]+)"/g)) assert.ok(ids.has(m[1]), m[1]);
  const tabs = [...html.matchAll(/role="tab"[^>]*aria-controls="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(tabs, ['tab-enc', 'tab-dec', 'tab-double', 'tab-lab', 'tab-study']);
  for (const id of tabs) assert.ok(ids.has(id), id);
  assert.equal([...html.matchAll(/role="tabpanel"/g)].length, tabs.length);
  assert.match(html, /id="help-modal"[^>]*role="dialog"[^>]*aria-modal="true"/);
});

test('ビューポートと file:// の案内', () => {
  assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1.0" \/>/);
  assert.ok(!/user-scalable=no|maximum-scale=1/.test(html));
  assert.ok(ids.has('file-notice'));
  assert.match(read('js/file-check.js'), /protocol !== 'file:'/);
  // 案内は起動に失敗したときだけ出す（Firefox は file:// でも起動する）
  assert.match(read('js/file-check.js'), /getAttribute\('data-ready'\) === 'true'/);
  assert.match(read('js/main.js'), /dataset\.ready = 'true'/);
});

test('解読ラボから Frequency Analyzer（Day009）へは「#」より後ろで渡す（サーバーへ送られない）', () => {
  const lab = read('js/lab.js');
  assert.ok(lab.includes('href: `${FREQUENCY_ANALYZER}#text=${encodeURIComponent(c)}`'));
  assert.ok(!lab.includes('?text='));
});

// ラボの入力・ボタンを動かし、実際の画面と同じイベントの順で調べる
function labScreen(t, Worker) {
  const elements = new Map();
  const node = () => ({
    value: '', dataset: {}, events: {}, classList: { add() {}, remove() {}, toggle() {} },
    appendChild() {}, append() {}, replaceChildren() {}, setAttribute() {}, scrollIntoView() {}, querySelectorAll: () => [],
    addEventListener(type, fn) { this.events[type] = fn; },
    dispatchEvent(e) { this.events[e.type]?.(e); },
    click() { this.events.click?.(); },
  });
  const get = id => {
    if (!elements.has(id)) elements.set(id, node());
    return elements.get(id);
  };
  for (const key of ['document', 'Worker']) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old);
      else delete globalThis[key];
    });
  }
  globalThis.document = { getElementById: get, createElement: node, querySelector: get };
  globalThis.Worker = Worker;
  initLab();
  return get;
}

test('空白と改行を含む共有問題を開き、作業台から復号に渡すときも空白を残す', t => {
  const get = labScreen(t);
  const text = 'AB CD\nEFG';
  loadLabCipher(text, false);
  assert.equal(get('lab-ignore-space').checked, false);
  get('lab-bench-send').click();
  assert.equal(get('dec-cipher').value, text);
  assert.equal(get('dec-ignore-space').checked, false);
  loadLabCipher('ABCDEF', false);
  assert.equal(get('lab-ignore-space').checked, true);
});

test('実行条件の変更で中止し、その後に届いた古い通知は次の実行に反映しない', t => {
  const workers = [];
  const get = labScreen(t, class {
    postMessage() { workers.push(this); }
    terminate() { this.stopped = true; }
  });
  loadLabCipher('ABCDEF', false);
  const run = get('lab-run');
  run.click();
  get('lab-crib').value = 'ABC';
  get('lab-crib').dispatchEvent(new Event('input'));
  assert.ok(workers[0].stopped);
  assert.equal(run.disabled, false);
  run.click();
  const done = { data: { type: 'done', tried: 1, results: [] } };
  workers[0].onmessage(done);
  workers[0].onerror();
  assert.ok(!workers[1].stopped);
  assert.equal(run.disabled, true);
  workers[1].onmessage(done);
  assert.equal(get('lab-progress').dataset.msgKey, 'lab.none');
  get('lab-min').value = '3';
  get('lab-min').dispatchEvent(new Event('change'));
  assert.equal(get('lab-progress').dataset.msgKey, 'info.stale');
});

test('Worker が使えなくても中止前のタイマーで再実行の進捗を上書きしない', t => {
  const get = labScreen(t);
  const ticks = [];
  t.mock.method(globalThis, 'setTimeout', fn => ticks.push(fn));
  loadLabCipher('ABCDE', false);
  get('lab-run').click();
  get('lab-cancel').click();
  get('lab-run').click();
  ticks.shift()();
  assert.equal(get('lab-progress').dataset.msgKey, 'lab.starting');
  assert.equal(ticks.length, 1);
  ticks.shift()();
  assert.equal(get('lab-progress').dataset.msgKey, 'lab.progress');
});
