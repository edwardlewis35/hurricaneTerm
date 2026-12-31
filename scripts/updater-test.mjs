import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const dom = new JSDOM(read('src/index.html'), { runScripts: 'outside-only' });
const w = dom.window;
const $ = selector => w.document.querySelector(selector);
const tick = () => new Promise(resolve => setImmediate(resolve));
const calls = [], messages = [], timers = new Map();
let result, download, installError, saved, timerId = 0;
const next = { version: '2.1.0', notes: '<img src=x onerror=alert(1)>\n新功能' };
const count = command => calls.filter(([name]) => name === command).length;
const check = () => $('[data-check-update]').click();
const action = () => $('[data-update-action]').click();
const status = () => $('#app-update').textContent;
const fire = async delay => {
  assert.equal(timers.size, 1);
  const [[id, timer]] = timers;
  assert.equal(timer.delay, delay);
  timers.delete(id);
  await timer.fn();
};
w.setTimeout = (fn, delay) => { timers.set(++timerId, { fn, delay }); return timerId; };
w.clearTimeout = id => timers.delete(id);
w.Date.now = () => 1800000000000;
w.__TAURI__ = {
  core: {
    Channel: class {},
    async invoke(command, args) {
      calls.push([command, args]);
      if (command === 'ui_state_load') return JSON.stringify({
        updateInfo: { latest: '99.0.0' }, lastUpdateCheck: w.Date.now(),
      });
      if (command === 'ui_state_save') saved = JSON.parse(args.value);
      if (command === 'app_update_check') {
        if (result instanceof Error) throw result;
        return result;
      }
      if (command === 'app_update_download') return download;
      if (command === 'app_update_install' && installError) throw installError;
    },
  },
  event: { listen: async () => () => {} },
};
// Run the real state loader and settings controls without starting the terminal.
const add = w.document.addEventListener.bind(w.document);
w.document.addEventListener = (name, fn, opts) => {
  if (name !== 'DOMContentLoaded') add(name, fn, opts);
};
for (const file of ['core', 'updater', 'settings', 'transfer-queue']) w.eval(read('src/' + file + '.js'));
const T = w.WT;
T.term = { THEMES: {}, tabs: {}, order: [], activeTab: () => null };
T.ui = { toast: msg => messages.push(msg) };
await T.init();
assert.equal(T.VERSION, JSON.parse(read('src-tauri/tauri.conf.json')).version);
assert.equal(T.VERSION, JSON.parse(read('package.json')).version);
assert.equal(T.s.lastUpdateCheck, 0);
assert.ok(!T.s.updateInfo);
w.Settings.mount($('#settings'));
w.Settings.open('about');
w.AppUpdater.start();
assert.equal(T.s.autoDownloadUpdates, false);
const auto = () => $('[data-toggle="autoCheckUpdates"]');
const background = () => $('[data-toggle="autoDownloadUpdates"]');
auto().click();
assert.equal(saved.autoCheckUpdates, false);
assert.equal(background().disabled, true);
assert.equal(timers.size, 0);
result = null;
check(); check(); await tick();
assert.equal(count('app_update_check'), 1);
assert.match(status(), /已是最新/);
assert.equal(timers.size, 0);
auto().click();
result = new Error('offline');
await fire(86400000);
assert.equal(messages.length, 0);
assert.match(status(), /offline/);
result = next;
await fire(3600000);
assert.equal(messages.length, 1);
assert.equal(count('app_update_download'), 0);
assert.equal($('.update-notes div').textContent, next.notes);
assert.equal($('.update-notes img'), null);
assert.doesNotMatch(JSON.stringify(saved), /updateInfo|onerror|2\.1\.0/);
console.log('PASS 更新偏好、旧标签迁移、每日检查、离线重试、重复检查和发布说明转义');

let resolve, reject;
download = new Promise((ok, fail) => { resolve = ok; reject = fail; });
action(); action();
assert.equal(count('app_update_download'), 1);
const { version, progress } = calls.at(-1)[1];
assert.equal(version, next.version);
progress.onmessage({ received: 524288, total: null });
assert.equal($('#app-update progress').hasAttribute('value'), false);
progress.onmessage({ received: 524288, total: 1048576 });
assert.equal($('#app-update progress').position, 0.5);
w.Settings.open('appearance');
const editor = $('[data-num="fontSize"]');
reject(new Error('签名无效'));
await tick();
assert.equal($('[data-num="fontSize"]'), editor);
w.Settings.open('about');
assert.match(status(), /签名无效/);
assert.equal(count('app_update_install'), 0);
assert.equal($('[data-update-action]').textContent, '下载更新');
background().click();
assert.equal(saved.autoDownloadUpdates, true);
download = new Promise(ok => { resolve = ok; });
const daily = fire(86400000);
await tick();
assert.equal(count('app_update_download'), 2);
resolve(); await daily;
assert.match(status(), /通过验证/);
assert.equal(count('app_update_install'), 0);
console.log('PASS 已知和未知长度的进度、验签失败、跨页状态、自动下载且不自动安装');

action();
assert.match(status(), /断开/);
check();
assert.equal(count('app_update_install'), 0);
w.TransferQueue.upsert({ id: 'file', status: 'paused' });
action(); action(); await tick();
assert.match(status(), /传输/);
assert.equal(count('app_update_install'), 0);
w.TransferQueue.upsert({ id: 'file', status: 'completed' });
T.term.tabs.one = { id: 'one', logging: true, logBuf: 'buffered output' };
installError = new Error('权限不足');
action(); action(); await tick();
assert.match(status(), /权限不足/);
assert.equal(calls.at(-2)[0], 'session_log_append');
assert.equal(calls.at(-1)[0], 'app_update_install');
assert.deepEqual(Object.keys(calls.at(-1)[1]), ['version']);
installError = null;
action(); action(); action(); await tick();
assert.equal(count('app_update_install'), 2);
assert.equal(count('app_update_download'), 2);
assert.match(status(), /正在安装/);
console.log('PASS 稍后安装、拦截未完成传输、日志写入、失败重试和重复安装保护');
w.close();
