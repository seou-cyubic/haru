// 앱 상태와 서버 데이터 캐시

import { get, put } from './api.js';
import { addDays, iso, isoDT, parseISO, setTimeFormat, today } from './dates.js';
import { toastError } from './ui.js';

export const state = {
  me: null,
  settings: null,
  calendars: [],
  view: 'month',
  cursor: today(),
  selected: today(),
  todos: [],
  todoPanel: false,
  /** 루틴 (보관한 것 포함). 각 항목의 current = 지금 기간 */
  routines: [],
};

const listeners = new Set();
export function onChange(fn) {
  listeners.add(fn);
}
export function changed(what = 'all') {
  for (const fn of listeners) fn(what);
}

// ───────── 공휴일·음력·절기 (연 단위로 받아 캐시) ─────────

const years = new Map();
const dayMap = new Map();
const EMPTY = Object.freeze({ lunar: null, kr: [], jp: [], terms: [], obs: [] });

async function loadYear(y) {
  const r = await get(`/api/days?from=${y}-01-01&to=${y}-12-31`);
  let d = parseISO(r.from);
  for (const l of r.lunar) {
    dayMap.set(iso(d), { lunar: l, kr: [], jp: [], terms: [], obs: [] });
    d = addDays(d, 1);
  }
  for (const h of r.holidays) dayMap.get(h.date)?.[h.country].push(h);
  for (const t of r.terms) dayMap.get(t.date)?.terms.push(t.name);
  for (const o of r.observances) dayMap.get(o.date)?.obs.push(o.name);
}

export function ensureDays(from, to) {
  const jobs = [];
  for (let y = from.getFullYear(); y <= to.getFullYear(); y++) {
    if (y < 1949 || y > 2100) continue;
    if (!years.has(y)) {
      years.set(
        y,
        loadYear(y).catch((e) => {
          years.delete(y);
          throw e;
        }),
      );
    }
    jobs.push(years.get(y));
  }
  return Promise.all(jobs);
}

export function dayInfo(key) {
  return dayMap.get(key) || EMPTY;
}

/** 표시할 공휴일 종류: 'kr' | 'jp' | 'both' | null */
export function holidayKind(info) {
  const s = state.settings;
  const kr = s.show_kr && info.kr.length > 0;
  const jp = s.show_jp && info.jp.length > 0;
  if (kr && jp) return 'both';
  if (kr) return 'kr';
  if (jp) return 'jp';
  return null;
}

/** 날짜 숫자 색 클래스: 공휴일 > 일요일 > 토요일 */
export function dateClass(d, info) {
  const k = holidayKind(info);
  if (k) return `c-${k}`;
  if (!state.settings.color_weekends) return '';
  if (d.getDay() === 0) return 'c-sun';
  if (d.getDay() === 6) return 'c-sat';
  return '';
}

export function holidayName(h) {
  return h.country === 'jp' && state.settings.jp_names === 'ja' ? h.local_name : h.name;
}

export function visibleHolidays(info) {
  const s = state.settings;
  return [...(s.show_kr ? info.kr : []), ...(s.show_jp ? info.jp : [])];
}

/** 음력 표시 문자열 */
export function lunarText(info, mode = state.settings.lunar) {
  const l = info.lunar;
  if (!l || mode === 'off') return '';
  const [m, d, leap] = l;
  const lm = `${leap ? '윤' : ''}${m}`;
  if (mode === 'key') {
    if (d === 1) return `음 ${lm}.1`;
    if (d === 15) return `음 ${lm}.15`;
    return '';
  }
  return d === 1 ? `음 ${lm}.1` : `${lm}.${d}`;
}

export function lunarLong(info) {
  const l = info.lunar;
  if (!l) return '';
  return `음력 ${l[2] ? '윤' : ''}${l[0]}월 ${l[1]}일`;
}

// ───────── 일정 ─────────

const eventCache = new Map();

export function loadEvents(from, to) {
  const key = `${iso(from)}|${iso(to)}`;
  if (!eventCache.has(key)) {
    eventCache.set(
      key,
      get(`/api/events?from=${iso(from)}&to=${iso(to)}`).catch((e) => {
        eventCache.delete(key);
        throw e;
      }),
    );
  }
  return eventCache.get(key);
}

export function invalidateEvents() {
  eventCache.clear();
}

export function calendarById(id) {
  return state.calendars.find((c) => c.id === id);
}

export function isCalendarVisible(id) {
  if (id == null) return true;
  const c = calendarById(id);
  return !c || c.visible;
}

export function eventColor(o) {
  return o.color || calendarById(o.calendar_id)?.color || '#64748B';
}

export function todoColor(t) {
  return (t.calendar_id && calendarById(t.calendar_id)?.color) || '';
}

// ───────── 할 일 ─────────

export async function loadTodos() {
  state.todos = await get('/api/todos');
  return state.todos;
}

export function todosOn(key) {
  return state.todos.filter((t) => t.due_date === key && isCalendarVisible(t.calendar_id));
}

// ───────── 루틴 ─────────

/** 서버가 기간을 나눌 때 쓰는 이 기기의 현지 시각 */
export function nowLocal() {
  return isoDT(new Date());
}

export async function loadRoutines() {
  const r = await get(`/api/routines?now=${nowLocal()}`);
  state.routines = r.routines;
  return state.routines;
}

/** 날짜 d가 든 기간의 기록까지 함께 (slot) */
export async function loadRoutinesOn(d) {
  const r = await get(`/api/routines?now=${nowLocal()}&date=${iso(d)}`);
  return r.routines;
}

export function routineById(id) {
  return state.routines.find((r) => r.id === id);
}

export function activeRoutines() {
  return state.routines.filter((r) => !r.archived);
}

/** 지금 기간에 아직 안 한 루틴 수 (쉬는 요일 제외) */
export function routinesLeft() {
  return activeRoutines().filter((r) => r.current.scheduled && r.current.status !== 'done').length;
}

/** 가장 먼저 돌아오는 초기화 시각 (YYYY-MM-DDTHH:MM) */
export function nextRoutineReset() {
  let min = null;
  for (const r of activeRoutines()) if (!min || r.current.ends_at < min) min = r.current.ends_at;
  return min;
}

const recordCache = new Map();
const EMPTY_RECORDS = new Map();

/** 캘린더에 표시할 루틴 기록 (표시할 루틴이 없으면 요청하지 않음, 실패해도 캘린더는 그린다) */
export function routineRecordsFor(from, to) {
  if (!state.routines.some((r) => r.show_in_calendar)) return Promise.resolve(EMPTY_RECORDS);
  return loadRoutineRecords(from, to).catch(() => EMPTY_RECORDS);
}

/** 캘린더에 그릴 루틴 기록 → Map(날짜 → [기록]) */
export function loadRoutineRecords(from, to) {
  const key = `${iso(from)}|${iso(to)}`;
  if (!recordCache.has(key)) {
    recordCache.set(
      key,
      get(`/api/routines/records?from=${iso(from)}&to=${iso(to)}&now=${nowLocal()}`)
        .then((list) => {
          const order = new Map(state.routines.map((r, i) => [r.id, i]));
          const map = new Map();
          for (const x of list) {
            if (!map.has(x.date)) map.set(x.date, []);
            map.get(x.date).push(x);
          }
          for (const arr of map.values()) arr.sort((a, b) => (order.get(a.routine_id) ?? 999) - (order.get(b.routine_id) ?? 999));
          return map;
        })
        .catch((e) => {
          recordCache.delete(key);
          throw e;
        }),
    );
  }
  return recordCache.get(key);
}

export function invalidateRoutineRecords() {
  recordCache.clear();
}

/** 기록하기 (체크: {done}, 숫자: {value}) → 바뀐 루틴 */
export async function saveRoutineRecord(id, period, body) {
  const r = await put(`/api/routines/${id}/records/${period}`, { ...body, now: nowLocal() });
  const i = state.routines.findIndex((x) => x.id === id);
  if (i >= 0) state.routines[i] = r.routine;
  invalidateRoutineRecords();
  return r.routine;
}

// ───────── 설정 ─────────

// ── 글자색 계산: 사용자가 고른 색을 글자로 쓸 때 명암비 4.5:1 이상이 되게 ──

const rgbOf = (hex) => {
  const h = String(hex || '').replace('#', '');
  const v = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.padEnd(6, '0').slice(0, 6);
  return [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16) || 0);
};
const hexOf = (rgb) => `#${rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;
const lum = (rgb) => {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
/** a를 t만큼, b를 1-t만큼 섞기 */
const mixRgb = (a, b, t) => a.map((v, i) => v * t + b[i] * (1 - t));

/**
 * 색을 글자로 쓸 때의 색: 바탕(그리고 그 색을 옅게 깐 칩 바탕) 둘 다에 4.6:1 이상이 될 때까지
 * 검정(밝은 모드)이나 흰색(어두운 모드) 쪽으로 조금씩 섞는다.
 */
export function inkColor(color, dark = false) {
  const c = rgbOf(color);
  const base = rgbOf(dark ? '#1E1E1E' : '#FFFFFF');
  const toward = dark ? [255, 255, 255] : [0, 0, 0];
  const chip = mixRgb(c, base, dark ? 0.22 : 0.14);
  for (let k = 0; k <= 1.0001; k += 0.02) {
    const ink = mixRgb(toward, c, k);
    if (Math.min(contrast(ink, base), contrast(ink, chip)) >= 4.6) return hexOf(ink);
  }
  return hexOf(toward);
}

export function applySettings() {
  const s = state.settings;
  const root = document.documentElement;
  const colors = { kr: s.kr_color, jp: s.jp_color, both: s.both_color, sun: s.sun_color, sat: s.sat_color };
  for (const [k, c] of Object.entries(colors)) {
    root.style.setProperty(`--${k}`, c);
    root.style.setProperty(`--${k}-ink-l`, inkColor(c, false));
    root.style.setProperty(`--${k}-ink-d`, inkColor(c, true));
  }
  root.dataset.theme = s.theme;
  document.body.classList.toggle('tint', !!s.holiday_tint);
  setTimeFormat(s.time_format);
  const dark = s.theme === 'dark' || (s.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelectorAll('meta[name=theme-color]').forEach((m) => m.setAttribute('content', dark ? '#1E1E1E' : '#FFFFFF'));
}

let pending = {};
let saveTimer = null;
/** 설정을 바로 적용하고, 잠시 뒤 서버에 저장 */
export function saveSettings(patch) {
  Object.assign(state.settings, patch);
  Object.assign(pending, patch);
  applySettings();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    const body = pending;
    pending = {};
    try {
      await put('/api/settings', body);
    } catch (e) {
      toastError(e);
      state.settings = await get('/api/settings');
      applySettings();
      changed();
    }
  }, 350);
}
