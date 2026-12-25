// 날짜 도우미 — 모든 날짜는 로컬 시간(Date) 또는 'YYYY-MM-DD' / 'YYYY-MM-DDTHH:MM' 문자열

export const WD = ['일', '월', '화', '수', '목', '금', '토'];
const NTH = ['첫째', '둘째', '셋째', '넷째', '다섯째'];

export const pad = (n) => String(n).padStart(2, '0');

export function iso(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function isoDT(d) {
  return `${iso(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function parseISO(s) {
  const [y, m, d] = s.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d);
}

/** 'YYYY-MM-DD' 또는 'YYYY-MM-DDTHH:MM' → Date */
export function parseDT(s) {
  const d = parseISO(s);
  if (s.length > 10) {
    const [hh, mm] = s.slice(11, 16).split(':').map(Number);
    d.setHours(hh, mm, 0, 0);
  }
  return d;
}

export function today() {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function startOfDay(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function addDays(d, n) {
  const r = new Date(d);
  r.setDate(r.getDate() + n);
  return r;
}

export function addMinutes(d, n) {
  return new Date(d.getTime() + n * 60000);
}

export function daysInMonth(y, m) {
  return new Date(y, m + 1, 0).getDate();
}

export function addMonths(d, n) {
  const r = new Date(d.getFullYear(), d.getMonth() + n, 1);
  r.setDate(Math.min(d.getDate(), daysInMonth(r.getFullYear(), r.getMonth())));
  return r;
}

export function startOfWeek(d, weekStart = 0) {
  const r = startOfDay(d);
  r.setDate(r.getDate() - ((r.getDay() - weekStart + 7) % 7));
  return r;
}

export function sameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** b - a (일) */
export function diffDays(a, b) {
  return Math.round(
    (Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / 86400000,
  );
}

/** 월 보기 격자: 해당 월을 덮는 주 배열 (각 주 7일) */
export function monthWeeks(cursor, weekStart) {
  const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
  const last = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0);
  let d = startOfWeek(first, weekStart);
  const weeks = [];
  while (d <= last) {
    const w = [];
    for (let i = 0; i < 7; i++) w.push(addDays(d, i));
    weeks.push(w);
    d = addDays(d, 7);
  }
  return weeks;
}

export function weekdayNames(weekStart) {
  return Array.from({ length: 7 }, (_, i) => WD[(i + weekStart) % 7]);
}

/** ISO 주 번호 */
export function isoWeek(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((t - y0) / 86400000 + 1) / 7);
}

export function nthOfMonth(d) {
  return NTH[Math.floor((d.getDate() - 1) / 7)];
}

export function isLastWeekdayOfMonth(d) {
  return d.getDate() + 7 > daysInMonth(d.getFullYear(), d.getMonth());
}

// ───────── 표시 형식 ─────────

let timeFormat = '24h';
export function setTimeFormat(f) {
  timeFormat = f;
}

/** Date 또는 'HH:MM' → '14:30' / '오후 2:30' */
export function fmtTime(x, compact = false) {
  let h, m;
  if (typeof x === 'string') [h, m] = x.slice(-5).split(':').map(Number);
  else [h, m] = [x.getHours(), x.getMinutes()];
  if (timeFormat === '24h') return `${pad(h)}:${pad(m)}`;
  const ap = h < 12 ? '오전' : '오후';
  const hh = h % 12 === 0 ? 12 : h % 12;
  if (compact) return m ? `${ap} ${hh}:${pad(m)}` : `${ap} ${hh}시`;
  return `${ap} ${hh}:${pad(m)}`;
}

export function fmtHourLabel(h) {
  if (timeFormat === '24h') return `${pad(h)}:00`;
  if (h === 0) return '오전 12시';
  if (h === 12) return '오후 12시';
  return h < 12 ? `오전 ${h}시` : `오후 ${h - 12}시`;
}

export function fmtMonthDay(d) {
  return `${d.getMonth() + 1}월 ${d.getDate()}일`;
}

export function fmtDateLong(d, withYear = false) {
  const y = withYear ? `${d.getFullYear()}년 ` : '';
  return `${y}${d.getMonth() + 1}월 ${d.getDate()}일 ${WD[d.getDay()]}요일`;
}

export function fmtDateShort(d) {
  return `${d.getMonth() + 1}월 ${d.getDate()}일 (${WD[d.getDay()]})`;
}

/** 일정 시간 범위 문자열 */
export function fmtRange(occ) {
  const s = parseDT(occ.start);
  const e = parseDT(occ.end);
  if (occ.all_day) {
    if (occ.start === occ.end) return `${fmtDateLong(s)} 종일`;
    const tail = s.getMonth() === e.getMonth() && s.getFullYear() === e.getFullYear() ? `${e.getDate()}일` : fmtMonthDay(e);
    return `${fmtMonthDay(s)} – ${tail}, ${diffDays(s, e) + 1}일간`;
  }
  if (sameDay(s, e) || (e.getHours() === 0 && e.getMinutes() === 0 && diffDays(s, e) === 1)) {
    return `${fmtDateLong(s)} ${fmtTime(s)} – ${fmtTime(e)}`;
  }
  return `${fmtMonthDay(s)} ${fmtTime(s)} – ${fmtMonthDay(e)} ${fmtTime(e)}`;
}

/** '3일 뒤' / '오늘' / '2일 전' */
export function dday(d) {
  const n = diffDays(today(), d);
  if (n === 0) return '오늘';
  if (n === 1) return '내일';
  if (n === -1) return '어제';
  return n > 0 ? `${n}일 뒤` : `${-n}일 전`;
}

export function fmtDuration(min) {
  if (min < 60) return `${min}분`;
  if (min % 1440 === 0) return `${min / 1440}일`;
  if (min % 60 === 0) return `${min / 60}시간`;
  return `${Math.floor(min / 60)}시간 ${min % 60}분`;
}

export function reminderLabel(min, allDay) {
  if (allDay) {
    if (min === 0) return `당일 ${fmtTime('09:00')}`;
    if (min % 1440 === 0) return `${min / 1440}일 전 ${fmtTime('09:00')}`;
    return `${fmtDuration(min)} 전`;
  }
  if (min === 0) return '정시';
  return `${fmtDuration(min)} 전`;
}
