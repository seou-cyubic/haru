// 루틴: 매일·매주·매월 하는 일의 체크리스트, 편집기, 기록 달력, 캘린더 표시

import { del, get, post, put } from './api.js';
import { addDays, addMonths, fmtDateLong, fmtTime, iso, monthWeeks, parseDT, parseISO, sameDay, today, WD, weekdayNames } from './dates.js';
import { activeRoutines, loadRoutines, loadRoutinesOn, nowLocal, routineById, saveRoutineRecord, state } from './store.js';
import {
  colorPicker, compact, confirmDialog, dateFields, dialog, emptyState, esc, icon, menu, on, popover, PRESETS, toast, toastError,
} from './ui.js';

// ───────── 표시 문자열 ─────────

const nf = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 2 });
export const fmtNum = (v) => (v == null || Number.isNaN(v) ? '' : nf.format(v));
export const fmtValue = (r, v) => (v == null ? '' : `${fmtNum(v)}${r.unit || ''}`);

export const PERIOD_NAME = { daily: '매일', weekly: '매주', monthly: '매월' };
const UNIT_WORD = { daily: '일', weekly: '주', monthly: '달' };
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

const clock = (t) => (t === '00:00' ? '자정' : fmtTime(t));

/** 받침에 맞는 조사: josa('헬스', '을', '를') → '를' (한글이 아니면 '을(를)') */
function josa(word, withFinal, withoutFinal) {
  const c = String(word).trim().charCodeAt(String(word).trim().length - 1);
  if (!(c >= 0xac00 && c <= 0xd7a3)) return `${withFinal}(${withoutFinal})`;
  return (c - 0xac00) % 28 ? withFinal : withoutFinal;
}

export function daysText(mask) {
  if (mask === 127) return '매일';
  if (mask === 62) return '평일';
  if (mask === 65) return '주말';
  return `${DAY_ORDER.filter((d) => mask & (1 << d))
    .map((d) => WD[d])
    .join(', ')}요일`;
}

/** 예: "매일 04:00에 초기화", "매주 월요일 자정에 초기화". 요일이 여럿이면 두 도막으로 나눈다 */
export function ruleText(r) {
  const t = clock(r.reset_time);
  if (r.period === 'weekly') return `매주 ${WD[r.reset_weekday]}요일 ${t}에 초기화`;
  if (r.period === 'monthly') return `매월 ${r.reset_day === 31 ? '말일' : `${r.reset_day}일`} ${t}에 초기화`;
  return `${daysText(r.days)}${r.days === 127 ? ' ' : '\n'}${t}에 초기화`;
}
const ruleSpans = (r) => ruleText(r).split('\n').map((x) => `<span>${esc(x)}</span>`).join('');

/** 초기화까지: "7시간 뒤 초기화" */
export function resetIn(r) {
  const ms = parseDT(r.current.ends_at) - Date.now();
  if (ms <= 60000) return '곧 초기화';
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m}분 뒤 초기화`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}시간 뒤 초기화`;
  return `${Math.floor(h / 24)}일 뒤 초기화`;
}

/** 기간 이름: 12월 19일 / 12월 14일 – 20일 / 12월 */
export function periodText(r, slot) {
  const a = parseISO(slot.first_day);
  const b = parseISO(slot.last_day);
  if (r.period === 'daily') return `${a.getMonth() + 1}월 ${a.getDate()}일`;
  if (r.period === 'monthly' && a.getDate() === 1) return `${a.getMonth() + 1}월`;
  return `${a.getMonth() + 1}월 ${a.getDate()}일 – ${a.getMonth() === b.getMonth() ? '' : `${b.getMonth() + 1}월 `}${b.getDate()}일`;
}

function streakText(r) {
  return r.streak >= 2 ? `${r.streak}${UNIT_WORD[r.period]} 연속` : '';
}

function totalText(r) {
  if (r.kind !== 'number' || !r.totals) return '';
  if (r.period === 'daily') return r.totals.week ? `이번 주 ${fmtValue(r, r.totals.week)}` : '';
  return r.totals.year ? `올해 ${fmtValue(r, r.totals.year)}` : '';
}

const STATUS_WORD = { done: '완료', missed: '미완료', open: '진행 중', none: '기록 없음', future: '' };

/** 완료한 수와 전체 수. 쉬는 날인 루틴은 기록이 있을 때만 센다 */
export function tally(slots) {
  const due = slots.filter((s) => s.scheduled || s.status === 'done' || s.status === 'missed');
  return { done: due.filter((s) => s.status === 'done').length, all: due.length };
}

// ───────── 체크리스트 한 줄 ─────────

/**
 * 루틴 한 줄. slot은 그 기간의 기록 (기본은 지금 기간).
 * period: 매주·매월 루틴에 기간 이름을 붙임 (지난 날 기록을 볼 때)
 */
/** 목표까지 얼마나 했는지 보여 주는 고리 (0~1) */
function progressRing(pct) {
  const R = 9.25;
  const C = 2 * Math.PI * R;
  const arc = pct > 0 ? `<circle class="pg" cx="11" cy="11" r="${R}" stroke-dasharray="${(C * pct).toFixed(2)} ${C.toFixed(2)}"/>` : '';
  return `<svg class="r-ring" viewBox="0 0 22 22" aria-hidden="true"><circle class="tr" cx="11" cy="11" r="${R}"/>${arc}</svg>`;
}

/**
 * left: 초기화까지 남은 시간 (묶음 머리에 이미 적었으면 끈다)
 * valueText: 숫자 루틴의 값을 입력 칸 대신 글자로 (위젯). 비어 있으면 '기록' 단추,
 * 왼쪽 동그라미는 목표까지 차오르는 고리이고 목표를 채우면 체크. 누르면 위젯이 입력 판을 띄운다.
 */
export function routineRowHTML(r, slot = r.current, { period = false, meta = true, sortable = false, valueText = false, left = true } = {}) {
  const st = slot.status;
  const open = slot.state === 'open';
  const future = slot.state === 'future';
  const cls = ['r-row', `s-${st}`];
  if (!slot.scheduled && st !== 'done') cls.push('rest');
  const bits = [];
  if (period && r.period !== 'daily') bits.push(periodText(r, slot));
  if (meta) {
    if (open && !slot.scheduled && st !== 'done') bits.push('오늘은 쉬는 날');
    if (st === 'missed') bits.push('미완료');
    if (open) {
      const sk = streakText(r);
      if (sk) bits.push(sk);
    }
    if (r.kind === 'number') {
      if (r.target != null) bits.push(`목표 ${esc(fmtValue(r, r.target))}`);
      if (open) {
        const t = totalText(r);
        if (t) bits.push(esc(t));
      }
    }
    if (open && left) bits.push(resetIn(r));
  }
  const metaHTML = bits.filter(Boolean).length ? `<span class="r-meta">${bits.filter(Boolean).map((x) => `<span>${x}</span>`).join('')}</span>` : '';
  const head = `<div class="r-main" data-r-open role="button" tabindex="-1"><span class="r-title">${esc(r.title)}</span>${metaHTML}</div>`;
  const attrs = `class="${cls.join(' ')}" data-rid="${r.id}" data-period="${slot.period}" style="--c:${esc(r.color)}"`;
  const grip = sortable
    ? `<button type="button" class="r-grip" data-r-drag aria-label="${esc(r.title)} 순서 바꾸기 (위아래 화살표)" title="끌어서 순서 바꾸기">${icon('grip')}</button>`
    : '';
  if (r.kind === 'number' && valueText) {
    const v = slot.value;
    const pct = r.target ? Math.min(1, (v || 0) / r.target) : v ? 1 : 0;
    const dot = st === 'done' ? `<span class="r-dot" aria-hidden="true">${icon('check')}</span>` : `<span class="r-dot r-prog" aria-hidden="true">${progressRing(pct)}</span>`;
    const dis = future ? ' disabled' : '';
    const val =
      v == null
        ? `<button type="button" class="r-rec" data-r-val aria-label="${esc(r.title)} 기록하기"${dis}>기록</button>`
        : `<button type="button" class="r-val" data-r-val aria-label="${esc(r.title)} ${esc(fmtValue(r, v))}, 고치기"${dis}><b>${esc(fmtNum(v))}</b>${
            r.unit ? `<span>${esc(r.unit)}</span>` : ''}</button>`;
    return `<div ${attrs} data-value="${v == null ? '' : v}">${dot}${head}${val}${grip}</div>`;
  }
  if (r.kind === 'number') {
    const v = slot.value == null ? '' : String(slot.value);
    return `<div ${attrs}>
      <span class="r-dot" aria-hidden="true">${icon('check')}</span>${head}
      <label class="r-field" title="${future ? '아직 오지 않은 기간입니다' : ''}"><input type="text" inputmode="decimal" autocomplete="off" placeholder="–" value="${esc(v)}" data-r-value
        aria-label="${esc(r.title)}${r.unit ? ` (${esc(r.unit)})` : ''}" ${future ? 'disabled' : ''}>${r.unit ? `<span class="unit">${esc(r.unit)}</span>` : ''}</label>${grip}</div>`;
  }
  const done = st === 'done';
  return `<div ${attrs}>
    <button type="button" class="tick r-tick" data-r-tick aria-checked="${done}" aria-label="${esc(r.title)} ${done ? '완료 취소' : '완료'}" ${future ? 'disabled' : ''}>${icon('check')}</button>${head}${grip}</div>`;
}

/** 입력값 → 숫자 (빈칸은 null). 쉼표 소수점도 받는다. */
export function parseValue(text) {
  const t = String(text).trim().replace(/\s+/g, '').replace(',', '.');
  if (!t) return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : undefined;
}

/**
 * 체크·숫자 입력을 처리한다.
 * after(routine): 저장한 뒤 화면을 다시 그리기
 */
export function bindRoutineRows(root, after) {
  const busy = new Set();
  on(root, 'click', '[data-r-tick]', async (e, b) => {
    e.stopPropagation();
    const row = b.closest('[data-rid]');
    const id = Number(row.dataset.rid);
    const k = `${id}|${row.dataset.period}`;
    if (busy.has(k)) return;
    busy.add(k);
    const done = b.getAttribute('aria-checked') !== 'true';
    b.setAttribute('aria-checked', String(done));
    row.classList.toggle('s-done', done);
    try {
      const r = await saveRoutineRecord(id, row.dataset.period, { done });
      await after?.(r);
    } catch (err) {
      b.setAttribute('aria-checked', String(!done));
      row.classList.toggle('s-done', !done);
      toastError(err);
    } finally {
      busy.delete(k);
    }
  });
  const save = async (input) => {
    const row = input.closest('[data-rid]');
    const id = Number(row.dataset.rid);
    const value = parseValue(input.value);
    const before = input.defaultValue;
    if (value === undefined) {
      toast('숫자로 적어 주세요.');
      input.value = before;
      return;
    }
    if ((value === null && before === '') || (value !== null && Number(before) === value && before !== '')) return;
    input.defaultValue = value == null ? '' : String(value);
    try {
      const r = await saveRoutineRecord(id, row.dataset.period, { value });
      await after?.(r);
    } catch (err) {
      input.value = before;
      input.defaultValue = before;
      toastError(err);
    }
  };
  root.addEventListener('change', (e) => {
    if (e.target.matches('[data-r-value]')) save(e.target);
  });
  root.addEventListener('keydown', (e) => {
    if (!e.target.matches('[data-r-value]')) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      e.target.blur();
    } else if (e.key === 'Escape') {
      e.target.value = e.target.defaultValue;
      e.target.blur();
    }
  });
}

/** 다시 그려도 입력 칸 초점이 사라지지 않게 */
export function keepFocus(root, draw) {
  const a = document.activeElement;
  const row = a && root.contains(a) ? a.closest('[data-rid]') : null;
  const sel = row ? ['[data-r-value]', '[data-r-tick]', '[data-r-drag]'].find((x) => a.matches(x)) || null : null;
  const key = row ? `[data-rid="${row.dataset.rid}"][data-period="${row.dataset.period}"]` : null;
  draw();
  if (key && sel) root.querySelector(`${key} ${sel}`)?.focus();
}

// ───────── 루틴 패널 ─────────

let showArchived = false;

const EMPTY_HTML = emptyState('루틴 없음', 'data-r-new', '새 루틴');

function archivedRow(r) {
  return `<div class="r-row archived" data-rid="${r.id}" style="--c:${esc(r.color)}">
    <span class="r-dot" aria-hidden="true"></span>
    <div class="r-main" data-r-open role="button" tabindex="-1"><span class="r-title">${esc(r.title)}</span><span class="r-meta">${ruleSpans(r)}</span></div>
    <button type="button" class="btn btn-sm" data-r-restore="${r.id}">보관 해제</button></div>`;
}

/** 묶음에서 가장 많은 루틴이 함께 초기화되는 시각의 루틴 하나 */
function commonReset(items) {
  const count = (r) => items.filter((x) => x.current.ends_at === r.current.ends_at).length;
  return items.reduce((best, r) => (count(r) > count(best) ? r : best));
}

export function renderRoutinePanel(panel) {
  if (panel.classList.contains('sorting')) return; // 끄는 중에는 다시 그리지 않는다
  const list = activeRoutines();
  const groups = [
    ['daily', '매일'],
    ['weekly', '매주'],
    ['monthly', '매월'],
  ];
  const parts = groups.map(([p, label]) => {
    const items = list.filter((r) => r.period === p);
    if (!items.length) return '';
    const { done, all } = tally(items.map((r) => r.current));
    // 초기화 시각은 묶음 머리에 한 번만. 시각이 다른 루틴은 그 줄에 따로 적는다
    const main = commonReset(items);
    return `<section class="tp-group rp-group"><h3 class="ish"><span>${label}</span><small class="rp-reset">${esc(resetIn(main))}</small><small class="rp-count${all && done === all ? ' all' : ''}">${done}/${all}</small></h3>
      ${items.map((r) => routineRowHTML(r, r.current, { sortable: true, left: r.current.ends_at !== main.current.ends_at })).join('')}</section>`;
  });
  const archived = state.routines.filter((r) => r.archived);
  const scroll = panel.querySelector('.rp-list')?.scrollTop || 0;
  keepFocus(panel, () => {
    panel.innerHTML = `
      <header class="ih"><h2>루틴</h2><span class="ih-tools">
        <button type="button" class="icon-btn glass" data-r-more aria-haspopup="menu" aria-label="루틴 옵션"${archived.length ? '' : ' hidden'}>${icon('more')}</button>
        <button type="button" class="icon-btn glass" data-r-new aria-label="새 루틴">${icon('plus')}</button></span></header>
      <div class="isc rp-list">
        ${list.length ? parts.join('') : EMPTY_HTML}
        ${
          archived.length && showArchived
            ? `<section class="tp-group rp-group archived-group"><h3 class="ish"><span>보관함</span><small>${archived.length}</small></h3>${archived.map(archivedRow).join('')}</section>`
            : ''
        }
      </div>`;
  });
  panel.querySelector('.rp-list').scrollTop = scroll;
}

/** 패널에 보이는 순서대로 저장 (보관한 루틴은 뒤에) */
async function saveOrder(panel, app) {
  const ids = [...panel.querySelectorAll('.rp-group .r-row[data-rid]:not(.archived)')].map((x) => Number(x.dataset.rid));
  const all = [...ids, ...state.routines.filter((r) => r.archived || !ids.includes(r.id)).map((r) => r.id)];
  const pos = new Map(all.map((id, i) => [id, i]));
  state.routines.sort((a, b) => (pos.get(a.id) ?? 1e9) - (pos.get(b.id) ?? 1e9));
  for (const r of state.routines) r.sort = pos.get(r.id) ?? r.sort;
  try {
    await post('/api/routines/order', { ids: all });
  } catch (e) {
    toastError(e);
    await loadRoutines().catch(() => {});
  }
  app.routinesChanged({ keepPopover: true });
}

const rowIds = (group) => [...group.querySelectorAll(':scope > .r-row')].map((x) => x.dataset.rid).join(',');

/** 손잡이를 끌거나 위·아래 화살표로 같은 묶음(매일·매주·매월) 안에서 순서를 바꾼다 */
function bindSorting(panel, app) {
  let drag = null;
  panel.addEventListener('pointerdown', (e) => {
    const h = e.target.closest('[data-r-drag]');
    if (!h || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const row = h.closest('.r-row');
    e.preventDefault();
    h.setPointerCapture(e.pointerId);
    const list = panel.querySelector('.rp-list');
    drag = { row, group: row.parentElement, list, y0: e.clientY, top0: row.getBoundingClientRect().top, before: rowIds(row.parentElement) };
    row.classList.add('dragging');
    panel.classList.add('sorting');
  });
  panel.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const { row, group, list } = drag;
    const box = list.getBoundingClientRect();
    if (e.clientY < box.top + 32) list.scrollTop -= 10;
    else if (e.clientY > box.bottom - 32) list.scrollTop += 10;
    const rows = [...group.querySelectorAll(':scope > .r-row')].filter((x) => x !== row);
    const target = rows.find((x) => {
      const b = x.getBoundingClientRect();
      return e.clientY < b.top + b.height / 2;
    });
    if (target) {
      if (row.nextElementSibling !== target) group.insertBefore(row, target);
    } else if (rows.length && rows.at(-1).nextElementSibling !== row) rows.at(-1).after(row);
    row.style.transform = '';
    const top = row.getBoundingClientRect().top;
    row.style.transform = `translateY(${drag.top0 + (e.clientY - drag.y0) - top}px)`;
  });
  const end = () => {
    if (!drag) return;
    const { row, group, before } = drag;
    drag = null;
    row.classList.remove('dragging');
    row.style.transform = '';
    panel.classList.remove('sorting');
    if (rowIds(group) !== before) saveOrder(panel, app);
  };
  panel.addEventListener('pointerup', end);
  panel.addEventListener('pointercancel', end);
  let timer = null;
  panel.addEventListener('keydown', (e) => {
    const h = e.target.closest('[data-r-drag]');
    if (!h || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    const row = h.closest('.r-row');
    const sib = e.key === 'ArrowUp' ? row.previousElementSibling : row.nextElementSibling;
    if (!sib?.matches('.r-row')) return;
    if (e.key === 'ArrowUp') sib.before(row);
    else sib.after(row);
    h.focus();
    clearTimeout(timer);
    timer = setTimeout(() => saveOrder(panel, app), 500);
  });
}

export function bindRoutinePanel(panel, app) {
  bindRoutineRows(panel, () => app.routinesChanged());
  bindSorting(panel, app);
  on(panel, 'click', '[data-r-new]', () => openRoutineEditor(app));
  on(panel, 'click', '[data-r-more]', (_, b) => {
    const archived = state.routines.filter((r) => r.archived).length;
    menu(b, [
      {
        label: `보관한 루틴 보기 (${archived})`,
        checked: showArchived,
        act: () => {
          showArchived = !showArchived;
          renderRoutinePanel(panel);
        },
      },
    ], { label: '루틴 옵션' });
  });
  on(panel, 'click', '[data-r-open]', (_, el) => openRoutineHistory(app, Number(el.closest('[data-rid]').dataset.rid)));
  on(panel, 'click', '[data-r-show-archived]', () => {
    showArchived = !showArchived;
    renderRoutinePanel(panel);
  });
  on(panel, 'click', '[data-r-restore]', async (_, b) => {
    try {
      await post(`/api/routines/${b.dataset.rRestore}/archive`, { archived: false, now: nowLocal() });
      await loadRoutines();
      app.routinesChanged();
    } catch (e) {
      toastError(e);
    }
  });
}

// ───────── 만들기·고치기 ─────────

/** heading: 창 이름을 바꿀 때 ('루틴으로 옮기기') */
export function openRoutineEditor(app, r = null, { prefill = {}, onCreated = null, heading = '' } = {}) {
  const editing = !!r;
  const f = r
    ? { ...r, target: r.target ?? '' }
    : {
        title: '',
        kind: 'check',
        unit: '',
        target: '',
        period: 'daily',
        reset_time: '00:00',
        reset_weekday: state.settings.week_start === 0 ? 0 : 1,
        reset_day: 1,
        days: 127,
        color: PRESETS[(state.routines.length * 5 + 1) % PRESETS.length],
        show_in_calendar: true,
        ...prefill,
      };
  if (!editing && !/^#[0-9A-Fa-f]{6}$/.test(f.color || '')) f.color = PRESETS[(state.routines.length * 5 + 1) % PRESETS.length];
  // 기록이 쌓이기 전에만 주기·기록 방식을 바꿀 수 있다
  const locked = editing && !(r.start_period === r.current.period && r.current.status === 'open' && r.current.value == null && r.best === 0);
  const seg = (name, opts, cur) =>
    `<div class="segmented" role="group" data-seg="${name}">${opts
      .map(([v, l]) => `<button type="button" data-v="${v}" aria-pressed="${String(cur) === String(v)}" ${locked && (name === 'kind' || name === 'period') ? 'disabled' : ''}>${l}</button>`)
      .join('')}</div>`;
  const body = `<form class="r-form" autocomplete="off" novalidate>
    <section class="group"><div class="group-list">
      <div class="group-row"><input class="row-input title-input" name="title" placeholder="이름" aria-label="루틴 이름" maxlength="100" value="${esc(f.title)}"></div>
    </div></section>
    <section class="group"><div class="group-list">
      <div class="group-row"><span class="row-text">기록 방식</span>${seg('kind', [['check', '체크'], ['number', '숫자']], f.kind)}</div>
      <div class="group-row" data-show="number"><span class="row-text">단위</span><input class="input pill r-short" name="unit" maxlength="12" placeholder="없음" aria-label="단위" value="${esc(f.unit)}"></div>
      <div class="group-row" data-show="number"><span class="row-text">목표</span><input class="input pill r-short" name="target" inputmode="decimal" placeholder="없음" aria-label="목표" value="${esc(String(f.target))}"></div>
    </div></section>
    <section class="group"><div class="group-list">
      <div class="group-row"><span class="row-text">주기</span>${seg('period', [['daily', '매일'], ['weekly', '매주'], ['monthly', '매월']], f.period)}</div>
      <div class="group-row days-row" data-show="daily"><span class="row-text">요일</span><span class="r-days" role="group" aria-label="요일">${DAY_ORDER.map(
        (d) => `<button type="button" class="day-circle" data-day="${d}" aria-pressed="${!!(f.days & (1 << d))}" aria-label="${WD[d]}요일">${WD[d]}</button>`,
      ).join('')}</span></div>
      <div class="group-row" data-show="weekly"><span class="row-text">초기화 요일</span><select class="select pop-select" name="reset_weekday" aria-label="초기화 요일">${DAY_ORDER.map(
        (d) => `<option value="${d}" ${d === f.reset_weekday ? 'selected' : ''}>${WD[d]}요일</option>`,
      ).join('')}</select></div>
      <div class="group-row" data-show="monthly"><span class="row-text">초기화 날짜</span><select class="select pop-select" name="reset_day" aria-label="초기화 날짜">${Array.from({ length: 31 }, (_, i) => i + 1)
        .map((d) => `<option value="${d}" ${d === f.reset_day ? 'selected' : ''}>${d === 31 ? '말일' : `${d}일`}</option>`)
        .join('')}</select></div>
      <div class="group-row"><span class="row-text">초기화 시각</span><input class="input pill" type="time" name="reset_time" value="${esc(f.reset_time)}" aria-label="초기화 시각" required></div>
    </div>
    ${locked ? '<p class="group-foot">기록이 쌓인 루틴은 주기와 기록 방식을 바꿀 수 없습니다. 새 루틴을 만들어 주세요.</p>' : ''}</section>
    <section class="group"><div class="group-list">
      <div class="group-row"><span class="row-text">색</span><button type="button" class="well" data-color style="--c:${esc(f.color)}" aria-label="루틴 색"></button></div>
      <label class="group-row"><span class="row-text">캘린더에 표시</span><input type="checkbox" class="switch" name="show_in_calendar" ${f.show_in_calendar ? 'checked' : ''}></label>
    </div></section>
    <p class="error-text" data-error hidden></p>
  </form>`;
  const foot = `${
    editing
      ? `<button type="button" class="btn btn-danger" data-r-delete>삭제…</button>
         <button type="button" class="btn btn-ghost" data-r-archive>보관</button>`
      : ''
  }<span class="spacer"></span><button type="button" class="btn" data-close>취소</button><button type="button" class="btn btn-primary" data-r-save>${editing ? '완료' : '추가'}</button>`;
  const dl = dialog({ title: heading || (editing ? '루틴 편집' : '새 루틴'), body, foot, className: 'r-editor' });
  const form = dl.el.querySelector('form');

  const sync = () => {
    form.querySelectorAll('[data-show]').forEach((el) => {
      const v = el.dataset.show;
      el.hidden = !(v === f.kind || v === f.period);
    });
  };
  sync();
  dateFields(form);
  on(form, 'click', '[data-seg] button', (_, b) => {
    const name = b.closest('[data-seg]').dataset.seg;
    f[name] = b.dataset.v;
    b.parentElement.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    sync();
  });
  on(form, 'click', '[data-day]', (_, b) => {
    const bit = 1 << Number(b.dataset.day);
    f.days ^= bit;
    b.setAttribute('aria-pressed', String(!!(f.days & bit)));
  });
  on(form, 'click', '[data-color]', (_, b) => {
    colorPicker(b, f.color, (c) => {
      f.color = c;
      b.style.setProperty('--c', c);
    }, { title: '루틴 색' });
  });
  form.addEventListener('input', sync);
  form.addEventListener('submit', (e) => e.preventDefault());

  const errEl = form.querySelector('[data-error]');
  const fail = (msg, el) => {
    errEl.textContent = msg;
    errEl.hidden = false;
    el?.focus();
  };
  const submit = async () => {
    errEl.hidden = true;
    const title = form.title.value.trim();
    if (!title) return fail('이름을 적어 주세요.', form.title);
    if (f.period === 'daily' && !(f.days & 127)) return fail('요일을 하나 이상 골라 주세요.');
    const target = parseValue(form.target.value);
    if (f.kind === 'number' && target === undefined) return fail('목표는 숫자로 적어 주세요.', form.target);
    const payload = {
      title,
      kind: f.kind,
      unit: form.unit.value.trim(),
      target: f.kind === 'number' ? target : null,
      period: f.period,
      reset_time: form.reset_time.value || '00:00',
      reset_weekday: Number(form.reset_weekday.value),
      reset_day: Number(form.reset_day.value),
      days: f.days & 127,
      color: f.color,
      show_in_calendar: form.show_in_calendar.checked,
      now: nowLocal(),
    };
    try {
      let created = null;
      if (editing) await put(`/api/routines/${r.id}`, payload);
      else created = (await post('/api/routines', payload)).routine;
      await loadRoutines();
      dl.close();
      app.routinesChanged();
      if (!editing) app.toggleRoutinePanel(true);
      if (created) await onCreated?.(created);
    } catch (err) {
      fail(err.message);
    }
  };
  dl.el.querySelector('[data-r-save]').addEventListener('click', submit);
  form.title.addEventListener('keydown', (e) => e.key === 'Enter' && submit());
  dl.el.querySelector('[data-r-archive]')?.addEventListener('click', async () => {
    dl.close();
    await archiveRoutine(app, r);
  });
  dl.el.querySelector('[data-r-delete]')?.addEventListener('click', async () => {
    const ok = await confirmDialog('지금까지의 기록도 함께 삭제되며 되돌릴 수 없습니다. 기록을 남기려면 보관해 주세요.', {
      title: `‘${r.title}’ 루틴을 삭제하겠습니까?`,
      ok: '삭제',
      danger: true,
    });
    if (!ok) return;
    try {
      await del(`/api/routines/${r.id}`);
      await loadRoutines();
      dl.close();
      app.routinesChanged();
    } catch (err) {
      toastError(err);
    }
  });
  if (!editing || !compact()) {
    setTimeout(() => {
      form.title.focus();
      form.title.setSelectionRange(form.title.value.length, form.title.value.length);
    }, 30);
  }
}

async function archiveRoutine(app, r) {
  try {
    await post(`/api/routines/${r.id}/archive`, { archived: true, now: nowLocal() });
    await loadRoutines();
    app.routinesChanged();
    toast(`‘${r.title}’ 루틴을 보관함`, {
      action: {
        label: '실행 취소',
        fn: async () => {
          await post(`/api/routines/${r.id}/archive`, { archived: false, now: nowLocal() }).catch(toastError);
          await loadRoutines();
          app.routinesChanged();
        },
      },
    });
  } catch (e) {
    toastError(e);
  }
}

// ───────── 반복 일정·할 일을 루틴으로 옮기기 ─────────

/** 반복 규칙 → 루틴 설정 (매일·매주 요일·매월만, 옮길 수 없으면 null) */
export function routineFromRule(rule, startDate) {
  if (!rule || (rule.interval || 1) !== 1) return null;
  if (rule.freq === 'daily') return { period: 'daily', days: 127 };
  if (rule.freq === 'weekly') {
    const wds = rule.weekdays?.length ? rule.weekdays : [startDate.getDay()];
    return { period: 'daily', days: wds.reduce((m, w) => m | (1 << w), 0) };
  }
  if (rule.freq === 'monthly') return { period: 'monthly', reset_day: 1 };
  return null;
}

/**
 * 반복 일정·할 일을 루틴으로: 루틴을 만든 뒤 원래 반복을 지울지 묻는다.
 * remove(): 원래 반복 지우기
 */
export function convertToRoutine(app, { title, rule, start, color, what, remove }) {
  const base = routineFromRule(rule, start);
  if (!base) return toast('매일, 매주, 매월 반복만 루틴으로 옮길 수 있습니다.');
  openRoutineEditor(app, null, {
    prefill: { title, color, ...base },
    heading: '루틴으로 옮기기',
    onCreated: async () => {
      const ok = await confirmDialog(`루틴을 만들었습니다. 원래 반복 ${what}${josa(what, '은', '는')} 아직 캘린더에 남아 있습니다.`, {
        title: `원래 반복 ${what}${josa(what, '을', '를')} 삭제하겠습니까?`,
        ok: '삭제',
        danger: true,
      });
      if (!ok) return;
      try {
        await remove();
      } catch (e) {
        toastError(e);
      }
    },
  });
}

// ───────── 기록 달력 (지난 기록 보기·고치기) ─────────

/** 숫자 기록 고치기 팝오버 → 저장했으면 true */
function editValue(anchor, r, slot) {
  return new Promise((resolve) => {
    let saved = false;
    const pop = popover(
      anchor,
      `<form class="r-value-pop" autocomplete="off">
        <div class="r-value-head"><b>${esc(r.title)}</b><span>${esc(periodText(r, slot))}</span></div>
        <div class="r-value-line"><input class="input" inputmode="decimal" value="${slot.value == null ? '' : esc(String(slot.value))}" aria-label="기록값">
          ${r.unit ? `<span class="unit">${esc(r.unit)}</span>` : ''}</div>
        <div class="r-value-foot"><button type="button" class="btn btn-sm btn-ghost" data-clear ${slot.value == null ? 'disabled' : ''}>지우기</button>
          <span class="spacer"></span><button class="btn btn-sm btn-primary">저장</button></div>
      </form>`,
      { label: '기록 고치기', onClose: () => resolve(saved) },
    );
    const form = pop.el.querySelector('form');
    const input = form.querySelector('input');
    const save = async (value) => {
      try {
        await saveRoutineRecord(r.id, slot.period, { value });
        saved = true;
        pop.close();
      } catch (e) {
        toastError(e);
      }
    };
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const v = parseValue(input.value);
      if (v === undefined) return toast('숫자로 적어 주세요.');
      save(v);
    });
    form.querySelector('[data-clear]').addEventListener('click', () => save(null));
    setTimeout(() => {
      input.focus();
      input.select();
    }, 20);
  });
}

export function openRoutineHistory(app, id) {
  const r0 = routineById(id);
  if (!r0) return;
  const yearMode = r0.period === 'monthly';
  let cursor = yearMode ? new Date(today().getFullYear(), 0, 1) : new Date(today().getFullYear(), today().getMonth(), 1);
  let r = r0;
  const dl = dialog({
    title: r0.title,
    className: 'r-history',
    body: '<div class="rh"><p class="hint" style="padding:40px 0;text-align:center">불러오는 중…</p></div>',
    foot: `<button type="button" class="btn btn-ghost" data-r-edit>편집</button>
      <button type="button" class="btn btn-ghost" data-r-archive>보관</button><span class="spacer"></span><button type="button" class="btn btn-primary" data-close>완료</button>`,
  });
  const box = dl.el.querySelector('.rh');
  let seq = 0;

  const cellHTML = (k, slot, inMonth, label) => {
    const st = slot ? slot.status : 'none';
    const cls = ['rh-cell', `s-${st}`];
    if (!inMonth) cls.push('out');
    if (slot && !slot.scheduled && st !== 'done') cls.push('rest');
    if (k === iso(today())) cls.push('today');
    const value = slot && r.kind === 'number' && slot.value != null ? `<span class="rh-v">${esc(fmtNum(slot.value))}</span>` : '';
    const word = slot ? STATUS_WORD[st] : '';
    const title = slot ? [periodText(r, slot), word, slot.value != null ? fmtValue(r, slot.value) : ''].filter(Boolean).join(', ') : '';
    const clickable = slot && slot.state !== 'future';
    return `<button type="button" class="${cls.join(' ')}" ${clickable ? `data-p="${slot.period}"` : 'disabled'} title="${esc(title)}" aria-label="${esc(title || label)}">
      <span class="rh-n">${label}</span>${value}</button>`;
  };

  const draw = async () => {
    const token = ++seq;
    let from;
    let to;
    let weeks = null;
    if (yearMode) {
      from = cursor;
      to = new Date(cursor.getFullYear(), 11, 31);
    } else {
      weeks = monthWeeks(cursor, state.settings.week_start);
      from = weeks[0][0];
      to = weeks.at(-1)[6];
    }
    let data;
    try {
      data = await get(`/api/routines/${id}/periods?from=${iso(from)}&to=${iso(to)}&now=${nowLocal()}`);
    } catch (e) {
      toastError(e);
      return;
    }
    if (token !== seq) return;
    r = data.routine;
    const byDay = new Map();
    for (const p of data.periods) {
      for (let d = parseISO(p.first_day); d <= parseISO(p.last_day); d = addDays(d, 1)) byDay.set(iso(d), p);
    }
    let grid;
    if (yearMode) {
      grid = `<div class="rh-grid months">${data.periods
        .filter((p) => parseISO(p.first_day).getFullYear() === cursor.getFullYear() || parseISO(p.last_day).getFullYear() === cursor.getFullYear())
        .map((p) => cellHTML(p.first_day, p, true, periodText(r, p)))
        .join('')}</div>`;
    } else {
      const ws = state.settings.week_start;
      grid = `<div class="rh-dow">${weekdayNames(ws)
        .map((n) => `<span>${n}</span>`)
        .join('')}</div><div class="rh-grid${r.period === 'weekly' ? ' weekly' : ''}">${weeks
        .flat()
        .map((d) => cellHTML(iso(d), byDay.get(iso(d)), d.getMonth() === cursor.getMonth(), String(d.getDate())))
        .join('')}</div>`;
    }
    // 보이는 달(해)에 걸친 기간만 센다
    const lo = iso(yearMode ? cursor : new Date(cursor.getFullYear(), cursor.getMonth(), 1));
    const hi = iso(yearMode ? new Date(cursor.getFullYear(), 11, 31) : new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0));
    const s = { done: 0, tracked: 0, sum: 0 };
    for (const p of data.periods) {
      if (p.state === 'future' || p.last_day < lo || p.first_day > hi) continue;
      if (p.status === 'done') s.done++;
      if (p.status === 'done' || p.status === 'missed') s.tracked++;
      if (p.value != null && p.first_day >= lo) s.sum += p.value;
    }
    const unitWord = UNIT_WORD[r.period];
    const rate = s.tracked ? Math.round((s.done / s.tracked) * 100) : null;
    const title = yearMode ? `${cursor.getFullYear()}년` : `${cursor.getFullYear()}년 ${cursor.getMonth() + 1}월`;
    box.style.setProperty('--c', r.color);
    box.innerHTML = `
      <div class="rh-rule" style="--c:${esc(r.color)}"><span class="rh-swatch"></span>${ruleSpans(r)}${r.kind === 'number' && r.target != null ? `<span>목표 ${esc(fmtValue(r, r.target))}</span>` : ''}</div>
      <div class="rh-stats">
        <div><span>연속</span><b>${r.streak}<small>${unitWord}</small></b></div>
        <div><span>최장 연속</span><b>${r.best}<small>${unitWord}</small></b></div>
        <div><span>${yearMode ? '올해' : '이달'} 완료</span><b>${s.done}<small>/${s.tracked}${unitWord}</small></b>${rate == null ? '' : `<em>${rate}%</em>`}</div>
        ${r.kind === 'number' ? `<div><span>${yearMode ? '올해' : '이달'} 합계</span><b>${esc(fmtNum(s.sum))}<small>${r.unit ? esc(r.unit) : ''}</small></b></div>` : ''}
      </div>
      <div class="rh-nav"><button type="button" class="icon-btn glass" data-step="-1" aria-label="${yearMode ? '이전 해' : '이전 달'}">${icon('chevL')}</button>
        <b>${title}</b><button type="button" class="icon-btn glass" data-step="1" aria-label="${yearMode ? '다음 해' : '다음 달'}">${icon('chevR')}</button>
        <span class="spacer"></span><span class="rh-legend"><span><i class="s-done"></i>완료</span><span><i class="s-missed"></i>미완료</span><span><i class="s-open"></i>진행 중</span></span></div>
      <div style="--c:${esc(r.color)}">${grid}</div>`;
  };

  box.addEventListener('click', async (e) => {
    const step = e.target.closest('[data-step]');
    if (step) {
      cursor = yearMode ? new Date(cursor.getFullYear() + Number(step.dataset.step), 0, 1) : addMonths(cursor, Number(step.dataset.step));
      return draw();
    }
    const cell = e.target.closest('[data-p]');
    if (!cell) return;
    const period = cell.dataset.p;
    const res = await get(`/api/routines/${id}/periods?from=${period}&to=${period}&now=${nowLocal()}`).catch(toastError);
    const slot = res?.periods.find((p) => p.period === period);
    if (!slot) return;
    if (r.kind === 'number') {
      if (!(await editValue(cell, r, slot))) return;
    } else {
      try {
        await saveRoutineRecord(id, period, { done: slot.status !== 'done' });
      } catch (err) {
        return toastError(err);
      }
    }
    await loadRoutines().catch(() => {});
    app.routinesChanged({ keepPopover: true });
    draw();
  });
  dl.el.querySelector('[data-r-edit]').addEventListener('click', () => {
    dl.close();
    openRoutineEditor(app, routineById(id) || r);
  });
  const arch = dl.el.querySelector('[data-r-archive]');
  if (r0.archived) {
    arch.textContent = '보관 해제';
    arch.addEventListener('click', async () => {
      dl.close();
      await post(`/api/routines/${id}/archive`, { archived: false, now: nowLocal() }).catch(toastError);
      await loadRoutines();
      app.routinesChanged();
    });
  } else {
    arch.addEventListener('click', async () => {
      dl.close();
      await archiveRoutine(app, routineById(id) || r);
    });
  }
  draw();
}

// ───────── 캘린더 표시 ─────────

/** 지금 기간이 k에 끝나는데 아직 하지 않은 루틴인지 (서버의 기록에는 한 것과 지난 것만 있다) */
const leftOn = (r, k) =>
  !r.archived && r.show_in_calendar && r.current.scheduled && r.current.status === 'open' && r.current.value == null && r.current.last_day === k && k <= iso(today());

/** 캘린더 날짜 k의 루틴 표시: 완료한 수/전체 수 (오늘은 아직 하지 않은 것도 전체 수에 넣는다) */
export function routineMarksHTML(list, k) {
  const rec = new Map((list || []).map((x) => [x.routine_id, x]));
  const rows = state.routines.map((r) => ({ r, x: rec.get(r.id) || (leftOn(r, k) ? r.current : null) })).filter(({ x }) => x);
  if (!rows.length) return '';
  const done = rows.filter(({ x }) => x.status === 'done').length;
  const names = rows.map(({ x, r }) => `${r.title} ${STATUS_WORD[x.status] || ''}${x.value != null ? ` ${fmtValue(r, x.value)}` : ''}`).join(', ');
  return `<span class="rsum${done === rows.length ? ' all' : ''}" data-rmarks role="button" tabindex="-1" title="${esc(names)}" aria-label="루틴 ${rows.length}개 중 ${done}개 완료">${icon('check')}${done}/${rows.length}</span>`;
}

/** 이름까지 보이는 루틴 표시 (일 보기·목록 보기·모바일 날짜 목록) */
export function routineChipsHTML(list) {
  if (!list?.length) return '';
  const chips = [];
  for (const x of list) {
    const r = routineById(x.routine_id);
    if (!r) continue;
    const v = x.value != null ? ` ${esc(fmtValue(r, x.value))}` : '';
    chips.push(`<span class="rchip ${x.status}" style="--c:${esc(r.color)}"><i></i>${esc(r.title)}${v}</span>`);
  }
  return chips.length ? `<span class="rchips" data-rmarks role="button" tabindex="-1">${chips.join('')}</span>` : '';
}

/**
 * 날짜 d에 보여 줄 루틴과 그 기간의 기록.
 * 오늘이면 지금 기간(초기화 전 새벽이면 어제 기간), 다른 날이면 그날이 든 기간.
 */
export function routineSlots(all, d) {
  const isToday = sameDay(d, today());
  return all
    .map((r) => ({ r, slot: isToday ? r.current : r.slot }))
    .filter(({ r, slot }) => {
      if (!slot) return false;
      const recorded = slot.status === 'done' || slot.status === 'missed';
      if (r.archived) return !isToday && recorded;
      if (!slot.scheduled && slot.status === 'none' && !isToday) return false; // 쉬는 요일
      if (slot.status === 'none' && slot.period < r.start_period) return false; // 만들기 전
      return true;
    });
}

/** 날짜를 눌렀을 때: 그날(그 주·그 달)의 루틴 기록을 보고 고치기 */
export async function showRoutineDay(app, date, anchor) {
  let list = [];
  const load = async () => {
    list = routineSlots(await loadRoutinesOn(date), date);
  };
  try {
    await load();
  } catch (e) {
    return toastError(e);
  }
  const draw = () =>
    list.length
      ? list.map(({ r, slot }) => routineRowHTML(r, slot, { period: true, left: false })).join('')
      : '<p class="hint r-none">루틴 없음</p>';
  const pop = popover(
    anchor,
    `<div class="r-pop"><div class="r-pop-head"><b>${esc(fmtDateLong(date))}</b><span class="hint">루틴</span></div>
      <div class="r-pop-list">${draw()}</div>
      <div class="r-pop-foot"><button type="button" class="btn btn-sm btn-ghost" data-r-panel>${icon('list')}루틴 모두 보기</button></div></div>`,
    { className: 'r-popover', label: '루틴 기록' },
  );
  const listEl = pop.el.querySelector('.r-pop-list');
  bindRoutineRows(pop.el, async () => {
    await load().catch(() => {});
    keepFocus(listEl, () => (listEl.innerHTML = draw()));
    pop.reposition();
    await loadRoutines().catch(() => {});
    app.routinesChanged({ keepPopover: true });
  });
  on(pop.el, 'click', '[data-r-open]', (_, el) => {
    pop.close();
    openRoutineHistory(app, Number(el.closest('[data-rid]').dataset.rid));
  });
  on(pop.el, 'click', '[data-r-panel]', () => {
    pop.close();
    app.toggleRoutinePanel(true);
  });
}
