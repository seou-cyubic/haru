// 여러 보기에서 함께 쓰는 조각들

import { addDays, diffDays, fmtTime, iso, parseDT, parseISO, sameDay, startOfDay } from '../dates.js';
import { dueAt, dueKey, isDeadline, leftFull } from '../deadline.js';
import { eventColor, holidayName, isCalendarVisible, state, todoColor, visibleHolidays } from '../store.js';
import { esc, icon } from '../ui.js';

/** 일정이 걸치는 마지막 날 (자정에 끝나면 전날) */
export function lastDay(o) {
  if (o.all_day) return parseISO(o.end);
  const s = parseDT(o.start);
  const e = parseDT(o.end);
  if (e.getHours() === 0 && e.getMinutes() === 0 && diffDays(s, e) >= 1) return addDays(startOfDay(e), -1);
  return startOfDay(e);
}

export function firstDay(o) {
  return parseISO(o.start);
}

export function covers(o, d) {
  return firstDay(o) <= d && d <= lastDay(o);
}

export function isMultiDay(o) {
  return o.all_day || diffDays(firstDay(o), lastDay(o)) > 0;
}

export function visibleEvents(list) {
  return list.filter((o) => isCalendarVisible(o.calendar_id));
}

export function eventsOn(list, d) {
  return list
    .filter((o) => covers(o, d))
    .sort((a, b) => Number(b.all_day) - Number(a.all_day) || a.start.localeCompare(b.start) || a.id - b.id);
}

/** 그날 기준 시간 표시 */
export function whenOnDay(o, d) {
  if (o.all_day) return '종일';
  const s = parseDT(o.start);
  const e = parseDT(o.end);
  const startsToday = sameDay(s, d);
  const endsToday = sameDay(lastDay(o), d);
  if (startsToday && endsToday) return `${fmtTime(s)} – ${fmtTime(e)}`;
  if (startsToday) return `${fmtTime(s)}부터`;
  if (endsToday) return `${fmtTime(e)}까지`;
  return '종일';
}

export function eventRowHTML(o, d) {
  const c = eventColor(o);
  return `<div class="row-item" data-key="${esc(o.key)}" role="button" tabindex="0">
    <span class="when">${esc(whenOnDay(o, d))}</span>
    <span class="what"><i class="dotc" style="--c:${c}"></i><span class="tx"><b>${esc(o.title)}</b>${o.recurring ? icon('repeat', 'rep') : ''}</span>${o.location ? `<small>${esc(o.location)}</small>` : ''}</span>
  </div>`;
}

/** 할 일 한 줄. 마감은 '18:00까지'와 남은 시간. withDate: 다른 날의 항목이면 날짜도 */
export function todoRowHTML(t, { withDate = false } = {}) {
  const c = todoColor(t);
  const date = withDate && t.due_date ? `${parseISO(t.due_date).getMonth() + 1}월 ${parseISO(t.due_date).getDate()}일` : '';
  let when = date;
  let left = '';
  if (isDeadline(t)) {
    when = [date, `${fmtTime(t.due_time)}까지`].filter(Boolean).join(' ');
    if (!t.done) {
      const { text, level } = leftFull(dueAt(t));
      left = `<small class="left${level ? ` due-${level}` : ''}" data-due="${dueKey(t)}" data-left="full">${esc(text)}</small>`;
    }
  }
  return `<div class="row-item todo-item${isDeadline(t) ? ' dl-row' : ''}" data-todo="${t.id}" role="button" tabindex="0">
    <span class="when">${esc(when)}</span>
    <span class="what"><button class="tick sm" data-tick="${t.id}" aria-checked="${t.done}" aria-label="${esc(t.title)} 완료" style="${c ? `--c:${c}` : ''}">${icon('check')}</button>
    <span class="tx"><b>${esc(t.title)}</b>${t.repeat_text ? icon('repeat', 'rep') : ''}</span>${left}</span>
  </div>`;
}

export function holidayChipsHTML(info) {
  return visibleHolidays(info)
    .map((h) => {
      const note = h.note && h.kind === 'substitute' ? `<small>(${esc(h.note)})</small>` : '';
      const local = h.country === 'jp' && state.settings.jp_names !== 'ja' ? `<small>${esc(h.local_name)}</small>` : '';
      return `<span class="hol-chip" style="--c:var(--${h.country})" title="${h.country === 'kr' ? '한국' : '일본'} 공휴일">${esc(holidayName(h))}${note}${local}</span>`;
    })
    .join('');
}

export function key(d) {
  return iso(d);
}
