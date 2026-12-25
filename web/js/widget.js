// Haru 바탕화면 위젯 — Apple 위젯처럼 하는 일마다 하나씩:
//   widget.html?kind=agenda    오늘 날짜를 제목으로 한 달력 (일정은 점, 마감은 고리) · 고른 날의 공휴일·일정 · 남은 마감
//   widget.html?kind=routines  오늘의 루틴 체크·숫자 기록
// 위젯 설정은 오른쪽 클릭 메뉴의 '위젯 편집…'에서. 데스크톱 앱(WebView2) 안에서는 window.ipc로
// 창 이동·크기·고정·알림을 요청한다.

import { get, post } from './api.js';
import { addDays, addMonths, diffDays, fmtDateShort, fmtTime, iso, monthWeeks, parseDT, parseISO, sameDay, today, WD, weekdayNames } from './dates.js';
import { dayWord, dueEnd, endKey, isLate, leftFull, refreshDue, whenText } from './deadline.js';
import { newStickyMemo } from './memos.js';
import { startReminders } from './notify.js';
import { parseQuick } from './quick.js';
import { bindRoutineRows, fmtNum, fmtValue, keepFocus, parseValue, routineRowHTML, routineSlots, tally } from './routines.js';
import {
  applySettings, dateClass, dayInfo, ensureDays, eventColor, holidayName, invalidateEvents, invalidateRoutineRecords,
  isCalendarVisible, loadEvents, loadRoutines, loadTodos, lunarLong, nextRoutineReset, nowLocal, saveRoutineRecord, state, todoColor, visibleHolidays,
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
const ALPHA_DEFAULT = 100;
const PERIOD_ORDER = { daily: 0, weekly: 1, monthly: 2 };
const HOUR = 3600000;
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
    return ALPHAS.includes(v) ? v : ALPHA_DEFAULT;
  } catch {
    return ALPHA_DEFAULT;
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
      <div class="wa-sec"><span class="wa-sh" id="wa-sh">오늘 일정</span>
        <button type="button" class="w-add" data-new aria-label="새 일정" title="새 일정">${icon('plus')}</button></div>
      <div class="wa-list" id="wa-list"></div>
      <div class="wa-sec"><span class="wa-sh">마감</span><span class="wa-cnt" id="wa-dcnt"></span>
        <button type="button" class="w-add" data-quick aria-label="새 마감" title="새 마감">${icon('plus')}</button></div>
      <div class="wa-list" id="wa-dues"></div>
    </div>
    <form class="wq" id="wq" autocomplete="off" hidden>
      <label class="wq-field">${icon('plus')}<input name="q" maxlength="300" placeholder="새로운 할 일" aria-label="빠른 추가"></label>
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

/** 오늘을 고른 채 이번 달을 보고 있는지 (위젯의 기본 상태) */
function atToday() {
  return onThisMonth() && sameDay(selected, today());
}

/** 오늘로 돌아간다 (제목을 누르거나, 위젯을 1분 동안 쓰지 않으면) */
function goToday() {
  cursor = today();
  selected = today();
  render();
}

/**
 * 제목: 이번 달이면 '12월 20일 일요일', 다른 달로 넘기면 그 달 이름.
 * 다른 날이나 다른 달을 보고 있으면 제목을 눌러 오늘로 돌아간다 ('오늘' 단추 대신).
 */
function renderHead() {
  const t = today();
  const h = $('wa-t');
  const label = onThisMonth()
    ? `${t.getMonth() + 1}월 ${t.getDate()}일 <span class="wd">${WD[t.getDay()]}요일</span>`
    : esc(cursor.getFullYear() === t.getFullYear() ? `${cursor.getMonth() + 1}월` : `${cursor.getFullYear()}년 ${cursor.getMonth() + 1}월`);
  if (atToday()) {
    const info = dayInfo(iso(t));
    h.innerHTML = label;
    h.title = [lunarLong(info), ...visibleHolidays(info).map(holidayName)].filter(Boolean).join(', ');
  } else {
    h.innerHTML = `<button type="button" class="wa-home" data-today title="오늘로 돌아가기">${label}</button>`;
    h.removeAttribute('title');
  }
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
const LATE_MARK = '<svg class="mk-late" viewBox="0 0 8 7"><path d="M4 .9 7.2 6.3H.8Z"/></svg>';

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
      // 일정은 채운 동그라미, 마감·할 일은 빈 동그라미, 기한이 지난 마감은 빈 세모 (색은 모두 같은 회색)
      const m = marks.get(k) || {};
      const mk = [m.ev ? '<i class="mk-ev"></i>' : '', m.late ? LATE_MARK : m.due ? '<i class="mk-due"></i>' : ''].join('');
      const said = [m.ev && '일정 있음', m.late ? '지난 마감 있음' : m.due && '마감 있음'].filter(Boolean);
      const label = `${d.getMonth() + 1}월 ${d.getDate()}일 ${WD[d.getDay()]}요일${[...names, ...said].map((x) => `, ${x}`).join('')}`;
      return `<button type="button" class="${cls.join(' ')}" data-date="${k}" role="gridcell" aria-selected="${sameDay(d, selected)}"
        aria-label="${esc(label)}"${names.length ? ` title="${esc(names.join(', '))}"` : ''}><span class="n">${d.getDate()}</span><span class="mk" aria-hidden="true">${mk}</span></button>`;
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

/** 마감 줄의 둘째 줄: 왼쪽 '12월 24일 09:00까지', 오른쪽 끝에 남은 시간 (늘 보인다) */
function dueMeta(x) {
  if (!x.due_date) return '';
  const { text, level } = leftFull(dueEnd(x));
  return `<span class="until">${esc(whenText(x, { compact: true }))}</span><b class="left${level ? ` due-${level}` : ''}" data-due="${endKey(x)}" data-left="full">${esc(text)}</b>`;
}

function renderList() {
  const s = state.settings;
  const k = iso(selected);
  const t = today();
  const info = dayInfo(k);
  const head = sameDay(selected, t) ? '오늘 일정' : `${selected.getMonth() + 1}월 ${selected.getDate()}일 ${WD[selected.getDay()]}요일`;
  const extras = [...(s.solar_terms ? info.terms : []), ...(s.observances ? info.obs : [])];
  $('wa-sh').innerHTML = `${esc(head)}${extras.map((x) => `<span class="x">${esc(x)}</span>`).join('')}`;

  const rows = [];
  for (const h of visibleHolidays(info)) {
    rows.push(`<div class="wa-row c-${h.country}"><span class="bar"></span><span class="tx"><span class="t ink-${h.country}">${esc(holidayName(h))}</span>
      <span class="m">${h.country === 'kr' ? '한국 공휴일' : '일본 공휴일'}</span></span></div>`);
  }
  const { evs } = dayItems(selected);
  for (const o of evs) {
    rows.push(`<button type="button" class="wa-row" data-ev="${o.id}" data-ev-date="${o.start.slice(0, 10)}" style="--c:${esc(eventColor(o))}">
      <span class="bar"></span><span class="tx"><span class="t">${esc(o.title || '(제목 없음)')}</span><span class="m">${esc(timeLabel(o, selected))}${
      o.recurring ? ` ${icon('repeat')}` : ''}</span></span></button>`);
  }
  $('wa-list').innerHTML = rows.length ? rows.join('') : `<p class="w-empty">일정 없음</p>`;

  // 마감: 고른 날과 상관없이 끝내지 않은 것 모두
  const dues = openDues();
  const dueRow = (x) => {
    const c = todoColor(x);
    const meta = dueMeta(x);
    return `<div class="wa-row wa-todo" data-todo="${x.id}" role="button" tabindex="0">
      <button type="button" class="w-circ" data-tick="${x.id}" aria-label="${esc(x.title)} 완료" ${c ? `style="--c:${esc(c)}"` : ''}></button>
      <span class="tx"><span class="t">${x.priority ? `<span class="prio">${'!'.repeat(x.priority)}</span>` : ''}${esc(x.title)}</span>${
        meta ? `<span class="m">${meta}</span>` : ''}</span></div>`;
  };
  const dated = dues.filter((x) => x.due_date);
  const undated = dues.filter((x) => !x.due_date);
  $('wa-dcnt').textContent = dated.length ? String(dated.length) : '';
  $('wa-dues').innerHTML =
    (dated.length ? dated.map(dueRow).join('') : '<p class="w-empty">마감 없음</p>') +
    (undated.length ? `<div class="wa-sec wa-sub"><span class="wa-sh">날짜 없음</span><span class="wa-cnt">${undated.length}</span></div>${undated.map(dueRow).join('')}` : '');

  if (k !== listKey) {
    listKey = k;
    $('wa-body').scrollTop = 0;
  }
  markMore();
}

/** 아래에 더 있으면 목록 끝을 흐리게 (글자 중간이 잘려 보이지 않게) */
function markMore() {
  const box = $(KIND === 'routines' ? 'wr-list' : 'wa-body');
  box?.classList.toggle('more', box.scrollHeight - box.clientHeight - box.scrollTop > 4);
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

/** 초기화까지 1시간이 안 남았으면 '40분 뒤', 아니면 '' */
function soonWord(next) {
  const ms = parseDT(next) - Date.now();
  if (ms >= HOUR) return '';
  return ms < 60000 ? '곧' : `${Math.ceil(ms / 60000)}분 뒤`;
}

function resetLabel() {
  const next = nextRoutineReset();
  if (!next) return '';
  const soon = soonWord(next);
  if (soon) return `${soon} 초기화`;
  const d = new Date(next);
  const n = diffDays(today(), new Date(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = n === 0 ? '오늘' : n === 1 ? '내일' : `${d.getMonth() + 1}월 ${d.getDate()}일`;
  return `${day} ${fmtTime(d, true)}에 초기화`;
}

/** 루틴 묶음: 주기와 초기화 시각이 같은 것끼리. 초기화가 가까운 묶음부터 (같으면 매일·매주·매월 순) */
function routineGroups(items) {
  const groups = new Map();
  for (const it of items) {
    const { r } = it;
    const key = [r.period, r.reset_time, r.period === 'weekly' ? r.reset_weekday : r.period === 'monthly' ? r.reset_day : ''].join('|');
    if (!groups.has(key)) groups.set(key, { r, items: [], next: r.current.ends_at });
    const g = groups.get(key);
    g.items.push(it);
    if (r.current.ends_at < g.next) g.next = r.current.ends_at;
  }
  return [...groups.values()].sort((a, b) => a.next.localeCompare(b.next) || PERIOD_ORDER[a.r.period] - PERIOD_ORDER[b.r.period]);
}

/** 묶음 이름: '매일', '매주 월요일', '매월 말일' */
function groupLabel(r) {
  if (r.period === 'weekly') return `매주 ${WD[r.reset_weekday]}요일`;
  if (r.period === 'monthly') return `매월 ${r.reset_day === 31 ? '말일' : `${r.reset_day}일`}`;
  return '매일';
}

function renderRoutinesWidget() {
  const list = $('wr-list');
  const items = routineSlots(state.routines, today());
  let html;
  let groups = [];
  if (!state.routines.some((r) => !r.archived)) {
    html = `<div class="w-none"><p>루틴 없음</p><button type="button" class="w-cap" data-r-create>새 루틴</button></div>`;
  } else if (!items.length) {
    html = '<p class="w-empty">오늘 할 루틴 없음</p>';
  } else {
    groups = routineGroups(items);
    // 묶음이 둘 이상이면 머리에 초기화 시각을, 1시간 안으로 다가오면 '40분 뒤 초기화'를 붙인다
    html = groups
      .map((g) => {
        const soon = soonWord(g.next);
        const head =
          groups.length > 1
            ? `<div class="wr-group"><span>${esc(groupLabel(g.r))}</span>${soon ? `<span class="wr-soon">${soon} 초기화</span>` : `<span class="wr-at">${esc(fmtTime(g.r.reset_time))}에 초기화</span>`}</div>`
            : '';
        return head + g.items.map(({ r, slot }) => routineRowHTML(r, slot, { meta: false, valueText: true })).join('');
      })
      .join('');
  }
  keepFocus(list, () => (list.innerHTML = html));
  const { done, all } = tally(items.map(({ slot }) => slot));
  $('wr-sum').textContent = all ? `오늘 ${done}/${all}` : '';
  // 아래 한 줄은 모든 루틴이 같은 때에 초기화될 때만 (다르면 묶음 머리가 알려 준다)
  const foot = $('w-foot');
  const label = groups.length && new Set(groups.map((g) => g.next)).size === 1 ? resetLabel() : '';
  foot.textContent = label;
  foot.hidden = !label;
  foot.classList.toggle('soon', !!label && !!soonWord(groups[0].next));
  markMore();
}

// ───────── 루틴 숫자 입력 판 ─────────

/** −·+ 한 번에 바꾸는 양: km·kg처럼 소수를 쓰는 단위는 0.5, 목표가 크면 목표의 10분의 1 근처 (1·2·5 단위) */
function valueStep(r) {
  let step = /^(km|kg|l|ℓ|mi|시간|h)$/i.test((r.unit || '').trim()) ? 0.5 : 1;
  if (r.target && r.target >= 50) {
    const raw = r.target / 10;
    const k = 10 ** Math.floor(Math.log10(raw));
    const m = raw / k;
    step = (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * k;
  }
  return step;
}

function closeValue() {
  document.getElementById('wval')?.remove();
}

/** 숫자 루틴의 값이나 '기록'을 누르면: 큰 숫자 칸, −·+, 지우기·완료 */
function openValue(row) {
  closeValue();
  const r = state.routines.find((x) => x.id === Number(row.dataset.rid));
  if (!r) return;
  const step = valueStep(r);
  const unit = r.unit || '';
  const pane = document.createElement('div');
  pane.className = 'wval';
  pane.id = 'wval';
  pane.setAttribute('role', 'dialog');
  pane.setAttribute('aria-label', `${r.title} 기록`);
  pane.dataset.rid = String(r.id);
  pane.dataset.period = row.dataset.period;
  pane.dataset.before = row.dataset.value || '';
  pane.innerHTML = `
    <div class="wval-h"><b>${esc(r.title)}</b>${r.target != null ? `<span>목표 ${esc(fmtValue(r, r.target))}</span>` : ''}</div>
    <div class="wval-step">
      <button type="button" class="wval-sb" data-v-step="-1" aria-label="${esc(`${fmtNum(step)}${unit}`)} 빼기">${icon('minus')}${esc(fmtNum(step))}</button>
      <label class="wval-num"><input inputmode="decimal" autocomplete="off" placeholder="0" value="${esc(row.dataset.value || '')}"
        aria-label="${esc(r.title)}${unit ? ` (${esc(unit)})` : ''}">${unit ? `<span>${esc(unit)}</span>` : ''}</label>
      <button type="button" class="wval-sb" data-v-step="1" aria-label="${esc(`${fmtNum(step)}${unit}`)} 더하기">${icon('plus')}${esc(fmtNum(step))}</button>
    </div>
    <p class="wval-hint"></p>
    <div class="wval-b"><button type="button" class="w-cap" data-v-clear>지우기</button><button type="button" class="w-cap prom" data-v-done>완료</button></div>`;
  $w.append(pane);
  valueHint(pane);
  // 줄 아래에, 자리가 없으면 위에 (위젯 창 밖으로는 나갈 수 없다)
  const wr = $w.getBoundingClientRect();
  const rr = row.getBoundingClientRect();
  let top = rr.bottom - wr.top + 6;
  if (top + pane.offsetHeight > wr.height - 8) top = Math.max(8, rr.top - wr.top - pane.offsetHeight - 6);
  pane.style.top = `${top}px`;
  const input = pane.querySelector('input');
  input.focus();
  input.select();
}

function valueHint(pane) {
  const r = state.routines.find((x) => x.id === Number(pane.dataset.rid));
  if (!r) return;
  const v = parseValue(pane.querySelector('input').value);
  let left = '';
  if (r.target != null && typeof v === 'number') left = v >= r.target ? '목표 달성' : `${fmtValue(r, Math.round((r.target - v) * 100) / 100)} 남음`;
  else if (r.target != null && v === null) left = `${fmtValue(r, r.target)} 남음`;
  pane.querySelector('.wval-hint').textContent = left;
}

function stepValue(pane, dir) {
  const r = state.routines.find((x) => x.id === Number(pane.dataset.rid));
  const input = pane.querySelector('input');
  const v = parseValue(input.value);
  const step = valueStep(r);
  const next = Math.max(0, Math.round(((typeof v === 'number' ? v : 0) + dir * step) * 100) / 100);
  input.value = String(next);
  valueHint(pane);
}

async function saveValue(pane, clear = false) {
  const value = clear ? null : parseValue(pane.querySelector('input').value);
  if (value === undefined) {
    toast('숫자로 적어 주세요.');
    return;
  }
  closeValue();
  const before = pane.dataset.before === '' ? null : Number(pane.dataset.before);
  if (value === before) return;
  try {
    await saveRoutineRecord(Number(pane.dataset.rid), pane.dataset.period, { value });
    await loadRoutines().catch(() => {});
    invalidateRoutineRecords();
    changed();
    render();
  } catch (e) {
    toastError(e);
  }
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

/** 날짜 고르기: 달 밖의 날짜(12월 달력의 1월 1일)를 골라도 보이는 달은 그대로 둔다 */
function select(d) {
  selected = d;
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
      toast('완료함', {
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
  if (!text.trim()) return '';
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
    <div class="w-erow"><span>배경 불투명도</span>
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
      closeValue();
    } else if (e.key === 'Enter' && e.target.closest?.('.wval') && e.target.matches('input')) {
      e.preventDefault();
      saveValue(e.target.closest('.wval'));
    }
  });
  document.addEventListener('input', (e) => {
    const pane = e.target.closest?.('.wval');
    if (pane) valueHint(pane);
  });
  document.addEventListener('mousedown', (e) => {
    if (!e.target.closest('.w-menu, .w-edit')) closeMenus();
    if (!e.target.closest('.wq, [data-quick]')) closeQuick();
    if (!e.target.closest('.wval, [data-r-val]')) closeValue();
  });

  document.addEventListener('click', (e) => {
    const t = e.target.closest('button, [data-todo]');
    if (!t) return;
    if (t.dataset.act) act(t.dataset.act);
    else if (t.hasAttribute('data-r-val')) openValue(t.closest('[data-rid]'));
    else if (t.dataset.vStep) stepValue(t.closest('.wval'), Number(t.dataset.vStep));
    else if (t.hasAttribute('data-v-clear')) saveValue(t.closest('.wval'), true);
    else if (t.hasAttribute('data-v-done')) saveValue(t.closest('.wval'));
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
    else if (t.hasAttribute('data-today')) goToday();
    else if (t.hasAttribute('data-quick')) openQuick();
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
    // 다른 날·다른 달을 보다가 마우스가 위젯을 떠나고 1분이 지나면 오늘로 (입력 중이면 1분 더)
    let homeTimer = 0;
    const armHome = () => {
      clearTimeout(homeTimer);
      if (atToday()) return;
      homeTimer = setTimeout(() => {
        if (document.activeElement?.matches?.('input, textarea') || !$('wq').hidden) armHome();
        else if (!atToday()) goToday();
      }, 60000);
    };
    document.documentElement.addEventListener('mouseleave', armHome);
    document.documentElement.addEventListener('mouseenter', () => clearTimeout(homeTimer));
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
  document.addEventListener('scroll', markMore, true);
  window.addEventListener('resize', markMore);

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
      // 남은 시간 글자와 달력의 지난 마감 표시만 새로 (입력 중이면 그대로)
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
      const interactive = 'button, input, textarea, a, label, [role=button], .w-menu, .w-edit, .wq, .wval, .r-row';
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
