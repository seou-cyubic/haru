// Haru 바탕화면 위젯 — Apple 위젯처럼 하는 일마다 하나씩:
//   widget.html?kind=agenda    오늘 날짜·이번 달·고른 날의 공휴일·일정·마감 (+ 빠른 추가)
//   widget.html?kind=routines  오늘의 루틴 체크·숫자 기록
// 위젯 설정은 오른쪽 클릭 메뉴의 '위젯 편집…'에서. 데스크톱 앱(WebView2) 안에서는 window.ipc로
// 창 이동·크기·고정·알림을 요청한다.

import { get, post } from './api.js';
import { addDays, addMonths, diffDays, fmtDateShort, fmtTime, iso, monthWeeks, parseDT, parseISO, sameDay, today, WD, weekdayNames } from './dates.js';
import { dayWord, dueAt, dueKey, isDeadline, leftOf, refreshDue, whenText } from './deadline.js';
import { newStickyMemo } from './memos.js';
import { startReminders } from './notify.js';
import { parseQuick } from './quick.js';
import { bindRoutineRows, keepFocus, routineRowHTML, routineSlots } from './routines.js';
import {
  applySettings, dateClass, dayInfo, ensureDays, eventColor, holidayKind, holidayName, invalidateEvents, invalidateRoutineRecords,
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
      <div class="wa-date">
        <div class="wa-wd" id="wa-wd"></div>
        <div class="wa-day" id="wa-day"></div>
        <div class="wa-sub" id="wa-sub"></div>
        <div class="wa-next" id="wa-next" hidden></div>
        <button type="button" class="wa-dl" id="wa-dl" hidden></button>
      </div>
      <section class="wa-month" aria-label="이번 달">
        <div class="wa-mhead">
          <b id="wa-mtitle"></b>
          <span class="wa-mnav">
            <button type="button" data-step="-1" aria-label="이전 달">${icon('chevL')}</button>
            <button type="button" data-step="1" aria-label="다음 달">${icon('chevR')}</button>
          </span>
        </div>
        <div class="wa-grid" id="wa-grid" role="grid"></div>
      </section>
      <button type="button" class="w-gb" data-quick aria-label="빠른 추가" title="빠른 추가">${icon('plus')}</button>
    </header>
    <div class="wa-rule"></div>
    <div class="wa-dayhead" id="wa-dayhead" hidden></div>
    <div class="wa-list" id="wa-list"></div>
    <p class="w-foot" id="w-foot" hidden></p>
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

/** 오늘 뒤로 가장 가까운 공휴일 */
function nextHoliday() {
  const t = today();
  for (let i = 1; i <= 400; i++) {
    const d = addDays(t, i);
    const info = dayInfo(iso(d));
    const list = visibleHolidays(info);
    if (list.length) return { date: d, info, list, days: i };
  }
  return null;
}

function openTodos() {
  return state.todos.filter((x) => !x.done && isCalendarVisible(x.calendar_id));
}

function renderHead() {
  const t = today();
  const info = dayInfo(iso(t));
  $('wa-wd').textContent = `${WD[t.getDay()]}요일`;
  const day = $('wa-day');
  day.textContent = String(t.getDate());
  day.className = `wa-day ${dateClass(t, info)}`;
  // 위젯은 좁으니 음력은 짧게 (음력 11.12), 자세한 것은 글자 풍선으로
  const l = info.lunar;
  const lunar = l ? `음력 ${l[2] ? '윤' : ''}${l[0]}.${l[1]}` : '';
  const s = state.settings;
  const terms = s.solar_terms ? info.terms : [];
  $('wa-sub').textContent = [`${t.getMonth() + 1}월`, lunar, ...terms].filter(Boolean).join(' · ');
  $('wa-sub').title = [lunarLong(info), ...terms].filter(Boolean).join(' · ');

  const next = $('wa-next');
  const todayNames = visibleHolidays(info).map(holidayName);
  const n = nextHoliday();
  if (todayNames.length) {
    next.className = `wa-next c-${holidayKind(info)}`;
    next.textContent = `오늘은 ${todayNames.join(' · ')}`;
    next.hidden = false;
  } else if (n) {
    const names = n.list.map(holidayName);
    next.className = `wa-next c-${holidayKind(n.info)}`;
    next.textContent = n.days === 1 ? `내일은 ${names[0]}` : `${names[0]}까지 ${n.days}일`;
    next.title = `${names.join(' · ')} · ${fmtDateShort(n.date)}`;
    next.hidden = false;
  } else next.hidden = true;
  renderNextDeadline();
}

/**
 * 다음 마감: 고른 날 목록에 보이지 않는 마감 중 7일 안에 돌아오는 가장 이른 것.
 * (오늘 목록에 이미 있으면 따로 보이지 않는다)
 */
function renderNextDeadline() {
  const el = $('wa-dl');
  const now = new Date();
  const k = iso(selected);
  const next = openTodos()
    .filter((x) => isDeadline(x) && x.due_date !== k)
    .map((x) => ({ x, at: dueAt(x) }))
    .filter(({ at }) => at >= now && at - now < 7 * DAY)
    .sort((a, b) => a.at - b.at)[0];
  if (!next) {
    el.hidden = true;
    return;
  }
  const { x, at } = next;
  const { text } = leftOf(at, now);
  el.dataset.dl = x.due_date;
  el.innerHTML = `${icon('flag')}<span class="name">${esc(x.title)}</span><span class="when">${esc(whenText(x, { compact: true }))}</span>`;
  el.setAttribute('aria-label', `다음 마감 ${x.title}, ${whenText(x)}, ${text}. 누르면 그날을 봅니다`);
  el.hidden = false;
}

function renderGrid(weeks) {
  const s = state.settings;
  const from = weeks[0][0];
  const to = weeks.at(-1)[6];
  const busy = new Set();
  for (const o of events) {
    const [a, b] = spanOf(o);
    for (let d = a < from ? from : a; d <= b && d <= to; d = addDays(d, 1)) busy.add(iso(d));
  }
  for (const x of openTodos()) if (x.due_date) busy.add(x.due_date);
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
      if (busy.has(k)) cls.push('busy');
      const names = visibleHolidays(info).map(holidayName);
      const label = `${d.getMonth() + 1}월 ${d.getDate()}일 ${WD[d.getDay()]}요일${names.length ? `, ${names.join(', ')}` : ''}`;
      return `<button type="button" class="${cls.join(' ')}" data-date="${k}" role="gridcell" aria-selected="${sameDay(d, selected)}"
        aria-label="${esc(label)}"${names.length ? ` title="${esc(names.join(' · '))}"` : ''}><span class="n">${d.getDate()}</span></button>`;
    })
    .join('');
  const grid = $('wa-grid');
  grid.innerHTML = dow + cells;
  grid.style.setProperty('--rows', String(weeks.length));
  $('wa-mtitle').textContent = cursor.getFullYear() === t.getFullYear() ? `${cursor.getMonth() + 1}월` : `${cursor.getFullYear()}년 ${cursor.getMonth() + 1}월`;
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

function renderList() {
  const s = state.settings;
  const k = iso(selected);
  const t = today();
  const info = dayInfo(k);
  const n = diffDays(t, selected);
  const head = $('wa-dayhead');
  if (n !== 0) {
    const rel = n === 1 ? '내일' : n === -1 ? '어제' : n > 0 ? `${n}일 뒤` : `${-n}일 전`;
    head.innerHTML = `<span>${selected.getMonth() + 1}월 ${selected.getDate()}일 ${WD[selected.getDay()]}요일 · ${rel}</span>
      <button type="button" class="w-cap" data-today>오늘</button>`;
    head.hidden = false;
  } else head.hidden = true;

  const rows = [];
  for (const h of visibleHolidays(info)) {
    rows.push(`<div class="wa-row c-${h.country}"><span class="bar"></span><span class="tx"><span class="t ink-${h.country}">${esc(holidayName(h))}</span>
      <span class="m">${h.country === 'kr' ? '한국 공휴일' : '일본 공휴일'}</span></span></div>`);
  }
  const extras = [...(s.solar_terms && n !== 0 ? info.terms : []), ...(s.observances ? info.obs : [])];
  if (extras.length) rows.push(`<p class="wa-note">${esc(extras.join(' · '))}</p>`);

  const { evs, todos } = dayItems(selected);
  for (const o of evs) {
    rows.push(`<button type="button" class="wa-row" data-ev="${o.id}" data-ev-date="${o.start.slice(0, 10)}" style="--c:${esc(eventColor(o))}">
      <span class="bar"></span><span class="tx"><span class="t">${esc(o.title || '(제목 없음)')}</span><span class="m">${esc(timeLabel(o, selected))}${
      o.recurring ? ` ${icon('repeat')}` : ''}</span></span></button>`);
  }
  for (const x of todos) {
    const c = todoColor(x);
    let meta = '';
    if (isDeadline(x)) {
      const { text, level } = leftOf(dueAt(x));
      const parts = [];
      if (x.due_date === k) parts.push(`${esc(fmtTime(x.due_time, true))}까지`);
      else parts.push(esc(whenText(x, { compact: true })));
      if (level) parts.push(`<b class="left due-${level}" data-due="${dueKey(x)}" data-left>${esc(text)}</b>`);
      meta = parts.join(' · ');
    } else if (x.due_date < k) {
      meta = `<b class="left due-late">${diffDays(parseISO(x.due_date), t)}일 지남</b>`;
    }
    rows.push(`<div class="wa-row wa-todo" data-todo="${x.id}" role="button" tabindex="0">
      <button type="button" class="w-circ" data-tick="${x.id}" aria-label="${esc(x.title)} 완료" ${c ? `style="--c:${esc(c)}"` : ''}></button>
      <span class="tx"><span class="t">${x.priority ? `<span class="prio">${'!'.repeat(x.priority)}</span>` : ''}${esc(x.title)}</span>${
      meta ? `<span class="m">${meta}</span>` : ''}</span></div>`);
  }
  const list = $('wa-list');
  list.innerHTML = rows.length ? rows.join('') : `<p class="w-empty">${n === 0 ? '오늘은 일정이 없습니다' : '일정이 없습니다'}</p>`;
  const key = iso(selected);
  if (key !== listKey) {
    listKey = key;
    list.scrollTop = 0;
  }

  // 오늘을 보고 있으면 아래에 내일 요약
  const foot = $('w-foot');
  if (n === 0) {
    const tm = dayItems(addDays(t, 1));
    const names = [...tm.evs.map((o) => o.title || '(제목 없음)'), ...tm.todos.filter((x) => x.due_date === iso(addDays(t, 1))).map((x) => x.title)];
    foot.textContent = names.length ? `내일 · ${names[0]}${names.length > 1 ? ` 외 ${names.length - 1}개` : ''}` : '';
    foot.hidden = !names.length;
  } else foot.hidden = true;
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
    // 달력 위에서 휠을 굴리면 이전/다음 달
    let wheelAt = 0;
    document.addEventListener(
      'wheel',
      (e) => {
        if (!e.target.closest('.wa-month')) return;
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
    else if (KIND === 'agenda') renderNextDeadline();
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
