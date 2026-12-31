// Browser-style horizontal tab drag-reorder, exercised against the production
// tabbar.js with a controlled terminal boundary (no shells, no network).
// jsdom performs no layout, so element rects are stubbed deterministically:
// 5 tabs × 180px inside a 500px strip => overflow, which also drives autoscroll.
import { JSDOM, VirtualConsole } from 'jsdom';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const source = fileURLToPath(new URL('../src/', import.meta.url));
const checks = [], errors = [];
const vc = new VirtualConsole(); vc.on('jsdomError', error => errors.push(error.message));
const dom = new JSDOM(readFileSync(source + 'index.html', 'utf8'), {
  runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://tauri.localhost/', virtualConsole: vc,
});
const w = dom.window, d = w.document;
const style = d.createElement('style'); style.textContent = readFileSync(source + 'style.css', 'utf8'); d.head.append(style);

const TAB_W = 180, STRIP_W = 500;
const state = { ids: ['t0', 't1', 't2', 't3', 't4'], pinned: new Set(['t0']), active: 't1', moves: [] };
const tabs = {};
for (const id of state.ids) tabs[id] = { id, title: '会话 ' + id, session: { protocol: 'ssh', host: id + '.example' }, pinned: state.pinned.has(id) };

// Mirrors term.js moveTab: remove id from display order, insert at toIndex.
function displayOrder() {
  const pinned = state.ids.filter(id => state.pinned.has(id));
  return pinned.concat(state.ids.filter(id => !state.pinned.has(id)));
}
w.WT = {
  s: { sessions: [], theme: 'dige-black', tooltips: false, activityDot: true },
  persistSettings() {}, invoke: () => Promise.resolve(null),
  term: {
    tabs, order: state.ids, active: state.active,
    activeTabId() { return state.active; },
    activeTab() { return tabs[state.active] || null; },
    displayOrder,
    activate(id) { state.active = id; this.active = id; w.TabBar.render(); },
    moveTab(id, toIndex) {
      state.moves.push([id, toIndex]);
      const rest = displayOrder().filter(x => x !== id);
      const index = Math.max(0, Math.min(rest.length, toIndex));
      rest.splice(index, 0, id);
      state.ids = rest; this.order = rest;
      w.TabBar.render();
    },
    closeTab(id) { state.ids = state.ids.filter(x => x !== id); delete tabs[id]; w.TabBar.render(); },
    statusInfo() { return {}; },
  },
};
for (const file of ['icons.js', 'tabbar.js']) w.eval(readFileSync(source + file, 'utf8'));
w.TabBar.mount(d.querySelector('#tabbar'));

const q = selector => d.querySelector(selector);
const strip = () => q('.ht-tabs');
const tabNode = id => q('.ht-tab[data-id="' + id + '"]');
const floatNode = () => q('body > .ht-drag-float');
// The original tab stays in the strip as a hidden slot (keeps data-id); only the
// body-level float clone is excluded. So DOM order = all in-strip .ht-tab nodes.
const domOrder = () => [...strip().querySelectorAll('.ht-tab')].map(el => el.dataset.id);
const check = (name, value) => { assert.ok(value, name); checks.push(name); console.log('PASS ' + name); };
const frame = () => new Promise(resolve => w.setTimeout(resolve, 25));

// Deterministic geometry: strip at x=0 width 500; tabs laid out in DOM order.
function stubRects() {
  const s = strip();
  s.getBoundingClientRect = () => ({ left: 0, right: STRIP_W, top: 0, bottom: 40, width: STRIP_W, height: 40 });
  Object.defineProperty(s, 'clientWidth', { configurable: true, value: STRIP_W });
  // The ghost is the original tab still occupying its slot, so every in-strip
  // .ht-tab (ghost included) is a real data tab laid out in DOM order.
  const realTabs = [...s.querySelectorAll('.ht-tab')];
  Object.defineProperty(s, 'scrollWidth', { configurable: true, value: realTabs.length * TAB_W });
  realTabs.forEach((el, i) => {
    el.getBoundingClientRect = () => ({ left: i * TAB_W, right: (i + 1) * TAB_W, top: 0, bottom: 40, width: TAB_W, height: 40 });
  });
}
const restub = () => stubRects();
stubRects();
// Re-stub geometry after every in-place rerender (jsdom has no real layout):
// (a) wrap the export for external callers, and (b) observe childList so the
// module-internal render() calls (activate/moveTab) also get fresh stubs.
const prodRender = w.TabBar.render;
w.TabBar.render = () => { prodRender(); stubRects(); };
// No MutationObserver: its microtask would re-stub mid-gesture after render
// freezes; synchronous stubRects() in press()/after commits covers all rerenders.

function mouse(target, type, x, y = 20, button = 0) {
  const ev = new w.MouseEvent(type, { bubbles: true, cancelable: true, button, clientX: x, clientY: y, view: w });
  target.dispatchEvent(ev);
  return ev;
}
// press() flushes the observer queue synchronously: press-activate rerenders
// the strip, and the dragged node must have fresh geometry before the first move.
function press(id, x) { const el = tabNode(id); mouse(el, 'mousedown', x); stubRects(); return el; }
function moveTo(x, y = 20) { return mouse(w, 'mousemove', x, y); }
function release(x) { return mouse(w, 'mouseup', x); }

(async () => {
  check('D01 Initial render keeps pinned-first display order', JSON.stringify(domOrder()) === JSON.stringify(['t0', 't1', 't2', 't3', 't4']));
  check('D02 Tabs are no longer HTML5 draggable (pointer drag replaces it)', [...strip().querySelectorAll('.ht-tab')].every(el => el.draggable === false));

  // --- Below threshold: plain click activates, never reorders ---
  press('t2', 450); moveTo(452); release(452);
  check('D03 Sub-threshold movement does not start a drag', !w.TabBar.isDragging() && state.moves.length === 0);
  mouse(tabNode('t2'), 'click', 452);
  check('D04 Plain click still activates the tab', state.active === 't2');

  // --- Vertical movement does not grab the tab ---
  press('t2', 450); moveTo(452, 60); release(452);
  check('D05 Vertical-dominant movement does not reorder', state.moves.length === 0 && !w.TabBar.isDragging());

  // --- Drag t2 left across t1 (unpinned group t1..t4) ---
  // t2 origin center = 450+? press at 450 (inside t2: 360..540). Slot centers: t1=270, t3=630, t4=810.
  press('t2', 450);
  check('D06 Mousedown activates the dragged tab immediately (Tabby habit)', state.active === 't2');
  moveTo(430); // dx=-20 → center 430; still right of t1 center 270 → no swap yet
  check('D07 Drag engages past threshold with live classes', w.TabBar.isDragging() && strip().classList.contains('ht-drag-live') && tabNode('t2').classList.contains('ht-drag-ghost') && !!floatNode() && d.documentElement.classList.contains('ht-drag-cursor'));
  check('D08 Floating card follows the pointer via transform (fixed layer, never clipped)', floatNode().style.transform.includes('translateX(-20px)') && w.getComputedStyle(floatNode()).position === 'fixed');
  // jsdom preserves var() in the background shorthand. The strip alone must
  // paint the translucent title color, even when siblings expose a new gap.
  check('D08a Drag strip fills the vacated slot with the window title background',
    w.getComputedStyle(strip()).background === 'var(--window-title-bg)' && w.getComputedStyle(tabNode('t2')).opacity === '0');
  check('D08b Floating tab uses the opaque title color above other labels',
    w.getComputedStyle(floatNode()).background === 'var(--bg3)');
  moveTo(260); // center 260 < t1 center 270 → t1 yields right by one tab width
  check('D09 Sibling yields with a full-width translate while floating card tracks pointer', tabNode('t1').style.transform === 'translateX(180px)' && floatNode().style.transform.includes('translateX(-190px)'));
  // Check the actual override because jsdom cannot resolve the individual
  // background variables of the inactive tabs against the title bar rule.
  const dragRule = [...q('#ht-tabbar-style').sheet.cssRules].find(rule => rule.selectorText === '#titlebar .ht-tabs.ht-drag-live .ht-tab');
  check('D09a Shifted tabs do not double-paint the translucent title background',
    dragRule?.style.background === 'transparent' && tabNode('t1').matches(dragRule.selectorText));
  check('D10 Render is frozen during drag (external activity cannot invalidate snapshot)', (w.TabBar.render(), domOrder().join(',') === 't0,t1,t2,t3,t4'));
  release(260);
  check('D11 Drop commits exactly one moveTab with remove-then-insert index', state.moves.length === 1 && state.moves[0][0] === 't2' && state.moves[0][1] === 1);
  check('D12 New order is t0,t2,t1,t3,t4 and drag state is fully cleaned', domOrder().join(',') === 't0,t2,t1,t3,t4' && !w.TabBar.isDragging() && !strip().classList.contains('ht-drag-live') && !d.documentElement.classList.contains('ht-drag-cursor') && !floatNode() && [...strip().querySelectorAll('.ht-tab')].every(el => !el.style.transform && !el.classList.contains('ht-drag-ghost')));
  check('D12a Drop restores the active tab and removes the strip background',
    w.getComputedStyle(tabNode('t2')).opacity === '1' && !tabNode('t1').matches(dragRule.selectorText) && w.getComputedStyle(strip()).background !== 'var(--window-title-bg)');

  // --- Drag to far right end (t2 → tail) ---
  restub();
  press('t2', 270); moveTo(320); // engage drag with a small horizontal move
  moveTo(1600); release(1600);  // then fling far past the last sibling
  check('D13 Drag past the last sibling lands at the tail', state.moves.at(-1)[0] === 't2' && state.moves.at(-1)[1] === 4 && domOrder().join(',') === 't0,t1,t3,t4,t2');

  // --- Escape cancels and restores ---
  restub();
  const before = domOrder().join(',');
  press('t3', 450); moveTo(100);
  check('D14 Escape precondition: drag is live and sibling shifted', w.TabBar.isDragging() && tabNode('t1').style.transform !== '');
  const esc = new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  w.dispatchEvent(esc);
  check('D15 Escape cancels the drag without committing moveTab', esc.defaultPrevented && !w.TabBar.isDragging() && state.moves.length === 2 && domOrder().join(',') === before && [...strip().querySelectorAll('.ht-tab')].every(el => !el.style.transform));
  release(100);
  check('D16 Mouseup after cancel is a no-op', state.moves.length === 2);

  // --- Window blur cancels ---
  restub();
  press('t4', 810); moveTo(300);
  w.dispatchEvent(new w.Event('blur'));
  check('D17 Window blur cancels the drag and restores order', !w.TabBar.isDragging() && state.moves.length === 2 && domOrder().join(',') === before);
  release(300);

  // --- Pinned tab reorders only within the pinned group ---
  // Pin t1 as well → pinned group [t0,t1]; drag t1 left over t0.
  state.pinned.add('t1'); tabs.t1.pinned = true; state.ids = ['t0', 't1', 't3', 't4', 't2']; w.TabBar.render(); restub();
  press('t1', 270); moveTo(20); release(20);
  check('D18 Pinned tab swaps within the pinned group', state.moves.at(-1)[0] === 't1' && state.moves.at(-1)[1] === 0 && domOrder().join(',') === 't1,t0,t3,t4,t2');
  // Unpinned t4 dragged far left clamps at the unpinned group head (index 2),
  // never crossing into the pinned group; t3 already at the head stays put.
  restub();
  const t3Rect = tabNode('t3').getBoundingClientRect();
  press('t3', t3Rect.left + 90); moveTo(-400); release(-400);
  check('D19a Tab already at group head commits no move when dragged further left', state.moves.length === 3 && domOrder().join(',') === 't1,t0,t3,t4,t2');
  restub();
  const t4Rect = tabNode('t4').getBoundingClientRect();
  press('t4', t4Rect.left + 90); moveTo(-400); release(-400);
  check('D19 Unpinned tab cannot cross before the pinned group', state.moves.at(-1)[0] === 't4' && state.moves.at(-1)[1] === 2 && domOrder().join(',') === 't1,t0,t4,t3,t2');
  state.pinned.delete('t1'); tabs.t1.pinned = false; w.TabBar.render(); restub();
  // displayOrder preserves raw order within each group: pinned t0 first,
  // then unpinned in raw sequence t1,t4,t3,t2.
  check('D19b Unpin restores plain display order', domOrder().join(',') === 't0,t1,t4,t3,t2');

  // --- Edge autoscroll while dragging ---
  const s = strip();
  let scrollValue = 0;
  Object.defineProperty(s, 'scrollLeft', { configurable: true, get: () => scrollValue, set: v => { scrollValue = v; } });
  const movesBeforeEdge = state.moves.length;
  // Pick whichever tab occupies index 3 (540..720) in the live DOM order.
  const edgeTarget = domOrder()[3];
  press(edgeTarget, 600); moveTo(490); // hover right edge zone (500-36)
  await frame(); await frame();
  check('D20 Hovering the right edge auto-scrolls the strip during drag', s.scrollLeft > 0 && w.TabBar.isDragging());
  check('D20a Edge scrolling keeps the fixed floating tab under the pointer', floatNode().style.transform === 'translateX(-110px)');
  release(490);
  const edgeCommitted = state.moves.length === movesBeforeEdge + 1;
  check('D21 Drop after autoscroll commits at most one valid move',
    state.moves.length <= movesBeforeEdge + 1 &&
    (!edgeCommitted || (state.moves.at(-1)[0] === edgeTarget && state.moves.at(-1)[1] >= 0 && state.moves.at(-1)[1] <= 4)));
  s.scrollLeft = 0;

  // --- Middle-click close still works; close button never starts a drag ---
  restub();
  const movesBeforeMid = state.moves.length;
  const orderNow = domOrder();
  const midTarget = orderNow[2]; // t3 or t4 depending on autoscroll drop; use live DOM position
  const midRect = tabNode(midTarget).getBoundingClientRect();
  mouse(tabNode(midTarget), 'mousedown', midRect.left + 90, 20, 1);
  check('D22 Middle-click closes the tab without starting a drag', !tabNode(midTarget) && state.ids.length === 4 && !w.TabBar.isDragging());
  restub();
  const xTarget = domOrder()[2];
  const x2 = tabNode(xTarget).querySelector('.ht-x');
  const xRect = tabNode(xTarget).getBoundingClientRect();
  mouse(x2, 'mousedown', xRect.left + 160); moveTo(xRect.left - 200); release(xRect.left - 200);
  check('D23 Pressing the close button never initiates a drag', !w.TabBar.isDragging() && state.moves.length === movesBeforeMid);
  mouse(x2, 'click', xRect.left + 160);
  check('D23b Close button still closes its tab', !tabNode(xTarget) && state.ids.length === 3 && state.moves.length === movesBeforeMid);

  // --- Context menu move-left / move-right entries share the moveTab contract ---
  restub();
  // Ensure a clean slate with a middle tab: t0 stays pinned, t1..t4 normal.
  state.pinned = new Set(['t0']);
  for (const id of ['t0', 't1', 't2', 't3', 't4']) {
    if (!tabs[id]) tabs[id] = { id, title: '会话 ' + id, session: { protocol: 'ssh', host: id + '.example' }, pinned: id === 't0' };
    else tabs[id].pinned = id === 't0';
  }
  state.ids = ['t0', 't1', 't2', 't3', 't4']; w.TabBar.render(); restub();
  // Pick a tab that is neither first nor last in its own pin group, so both
  // move entries are enabled regardless of earlier drag outcomes.
  const orderForMenu = domOrder();
  const menuTarget = orderForMenu.find(id => {
    const grp = orderForMenu.filter(x => !!tabs[x].pinned === !!tabs[id].pinned);
    const gi = grp.indexOf(id);
    return gi > 0 && gi < grp.length - 1;
  });
  const menuRect = tabNode(menuTarget).getBoundingClientRect();
  mouse(tabNode(menuTarget), 'contextmenu', menuRect.left + 90);
  await frame();
  const items = [...d.querySelectorAll('body > .ht-menu .mi')];
  const left = items.find(el => el.textContent.includes('左移标签'));
  const right = items.find(el => el.textContent.includes('右移标签'));
  check('D24 Context menu exposes keyboard-accessible move entries', !!left && !!right && !left.classList.contains('dis') && !right.classList.contains('dis'));
  left.click();
  const afterLeft = domOrder();
  check('D25 Menu move-left reorders through moveTab', state.moves.at(-1)[0] === menuTarget && afterLeft.indexOf(menuTarget) === orderForMenu.indexOf(menuTarget) - 1);
  restub();
  // First tab of the unpinned group: move-left disabled (cannot cross pinned),
  // move-right enabled.
  const firstNow = domOrder().find(id => !tabs[id].pinned);
  const firstRect = tabNode(firstNow).getBoundingClientRect();
  mouse(tabNode(firstNow), 'contextmenu', firstRect.left + 90); await frame();
  const items2 = [...d.querySelectorAll('body > .ht-menu .mi')];
  const left2 = items2.find(el => el.textContent.includes('左移标签'));
  const right2 = items2.find(el => el.textContent.includes('右移标签'));
  check('D26 First tab disables move-left but keeps move-right', left2.classList.contains('dis') && !right2.classList.contains('dis'));
  w.TabBar.closeMenu();

  // --- Repeated drags stay stable (no listener/state accumulation) ---
  restub();
  const movesBefore = state.moves.length;
  for (let i = 0; i < 3; i++) {
    const order = domOrder();
    // Drag the last tab of the unpinned group so a pinned head cannot block the move.
    const unpinned = order.filter(id => !tabs[id].pinned);
    const last = unpinned[unpinned.length - 1];
    const el = tabNode(last);
    const r = el.getBoundingClientRect();
    press(last, r.left + 90); moveTo(r.left - 400); release(r.left - 400);
    restub();
  }
  check('D27 Three consecutive drags each commit exactly one move', state.moves.length === movesBefore + 3 && !w.TabBar.isDragging());
  check('D28 No stray drag listeners remain (move after idle is inert)', (moveTo(10), !w.TabBar.isDragging() && state.moves.length === movesBefore + 3));

  // --- dispose during an active drag cleans everything ---
  restub();
  const dispTarget = domOrder()[2];
  const dispRect = tabNode(dispTarget).getBoundingClientRect();
  press(dispTarget, dispRect.left + 90); moveTo(dispRect.left - 300);
  w.TabBar.dispose();
  check('D29 Dispose cancels an active drag and removes global classes', !w.TabBar.isDragging() && !d.documentElement.classList.contains('ht-drag-cursor') && !q('.ht-tabs'));
  release(dispRect.left - 300);

  check('D30 No JavaScript errors were emitted', errors.length === 0);
  console.log('\nRESULT ' + checks.length + ' tab-drag checks passed, ' + errors.length + ' JavaScript errors');
  w.close();
})().catch(error => { console.error(error); try { w.close(); } catch {} process.exitCode = 1; });
