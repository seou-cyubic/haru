// 화면 쪽 순수 함수 시험: 빠른 입력 해석(6시까지 → 마감)과 남은 시간 글자.
// 실행: TZ=Asia/Seoul node tools/test_web.mjs   (Node 22 이상)

import { parseQuick } from '../web/js/quick.js';
import { leftOf, defaultDeadlineTime, dayWord, isLate } from '../web/js/deadline.js';
import { iso } from '../web/js/dates.js';

const now = new Date(2026, 11, 19, 14, 30); // 2026-12-19 (토) 14:30
const cases = [
  ['보고서 6시까지', {}, '보고서', '2026-12-19', '18:00'],
  ['보고서 9시까지', {}, '보고서', '2026-12-19', '21:00'],
  ['내일 9시까지 서류', {}, '서류', '2026-12-20', '09:00'],
  ['오전 9시까지 보고', {}, '보고', '2026-12-19', '09:00'],
  ['금요일 오후 3시 반까지 과제 제출', {}, '과제 제출', '2026-12-25', '15:30'],
  ['다음 주 월요일까지 정리', {}, '정리', '2026-12-21', null],
  ['이번 주 금요일까지 정리', {}, '정리', '2026-12-18', null],
  ['토요일까지 청소', {}, '청소', '2026-12-19', null],
  ['12월 24일 18:00까지 지원서', {}, '지원서', '2026-12-24', '18:00'],
  ['1/5까지 연말정산', {}, '연말정산', '2027-01-05', null],
  ['24일까지 신청', {}, '신청', '2026-12-24', null],
  ['15일까지 신청', {}, '신청', '2027-01-15', null],
  ['운동 6:30까지', {}, '운동', '2026-12-19', '18:30'],
  ['운동 06:30까지', {}, '운동', '2026-12-19', '06:30'],
  ['자정까지 제출', {}, '제출', '2026-12-19', '23:59'],
  ['밤 12시까지 마무리', {}, '마무리', '2026-12-19', '23:59'],
  ['새벽 2시까지 배포', {}, '배포', '2026-12-19', '02:00'],
  ['저녁 7시 20분까지 예약', {}, '예약', '2026-12-19', '19:20'],
  ['보고서 6시 전까지', {}, '보고서', '2026-12-19', '18:00'],
  ['6시까지는 끝내기', {}, '끝내기', '2026-12-19', '18:00'],
  ['보고서, 5시까지', {}, '보고서', '2026-12-19', '17:00'],
  ['보고서 6시까지', { base: new Date(2026, 11, 22) }, '보고서', '2026-12-22', '18:00'],
  ['회의 준비 9시까지', { base: new Date(2026, 11, 22) }, '회의 준비', '2026-12-22', '09:00'],
  ['정오까지 점심 주문', {}, '점심 주문', '2026-12-19', '12:00'],
  ['12시까지 점심 주문', {}, '점심 주문', '2026-12-19', '12:00'],
  ['오늘까지 보고서', {}, '보고서', '2026-12-19', null],
  ['6시까지', {}, '6시까지', '2026-12-19', '18:00'],
];
const plain = ['서울까지 가기', '3시간까지 공부', '2월 30일까지 신청', '보고서 까지', '책 1권 읽기', '프로젝트까지 남은 일'];
let fail = 0;
for (const [text, opts, title, date, time] of cases) {
  const r = parseQuick(text, { now, ...opts });
  const got = [r.title, r.date && iso(r.date), r.time];
  const ok = r.matched && got[0] === title && got[1] === date && got[2] === time;
  if (!ok) { fail++; console.log('FAIL', text, got, 'want', [title, date, time]); }
}
for (const text of plain) {
  const r = parseQuick(text, { now });
  if (r.matched || r.title !== text) { fail++; console.log('FAIL plain', text, r); }
}
// 남은 시간
const L = (y, mo, d, h, mi) => leftOf(new Date(y, mo - 1, d, h, mi), now);
const lc = [
  [L(2026, 12, 19, 15, 0), '30분 남음', 'soon'],
  [L(2026, 12, 19, 16, 45), '2시간 15분 남음', 'soon'],
  [L(2026, 12, 19, 18, 0), '3시간 남음', 'soon'],
  [L(2026, 12, 20, 9, 0), '18시간 남음', 'soon'],
  [L(2026, 12, 21, 9, 0), 'D-2', ''],
  [L(2026, 12, 20, 23, 0), 'D-1', ''],
  [L(2026, 12, 19, 14, 0), '30분 지남', 'late'],
  [L(2026, 12, 19, 9, 0), '5시간 지남', 'late'],
  [L(2026, 12, 17, 18, 0), '2일 지남', 'late'],
];
for (const [r, text, level] of lc) if (r.text !== text || r.level !== level) { fail++; console.log('FAIL left', r, text, level); }
if (defaultDeadlineTime(new Date(2026, 11, 19), now) !== '18:00') { fail++; console.log('FAIL default today'); }
if (defaultDeadlineTime(new Date(2026, 11, 19), new Date(2026, 11, 19, 20, 0)) !== '23:59') { fail++; console.log('FAIL default late'); }
if (defaultDeadlineTime(new Date(2026, 11, 24), now) !== '18:00') { fail++; console.log('FAIL default other'); }
// 지난 마감 (위젯 달력의 빨간 고리)
const late = [
  [{ due_date: '2026-12-19', due_time: '09:00' }, true],
  [{ due_date: '2026-12-19', due_time: '18:00' }, false],
  [{ due_date: '2026-12-18' }, true],
  [{ due_date: '2026-12-19' }, false],
  [{ due_date: '2026-12-24', due_time: '09:00' }, false],
  [{ due_date: '2026-12-18', done: true }, false],
  [{ title: '날짜 없음' }, false],
];
for (const [t, want] of late) if (isLate(t, now) !== want) { fail++; console.log('FAIL late', t, want); }
console.log(fail ? `${fail} failed` : `all ${cases.length + plain.length + lc.length + late.length + 3} passed`);
process.exit(fail ? 1 : 0);
