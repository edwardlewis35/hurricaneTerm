/* hurricaneTerm — tabbar.js：Tabby 风格「窗口级标签栏」
 * 原创代码 (Apache-2.0)，UI 形态参考 Tabby，未复制其代码。
 *
 * 0.7.0 改版：标签栏内嵌无边框标题栏；圆角无边框标签，活动标签底色与终端区连成一体；
 *            emoji 图标换成内联 SVG；浮层菜单样式上移到 style.css 统一管理。
 *
 * 浏览器式横向拖拽排序（替代旧 HTML5 拖拽的插入线方案）：
 *   按住标签横拖超过 4px 即抓取，被拖标签跟手、兄弟标签平滑让位；
 *   拖到标签栏两端自动滚动；松手经 moveTab(id,toIndex) 一次性落位；
 *   Esc / 窗口失焦取消还原；固定标签只在固定组内排序；
 *   按下即激活（Tabby 习惯）；点击/中键关闭/双击改名/右键菜单不受影响。
 *
 * 导出：window.TabBar = { mount(el), render() }
 *   mount(el)  渲染进给定容器（父层把 #tabbar 放在 #titlebar 内）
 *   render()   从 T.term.order / T.term.tabs / T.term.active 全量重绘
 *
 * 数据字段（父层补充）：tab.pinned / tab.activity / tab.notify / tab.color / tab.exited / tab.session
 * 依赖 T.term：moveTab(id,toIndex) splitActive(dir) closeOthers/closeRight/closeLeft(id)
 *              togglePin/toggleNotify/setTabColor/renameTab(id,…) duplicate(id) newLocal() openHome()
 *              activate(id) close(id) create(session)
 * 以及 Profiles.edit(session) / Profiles.openManager()（T.Profiles 或 window.Profiles）
 */
(function () {
  'use strict';
  const T = window.WT;

  /* ---------- 常量 ---------- */
  // 协议 → icons.js 里的图标名
  const ICONS = { '': 'terminal', local: 'terminal', ssh: 'lock', telnet: 'telnet', serial: 'serial', tcp: 'globe' };
  // 标签色板：取自 Tabby 上游 theme.vars.scss 的 $theme-colors / 基础色
  const COLORS = ['#d9534f', '#f0ad4e', '#ffd500', '#5cb85c', '#5bc0de', '#0275d8', '#4fadff', '#ff5b77', '#613d7c'];

  const STYLE_TEXT = `
.ht-tabbar { display:flex; align-items:stretch; flex:1 1 auto; width:100%; min-width:0; height:100%;
  user-select:none; font-size:12.5px; }
.ht-tabs { position:relative; display:flex; align-items:stretch; flex:1 1 auto; min-width:0; height:100%;
  overflow-x:auto; overflow-y:hidden; scrollbar-width:none; }
.ht-tabs::-webkit-scrollbar { display:none; }
.ht-brand { display:flex; align-items:center; gap:9px; flex:1 1 auto; min-width:0; width:100%; padding:0 16px; height:100%; color:var(--fg3);
  font-size:12.5px; white-space:nowrap; user-select:none; border-radius:0; background:var(--bg); }
.ht-brand b { color:var(--fg3); font-weight:600; }
.ht-brand i { color:var(--accent); font-style:normal; font-weight:700; }

.ht-tab { position:relative; display:flex; align-items:center; gap:9px; flex:0 0 var(--ht-tab-width, 180px);
  min-width:0; height:100%;
  padding:0 10px 0 15px; cursor:default; color:var(--fg2); background:transparent;
  border-radius:0; border-right:1px solid var(--border); transition:background .12s ease, color .12s ease; }
.ht-tab:hover { background:var(--surface-hover); color:var(--fg3); }
.ht-tab.ht-active { background:var(--term-bg, var(--bg)); color:var(--fg3); }
.ht-tab.ht-active::after { content:''; position:absolute; left:0; right:0; bottom:0; height:2px;
  background:var(--htc, var(--accent)); }
.ht-tab.ht-exited .ht-title { text-decoration:line-through; opacity:.55; }
.ht-ico { flex:0 0 auto; width:15px; display:flex; align-items:center; justify-content:center; color:var(--fg2); }
.ht-ico svg { width:var(--ico-tab, 12px); height:var(--ico-tab, 12px); stroke-width:1.5; }
.ht-tab.ht-active .ht-ico { color:var(--htc, var(--accent)); }
.ht-title { flex:1 1 auto; min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.ht-dot { flex:0 0 auto; width:6px; height:6px; border-radius:50%; background:var(--accent); box-shadow:0 0 6px var(--accent); }
.ht-pin { flex:0 0 auto; width:12px; display:flex; align-items:center; color:var(--fg2); }
.ht-pin svg { width:11px; height:11px; }
.ht-x { flex:0 0 auto; width:17px; height:17px; display:flex; align-items:center; justify-content:center;
  border-radius:var(--r-sm); opacity:0; color:var(--fg2); transition:opacity .1s, background .1s; }
.ht-x svg { width:9px; height:9px; stroke-width:1.8; }
.ht-tab:hover .ht-x, .ht-tab.ht-active .ht-x { opacity:.75; }
.ht-x:hover { background:var(--danger-bg); color:var(--danger); opacity:1; }
/* 浏览器式横向拖拽排序：
 *  · 兄弟标签平滑让位（transform 过渡）；
 *  · 被拖标签抬升为 body 上的 position:fixed「悬浮卡片」，彻底脱离标签栏的
 *    overflow 裁剪，任何方向/越界拖动都完整可见；独立浅色底 + 主题色描边 +
 *    圆角 + 深投影，与下方让位标签明确分层，内容始终清晰；
 *  · 原标签留在原位作半透明幽灵槽，标示来源。 */
.ht-tabs.ht-drag-live .ht-tab:not(.ht-drag-ghost) { transition:transform .18s cubic-bezier(.2,.7,.3,1), background .12s ease, color .12s ease; }
.ht-tab.ht-drag-float { position:fixed; z-index:9999; pointer-events:none; margin:0; flex:none;
  border-radius:7px; border-right-color:transparent; background:var(--bg4); color:var(--fg3);
  box-shadow:0 10px 28px rgba(0,0,0,.6), 0 3px 8px rgba(0,0,0,.5), 0 0 0 1.5px var(--htc, var(--accent));
  will-change:transform; }
.ht-tab.ht-drag-float::after { display:none; }
.ht-tab.ht-drag-float .ht-ico { color:var(--htc, var(--accent)); }
.ht-tab.ht-drag-float .ht-title { color:var(--fg3); }
.ht-tab.ht-drag-float .ht-x, .ht-tab.ht-drag-float .ht-dot { opacity:0; }
#titlebar .ht-tab.ht-drag-ghost { background:var(--surface); box-shadow:inset 0 0 0 1px var(--border); border-right-color:transparent; }
#titlebar .ht-tab.ht-drag-ghost .ht-ico, #titlebar .ht-tab.ht-drag-ghost .ht-title, #titlebar .ht-tab.ht-drag-ghost .ht-pin,
#titlebar .ht-tab.ht-drag-ghost .ht-x, #titlebar .ht-tab.ht-drag-ghost .ht-dot { opacity:.22; }
#titlebar .ht-tab.ht-drag-ghost::after { display:none; }
html.ht-drag-cursor, html.ht-drag-cursor * { cursor:grabbing !important; }
.ht-tab input.ht-rename { flex:1 1 auto; min-width:0; background:var(--input-bg); color:var(--fg3);
  border:1px solid var(--accent); border-radius:var(--r-sm); padding:0 4px; height:19px; font:inherit; }

.ht-actions { display:flex; align-items:center; gap:0; flex:0 0 auto; height:100%; padding:0 4px; }
.ht-plus, .ht-caret { display:flex; align-items:center; justify-content:center; border-radius:var(--r);
  cursor:default; color:var(--fg2); transition:var(--t); }
.ht-plus { width:30px; height:30px; }
.ht-caret { width:30px; height:30px; }
.ht-actions button { padding:0; border:0; background:transparent; color:var(--fg2); }
.ht-plus svg, .ht-caret svg { width:var(--ico-titlebar, 16px); height:var(--ico-titlebar, 16px); }
.ht-plus:hover, .ht-caret:hover { background:var(--surface-hover); color:var(--fg3); }
.ht-connections { max-width:min(420px, calc(100vw - 8px)); max-height:min(480px, calc(100dvh - 110px)); overflow-y:auto; overscroll-behavior:contain; }
.ht-menu .mi:focus-visible { outline:2px solid var(--accent); outline-offset:-2px; background:var(--surface-hover); }
`;

  /* ---------- 状态 ---------- */
  let root = null, tabsEl = null;
  let drag = null;
  let renameInput = null;
  let menuEl = null, menuAnchor = null, menuBindTimer = null;
  let resizeObserver = null, resizeListener = null, revealFrame = null, lastActive = null, lastOrder = [];
  const MAX_TAB_WIDTH = 180, MIN_TAB_WIDTH = 110;


  function cssEscape(s) {
    if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(s);
    return String(s).replace(/[^A-Za-z0-9_-]/g, (ch) => '\\' + ch);
  }
  function svg(name) { return window.Icons ? window.Icons.svg(name) : ''; }

  function ensureStyle() {
    if (document.getElementById('ht-tabbar-style')) return;
    const s = document.createElement('style');
    s.id = 'ht-tabbar-style';
    s.textContent = STYLE_TEXT;
    document.head.appendChild(s);
  }

  function toast(msg) {
    const U = window.UI;
    if (U && typeof U.toast === 'function') { U.toast(msg); return; }
    console.warn('[tabbar]', msg);
  }

  /* 调用父层将实现的 T.term 方法；缺失时守卫 + 提示 */
  function call(name, ...args) {
    const term = T && T.term;
    const f = term && term[name];
    if (typeof f === 'function') {
      try { f.apply(term, args); return true; } catch (e) { toast('调用失败：' + name); return false; }
    }
    toast('未接线：' + name);
    return false;
  }

  /* 已存在方法的守卫式调用（activate/close/create） */
  function callExisting(name, ...args) {
    const term = T && T.term;
    const f = term && term[name];
    if (typeof f === 'function') { try { f.apply(term, args); return true; } catch (e) {} }
    toast('未接线：' + name);
    return false;
  }

  function callProfiles(name, ...args) {
    const P = (T && T.Profiles) || window.Profiles;
    if (P && typeof P[name] === 'function') {
      if (window.SftpPanel && SftpPanel.isOpen() && SftpPanel.hide() === false) return false;
      if (T.ui) T.ui.closeDock();
      if (window.Settings && Settings.isOpen()) Settings.close();
      try { P[name].apply(P, args); return true; } catch (e) {}
    }
    toast('未接线：Profiles.' + name);
    return false;
  }

  function protoIcon(session) {
    const p = ((session && session.protocol) || '').toLowerCase();
    return ICONS[p] || ICONS[''];
  }

  function activeTabId() { return T.term?.activeTabId ? T.term.activeTabId() : T.term?.active; }

  function displayOrder() {
    const term = T.term;
    if (typeof term.displayOrder === 'function') return term.displayOrder();
    const ids = (term.order || []).filter((id) => term.tabs[id]);
    const pinned = ids.filter((id) => term.tabs[id].pinned);
    const rest = ids.filter((id) => !term.tabs[id].pinned);
    return pinned.concat(rest);
  }

  /* ---------- 浮层菜单（自建 DOM，点击别处 / Esc 关闭） ---------- */
  function closeMenu() {
    clearTimeout(menuBindTimer); menuBindTimer = null;
    if (!menuEl) return;
    menuEl.remove();
    if (menuAnchor) { menuAnchor.setAttribute('aria-expanded', 'false'); menuAnchor.classList.remove('on'); }
    menuEl = menuAnchor = null;
    document.removeEventListener('mousedown', onDocDown, true);
    document.removeEventListener('keydown', onDocKey, true);
  }
  function onDocDown(e) { if (menuEl && !menuEl.contains(e.target) && !(menuAnchor && menuAnchor.contains(e.target))) closeMenu(); }
  function menuItems() { return menuEl ? Array.from(menuEl.children).filter(el => el.classList.contains('mi') && !el.classList.contains('dis')) : []; }
  function onDocKey(e) {
    if (e.key === 'Escape') { const anchor = menuAnchor; closeMenu(); anchor?.focus(); e.preventDefault(); e.stopPropagation(); }
    else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
      const items = menuItems(); if (!items.length) return;
      const index = items.indexOf(document.activeElement);
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1
        : index < 0 ? (e.key === 'ArrowDown' ? 0 : items.length - 1)
        : (index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items[next].focus(); e.preventDefault(); e.stopPropagation();
    } else if (['Enter', ' '].includes(e.key) && menuItems().includes(document.activeElement)) {
      e.preventDefault(); e.stopPropagation(); document.activeElement.click();
    }
  }

  function openMenu(x, y, build, anchor = null) {
    closeMenu();
    const m = document.createElement('div');
    m.className = 'ht-menu';
    m.setAttribute('role', 'menu');
    document.body.appendChild(m);
    build(m);
    const r = m.getBoundingClientRect();
    m.style.left = Math.max(2, Math.min(x, window.innerWidth - r.width - 4)) + 'px';
    m.style.top = Math.max(2, Math.min(y, window.innerHeight - r.height - 4)) + 'px';
    menuEl = m; menuAnchor = anchor;
    if (menuAnchor) { menuAnchor.setAttribute('aria-expanded', 'true'); menuAnchor.classList.add('on'); }
    menuBindTimer = setTimeout(() => {
      menuBindTimer = null;
      if (menuEl !== m) return;
      document.addEventListener('mousedown', onDocDown, true);
      document.addEventListener('keydown', onDocKey, true);
    }, 0);
    return m;
  }

  /* opt: { label, svg?, checked?, danger?, disabled?, key?, submenu?, onClick? } */
  function mi(menu, opt) {
    const d = document.createElement('div');
    d.className = 'mi' + (opt.danger ? ' danger' : '') + (opt.submenu ? ' sub' : '') + (opt.disabled ? ' dis' : '');
    d.setAttribute('role', 'menuitem'); d.tabIndex = -1;
    if (opt.disabled) d.setAttribute('aria-disabled', 'true');
    const chk = document.createElement('span'); chk.className = 'chk';
    chk.textContent = opt.checked ? '✓' : '';
    d.appendChild(chk);
    if (opt.svg) {
      const ic = document.createElement('span'); ic.className = 'mic'; ic.innerHTML = svg(opt.svg);
      d.appendChild(ic);
    }
    const lab = document.createElement('span'); lab.className = 'lab'; lab.textContent = opt.label;
    d.appendChild(lab);
    if (opt.key) { const k = document.createElement('span'); k.className = 'key'; k.textContent = opt.key; d.appendChild(k); }
    if (opt.submenu) {
      const a = document.createElement('span'); a.className = 'arrow'; a.textContent = '▸';
      d.appendChild(a);
      const body = document.createElement('div'); body.className = 'subbody ht-menu';
      for (const sub of opt.submenu) mi(body, sub);
      d.appendChild(body);
    }
    if (opt.onClick && !opt.disabled) {
      d.addEventListener('click', (e) => { e.stopPropagation(); closeMenu(); opt.onClick(); });
    }
    menu.appendChild(d);
    return d;
  }
  function msep(menu) { const s = document.createElement('div'); s.className = 'sep'; menu.appendChild(s); }
  function mhead(menu, text) { const h = document.createElement('div'); h.className = 'head'; h.textContent = text; menu.appendChild(h); }

  /* ---------- 右键菜单（Tabby 菜单集） ---------- */
  function tabMenu(id, x, y) {
    const tab = T.term.tabs[id];
    if (!tab) return;
    const ids = displayOrder();
    const idx = ids.indexOf(id);
    const group = ids.filter(x2 => !!T.term.tabs[x2]?.pinned === !!tab.pinned);
    const gpos = group.indexOf(id);
    openMenu(x, y, (m) => {
      mi(m, { label: '重命名', svg: 'output', onClick: () => startInlineRename(id) });
      mi(m, { label: '复制标签', svg: 'copy', onClick: () => call('duplicate', id) });
      // 键盘可达的排序入口：与拖拽同一 moveTab 契约，固定标签只在固定组内移动
      mi(m, { label: '左移标签', svg: 'arrowLeft', disabled: gpos <= 0, onClick: () => call('moveTab', id, idx - 1) });
      mi(m, { label: '右移标签', svg: 'arrowRight', disabled: gpos < 0 || gpos >= group.length - 1, onClick: () => call('moveTab', id, idx + 1) });
      mi(m, { label: '分屏', svg: 'splitH', submenu: [
        { label: '向右分屏', key: 'Ctrl+Shift+E', onClick: () => call('splitActive', 'right') },
        { label: '向左分屏', onClick: () => call('splitActive', 'left') },
        { label: '向下分屏', key: 'Ctrl+Shift+D', onClick: () => call('splitActive', 'down') },
        { label: '向上分屏', onClick: () => call('splitActive', 'up') },
      ] });
      msep(m);
      mhead(m, '标签颜色');
      const swrap = document.createElement('div'); swrap.className = 'swatches';
      for (const c of COLORS) {
        const s = document.createElement('div'); s.className = 'sw' + (tab.color === c ? ' sel' : '');
        s.style.background = c; s.title = c;
        s.addEventListener('click', (e) => { e.stopPropagation(); closeMenu(); call('setTabColor', id, c); });
        swrap.appendChild(s);
      }
      const clr = document.createElement('div'); clr.className = 'sw clear'; clr.textContent = '✕'; clr.title = '清除颜色';
      clr.addEventListener('click', (e) => { e.stopPropagation(); closeMenu(); call('setTabColor', id, null); });
      swrap.appendChild(clr);
      m.appendChild(swrap);
      msep(m);
      if (ids.length > 1) {
        mi(m, { label: '关闭其他标签', onClick: () => call('closeOthers', id) });
        if (idx < ids.length - 1) mi(m, { label: '关闭右侧标签', onClick: () => call('closeRight', id) });
        if (idx > 0) mi(m, { label: '关闭左侧标签', onClick: () => call('closeLeft', id) });
        msep(m);
      }
      mi(m, { label: '固定标签', svg: 'pin', checked: !!tab.pinned, onClick: () => call('togglePin', id) });
      mi(m, { label: '活动时通知', svg: 'bell', checked: !!tab.notify, onClick: () => call('toggleNotify', id) });
      msep(m);
      mi(m, { label: '另存为机器', svg: 'server', onClick: () => callProfiles('edit', tab.session) });
      mi(m, { label: tab.exited ? '关闭标签' : '断开连接', svg: 'x', danger: true, key: '⌘W', onClick: () => callExisting(T.term.closeTab ? 'closeTab' : 'close', id) });
    });
  }

  /* ---------- 行内重命名（输入框替换标题；Enter 提交 / Esc 取消） ---------- */
  function startInlineRename(id) {
    const tab = T.term.tabs[id];
    const el = tabsEl && tabsEl.querySelector('.ht-tab[data-id="' + cssEscape(id) + '"]');
    if (!tab || !el) return;
    const title = el.querySelector('.ht-title');
    if (!title) return;
    const input = document.createElement('input');
    input.className = 'ht-rename';
    input.value = tab.title || '';
    el.replaceChild(input, title);
    renameInput = input;
    input.focus(); input.select();
    let done = false;
    const restore = () => { if (renameInput === input) renameInput = null; if (input.parentNode) el.replaceChild(title, input); };
    const commit = () => {
      if (done) return; done = true;
      const v = input.value.trim();
      restore();
      if (v && v !== tab.title) call('renameTab', id, v.slice(0, 28));
      else render();
    };
    input.addEventListener('blur', commit);
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); input.removeEventListener('blur', commit); commit(); }
      else if (e.key === 'Escape') { done = true; input.removeEventListener('blur', commit); restore(); }
    });
    input.addEventListener('mousedown', (e) => e.stopPropagation());
  }

  /* ---------- 浏览器式横向拖拽排序 ----------
   * pending：mousedown 记起点，横向位移 >4px 且大于纵向位移才抓取；
   * live：被拖标签 translateX 跟手；兄弟按「移除-插入」模型让位——
   *       指针中心越过某兄弟中点即换位；固定标签只在固定组内取目标；
   *       指针悬停两端 36px 内自动滚动（rAF），位移计入 scrollLeft 增量；
   * mouseup 一次性提交 moveTab(id,toIndex)；Esc/失焦/dispose 取消还原；
   * 拖拽期间 render() 冻结，防止外部重绘（活动点/新标签）使快照失效。 */
  const DRAG_THRESHOLD = 4, DRAG_EDGE = 36, DRAG_EDGE_SPEED = 14;

  function dragPress(e, id, el) {
    if (e.button !== 0 || drag || renameInput) return;
    if (e.target.closest('.ht-x')) return;
    if (!tabsEl || !T.term || typeof T.term.moveTab !== 'function' || !T.term.tabs[id]) return;
    // 只存 id：按下即激活会触发重绘，节点引用会失效，抓取时按 id 重新定位
    drag = { phase: 'pending', id, startX: e.clientX, startY: e.clientY, x: e.clientX, dx: 0, from: -1, target: -1, raf: 0 };
    window.addEventListener('mousemove', onDragMove, true);
    window.addEventListener('mouseup', onDragUp, true);
    window.addEventListener('blur', onDragBlur);
    window.addEventListener('keydown', onDragKey, true);
  }

  function onDragMove(e) {
    if (!drag) return;
    drag.x = e.clientX;
    if (drag.phase === 'pending') {
      const dx = e.clientX - drag.startX, dy = e.clientY - drag.startY;
      if (Math.abs(dx) <= DRAG_THRESHOLD || Math.abs(dx) <= Math.abs(dy)) return;
      beginDrag();
      if (!drag) return; // 快照失效（标签被外部关闭等）：静默放弃
    }
    e.preventDefault();
    updateDrag();
  }

  function beginDrag() {
    const d = drag, ids = displayOrder();
    const from = ids.indexOf(d.id);
    const el = tabsEl && tabsEl.querySelector('.ht-tab[data-id="' + cssEscape(d.id) + '"]');
    if (from < 0 || !el || tabsEl.children[from] !== el) { cleanupDrag(); return; }
    d.el = el;
    d.ids = ids;
    const pinned = !!T.term.tabs[d.id].pinned;
    // 同组（固定/普通）槽位：普通标签不能越过固定组，固定标签不出固定组
    const group = ids.map((x, i) => ({ id: x, index: i, pinned: !!T.term.tabs[x]?.pinned })).filter(s => s.pinned === pinned);
    const rest = group.filter(s => s.id !== d.id);
    const rects = Array.from(tabsEl.children).map(n => { const r = n.getBoundingClientRect(); return { left: r.left, width: r.width }; });
    d.phase = 'live'; d.from = from; d.group = group;
    d.rects = rects; d.slots = rest.map(s => rects[s.index]);
    d.groupStart = group[0].index;
    d.width = rects[from].width; d.scrollStart = tabsEl.scrollLeft;
    d.target = from; d.dx = 0;
    tabsEl.classList.add('ht-drag-live');
    // 原标签留在原位作半透明幽灵槽，标示「从这里拿起」
    el.classList.add('ht-drag-ghost');
    // 悬浮卡片：克隆到 body 上 position:fixed，彻底脱离标签栏 overflow 裁剪，
    // 任何方向/越界拖动都完整可见；pointer-events:none 不拦截命中测试。
    const float = el.cloneNode(true);
    float.classList.remove('ht-drag-ghost', 'ht-active');
    float.classList.add('ht-drag-float');
    float.removeAttribute('data-id');
    float.setAttribute('aria-hidden', 'true');
    const r0 = rects[from];
    const top = el.getBoundingClientRect().top;
    float.style.left = r0.left + 'px';
    float.style.top = top + 'px';
    float.style.width = r0.width + 'px';
    float.style.height = el.getBoundingClientRect().height + 'px';
    document.body.appendChild(float);
    d.float = float;
    document.documentElement.classList.add('ht-drag-cursor');
    closeMenu();
    updateDrag();
    d.raf = requestAnimationFrame(dragTick);
  }

  function updateDrag() {
    const d = drag; if (!d || d.phase !== 'live') return;
    d.dx = d.x - d.startX + (tabsEl.scrollLeft - d.scrollStart);
    const center = d.rects[d.from].left + d.width / 2 + d.dx;
    let k = 0;
    for (const s of d.slots) { if (center > s.left + s.width / 2) k++; else break; }
    // 组内插入位 k（rest 数组）→ 全列表 moveTab 下标 = 组起点 + k（组在显示序中连续）
    d.target = d.groupStart + k;
    if (d.float) d.float.style.transform = 'translateX(' + d.dx + 'px) scale(1.03)';
    const kids = tabsEl.children;
    for (let i = 0; i < kids.length; i++) {
      const n = kids[i];
      if (n === d.el) continue; // 原位幽灵槽不动
      const oi = d.ids.indexOf(n.dataset.id);
      if (oi < 0) continue;
      let shift = 0;
      if (d.target < d.from && oi >= d.target && oi < d.from) shift = d.width;       // 左拖：[target,from) 的兄弟右移一格
      else if (d.target > d.from && oi > d.from && oi <= d.target) shift = -d.width; // 右拖：(from,target] 的兄弟左移一格
      n.style.transform = shift ? 'translateX(' + shift + 'px)' : '';
    }
  }

  function dragTick() {
    const d = drag; if (!d || d.phase !== 'live') return;
    const r = tabsEl.getBoundingClientRect();
    let v = 0;
    if (d.x < r.left + DRAG_EDGE) v = -Math.ceil((r.left + DRAG_EDGE - d.x) / DRAG_EDGE * DRAG_EDGE_SPEED);
    else if (d.x > r.right - DRAG_EDGE) v = Math.ceil((d.x - (r.right - DRAG_EDGE)) / DRAG_EDGE * DRAG_EDGE_SPEED);
    if (v) {
      const before = tabsEl.scrollLeft;
      tabsEl.scrollLeft = Math.max(0, Math.min(tabsEl.scrollWidth - tabsEl.clientWidth, before + v));
      if (tabsEl.scrollLeft !== before) updateDrag();
    }
    d.raf = requestAnimationFrame(dragTick);
  }

  function onDragUp(e) {
    if (!drag) return;
    const commit = drag.phase === 'live';
    if (commit) e.preventDefault();
    finishDrag(commit);
  }

  function onDragBlur() { finishDrag(false); }

  function finishDrag(commit) {
    const d = drag; if (!d) return;
    const id = d.id, to = d.target, from = d.from;
    cleanupDrag();
    if (commit && to !== from && T.term.tabs[id] && typeof T.term.moveTab === 'function') call('moveTab', id, to);
    else render(); // 取消/原位松手：恢复冻结期间的最新状态
  }

  function cleanupDrag() {
    const d = drag; drag = null;
    if (!d) return;
    if (d.raf) cancelAnimationFrame(d.raf);
    if (d.float && d.float.parentNode) d.float.remove();
    detachDragListeners();
    document.documentElement.classList.remove('ht-drag-cursor');
    if (tabsEl) {
      tabsEl.classList.remove('ht-drag-live');
      for (const n of tabsEl.children) { n.classList.remove('ht-drag-ghost'); n.style.transform = ''; }
    }
  }

  function detachDragListeners() {
    window.removeEventListener('mousemove', onDragMove, true);
    window.removeEventListener('mouseup', onDragUp, true);
    window.removeEventListener('blur', onDragBlur);
    window.removeEventListener('keydown', onDragKey, true);
  }

  // Esc 取消：document 捕获层先于菜单/改名/全局快捷键处理，只消费本次按键
  function onDragKey(e) {
    if (e.key !== 'Escape' || !drag || drag.phase !== 'live') return;
    e.preventDefault(); e.stopPropagation();
    finishDrag(false);
  }

  // 拖拽中屏蔽会破坏快照/产生误操作的次生交互（点击激活、双击改名、关闭）
  function dragBlocks(e) {
    if (drag && drag.phase === 'live') { e.preventDefault(); e.stopPropagation(); return true; }
    return false;
  }

  /* ---------- 标签 DOM ---------- */
  function tabEl(id) {
    const tab = T.term.tabs[id];
    const peers = T.term.workspaceTabs ? T.term.workspaceTabs(id) : [tab];
    const el = document.createElement('div');
    el.className = 'ht-tab'
      + (id === activeTabId() ? ' ht-active' : '')
      + (tab.exited ? ' ht-exited' : '');
    el.dataset.id = id;
    el.title = tab.title || '';
    el.setAttribute('role', 'tab');
    el.setAttribute('aria-selected', String(id === activeTabId()));
    el.tabIndex = id === activeTabId() ? 0 : -1;
    if (tab.color) el.style.setProperty('--htc', tab.color);

    const ico = document.createElement('span'); ico.className = 'ht-ico'; ico.innerHTML = svg(protoIcon(tab.session));
    const title = document.createElement('span'); title.className = 'ht-title'; title.textContent = tab.title || '';
    el.append(ico, title);
    if (peers.some(t => t.activity) && T.s.activityDot !== false) {
      const dot = document.createElement('span'); dot.className = 'ht-dot'; dot.title = '有活动'; el.appendChild(dot);
    }
    if (tab.pinned) {
      const pin = document.createElement('span'); pin.className = 'ht-pin';
      pin.innerHTML = svg('pin'); pin.title = '已固定'; el.appendChild(pin);
    }
    const x = document.createElement('span'); x.className = 'ht-x'; x.innerHTML = svg('x'); x.title = '关闭';
    x.addEventListener('click', (e) => { e.stopPropagation(); if (dragBlocks(e)) return; callExisting(T.term.closeTab ? 'closeTab' : 'close', id); });
    el.appendChild(x);

    el.addEventListener('click', (e) => { if (dragBlocks(e)) return; if (e.button === 0) callExisting(T.term.activateTab ? 'activateTab' : 'activate', id); });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); callExisting(T.term.activateTab ? 'activateTab' : 'activate', id); }
      if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
        e.preventDefault();
        const ids = displayOrder();
        const next = e.key === 'Home' ? ids[0] : e.key === 'End' ? ids[ids.length - 1]
          : ids[(ids.indexOf(id) + (e.key === 'ArrowRight' ? 1 : -1) + ids.length) % ids.length];
        callExisting(T.term.activateTab ? 'activateTab' : 'activate', next, false);
        const target = tabsEl.querySelector('[data-id="' + cssEscape(next) + '"]');
        if (target) target.focus({ preventScroll: true });
        revealActive();
      }
    });
    el.addEventListener('dblclick', (e) => { e.stopPropagation(); if (dragBlocks(e)) return; startInlineRename(id); });
    el.addEventListener('mousedown', (e) => {
      if (e.button === 1) { e.preventDefault(); callExisting(T.term.closeTab ? 'closeTab' : 'close', id); }
      // 阻止标题栏拖拽吞掉标签上的按下事件
      e.stopPropagation();
      dragPress(e, id, el);
      // Tabby 习惯：按下即激活，拖拽抓取的始终是当前活动标签
      if (e.button === 0 && !e.target.closest('.ht-x') && activeTabId() !== id) callExisting(T.term.activateTab ? 'activateTab' : 'activate', id);
    });
    el.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); });
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault(); e.stopPropagation();
      if (drag && drag.phase === 'live') return;
      tabMenu(id, e.clientX, e.clientY);
    });
    return el;
  }

  /* ---------- 无标签时的品牌位（同时也是拖拽区） ---------- */
  function brandEl() {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ht-brand';
    b.innerHTML = svg('home') + '<span>开始</span>';
    b.title = '打开主页';
    b.addEventListener('click', () => call('openHome'));
    return b;
  }

  /* ---------- 「＋」区（新建 + 下拉：最近机器 / 添加机器 / 打开主页） ---------- */
  function buildPlusMenu(m) {
    m.classList.add('ht-connections');
    // A saved profile appears once. Keep separate profiles for the same host
    // (different users/options) distinct, and do not mutate their stored order.
    const seen = new Set(), seenIds = new Set();
    const sessions = (Array.isArray(T.s?.sessions) ? T.s.sessions : []).filter(session => {
      if (!session || typeof session !== 'object' || seen.has(session)) return false;
      const id = typeof session.id === 'string' || typeof session.id === 'number' ? String(session.id) : '';
      if (id && seenIds.has(id)) return false;
      seen.add(session); if (id) seenIds.add(id); return true;
    });
    const list = sessions.filter(s => Number.isFinite(Number(s.lastUsed)) && Number(s.lastUsed) > 0)
      .sort((a, b) => Number(b.lastUsed) - Number(a.lastUsed)).slice(0, 10);
    const recent = new Set(list), saved = sessions.filter(session => !recent.has(session));
    const connections = (items, group) => {
      for (const session of items) {
        const label = session.name || session.host || session.target || '未命名机器';
        const item = mi(m, { svg: protoIcon(session), label, onClick: () => callExisting('create', session) });
        item.dataset.connectionGroup = group; item.title = label;
      }
    };
    mhead(m, '最近使用的机器');
    if (!list.length) {
      mi(m, { label: '（暂无最近机器）', disabled: true });
    } else connections(list, 'recent');
    msep(m); mhead(m, '已保存的机器');
    if (saved.length) connections(saved, 'saved');
    else mi(m, { label: list.length ? '（暂无其他已保存机器）' : '（暂无已保存机器）', disabled: true });
    msep(m);
    mi(m, { label: '新建本地会话', svg: 'terminal', key: 'Ctrl+Shift+T / ⌘T', onClick: () => call('newLocal') });
    mi(m, { label: '添加机器…', svg: 'server', key: 'Ctrl+Shift+M / ⌘M', onClick: () => callProfiles('openManager') });
    mi(m, { label: '打开主页', svg: 'home', onClick: () => call('openHome') });
  }

  function toggleSplitMenu(anchor) {
    if (!anchor) return;
    if (menuEl && menuAnchor === anchor) { closeMenu(); return; }
    const r = anchor.getBoundingClientRect();
    openMenu(r.left, r.bottom + 2, m => {
      mi(m, { label: '向右分屏', svg: 'splitH', key: 'Ctrl+Shift+E', onClick: () => call('splitActive', 'right') });
      mi(m, { label: '向下分屏', svg: 'splitV', key: 'Ctrl+Shift+D', onClick: () => call('splitActive', 'down') });
      mi(m, { label: '恢复独立标签', onClick: () => call('unsplit') });
    }, anchor);
  }

  /* ---------- 渲染 ---------- */
  function revealActive() {
    if (revealFrame !== null) cancelAnimationFrame(revealFrame);
    revealFrame = requestAnimationFrame(() => {
      revealFrame = null;
      const activeId = activeTabId();
      const act = activeId && tabsEl && tabsEl.querySelector('.ht-tab[data-id="' + cssEscape(activeId) + '"]');
      if (!act) return;
      // Scroll this row only. scrollIntoView can also move Home/Settings in WebKit.
      const view = tabsEl.getBoundingClientRect(), box = act.getBoundingClientRect();
      const delta = box.left < view.left ? box.left - view.left : box.right > view.right ? box.right - view.right : 0;
      tabsEl.scrollLeft = Math.max(0, tabsEl.scrollLeft + delta);
    });
  }

  function layout() {
    if (!root || !root.parentElement) return;
    const host = root.parentElement, bar = host.parentElement;
    const count = Math.max(1, displayOrder().length);
    const actions = root.querySelector('.ht-actions');
    const actionWidth = actions ? actions.getBoundingClientRect().width : 0;
    // The titlebar's fixed controls always retain their space; the tab row alone scrolls.
    const siblings = Array.from(bar.children).filter(el => el !== host);
    const occupied = siblings.reduce((sum, el) => sum + (el.classList.contains('tb-drag-fill') ? 24 : el.getBoundingClientRect().width), 0);
    const available = Math.max(0, bar.clientWidth - occupied);
    const forTabs = Math.max(0, available - actionWidth);
    const width = Math.max(MIN_TAB_WIDTH, Math.min(MAX_TAB_WIDTH, Math.floor(forTabs / count)));
    root.style.setProperty('--ht-tab-width', width + 'px');
    host.style.width = Math.min(available, count * width + actionWidth) + 'px';
  }

  function dispose() {
    finishDrag(false);
    closeMenu();
    detachDragListeners();
    if (resizeObserver) resizeObserver.disconnect();
    if (resizeListener) window.removeEventListener('resize', resizeListener);
    if (revealFrame !== null) cancelAnimationFrame(revealFrame);
    if (root) root.remove();
    root = tabsEl = resizeObserver = resizeListener = null;
    revealFrame = null; lastActive = null; lastOrder = [];
  }

  function render() {
    if (!tabsEl) return;
    // 拖拽进行中冻结重绘（活动提示/新标签等），松手/取消后统一刷新
    if (drag && drag.phase === 'live') return;
    const activeId = activeTabId();
    const scroll = tabsEl.scrollLeft;
    tabsEl.textContent = '';
    const ids = displayOrder();
    if (!ids.length) tabsEl.appendChild(brandEl());
    for (const id of ids) tabsEl.appendChild(tabEl(id));
    layout();
    tabsEl.scrollLeft = scroll;
    const moved = ids.length !== lastOrder.length || ids.some((id, index) => id !== lastOrder[index]);
    if (lastActive !== activeId || moved) revealActive();
    lastActive = activeId; lastOrder = ids;
    // 主区窗口标题跟随活动标签
    try {
      const t = activeId && T.term.tabs[activeId];
      document.title = t && t.title ? `${t.title} — hurricaneTerm` : 'hurricaneTerm';
    } catch (e) {}
  }

  function mount(el) {
    // 幂等：同一容器重复 mount 直接复用（防 boot 双触发产生双实例）
    if (root && el && root.parentNode === el) { render(); return; }
    dispose();
    ensureStyle();
    root = document.createElement('div');
    root.className = 'ht-tabbar';

    tabsEl = document.createElement('div');
    tabsEl.className = 'ht-tabs';
    tabsEl.setAttribute('role', 'tablist');
    tabsEl.setAttribute('aria-label', '终端标签');
    tabsEl.addEventListener('wheel', (e) => {
      if (e.ctrlKey || tabsEl.scrollWidth <= tabsEl.clientWidth) return;
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (!delta) return;
      e.preventDefault();
      const multiplier = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? tabsEl.clientWidth : 1;
      tabsEl.scrollLeft = Math.max(0, Math.min(tabsEl.scrollWidth - tabsEl.clientWidth, tabsEl.scrollLeft + delta * multiplier));
    }, { passive: false });
    tabsEl.addEventListener('contextmenu', (e) => { /* 空白区右键：新建入口 */
      if (drag && drag.phase === 'live') { e.preventDefault(); return; }
      if (e.target.closest('.ht-tab')) return;
      e.preventDefault();
      openMenu(e.clientX, e.clientY, (m) => {
        mi(m, { label: '新建本地会话', svg: 'terminal', key: 'Ctrl+Shift+T / ⌘T', onClick: () => call('newLocal') });
        mi(m, { label: '添加机器…', svg: 'server', key: 'Ctrl+Shift+M / ⌘M', onClick: () => callProfiles('openManager') });
        mi(m, { label: '打开主页', svg: 'home', onClick: () => call('openHome') });
      });
    });

    const actions = document.createElement('div');
    actions.className = 'ht-actions';
    const plus = document.createElement('button'); plus.type = 'button';
    plus.className = 'ht-plus'; plus.innerHTML = svg('plus'); plus.title = '新建本地会话 (Ctrl+Shift+T / ⌘T)';
    plus.setAttribute('aria-label', '新建标签页');
    plus.addEventListener('click', (e) => { e.stopPropagation(); call('newLocal'); });
    const caret = document.createElement('button'); caret.type = 'button';
    caret.className = 'ht-caret'; caret.innerHTML = svg('caret'); caret.title = '最近使用 / 已保存的机器';
    caret.setAttribute('aria-label', '选择连接'); caret.setAttribute('aria-haspopup', 'menu'); caret.setAttribute('aria-expanded', 'false');
    caret.addEventListener('click', (e) => {
      e.stopPropagation();
      if (menuEl && menuAnchor === caret) { closeMenu(); return; }
      const r = caret.getBoundingClientRect();
      openMenu(r.left, r.bottom + 2, buildPlusMenu, caret);
    });
    caret.addEventListener('keydown', e => {
      if (e.key !== 'ArrowDown') return;
      e.preventDefault(); e.stopPropagation();
      if (!(menuEl && menuAnchor === caret)) { const r = caret.getBoundingClientRect(); openMenu(r.left, r.bottom + 2, buildPlusMenu, caret); }
      menuItems()[0]?.focus();
    });
    actions.append(plus, caret);

    root.append(tabsEl, actions);
    el.appendChild(root);
    const onResize = () => { layout(); revealActive(); };
    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(onResize);
      resizeObserver.observe(el.parentElement);
    } else {
      resizeListener = onResize; window.addEventListener('resize', resizeListener);
    }
    render();
  }

  window.TabBar = {
    mount,
    render,
    dispose,
    revealActive,
    closeMenu,
    toggleSplitMenu,
    menuOpen: () => !!menuEl,
    isDragging: () => !!(drag && drag.phase === 'live'),
    // 对外暴露的浮层菜单：build(m, mi, msep, mhead)，供侧栏/状态栏复用同一套样式与交互
    openMenu: (x, y, build) => openMenu(x, y, (m) => build(m, mi, msep, mhead)),
    renameActive: () => { const id = activeTabId(); if (id) startInlineRename(id); },
  };
})();
