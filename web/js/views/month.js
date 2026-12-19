// 월 보기: 공휴일 표시 + 여러 날 일정 막대 + 드래그로 이동/기간 선택

import { addDays, diffDays, fmtDateLong, fmtTime, iso, isoWeek, monthWeeks, parseDT, parseISO, sameDay, today, weekdayNames } from '../dates.js';
import { dueAt, dueKey, isDeadline, leftOf } from '../deadline.js';
import { routineChipsHTML, routineMarksHTML } from '../routines.js';
import {
  dateClass, dayInfo, ensureDays, eventColor, holidayKind, holidayName, isCalendarVisible, loadEvents, lunarLong,
  lunarText, routineRecordsFor, state, todoColor, visibleHolidays,
} from '../store.js';
import { compact as isCompact, esc } from '../ui.js';
import { eventRowHTML, eventsOn, firstDay, holidayChipsHTML, isMultiDay, lastDay, todoRowHTML, visibleEvents } from './common.js';

function dowClass(dow) {
  if (!state.settings.color_weekends) return '';
  return dow === 0 ? 'c-sun' : dow === 6 ? 'c-sat' : '';
}

function cellHTML(d, month, compact, recs) {
  const s = state.settings;
  const k = iso(d);
  const info = dayInfo(k);
  const hk = holidayKind(info);
  const cls = ['day-cell'];
  if (d.getMonth() !== month) cls.push('out');
  if (sameDay(d, today())) cls.push('today');
  if (hk) cls.push('hol');
  if (compact && sameDay(d, state.selected)) cls.push('selected');
  const lun = lunarText(info);
  const hols = visibleHolidays(info);
  const labels = hols.map((h) => {
    const title = `${h.country === 'kr' ? '한국' : '일본'} 공휴일: ${h.local_name}${h.note ? ` (${h.note})` : ''}`;
    return `<span class="label ${h.country}" title="${esc(title)}">${esc(holidayName(h))}</span>`;
  });
  if (compact && labels.length > 1) labels.length = 1;
  if (!compact) {
    if (s.solar_terms) labels.push(...info.terms.map((t) => `<span class="label term">${esc(t)}</span>`));
    if (s.observances) labels.push(...info.obs.map((o) => `<span class="label obs">${esc(o)}</span>`));
  }
  const marks = compact ? '' : routineMarksHTML(recs.get(k));
  return `<div class="${cls.join(' ')}" ${hk ? `style="--hc:var(--${hk})"` : ''} data-date="${k}">
    <div class="cell-head"><span class="num ${dateClass(d, info)}" role="button" tabindex="-1" aria-label="${esc(fmtDateLong(d))}">${d.getDate()}</span>${
      lun ? `<span class="lunar${lun.startsWith('음') ? ' key' : ''}">${esc(lun)}</span>` : ''
    }</div>${labels.length ? `<div class="labels">${labels.join('')}</div>` : ''}${marks ? `<div class="rmark-line">${marks}</div>` : ''}</div>`;
}

/** 한 주 안의 항목 만들기 (막대·점·할 일) */
function buildItems(week, events, todos) {
  const ws = week[0];
  const we = week[6];
  const items = [];
  for (const o of events) {
    const s = firstDay(o);
    const e = lastDay(o);
    if (e < ws || s > we) continue;
    const a = Math.max(0, diffDays(ws, s));
    const b = Math.min(6, diffDays(ws, e));
    items.push({ kind: isMultiDay(o) ? 'bar' : 'dot', o, a, b, contL: s < ws, contR: e > we });
  }
  for (const t of todos) {
    const d = parseISO(t.due_date);
    if (d < ws || d > we) continue;
    const a = diffDays(ws, d);
    items.push({ kind: 'todo', t, a, b: a });
  }
  const order = { bar: 0, dot: 1, todo: 2 };
  items.sort(
    (x, y) =>
      x.a - y.a ||
      y.b - y.a - (x.b - x.a) ||
      order[x.kind] - order[y.kind] ||
      (x.o && y.o ? x.o.start.localeCompare(y.o.start) : 0),
  );
  const lanes = [];
  for (const it of items) {
    for (let l = 0; ; l++) {
      if (!lanes[l]) lanes[l] = new Array(7).fill(false);
      let free = true;
      for (let i = it.a; i <= it.b; i++) if (lanes[l][i]) free = false;
      if (free) {
        for (let i = it.a; i <= it.b; i++) lanes[l][i] = true;
        it.lane = l;
        break;
      }
    }
  }
  return items;
}

function itemHTML(it, a, b, compact) {
  const pos = `grid-column:${a + 1}/span ${b - a + 1};grid-row:${it.lane + 1}`;
  if (it.kind === 'todo') {
    const t = it.t;
    const c = todoColor(t);
    if (isDeadline(t)) {
      // 마감: ~18:00 제목 (지나면 시각이 빨갛게)
      const { level } = leftOf(dueAt(t));
      return `<div class="item todo dl-item${level ? ` due-${level}` : ''}" style="${pos};${c ? `--c:${c}` : ''}" data-todo="${t.id}" data-due="${dueKey(t)}"
        title="${esc(`${t.title} · ${fmtTime(t.due_time)}까지`)}">
        <span class="box" data-tick="${t.id}" role="checkbox" aria-checked="false" aria-label="${esc(t.title)} 완료"></span><span class="time">${esc(fmtTime(t.due_time, true))}</span><span class="t">${esc(t.title)}</span></div>`;
    }
    return `<div class="item todo" style="${pos};${c ? `--c:${c}` : ''}" data-todo="${t.id}" title="${esc(t.title)}">
      <span class="box" data-tick="${t.id}" role="checkbox" aria-checked="false" aria-label="${esc(t.title)} 완료"></span><span class="t">${esc(t.title)}</span></div>`;
  }
  const o = it.o;
  const c = eventColor(o);
  const time = o.all_day ? '' : fmtTime(parseDT(o.start), true);
  const title = `${o.title}${time ? ` (${time})` : ''}`;
  if (it.kind === 'dot') {
    return `<div class="item dot" style="${pos};--c:${c}" data-key="${esc(o.key)}" title="${esc(title)}">${
      compact ? '' : `<span class="time">${esc(time)}</span>`
    }<span class="t">${esc(o.title)}</span></div>`;
  }
  const contL = a > it.a || it.contL;
  const contR = b < it.b || it.contR;
  const showTime = time && !contL;
  return `<div class="item bar${contL ? ' cont-l' : ''}${contR ? ' cont-r' : ''}" style="${pos};--c:${c}" data-key="${esc(o.key)}" title="${esc(title)}">
    <span class="t">${showTime ? `${esc(time)} ` : ''}${esc(o.title)}</span></div>`;
}

function layoutRow(row, week, events, todos, compact) {
  const cells = row.querySelectorAll('.day-cell');
  let head = 0;
  for (const c of cells) {
    const h =
      c.querySelector('.cell-head').offsetHeight +
      (c.querySelector('.labels')?.offsetHeight || 0) +
      (c.querySelector('.rmark-line')?.offsetHeight || 0);
    head = Math.max(head, h);
  }
  head += compact ? 5 : 6;
  const laneH = 17;
  const gap = 1;
  let maxLanes = Math.max(0, Math.floor((row.clientHeight - head - 4 + gap) / (laneH + gap)));
  if (compact) maxLanes = Math.min(maxLanes, 4);
  const items = buildItems(week, events, todos);
  const used = new Array(7).fill(0);
  for (const it of items) for (let i = it.a; i <= it.b; i++) used[i] = Math.max(used[i], it.lane + 1);
  const limit = used.map((u) => (u > maxLanes && !compact ? Math.max(0, maxLanes - 1) : maxLanes));
  const hidden = new Array(7).fill(0);
  const html = [];
  for (const it of items) {
    let start = null;
    for (let i = it.a; i <= it.b + 1; i++) {
      const vis = i <= it.b && it.lane < limit[i];
      if (vis && start === null) start = i;
      if (!vis && start !== null) {
        html.push(itemHTML(it, start, i - 1, compact));
        start = null;
      }
      if (i <= it.b && !vis) hidden[i]++;
    }
  }
  if (!compact) {
    for (let i = 0; i < 7; i++) {
      if (hidden[i] > 0 && maxLanes > 0) {
        html.push(
          `<div class="item more" style="grid-column:${i + 1};grid-row:${limit[i] + 1}" data-more="${iso(week[i])}" role="button">+${hidden[i]}개 더</div>`,
        );
      }
    }
  }
  const box = row.querySelector('.week-items');
  box.style.top = `${head}px`;
  box.style.setProperty('--lane-h', `${laneH}px`);
  box.innerHTML = html.join('');
}

/** 좁은 화면(휴대폰) 칸: 숫자 · 공휴일 이름(또는 절기·음력) · 점 */
function compactCellHTML(d, month, events, todos) {
  const k = iso(d);
  const info = dayInfo(k);
  const hk = holidayKind(info);
  const cls = ['day-cell'];
  if (d.getMonth() !== month) cls.push('out');
  if (sameDay(d, today())) cls.push('today');
  else if (sameDay(d, state.selected)) cls.push('selected');
  const hols = visibleHolidays(info);
  let lab = '';
  let lcls = '';
  if (hols.length) {
    lab = holidayName(hols[0]);
    lcls = `c-${hk}`;
  } else if (state.settings.solar_terms && info.terms.length) lab = info.terms[0];
  else {
    const lun = lunarText(info);
    if (lun && lun.startsWith('음')) lab = lun;
  }
  const dots = [
    ...eventsOn(events, d).map((o) => `<i class="cdot" style="--c:${eventColor(o)}"></i>`),
    ...todos.filter((t) => t.due_date === k).map((t) => `<i class="cring" style="--c:${todoColor(t) || 'var(--label-2)'}"></i>`),
  ];
  const n = dots.length;
  const label = `${fmtDateLong(d)}${hols.length ? `, ${hols.map(holidayName).join(', ')}` : ''}${n ? `, 항목 ${n}개` : ''}`;
  return `<button type="button" class="${cls.join(' ')}" data-date="${k}" aria-label="${esc(label)}"${sameDay(d, state.selected) ? ' aria-current="date"' : ''}>
    <span class="num ${dateClass(d, info)}">${d.getDate()}</span><span class="clab ${lcls}">${esc(lab)}</span><span class="cdots">${dots.slice(0, 4).join('')}</span></button>`;
}

function dayListHTML(d, events, recs) {
  const k = iso(d);
  const routineChips = routineChipsHTML(recs.get(k));
  const info = dayInfo(k);
  const evs = eventsOn(events, d);
  const todos = state.todos.filter((t) => t.due_date === k && isCalendarVisible(t.calendar_id));
  const chips = holidayChipsHTML(info);
  const extra = [...(state.settings.solar_terms ? info.terms : []), ...(state.settings.observances ? info.obs : [])];
  const sub = [lunarLong(info), ...extra].filter(Boolean).join(' · ');
  return `<div class="dl-head"><h2>${esc(fmtDateLong(d))}</h2>${sub ? `<span class="dl-sub">${esc(sub)}</span>` : ''}</div>
    ${chips ? `<div class="dl-chips">${chips}</div>` : ''}
    ${routineChips ? `<div class="day-routines" data-rdate="${k}">${routineChips}</div>` : ''}
    <div class="ag-items">${evs.map((o) => eventRowHTML(o, d)).join('')}${todos.map((t) => todoRowHTML(t)).join('')}</div>
    ${!evs.length && !todos.length ? '<p class="empty-note">일정 없음</p>' : ''}`;
}

export async function render(el, app, token) {
  const s = state.settings;
  const compact = isCompact();
  const weeks = monthWeeks(state.cursor, s.week_start);
  const from = weeks[0][0];
  const to = weeks[weeks.length - 1][6];
  const [events, , recs] = await Promise.all([loadEvents(from, to), ensureDays(from, to), routineRecordsFor(from, to)]);
  if (app.stale(token)) return null;
  const evs = visibleEvents(events);
  app.registerEvents(evs);
  const todos = state.todos.filter((t) => t.due_date && isCalendarVisible(t.calendar_id));
  const month = state.cursor.getMonth();
  const showWk = s.show_week_numbers && !compact;
  const dows = weekdayNames(s.week_start)
    .map((n, i) => `<div class="${dowClass((i + s.week_start) % 7)}">${n}</div>`)
    .join('');
  if (compact) {
    const cells = weeks.flat().map((d) => compactCellHTML(d, month, evs, todos)).join('');
    el.innerHTML = `<div class="month month-mobile compact"><div class="dow-row">${dows}</div>
      <div class="cgrid">${cells}</div><div class="day-list" aria-live="polite">${dayListHTML(state.selected, evs, recs)}</div></div>`;
  } else {
    const rows = weeks
      .map(
        (w, wi) =>
          `<div class="week-row" data-week="${wi}">${showWk ? `<div class="wk-num">${isoWeek(w[0])}주</div>` : ''}${w
            .map((d) => cellHTML(d, month, compact, recs))
            .join('')}<div class="week-items"></div></div>`,
      )
      .join('');
    el.innerHTML = `<div class="month${showWk ? ' with-wk' : ''}"><div class="dow-row">${showWk ? '<div></div>' : ''}${dows}</div>
      <div class="month-body" style="grid-template-rows:repeat(${weeks.length},minmax(0,1fr))">${rows}</div></div>`;
  }
  el.querySelectorAll('.week-row').forEach((row, i) => layoutRow(row, weeks[i], evs, todos, compact));

  // ── 상호작용 ──
  const ac = new AbortController();
  const sig = { signal: ac.signal };
  let suppressClick = false;

  const dateAt = (x, y) => {
    const row = document.elementFromPoint(x, y)?.closest('.week-row');
    if (!row) return null;
    for (const c of row.querySelectorAll('.day-cell')) {
      const r = c.getBoundingClientRect();
      if (x >= r.left && x < r.right) return c.dataset.date;
    }
    return null;
  };

  el.addEventListener(
    'click',
    (e) => {
      if (suppressClick) {
        suppressClick = false;
        e.stopPropagation();
        return;
      }
      const t = e.target;
      const tick = t.closest('[data-tick]');
      if (tick) return app.toggleTodo(Number(tick.dataset.tick));
      const todo = t.closest('[data-todo]');
      if (todo) return app.editTodo(Number(todo.dataset.todo));
      const ev = t.closest('[data-key]');
      if (ev) return app.showEvent(ev.dataset.key, ev);
      const marks = t.closest('[data-rmarks]');
      if (marks) {
        const dateEl = marks.closest('[data-date], [data-rdate]');
        return app.showRoutineDay(parseISO(dateEl.dataset.date || dateEl.dataset.rdate), marks);
      }
      const more = t.closest('[data-more]');
      if (more) return app.showDay(parseISO(more.dataset.more), more);
      const num = t.closest('.num');
      const cell = t.closest('.day-cell');
      if (num && cell && !compact) return app.go(parseISO(cell.dataset.date), 'day');
      if (cell) {
        const d = parseISO(cell.dataset.date);
        if (compact) {
          state.selected = d;
          if (d.getMonth() !== state.cursor.getMonth()) app.go(d);
          else app.rerender();
        } else {
          app.newEvent({ start: d, allDay: true });
        }
      }
    },
    sig,
  );

  if (!compact) {
    let drag = null;
    el.addEventListener(
      'pointerdown',
      (e) => {
        if (e.button !== 0 || e.pointerType !== 'mouse') return;
        const item = e.target.closest('.item[data-key]');
        if (item) {
          drag = { type: 'move', item, key: item.dataset.key, x: e.clientX, y: e.clientY, origin: dateAt(e.clientX, e.clientY), started: false };
          return;
        }
        const cell = e.target.closest('.day-cell');
        if (cell && !e.target.closest('.num, .item, .rmarks')) {
          drag = { type: 'range', a: cell.dataset.date, b: cell.dataset.date, x: e.clientX, y: e.clientY, started: false };
        }
      },
      sig,
    );
    const highlight = (a, b) => {
      const [lo, hi] = a <= b ? [a, b] : [b, a];
      el.querySelectorAll('.day-cell').forEach((c) => c.classList.toggle('drop', c.dataset.date >= lo && c.dataset.date <= hi));
    };
    document.addEventListener(
      'pointermove',
      (e) => {
        if (!drag) return;
        if (!drag.started && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
        if (!drag.started) {
          drag.started = true;
          if (drag.type === 'move') {
            el.querySelectorAll(`[data-key="${CSS.escape(drag.key)}"]`).forEach((n) => n.classList.add('dragging'));
            document.body.style.cursor = 'grabbing';
          }
        }
        const d = dateAt(e.clientX, e.clientY);
        if (!d) return;
        if (drag.type === 'move') highlight(d, d);
        else {
          drag.b = d;
          highlight(drag.a, drag.b);
        }
      },
      sig,
    );
    document.addEventListener(
      'pointerup',
      (e) => {
        if (!drag) return;
        const dg = drag;
        drag = null;
        document.body.style.cursor = '';
        if (!dg.started) return;
        suppressClick = true;
        setTimeout(() => (suppressClick = false), 0);
        el.querySelectorAll('.drop').forEach((c) => c.classList.remove('drop'));
        el.querySelectorAll('.dragging').forEach((n) => n.classList.remove('dragging'));
        if (dg.type === 'move') {
          const target = dateAt(e.clientX, e.clientY);
          if (target && dg.origin && target !== dg.origin) {
            app.moveEventByDays(dg.key, diffDays(parseISO(dg.origin), parseISO(target)));
          }
        } else {
          const [lo, hi] = dg.a <= dg.b ? [dg.a, dg.b] : [dg.b, dg.a];
          app.newEvent({ start: parseISO(lo), end: parseISO(hi), allDay: true });
        }
      },
      sig,
    );
  }
  return () => ac.abort();
}

export function title() {
  const d = state.cursor;
  return `${d.getFullYear()}년 ${d.getMonth() + 1}월`;
}

export function step(dir) {
  const d = state.cursor;
  return new Date(d.getFullYear(), d.getMonth() + dir, 1);
}

export function range() {
  const weeks = monthWeeks(state.cursor, state.settings.week_start);
  return [weeks[0][0], weeks[weeks.length - 1][6]];
}

