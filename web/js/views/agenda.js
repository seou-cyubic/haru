// 목록 보기: 오늘(또는 선택한 날)부터 다가오는 일정·할 일·공휴일

import { addDays, iso, parseISO, sameDay, today, WD } from '../dates.js';
import { routineChipsHTML } from '../routines.js';
import { dayInfo, ensureDays, isCalendarVisible, loadEvents, lunarLong, routineRecordsFor, state, visibleHolidays } from '../store.js';
import { esc } from '../ui.js';
import { eventRowHTML, eventsOn, holidayChipsHTML, todoRowHTML, visibleEvents } from './common.js';

let span = 60;

export function title() {
  const d = state.cursor;
  return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일부터`;
}

export function step(dir) {
  return addDays(state.cursor, dir * 30);
}

export function range() {
  return [state.cursor, addDays(state.cursor, span - 1)];
}

export async function render(el, app, token) {
  const [from, to] = range();
  const [events, , recs] = await Promise.all([loadEvents(from, to), ensureDays(from, to), routineRecordsFor(from, to)]);
  if (app.stale(token)) return null;
  const evs = visibleEvents(events);
  app.registerEvents(evs);
  const t0 = today();
  const parts = [];
  let month = -1;
  // 기한이 지난 할 일
  if (sameDay(from, t0)) {
    const overdue = state.todos.filter((t) => t.due_date && parseISO(t.due_date) < t0 && isCalendarVisible(t.calendar_id));
    if (overdue.length) {
      parts.push(`<section class="ag-day"><div class="ag-date"><span class="d" style="color:#d1343a">기한 지남</span></div>
        <div class="ag-items">${overdue.map((t) => todoRowHTML(t, { withDate: true })).join('')}</div></section>`);
    }
  }
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const k = iso(d);
    const info = dayInfo(k);
    const dayEvents = eventsOn(evs, d);
    const todos = state.todos.filter((t) => t.due_date === k && isCalendarVisible(t.calendar_id));
    const hols = visibleHolidays(info);
    const routineChips = routineChipsHTML(recs.get(k));
    if (!dayEvents.length && !todos.length && !hols.length && !routineChips) continue;
    if (d.getMonth() !== month) {
      month = d.getMonth();
      parts.push(`<div class="ag-month">${d.getFullYear()}년 ${d.getMonth() + 1}월</div>`);
    }
    const isToday = sameDay(d, t0);
    parts.push(`<section class="ag-day${isToday ? ' today' : ''}">
      <div class="ag-date" data-date="${k}" role="button" tabindex="0" title="${esc(lunarLong(info))}"><span class="n">${d.getDate()}</span><span class="d">${WD[d.getDay()]}${isToday ? ', 오늘' : ''}</span></div>
      <div class="ag-items">${hols.length ? `<div style="display:flex;flex-wrap:wrap;gap:4px 14px;padding:3px 0">${holidayChipsHTML(info)}</div>` : ''}
      ${routineChips ? `<div class="day-routines" data-rdate="${k}">${routineChips}</div>` : ''}
      ${dayEvents.map((o) => eventRowHTML(o, d)).join('')}${todos.map((t) => todoRowHTML(t)).join('')}</div></section>`);
  }
  el.innerHTML = `<div class="agenda">${parts.join('') || '<p class="empty">이 기간에는 일정이 없습니다.</p>'}
    <button class="btn more-btn" data-more>${span}일 더 보기</button></div>`;
  const ac = new AbortController();
  el.addEventListener(
    'click',
    (e) => {
      const t = e.target;
      const tick = t.closest('[data-tick]');
      if (tick) return app.toggleTodo(Number(tick.dataset.tick));
      const todo = t.closest('[data-todo]');
      if (todo) return app.editTodo(Number(todo.dataset.todo));
      const ev = t.closest('[data-key]');
      if (ev) return app.showEvent(ev.dataset.key, ev);
      const marks = t.closest('[data-rmarks]');
      if (marks) return app.showRoutineDay(parseISO(marks.closest('[data-rdate]').dataset.rdate), marks);
      const date = t.closest('.ag-date[data-date]');
      if (date) return app.go(parseISO(date.dataset.date), 'day');
      if (t.closest('[data-more]')) {
        span = Math.min(span + 60, 720);
        app.rerender();
      }
    },
    { signal: ac.signal },
  );
  return () => ac.abort();
}

export function resetSpan() {
  span = 60;
}

