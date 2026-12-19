// 할 일 패널과 편집기. 시각까지 정한 할 일은 '마감'(n시까지)으로 보여 준다.

import { del, get, post, put } from './api.js';
import { addDays, diffDays, fmtDateShort, fmtTime, iso, parseISO, today, WD } from './dates.js';
import {
  DEADLINE_REMINDERS, DEFAULT_DEADLINE_REMINDERS, dayWord, dueAt, dueKey, isDeadline, leftOf, QUICK_TIMES, reminderText, whenText,
} from './deadline.js';
import { repeatControls, repeatFromRule, ruleFromRepeat } from './editor.js';
import { parseQuick } from './quick.js';
import { convertToRoutine, routineFromRule } from './routines.js';
import { loadTodos, state, todoColor } from './store.js';
import { confirmDialog, contextMenu, dialog, esc, icon, kindSwitch, menu, on, toast, toastError } from './ui.js';

const PRIO = ['', '!', '!!', '!!!'];

/** 남은 시간 표시 (지나면 빨강, 하루 안이면 진하게. 그 밖에는 숨겼다가 시간이 되면 보인다) */
export function leftHTML(t, tag = 'b') {
  const { text, level } = leftOf(dueAt(t));
  return `<${tag} class="left${level ? ` due-${level}` : ''}" data-due="${dueKey(t)}" data-left>${esc(text)}</${tag}>`;
}

function dueLabel(t) {
  if (!t.due_date) return '';
  if (isDeadline(t)) {
    if (t.done) return esc(whenText(t));
    // 지난 날의 마감은 날짜를 빨갛게 (남은 시간은 하루 안일 때만)
    if (t.due_date < iso(today())) return `<span class="late">${esc(whenText(t))}</span>`;
    return `${esc(whenText(t))} ${leftHTML(t)}`;
  }
  const d = parseISO(t.due_date);
  const n = diffDays(today(), d);
  if (n < 0) return `<span class="late">${-n}일 지남</span>`;
  if (n === 0) return '오늘';
  if (n === 1) return '내일';
  if (n < 7) return `${WD[d.getDay()]}요일`;
  return fmtDateShort(d);
}

export function todoRow(t) {
  const c = todoColor(t);
  const meta = [];
  if (t.due_date) meta.push(`<span class="due">${isDeadline(t) ? icon('clock') : ''}${dueLabel(t)}</span>`);
  if (t.repeat_text) meta.push(`<span>${icon('repeat')}${esc(t.repeat_text)}</span>`);
  if (t.checklist.length) meta.push(`<span>${icon('list')}${t.checklist.filter((x) => x.done).length}/${t.checklist.length}</span>`);
  if (t.notes) meta.push(`<span>${icon('note')}메모</span>`);
  return `<div class="todo-row${t.done ? ' done' : ''}" data-todo="${t.id}" role="button" tabindex="0">
    <button class="tick" data-tick="${t.id}" aria-checked="${t.done}" aria-label="${esc(t.title)} ${t.done ? '완료 취소' : '완료'}" ${c ? `style="--c:${c}"` : ''}>${icon('check')}</button>
    <div class="body"><div class="title">${t.priority ? `<span class="prio" aria-label="우선순위 ${['', '낮음', '보통', '높음'][t.priority]}">${PRIO[t.priority]}</span>` : ''}${esc(t.title)}</div>
    ${meta.length ? `<div class="meta">${meta.join('')}</div>` : ''}</div></div>`;
}

function groupTodos(todos) {
  const t0 = iso(today());
  const t1 = iso(addDays(today(), 1));
  const now = new Date();
  const g = { overdue: [], today: [], tomorrow: [], later: [], none: [] };
  for (const t of todos) {
    if (!t.due_date) g.none.push(t);
    else if (t.due_date < t0 || (isDeadline(t) && dueAt(t) < now)) g.overdue.push(t);
    else if (t.due_date === t0) g.today.push(t);
    else if (t.due_date === t1) g.tomorrow.push(t);
    else g.later.push(t);
  }
  return g;
}

let quickDate = 'today';
let showDone = false;
let doneList = [];

const QD = [
  ['today', '오늘'],
  ['tomorrow', '내일'],
  ['week', '다음 주'],
  ['none', '날짜 없음'],
];
const quickDay = (v = quickDate) => (v === 'today' ? today() : v === 'tomorrow' ? addDays(today(), 1) : v === 'week' ? addDays(today(), 7) : null);

/** 할 일 인스펙터 (미리 알림): 묶음 · 동그라미 행 · 목록 끝의 새 항목 행 */
export function renderTodoPanel(panel, app) {
  const g = groupTodos(state.todos);
  // 입력 중이던 새 항목은 다시 그려도 그대로
  const typing = panel.querySelector('.tp-add input');
  const draft = typing?.value || '';
  const hadFocus = typing && document.activeElement === typing;
  const section = (title, list, cls = '') =>
    list.length
      ? `<section class="tp-group"><h3 class="ish${cls ? ` ${cls}` : ''}"><span>${title}</span><small>${list.length}</small></h3>${list.map(todoRow).join('')}</section>`
      : '';
  panel.innerHTML = `
    <header class="ih"><h2>할 일</h2><span class="ih-tools">
      <button type="button" class="icon-btn glass" data-todo-more aria-haspopup="menu" aria-label="할 일 옵션: 완료된 항목 보기, 완료된 항목 지우기">${icon('more')}</button>
      <button type="button" class="icon-btn prom" data-todo-new aria-label="새 할 일">${icon('plus')}</button></span></header>
    <div class="isc">
      ${section('기한 지남', g.overdue, 'overdue')}
      ${section('오늘', g.today)}
      ${section('내일', g.tomorrow)}
      ${section('예정', g.later)}
      ${section('날짜 없음', g.none)}
      ${state.todos.length ? '' : '<p class="empty-note tp-empty">할 일 없음<small>‘보고서 6시까지’처럼 시각에 ‘까지’를 붙이면 마감이 됩니다.</small></p>'}
      <form class="tp-add" autocomplete="off">
        <span class="tick ghost" aria-hidden="true"></span>
        <div class="tp-add-body">
          <input class="row-input" name="title" placeholder="새로운 할 일" maxlength="300" aria-label="새 할 일. ‘6시까지’처럼 쓰면 마감" value="${esc(draft)}">
          <div class="tp-tokens" role="group" aria-label="날짜">
            <span class="tok on" data-preview hidden></span>
            ${QD.map(([v, l]) => `<button type="button" class="tok" data-qd="${v}" aria-pressed="${quickDate === v}">${l}</button>`).join('')}
          </div>
        </div>
      </form>
      ${
        showDone
          ? `<section class="tp-group done-group"><h3 class="ish"><span>완료됨</span><small>${doneList.length}</small></h3>${
              doneList.map(todoRow).join('') || '<p class="hint tp-pad">완료한 항목이 없습니다.</p>'
            }</section>`
          : ''
      }
    </div>`;
  const input = panel.querySelector('.tp-add input');
  updatePreview(panel);
  if (hadFocus) {
    input.focus();
    input.setSelectionRange(draft.length, draft.length);
  }
}

/** 새 항목 행: '5시까지'를 쓰면 '오늘 17:00까지'처럼 무엇이 될지 미리 보인다 */
function updatePreview(panel) {
  const input = panel.querySelector('.tp-add input');
  const prev = panel.querySelector('[data-preview]');
  if (!input || !prev) return;
  const text = input.value.trim();
  const q = text ? parseQuick(text, { base: quickDay() }) : null;
  const show = !!(q && (q.time || q.matched));
  prev.hidden = !show;
  panel.querySelector('.tp-add').classList.toggle('has-text', !!text);
  if (show) prev.innerHTML = `${q.time ? icon('clock') : icon('calendar')}${esc(q.time ? `${dayWord(q.date)} ${q.time}까지` : dayWord(q.date))}`;
  panel.querySelectorAll('[data-qd]').forEach((b) => b.toggleAttribute('data-dim', show));
}

async function deleteTodo(app, t) {
  try {
    await del(`/api/todos/${t.id}`);
    await loadTodos();
    await refreshDoneList();
    app.todosChanged();
    const restore = { ...payloadOf(t) };
    toast(isDeadline(t) ? '마감을 삭제함' : '할 일을 삭제함', {
      action: {
        label: '실행 취소',
        fn: async () => {
          await post('/api/todos', restore).catch(toastError);
          await loadTodos();
          app.todosChanged();
        },
      },
    });
  } catch (err) {
    toastError(err);
  }
}

export function bindTodoPanel(panel, app) {
  panel.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = panel.querySelector('.tp-add input');
    const text = input.value.trim();
    if (!text) return;
    try {
      await quickAdd(text, quickDay());
      input.value = '';
      await loadTodos();
      app.todosChanged();
      panel.querySelector('.tp-add input')?.focus();
    } catch (err) {
      toastError(err);
    }
  });
  panel.addEventListener('input', (e) => {
    if (e.target.closest('.tp-add')) updatePreview(panel);
  });
  on(panel, 'click', '[data-qd]', (_, b) => {
    quickDate = b.dataset.qd;
    panel.querySelectorAll('[data-qd]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    updatePreview(panel);
    panel.querySelector('.tp-add input')?.focus();
  });
  on(panel, 'click', '[data-todo-new]', () => {
    const input = panel.querySelector('.tp-add input');
    input.scrollIntoView({ block: 'nearest' });
    input.focus();
  });
  on(panel, 'click', '[data-todo-more]', (_, b) => {
    menu(b, [
      {
        label: '완료된 항목 보기',
        checked: showDone,
        act: async () => {
          showDone = !showDone;
          if (showDone) doneList = await get('/api/todos?status=done&limit=100').catch(() => []);
          renderTodoPanel(panel, app);
        },
      },
      '-',
      {
        label: '완료된 항목 지우기…',
        act: async () => {
          if (!(await confirmDialog('완료한 할 일을 모두 지울까요?', { title: '완료된 항목 지우기', ok: '지우기', danger: true }))) return;
          await del('/api/todos/done').catch(toastError);
          doneList = [];
          renderTodoPanel(panel, app);
        },
      },
    ], { label: '할 일 옵션' });
  });
  on(panel, 'click', '.todo-row', (e, row) => {
    const tick = e.target.closest('[data-tick]');
    const id = Number(row.dataset.todo);
    if (tick) app.toggleTodo(id);
    else app.editTodo(id);
  });
  on(panel, 'keydown', '.todo-row', (e, row) => {
    if (e.key === 'Enter' && e.target === row) app.editTodo(Number(row.dataset.todo));
  });
  contextMenu(panel, '.todo-row', (row) => {
    const id = Number(row.dataset.todo);
    const t = state.todos.find((x) => x.id === id) || doneList.find((x) => x.id === id);
    if (!t) return null;
    return [
      { label: '편집…', act: () => app.editTodo(id) },
      { label: t.done ? '완료 취소' : '완료', act: () => app.toggleTodo(id) },
      '-',
      { label: '삭제', danger: true, act: () => deleteTodo(app, t) },
    ];
  });
}

/**
 * 빠른 입력으로 할 일 추가. '6시까지'처럼 시각에 '까지'가 붙으면 마감으로.
 * @param {Date|null} day 날짜를 말하지 않았을 때의 날짜 (null = 날짜 없음, 시각만 말하면 오늘)
 */
export async function quickAdd(text, day) {
  const q = parseQuick(text, { base: day });
  const body = { title: q.title, due_date: q.matched ? iso(q.date) : day ? iso(day) : null };
  if (q.time) {
    body.due_time = q.time;
    body.reminders = DEFAULT_DEADLINE_REMINDERS;
  }
  const t = await post('/api/todos', body);
  if (q.time) toast(`마감을 추가함 · ${whenText(t)}`);
  else if (q.matched) toast(`할 일을 추가함 · ${dayWord(q.date)}까지`);
  return t;
}

export async function refreshDoneList() {
  if (showDone) doneList = await get('/api/todos?status=done&limit=100').catch(() => doneList);
}

export async function toggleTodo(app, id) {
  try {
    const r = await post(`/api/todos/${id}/toggle`);
    await loadTodos();
    await refreshDoneList();
    app.todosChanged();
    if (r.advanced) {
      toast(`다음 할 일: ${fmtDateShort(parseISO(r.next))}`);
    } else if (r.todo.done) {
      toast('완료함', {
        action: {
          label: '실행 취소',
          fn: async () => {
            await post(`/api/todos/${id}/toggle`).catch(toastError);
            await loadTodos();
            await refreshDoneList();
            app.todosChanged();
          },
        },
      });
    }
  } catch (e) {
    toastError(e);
  }
}

/**
 * 할 일·마감 편집기. id가 없으면 새 마감 (새로 만들기 창에서 '마감'을 골랐을 때).
 * @param {object} prefill { title, notes, due_date, due_time, calendar_id }
 * @param {object} opts { instant } 일정에서 바꿔 열 때 여는 효과 없이
 */
export async function openTodoEditor(app, id = null, prefill = {}, { instant = false } = {}) {
  let t = id ? state.todos.find((x) => x.id === id) || doneList.find((x) => x.id === id) : null;
  if (id && !t) {
    const all = await get('/api/todos?status=all&limit=5000').catch(() => []);
    t = all.find((x) => x.id === id);
    if (!t) return toastError(new Error('할 일을 찾을 수 없습니다'));
  }
  const creating = !t;
  const f = {
    title: t?.title ?? prefill.title ?? '',
    notes: t?.notes ?? prefill.notes ?? '',
    due_date: t?.due_date ?? prefill.due_date ?? '',
    due_time: t?.due_time ?? prefill.due_time ?? '',
    priority: t?.priority ?? 0,
    calendar_id: t ? t.calendar_id : (prefill.calendar_id ?? null),
    checklist: t ? t.checklist.map((c) => ({ ...c })) : [],
    done: t?.done ?? false,
    reminders: [...(t ? (t.reminders ?? [0]) : (prefill.reminders ?? DEFAULT_DEADLINE_REMINDERS))],
  };
  const startOf = () => (f.due_date ? parseISO(f.due_date) : today());
  const rep = repeatFromRule(t?.rrule ?? null, startOf());

  const form = document.createElement('form');
  form.className = 'dlg-body';
  form.id = 'todo-form';
  form.noValidate = true;
  const calColor = (id) => state.calendars.find((c) => c.id === id)?.color || 'transparent';
  form.innerHTML = `
    <section class="group"><div class="group-list">
      <div class="group-row"><input class="row-input title-input" name="title" placeholder="${creating ? '제목 (예: 보고서 제출)' : '제목'}" aria-label="제목" value="${esc(f.title)}" maxlength="300" autocomplete="off"></div>
      <div class="group-row tall"><textarea class="row-input" name="notes" placeholder="메모" aria-label="메모" rows="2" maxlength="10000">${esc(f.notes)}</textarea></div>
    </div></section>
    <section class="group"><div class="group-list">
      <div class="group-row"><span class="row-text">날짜</span><input class="input pill" type="date" name="due_date" value="${esc(f.due_date)}" aria-label="마감 날짜"></div>
      <div class="group-row"><span class="row-text">시각<small>이 시각까지 끝낼 일</small></span>
        <input class="input pill" type="time" name="due_time" value="${esc(f.due_time)}" step="300" aria-label="마감 시각${creating ? '' : ' (선택)'}"><span class="until">까지</span></div>
      <div class="group-row sub wrap" data-quick-row><span class="chips due-quick" data-quick role="group" aria-label="마감 시각 빠르게 고르기"></span></div>
      <div class="group-row wrap" data-rem-line><span class="row-text">알림</span><span class="chips" data-reminders role="group" aria-label="마감 알림"></span></div>
      <div data-repeat></div>
    </div></section>
    <section class="group"><div class="group-list">
      <div class="group-row"><span class="row-text">우선순위</span><select class="select pop-select" data-prio-select aria-label="우선순위">${['없음', '낮음 (!)', '보통 (!!)', '높음 (!!!)']
        .map((l, i) => `<option value="${i}" ${f.priority === i ? 'selected' : ''}>${l}</option>`)
        .join('')}</select></div>
      <div class="group-row"><span class="row-text">캘린더</span><span class="cal-dot" data-cal-dot style="--c:${calColor(f.calendar_id)}"></span>
        <select class="select pop-select" name="calendar" aria-label="캘린더"><option value="">없음</option>${state.calendars
          .map((c) => `<option value="${c.id}" ${c.id === f.calendar_id ? 'selected' : ''}>${esc(c.name)}</option>`)
          .join('')}</select></div>
    </div></section>
    <section class="group"><h3 class="group-head">체크리스트</h3><div class="group-list">
      <div class="checklist" data-checklist></div>
      <div class="group-row"><span class="tick sm ghost" aria-hidden="true"></span><input class="row-input" data-new-item placeholder="항목 추가 (Enter)" aria-label="체크리스트 항목 추가" maxlength="200"></div>
    </div></section>
    <p class="error-text" data-error hidden></p>`;
  const dl = dialog({
    title: creating ? '새 마감' : t.due_time ? '마감 세부사항' : '할 일 세부사항',
    body: '',
    instant,
    foot: `${t ? `<button type="button" class="btn btn-danger" data-delete>삭제</button>` : ''}${
      t?.rrule && t.due_date && routineFromRule(t.rrule, parseISO(t.due_date))
        ? `<button type="button" class="btn btn-ghost" data-to-routine title="캘린더에서 빼서 루틴 체크리스트로">루틴으로 옮기기…</button>`
        : ''
    }<span class="spacer"></span>
      <button type="button" class="btn" data-close>취소</button><button type="submit" class="btn btn-primary" form="todo-form" data-save>${creating ? '추가' : '완료'}</button>`,
  });
  dl.body.replaceWith(form);
  const $f = (n) => form.elements[n];

  // 새로 만들 때: '일정'으로 바꾸면 제목·시각·캘린더·메모를 가지고 일정 편집기로
  if (creating) {
    kindSwitch(dl, 'deadline', () => {
      const start = $f('due_date').value ? parseISO($f('due_date').value) : today();
      const tm = $f('due_time').value;
      if (tm) start.setHours(...tm.split(':').map(Number), 0, 0);
      else start.setHours(9, 0, 0, 0);
      const cal = $f('calendar').value ? Number($f('calendar').value) : undefined;
      dl.close();
      app.newEvent({ title: $f('title').value, notes: $f('notes').value, calendar_id: cal, start, allDay: false }, { instant: true });
    });
  }

  const repBox = form.querySelector('[data-repeat]');
  let repCtl = null;
  const renderRepeat = () => {
    if (!f.due_date) {
      repBox.innerHTML = '<div class="group-row"><span class="row-text">반복</span><span class="hint">날짜를 정하면 고를 수 있음</span></div>';
      return;
    }
    if (repCtl) repCtl.render();
    else repCtl = repeatControls(repBox, rep, startOf);
  };
  renderRepeat();

  // 시각 빠른 선택과 알림은 날짜·시각이 있을 때만
  const renderDue = () => {
    const quick = form.querySelector('[data-quick]');
    form.querySelector('[data-quick-row]').hidden = !f.due_date;
    quick.innerHTML = QUICK_TIMES.map(
      (v) => `<button type="button" class="chip" data-qt="${v}" aria-pressed="${f.due_time === v}">${esc(fmtTime(v, true))}</button>`,
    ).join('');
    const remLine = form.querySelector('[data-rem-line]');
    remLine.hidden = !(f.due_date && f.due_time);
    const all = [...new Set([...DEADLINE_REMINDERS, ...f.reminders])].sort((a, b) => a - b);
    form.querySelector('[data-reminders]').innerHTML = all
      .map((m) => `<button type="button" class="chip" data-rem="${m}" aria-pressed="${f.reminders.includes(m)}">${esc(reminderText(m))}</button>`)
      .join('');
  };
  renderDue();

  const renderChecklist = () => {
    form.querySelector('[data-checklist]').innerHTML = f.checklist
      .map(
        (c, i) => `<div class="group-row check-item${c.done ? ' done' : ''}">
          <button type="button" class="tick sm" data-ci-tick="${i}" aria-checked="${c.done}" aria-label="완료">${icon('check')}</button>
          <input class="row-input" data-ci="${i}" value="${esc(c.text)}" maxlength="200" aria-label="항목">
          <button type="button" class="icon-btn" data-ci-del="${i}" aria-label="항목 삭제">${icon('x')}</button></div>`,
      )
      .join('');
  };
  renderChecklist();

  form.querySelector('[data-prio-select]').addEventListener('change', (e) => {
    f.priority = Number(e.target.value);
  });
  on(form, 'click', '[data-qt]', (_, b) => {
    f.due_time = b.dataset.qt;
    $f('due_time').value = f.due_time;
    renderDue();
  });
  on(form, 'click', '[data-rem]', (_, b) => {
    const m = Number(b.dataset.rem);
    f.reminders = f.reminders.includes(m) ? f.reminders.filter((x) => x !== m) : [...f.reminders, m];
    if (f.reminders.length > 5) f.reminders.shift();
    renderDue();
  });
  on(form, 'click', '[data-ci-tick]', (_, b) => {
    const c = f.checklist[Number(b.dataset.ciTick)];
    c.done = !c.done;
    renderChecklist();
  });
  on(form, 'click', '[data-ci-del]', (_, b) => {
    f.checklist.splice(Number(b.dataset.ciDel), 1);
    renderChecklist();
  });
  form.addEventListener('input', (e) => {
    if (e.target.dataset.ci !== undefined) f.checklist[Number(e.target.dataset.ci)].text = e.target.value;
  });
  form.querySelector('[data-new-item]').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const v = e.target.value.trim();
    if (!v) return;
    f.checklist.push({ text: v, done: false });
    e.target.value = '';
    renderChecklist();
  });
  form.addEventListener('change', (e) => {
    if (e.target.name === 'due_date') {
      f.due_date = e.target.value;
      if (!f.due_date) rep.mode = 'none';
      renderRepeat();
      renderDue();
    } else if (e.target.name === 'due_time') {
      f.due_time = e.target.value;
      renderDue();
    } else if (e.target.name === 'calendar') {
      form.querySelector('[data-cal-dot]').style.setProperty('--c', calColor(Number(e.target.value)));
    }
  });
  form.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) form.requestSubmit();
  });

  const errEl = form.querySelector('[data-error]');
  const fail = (msg, field) => {
    errEl.textContent = msg;
    errEl.hidden = false;
    if (field) $f(field).focus();
  };
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errEl.hidden = true;
    const due_date = $f('due_date').value || null;
    const due_time = due_date ? $f('due_time').value || null : null;
    if (creating && !due_date) return fail('마감 날짜를 정해 주세요.', 'due_date');
    if (creating && !due_time) return fail('마감 시각을 정해 주세요. 위의 시각 단추로 빠르게 고를 수 있습니다.', 'due_time');
    const payload = {
      title: $f('title').value.trim(),
      notes: $f('notes').value,
      due_date,
      due_time,
      priority: f.priority,
      calendar_id: $f('calendar').value ? Number($f('calendar').value) : null,
      rrule: due_date ? ruleFromRepeat(rep, parseISO(due_date)) : null,
      checklist: f.checklist.filter((c) => c.text.trim()),
      done: f.done,
      reminders: f.reminders,
    };
    try {
      if (t) await put(`/api/todos/${t.id}`, payload);
      else await post('/api/todos', payload);
      dl.close();
      await loadTodos();
      await refreshDoneList();
      app.todosChanged();
      if (creating) toast(`마감을 추가함 · ${whenText({ due_date, due_time })}`);
      if (creating) app.revealDate(parseISO(due_date));
    } catch (err) {
      fail(err.message);
    }
  });
  dl.el.querySelector('[data-to-routine]')?.addEventListener('click', () => {
    dl.close();
    convertToRoutine(app, {
      title: t.title,
      rule: t.rrule,
      start: parseISO(t.due_date),
      color: todoColor(t) || undefined,
      what: '할 일',
      remove: async () => {
        await del(`/api/todos/${t.id}`);
        await loadTodos();
        app.todosChanged();
      },
    });
  });
  dl.el.querySelector('[data-delete]')?.addEventListener('click', async () => {
    dl.close();
    await deleteTodo(app, t);
  });
  if (creating) {
    setTimeout(() => {
      const el = $f('title');
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }, 30);
  }
}

function payloadOf(t) {
  return {
    title: t.title,
    notes: t.notes,
    due_date: t.due_date,
    due_time: t.due_time,
    priority: t.priority,
    calendar_id: t.calendar_id,
    rrule: t.rrule,
    checklist: t.checklist,
    done: t.done,
    reminders: t.reminders,
  };
}
