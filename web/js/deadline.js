// 마감: 시각까지 정한 할 일 ("n시까지"). 남은 시간 글자, 기본값, 화면의 남은 시간 갱신

import { addDays, diffDays, fmtDateShort, fmtDuration, fmtTime, iso, parseDT, parseISO, today, WD } from './dates.js';

/** 마감 알림으로 고를 수 있는 값 (몇 분 전, 0 = 마감 시각) */
export const DEADLINE_REMINDERS = [0, 10, 30, 60, 180, 1440];
/** 새 마감의 기본 알림: 1시간 전과 마감 시각 */
export const DEFAULT_DEADLINE_REMINDERS = [0, 60];
/** 마감 시각 빠른 선택 */
export const QUICK_TIMES = ['09:00', '12:00', '18:00', '23:59'];

const HOUR = 3600000;

/** 날짜와 시각이 모두 있는 할 일 = 마감 */
export const isDeadline = (t) => !!(t && t.due_date && t.due_time);

/** 'YYYY-MM-DDTHH:MM' (화면 요소의 data-due 값) */
export const dueKey = (t) => `${t.due_date}T${t.due_time}`;

export const dueAt = (t) => parseDT(dueKey(t));

/** 끝나는 때: 마감은 그 시각, 날짜만 있는 할 일은 그날 자정(다음 날 0시) */
export function dueEnd(t) {
  if (isDeadline(t)) return dueAt(t);
  const d = parseISO(t.due_date);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
}

/** dueEnd를 'YYYY-MM-DDTHH:MM'으로 (화면 요소의 data-due 값) */
export const endKey = (t) => (isDeadline(t) ? dueKey(t) : `${iso(addDays(parseISO(t.due_date), 1))}T00:00`);

/** 끝내지 않은 채 기한이 지났는지: 마감은 그 시각이, 날짜만 있는 할 일은 그날이 지나면 */
export function isLate(t, now = new Date()) {
  if (!t?.due_date || t.done) return false;
  if (isDeadline(t)) return dueAt(t) < now;
  return t.due_date < iso(now);
}

/**
 * 마감까지 남은 시간
 * @returns {{ text: string, level: 'late' | 'soon' | '' }} late = 지남, soon = 하루 안
 */
export function leftOf(due, now = new Date()) {
  const ms = due - now;
  if (ms < 0) {
    const late = -ms;
    if (late < HOUR) return { text: `${Math.max(1, Math.floor(late / 60000))}분 지남`, level: 'late' };
    if (late < 24 * HOUR) return { text: `${Math.floor(late / HOUR)}시간 지남`, level: 'late' };
    return { text: `${Math.max(1, diffDays(due, now))}일 지남`, level: 'late' };
  }
  if (ms < HOUR) return { text: `${Math.max(1, Math.ceil(ms / 60000))}분 남음`, level: 'soon' };
  if (ms < 24 * HOUR) {
    const h = Math.floor(ms / HOUR);
    const m = Math.floor((ms % HOUR) / 60000);
    return { text: h < 3 && m ? `${h}시간 ${m}분 남음` : `${h}시간 남음`, level: 'soon' };
  }
  return { text: `${Math.max(1, diffDays(now, due))}일 남음`, level: '' };
}

/**
 * 남은 시간을 큰 단위 두 개까지: '3일 23시간 남음' · '8시간 40분 남음' · '20분 남음' (지나면 '… 지남').
 * 마감 목록처럼 남은 시간을 늘 보이는 곳에 쓴다. level은 leftOf와 같다.
 */
export function leftFull(due, now = new Date()) {
  const ms = due - now;
  const late = ms < 0;
  const all = Math.floor(Math.abs(ms) / 60000);
  const d = Math.floor(all / 1440);
  const h = Math.floor((all % 1440) / 60);
  const m = all % 60;
  const parts = d ? [`${d}일`, h ? `${h}시간` : ''] : h ? [`${h}시간`, m ? `${m}분` : ''] : [`${Math.max(1, m)}분`];
  return { text: `${parts.filter(Boolean).join(' ')} ${late ? '지남' : '남음'}`, level: late ? 'late' : ms < 24 * HOUR ? 'soon' : '' };
}

export function reminderText(min) {
  return min === 0 ? '마감 시각' : `${fmtDuration(min)} 전`;
}

/** 오늘 · 내일 · 어제 · 금요일 · 12월 24일 (목) */
export function dayWord(d) {
  const n = diffDays(today(), d);
  if (n === 0) return '오늘';
  if (n === 1) return '내일';
  if (n === -1) return '어제';
  if (n > 1 && n < 7) return `${WD[d.getDay()]}요일`;
  return fmtDateShort(d);
}

/** '12월 24일 09:00까지' (날짜만 있으면 '12월 24일까지'). 오늘·내일 같은 말은 쓰지 않는다 */
export function whenText(t, { compact = false } = {}) {
  const d = parseISO(t.due_date);
  const date = `${d.getMonth() + 1}월 ${d.getDate()}일`;
  return t.due_time ? `${date} ${fmtTime(t.due_time, compact)}까지` : `${date}까지`;
}

/** 시각을 정하지 않은 날의 기본 마감 시각: 오후 6시, 오늘 이미 늦었으면 자정 전 */
export function defaultDeadlineTime(date, now = new Date()) {
  if (diffDays(now, date) !== 0) return '18:00';
  return now.getHours() * 60 + now.getMinutes() < 17 * 60 ? '18:00' : '23:59';
}

/**
 * 화면에 이미 그린 남은 시간을 다시 계산한다 (다시 그리지 않고).
 * data-due가 있는 요소는 due-late / due-soon 클래스를, 그중 data-left가 있으면 글자도 바꾼다.
 * data-left="full"이면 leftFull 형식('3일 23시간 남음').
 */
export function refreshDue(root = document, now = new Date()) {
  root.querySelectorAll('[data-due]').forEach((el) => {
    const { text, level } = (el.dataset.left === 'full' ? leftFull : leftOf)(parseDT(el.dataset.due), now);
    el.classList.toggle('due-late', level === 'late');
    el.classList.toggle('due-soon', level === 'soon');
    if (el.hasAttribute('data-left') && el.textContent !== text) el.textContent = text;
  });
}
