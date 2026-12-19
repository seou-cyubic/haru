// Haru 바탕화면 위젯 — Apple 위젯처럼 하는 일마다 하나씩:
//   widget.html?kind=agenda    오늘 날짜를 제목으로 한 달력 (일정은 점, 마감은 고리) · 고른 날의 공휴일·일정 · 남은 마감
//   widget.html?kind=routines  오늘의 루틴 체크·숫자 기록
// 위젯 설정은 오른쪽 클릭 메뉴의 '위젯 편집…'에서. 데스크톱 앱(WebView2) 안에서는 window.ipc로
// 창 이동·크기·고정·알림을 요청한다.

import { get, post } from './api.js';
import { addDays, addMonths, diffDays, fmtDateShort, fmtTime, iso, monthWeeks, parseDT, parseISO, sameDay, today, WD, weekdayNames } from './dates.js';
import { dayWord, dueAt, dueKey, isDeadline, isLate, leftOf, refreshDue, whenText } from './deadline.js';
import { newStickyMemo } from './memos.js';
import { startReminders } from './notify.js';
import { parseQuick } from './quick.js';
import { bindRoutineRows, keepFocus, routineRowHTML, routineSlots } from './routines.js';
import {
  applySettings, dateClass, dayInfo, ensureDays, eventColor, holidayName, invalidateEvents, invalidateRoutineRecords,
  isCalendarVisible, loadEvents, loadRoutines, loadTodos, lunarLong, nextRoutineReset, nowLocal, state, todoColor, visibleHolidays,
} from './store.js';
import { quickAdd } from './todos.js';
import { esc, icon, on, toast, toastError } from './ui.js';

const desktop = typeof window.ipc?.postMessage === 'function';
const ipc = (cmd, extra = {}) => desktop && window.ipc.postMessage(JSON.stringify({ cmd, ...extra }));
const KIND = new URLSearchParams(location.search).get('kind') === 'routines' ? 'routines' : 'agenda';
document.documentElement.dataset.kind = KIND;
document.title = KIND === 'routines' ? 'Haru 루틴 위젯' : 'Haru 일정 위젯';

const $w = document.getElementById('w');
const ALPHA_KEY = `haru.widget.alpha.${KIND}`;
const ALPHAS = [100, 90, 80, 70];
const GROUP = { daily: '매일', weekly: '매주', monthly: '매월' };
const DAY = 86400000;

let cursor = today(); // 보이는 달 (일정 위젯)
let selected = today(); // 고른 날 (일정 위젯)
let events = [];
let seq = 0;
let booted = false;
let pinned = false;
let lastDay = iso(today());
let lastSync = Date.now();
let listKey = '';

const $ = (id) => document.getElementById(id);

// ───────── 데스크톱 연결 ─────────

/** 캘린더 창 열기 (path: '#/day/2026-12-19' 같은 이동 경로) */
function openMain(path = '') {
  if (desktop) ipc('open', { path });
  else window.open(`/${path}`, 'haru-main');
}

/** 다른 창(캘린더·다른 위젯)에 바뀐 내용을 알림 */
function changed() {
  ipc('changed');
}

function readAlpha() {
  try {
    const v = Number(localStorage.getItem(ALPHA_KEY) ?? localStorage.getItem('haru.widget.alpha'));
    return ALPHAS.includes(v) ? v : 90;
  } catch {
    return 90;
  }
}

function applyAlpha(v = readAlpha()) {
  document.documentElement.style.setProperty('--w-alpha', `${v}%`);
}

// ───────── 틀 ─────────

function shell() {
  if (KIND === 'routines') {
    $w.innerHTML = `
      <header class="wr-head">
        <h1>루틴</h1>
        <span class="wr-sum" id="wr-sum"></span>
      </header>
      <div class="wr-list" id="wr-list"></div>
      <p class="w-foot" id="w-foot" hidden></p>
      <span class="w-grip" aria-hidden="true"></span>`;
    return;
  }
  $w.innerHTML = `
    <header class="wa-head">
      <div class="wa-title">
        <h1 class="wa-t" id="wa-t"></h1>
        <span class="wa-back" id="wa-back"></span>
        <span class="wa-mnav">
          <button type="button" data-step="-1" aria-label="이전 달">${icon('chevL')}</button>
          <button type="button" data-step="1" aria-label="다음 달">${icon('chevR')}</button>
        </span>
      </div>
      <section class="wa-month" aria-label="달력">
        <div class="wa-grid" id="wa-grid" role="grid"></div>
      </section>
    </header>
    <div class="wa-rule"></div>
    <div class="wa-body" id="wa-body">
      <div class="wa-sec"><span class="wa-sh" id="wa-sh">오늘 일정</span><span id="wa-today"></span>
        <button type="button" class="w-add" data-new aria-label="새 일정" title="새 일정">${icon('plus')}</button></div>
      <div class="wa-list" id="wa-list"></div>
      <div class="wa-sec"><span class="wa-sh">마감</span><span class="wa-cnt" id="wa-dcnt"></span>
        <button type="button" class="w-add" data-quick aria-label="새 마감·할 일" title="새 마감·할 일">${icon('plus')}</button></div>
      <div class="wa-list" id="wa-dues"></div>
    </div>
    <form class="wq" id="wq" autocomplete="off" hidden>
      <label class="wq-field">${icon('plus')}<input name="q" maxlength="300" placeholder="예: 보고서 6시까지" aria-label="빠른 추가"></label>
      <div class="wq-line"><span class="wq-token" id="wq-token"></span><button type="button" class="wq-more" data-new>자세히…</button></div>
    </form>
    <span class="w-grip" aria-hidden="true"></span>`;
}

// ───────── 일정 위젯 ─────────

/** 일정이 걸친 날짜 범위 [시작일, 마지막 날] (자정에 끝나는 일정은 전날까지) */
function spanOf(o) {
  const s = parseISO(o.start);
  let e = parseISO(o.end);
  if (!o.all_day && o.end.length > 10) {
    const ed = parseDT(o.end);
    if (ed.getHours() === 0 && ed.getMinutes() === 0 && diffDays(s, e) >= 1) e = addDays(e, -1);
  }
  return [s, e < s ? s : e];
}

function openTodos() {
  return state.todos.filter((x) => !x.done && isCalendarVisible(x.calendar_id));
}

/** 달력에 보이는 달이 이번 달인지 */
function onThisMonth() {
  const t = today();
  return cursor.getFullYear() === t.getFullYear() && cursor.getMonth() === t.getMonth();
}

/** 제목: 이번 달이면 '12월 20일 일요일', 다른 달로 넘기면 그 달 이름과 '오늘' 단추 */
function renderHead() {
  const t = today();
  const h = $('wa-t');
  const here = onThisMonth();
  if (here) {
    const info = dayInfo(iso(t));
    h.innerHTML = `${t.getMonth() + 1}월 ${t.getDate()}일 <span class="wd">${WD[t.getDay()]}요일</span>`;
    h.title = [lunarLong(info), ...visibleHolidays(info).map(holidayName)].filter(Boolean).join(' · ');
  } else {
    h.textContent = cursor.getFullYear() === t.getFullYear() ? `${cursor.getMonth() + 1}월` : `${cursor.getFullYear()}년 ${cursor.getMonth() + 1}월`;
    h.removeAttribute('title');
  }
  $('wa-back').innerHTML = here ? '' : '<button type="button" class="w-cap" data-today>오늘</button>';
}

/**
 * 달력 표시: 날짜마다 일정이 있으면 ev, 끝내지 않은 마감·할 일이 있으면 due,
 * 그중 기한이 지난 것이 있으면 late. 개수는 세지 않는다.
 */
function dayMarks(from, to) {
  const marks = new Map();
  const mark = (k, kind) => {
    const m = marks.get(k) || {};
    m[kind] = true;
    marks.set(k, m);
  };
  for (const o of events) {
    const [a, b] = spanOf(o);
    for (let d = a < from ? from : a; d <= b && d <= to; d = addDays(d, 1)) mark(iso(d), 'ev');
  }
  const now = new Date();
  for (const x of openTodos()) if (x.due_date) mark(x.due_date, isLate(x, now) ? 'late' : 'due');
  return marks;
}

let gridHTML = '';

function renderGrid(weeks) {
  const s = state.settings;
  const marks = dayMarks(weeks[0][0], weeks.at(-1)[6]);
  const t = today();
  const dow = weekdayNames(s.week_start)
    .map((n, i) => {
      const wd = (i + s.week_start) % 7;
      const c = s.color_weekends ? (wd === 0 ? 'c-sun' : wd === 6 ? 'c-sat' : '') : '';
      return `<span class="dow ${c}" role="columnheader">${n}</span>`;
    })
    .join('');
  const cells = weeks
    .flat()
    .map((d) => {
      const k = iso(d);
      const info = dayInfo(k);
      const cls = ['wa-cell', dateClass(d, info)];
      if (d.getMonth() !== cursor.getMonth()) cls.push('out');
      if (sameDay(d, t)) cls.push('today');
      if (sameDay(d, selected) && !sameDay(d, t)) cls.push('sel');
      const names = visibleHolidays(info).map(holidayName);
      // 일정은 채운 점, 마감·할 일은 빈 고리 (지난 것은 빨간 고리)
      const m = marks.get(k) || {};
      const mk = [m.ev ? '<i class="mk-ev"></i>' : '', m.late ? '<i class="mk-late"></i>' : m.due ? '<i class="mk-due"></i>' : ''].join('');
      const said = [m.ev && '일정 있음', m.late ? '지난 마감 있음' : m.due && '마감 있음'].filter(Boolean);
      const label = `${d.getMonth() + 1}월 ${d.getDate()}일 ${WD[d.getDay()]}요일${[...names, ...said].map((x) => `, ${x}`).join('')}`;
      return `<button type="button" class="${cls.join(' ')}" data-date="${k}" role="gridcell" aria-selected="${sameDay(d, selected)}"
        aria-label="${esc(label)}"${names.length ? ` title="${esc(names.join(' · '))}"` : ''}><span class="n">${d.getDate()}</span><span class="mk" aria-hidden="true">${mk}</span></button>`;
    })
    .join('');
  // 같은 모습이면 다시 그리지 않는다 (마우스를 올린 칸이 깜박이지 않게)
  const html = dow + cells;
  const grid = $('wa-grid');
  if (html !== gridHTML || !grid.firstChild) {
    grid.innerHTML = html;
    gridHTML = html;
  }
  grid.dataset.rows = String(weeks.length);
}

function timeLabel(o, d) {
  if (o.all_day) return '하루 종일';
  const s = parseDT(o.start);
  const e = parseDT(o.end);
  if (sameDay(s, d) && sameDay(e, d)) return `${fmtTime(s, true)} – ${fmtTime(e, true)}`;
  if (sameDay(s, d)) return `${fmtTime(s, true)}부터`;
  if (sameDay(e, d)) return `${fmtTime(e, true)}까지`;
  return '하루 종일';
}

function dayItems(d) {
  const k = iso(d);
  const t = today();
  const isToday = sameDay(d, t);
  const evs = events
    .filter((o) => {
      const [a, b] = spanOf(o);
      return a <= d && d <= b;
    })
    .sort((x, y) => (x.all_day === y.all_day ? x.start.localeCompare(y.start) : x.all_day ? -1 : 1));
  const todos = openTodos()
    .filter((x) => x.due_date && (x.due_date === k || (isToday && x.due_date < k)))
    .sort((a, b) => a.due_date.localeCompare(b.due_date) || (a.due_time || '99').localeCompare(b.due_time || '99') || b.priority - a.priority);
  return { evs, todos };
}

/** 끝내지 않은 마감·할 일: 지난 것 → 가까운 것 → 날짜 없는 것 */
function openDues() {
  const key = (x) => (x.due_date ? `${x.due_date} ${x.due_time || '99:99'}` : '9999');
  return openTodos().sort((a, b) => key(a).localeCompare(key(b)) || b.priority - a.priority);
}

function dueMeta(x) {
  const t = today();
  if (!x.due_date) return '';
  if (isDeadline(x)) {
    const { text, level } = leftOf(dueAt(x));
    return `${esc(whenText(x, { compact: true }))}${level ? ` · <b class="left due-${level}" data-due="${dueKey(x)}" data-left>${esc(text)}</b>` : ''}`;
  }
  const d = parseISO(x.due_date);
  const n = diffDays(t, d);
  if (n < 0) return `<b class="left due-late">${-n}일 지남</b>`;
  return esc(dayWord(d));
}

function renderList() {
  const s = state.settings;
  const k = iso(selected);
  const t = today();
  const info = dayInfo(k);
  const n = diffDays(t, selected);
  const rel = n === 1 ? '내일' : n === -1 ? '어제' : n > 0 ? `${n}일 뒤` : `${-n}일 전`;
  $('wa-sh').textContent = n === 0 ? '오늘 일정' : `${selected.getMonth() + 1}월 ${selected.getDate()}일 ${WD[selected.getDay()]}요일 · ${rel}`;
  $('wa-today').innerHTML = n === 0 || !onThisMonth() ? '' : '<button type="button" class="w-cap" data-today>오늘</button>';

  const rows = [];
  for (const h of visibleHolidays(info)) {
    rows.push(`<div class="wa-row c-${h.country}"><span class="bar"></span><span class="tx"><span class="t ink-${h.country}">${esc(holidayName(h))}</span>
      <span class="m">${h.country === 'kr' ? '한국 공휴일' : '일본 공휴일'}</span></span></div>`);
  }
  const extras = [...(s.solar_terms ? info.terms : []), ...(s.observances ? info.obs : [])];
  if (extras.length) rows.push(`<p class="wa-note">${esc(extras.join(' · '))}</p>`);
  const { evs } = dayItems(selected);
  for (const o of evs) {
    rows.push(`<button type="button" class="wa-row" data-ev="${o.id}" data-ev-date="${o.start.slice(0, 10)}" style="--c:${esc(eventColor(o))}">
      <span class="bar"></span><span class="tx"><span class="t">${esc(o.title || '(제목 없음)')}</span><span class="m">${esc(timeLabel(o, selected))}${
      o.recurring ? ` ${icon('repeat')}` : ''}</span></span></button>`);
  }
  $('wa-list').innerHTML = rows.length ? rows.join('') : `<p class="w-empty">일정 없음</p>`;

  // 마감: 고른 날과 상관없이 끝내지 않은 것 모두
  const dues = openDues();
  $('wa-dcnt').textContent = dues.length ? String(dues.length) : '';
  $('wa-dues').innerHTML = dues.length
    ? dues
        .map((x) => {
          const c = todoColor(x);
          const meta = dueMeta(x);
          return `<div class="wa-row wa-todo" data-todo="${x.id}" role="button" tabindex="0">
      <button type="button" class="w-circ" data-tick="${x.id}" aria-label="${esc(x.title)} 완료" ${c ? `style="--c:${esc(c)}"` : ''}></button>
      <span class="tx"><span class="t">${x.priority ? `<span class="prio">${'!'.repeat(x.priority)}</span>` : ''}${esc(x.title)}</span>${
            meta ? `<span class="m">${meta}</span>` : ''}</span></div>`;
        })
        .join('')
    : '<p class="w-empty">남은 마감이 없습니다</p>';

  if (k !== listKey) {
    listKey = k;
    $('wa-body').scrollTop = 0;
  }
}

async function renderAgendaWidget() {
  const token = ++seq;
  const weeks = monthWeeks(cursor, state.settings.week_start);
  const from = weeks[0][0];
  const to = weeks.at(-1)[6];
  const t = today();
  const lo = from < t ? from : t;
  const hi = addDays(to > t ? to : t, 1);
  await Promise.all([ensureDays(from, to), ensureDays(t, addDays(t, 400))]).catch(() => {});
  let list = [];
  try {
    list = await loadEvents(lo, hi);
  } catch (e) {
    if (token === seq) toastError(e);
  }
  if (token !== seq) return;
  events = list.filter((o) => isCalendarVisible(o.calendar_id));
  renderHead();
  renderGrid(weeks);
  renderList();
}

// ───────── 루틴 위젯 ─────────

function resetLabel() {
  const next = nextRoutineReset();
  if (!next) return '';
  const d = new Date(next);
  const n = diffDays(today(), new Date(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = n === 0 ? '오늘' : n === 1 ? '내일' : `${d.getMonth() + 1}월 ${d.getDate()}일`;
  return `${day} ${fmtTime(d, true)}에 기록하고 새로 시작합니다`;
}

function renderRoutinesWidget() {
  const list = $('wr-list');
  const items = routineSlots(state.routines, today());
  let html;
  if (!state.routines.some((r) => !r.archived)) {
    html = `<div class="w-empty">매일·매주·매월 하는 일을 루틴으로 만들면 여기서 체크합니다.
      <button type="button" class="w-cap" data-r-create>루틴 만들기</button></div>`;
  } else if (!items.length) {
    html = '<p class="w-empty">오늘 할 루틴이 없습니다.</p>';
  } else {
    const groups = Object.keys(GROUP).filter((p) => items.some(({ r }) => r.period === p));
    html = groups
      .map((p) => {
        const rows = items.filter(({ r }) => r.period === p);
        const head = groups.length > 1 ? `<div class="wr-group">${GROUP[p]}</div>` : '';
        return head + rows.map(({ r, slot }) => routineRowHTML(r, slot, { meta: false })).join('');
      })
      .join('');
  }
  keepFocus(list, () => (list.innerHTML = html));
  const counted = items.filter(({ slot }) => slot.scheduled || slot.status === 'done');
  const done = counted.filter(({ slot }) => slot.status === 'done').length;
  $('wr-sum').textContent = counted.length ? `오늘 ${done}/${counted.length}` : '';
  const foot = $('w-foot');
  const label = items.length ? resetLabel() : '';
  foot.textContent = label;
  foot.hidden = !label;
}

// ───────── 공통 ─────────

async function render() {
  if (KIND === 'routines') return renderRoutinesWidget();
  return renderAgendaWidget();
}

function renderOffline(message) {
  $w.innerHTML = `<div class="w-empty w-offline">${esc(message)}<button type="button" class="w-cap" data-open>캘린더 열기</button></div>`;
}

async function loadAll() {
  const [settings, calendars] = await Promise.all([
    get('/api/settings', { quiet: true }),
    get('/api/calendars', { quiet: true }),
    KIND === 'agenda' ? loadTodos() : null,
    loadRoutines().catch(() => {}),
  ]);
  state.settings = settings;
  state.calendars = calendars;
  applySettings();
  applyAlpha();
  invalidateEvents();
  invalidateRoutineRecords();
  lastSync = Date.now();
}

async function refresh() {
  if (!booted) return boot();
  await loadAll();
  await render();
}

async function boot() {
  try {
    await loadAll();
    shell();
    booted = true;
    await render();
    // 알림은 '일정' 위젯 하나만 (두 위젯이 같은 알림을 두 번 보내지 않게)
    if (desktop && KIND === 'agenda') startReminders();
  } catch (e) {
    renderOffline(e?.status === 401 ? '로그인이 필요합니다. 캘린더 창에서 로그인해 주세요.' : e?.message || String(e));
  } finally {
    document.body.classList.add('ready');
    ipc('ready');
  }
}

/** 날짜가 바뀌었으면(자정·절전 해제) 오늘로 */
function checkDay() {
  const now = iso(today());
  if (now === lastDay) return false;
  const wasToday = iso(selected) === lastDay;
  lastDay = now;
  if (wasToday) {
    selected = today();
    cursor = today();
  }
  return true;
}

// ───────── 일정 위젯 동작 ─────────

function select(d) {
  selected = d;
  if (d.getMonth() !== cursor.getMonth() || d.getFullYear() !== cursor.getFullYear()) cursor = new Date(d.getFullYear(), d.getMonth(), 1);
  render();
}

function step(dir) {
  const t = today();
  cursor = addMonths(new Date(cursor.getFullYear(), cursor.getMonth(), 1), dir);
  selected = t.getFullYear() === cursor.getFullYear() && t.getMonth() === cursor.getMonth() ? t : cursor;
  render();
}

async function toggleTodo(id) {
  try {
    const r = await post(`/api/todos/${id}/toggle`);
    await loadTodos();
    render();
    changed();
    if (r.advanced) toast(`다음 할 일: ${fmtDateShort(parseISO(r.next))}`);
    else if (r.todo?.done) {
      toast('완료했습니다', {
        action: {
          label: '실행 취소',
          fn: async () => {
            await post(`/api/todos/${id}/toggle`).catch(toastError);
            await loadTodos();
            render();
            changed();
          },
        },
      });
    }
  } catch (e) {
    toastError(e);
  }
}

// 빠른 추가: '보고서 6시까지'처럼 쓰면 마감으로 (날짜를 말하지 않으면 고른 날)
function quickToken(text) {
  const q = parseQuick(text, { base: selected });
  if (!text.trim()) return `${icon('flag')}<span>‘~까지’를 붙이면 마감이 됩니다</span>`;
  if (q.time) return `${icon('flag')}<b>마감</b><span>${esc(dayWord(q.date))} ${esc(fmtTime(q.time, true))}까지</span>`;
  if (q.matched) return `${icon('check')}<b>할 일</b><span>${esc(dayWord(q.date))}까지</span>`;
  return `${icon('check')}<b>할 일</b><span>${sameDay(selected, today()) ? '오늘' : esc(fmtDateShort(selected))}</span>`;
}

function openQuick() {
  closeMenus();
  const form = $('wq');
  form.hidden = false;
  const input = form.elements.q;
  input.value = '';
  $('wq-token').innerHTML = quickToken('');
  input.focus();
}

function closeQuick() {
  const form = $('wq');
  if (form) form.hidden = true;
}

// ───────── 오른쪽 클릭 메뉴 · 위젯 편집 ─────────

function closeMenus() {
  document.querySelectorAll('.w-menu, .w-edit').forEach((m) => m.remove());
}

function showMenu(x, y) {
  closeMenus();
  const items = [
    ['edit', '위젯 편집…'],
    null,
    ['open', '캘린더 열기'],
    KIND === 'agenda' ? ['new', '새 일정…'] : ['new-routine', '새 루틴…'],
    desktop ? ['memo', '바탕화면에 새 메모'] : false,
    null,
    desktop ? ['pin', '위젯과 메모를 항상 위에', pinned] : false,
    desktop ? ['hide', '위젯 숨기기'] : false,
  ].filter((v) => v !== false);
  const menu = document.createElement('div');
  menu.className = 'w-menu';
  menu.setAttribute('role', 'menu');
  menu.innerHTML = items
    .map((it) =>
      it
        ? `<button type="button" class="w-mi" role="${it.length > 2 ? 'menuitemcheckbox' : 'menuitem'}" data-act="${it[0]}"${
            it.length > 2 ? ` aria-checked="${it[2]}"` : ''}><span class="ck">${it[2] ? icon('check') : ''}</span>${esc(it[1])}</button>`
        : '<div class="w-msep" role="separator"></div>',
    )
    .filter((h, i, a) => !(h.includes('w-msep') && (i === 0 || i === a.length - 1)))
    .join('');
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(4, Math.min(x, innerWidth - r.width - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(y, innerHeight - r.height - 4))}px`;
  menu.querySelector('button')?.focus();
}

function showEdit() {
  closeMenus();
  const cur = readAlpha();
  const panel = document.createElement('div');
  panel.className = 'w-edit';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', '위젯 편집');
  panel.innerHTML = `
    <h2>${KIND === 'routines' ? '루틴 위젯' : '일정 위젯'}</h2>
    <div class="w-erow"><span>배경</span>
      <div class="w-seg" role="group" aria-label="배경 불투명도">${ALPHAS.map(
        (a) => `<button type="button" data-alpha="${a}" aria-pressed="${a === cur}">${a}%</button>`,
      ).join('')}</div>
    </div>
    ${KIND === 'agenda' ? '<button type="button" class="w-elink" data-act="settings">공휴일 색과 표시…</button>' : ''}
    <div class="w-efoot"><button type="button" class="w-cap prom" data-act="done">완료</button></div>`;
  document.body.append(panel);
  panel.querySelector('[aria-pressed="true"]')?.focus();
}

function act(name) {
  closeMenus();
  if (name === 'edit') showEdit();
  else if (name === 'open') openMain(KIND === 'agenda' ? `#/month/${iso(selected)}` : '#/routines');
  else if (name === 'new') openMain(`#/new/${iso(selected)}`);
  else if (name === 'new-routine') openMain('#/routines/new');
  else if (name === 'memo') newMemo();
  else if (name === 'pin') ipc('pin', { top: !pinned });
  else if (name === 'hide') ipc('hide');
  else if (name === 'settings') openMain('#/settings');
}

// ───────── 연결 ─────────

function bind() {
  document.addEventListener('contextmenu', (e) => {
    // 입력 칸에서는 붙여넣기 같은 기본 메뉴를
    if (e.target.closest('input, textarea')) return;
    e.preventDefault();
    closeQuick();
    showMenu(e.clientX, e.clientY);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeMenus();
      closeQuick();
    }
  });
  document.addEventListener('mousedown', (e) => {
    if (!e.target.closest('.w-menu, .w-edit')) closeMenus();
    if (!e.target.closest('.wq, [data-quick]')) closeQuick();
  });

  document.addEventListener('click', (e) => {
    const t = e.target.closest('button, [data-todo]');
    if (!t) return;
    if (t.dataset.act) act(t.dataset.act);
    else if (t.dataset.alpha) {
      const v = Number(t.dataset.alpha);
      try {
        localStorage.setItem(ALPHA_KEY, String(v));
      } catch {
        /* 저장할 수 없으면 이번 실행에만 */
      }
      applyAlpha(v);
      t.parentElement.querySelectorAll('[data-alpha]').forEach((x) => x.setAttribute('aria-pressed', String(x === t)));
    } else if (t.dataset.date) select(parseISO(t.dataset.date));
    else if (t.dataset.step) step(Number(t.dataset.step));
    else if (t.hasAttribute('data-today')) {
      cursor = today();
      selected = today();
      render();
    } else if (t.hasAttribute('data-quick')) openQuick();
    else if (t.hasAttribute('data-new')) {
      closeQuick();
      openMain(`#/new/${iso(selected)}`);
    } else if (t.hasAttribute('data-open')) openMain();
    else if (t.dataset.dl) select(parseISO(t.dataset.dl));
    else if (t.hasAttribute('data-r-create')) openMain('#/routines/new');
    else if (t.dataset.ev) openMain(`#/event/${t.dataset.ev}/${t.dataset.evDate}`);
    else if (t.dataset.tick) toggleTodo(Number(t.dataset.tick));
    else if (t.dataset.todo) openMain(`#/todo/${t.dataset.todo}`);
  });

  if (KIND === 'agenda') {
    document.addEventListener('input', (e) => {
      if (e.target.name === 'q') $('wq-token').innerHTML = quickToken(e.target.value);
    });
    document.addEventListener('submit', async (e) => {
      if (e.target.id !== 'wq') return;
      e.preventDefault();
      const input = e.target.elements.q;
      const title = input.value.trim();
      if (!title) return;
      input.disabled = true;
      try {
        await quickAdd(title, selected);
        closeQuick();
        await loadTodos();
        render();
        changed();
      } catch (err) {
        toastError(err);
      } finally {
        input.disabled = false;
      }
    });
    // 날짜를 두 번 누르면 그날을 캘린더에서
    document.addEventListener('dblclick', (e) => {
      const c = e.target.closest('[data-date]');
      if (c) openMain(`#/day/${c.dataset.date}`);
    });
    document.addEventListener('keydown', (e) => {
      const row = e.target.closest?.('[data-todo]');
      if (row && e.key === 'Enter' && e.target === row) openMain(`#/todo/${row.dataset.todo}`);
    });
    // 제목·달력 위에서 휠을 굴리면 이전/다음 달
    let wheelAt = 0;
    document.addEventListener(
      'wheel',
      (e) => {
        if (!e.target.closest('.wa-head')) return;
        if (Math.abs(e.deltaY) < 20 || Date.now() - wheelAt < 260) return;
        e.preventDefault();
        wheelAt = Date.now();
        step(e.deltaY > 0 ? 1 : -1);
      },
      { passive: false },
    );
  } else {
    // 루틴: 체크·숫자 기록, 이름을 누르면 캘린더 창에서 기록 달력
    const saved = async () => {
      await loadRoutines().catch(() => {});
      invalidateRoutineRecords();
      changed();
      render();
    };
    bindRoutineRows($w, saved);
    on($w, 'click', '[data-r-open]', (_, el) => openMain(`#/routine/${el.closest('[data-rid]').dataset.rid}`));
  }

  if (desktop) bindWindowControls();

  setInterval(async () => {
    if (!booted) return;
    refreshDue($w);
    const next = nextRoutineReset();
    if (next && next <= nowLocal()) {
      // 초기화 시각이 지났다: 체크가 풀리고 지난 기간이 기록된다
      await loadRoutines().catch(() => {});
      invalidateRoutineRecords();
      checkDay();
      render();
    } else if (checkDay()) render();
    else if (KIND === 'agenda') {
      // 남은 시간 글자와 달력의 빨간 고리만 새로 (입력 중이면 그대로)
      if (!$w.contains(document.activeElement)) {
        renderGrid(monthWeeks(cursor, state.settings.week_start));
        renderList();
      }
    }
    else if (!$w.contains(document.activeElement)) render();
  }, 30000);
  setInterval(() => refresh().catch(() => {}), 5 * 60000);
  window.addEventListener('focus', () => {
    if (checkDay() || Date.now() - lastSync > 60000) refresh().catch(() => {});
  });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => state.settings && applySettings());
}

/** 테두리 없는 창: 빈 곳을 끌어 옮기고, 가장자리를 끌어 크기 조절 */
function bindWindowControls() {
  const EDGE = 6;
  const CURSOR = { n: 'ns', s: 'ns', e: 'ew', w: 'ew', ne: 'nesw', sw: 'nesw', nw: 'nwse', se: 'nwse' };
  const edge = (x, y) => {
    const v = y < EDGE ? 'n' : y > innerHeight - EDGE ? 's' : '';
    const h = x < EDGE ? 'w' : x > innerWidth - EDGE ? 'e' : '';
    return v + h;
  };
  let shown = '';
  document.addEventListener('mousemove', (e) => {
    const d = e.buttons ? '' : edge(e.clientX, e.clientY);
    const c = d ? CURSOR[d] : '';
    if (c !== shown) {
      document.documentElement.dataset.resize = c;
      shown = c;
    }
  });
  document.addEventListener(
    'mousedown',
    (e) => {
      if (e.button !== 0) return;
      const d = edge(e.clientX, e.clientY) || (e.target.closest('.w-grip') ? 'se' : '');
      if (d) {
        e.preventDefault();
        e.stopPropagation();
        closeMenus();
        ipc('resize', { dir: d });
        return;
      }
      // Apple 위젯처럼 빈 곳 어디든 끌어서 옮긴다 (단추·입력 칸·목록 줄은 빼고)
      const interactive = 'button, input, textarea, a, label, [role=button], .w-menu, .w-edit, .wq, .r-row';
      if (!e.target.closest(interactive)) {
        e.preventDefault();
        closeMenus();
        ipc('drag');
      }
    },
    true,
  );
}

/** 바탕화면에 새 메모를 붙이고 바로 쓰게 한다 (위젯 메뉴·트레이) */
async function newMemo() {
  try {
    await newStickyMemo();
    ipc('changed', { what: 'memos' });
  } catch (e) {
    toastError(e);
  }
}

// 데스크톱 앱이 부르는 함수
window.haruRefresh = () => refresh().catch(() => {});
window.haruNewMemo = () => newMemo();
window.haruPinned = (top) => {
  pinned = !!top;
};

bind();
// 바탕화면에 고정일 때: 누르면 맨 앞으로, 다른 창을 누르면 다시 바탕화면 쪽으로 (데스크톱 앱이 처리)
window.addEventListener('focus', () => ipc('active', { on: true }));
window.addEventListener('blur', () => ipc('active', { on: false }));

boot();
