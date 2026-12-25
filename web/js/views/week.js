// 주·3일·일 보기: 시간 격자 + 종일 영역, 드래그로 만들기/이동/길이 조절

import { addDays, addMinutes, diffDays, fmtDateLong, fmtHourLabel, fmtTime, iso, parseDT, parseISO, sameDay, startOfWeek, today, WD } from '../dates.js';
import { dueAt, dueKey, isLate, leftOf } from '../deadline.js';
import { bindRoutineRows, keepFocus, routineMarksHTML, routineRowHTML, routineSlots, tally } from '../routines.js';
import { todoRow } from '../todos.js';
import {
  dateClass, dayInfo, ensureDays, eventColor, holidayKind, holidayName, isCalendarVisible, loadEvents, loadRoutinesOn, lunarLong, lunarText,
  routineRecordsFor, state, todoColor, visibleHolidays,
} from '../store.js';
import { compact, esc, icon } from '../ui.js';
import { visibleEvents } from './common.js';

const SNAP = 15;
let userScroll = null; // 직접 굴려 옮긴 자리. 다른 주로 넘겨도 지킨다

export function dayCount(view) {
  if (view === 'day') return 1;
  return compact() ? 3 : 7;
}

export function startDate(view) {
  if (dayCount(view) === 7) return startOfWeek(state.cursor, state.settings.week_start);
  return new Date(state.cursor.getFullYear(), state.cursor.getMonth(), state.cursor.getDate());
}

export function range(view) {
  const s = startDate(view);
  return [s, addDays(s, dayCount(view) - 1)];
}

export function step(view, dir) {
  return addDays(state.cursor, dir * dayCount(view));
}

export function title(view) {
  const [a, b] = range(view);
  if (view === 'day') return fmtDateLong(a, true);
  if (a.getMonth() === b.getMonth()) return `${a.getFullYear()}년 ${a.getMonth() + 1}월`;
  if (a.getFullYear() === b.getFullYear()) return `${a.getFullYear()}년 ${a.getMonth() + 1}월 – ${b.getMonth() + 1}월`;
  return `${a.getFullYear()}년 ${a.getMonth() + 1}월 – ${b.getFullYear()}년 ${b.getMonth() + 1}월`;
}

const minutesOf = (d) => d.getHours() * 60 + d.getMinutes();

function isAllDayRow(o) {
  if (o.all_day) return true;
  return parseDT(o.end) - parseDT(o.start) >= 24 * 3600 * 1000;
}

/** 날짜 둘째 줄: 공휴일 이름, 음력(설정대로), 절기, 기념일 */
function dayNotes(info) {
  const s = state.settings;
  return [
    ...visibleHolidays(info).map((h) => `<span class="label ${h.country}" title="${esc(h.local_name)}">${esc(holidayName(h))}</span>`),
    ...[lunarText(info), ...(s.solar_terms ? info.terms : []), ...(s.observances ? info.obs : [])]
      .filter(Boolean)
      .map((x) => `<span class="note">${esc(x)}</span>`),
  ];
}

function headHTML(days, recs) {
  return days
    .map((d) => {
      const k = iso(d);
      const info = dayInfo(k);
      const hk = holidayKind(info);
      return `<div class="col${sameDay(d, today()) ? ' today' : ''}${hk ? ' hol' : ''}" ${hk ? `style="--hc:var(--${hk})"` : ''} data-date="${k}">
        <div class="wh-top"><span class="dow ${dateClass(d, info)}">${WD[d.getDay()]}</span><span class="num ${dateClass(d, info)}" role="button" tabindex="-1" aria-label="${esc(fmtDateLong(d))}">${d.getDate()}</span>${routineMarksHTML(recs.get(k), k)}</div>
        <div class="wh-sub">${dayNotes(info).join('')}</div></div>`;
    })
    .join('');
}

/** 일 보기 오른쪽: 그날의 공휴일과 음력, 할 일, 루틴 (좁은 화면에는 없다) */
function daySideHTML(day, todos, slots) {
  const k = iso(day);
  const info = dayInfo(k);
  const s = state.settings;
  const isToday = sameDay(day, today());
  const list = todos
    .filter((t) => t.due_date === k || (isToday && isLate(t)))
    .sort((a, b) => a.due_date.localeCompare(b.due_date) || (a.due_time || '99').localeCompare(b.due_time || '99'));
  const notes = [lunarLong(info), ...(s.solar_terms ? info.terms : []), ...(s.observances ? info.obs : [])].filter(Boolean);
  const hols = visibleHolidays(info);
  const { done, all } = tally(slots.map(({ slot }) => slot));
  return `<div class="ds-info">${hols.map((h) => `<b class="c-${h.country}">${esc(holidayName(h))}</b>`).join('')}${notes.map((x) => `<span>${esc(x)}</span>`).join('')}</div>
    ${list.length ? `<section class="tp-group"><h3 class="ish"><span>할 일</span><small>${list.length}</small></h3>${list.map(todoRow).join('')}</section>` : ''}
    ${slots.length ? `<section class="tp-group"><h3 class="ish"><span>루틴</span><small>${done}/${all}</small></h3>${slots.map(({ r, slot }) => routineRowHTML(r, slot, { left: false })).join('')}</section>` : ''}`;
}

function allDayHTML(days, events, todos) {
  const n = days.length;
  const items = [];
  for (const o of events.filter(isAllDayRow)) {
    const s = parseISO(o.start);
    let e = parseISO(o.end);
    if (!o.all_day) {
      const ed = parseDT(o.end);
      e = ed.getHours() === 0 && ed.getMinutes() === 0 ? addDays(parseISO(o.end), -1) : parseISO(o.end);
    }
    if (e < days[0] || s > days[n - 1]) continue;
    items.push({ o, a: Math.max(0, diffDays(days[0], s)), b: Math.min(n - 1, diffDays(days[0], e)), contL: s < days[0], contR: e > days[n - 1] });
  }
  for (const t of todos) {
    const d = parseISO(t.due_date);
    const i = diffDays(days[0], d);
    if (i >= 0 && i < n) items.push({ t, a: i, b: i });
  }
  items.sort((x, y) => x.a - y.a || y.b - y.a - (x.b - x.a) || (x.t ? 1 : 0) - (y.t ? 1 : 0));
  const lanes = [];
  for (const it of items) {
    for (let l = 0; ; l++) {
      if (!lanes[l]) lanes[l] = new Array(n).fill(false);
      let free = true;
      for (let i = it.a; i <= it.b; i++) if (lanes[l][i]) free = false;
      if (free) {
        for (let i = it.a; i <= it.b; i++) lanes[l][i] = true;
        it.lane = l;
        break;
      }
    }
  }
  const MAX = 4;
  const hidden = new Array(n).fill(0);
  const html = [];
  for (const it of items) {
    const pos = (a, b, lane) => `grid-column:${a + 1}/span ${b - a + 1};grid-row:${lane + 1}`;
    if (it.lane >= MAX - 1 && lanes.length > MAX) {
      for (let i = it.a; i <= it.b; i++) hidden[i]++;
      continue;
    }
    if (it.t) {
      const c = todoColor(it.t);
      html.push(`<div class="item todo" style="${pos(it.a, it.b, it.lane)};${c ? `--c:${c}` : ''}" data-todo="${it.t.id}">
        <span class="box" data-tick="${it.t.id}" role="checkbox" aria-checked="false" aria-label="완료"></span><span class="t">${it.t.due_time ? `${esc(fmtTime(it.t.due_time))} ` : ''}${esc(it.t.title)}</span></div>`);
    } else {
      const o = it.o;
      html.push(`<div class="item bar${it.contL ? ' cont-l' : ''}${it.contR ? ' cont-r' : ''}" style="${pos(it.a, it.b, it.lane)};--c:${eventColor(o)}" data-key="${esc(o.key)}">
        <span class="t">${esc(o.title)}</span></div>`);
    }
  }
  if (lanes.length > MAX) {
    for (let i = 0; i < n; i++) {
      if (hidden[i]) html.push(`<div class="item more" style="grid-column:${i + 1};grid-row:${MAX}" data-more="${iso(days[i])}">+${hidden[i]}개 더</div>`);
    }
  }
  return html.join('');
}

/** 하루 칸 안의 시간 일정 배치 (겹치면 나란히) */
function layoutColumn(day, events, hourH) {
  const dayStart = day;
  const dayEnd = addDays(day, 1);
  const segs = [];
  for (const o of events) {
    if (isAllDayRow(o)) continue;
    const s = parseDT(o.start);
    const e = parseDT(o.end);
    if (e <= dayStart || s >= dayEnd) continue;
    const ss = s < dayStart ? dayStart : s;
    const se = e > dayEnd ? dayEnd : e;
    segs.push({ o, s: ss, e: se, top: (minutesOf(ss) * hourH) / 60, bottom: se >= dayEnd ? 24 * hourH : (minutesOf(se) * hourH) / 60, endsHere: e <= dayEnd });
  }
  segs.sort((a, b) => a.top - b.top || b.bottom - a.bottom);
  let cluster = [];
  let clusterEnd = -1;
  const flush = () => {
    const cols = [];
    for (const sg of cluster) {
      let c = cols.findIndex((end) => end <= sg.top + 0.5);
      if (c === -1) {
        c = cols.length;
        cols.push(0);
      }
      cols[c] = Math.max(sg.bottom, sg.top + 18);
      sg.col = c;
    }
    for (const sg of cluster) sg.ncol = cols.length;
    cluster = [];
  };
  for (const sg of segs) {
    if (sg.top >= clusterEnd && cluster.length) flush();
    cluster.push(sg);
    clusterEnd = Math.max(clusterEnd, Math.max(sg.bottom, sg.top + 18));
  }
  if (cluster.length) flush();
  return segs
    .map((sg) => {
      const o = sg.o;
      const h = Math.max(sg.bottom - sg.top, 18);
      const short = h < 38;
      const w = 100 / sg.ncol;
      const from = fmtTime(parseDT(o.start));
      const time = `${from} – ${fmtTime(parseDT(o.end))}`;
      return `<div class="ev${short ? ' short' : ''}" style="top:${sg.top}px;height:${h - 1}px;left:calc(${sg.col * w}% + 2px);width:calc(${w}% - 5px);--c:${eventColor(o)}" data-key="${esc(o.key)}" title="${esc(`${o.title} ${time}`)}">
        <span class="t">${esc(o.title)}</span><span class="s">${esc(from)}<span class="e"> – ${esc(fmtTime(parseDT(o.end)))}</span></span>${!short && o.location && h > 56 ? `<span class="s">${esc(o.location)}</span>` : ''}${
          sg.endsHere && !compact() ? '<span class="resize" aria-hidden="true"></span>' : ''
        }</div>`;
    })
    .join('');
}

/**
 * 마감 표시: 그 시각에 가로선을 긋고 선 위에 깃발처럼 이름표를 세운다.
 * 바로 앞 이름표와 겹치면 선 아래로, 그래도 겹치면 앞 이름표 줄에 나란히.
 */
function deadlineMarks(day, todos, hourH) {
  const k = iso(day);
  const TAG = 19; // 이름표 높이 18 + 선과의 틈 1
  const list = todos
    .filter((t) => t.due_date === k)
    .map((t) => {
      const [h, m] = t.due_time.split(':').map(Number);
      return { t, y: ((h * 60 + m) * hourH) / 60 };
    })
    .sort((a, b) => a.y - b.y || a.t.id - b.t.id);
  const rows = []; // { top, bottom, items }
  for (const m of list) {
    const last = rows.at(-1);
    const free = (top) => !last || top >= last.bottom || top + TAG <= last.top;
    if (m.y >= TAG && free(m.y - TAG)) rows.push({ top: m.y - TAG, bottom: m.y, items: [m] });
    else if (free(m.y + 1)) rows.push({ top: m.y + 1, bottom: m.y + 1 + TAG, items: [m] });
    else last.items.push(m);
  }
  return rows
    .flatMap((row) =>
      row.items.map((m, i) => {
        const { t, y } = m;
        const c = todoColor(t) || 'var(--muted)';
        const w = 100 / row.items.length;
        const { text, level } = leftOf(dueAt(t));
        const due = dueKey(t);
        const below = row.top > y - TAG;
        return `<div class="dl${below ? ' below' : ''}${level ? ` due-${level}` : ''}" data-due="${due}" style="top:${y}px;--c:${c}">
        <div class="dl-tag" data-todo="${t.id}" role="button" tabindex="0" style="top:${row.top - y}px;left:calc(${i * w}% + 2px);max-width:calc(${w}% - 5px)"
          title="${esc(`${t.title}, ${fmtTime(t.due_time)}까지`)}" aria-label="${esc(`마감 ${fmtTime(t.due_time)}까지, ${t.title}`)}">
          <span class="box" data-tick="${t.id}" role="checkbox" aria-checked="false" aria-label="완료"></span>
          <span class="when">${esc(fmtTime(t.due_time, true))}</span><span class="t">${esc(t.title)}</span>
          <span class="left" data-due="${due}" data-left>${esc(text)}</span></div></div>`;
      }),
    )
    .join('');
}

export async function render(el, app, token, view) {
  const s = state.settings;
  const n = dayCount(view);
  const [from, to] = range(view);
  const days = Array.from({ length: n }, (_, i) => addDays(from, i));
  const single = n === 1;
  const withSide = single && !compact();
  const [events, , recs, dayRoutines] = await Promise.all([
    loadEvents(from, to),
    ensureDays(from, to),
    routineRecordsFor(from, to),
    withSide ? loadRoutinesOn(from).catch(() => []) : [],
  ]);
  if (app.stale(token)) return null;
  const evs = visibleEvents(events);
  app.registerEvents(evs);
  const todos = state.todos.filter((t) => t.due_date && isCalendarVisible(t.calendar_id));
  // 시각이 있는 할 일(마감)은 시간 격자에, 날짜만 있는 할 일은 종일 칸에
  const timed = todos.filter((t) => t.due_time);
  const dayTodos = todos.filter((t) => !t.due_time);
  const hourH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--hour-h')) || 48;
  const hours = Array.from({ length: 23 }, (_, i) => `<span style="top:${(i + 1) * hourH}px">${esc(fmtHourLabel(i + 1))}</span>`).join('');
  const cols = days
    .map(
      (d) => `<div class="wv-col${sameDay(d, today()) ? ' today' : ''}" data-date="${iso(d)}">${layoutColumn(d, evs, hourH)}${deadlineMarks(d, timed, hourH)}</div>`,
    )
    .join('');
  // 하루만 볼 때는 날짜가 큰 제목에 있으므로 날짜 머리가 없다. 좁은 화면에서는 그 자리에 공휴일과 음력, 루틴만
  const k0 = iso(from);
  let head = '';
  if (!single) head = `<div class="wv-head wv-cols"><div></div>${headHTML(days, recs)}</div>`;
  else if (!withSide) head = `<div class="wv-one" data-date="${k0}">${dayNotes(dayInfo(k0)).join('')}${routineMarksHTML(recs.get(k0), k0)}</div>`;
  const grid = `<div class="wv${single ? ' single' : ''}" style="--n:${n}">${head}
    <div class="wv-allday wv-cols"><div class="gutter">종일</div><div class="cells"><div class="bg">${days.map(() => '<div></div>').join('')}</div>${allDayHTML(days, evs, dayTodos)}</div></div>
    <div class="wv-scroll"><div class="wv-grid wv-cols"><div class="wv-hours">${hours}</div>${cols}</div></div></div>`;
  const slots = withSide && from <= today() ? routineSlots(dayRoutines, from) : []; // 아직 오지 않은 날의 루틴은 보이지 않는다
  keepFocus(el, () => {
    el.innerHTML = withSide ? `<div class="wv-day">${grid}<aside class="wv-side" aria-label="할 일과 루틴">${daySideHTML(from, todos, slots)}</aside></div>` : grid;
  });
  if (withSide) bindRoutineRows(el.querySelector('.wv-side'), () => app.routinesChanged());
  const wv = el.querySelector('.wv');
  const scroll = el.querySelector('.wv-scroll');
  wv.style.setProperty('--sbw', `${scroll.offsetWidth - scroll.clientWidth}px`);
  // 하루 시작 시각부터 보이되, 그보다 이른 일정이 있으면 그 일정부터
  const starts = evs.filter((o) => !isAllDayRow(o)).map((o) => parseDT(o.start)).filter((d) => days.some((x) => sameDay(x, d)));
  const first = Math.min(s.day_start_hour, ...starts.map((d) => d.getHours()));
  scroll.scrollTop = userScroll ?? first * hourH - 10;
  const placed = scroll.scrollTop;
  scroll.addEventListener(
    'scroll',
    () => {
      if (userScroll != null || Math.abs(scroll.scrollTop - placed) > 1) userScroll = scroll.scrollTop;
    },
    { passive: true },
  );

  // 현재 시각 선
  const drawNow = () => {
    el.querySelectorAll('.now-line').forEach((x) => x.remove());
    const now = new Date();
    const col = el.querySelector(`.wv-col[data-date="${iso(now)}"]`);
    if (col) {
      const line = document.createElement('div');
      line.className = 'now-line';
      line.style.top = `${(minutesOf(now) * hourH) / 60}px`;
      col.append(line);
    }
  };
  drawNow();
  const timer = setInterval(drawNow, 60000);

  // ── 상호작용 ──
  const ac = new AbortController();
  const sig = { signal: ac.signal };
  let suppressClick = false;
  const colAt = (x) => {
    for (const c of el.querySelectorAll('.wv-col')) {
      const r = c.getBoundingClientRect();
      if (x >= r.left && x < r.right) return c;
    }
    return null;
  };
  const minutesAt = (col, y) => {
    const r = col.getBoundingClientRect();
    const m = ((y - r.top) / hourH) * 60;
    return Math.max(0, Math.min(24 * 60, Math.round(m / SNAP) * SNAP));
  };

  el.addEventListener(
    'click',
    (e) => {
      if (suppressClick) {
        suppressClick = false;
        return;
      }
      const t = e.target;
      const tick = t.closest('[data-tick]');
      if (tick) return app.toggleTodo(Number(tick.dataset.tick));
      const todo = t.closest('[data-todo]');
      if (todo) return app.editTodo(Number(todo.dataset.todo));
      const routine = t.closest('[data-r-open]');
      if (routine) return app.openRoutineHistory(Number(routine.closest('[data-rid]').dataset.rid));
      const ev = t.closest('[data-key]');
      if (ev) return app.showEvent(ev.dataset.key, ev);
      const more = t.closest('[data-more]');
      if (more) return app.showDay(parseISO(more.dataset.more), more);
      const marks = t.closest('[data-rmarks]');
      if (marks) return app.showRoutineDay(parseISO(marks.closest('[data-date]').dataset.date), marks);
      const num = t.closest('.wv-head .num');
      if (num && view !== 'day') return app.go(parseISO(num.closest('[data-date]').dataset.date), 'day');
      const allday = t.closest('.wv-allday .cells');
      if (allday) {
        const r = allday.getBoundingClientRect();
        const i = Math.floor(((e.clientX - r.left) / r.width) * n);
        return app.newEvent({ start: days[Math.max(0, Math.min(n - 1, i))], allDay: true });
      }
      const col = t.closest('.wv-col');
      if (col) {
        const m = Math.floor(minutesAt(col, e.clientY) / 30) * 30;
        const start = addMinutes(parseISO(col.dataset.date), Math.min(m, 23 * 60 + 30));
        app.newEvent({ start, allDay: false, pickedTime: true });
      }
    },
    sig,
  );

  el.addEventListener(
    'keydown',
    (e) => {
      // 마감 이름표와 오른쪽 할 일 줄
      if (e.target.matches?.('.dl-tag, .todo-row') && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        app.editTodo(Number(e.target.dataset.todo));
      }
    },
    sig,
  );

  let drag = null;
  el.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button !== 0 || e.pointerType !== 'mouse') return;
      if (e.target.closest('.dl-tag')) return; // 마감 이름표: 누르면 편집, 동그라미는 완료
      const evEl = e.target.closest('.wv-col .ev');
      const col = e.target.closest('.wv-col');
      if (!col) return;
      if (evEl) {
        const occ = app.occurrence(evEl.dataset.key);
        if (!occ) return;
        const resize = !!e.target.closest('.resize');
        drag = {
          type: resize ? 'resize' : 'move',
          el: evEl,
          occ,
          x: e.clientX,
          y: e.clientY,
          col,
          grabMin: minutesAt(col, e.clientY),
          started: false,
        };
      } else {
        drag = { type: 'create', col, a: minutesAt(col, e.clientY), b: null, x: e.clientX, y: e.clientY, started: false };
      }
      e.preventDefault();
    },
    sig,
  );

  let ghost = null;
  const showGhost = (col, top, bottom, cls, color, text) => {
    if (!ghost) {
      ghost = document.createElement('div');
      document.body.append(ghost);
    }
    ghost.className = `ev ${cls}`;
    if (color) ghost.style.setProperty('--c', color);
    const r = col.getBoundingClientRect();
    Object.assign(ghost.style, {
      position: 'fixed',
      left: `${r.left + 2}px`,
      width: `${r.width - 5}px`,
      top: `${r.top + (top * hourH) / 60}px`,
      height: `${Math.max(((bottom - top) * hourH) / 60, 16)}px`,
    });
    ghost.innerHTML = `<span class="t">${esc(text)}</span>`;
  };

  document.addEventListener(
    'pointermove',
    (e) => {
      if (!drag) return;
      if (!drag.started && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return;
      drag.started = true;
      if (drag.type === 'create') {
        drag.b = minutesAt(drag.col, e.clientY);
        const lo = Math.min(drag.a, drag.b);
        const hi = Math.max(drag.a, drag.b, lo + SNAP);
        const base = parseISO(drag.col.dataset.date);
        showGhost(drag.col, lo, hi, 'creating', null, `${fmtTime(addMinutes(base, lo))} – ${fmtTime(addMinutes(base, hi))}`);
      } else {
        drag.el.classList.add('dragging');
        drag.el.style.opacity = '0.35';
        const s = parseDT(drag.occ.start);
        const e0 = parseDT(drag.occ.end);
        const dur = (e0 - s) / 60000;
        if (drag.type === 'move') {
          const col = colAt(e.clientX) || drag.col;
          const delta = minutesAt(drag.col, e.clientY) - drag.grabMin;
          const dayDelta = diffDays(parseISO(drag.col.dataset.date), parseISO(col.dataset.date));
          const ns = addMinutes(s, delta + dayDelta * 1440);
          drag.newStart = ns;
          drag.newEnd = addMinutes(ns, dur);
          const top = sameDay(ns, parseISO(col.dataset.date)) ? minutesOf(ns) : 0;
          showGhost(col, top, top + Math.min(dur, 24 * 60 - top), 'ghost', eventColor(drag.occ), `${fmtTime(ns)} ${drag.occ.title}`);
        } else {
          const col = drag.col;
          const base = parseISO(col.dataset.date);
          let endMin = minutesAt(col, e.clientY);
          const ne = addMinutes(base, endMin);
          const minEnd = addMinutes(s, SNAP);
          drag.newStart = s;
          drag.newEnd = ne < minEnd ? minEnd : ne;
          const top = sameDay(s, base) ? minutesOf(s) : 0;
          endMin = Math.max(endMin, top + SNAP);
          showGhost(col, top, endMin, 'ghost', eventColor(drag.occ), `${fmtTime(drag.newStart)} – ${fmtTime(drag.newEnd)}`);
        }
      }
    },
    sig,
  );

  document.addEventListener(
    'pointerup',
    () => {
      if (!drag) return;
      const dg = drag;
      drag = null;
      ghost?.remove();
      ghost = null;
      if (!dg.started) return;
      suppressClick = true;
      setTimeout(() => (suppressClick = false), 0);
      if (dg.type === 'create') {
        const lo = Math.min(dg.a, dg.b);
        const hi = Math.max(dg.a, dg.b, lo + SNAP);
        const base = parseISO(dg.col.dataset.date);
        app.newEvent({ start: addMinutes(base, lo), end: addMinutes(base, hi), allDay: false, pickedTime: 'end' });
      } else {
        dg.el.style.opacity = '';
        if (dg.newStart && (dg.newStart - parseDT(dg.occ.start) !== 0 || dg.newEnd - parseDT(dg.occ.end) !== 0)) {
          app.moveEventTo(dg.occ.key, dg.newStart, dg.newEnd);
        }
      }
    },
    sig,
  );

  return () => {
    clearInterval(timer);
    ac.abort();
    ghost?.remove();
  };
}
