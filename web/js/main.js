// Haru 앱 시작점: 화면 구성, 보기 전환, 단축키, 데이터 갱신

import { get, setUnauthorizedHandler } from './api.js';
import { showLogin } from './auth.js';
import { addDays, iso, isoDT, parseDT, parseISO, sameDay, startOfDay, today } from './dates.js';
import { refreshDue } from './deadline.js';
import { showDayPopover, showEventPopover } from './details.js';
import { openEventEditor, saveMove } from './editor.js';
import { bindMemoPanel, closeMemos, focusMemo, loadMemos, refreshMemos, renderMemoPanel, setStuck, updateMemoTimes } from './memos.js';
import { startReminders } from './notify.js';
import { bindSearchField, openSearch } from './search.js';
import { openSettings } from './settings.js';
import { accountMenu, bindSidebar, openCalendarsSheet, renderSidebar, syncMini } from './sidebar.js';
import { bindRoutinePanel, openRoutineEditor, openRoutineHistory, renderRoutinePanel, showRoutineDay } from './routines.js';
import {
  applySettings, ensureDays, invalidateEvents, invalidateRoutineRecords, loadRoutines, loadTodos, nextRoutineReset, nowLocal, routinesLeft, state,
} from './store.js';
import { bindTodoPanel, openTodoEditor, renderTodoPanel, toggleTodo } from './todos.js';
import { closePopover, compact, debounce, dialog, esc, icon, isTyping, menu, toastError } from './ui.js';
import * as agendaView from './views/agenda.js';
import * as monthView from './views/month.js';
import * as weekView from './views/week.js';
import * as yearView from './views/year.js';

const VIEWS = ['day', 'week', 'month', 'year', 'agenda'];
/** 데스크톱 앱(WebView2) 안에서 실행 중인지 */
const desktop = typeof window.ipc?.postMessage === 'function';
const VIEW_LABEL = { year: '연', month: '월', week: '주', day: '일', agenda: '목록' };

const $app = document.getElementById('app');
const $view = document.getElementById('view');
const $title = document.getElementById('title');
const $sidebar = document.getElementById('sidebar');
const $panel = document.getElementById('todo-panel');
const $rpanel = document.getElementById('routine-panel');
const $mpanel = document.getElementById('memo-panel');

let seq = 0;
let cleanup = null;
const occurrences = new Map();

function viewModule(v) {
  return { year: yearView, month: monthView, agenda: agendaView }[v] || null;
}

function currentRange() {
  const v = state.view;
  if (v === 'week' || v === 'day') return weekView.range(v);
  return viewModule(v).range();
}

function titleText() {
  const v = state.view;
  if (v === 'week' || v === 'day') return weekView.title(v);
  return viewModule(v).title();
}

/** 본문 머리 제목: '2026년 12월'의 연도는 보통 굵기, 나머지는 굵게 (macOS 캘린더) */
function titleHTML() {
  const t = titleText();
  if (compact()) {
    // 좁은 화면: 연도는 왼쪽 위 '‹ 2026' 단추에 있으므로 큰 제목에서는 뺀다 (iPhone 캘린더)
    const short = t.replace(/^(\d{4})년 /, (m, y) => (state.view !== 'year' && (state.view === 'month' || Number(y) === today().getFullYear()) ? '' : m));
    return esc(short);
  }
  const m = t.match(/^(\d{4}년) (.+)$/);
  return m ? `${esc(m[1])} <b>${esc(m[2])}</b>` : `<b>${esc(t)}</b>`;
}

/** 좁은 화면 왼쪽 위 '‹ 위 단계' 단추: 월 → 연, 주·일 → 월 */
function upTarget() {
  const v = state.view;
  const d = state.cursor;
  if (v === 'month') return { view: 'year', label: `${d.getFullYear()}` };
  if (v === 'week' || v === 'day') return { view: 'month', label: `${d.getMonth() + 1}월` };
  return null;
}

/** 열린 인스펙터 (할 일·루틴·메모) 이름 또는 null */
function openPanel() {
  if (!$panel.hidden) return 'todos';
  if (!$rpanel.hidden) return 'routines';
  if (!$mpanel.hidden) return 'memos';
  return null;
}

/** 툴바 인스펙터 단추·탭 바 선택 표시를 열린 패널에 맞춘다 */
function syncPanels() {
  const p = openPanel();
  $app.classList.toggle('insp-open', !!p);
  document.querySelectorAll('[data-todos]').forEach((b) => b.setAttribute('aria-pressed', String(p === 'todos')));
  document.querySelectorAll('[data-routines]').forEach((b) => b.setAttribute('aria-pressed', String(p === 'routines')));
  document.querySelectorAll('[data-memos]').forEach((b) => b.setAttribute('aria-pressed', String(p === 'memos')));
  document.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String((p || 'calendar') === b.dataset.tab)));
}

function writeHash() {
  const h = `#/${state.view}/${iso(state.cursor)}`;
  if (location.hash !== h) history.replaceState(null, '', h);
}

/** 데스크톱 위젯에 바뀐 내용을 알림 (설정 저장 지연을 고려해 조금 늦게) */
let desktopTimer = null;
function notifyDesktop() {
  if (!desktop) return;
  clearTimeout(desktopTimer);
  desktopTimer = setTimeout(() => window.ipc.postMessage('{"cmd":"changed"}'), 600);
}

/** 메모만 바뀌었을 때: 바탕화면 메모 창에만 알린다 (위젯은 그대로) */
let memoTimer = null;
function notifyMemos() {
  if (!desktop) return;
  clearTimeout(memoTimer);
  memoTimer = setTimeout(() => window.ipc.postMessage('{"cmd":"changed","what":"memos"}'), 300);
}

function readHash(hash = location.hash) {
  const m = hash.match(/^#\/(year|month|week|day|agenda)(?:\/(\d{4}-\d{2}-\d{2}))?/);
  if (!m) return null;
  return { view: m[1], date: m[2] ? parseISO(m[2]) : null };
}

function renderChrome() {
  $title.innerHTML = titleHTML();
  document.title = `${titleText()} · Haru`;
  document.querySelectorAll('[data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === state.view)));
  const open = state.todos.filter((t) => t.due_date && t.due_date <= iso(today())).length;
  document.querySelectorAll('[data-badge]').forEach((badge) => {
    badge.textContent = open ? String(open) : '';
    badge.hidden = !open;
  });
  document.querySelectorAll('[data-todos]').forEach((b) => b.setAttribute('aria-label', open ? `할 일, 오늘까지 ${open}개` : '할 일'));
  const left = routinesLeft();
  document.querySelectorAll('[data-rbadge]').forEach((rbadge) => {
    rbadge.textContent = left ? String(left) : '';
    rbadge.hidden = !left;
  });
  document.querySelectorAll('[data-routines]').forEach((b) => b.setAttribute('aria-label', left ? `루틴, ${left}개 남음` : '루틴'));
  const up = upTarget();
  const $up = document.querySelector('[data-up]');
  $up.hidden = !up;
  if (up) {
    $up.innerHTML = `${icon('chevL')}<span>${esc(up.label)}</span>`;
    $up.setAttribute('aria-label', `${up.label} ${up.view === 'year' ? '연' : '월'} 보기로`);
  }
  // 이동 단추 이름: 보기에 맞게 (이전 달·다음 주 …)
  const unit = { year: '해', month: '달', week: '주', day: '날', agenda: '30일' }[state.view];
  document.querySelectorAll('[data-nav="-1"]').forEach((b) => b.setAttribute('aria-label', state.view === 'agenda' ? '이전 30일' : `이전 ${unit}`));
  document.querySelectorAll('[data-nav="1"]').forEach((b) => b.setAttribute('aria-label', state.view === 'agenda' ? '다음 30일' : `다음 ${unit}`));
  syncPanels();
  renderSidebar($sidebar, app, currentRange());
  writeHash();
}

async function render({ keepPopover = false } = {}) {
  const token = ++seq;
  if (!keepPopover) closePopover();
  renderChrome();
  if (cleanup) {
    cleanup();
    cleanup = null;
  }
  try {
    let c;
    const v = state.view;
    if (v === 'week' || v === 'day') c = await weekView.render($view, app, token, v);
    else c = await viewModule(v).render($view, app, token);
    if (token === seq) cleanup = c;
    else c?.();
  } catch (e) {
    if (token === seq) toastError(e);
  }
  if (!$panel.hidden) renderTodoPanel($panel, app);
  if (!$rpanel.hidden) renderRoutinePanel($rpanel);
}

const app = {
  stale: (token) => token !== seq,
  range: currentRange,
  rerender: render,
  registerEvents(list, merge = false) {
    if (!merge) occurrences.clear();
    for (const o of list) occurrences.set(o.key, o);
  },
  occurrence: (key) => occurrences.get(key),

  go(date, view) {
    if (view) state.view = view;
    state.cursor = startOfDay(date);
    state.selected = startOfDay(date);
    if (state.view === 'agenda') agendaView.resetSpan();
    syncMini(state.cursor);
    render();
  },
  step(dir) {
    const v = state.view;
    let d;
    if (v === 'week' || v === 'day') d = weekView.step(v, dir);
    else d = viewModule(v).step(dir);
    state.cursor = d;
    if (v === 'month') {
      const t0 = today();
      state.selected = t0.getFullYear() === d.getFullYear() && t0.getMonth() === d.getMonth() ? t0 : d;
    } else state.selected = d;
    syncMini(d);
    render();
  },
  revealDate(d) {
    const [a, b] = currentRange();
    if (d < a || d > b) app.go(d);
  },

  newEvent(prefill = {}, opts = {}) {
    if (!prefill.start && state.view !== 'year') {
      const base = state.view === 'month' && compact() ? state.selected : null;
      if (base && !sameDay(base, today())) prefill.start = new Date(base.getFullYear(), base.getMonth(), base.getDate(), 9);
    }
    openEventEditor(app, { prefill, ...opts });
  },
  /** 새 마감 (n시까지 할 일). prefill: { title, due_date, due_time, calendar_id, notes } */
  newDeadline(prefill = {}, opts = {}) {
    openTodoEditor(app, null, prefill, opts);
  },
  showEvent(key, anchor) {
    const occ = occurrences.get(key);
    if (occ) showEventPopover(app, occ, anchor);
  },
  showDay(date, anchor) {
    showDayPopover(app, date, anchor).catch(toastError);
  },
  async focusEvent(id, date) {
    const view = state.view === 'year' || state.view === 'agenda' ? 'month' : state.view;
    app.go(date, view);
    // 렌더링이 끝나면 해당 일정 팝오버 열기
    const started = seq;
    for (let i = 0; i < 40 && started === seq; i++) {
      await new Promise((r) => setTimeout(r, 50));
      const el = [...$view.querySelectorAll('[data-key]')].find((n) => {
        const k = n.dataset.key;
        return k === String(id) || k === `${id}:${iso(date)}`;
      });
      if (el) return app.showEvent(el.dataset.key, el);
    }
  },
  moveEventByDays(key, days) {
    const o = occurrences.get(key);
    if (!o || !days) return;
    const s = addDays(parseDT(o.start), days);
    const e = addDays(parseDT(o.end), days);
    saveMove(app, o, o.all_day ? iso(s) : isoDT(s), o.all_day ? iso(e) : isoDT(e));
  },
  moveEventTo(key, start, end) {
    const o = occurrences.get(key);
    if (!o) return;
    saveMove(app, o, isoDT(start), isoDT(end));
  },
  eventsChanged() {
    invalidateEvents();
    render();
    notifyDesktop();
  },

  toggleTodo: (id) => toggleTodo(app, id),
  editTodo: (id) => openTodoEditor(app, id),
  todosChanged() {
    render();
    notifyDesktop();
  },
  toggleTodoPanel(open = $panel.hidden) {
    $panel.hidden = !open;
    state.todoPanel = open;
    if (open) {
      $rpanel.hidden = true;
      app.toggleMemoPanel(false, { quiet: true });
      renderTodoPanel($panel, app);
    }
    syncPanels();
    // 월 보기는 너비가 바뀌면 다시 배치
    render();
  },

  // ── 루틴 ──
  toggleRoutinePanel(open = $rpanel.hidden) {
    $rpanel.hidden = !open;
    if (open) {
      $panel.hidden = true;
      state.todoPanel = false;
      app.toggleMemoPanel(false, { quiet: true });
      renderRoutinePanel($rpanel);
    }
    syncPanels();
    render();
  },

  // ── 메모 ──
  /** quiet: 다른 패널을 열면서 닫을 때 (다시 그리기는 그쪽에서) */
  toggleMemoPanel(open = $mpanel.hidden, { quiet = false } = {}) {
    const wasOpen = !$mpanel.hidden;
    $mpanel.hidden = !open;
    if (open) {
      $panel.hidden = true;
      state.todoPanel = false;
      $rpanel.hidden = true;
      renderMemoPanel($mpanel);
    } else if (wasOpen) {
      closeMemos().catch(() => {});
    }
    syncPanels();
    if (!quiet && open !== wasOpen) render();
  },
  /** 모든 인스펙터 닫기 (좁은 화면의 '캘린더' 탭) */
  closePanels() {
    const was = openPanel();
    $panel.hidden = true;
    state.todoPanel = false;
    $rpanel.hidden = true;
    app.toggleMemoPanel(false, { quiet: true });
    syncPanels();
    if (was) render();
  },
  /** 새 일정·마감 (툴바·위 막대의 '+'): 고른 날짜로 */
  newItem() {
    const d = state.view === 'month' || state.view === 'day' ? state.selected : today();
    app.newEvent(sameDay(d, today()) ? {} : { start: new Date(d.getFullYear(), d.getMonth(), d.getDate(), 9) });
  },
  /** 사이드바 보이기·가리기 (넓은 화면은 자리 차지, 중간 너비는 위에 떠서) */
  toggleSidebar() {
    if (window.matchMedia('(min-width: 1180px)').matches) {
      const hidden = !$app.classList.contains('side-hidden');
      $app.classList.toggle('side-hidden', hidden);
      try {
        localStorage.setItem('haru.sidebar', hidden ? 'hidden' : 'shown');
      } catch {}
      document.querySelector('[data-side-toggle]')?.setAttribute('aria-label', hidden ? '사이드바 보기' : '사이드바 가리기');
      render();
    } else {
      $app.classList.toggle('side-open');
    }
  },
  openShortcuts() {
    openShortcuts();
  },
  /** 메모 패널을 열고 그 메모로 (처음 여는 것이면 불러온 뒤) */
  async openMemo(id) {
    app.toggleMemoPanel(true);
    if (focusMemo($mpanel, id)) return;
    try {
      await loadMemos();
      renderMemoPanel($mpanel, { force: true });
      focusMemo($mpanel, id);
    } catch (e) {
      toastError(e);
    }
  },
  memosChanged() {
    notifyMemos();
  },
  /** 루틴이나 기록이 바뀌었을 때 (keepPopover: 열린 팝오버는 그대로) */
  routinesChanged({ keepPopover = false } = {}) {
    invalidateRoutineRecords();
    render({ keepPopover });
    notifyDesktop();
  },
  showRoutineDay(date, anchor) {
    showRoutineDay(app, date, anchor).catch(toastError);
  },
  openRoutineEditor: (r) => openRoutineEditor(app, r),
  openRoutineHistory: (id) => openRoutineHistory(app, id),

  settingsChanged() {
    applySettings();
    render();
    notifyDesktop();
  },
  calendarsChanged() {
    render();
    notifyDesktop();
  },
  async reloadAll() {
    await reloadData();
    notifyDesktop();
  },
  openSettings: (tab) => openSettings(app, tab),
  closeNav() {
    $app.classList.remove('side-open');
  },
};

const SHORTCUTS = [
  ['보기', [['Y', '연'], ['M', '월'], ['W', '주'], ['D', '일'], ['A 또는 L', '목록']]],
  ['이동', [['T', '오늘'], ['← 또는 K', '이전'], ['→ 또는 J', '다음']]],
  ['만들기·찾기', [['N 또는 C', '새 일정 또는 마감'], ['/ 또는 Ctrl+F', '검색'], ['Ctrl+,', '설정']]],
  ['인스펙터', [['X', '할 일'], ['R', '루틴'], ['E', '메모'], ['Ctrl+Alt+S', '사이드바']]],
];

function openShortcuts() {
  dialog({
    title: '키보드 단축키',
    className: 'small shortcuts',
    body: SHORTCUTS.map(
      ([h, list]) => `<section class="group"><h3 class="group-head">${h}</h3><div class="group-list">${list
        .map(([k, l]) => `<div class="group-row"><span class="row-text">${l}</span><kbd>${esc(k)}</kbd></div>`)
        .join('')}</div></section>`,
    ).join(''),
  });
}

async function reloadData() {
  const [settings, calendars] = await Promise.all([get('/api/settings'), get('/api/calendars')]);
  state.settings = settings;
  state.calendars = calendars;
  applySettings();
  invalidateEvents();
  invalidateRoutineRecords();
  await Promise.all([loadTodos(), loadRoutines().catch(() => {}), refreshMemos($mpanel).catch(() => {})]);
  render();
}

/** 위젯 등에서 보낸 이동 요청: #/new/날짜, #/event/ID/날짜, #/todo/ID, #/settings, #/보기/날짜 */
function handleAction(hash) {
  let m;
  if ((m = hash.match(/^#\/new\/(\d{4}-\d{2}-\d{2})$/))) {
    const d = parseISO(m[1]);
    app.go(d, state.view === 'year' || state.view === 'agenda' ? 'month' : state.view);
    app.newEvent(sameDay(d, today()) ? {} : { start: new Date(d.getFullYear(), d.getMonth(), d.getDate(), 9) });
  } else if ((m = hash.match(/^#\/event\/(\d+)\/(\d{4}-\d{2}-\d{2})$/))) {
    app.focusEvent(Number(m[1]), parseISO(m[2]));
  } else if ((m = hash.match(/^#\/todo\/(\d+)$/))) {
    app.editTodo(Number(m[1]));
  } else if (hash === '#/settings') {
    app.openSettings();
  } else if (hash === '#/routines') {
    app.toggleRoutinePanel(true);
  } else if ((m = hash.match(/^#\/routine\/(\d+)$/))) {
    app.toggleRoutinePanel(true);
    app.openRoutineHistory(Number(m[1]));
  } else if (hash === '#/routines/new') {
    app.toggleRoutinePanel(true);
    app.openRoutineEditor();
  } else if (hash === '#/memos') {
    app.toggleMemoPanel(true);
  } else if ((m = hash.match(/^#\/memo\/(\d+)$/))) {
    app.openMemo(Number(m[1]));
  } else {
    const h = readHash(hash);
    if (!h) return false;
    app.go(h.date || state.cursor, h.view);
  }
  return true;
}

function buildShell() {
  document.querySelectorAll('[data-icon]').forEach((el) => {
    el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon));
  });
  const seg = VIEWS.map((v) => `<button type="button" data-view="${v}" aria-pressed="false">${VIEW_LABEL[v]}</button>`).join('');
  document.querySelectorAll('.view-switch').forEach((el) => (el.innerHTML = seg));

  // 사이드바: 넓은 화면에서 가려 두었으면 그대로
  try {
    if (localStorage.getItem('haru.sidebar') === 'hidden') {
      $app.classList.add('side-hidden');
      document.querySelector('[data-side-toggle]')?.setAttribute('aria-label', '사이드바 보기');
    }
  } catch {}
  bindSearchField(app, document.querySelector('[data-search-field] input'));

  document.addEventListener('click', (e) => {
    const t = e.target.closest(
      '[data-view], [data-nav], [data-today], [data-search], [data-todos], [data-routines], [data-memos], [data-settings], [data-side-toggle], [data-new-item], [data-more], [data-up], [data-tab]',
    );
    if (!t || t.closest('.sidebar, .todo-panel, dialog, .popover')) return;
    if (t.dataset.view) app.go(state.cursor, t.dataset.view);
    else if (t.dataset.nav) app.step(Number(t.dataset.nav));
    else if (t.hasAttribute('data-today')) app.go(today());
    else if (t.hasAttribute('data-search')) openSearch(app, { onClose: syncPanels });
    else if (t.hasAttribute('data-todos')) app.toggleTodoPanel();
    else if (t.hasAttribute('data-routines')) app.toggleRoutinePanel();
    else if (t.hasAttribute('data-memos')) app.toggleMemoPanel();
    else if (t.hasAttribute('data-settings')) app.openSettings();
    else if (t.hasAttribute('data-side-toggle')) app.toggleSidebar();
    else if (t.hasAttribute('data-new-item')) app.newItem();
    else if (t.hasAttribute('data-up')) {
      const up = upTarget();
      if (up) app.go(state.cursor, up.view);
    } else if (t.hasAttribute('data-more')) {
      menu(t, [
        { label: '캘린더 표시…', act: () => openCalendarsSheet(app) },
        { label: '연 보기', act: () => app.go(state.cursor, 'year') },
        '-',
        { label: '설정…', act: () => app.openSettings() },
      ], { label: '더 보기' });
    } else if (t.dataset.tab) {
      const tab = t.dataset.tab;
      if (tab === 'calendar') app.closePanels();
      else if (tab === 'todos') app.toggleTodoPanel(true);
      else if (tab === 'routines') app.toggleRoutinePanel(true);
      else if (tab === 'memos') app.toggleMemoPanel(true);
    }
  });
  // 위에 뜬 사이드바(중간 너비): 바깥을 누르면 닫기
  $app.addEventListener('click', (e) => {
    if ($app.classList.contains('side-open') && !e.target.closest('.sidebar') && !e.target.closest('[data-side-toggle]')) app.closeNav();
  });
  bindSidebar($sidebar, app);
  bindTodoPanel($panel, app);
  bindRoutinePanel($rpanel, app);
  bindMemoPanel($mpanel, app);

  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    // Ctrl+, 설정 · Ctrl+F 검색 · Ctrl+Alt+S 사이드바 (대화상자가 열려 있지 않을 때)
    if (mod && !document.querySelector('dialog[open]')) {
      if (e.key === ',') {
        e.preventDefault();
        app.openSettings();
        return;
      }
      if (e.key.toLowerCase() === 'f' && !e.altKey) {
        e.preventDefault();
        openSearch(app, { onClose: syncPanels });
        return;
      }
      if (e.key.toLowerCase() === 's' && e.altKey) {
        e.preventDefault();
        app.toggleSidebar();
        return;
      }
    }
    if (isTyping(e) || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return;
    const k = e.key;
    const map = { y: 'year', m: 'month', w: 'week', d: 'day', a: 'agenda', l: 'agenda' };
    if (map[k.toLowerCase()]) app.go(state.cursor, map[k.toLowerCase()]);
    else if (k === 't' || k === 'T') app.go(today());
    else if (k === 'ArrowLeft' || k === 'k' || k === 'p') app.step(-1);
    else if (k === 'ArrowRight' || k === 'j') app.step(1);
    else if (k === 'c' || k === 'n') app.newItem();
    else if (k === '/') {
      e.preventDefault();
      openSearch(app, { onClose: syncPanels });
    } else if (k === 'x') app.toggleTodoPanel();
    else if (k === 'r') app.toggleRoutinePanel();
    else if (k === 'e') app.toggleMemoPanel();
    else return;
    e.preventDefault();
  });

  // 모바일: 좌우로 밀어서 이전/다음
  let touch = null;
  $view.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length !== 1) return;
      touch = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() };
    },
    { passive: true },
  );
  $view.addEventListener(
    'touchend',
    (e) => {
      if (!touch) return;
      const dx = e.changedTouches[0].clientX - touch.x;
      const dy = e.changedTouches[0].clientY - touch.y;
      const fast = Date.now() - touch.t < 600;
      touch = null;
      if (fast && Math.abs(dx) > 70 && Math.abs(dx) > 2 * Math.abs(dy) && state.view !== 'agenda') app.step(dx < 0 ? 1 : -1);
    },
    { passive: true },
  );

  let lastWidthClass = compact();
  window.addEventListener(
    'resize',
    debounce(() => {
      const narrow = compact();
      if (state.view === 'month' || narrow !== lastWidthClass) render();
      lastWidthClass = narrow;
      if (window.matchMedia('(min-width: 1180px)').matches) $app.classList.remove('side-open');
    }, 160),
  );

  // 다른 기기에서 바뀐 내용 반영 + 날짜가 바뀌면 다시 그리기
  let lastSync = Date.now();
  let lastDay = iso(today());
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible') return;
    if (Date.now() - lastSync > 60000 || iso(today()) !== lastDay) {
      lastSync = Date.now();
      lastDay = iso(today());
      invalidateEvents();
      invalidateRoutineRecords();
      await Promise.all([loadTodos().catch(() => {}), loadRoutines().catch(() => {}), refreshMemos($mpanel).catch(() => {})]);
      render();
    }
  });
  // 루틴 초기화 시각이 지나면 체크를 풀고 지난 기간을 기록으로 (패널·배지·캘린더 다시 그리기)
  // 마감까지 남은 시간도 이때 고쳐 쓴다
  setInterval(async () => {
    refreshDue(document);
    updateMemoTimes($mpanel);
    const next = nextRoutineReset();
    const routinePanelOpen = !$rpanel.hidden;
    if (next && next <= nowLocal()) {
      await loadRoutines().catch(() => {});
      app.routinesChanged({ keepPopover: true });
    } else if (routinePanelOpen && !$rpanel.contains(document.activeElement)) {
      renderRoutinePanel($rpanel); // 남은 시간 표시 갱신
    }
  }, 30000);
  window.addEventListener('hashchange', () => {
    const h = readHash();
    if (h && (h.view !== state.view || (h.date && iso(h.date) !== iso(state.cursor)))) app.go(h.date || state.cursor, h.view);
  });
}

async function startApp() {
  const initialHash = location.hash;
  const routinesLoaded = loadRoutines().catch(() => []);
  const [settings, calendars] = await Promise.all([get('/api/settings'), get('/api/calendars'), loadTodos(), routinesLoaded]);
  state.settings = settings;
  state.calendars = calendars;
  applySettings();
  const h = readHash();
  state.view = h?.view || settings.default_view;
  if (h?.date) {
    state.cursor = h.date;
    state.selected = h.date;
  }
  syncMini(state.cursor);
  document.getElementById('login').hidden = true;
  $app.hidden = false;
  buildShell();
  const t = today();
  ensureDays(addDays(t, -400), addDays(t, 400)).catch(() => {});
  await render();
  if (initialHash && !readHash(initialHash)) handleAction(initialHash);
  if (desktop) {
    // 데스크톱 앱: 알림은 늘 떠 있는 위젯이 보내고, 오프라인 캐시는 필요 없다
    window.haruOpen = (hash) => {
      closePopover();
      if (!handleAction(String(hash || ''))) app.go(today());
    };
    window.haruRefresh = (what) => (what === 'memos' ? refreshMemos($mpanel) : reloadData()).catch(() => {});
    // 바탕화면에 붙인 메모 (데스크톱 앱이 알려 준다)
    window.haruNotes = (ids) => setStuck(ids);
    window.ipc.postMessage('{"cmd":"notes"}');
    notifyDesktop();
    return;
  }
  startReminders();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
}

async function boot() {
  let me;
  try {
    me = await get('/api/auth/me', { quiet: true });
  } catch (e) {
    document.body.innerHTML = `<p style="padding:40px;font-family:sans-serif">서버에 연결할 수 없습니다: ${e.message}</p>`;
    return;
  }
  state.me = me;
  setUnauthorizedHandler(() => location.reload());
  if (!me.user) {
    const root = document.getElementById('login');
    root.hidden = false;
    showLogin(root, me, async () => {
      state.me = await get('/api/auth/me');
      startApp().catch(toastError);
    });
    return;
  }
  await startApp();
}

boot().catch(toastError);

