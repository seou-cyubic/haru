// 연 보기: 한국·일본 공휴일 지도 + 그해 공휴일 목록(연휴 길이 포함)

import { addDays, iso, monthWeeks, parseISO, sameDay, today, WD, weekdayNames } from '../dates.js';
import { dateClass, dayInfo, ensureDays, holidayKind, holidayName, isCalendarVisible, loadEvents, state } from '../store.js';
import { esc } from '../ui.js';
import { visibleEvents } from './common.js';

export function title() {
  return `${state.cursor.getFullYear()}년`;
}

export function step(dir) {
  return new Date(state.cursor.getFullYear() + dir, state.cursor.getMonth(), 1);
}

export function range() {
  const y = state.cursor.getFullYear();
  return [new Date(y, 0, 1), new Date(y, 11, 31)];
}

/** 나라별 '쉬는 날' 연속 구간 길이 (주말 + 그 나라 공휴일) */
function offRuns(year, country) {
  const runs = new Map();
  const isOff = (d) => d.getDay() === 0 || d.getDay() === 6 || dayInfo(iso(d))[country].length > 0;
  let d = new Date(year, 0, 1);
  const end = new Date(year, 11, 31);
  while (d <= end) {
    if (!isOff(d)) {
      d = addDays(d, 1);
      continue;
    }
    let a = d;
    while (isOff(addDays(a, -1)) && addDays(a, -1).getFullYear() >= year - 1) a = addDays(a, -1);
    let b = d;
    while (isOff(addDays(b, 1))) b = addDays(b, 1);
    let len = 0;
    let hasHoliday = false;
    for (let x = a; x <= b; x = addDays(x, 1)) {
      len++;
      if (dayInfo(iso(x))[country].length) hasHoliday = true;
    }
    if (hasHoliday && len >= 3) {
      // 이 구간의 첫 공휴일에 표시
      for (let x = a; x <= b; x = addDays(x, 1)) {
        if (dayInfo(iso(x))[country].length && x.getFullYear() === year) {
          runs.set(iso(x), len);
          break;
        }
      }
    }
    d = addDays(b, 1);
  }
  return runs;
}

export async function render(el, app, token) {
  const s = state.settings;
  const y = state.cursor.getFullYear();
  const [from, to] = range();
  await ensureDays(addDays(from, -10), addDays(to, 10)).catch(() => {});
  const events = await loadEvents(from, to);
  if (app.stale(token)) return null;
  const evs = visibleEvents(events);
  app.registerEvents(evs);
  const busy = new Set();
  for (const o of evs) {
    let d = parseISO(o.start);
    const last = parseISO(o.end);
    for (let i = 0; d <= last && i < 400; i++, d = addDays(d, 1)) busy.add(iso(d));
  }
  for (const t of state.todos) if (t.due_date && isCalendarVisible(t.calendar_id)) busy.add(t.due_date);
  const t0 = today();
  const dows = weekdayNames(s.week_start);

  const months = [];
  for (let m = 0; m < 12; m++) {
    const first = new Date(y, m, 1);
    const weeks = monthWeeks(first, s.week_start);
    const cells = weeks
      .flat()
      .map((d) => {
        if (d.getMonth() !== m) return '<span></span>';
        const k = iso(d);
        const info = dayInfo(k);
        const hk = holidayKind(info);
        const cls = ['ym-day'];
        if (hk) cls.push('hol', `c-${hk}`);
        else cls.push(dateClass(d, info));
        if (sameDay(d, t0)) cls.push('today');
        if (busy.has(k)) cls.push('has-event');
        const names = [...(s.show_kr ? info.kr : []), ...(s.show_jp ? info.jp : [])].map(holidayName).join(', ');
        return `<span class="${cls.join(' ')}" ${hk ? `style="--hc:var(--${hk})"` : ''} data-date="${k}" role="button" tabindex="-1" title="${esc(
          `${m + 1}월 ${d.getDate()}일${names ? ` ${names}` : ''}`,
        )}">${d.getDate()}</span>`;
      })
      .join('');
    const cur = t0.getFullYear() === y && t0.getMonth() === m;
    months.push(`<section class="ym${cur ? ' cur' : ''}"><h3 data-month="${m}" role="button" tabindex="0">${m + 1}월</h3>
      <div class="ym-grid">${dows.map((n) => `<span class="dow">${n}</span>`).join('')}${cells}</div></section>`);
  }

  // 공휴일 목록
  const rows = [];
  const krRuns = s.show_kr ? offRuns(y, 'kr') : new Map();
  const jpRuns = s.show_jp ? offRuns(y, 'jp') : new Map();
  const stats = { kr: [0, 0], jp: [0, 0], both: 0 };
  let curMonth = -1;
  for (let d = new Date(y, 0, 1); d.getFullYear() === y; d = addDays(d, 1)) {
    const k = iso(d);
    const info = dayInfo(k);
    const kr = s.show_kr ? info.kr : [];
    const jp = s.show_jp ? info.jp : [];
    if (!kr.length && !jp.length) continue;
    const weekday = d.getDay() !== 0 && d.getDay() !== 6;
    if (kr.length) {
      stats.kr[0]++;
      if (weekday) stats.kr[1]++;
    }
    if (jp.length) {
      stats.jp[0]++;
      if (weekday) stats.jp[1]++;
    }
    if (kr.length && jp.length) stats.both++;
    if (d.getMonth() !== curMonth) {
      curMonth = d.getMonth();
      rows.push(`<div class="y-month">${curMonth + 1}월</div>`);
    }
    const nameRow = (h, run) => {
      const local = h.country === 'jp' && s.jp_names !== 'ja' ? `<span class="local">${esc(h.local_name)}</span>` : '';
      const note = h.kind === 'substitute' && h.note ? `<span class="local">(${esc(h.note)})</span>` : '';
      return `<div class="y-name" style="--c:var(--${h.country})"><i class="dot"></i><span class="nm">${esc(holidayName(h))} ${note}${local}</span>${
        run ? `<span class="run">${run}일 연휴</span>` : ''
      }</div>`;
    };
    const names = [
      ...kr.map((h, i) => nameRow(h, i === 0 ? krRuns.get(k) : 0)),
      ...jp.map((h, i) => nameRow(h, i === 0 ? jpRuns.get(k) : 0)),
    ].join('');
    rows.push(`<div class="y-row" data-date="${k}" role="button" tabindex="0">
      <div class="y-date ${dateClass(d, info)}">${d.getMonth() + 1}.${d.getDate()}<small>${WD[d.getDay()]}요일</small></div>
      <div class="y-names">${names}</div></div>`);
  }
  const stat = (key, label, v, sub) =>
    `<div class="y-stat"><span class="swatch" style="--c:var(--${key})"></span><span>${label}</span><span><b>${v}일</b>${sub ? `<small>${sub}</small>` : ''}</span></div>`;
  const statsHTML = [
    s.show_kr ? stat('kr', '한국 공휴일', stats.kr[0], `평일 ${stats.kr[1]}일`) : '',
    s.show_jp ? stat('jp', '일본 공휴일', stats.jp[0], `평일 ${stats.jp[1]}일`) : '',
    s.show_kr && s.show_jp ? stat('both', '두 나라 모두 쉬는 날', stats.both, '') : '',
  ].join('');

  el.innerHTML = `<div class="year">
    <div class="year-months">${months.join('')}</div>
    <aside class="year-side">
      <h2>${y}년 공휴일</h2>
      <div class="y-stats">${statsHTML || '<p class="hint">설정에서 공휴일 표시를 켜세요.</p>'}</div>
      ${rows.join('') || '<p class="hint">표시할 공휴일이 없습니다.</p>'}
      <p class="hint" style="margin-top:22px">연휴 길이는 주말과 그 나라 공휴일이 이어지는 날 수입니다. 선거일·임시공휴일 포함.</p>
    </aside></div>`;

  const ac = new AbortController();
  el.addEventListener(
    'click',
    (e) => {
      const day = e.target.closest('.ym-day[data-date]');
      if (day) return app.showDay(parseISO(day.dataset.date), day);
      const h = e.target.closest('h3[data-month]');
      if (h) return app.go(new Date(y, Number(h.dataset.month), 1), 'month');
      const row = e.target.closest('.y-row');
      if (row) return app.showDay(parseISO(row.dataset.date), row);
    },
    { signal: ac.signal },
  );
  el.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Enter' && e.target.closest('.y-row')) e.target.click();
    },
    { signal: ac.signal },
  );
  return () => ac.abort();
}

