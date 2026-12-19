// 검색 (일정·할 일·메모)
// 넓은 화면: 툴바 오른쪽 검색 필드 → 필드 아래 결과 팝오버 (macOS 캘린더처럼)
// 좁은 화면: 탭 바의 검색 탭 → 큰 제목 '검색' 화면, 결과는 묶음 목록

import { get } from './api.js';
import { fmtDateShort, fmtTime, iso, parseDT, parseISO, today } from './dates.js';
import { memoTitle, relTime } from './memos.js';
import { eventColor, todoColor } from './store.js';
import { compact, debounce, esc, icon } from './ui.js';

const MEMO_DOT = {
  yellow: 'var(--memo-yellow-dot)',
  green: 'var(--memo-green-dot)',
  blue: 'var(--memo-blue-dot)',
  pink: 'var(--memo-pink-dot)',
  purple: 'var(--memo-purple-dot)',
  gray: 'var(--memo-gray-dot)',
};

/** 찾은 말을 굵게 (나머지는 그대로 이스케이프) */
function mark(text, q) {
  const s = String(text ?? '');
  if (!q) return esc(s);
  const low = s.toLowerCase();
  const ql = q.toLowerCase();
  let out = '';
  let i = 0;
  for (;;) {
    const j = low.indexOf(ql, i);
    if (j < 0) break;
    out += `${esc(s.slice(i, j))}<b>${esc(s.slice(j, j + q.length))}</b>`;
    i = j + q.length;
  }
  return out + esc(s.slice(i));
}

/** 서버 결과 → 화면에 그릴 항목 목록 */
async function query(q) {
  const r = await get(`/api/search?q=${encodeURIComponent(q)}&today=${iso(today())}`);
  const groups = [];
  const events = r.events.map((e) => {
    const date = e.date ? parseISO(e.date) : parseDT(e.start);
    const when = `${fmtDateShort(date)}${e.all_day ? '' : ` ${fmtTime(parseDT(e.start))}`}`;
    const extra = [e.repeat_text, e.location ? mark(e.location, q) : ''].filter(Boolean);
    return {
      kind: 'event',
      marker: `<span class="sr-bar" style="--c:${eventColor(e)}"></span>`,
      title: mark(e.title, q),
      sub: [esc(when), ...extra].join(' · '),
      open: (app) => app.focusEvent(e.id, date),
    };
  });
  const todos = r.todos.map((t) => {
    const when = t.due_date ? `${fmtDateShort(parseISO(t.due_date))}${t.due_time ? ` ${fmtTime(t.due_time)}까지` : ''}` : '날짜 없음';
    const c = todoColor(t);
    return {
      kind: 'todo',
      marker: `<span class="sr-circ${t.done ? ' on' : ''}"${c ? ` style="--c:${c}"` : ''}>${t.done ? icon('check') : ''}</span>`,
      title: mark(t.title, q),
      sub: esc(t.done ? `완료됨 · ${when}` : when),
      done: t.done,
      open: (app) => app.editTodo(t.id),
    };
  });
  const memos = (r.memos || []).map((m) => {
    const line = m.body.split('\n').find((l) => l.toLowerCase().includes(q.toLowerCase()))?.trim();
    const title = memoTitle(m.body);
    return {
      kind: 'memo',
      marker: `<span class="sr-dot" style="--c:${MEMO_DOT[m.color] || MEMO_DOT.yellow}"></span>`,
      title: mark(title, q),
      sub: [esc(relTime(m.updated_at)), line && line !== title ? mark(line, q) : ''].filter(Boolean).join(' · '),
      open: (app) => app.openMemo(m.id),
    };
  });
  if (events.length) groups.push(['일정', events]);
  if (todos.length) groups.push(['할 일·마감', todos]);
  if (memos.length) groups.push(['메모', memos]);
  return groups;
}

const HINT = '일정·할 일의 제목·장소·메모, 그리고 메모 글로 찾습니다.';

// ───────── 넓은 화면: 툴바 검색 필드 ─────────

/** 툴바 검색 필드에 결과 팝오버를 붙인다 */
export function bindSearchField(app, input) {
  const field = input.closest('.search-field');
  let pop = null;
  let items = [];
  let active = 0;
  let lastQ = '';

  const close = () => {
    pop?.remove();
    pop = null;
    items = [];
    document.removeEventListener('pointerdown', onDown, true);
    window.removeEventListener('resize', close);
  };
  const onDown = (e) => {
    if (pop?.contains(e.target) || field.contains(e.target)) return;
    close();
  };
  const place = () => {
    const r = field.getBoundingClientRect();
    const w = Math.min(380, window.innerWidth - 16);
    pop.style.width = `${w}px`;
    pop.style.top = `${r.bottom + 6}px`;
    pop.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w))}px`;
    pop.style.maxHeight = `${Math.max(160, window.innerHeight - r.bottom - 24)}px`;
  };
  const ensure = () => {
    if (pop) return;
    pop = document.createElement('div');
    pop.className = 'popover search-pop';
    pop.setAttribute('role', 'listbox');
    pop.setAttribute('aria-label', '검색 결과');
    pop.id = 'search-results';
    input.setAttribute('aria-controls', pop.id);
    document.body.append(pop);
    place();
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('resize', close);
  };
  const paint = () => {
    pop?.querySelectorAll('.sr-item').forEach((el, i) => {
      const on = i === active;
      el.classList.toggle('hi', on);
      el.setAttribute('aria-selected', String(on));
      if (on) el.scrollIntoView({ block: 'nearest' });
    });
  };
  const run = debounce(async () => {
    const q = input.value.trim();
    lastQ = q;
    if (!q) return close();
    let groups;
    try {
      groups = await query(q);
    } catch (e) {
      ensure();
      pop.innerHTML = `<p class="sr-empty error-text">${esc(e.message)}</p>`;
      return;
    }
    if (input.value.trim() !== q || document.activeElement !== input) return;
    ensure();
    items = groups.flatMap(([, list]) => list);
    active = 0;
    let n = 0;
    pop.innerHTML =
      groups
        .map(
          ([label, list], gi) =>
            `${gi ? '<div class="menu-sep"></div>' : ''}<div class="menu-label">${esc(label)}</div>${list
              .map(
                (it) => `<button type="button" class="sr-item${it.done ? ' done' : ''}" role="option" data-i="${n++}" tabindex="-1">${it.marker}
                  <span class="sr-text"><span class="sr-title">${it.title}</span><span class="sr-sub">${it.sub}</span></span></button>`,
              )
              .join('')}`,
        )
        .join('') || `<p class="sr-empty">‘${esc(q)}’에 대한 결과 없음</p>`;
    place();
    paint();
  }, 160);

  const open = (i) => {
    const it = items[i];
    if (!it) return;
    close();
    input.value = '';
    input.blur();
    it.open(app);
  };

  input.addEventListener('input', run);
  input.addEventListener('focus', () => {
    if (input.value.trim() && input.value.trim() === lastQ) run();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' && items.length) {
      active = Math.min(items.length - 1, active + 1);
      paint();
      e.preventDefault();
    } else if (e.key === 'ArrowUp' && items.length) {
      active = Math.max(0, active - 1);
      paint();
      e.preventDefault();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      open(active);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (input.value) {
        input.value = '';
        close();
      } else input.blur();
    }
  });
  // 결과를 눌러도 입력 칸에서 초점이 빠지지 않게
  document.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.search-pop .sr-item')) e.preventDefault();
  });
  document.addEventListener('click', (e) => {
    const b = e.target.closest('.search-pop .sr-item');
    if (b) open(Number(b.dataset.i));
  });
}

// ───────── 좁은 화면: 검색 탭 (전체 화면) ─────────

export function openSearch(app, { onClose } = {}) {
  const field = document.querySelector('.toolbar [data-search-field] input');
  if (!compact() && field && field.offsetParent) {
    field.focus();
    field.select();
    return;
  }
  const d = document.createElement('dialog');
  d.className = 'dialog search-screen';
  d.setAttribute('aria-label', '검색');
  d.innerHTML = `<div class="ss-bar"><span class="spacer"></span><button type="button" class="icon-btn glass" data-close aria-label="닫기">${icon('x')}</button></div>
    <h1 class="large-title">검색</h1>
    <label class="ss-field">${icon('search')}<input type="search" placeholder="일정, 할 일, 메모" aria-label="일정, 할 일, 메모 검색" autocomplete="off" enterkeyhint="search">
      <button type="button" class="ss-clear" data-clear aria-label="지우기" hidden>${icon('x')}</button></label>
    <div class="ss-results"></div>`;
  document.body.append(d);
  d.addEventListener('close', () => {
    d.remove();
    onClose?.();
  });
  d.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) d.close();
  });
  d.showModal();
  const input = d.querySelector('input');
  const box = d.querySelector('.ss-results');
  const clear = d.querySelector('[data-clear]');
  let items = [];

  const run = debounce(async () => {
    const q = input.value.trim();
    clear.hidden = !input.value;
    if (!q) {
      box.innerHTML = `<p class="ss-hint">${HINT}</p>`;
      items = [];
      return;
    }
    let groups;
    try {
      groups = await query(q);
    } catch (e) {
      box.innerHTML = `<p class="ss-hint error-text">${esc(e.message)}</p>`;
      return;
    }
    if (input.value.trim() !== q) return;
    items = groups.flatMap(([, list]) => list);
    let n = 0;
    box.innerHTML =
      groups
        .map(
          ([label, list]) => `<section class="group"><h3 class="group-head">${esc(label)}</h3><div class="group-list">${list
            .map(
              (it) => `<button type="button" class="group-row sr-row${it.done ? ' done' : ''}" data-i="${n++}">${it.marker}
                <span class="row-text"><span class="sr-title">${it.title}</span><small>${it.sub}</small></span></button>`,
            )
            .join('')}</div></section>`,
        )
        .join('') || `<p class="ss-hint">‘${esc(q)}’에 대한 결과 없음</p>`;
  }, 180);

  input.addEventListener('input', run);
  clear.addEventListener('click', () => {
    input.value = '';
    run();
    input.focus();
  });
  box.addEventListener('click', (e) => {
    const row = e.target.closest('[data-i]');
    if (!row) return;
    const it = items[Number(row.dataset.i)];
    d.close();
    it?.open(app);
  });
  run();
  input.focus();
}
