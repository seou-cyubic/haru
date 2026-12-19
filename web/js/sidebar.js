// 사이드바 (macOS 캘린더): 내 캘린더 · 공휴일 (체크 + 오른쪽 클릭 색 메뉴), 아래쪽 미니 달력, 계정 메뉴

import { post, put } from './api.js';
import { addDays, iso, monthWeeks, parseISO, sameDay, today, weekdayNames } from './dates.js';
import { dateClass, dayInfo, ensureDays, saveSettings, state } from './store.js';
import { colorPicker, compact, contextMenu, dialog, esc, icon, menu, on, PRESET_NAMES, PRESETS, toastError } from './ui.js';

let mini = null;

const HOLIDAYS = [
  { key: 'kr', label: '한국 공휴일', color: 'kr_color', show: 'show_kr' },
  { key: 'jp', label: '일본 공휴일', color: 'jp_color', show: 'show_jp' },
  { key: 'both', label: '두 나라 모두 쉬는 날', color: 'both_color', show: null },
];

function miniHTML(range) {
  const s = state.settings;
  const weeks = monthWeeks(mini, s.week_start);
  const [a, b] = range || [];
  const t0 = today();
  const cells = weeks
    .flat()
    .map((d) => {
      const info = dayInfo(iso(d));
      const cls = ['mini-day'];
      if (d.getMonth() !== mini.getMonth()) cls.push('out');
      if (a && d >= a && d <= b && state.view !== 'year' && state.view !== 'month') cls.push('in-range');
      if (sameDay(d, t0)) cls.push('today');
      else if (state.selected && sameDay(d, state.selected) && state.view !== 'year') cls.push('sel');
      const c = dateClass(d, info);
      return `<button type="button" class="${cls.join(' ')} ${c}" data-mini="${iso(d)}" aria-label="${d.getMonth() + 1}월 ${d.getDate()}일">${d.getDate()}</button>`;
    })
    .join('');
  return `<div class="mini-head"><span>${mini.getFullYear()}년 ${mini.getMonth() + 1}월</span>
      <span class="mini-nav"><button type="button" data-mini-nav="-1" aria-label="이전 달">${icon('chevL')}</button><button type="button" data-mini-nav="1" aria-label="다음 달">${icon('chevR')}</button></span></div>
    <div class="mini-grid">${weekdayNames(s.week_start).map((n) => `<span class="dow">${n}</span>`).join('')}${cells}</div>`;
}

const check = (on, color) => `<span class="side-check${on ? '' : ' off'}" style="--c:${esc(color)}">${on ? icon('check') : ''}</span>`;

function listHTML() {
  const s = state.settings;
  const cals = state.calendars
    .map(
      (c) => `<button type="button" class="side-row" role="checkbox" aria-checked="${!!c.visible}" data-cal="${c.id}">
        ${check(c.visible, c.color)}<span class="grow">${esc(c.name)}</span></button>`,
    )
    .join('');
  const hols = HOLIDAYS.map((h) =>
    h.show
      ? `<button type="button" class="side-row" role="checkbox" aria-checked="${!!s[h.show]}" data-hol="${h.key}">
          ${check(s[h.show], s[h.color])}<span class="grow">${h.label}</span></button>`
      : `<button type="button" class="side-row legend" data-hol="${h.key}" aria-label="${h.label} 색 바꾸기">
          <span class="side-check legend" style="--c:${esc(s[h.color])}"></span><span class="grow">${h.label}</span></button>`,
  ).join('');
  return `<h2 class="side-head">내 캘린더</h2>${cals}<h2 class="side-head">공휴일</h2>${hols}`;
}

function accountName() {
  const me = state.me || {};
  return me.mode === 'single' ? '개인용' : me.user?.username || '';
}

export function renderSidebar(el, app, range) {
  if (!mini) mini = new Date(state.cursor.getFullYear(), state.cursor.getMonth(), 1);
  el.innerHTML = `
    <div class="side-scroll" data-side-list>${listHTML()}</div>
    <section class="mini" data-mini-root>${miniHTML(range)}</section>
    <button type="button" class="acct" data-account aria-haspopup="menu" aria-label="${esc(accountName())} 계정 메뉴: 설정, 키보드 단축키">
      <span class="avatar">${icon('person')}</span><span class="grow">${esc(accountName())}</span>${icon('chevUD', 'acct-chev')}</button>`;
  ensureDays(addDays(mini, -7), addDays(mini, 45))
    .then(() => {
      const m = el.querySelector('[data-mini-root]');
      if (m) m.innerHTML = miniHTML(range);
    })
    .catch(() => {});
}

export function syncMini(cursor) {
  mini = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
}

// ───────── 동작 (사이드바와 '캘린더 표시' 시트가 같이 쓴다) ─────────

async function toggleCalendar(app, id) {
  const c = state.calendars.find((x) => x.id === id);
  if (!c) return;
  c.visible = !c.visible;
  app.calendarsChanged();
  try {
    await put(`/api/calendars/${c.id}`, c);
  } catch (e) {
    toastError(e);
  }
}

function toggleHoliday(app, key) {
  const h = HOLIDAYS.find((x) => x.key === key);
  if (!h?.show) return;
  saveSettings({ [h.show]: !state.settings[h.show] });
  app.settingsChanged();
}

async function setCalendarColor(app, id, color) {
  const c = state.calendars.find((x) => x.id === id);
  if (!c || !color) return;
  c.color = color;
  app.calendarsChanged();
  try {
    await put(`/api/calendars/${c.id}`, c);
  } catch (e) {
    toastError(e);
  }
}

function setHolidayColor(app, key, color) {
  const h = HOLIDAYS.find((x) => x.key === key);
  if (!h || !color) return;
  saveSettings({ [h.color]: color });
  app.settingsChanged();
}

/** macOS 캘린더의 문맥 메뉴처럼: 색 목록 + 사용자 지정 색… */
function colorItems(current, pick, anchor, title) {
  const cur = String(current || '').toUpperCase();
  const known = PRESETS.includes(cur);
  return [
    ...PRESETS.map((c, i) => ({ label: PRESET_NAMES[i], color: c, checked: c === cur, radio: true, act: () => pick(c) })),
    { label: '사용자 지정 색…', checked: !known && !!cur, radio: true, act: () => colorPicker(anchor, cur, (c) => c && pick(c), { title }) },
  ];
}

export function calendarMenu(app, id, anchor) {
  const c = state.calendars.find((x) => x.id === id);
  if (!c) return null;
  return [
    { label: c.visible ? '숨기기' : '보이기', act: () => toggleCalendar(app, id) },
    '-',
    ...colorItems(c.color, (color) => setCalendarColor(app, id, color), anchor, `${c.name} 색`),
    '-',
    { label: '캘린더 관리…', act: () => app.openSettings('calendars') },
  ];
}

export function holidayMenu(app, key, anchor) {
  const h = HOLIDAYS.find((x) => x.key === key);
  if (!h) return null;
  const s = state.settings;
  return [
    h.show ? { label: s[h.show] ? '숨기기' : '보이기', act: () => toggleHoliday(app, key) } : null,
    h.show ? '-' : null,
    ...colorItems(s[h.color], (color) => setHolidayColor(app, key, color), anchor, `${h.label} 색`),
    '-',
    { label: '공휴일 설정…', act: () => app.openSettings('holidays') },
  ];
}

/** 계정 메뉴: 설정… · 키보드 단축키 · 로그아웃 */
export function accountMenu(app, anchor) {
  const multi = state.me?.mode !== 'single';
  menu(anchor, [
    { label: '설정…', kbd: 'Ctrl+,', act: () => app.openSettings() },
    { label: '키보드 단축키', act: () => app.openShortcuts() },
    multi ? '-' : null,
    multi
      ? {
          label: '로그아웃',
          act: async () => {
            await post('/api/auth/logout').catch(() => {});
            location.reload();
          },
        }
      : null,
  ], { label: '계정' });
}

export function bindSidebar(el, app) {
  on(el, 'click', '[data-mini-nav]', (_, b) => {
    mini = new Date(mini.getFullYear(), mini.getMonth() + Number(b.dataset.miniNav), 1);
    ensureDays(addDays(mini, -7), addDays(mini, 45))
      .catch(() => {})
      .then(() => {
        el.querySelector('[data-mini-root]').innerHTML = miniHTML(app.range());
      });
  });
  on(el, 'click', '[data-mini]', (_, b) => {
    const d = parseISO(b.dataset.mini);
    state.selected = d;
    app.closeNav();
    app.go(d, state.view === 'year' ? 'month' : state.view);
  });
  on(el, 'click', '[data-cal]', (_, b) => toggleCalendar(app, Number(b.dataset.cal)));
  on(el, 'click', '[data-hol]', (_, b) => {
    const key = b.dataset.hol;
    if (key === 'both') menu(b, holidayMenu(app, key, b), { label: '두 나라 모두 쉬는 날' });
    else toggleHoliday(app, key);
  });
  contextMenu(el, '[data-cal]', (b) => calendarMenu(app, Number(b.dataset.cal), b));
  contextMenu(el, '[data-hol]', (b) => holidayMenu(app, b.dataset.hol, b));
  on(el, 'click', '[data-account]', (_, b) => accountMenu(app, b));
}

// ───────── 좁은 화면: '⋯' → '캘린더 표시…' 시트 ─────────

export function openCalendarsSheet(app) {
  const s = () => state.settings;
  const rows = () => `
    <section class="group"><h3 class="group-head">내 캘린더</h3><div class="group-list">${state.calendars
      .map(
        (c) => `<div class="group-row cal-row"><button type="button" class="row-main" role="checkbox" aria-checked="${!!c.visible}" data-cal="${c.id}">
            ${check(c.visible, c.color)}<span class="row-text">${esc(c.name)}</span></button>
          <button type="button" class="well" style="--c:${esc(c.color)}" data-cal-color="${c.id}" aria-label="${esc(c.name)} 색 바꾸기"></button></div>`,
      )
      .join('')}</div></section>
    <section class="group"><h3 class="group-head">공휴일</h3><div class="group-list">${HOLIDAYS.map(
      (h) => `<div class="group-row cal-row">${
        h.show
          ? `<button type="button" class="row-main" role="checkbox" aria-checked="${!!s()[h.show]}" data-hol="${h.key}">${check(s()[h.show], s()[h.color])}<span class="row-text">${h.label}</span></button>`
          : `<span class="row-main">${'<span class="side-check legend" style="--c:' + esc(s()[h.color]) + '"></span>'}<span class="row-text">${h.label}</span></span>`
      }<button type="button" class="well" style="--c:${esc(s()[h.color])}" data-hol-color="${h.key}" aria-label="${h.label} 색 바꾸기"></button></div>`,
    ).join('')}</div>
    <p class="group-foot">색을 누르면 바꿀 수 있습니다.</p></section>`;
  const dl = dialog({ title: '캘린더 표시', className: 'cal-sheet', body: `<div data-rows>${rows()}</div>` });
  const box = dl.el.querySelector('[data-rows]');
  const repaint = () => (box.innerHTML = rows());
  on(box, 'click', '[data-cal]', async (_, b) => {
    await toggleCalendar(app, Number(b.dataset.cal));
    repaint();
  });
  on(box, 'click', '[data-hol]', (_, b) => {
    toggleHoliday(app, b.dataset.hol);
    repaint();
  });
  on(box, 'click', '[data-cal-color]', (_, b) => {
    const id = Number(b.dataset.calColor);
    const c = state.calendars.find((x) => x.id === id);
    colorPicker(b, c?.color, async (color) => {
      await setCalendarColor(app, id, color);
      repaint();
    }, { title: `${c?.name || ''} 색` });
  });
  on(box, 'click', '[data-hol-color]', (_, b) => {
    const h = HOLIDAYS.find((x) => x.key === b.dataset.holColor);
    colorPicker(b, s()[h.color], (color) => {
      setHolidayColor(app, h.key, color);
      repaint();
    }, { title: `${h.label} 색` });
  });
  return dl;
}


