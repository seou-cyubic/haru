// 일정 편집기 (반복·종료 조건·공휴일 건너뛰기·알림·색) + 반복 일정 범위 선택

import { del, post, put } from './api.js';
import {
  addDays, addMinutes, diffDays, iso, isLastWeekdayOfMonth, nthOfMonth, pad, parseDT, parseISO, reminderLabel, WD,
} from './dates.js';
import { defaultDeadlineTime } from './deadline.js';
import { dayInfo, ensureDays, state } from './store.js';
import {
  choose, colorPicker, compact, dateFields, dialog, esc, kindSwitch, listValue, menu, on, PRESETS, setValue, syncDates, toast, toastError, valueButton,
} from './ui.js';

// ───────── 반복 규칙 ↔ 폼 ─────────

export function presetOptions(start) {
  const d = start.getDate();
  const wd = WD[start.getDay()];
  const info = dayInfo(iso(start));
  const lunar = info.lunar ? `음력 ${info.lunar[0]}월 ${info.lunar[1]}일` : '음력 같은 날';
  const opts = [
    ['none', '반복 안 함'],
    ['daily', '매일'],
    ['weekdays', '평일마다'],
    ['weekly', `매주 ${wd}요일`],
    ['monthly_day', `매월 ${d}일`],
    ['monthly_nth', `매월 ${nthOfMonth(start)} ${wd}요일`],
  ];
  if (isLastWeekdayOfMonth(start)) opts.push(['monthly_last', `매월 마지막 ${wd}요일`]);
  opts.push(['yearly', `매년 ${start.getMonth() + 1}월 ${d}일`], ['lunar', `매년 ${lunar}`], ['custom', '직접 설정…']);
  return opts;
}

function emptyRepeat(start) {
  return {
    mode: 'none',
    interval: 1,
    unit: 'weekly',
    weekdays: [start.getDay()],
    monthly: 'day',
    end: 'never',
    until: iso(addDays(start, 90)),
    count: 10,
    skip: [],
  };
}

export function repeatFromRule(rule, start) {
  const r = emptyRepeat(start);
  if (!rule) return r;
  r.interval = rule.interval || 1;
  r.unit = rule.freq;
  r.weekdays = rule.weekdays?.length ? [...rule.weekdays] : [start.getDay()];
  r.monthly = rule.monthly || 'day';
  r.skip = [...(rule.skip_holidays || [])];
  if (rule.count) {
    r.end = 'count';
    r.count = rule.count;
  } else if (rule.until) {
    r.end = 'until';
    r.until = rule.until;
  }
  const one = r.interval === 1;
  const wk = r.weekdays.join(',');
  if (one && rule.freq === 'daily') r.mode = 'daily';
  else if (one && rule.freq === 'weekly' && wk === String(start.getDay())) r.mode = 'weekly';
  else if (one && rule.freq === 'weekly' && wk === '1,2,3,4,5') r.mode = 'weekdays';
  else if (one && rule.freq === 'monthly' && r.monthly === 'day') r.mode = 'monthly_day';
  else if (one && rule.freq === 'monthly' && r.monthly === 'nth_weekday') r.mode = 'monthly_nth';
  else if (one && rule.freq === 'monthly' && r.monthly === 'last_weekday' && isLastWeekdayOfMonth(start)) r.mode = 'monthly_last';
  else if (one && rule.freq === 'yearly') r.mode = 'yearly';
  else if (one && rule.freq === 'lunar_yearly') r.mode = 'lunar';
  else r.mode = 'custom';
  return r;
}

export function ruleFromRepeat(r, start) {
  if (r.mode === 'none') return null;
  let rule;
  switch (r.mode) {
    case 'daily':
      rule = { freq: 'daily' };
      break;
    case 'weekdays':
      rule = { freq: 'weekly', weekdays: [1, 2, 3, 4, 5] };
      break;
    case 'weekly':
      rule = { freq: 'weekly', weekdays: [start.getDay()] };
      break;
    case 'monthly_day':
      rule = { freq: 'monthly', monthly: 'day' };
      break;
    case 'monthly_nth':
      rule = { freq: 'monthly', monthly: 'nth_weekday' };
      break;
    case 'monthly_last':
      rule = { freq: 'monthly', monthly: 'last_weekday' };
      break;
    case 'yearly':
      rule = { freq: 'yearly' };
      break;
    case 'lunar':
      rule = { freq: 'lunar_yearly' };
      break;
    default:
      rule = { freq: r.unit, interval: Math.max(1, Number(r.interval) || 1) };
      if (r.unit === 'weekly') rule.weekdays = r.weekdays.length ? [...r.weekdays].sort() : [start.getDay()];
      if (r.unit === 'monthly') rule.monthly = r.monthly;
  }
  rule.interval = rule.interval || 1;
  if (r.end === 'until' && r.until) rule.until = r.until;
  if (r.end === 'count') rule.count = Math.max(1, Number(r.count) || 1);
  if (r.skip.length) rule.skip_holidays = [...r.skip];
  return rule;
}

/** 반복 설정 UI (일정·할 일 공용). onChange는 변경 시 호출 */
export function repeatControls(container, rep, getStart, { onChange } = {}) {
  const render = () => {
    const start = getStart();
    const opts = presetOptions(start);
    if (!opts.some(([v]) => v === rep.mode)) rep.mode = 'custom';
    const custom = rep.mode === 'custom';
    const unitOpts = [
      ['daily', '일마다'],
      ['weekly', '주마다'],
      ['monthly', '개월마다'],
      ['yearly', '년마다'],
      ['lunar_yearly', '년마다 (음력)'],
    ];
    const wd = WD[start.getDay()];
    container.innerHTML = `
      <div class="group-row"><span class="row-text">반복</span><select class="select pop-select" data-r="mode" aria-label="반복">${opts
        .map(([v, l]) => `<option value="${v}" ${v === rep.mode ? 'selected' : ''}>${esc(l)}</option>`)
        .join('')}</select></div>
      ${
        rep.mode === 'none'
          ? ''
          : `${
              custom
                ? `<div class="group-row sub"><span class="row-text">간격</span><input class="input pill num-input" type="number" min="1" max="999" value="${rep.interval}" data-r="interval" aria-label="반복 간격">
               <select class="select pop-select" data-r="unit" aria-label="단위">${unitOpts
                 .map(([v, l]) => `<option value="${v}" ${v === rep.unit ? 'selected' : ''}>${l}</option>`)
                 .join('')}</select></div>
          ${
            rep.unit === 'weekly'
              ? `<div class="group-row sub days-row"><span class="row-text">요일</span><span class="r-days" role="group" aria-label="요일">${WD.map(
                  (n, i) => `<button type="button" class="day-circle" data-wd="${i}" aria-pressed="${rep.weekdays.includes(i)}" aria-label="${n}요일">${n}</button>`,
                ).join('')}</span></div>`
              : ''
          }
          ${
            rep.unit === 'monthly'
              ? `<div class="group-row sub"><span class="row-text">기준</span><select class="select pop-select" data-r="monthly" aria-label="매월 반복 기준">${[
                  ['day', `${start.getDate()}일`],
                  ['nth_weekday', `${nthOfMonth(start)} ${wd}요일`],
                  ...(isLastWeekdayOfMonth(start) ? [['last_weekday', `마지막 ${wd}요일`]] : []),
                ]
                  .map(([v, l]) => `<option value="${v}" ${rep.monthly === v ? 'selected' : ''}>${l}</option>`)
                  .join('')}</select></div>`
              : ''
          }`
                : ''
            }
        <div class="group-row sub"><span class="row-text">반복 종료</span>
          <select class="select pop-select" data-r="end" aria-label="반복 종료">
            <option value="never" ${rep.end === 'never' ? 'selected' : ''}>안 함</option>
            <option value="until" ${rep.end === 'until' ? 'selected' : ''}>날짜</option>
            <option value="count" ${rep.end === 'count' ? 'selected' : ''}>횟수</option>
          </select>
          ${rep.end === 'until' ? `<input class="input pill" type="date" value="${rep.until}" data-r="until" aria-label="종료 날짜">` : ''}
          ${rep.end === 'count' ? `<input class="input pill num-input" type="number" min="1" max="5000" value="${rep.count}" data-r="count" aria-label="반복 횟수"><span>회</span>` : ''}
        </div>
        <div class="group-row sub"><span class="row-text">공휴일</span><select class="select pop-select" data-r="skip" aria-label="공휴일">${[
          ['', '포함'],
          ['kr', '한국 공휴일 제외'],
          ['jp', '일본 공휴일 제외'],
          ['kr,jp', '한국, 일본 공휴일 제외'],
        ]
          .map(([v, l]) => `<option value="${v}" ${[...rep.skip].sort().reverse().join(',') === v ? 'selected' : ''}>${l}</option>`)
          .join('')}</select></div>`
      }`;
    dateFields(container);
  };
  render();
  const changedFn = () => onChange?.();
  container.addEventListener('change', (e) => {
    const t = e.target;
    const k = t.dataset.r;
    if (k === 'mode') {
      rep.mode = t.value;
      if (rep.mode === 'custom') {
        rep.unit = rep.unit || 'weekly';
        if (rep.weekdays.length === 1) rep.weekdays = [getStart().getDay()]; // 날짜를 바꾼 뒤에 골라도 그날의 요일부터
      }
      render();
    } else if (k === 'unit') {
      rep.unit = t.value;
      render();
    } else if (k === 'end') {
      rep.end = t.value;
      render();
    } else if (k === 'monthly') rep.monthly = t.value;
    else if (k === 'interval') rep.interval = Math.max(1, Math.min(999, Number(t.value) || 1));
    else if (k === 'count') rep.count = Math.max(1, Math.min(5000, Number(t.value) || 1));
    else if (k === 'until') rep.until = t.value;
    else if (k === 'skip') rep.skip = t.value ? t.value.split(',') : [];
    changedFn();
  });
  on(container, 'click', '[data-wd]', (_, b) => {
    const i = Number(b.dataset.wd);
    rep.weekdays = rep.weekdays.includes(i) ? rep.weekdays.filter((x) => x !== i) : [...rep.weekdays, i];
    if (!rep.weekdays.length) rep.weekdays = [i];
    render();
    changedFn();
  });
  return { render };
}

// ───────── 반복 일정 범위 ─────────

export function askScope(verb, { allowThis = true } = {}) {
  const options = [];
  if (allowThis) options.push({ value: 'this', label: `이 일정만 ${verb}` });
  options.push({ value: 'following', label: `이후 일정 모두 ${verb}` });
  options.push({ value: 'all', label: `모든 일정 ${verb}` });
  return choose(`반복 일정을 ${verb}하겠습니까?`, options, {
    danger: verb === '삭제',
    message: verb === '삭제' ? '삭제한 반복 일정은 되돌릴 수 없습니다.' : '시간이나 반복을 바꾸면 따로 수정한 일정은 원래대로 돌아갑니다.',
  });
}

function scopeQuery(occ, scope) {
  const p = new URLSearchParams({ scope });
  if (occ.occurrence) p.set('occurrence', occ.occurrence);
  return `?${p}`;
}

export function bodyFromOccurrence(o, patch = {}) {
  return {
    title: o.title,
    notes: o.notes,
    location: o.location,
    url: o.url,
    all_day: o.all_day,
    start: o.start,
    end: o.end,
    calendar_id: o.calendar_id,
    color: o.color,
    rrule: o.rrule || null,
    reminders: o.reminders,
    ...patch,
  };
}

/** 드래그 이동/길이 변경 저장 */
export async function saveMove(app, occ, start, end) {
  const body = bodyFromOccurrence(occ, { start, end });
  let q = '';
  if (occ.recurring) {
    const scope = await askScope('수정');
    if (!scope) return app.rerender();
    q = scopeQuery(occ, scope);
  }
  try {
    await put(`/api/events/${occ.id}${q}`, body);
    app.eventsChanged();
    // 한 번뿐인 일정은 바로 되돌릴 수 있게 (반복 일정은 고른 범위가 달라 되돌리기 대신 다시 옮긴다)
    if (!occ.recurring) {
      const before = bodyFromOccurrence(occ);
      toast('일정을 옮김', {
        action: {
          label: '실행 취소',
          fn: async () => {
            try {
              await put(`/api/events/${occ.id}`, before);
              app.eventsChanged();
            } catch (e) {
              toastError(e);
            }
          },
        },
      });
    }
  } catch (e) {
    toastError(e);
    app.rerender();
  }
}

export async function deleteOccurrence(app, occ) {
  if (occ.recurring) {
    const scope = await askScope('삭제');
    if (!scope) return;
    try {
      await del(`/api/events/${occ.id}${scopeQuery(occ, scope)}`);
      app.eventsChanged();
    } catch (e) {
      toastError(e);
    }
    return;
  }
  try {
    await del(`/api/events/${occ.id}`);
    app.eventsChanged();
    const body = bodyFromOccurrence(occ);
    toast('일정을 삭제함', {
      action: {
        label: '실행 취소',
        fn: async () => {
          try {
            await post('/api/events', body);
            app.eventsChanged();
          } catch (e) {
            toastError(e);
          }
        },
      },
    });
  } catch (e) {
    toastError(e);
  }
}

// ───────── 편집기 ─────────

const TIMED_REMINDERS = [0, 5, 10, 30, 60, 1440];
const ALLDAY_REMINDERS = [0, 1440, 10080];

function roundUp(d, step = 30) {
  const r = new Date(d);
  r.setSeconds(0, 0);
  const m = r.getMinutes();
  r.setMinutes(Math.ceil(m / step) * step);
  return r;
}

/**
 * @param {object} opts { occ } 편집, { prefill: {start, end, allDay, title, ...} } 새로 만들기
 *   instant: 마감에서 바꿔 열 때 여는 효과 없이
 */
export async function openEventEditor(app, { occ = null, prefill = {}, instant = false } = {}) {
  const s = state.settings;
  const editing = !!occ;
  let start;
  let end;
  let allDay;
  if (editing) {
    allDay = occ.all_day;
    start = parseDT(occ.start);
    end = parseDT(occ.end);
  } else {
    allDay = prefill.allDay ?? false;
    if (allDay) {
      start = prefill.start ? new Date(prefill.start) : new Date();
      start.setHours(0, 0, 0, 0);
      end = prefill.end ? new Date(prefill.end) : new Date(start);
    } else {
      let base = prefill.start ? new Date(prefill.start) : roundUp(new Date());
      if (prefill.start && base.getHours() === 0 && base.getMinutes() === 0 && !prefill.end) base.setHours(9);
      start = base;
      end = prefill.end ? new Date(prefill.end) : addMinutes(base, s.default_duration);
    }
  }
  await ensureDays(start, end).catch(() => {});
  const calendars = state.calendars;
  const f = {
    title: occ?.title ?? prefill.title ?? '',
    notes: occ?.notes ?? prefill.notes ?? '',
    location: occ?.location ?? prefill.location ?? '',
    url: occ?.url ?? prefill.url ?? '',
    calendar_id: occ?.calendar_id ?? prefill.calendar_id ?? calendars.find((c) => c.visible)?.id ?? calendars[0]?.id,
    color: occ?.color ?? prefill.color ?? null,
    reminders: occ ? [...occ.reminders] : prefill.reminders ? [...prefill.reminders] : s.default_reminder != null && !allDay ? [s.default_reminder] : [],
  };
  const origRule = occ?.rrule ?? prefill.rrule ?? null;
  // 주 보기에서 칸을 골랐거나 시각을 직접 바꿨으면 그 시각을 마감으로도 쓴다 (아니면 기본 마감 시각).
  // 'end': 끌어서 고른 범위나 종료 시각을 바꾼 경우 → 끝나는 시각까지
  let timePicked = prefill.pickedTime || false;
  const rep = repeatFromRule(origRule, start);
  const isOverride = !!occ?.is_override;
  // 반복을 바꿨는지 알아볼 때 쓴다. 날짜를 옮기면 따라 바뀌는 요일은 바꾼 것으로 치지 않는다
  const ruleKey = (d) => {
    const r = ruleFromRepeat(rep, d);
    if (r?.weekdays?.length === 1 && r.weekdays[0] === d.getDay()) delete r.weekdays;
    return JSON.stringify(r);
  };
  const rule0 = ruleKey(start);

  const remindersText = () => listValue([...f.reminders].sort((x, y) => y - x).map((m) => reminderLabel(m, allDay)));

  const body = document.createElement('form');
  body.className = 'dlg-body';
  body.noValidate = true;
  const calColor = (id) => calendars.find((c) => c.id === id)?.color || '#8E8E93';
  body.innerHTML = `
    <section class="group"><div class="group-list">
      <div class="group-row"><input class="row-input title-input" name="title" placeholder="제목" aria-label="제목" value="${esc(f.title)}" maxlength="200" autocomplete="off"></div>
      <div class="group-row"><input class="row-input" name="location" placeholder="위치" aria-label="위치" value="${esc(f.location)}" maxlength="300"></div>
    </div></section>
    <section class="group"><div class="group-list">
      <label class="group-row"><span class="row-text">하루 종일</span><input type="checkbox" class="switch" name="allday" ${allDay ? 'checked' : ''}></label>
      <div class="group-row pair" data-pair="start"><span class="row-text">시작</span><input class="input pill" type="date" name="sd" required aria-label="시작 날짜"><input class="input pill" type="time" name="st" step="300" aria-label="시작 시각"></div>
      <div class="group-row pair" data-pair="end"><span class="row-text">종료</span><input class="input pill" type="date" name="ed" required aria-label="종료 날짜"><input class="input pill" type="time" name="et" step="300" aria-label="종료 시각"></div>
      <div data-repeat></div>
      ${isOverride ? '<div class="group-row"><span class="row-text hint">반복 일정 중 이 날만 따로 수정한 일정입니다.</span></div>' : ''}
    </div></section>
    <section class="group"><div class="group-list">
      <div class="group-row"><span class="row-text">캘린더</span>
        <span class="cal-dot" data-cal-dot style="--c:${calColor(f.calendar_id)}"></span>
        <select class="select pop-select" name="calendar" aria-label="캘린더">${calendars
          .map((c) => `<option value="${c.id}" ${c.id === f.calendar_id ? 'selected' : ''}>${esc(c.name)}</option>`)
          .join('')}</select></div>
      <div class="group-row"><span class="row-text">색</span>
        <button type="button" class="well" data-color style="--c:${f.color || calColor(f.calendar_id)}" aria-label="일정 색 바꾸기"></button></div>
      <div class="group-row"><span class="row-text">알림</span>${valueButton('data-reminders', remindersText(), '알림')}</div>
    </div></section>
    <section class="group"><div class="group-list">
      <div class="group-row"><input class="row-input" name="url" placeholder="링크" aria-label="링크" value="${esc(f.url)}" maxlength="2000" inputmode="url"></div>
      <div class="group-row tall"><textarea class="row-input" name="notes" placeholder="메모" aria-label="메모" rows="3" maxlength="10000">${esc(f.notes)}</textarea></div>
    </div></section>
    <p class="error-text" data-error hidden></p>`;

  const foot = `${editing ? `<button type="button" class="btn btn-danger" data-delete>${occ.recurring ? '삭제…' : '삭제'}</button>` : ''}
    <span class="spacer"></span><button type="button" class="btn" data-close>취소</button>
    <button type="submit" class="btn btn-primary" data-save form="ev-form">${editing ? '완료' : '추가'}</button>`;
  body.id = 'ev-form';

  const dl = dialog({ title: editing ? '일정 편집' : '새 일정', body: '', foot, instant });
  dl.body.replaceWith(body);
  const form = body;
  const $f = (n) => form.elements[n];

  // 시간 값 채우기
  let spanDays = diffDays(start, end);
  let durMin = Math.max(5, Math.round((end - start) / 60000));
  const fill = () => {
    $f('sd').value = iso(start);
    $f('ed').value = iso(end);
    $f('st').value = `${pad(start.getHours())}:${pad(start.getMinutes())}`;
    $f('et').value = `${pad(end.getHours())}:${pad(end.getMinutes())}`;
    form.querySelectorAll('.pair').forEach((p) => p.classList.toggle('dateonly', allDay));
    form.querySelector('[data-pair="start"] .row-text').textContent = allDay ? '시작일' : '시작';
    form.querySelector('[data-pair="end"] .row-text').textContent = allDay ? '종료일' : '종료';
    $f('st').hidden = allDay;
    $f('et').hidden = allDay;
    syncDates(form);
  };
  dateFields(form);
  fill();

  const readStart = () => {
    const d = parseISO($f('sd').value || iso(start));
    if (!allDay && $f('st').value) {
      const [h, m] = $f('st').value.split(':').map(Number);
      d.setHours(h, m);
    }
    return d;
  };
  const readEnd = () => {
    const d = parseISO($f('ed').value || iso(end));
    if (!allDay && $f('et').value) {
      const [h, m] = $f('et').value.split(':').map(Number);
      d.setHours(h, m);
    }
    return d;
  };

  // 새로 만들 때: '마감'으로 바꾸면 제목·날짜·캘린더·메모를 가지고 마감 편집기로
  if (!editing) {
    kindSwitch(dl, 'event', () => {
      const s0 = timePicked === 'end' ? readEnd() : readStart();
      const at = isNaN(s0) ? start : s0;
      dl.close();
      app.newDeadline(
        {
          title: $f('title').value,
          notes: $f('notes').value,
          calendar_id: f.calendar_id,
          due_date: iso(at),
          due_time: allDay || !timePicked ? defaultDeadlineTime(at) : `${pad(at.getHours())}:${pad(at.getMinutes())}`,
        },
        { instant: true },
      );
    });
  }

  const repeatBox = form.querySelector('[data-repeat]');
  let repCtl = null;
  if (!isOverride) {
    repCtl = repeatControls(repeatBox, rep, () => start);
  }

  const renderReminders = () => setValue(form.querySelector('[data-reminders]'), remindersText());
  on(form, 'click', '[data-reminders]', (_, b) => {
    const all = [...new Set([...(allDay ? ALLDAY_REMINDERS : TIMED_REMINDERS), ...f.reminders])].sort((x, y) => y - x);
    menu(b, all.map((m) => ({
      label: reminderLabel(m, allDay),
      checked: f.reminders.includes(m),
      keep: true,
      act: (sel) => {
        f.reminders = sel ? [...f.reminders, m] : f.reminders.filter((x) => x !== m);
        renderReminders();
      },
    })), { label: '알림', max: 5 });
  });

  form.addEventListener('change', async (e) => {
    const n = e.target.name;
    if (n === 'sd' || n === 'st') {
      if (n === 'st') timePicked = true;
      const ns = readStart();
      if (isNaN(ns)) return;
      start = ns;
      if (allDay) end = addDays(start, spanDays);
      else end = addMinutes(start, durMin);
      await ensureDays(start, start).catch(() => {});
      if (rep.mode === 'custom' && rep.unit === 'weekly' && rep.weekdays.length === 1) rep.weekdays = [start.getDay()];
      fill();
      repCtl?.render();
    } else if (n === 'ed' || n === 'et') {
      if (n === 'et') timePicked = 'end';
      const ne = readEnd();
      if (isNaN(ne)) return;
      if (allDay) {
        end = ne < start ? new Date(start) : ne;
        spanDays = diffDays(start, end);
      } else {
        end = ne <= start ? addMinutes(start, 15) : ne;
        durMin = Math.round((end - start) / 60000);
      }
      fill();
    } else if (n === 'allday') {
      allDay = e.target.checked;
      if (allDay) {
        start.setHours(0, 0, 0, 0);
        end = new Date(end);
        end.setHours(0, 0, 0, 0);
        if (end < start) end = new Date(start);
        spanDays = diffDays(start, end);
        f.reminders = f.reminders.filter((m) => ALLDAY_REMINDERS.includes(m));
      } else {
        start.setHours(9, 0, 0, 0);
        end = addMinutes(start, s.default_duration);
        durMin = s.default_duration;
        f.reminders = s.default_reminder != null ? [s.default_reminder] : [];
      }
      fill();
      renderReminders();
    } else if (n === 'calendar') {
      f.calendar_id = Number(e.target.value);
      form.querySelector('[data-cal-dot]').style.setProperty('--c', calColor(f.calendar_id));
      if (!f.color) form.querySelector('[data-color]').style.setProperty('--c', calColor(f.calendar_id));
    }
  });

  form.querySelector('[data-color]').addEventListener('click', (e) => {
    colorPicker(
      e.currentTarget,
      f.color,
      (c) => {
        f.color = c;
        form.querySelector('[data-color]').style.setProperty('--c', c || calColor(f.calendar_id));
      },
      { allowNone: true, noneLabel: '캘린더 색', noneColor: calColor(f.calendar_id), title: '일정 색' },
    );
  });

  const errEl = form.querySelector('[data-error]');
  const saveBtn = dl.el.querySelector('[data-save]');
  form.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) form.requestSubmit();
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errEl.hidden = true;
    const startV = readStart();
    const endV = readEnd();
    const payload = {
      title: $f('title').value.trim(),
      notes: $f('notes').value,
      location: $f('location').value.trim(),
      url: $f('url').value.trim(),
      all_day: allDay,
      start: allDay ? iso(startV) : `${iso(startV)}T${pad(startV.getHours())}:${pad(startV.getMinutes())}`,
      end: allDay ? iso(endV) : `${iso(endV)}T${pad(endV.getHours())}:${pad(endV.getMinutes())}`,
      calendar_id: f.calendar_id,
      color: f.color,
      rrule: isOverride ? null : ruleFromRepeat(rep, startV),
      reminders: f.reminders,
    };
    let q = '';
    if (editing && occ.recurring) {
      const ruleChanged = !isOverride && ruleKey(startV) !== rule0;
      const scope = await askScope('수정', { allowThis: !ruleChanged });
      if (!scope) return;
      q = scopeQuery(occ, scope);
    }
    saveBtn.disabled = true;
    try {
      if (editing) await put(`/api/events/${occ.id}${q}`, payload);
      else await post('/api/events', payload);
      dl.close();
      app.eventsChanged();
      if (!editing) app.revealDate(startV);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
    } finally {
      saveBtn.disabled = false;
    }
  });

  dl.el.querySelector('[data-delete]')?.addEventListener('click', async () => {
    dl.close();
    await deleteOccurrence(app, occ);
  });

  if (!editing || !compact()) {
    setTimeout(() => {
      const t = $f('title');
      t.focus();
      t.setSelectionRange(t.value.length, t.value.length);
    }, 30);
  }
  return dl;
}

export { PRESETS };
