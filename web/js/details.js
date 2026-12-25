// 일정·날짜 상세 팝오버

import { dday, fmtDateLong, fmtRange, iso, parseDT, parseISO, reminderLabel, sameDay, today } from './dates.js';
import { deleteOccurrence, openEventEditor } from './editor.js';
import { calendarById, dayInfo, ensureDays, eventColor, holidayName, isCalendarVisible, loadEvents, lunarLong, state, visibleHolidays } from './store.js';
import { del } from './api.js';
import { convertToRoutine, routineFromRule } from './routines.js';
import { esc, icon, menu, on, popover } from './ui.js';
import { eventRowHTML, eventsOn, todoRowHTML, visibleEvents } from './views/common.js';

const KIND = { substitute: '대체공휴일', bridge: '국민의 휴일', special: '특별 휴일', election: '선거일' };

/** 일정 정보 팝오버 (macOS 캘린더): 제목 · 편집 · ⋯(복제, 루틴으로 옮기기, 삭제) */
export function showEventPopover(app, occ, anchor) {
  const c = eventColor(occ);
  const cal = calendarById(occ.calendar_id);
  const start = parseDT(occ.start);
  const canRoutine = occ.recurring && routineFromRule(occ.rrule, start);
  const repeat = occ.repeat_text || (occ.is_override ? '이 날만 수정됨' : '');
  const rows = [];
  if (occ.location) rows.push(`<dt>위치</dt><dd>${esc(occ.location)}</dd>`);
  if (repeat) rows.push(`<dt>반복</dt><dd>${esc(repeat)}</dd>`);
  if (cal) rows.push(`<dt>캘린더</dt><dd><i class="cal-dot" style="--c:${c}"></i>${esc(cal.name)}</dd>`);
  if (occ.reminders.length) rows.push(`<dt>알림</dt><dd>${occ.reminders.map((m) => esc(reminderLabel(m, occ.all_day))).join(', ')}</dd>`);
  if (occ.url) rows.push(`<dt>링크</dt><dd><a href="${esc(occ.url)}" target="_blank" rel="noopener noreferrer">${esc(occ.url.replace(/^https?:\/\//, ''))}</a></dd>`);
  if (occ.notes) rows.push(`<dt>메모</dt><dd class="notes">${esc(occ.notes)}</dd>`);
  const html = `<div class="pop-head"><h3>${esc(occ.title)}</h3>
      <button type="button" class="btn" data-act="edit">편집</button>
      <button type="button" class="more-circle" data-more aria-label="더 보기" aria-haspopup="menu">${icon('more')}</button></div>
    <p class="pop-whenline"><span>${esc(fmtRange(occ))}</span><span class="pop-dday">${esc(dday(start))}</span></p>
    ${rows.length ? `<hr class="pop-sep"><dl class="pop-dl">${rows.join('')}</dl>` : ''}`;
  const pop = popover(anchor, html, { label: occ.title });
  pop.el.tabIndex = -1;
  pop.el.focus({ preventScroll: true });

  const act = (what) => {
    pop.close();
    if (what === 'edit') openEventEditor(app, { occ });
    else if (what === 'delete') deleteOccurrence(app, occ);
    else if (what === 'routine') {
      convertToRoutine(app, {
        title: occ.title,
        rule: occ.rrule,
        start,
        color: c,
        what: '일정',
        remove: async () => {
          const q = new URLSearchParams({ scope: 'all' });
          if (occ.occurrence) q.set('occurrence', occ.occurrence);
          await del(`/api/events/${occ.series_id || occ.id}?${q}`);
          app.eventsChanged();
        },
      });
    } else if (what === 'copy') {
      openEventEditor(app, {
        prefill: {
          title: `${occ.title} (복사본)`,
          notes: occ.notes,
          location: occ.location,
          url: occ.url,
          calendar_id: occ.calendar_id,
          color: occ.color,
          reminders: occ.reminders,
          allDay: occ.all_day,
          start: parseDT(occ.start),
          end: parseDT(occ.end),
        },
      });
    }
  };
  on(pop.el, 'click', '[data-act]', (_, b) => act(b.dataset.act));
  on(pop.el, 'click', '[data-more]', (_, b) => {
    // 메뉴를 열면 팝오버가 닫히므로 일정 정보는 미리 잡아 둔다
    menu(b, [
      { label: '복제', kbd: 'Ctrl+D', act: () => act('copy') },
      canRoutine ? { label: '루틴으로 옮기기…', act: () => act('routine') } : null,
      '-',
      { label: occ.recurring ? '삭제…' : '삭제', kbd: 'Delete', danger: true, act: () => act('delete') },
    ], { label: '일정 메뉴' });
  });
  // Delete: 지우기 · Ctrl+D: 복제 · Enter: 편집
  pop.el.addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea')) return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      act('delete');
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      act('copy');
    } else if (e.key === 'Enter' && e.target === pop.el) {
      e.preventDefault();
      act('edit');
    }
  });
  return pop;
}

export async function showDayPopover(app, date, anchor) {
  const k = iso(date);
  await ensureDays(date, date).catch(() => {});
  const events = visibleEvents(await loadEvents(date, date));
  app.registerEvents(events, true);
  const info = dayInfo(k);
  const hols = visibleHolidays(info);
  const holsHTML = hols
    .map((h) => {
      const note = h.note ? (h.kind === 'substitute' ? `${h.note} 대신 쉬는 날` : h.note) : '';
      const sub = [h.country === 'jp' && state.settings.jp_names !== 'ja' ? h.local_name : '', KIND[h.kind] && h.name !== KIND[h.kind] ? KIND[h.kind] : '', note]
        .filter(Boolean)
        .join(', ');
      return `<div class="pop-hol" style="--c:var(--${h.country})"><span class="who">${h.country === 'kr' ? '한국' : '일본'}</span>
        <span><b>${esc(holidayName(h))}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span></div>`;
    })
    .join('');
  const extra = [...info.terms, ...info.obs];
  const evs = eventsOn(events, date);
  const todos = state.todos.filter((t) => t.due_date === k && isCalendarVisible(t.calendar_id));
  const html = `<div class="pop-head"><h3>${esc(fmtDateLong(date, true))}</h3><span class="pop-dday">${esc(dday(date))}</span></div>
    <p class="pop-sub pop-notes">${[lunarLong(info), ...extra].filter(Boolean).map((x) => `<span>${esc(x)}</span>`).join('')}</p>
    ${holsHTML ? `<div class="pop-hols">${holsHTML}</div>` : ''}
    ${evs.length || todos.length ? `<div class="pop-list">${evs.map((o) => eventRowHTML(o, date)).join('')}${todos.map((t) => todoRowHTML(t)).join('')}</div>` : ''}
    <div class="pop-actions">
      <button type="button" class="btn" data-act="day">하루 보기</button>
      <button type="button" class="btn" data-act="new">새 일정</button>
    </div>`;
  const pop = popover(anchor, html, { label: fmtDateLong(date, true) });
  on(pop.el, 'click', '[data-act]', (_, b) => {
    pop.close();
    if (b.dataset.act === 'new') app.newEvent(sameDay(date, today()) ? {} : { start: new Date(date.getFullYear(), date.getMonth(), date.getDate(), 9) });
    else app.go(date, 'day');
  });
  on(pop.el, 'click', '[data-tick]', (e, b) => {
    e.stopPropagation();
    pop.close();
    app.toggleTodo(Number(b.dataset.tick));
  });
  on(pop.el, 'click', '.row-item[data-todo]', (e, r) => {
    if (e.target.closest('[data-tick]')) return;
    pop.close();
    app.editTodo(Number(r.dataset.todo));
  });
  on(pop.el, 'click', '.row-item[data-key]', (_, r) => {
    const occ = app.occurrence(r.dataset.key);
    pop.close();
    if (occ) showEventPopover(app, occ, anchor);
  });
  return pop;
}

export { parseISO };
