import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';

const src = fileURLToPath(new URL('../src/', import.meta.url));
const read = name => readFileSync(src + name, 'utf8');
const css = read('style.css');
const windowsStack = "Consolas, 'Courier New', monospace";
const otherStack = '"Source Code Pro", "JetBrains Mono", "Noto Sans Mono CJK SC", ui-monospace, monospace';
const results = [], errors = [];
const check = (label, value) => results.push([!!value, label]);
const normalize = value => String(value).replace(/"/g, "'").replace(/\s+/g, ' ').replace(/\s*,\s*/g, ', ').trim();

function fixture(userAgent) {
  const vc = new VirtualConsole(); vc.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
    runScripts: 'dangerously', pretendToBeVisual: true, url: 'http://localhost/', virtualConsole: vc,
  });
  const w = dom.window, d = w.document;
  Object.defineProperty(w.navigator, 'userAgent', { value: userAgent, configurable: true });
  const style = d.createElement('style'); style.textContent = css; d.head.appendChild(style);
  w.__TAURI__ = {
    core: { invoke: async () => null },
    event: { listen: async () => () => {} },
  };
  for (const file of ['core.js', 'titlebar.js', 'term.js', 'settings.js']) w.eval(read(file));
  return { dom, w, d };
}

const win = fixture('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36');
const winTerm = win.w.WT.term;
const winUiToken = normalize(win.w.getComputedStyle(win.d.documentElement).getPropertyValue('--font-mono'));
check('Windows platform enables the Windows monospace token', win.w.WT.isWindows() && win.d.documentElement.classList.contains('is-win'));
check('Windows UI monospace is Consolas, Courier New, generic monospace', winUiToken === windowsStack);
check('Windows terminal default matches the requested stack exactly', normalize(winTerm.fontStack()) === windowsStack);
win.w.WT.s.fontFamily = 'Consolas';
check('Windows Consolas setting reuses the default stack without duplication', normalize(winTerm.fontStack()) === windowsStack);
win.w.WT.s.fontFamily = 'Menlo';
check('Explicit terminal font still takes precedence on Windows', normalize(winTerm.fontStack()) === `Menlo, ${windowsStack}`);
check('Settings label reflects the Windows default', read('settings.js').includes("默认（Consolas / Courier New）"));

const mac = fixture('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15');
const macToken = normalize(mac.w.getComputedStyle(mac.d.documentElement).getPropertyValue('--font-mono'));
check('macOS keeps the original monospace token and terminal fallback', !mac.w.WT.isWindows() && !mac.d.documentElement.classList.contains('is-win') && macToken === normalize(otherStack) && normalize(mac.w.WT.term.fontStack()) === normalize(otherStack));
check('Non-Windows default label is unchanged', read('settings.js').includes('默认（Source Code Pro / JetBrains Mono）'));

// Older UI fixtures stub only WT.s; font defaults must still work without WT.isWindows.
const stubDom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { runScripts: 'dangerously', url: 'http://localhost/' });
const stub = stubDom.window;
Object.defineProperty(stub.navigator, 'userAgent', { value: 'Mozilla/5.0 (X11; Linux x86_64)', configurable: true });
stub.WT = { s: { fontFamily: '' } };
let stubOk = true;
try { stub.eval(read('term.js')); stub.eval(read('settings.js')); } catch (e) { errors.push(e.message); stubOk = false; }
check('Minimal WT test stubs keep non-Windows font defaults', stubOk && normalize(stub.WT.term.fontStack()) === normalize(otherStack));
check('Interactions cause no script errors', errors.length === 0);

for (const [pass, label] of results) console.log(`${pass ? 'PASS' : 'FAIL'} ${label}`);
console.log(`\n${results.filter(r => r[0]).length}/${results.length} PASS; ${errors.length} JS errors`);
win.dom.window.close(); mac.dom.window.close(); stubDom.window.close();
if (results.some(([pass]) => !pass) || errors.length) process.exitCode = 1;
