// 목록 보기: 오늘(또는 선택한 날)부터 다가오는 일정·할 일·공휴일

import { addDays, iso, parseISO, sameDay, today, WD } from '../dates.js';
import { routineChipsHTML } from '../routines.js';
import { dayInfo, ensureDays, isCalendarVisible, loadEvents, lunarLong, routineRecordsFor, state, visibleHolidays } from '../store.js';
import { esc } from '../ui.js';
import { eventRowHTML, eventsOn, holidayChipsHTML, todoRowHTML, visibleEvents } from './common.js';

const SPAN = 60;
const SPAN_MAX = 720;
let span = SPAN; // 끝까지 내리면 두 배씩 늘어난다
let shown = ''; // 마지막으로 그린 첫 날짜. 같은 날짜에서 다시 그리면 스크롤을 지킨다
const monthOf = (d) => d.getFullYear() * 12 + d.getMonth();

export function title() {
  const d = state.cursor;
  return `${d.getFullYear()}년 ${d.getMonth() + 1}월`;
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
  let month = monthOf(from); // 첫 달은 큰 제목에 있다
  // 기한이 지난 할 일
  if (sameDay(from, t0)) {
    const overdue = state.todos.filter((t) => t.due_date && parseISO(t.due_date) < t0 && isCalendarVisible(t.calendar_id));
    if (overdue.length) {
      parts.push(`<section class="ag-day overdue"><div class="ag-date"><span class="d">기한 지남</span></div>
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
    if (monthOf(d) !== month) {
      month = monthOf(d);
      parts.push(`<div class="ag-month">${d.getFullYear()}년 ${d.getMonth() + 1}월</div>`);
    }
    const isToday = sameDay(d, t0);
    parts.push(`<section class="ag-day${isToday ? ' today' : ''}">
      <div class="ag-date" data-date="${k}" role="button" tabindex="0" title="${esc(lunarLong(info))}"><span class="n">${d.getDate()}</span><span class="d">${WD[d.getDay()]}요일</span></div>
      <div class="ag-items">${hols.length ? `<div class="ag-hols">${holidayChipsHTML(info)}</div>` : ''}
      ${dayEvents.map((o) => eventRowHTML(o, d)).join('')}${todos.map((t) => todoRowHTML(t)).join('')}
      ${routineChips ? `<div class="day-routines" data-rdate="${k}">${routineChips}</div>` : ''}</div></section>`);
  }
  const top = shown === iso(from) ? el.querySelector('.agenda')?.scrollTop || 0 : 0;
  shown = iso(from);
  el.innerHTML = `<div class="agenda">${parts.join('') || '<p class="empty">일정 없음</p>'}<div data-tail></div></div>`;
  const box = el.querySelector('.agenda');
  box.scrollTop = top;
  const ac = new AbortController();
  // 끝에 가까워지면 다음 기간을 이어서 보여 준다
  if (span < SPAN_MAX) {
    const tail = new IntersectionObserver(
      ([x]) => {
        if (!x.isIntersecting) return;
        tail.disconnect();
        span = Math.min(span * 2, SPAN_MAX);
        app.rerender({ keepPopover: true });
      },
      { root: box, rootMargin: '0px 0px 600px' },
    );
    tail.observe(el.querySelector('[data-tail]'));
    ac.signal.addEventListener('abort', () => tail.disconnect());
  }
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
    },
    { signal: ac.signal },
  );
  return () => ac.abort();
}

/** 날짜를 골라 옮길 때: 첫 화면부터 다시 */
export function resetSpan() {
  span = SPAN;
  shown = '';
}

