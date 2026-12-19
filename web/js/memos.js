// 메모: 날짜·일정과 상관없이 늘 보는 글.
// 캘린더 창의 메모 패널에서 쓰고 고치며, 데스크톱 앱에서는 메모를 바탕화면에 스티커처럼 붙여 둘 수 있다.
// 글은 쓰는 대로 잠시 뒤 저장된다 (저장 단추 없음).

import { del, get, post, put } from './api.js';
import { contextMenu, esc, icon, menu, on, toast, toastError } from './ui.js';

/** [값, 이름] — 실제 색은 CSS의 --memo-값 (밝은·어두운 테마) */
export const MEMO_COLORS = [
  ['yellow', '노랑'],
  ['green', '초록'],
  ['blue', '파랑'],
  ['pink', '분홍'],
  ['purple', '보라'],
  ['gray', '회색'],
];

const desktop = typeof window.ipc?.postMessage === 'function';
const ipc = (cmd, extra = {}) => desktop && window.ipc.postMessage(JSON.stringify({ cmd, ...extra }));

/** 메모 목록. body = 화면의 지금 글, saved = 서버에 저장된 글 */
let memos = [];
let loaded = false;
/** 바탕화면에 붙인 메모 (데스크톱 앱이 알려 준다) */
let stuck = new Set();
/** 쓰는 중에 다른 창에서 바뀐 내용이 오면, 글상자에서 나간 뒤 다시 그린다 */
let pendingRender = false;
const timers = new Map();
let appRef = null;
let panelRef = null;

const byId = (id) => memos.find((m) => m.id === id);
const cardId = (el) => Number(el.closest('[data-mid]')?.dataset.mid);
const withSaved = (m) => ({ ...m, saved: m.body });

/** 첫 줄 (목록·검색에 쓰는 제목) */
export function memoTitle(body) {
  const line = String(body || '')
    .split('\n')
    .map((s) => s.trim())
    .find(Boolean);
  return line || '빈 메모';
}

/** '방금 · 5분 전 · 3시간 전 · 어제 · 12.18 · 2025.3.2' */
export function relTime(isoStr, now = new Date()) {
  const t = new Date(isoStr);
  if (Number.isNaN(t.getTime())) return '';
  const s = (now - t) / 1000;
  if (s < 60) return '방금';
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  const d0 = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (t >= d0) return `${Math.floor(s / 3600)}시간 전`;
  if (t >= new Date(d0.getTime() - 86400000)) return '어제';
  return t.getFullYear() === now.getFullYear()
    ? `${t.getMonth() + 1}.${t.getDate()}`
    : `${t.getFullYear()}.${t.getMonth() + 1}.${t.getDate()}`;
}

/** 서버의 메모를 받아 오되, 아직 저장하지 않은 글은 지킨다 */
export async function loadMemos() {
  const list = await get('/api/memos');
  const local = new Map(memos.map((m) => [m.id, m]));
  memos = list.map((m) => {
    const old = local.get(m.id);
    return old && old.body !== old.saved ? { ...m, body: old.body, saved: m.body } : withSaved(m);
  });
  loaded = true;
  return memos;
}

function autosize(ta) {
  ta.style.height = 'auto';
  ta.style.height = `${ta.scrollHeight}px`;
}

function stickLabel(id) {
  return stuck.has(id) ? '바탕화면에서 떼기' : '바탕화면에 붙이기';
}

/** 메모 카드: 카드에서 바로 쓰고, 고친 때 · (바탕화면 압정) · ⋯ 메뉴 */
function cardHTML(m) {
  return `<article class="m-card" data-mid="${m.id}" data-memo="${esc(m.color)}">
    <textarea class="m-text" data-m-text rows="2" maxlength="20000" placeholder="메모" aria-label="메모 내용">${esc(m.body)}</textarea>
    <div class="m-foot">
      <span class="m-time" title="고친 때">${esc(relTime(m.updated_at))}</span>
      <span class="spacer"></span>
      ${
        desktop
          ? `<button type="button" class="m-act m-stick" data-m-stick aria-pressed="${stuck.has(m.id)}" title="${stickLabel(m.id)}" aria-label="${stickLabel(m.id)}"${
              stuck.has(m.id) ? '' : ' hidden'
            }>${icon('tack')}</button>`
          : ''
      }
      <button type="button" class="m-act" data-m-more aria-haspopup="menu" aria-label="메모 메뉴: ${desktop ? '바탕화면에 붙이기, ' : ''}색, 삭제">${icon('more')}</button>
    </div>
  </article>`;
}

const EMPTY = () => `<div class="mp-empty">
    <p class="mp-empty-title">메모 없음</p>
    <p>장보기 목록, 이번 주 목표, 자주 찾는 번호처럼 날짜와 상관없이 늘 볼 것을 적어 두세요.</p>
    ${desktop ? `<p>메모의 ⋯ 메뉴에서 ‘바탕화면에 붙이기’를 고르면 캘린더를 열지 않아도 늘 보입니다.</p>` : ''}
    <button type="button" class="btn" data-m-new>새 메모</button>
  </div>`;

export function renderMemoPanel(panel, { force = false } = {}) {
  panelRef = panel;
  if (panel.hidden) return;
  const active = document.activeElement;
  if (!force && panel.contains(active) && active.matches('[data-m-text]')) {
    pendingRender = true;
    return;
  }
  pendingRender = false;
  const head = `<header class="ih"><h2>메모</h2><span class="ih-tools">
      <button type="button" class="icon-btn prom" data-m-new aria-label="새 메모" title="새 메모">${icon('compose')}</button></span></header>`;
  if (!loaded) {
    panel.innerHTML = `${head}<div class="isc mp-list"><p class="empty">불러오는 중…</p></div>`;
    loadMemos()
      .then(() => renderMemoPanel(panel))
      .catch(toastError);
    return;
  }
  const focusedId = panel.contains(active) && active.matches('[data-m-text]') ? cardId(active) : null;
  const caret = focusedId ? [active.selectionStart, active.selectionEnd] : null;
  const scroll = panel.querySelector('.mp-list')?.scrollTop || 0;
  panel.innerHTML = `${head}<div class="isc mp-list">${memos.length ? memos.map(cardHTML).join('') : EMPTY()}</div>`;
  panel.querySelectorAll('[data-m-text]').forEach(autosize);
  panel.querySelector('.mp-list').scrollTop = scroll;
  if (focusedId) {
    const ta = panel.querySelector(`[data-mid="${focusedId}"] [data-m-text]`);
    if (ta) {
      ta.focus();
      ta.setSelectionRange(...caret);
    }
  }
}

/** 다른 창(바탕화면 메모)에서 바뀌었을 때 */
export async function refreshMemos(panel) {
  if (!loaded) return;
  await loadMemos();
  if (!panel.hidden) renderMemoPanel(panel);
}

/** 데스크톱 앱이 알려 주는 '바탕화면에 붙인 메모' */
export function setStuck(ids) {
  stuck = new Set((ids || []).map(Number));
  panelRef?.querySelectorAll('[data-m-stick]').forEach((b) => {
    const id = cardId(b);
    b.setAttribute('aria-pressed', String(stuck.has(id)));
    b.title = stickLabel(id);
    b.setAttribute('aria-label', stickLabel(id));
    b.hidden = !stuck.has(id);
  });
}

/** 고친 때 글자만 다시 (1분마다) */
export function updateMemoTimes(panel) {
  if (panel.hidden) return;
  panel.querySelectorAll('[data-mid]').forEach((card) => {
    const m = byId(Number(card.dataset.mid));
    const el = card.querySelector('.m-time');
    if (m && el) el.textContent = relTime(m.updated_at);
  });
}

async function save(id) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  const m = byId(id);
  if (!m || m.body === m.saved) return;
  const body = m.body;
  try {
    const r = await put(`/api/memos/${id}`, { body });
    m.saved = body;
    m.updated_at = r.updated_at;
    const t = panelRef?.querySelector(`[data-mid="${id}"] .m-time`);
    if (t) t.textContent = relTime(m.updated_at);
    appRef?.memosChanged();
  } catch (e) {
    toastError(e);
  }
}

/** 쓰는 중인 글을 모두 저장 (패널을 닫을 때) */
export async function flushMemos() {
  await Promise.all([...timers.keys()].map(save));
}

/** 패널을 닫을 때: 저장하고, 아무것도 안 쓴 메모는 지운다 (바탕화면에 붙인 것은 그대로) */
export async function closeMemos() {
  await flushMemos();
  const empty = memos.filter((m) => !m.body.trim() && !m.saved.trim() && !stuck.has(m.id));
  if (!empty.length) return;
  await Promise.all(empty.map((m) => del(`/api/memos/${m.id}`).catch(() => {})));
  memos = memos.filter((m) => !empty.includes(m));
  appRef?.memosChanged();
}

export function focusMemo(panel, id) {
  const ta = panel.querySelector(`[data-mid="${id}"] [data-m-text]`);
  if (!ta) return false;
  const card = ta.closest('.m-card');
  card.scrollIntoView({ block: 'nearest' });
  card.classList.remove('flash');
  void card.offsetWidth;
  card.classList.add('flash');
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
  return true;
}

async function newMemo(panel) {
  // 아무것도 안 쓴 메모가 이미 있으면 그것을
  const empty = memos.find((m) => !m.body.trim() && !stuck.has(m.id));
  if (empty) return focusMemo(panel, empty.id);
  try {
    const m = withSaved(await post('/api/memos', { body: '' }));
    memos.unshift(m);
    renderMemoPanel(panel, { force: true });
    focusMemo(panel, m.id);
    appRef?.memosChanged();
  } catch (e) {
    toastError(e);
  }
}

async function setColor(id, color) {
  const m = byId(id);
  if (!m || color === m.color) return;
  m.color = color;
  panelRef?.querySelector(`[data-mid="${id}"]`)?.setAttribute('data-memo', color);
  try {
    const r = await put(`/api/memos/${id}`, { color });
    m.updated_at = r.updated_at;
    appRef?.memosChanged();
  } catch (e) {
    toastError(e);
  }
}

async function toggleStick(id) {
  await save(id);
  const onNow = !stuck.has(id);
  ipc('note', { id, on: onNow });
  if (onNow) toast('바탕화면에 붙임 · 메모 창을 끌어 옮길 수 있습니다');
}

const MEMO_DOT = (k) => `var(--memo-${k}-dot)`;

/** 메모 ⋯ 메뉴: 바탕화면에 붙이기 · 색 · 메모 삭제 */
function memoMenu(panel, id) {
  const m = byId(id);
  if (!m) return null;
  return [
    desktop ? { label: stickLabel(id), act: () => toggleStick(id) } : null,
    desktop ? '-' : null,
    ...MEMO_COLORS.map(([k, label]) => ({ label, color: MEMO_DOT(k), checked: m.color === k, radio: true, act: () => setColor(id, k) })),
    '-',
    { label: '메모 삭제', danger: true, act: () => removeMemo(panel, id) },
  ];
}

async function removeMemo(panel, id) {
  const m = byId(id);
  if (!m) return;
  clearTimeout(timers.get(id));
  timers.delete(id);
  const wasStuck = stuck.has(id);
  try {
    if (wasStuck) ipc('note', { id, on: false });
    await del(`/api/memos/${id}`);
    memos = memos.filter((x) => x.id !== id);
    renderMemoPanel(panel, { force: true });
    appRef?.memosChanged();
    if (!m.body.trim()) return; // 빈 메모는 조용히
    toast('메모를 삭제함', {
      action: {
        label: '실행 취소',
        fn: async () => {
          try {
            const r = withSaved(await post('/api/memos', { body: m.body, color: m.color }));
            memos.unshift(r);
            renderMemoPanel(panel, { force: true });
            appRef?.memosChanged();
            if (wasStuck) ipc('note', { id: r.id, on: true });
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

export function bindMemoPanel(panel, app) {
  appRef = app;
  panelRef = panel;
  on(panel, 'click', '[data-m-new]', () => newMemo(panel));
  on(panel, 'click', '[data-m-more]', (_, b) => menu(b, memoMenu(panel, cardId(b)), { label: '메모 메뉴' }));
  on(panel, 'click', '[data-m-stick]', (_, b) => toggleStick(cardId(b)));
  contextMenu(panel, '.m-card', (card, e) => (e.target.matches('[data-m-text]') ? null : memoMenu(panel, cardId(card))));
  // 글: 쓰는 대로 잠시 뒤 저장
  panel.addEventListener('input', (e) => {
    if (!e.target.matches('[data-m-text]')) return;
    autosize(e.target);
    const id = cardId(e.target);
    const m = byId(id);
    if (!m) return;
    m.body = e.target.value;
    clearTimeout(timers.get(id));
    timers.set(
      id,
      setTimeout(() => save(id), 700),
    );
  });
  panel.addEventListener('focusout', (e) => {
    if (!e.target.matches('[data-m-text]')) return;
    save(cardId(e.target));
    if (pendingRender) setTimeout(() => !panel.contains(document.activeElement) && renderMemoPanel(panel));
  });
  panel.addEventListener('keydown', (e) => {
    if (!e.target.matches('[data-m-text]')) return;
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
      e.preventDefault();
      e.stopPropagation();
      e.target.blur();
    }
  });
}

/** 위젯·트레이의 '새 메모': 만들어서 바로 바탕화면에 붙인다 */
export async function newStickyMemo(color = 'yellow') {
  const m = await post('/api/memos', { body: '', color });
  ipc('note', { id: m.id, on: true, focus: true });
  return m;
}

/** 검색 결과 등에서 쓰는 메모 하나 (서버) */
export const getMemo = (id) => get(`/api/memos/${id}`);
