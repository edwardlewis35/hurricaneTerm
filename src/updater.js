/* The backend owns the update and its verified bytes. Only preferences and the
 * last successful check survive a restart. Navigation never cancels a download. */
(function () {
  'use strict';
  const T = window.WT;
  const DAY = 86400000;
  let timer, offer, phase = 'idle', error = '', received = 0, total = 0;
  const busy = () => ['checking', 'downloading', 'installing'].includes(phase);
  const size = n => (n / 1048576).toFixed(1) + ' MiB';
  const toast = msg => T.ui?.toast(msg, 6000, 'ok');

  // Refresh only the update controls. A background check must not replace an
  // editor or reset the scroll position in another settings section.
  function render() {
    const root = document.getElementById('app-update');
    if (!root) return;
    const checkButton = root.querySelector('[data-check-update]');
    const action = root.querySelector('[data-update-action]');
    const bar = root.querySelector('progress');
    const notes = root.nextElementSibling;
    const version = offer ? 'v' + offer.version : '';
    let title = '尚未检查', hint = '', label = '';
    if (T.s.lastUpdateCheck) {
      title = '上次检查于 ' + new Date(T.s.lastUpdateCheck).toLocaleString();
    }
    switch (phase) {
      case 'checking': title = '正在检查更新…'; break;
      case 'current': title = '已是最新版本'; break;
      case 'failed': title = '检查更新失败'; break;
      case 'available': title = '发现新版本 ' + version; label = '下载更新'; break;
      case 'downloading':
        title = '正在下载 ' + version;
        hint = total ? size(received) + ' / ' + size(total) : size(received);
        break;
      case 'ready':
        title = version + ' 已下载并通过验证';
        hint = '可以继续使用当前版本，退出应用后需重新下载。';
        label = '安装更新';
        break;
      case 'confirm':
        title = '安装 ' + version + ' 并重启？';
        hint = '所有终端会话都会断开。请先保存工作，并确认远程任务可安全中断。';
        label = '确认安装并重启';
        break;
      case 'installing': title = '正在安装 ' + version + '，即将重启…'; break;
    }
    root.querySelector('[data-update-title]').textContent = title;
    root.querySelector('[data-update-hint]').textContent = error || hint;
    root.classList.toggle('update-error', !!error);
    bar.hidden = phase !== 'downloading';
    if (total > 0) { bar.max = total; bar.value = received; }
    else bar.removeAttribute('value');
    checkButton.textContent = phase === 'confirm' ? '稍后' : '检查更新';
    checkButton.disabled = busy();
    checkButton.hidden = phase === 'ready';
    action.hidden = !label;
    action.textContent = label;
    notes.hidden = !offer?.notes;
    if (notes.lastElementChild.textContent !== (offer?.notes || '')) {
      notes.open = false;
      notes.lastElementChild.textContent = offer?.notes || '';
    }
  }

  function schedule() {
    clearTimeout(timer);
    const auto = document.querySelector('[data-toggle="autoDownloadUpdates"]');
    if (auto) auto.disabled = !T.s.autoCheckUpdates;
    if (!T.s.autoCheckUpdates) return;
    const elapsed = Date.now() - Number(T.s.lastUpdateCheck);
    const delay = elapsed >= 0 && elapsed < DAY ? DAY - elapsed : 3000;
    timer = setTimeout(() => check(false), delay);
  }

  async function check(manual) {
    if (busy() || phase === 'ready' || phase === 'confirm' || (!manual && !T.s.autoCheckUpdates)) return;
    clearTimeout(timer);
    phase = 'checking'; error = ''; offer = null;
    render();
    try {
      offer = await T.invoke('app_update_check');
      phase = offer ? 'available' : 'current';
      T.s.lastUpdateCheck = Date.now();
      T.persistSettings();
    } catch (e) {
      phase = 'failed'; error = String(e);
      // Retry an offline check later without bothering an active terminal.
      if (T.s.autoCheckUpdates) timer = setTimeout(() => check(false), 3600000);
      render();
      return;
    }
    schedule();
    render();
    if (!manual && offer && T.s.autoCheckUpdates) {
      if (T.s.autoDownloadUpdates) await download();
      else toast('发现新版本 v' + offer.version + '，可在「设置 → 关于」下载。');
    }
  }

  async function download() {
    if (phase !== 'available') return;
    phase = 'downloading'; received = total = 0; error = '';
    render();
    try {
      const progress = new window.__TAURI__.core.Channel();
      progress.onmessage = data => {
        if (phase !== 'downloading') return;
        received = data.received; total = data.total;
        render();
      };
      await T.invoke('app_update_download', { version: offer.version, progress });
      phase = 'ready';
      if (!window.Settings?.isOpen() || !document.getElementById('app-update')) {
        toast('v' + offer.version + ' 已通过验证，可在「设置 → 关于」安装。');
      }
    } catch (e) {
      phase = 'available'; error = String(e);
    }
    render();
  }

  async function install() {
    if (phase !== 'confirm') return;
    phase = 'installing'; error = '';
    render();
    try {
      if (window.TransferQueue?.hasActive) throw new Error('请等待文件传输完成或取消后再安装。');
      await T.flushLogs();
      await T.invoke('app_update_install', { version: offer.version });
    } catch (e) {
      phase = 'ready'; error = String(e);
      render();
    }
  }

  function bind(body) {
    if (phase === 'confirm') phase = 'ready';
    for (const [key, label] of [['autoCheckUpdates', '自动检查更新'], ['autoDownloadUpdates', '自动下载更新']]) {
      body.querySelector('[data-toggle="' + key + '"]').setAttribute('aria-label', label);
    }
    body.querySelector('[data-toggle="autoDownloadUpdates"]').disabled = !T.s.autoCheckUpdates;
    body.querySelector('[data-check-update]').onclick = () => {
      if (phase === 'confirm') { phase = 'ready'; render(); }
      else check(true);
    };
    body.querySelector('[data-update-action]').onclick = () => {
      if (phase === 'available') download();
      else if (phase === 'ready') { phase = 'confirm'; error = ''; render(); }
      else if (phase === 'confirm') install();
    };
    render();
  }

  window.AppUpdater = { start: schedule, schedule, check, bind };
})();
