// 빠른 입력 해석: "보고서 6시까지", "내일 오후 3시 반까지 서류", "금요일까지 정리" → 제목 + 날짜·시각.
// '까지'가 붙은 날짜·시각만 마감으로 읽는다. 그 밖의 숫자나 '서울까지' 같은 말은 제목 그대로 둔다.

import { addDays, diffDays, pad, startOfDay } from './dates.js';

const WDS = '일월화수목금토';

const DATE = [
  String.raw`(?<rel>오늘|내일|모레)`,
  String.raw`(?:(?<wk>이번\s*주|다음\s*주)\s*)?(?<wd>[일월화수목금토])요일`,
  String.raw`(?<m1>\d{1,2})\s*월\s*(?<d1>\d{1,2})\s*일`,
  String.raw`(?<m2>\d{1,2})\/(?<d2>\d{1,2})`,
  String.raw`(?<d3>\d{1,2})\s*일`,
].join('|');
const TIME = [
  String.raw`(?:(?<ap>오전|오후|아침|낮|저녁|밤|새벽)\s*)?(?<h>\d{1,2})\s*시(?:\s*(?<mi>\d{1,2})\s*분|\s*(?<half>반))?`,
  String.raw`(?<hh>\d{1,2}):(?<mm>\d{2})`,
  String.raw`(?<noon>정오|자정)`,
].join('|');
const RE = new RegExp(
  String.raw`(^|\s)(?:(?<date>${DATE})\s*)?(?:(?<time>${TIME})\s*)?(?:전\s*)?까지(?:는|만)?(?=$|[\s,.!?~)\]])`,
  'g',
);

function resolveDate(g, now) {
  const t0 = startOfDay(now);
  if (g.rel) return addDays(t0, { 오늘: 0, 내일: 1, 모레: 2 }[g.rel]);
  if (g.wd) {
    const target = WDS.indexOf(g.wd);
    if (g.wk) {
      // '이번 주 / 다음 주'는 월요일에 시작하는 주
      const monday = addDays(t0, -((t0.getDay() + 6) % 7));
      return addDays(/다음/.test(g.wk) ? addDays(monday, 7) : monday, (target + 6) % 7);
    }
    return addDays(t0, (target - t0.getDay() + 7) % 7); // 오늘이 그 요일이면 오늘
  }
  let y = t0.getFullYear();
  let m;
  let d;
  if (g.m1) [m, d] = [Number(g.m1), Number(g.d1)];
  else if (g.m2) [m, d] = [Number(g.m2), Number(g.d2)];
  else if (g.d3) {
    // 달 없이 '24일': 이번 달, 이미 지났으면 다음 달
    d = Number(g.d3);
    m = t0.getMonth() + 1 + (d < t0.getDate() ? 1 : 0);
    if (m > 12) [m, y] = [1, y + 1];
  } else return null;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  let date = new Date(y, m - 1, d);
  if (date.getMonth() !== m - 1) return null; // 2월 30일처럼 없는 날
  if (diffDays(t0, date) < -60) date = new Date(y + 1, m - 1, d); // 두 달 넘게 지난 날짜는 내년
  return date.getMonth() === m - 1 ? date : null;
}

function resolveTime(g, day, now) {
  if (g.noon) return g.noon === '정오' ? '12:00' : '23:59';
  let h;
  let mi;
  let literal;
  if (g.hh != null) {
    h = Number(g.hh);
    mi = Number(g.mm);
    literal = h >= 13 || h === 0 || g.hh.startsWith('0'); // 18:00, 06:30은 쓴 그대로
  } else {
    h = Number(g.h);
    mi = g.half ? 30 : g.mi != null ? Number(g.mi) : 0;
    literal = h >= 13 || h === 0;
  }
  if (mi > 59 || h > 24) return null;
  if (h === 24) return '23:59';
  const ap = g.ap || '';
  if (/오전|아침|새벽/.test(ap)) {
    if (h === 12) h = 0;
  } else if (/오후|낮|저녁|밤/.test(ap)) {
    if (h < 12) h += 12;
    else if (h === 12 && ap === '밤') return '23:59';
  } else if (!literal && h !== 12) {
    // 오전·오후를 말하지 않은 1~11시: 1~6시는 오후, 7~11시는 오전으로 읽는다.
    // 오늘 마감인데 그 시각이 이미 지났고 12시간 뒤는 아직이면 저녁 쪽으로.
    let pick = h <= 6 ? h + 12 : h;
    if (diffDays(now, day) === 0) {
      const nowMin = now.getHours() * 60 + now.getMinutes();
      if (pick * 60 + mi <= nowMin && (h + 12) * 60 + mi > nowMin) pick = h + 12;
    }
    h = pick;
  }
  return `${pad(h)}:${pad(mi)}`;
}

/**
 * @param {string} text 입력한 글
 * @param {{ base?: Date | null, now?: Date }} opts base: 날짜 없이 시각만 말했을 때의 날짜 (없으면 오늘)
 * @returns {{ title: string, date: Date | null, time: string | null, matched: boolean }}
 *   matched가 false면 date·time은 null이고 제목은 입력 그대로
 */
export function parseQuick(text, { base = null, now = new Date() } = {}) {
  const src = String(text ?? '');
  for (const m of src.matchAll(RE)) {
    const g = m.groups;
    if (!g.date && !g.time) continue;
    let date = g.date ? resolveDate(g, now) : null;
    if (g.date && !date) continue;
    const day = date || startOfDay(base || now);
    const time = g.time ? resolveTime(g, day, now) : null;
    if (g.time && !time) continue;
    date = day;
    const from = m.index + m[1].length;
    const rest = `${src.slice(0, from)} ${src.slice(m.index + m[0].length)}`
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^[,·~:-]+\s*|\s*[,·~:-]+$/g, '')
      .trim();
    return { title: rest || src.trim(), date, time, matched: true };
  }
  return { title: src.trim(), date: null, time: null, matched: false };
}
