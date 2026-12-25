// Haru 바탕화면 메모: 메모 하나를 띄워 두는 작은 창 (데스크톱 앱이 메모마다 연다).
// 쓰는 대로 잠시 뒤 저장하고, 다른 창에서 바뀐 내용은 쓰는 중이 아닐 때 받아 온다.
// 창 이동·크기·닫기는 window.ipc로 데스크톱 앱에 부탁한다.

import { del, get, post, put } from './api.js';
import { MEMO_COLORS } from './memos.js';
import { closePopover, icon, menu, popover } from './ui.js';

const params = new URLSearchParams(location.search);
const id = Number(params.get('id'));
const fresh = params.has('new');
const desktop = typeof window.ipc?.postMessage === 'function';
const ipc = (cmd, extra = {}) => desktop && window.ipc.postMessage(JSON.stringify({ cmd, ...extra }));

const $note = document.getElementById('note');
const $text = document.getElementById('note-text');
const $status = document.getElementById('note-status');

let memo = null;
/** 서버에 저장된 글 (지금 글과 다르면 아직 저장 전) */
let saved = '';
let timer = null;
let saving = null;
let gone = false;

const dirty = () => memo && $text.value !== saved;

function setStatus(msg = '') {
  $status.textContent = msg;
}

/** 다른 창에 알리기 (메모만 바뀜) */
let changedTimer = null;
function changed() {
  clearTimeout(changedTimer);
  changedTimer = setTimeout(() => ipc('changed', { what: 'memos' }), 300);
}

/** 이 메모 창 닫기 (메모는 목록에 남는다) */
function closeWindow() {
  gone = true;
  clearTimeout(changedTimer);
  ipc('changed', { what: 'memos' });
  ipc('note', { id, on: false });
}

async function applyTheme() {
  try {
    const s = await get('/api/settings', { quiet: true });
    document.documentElement.dataset.theme = s.theme || 'system';
  } catch {
    /* 기본(시스템)으로 */
  }
}

async function load({ settings = false } = {}) {
  if (gone) return;
  if (settings) applyTheme();
  let m;
  try {
    m = await get(`/api/memos/${id}`, { quiet: true });
  } catch (e) {
    if (e.status === 404) {
      // 다른 곳에서 지운 메모: 창도 닫는다
      closeWindow();
      return;
    }
    setStatus('불러오지 못했습니다.');
    return;
  }
  setStatus('');
  memo = m;
  $note.dataset.memo = m.color;
  // 쓰는 중(저장 전)이면 내 글을 지킨다
  if (!dirty() && $text.value !== m.body) {
    const atEnd = $text.selectionStart === $text.value.length;
    $text.value = m.body;
    if (atEnd) $text.setSelectionRange(m.body.length, m.body.length);
  }
  if (!dirty()) saved = m.body;
  document.title = `Haru ${m.body.split('\n').find((l) => l.trim())?.trim() || '메모'}`;
}

async function save() {
  clearTimeout(timer);
  timer = null;
  if (!memo || !dirty()) return;
  if (saving) await saving;
  const body = $text.value;
  saving = put(`/api/memos/${id}`, { body }, { quiet: true })
    .then((r) => {
      saved = body;
      memo = r;
      setStatus('');
      changed();
    })
    .catch((e) => {
      if (e.status === 404) return closeWindow();
      setStatus('저장하지 못해 재시도합니다.');
      timer = setTimeout(save, 5000);
    })
    .finally(() => {
      saving = null;
    });
  await saving;
}

function scheduleSave() {
  clearTimeout(timer);
  timer = setTimeout(save, 400);
}

async function setColor(color) {
  if (!memo || memo.color === color) return;
  $note.dataset.memo = color;
  try {
    memo = await put(`/api/memos/${id}`, { color }, { quiet: true });
    changed();
  } catch {
    $note.dataset.memo = memo.color;
    setStatus('색을 바꾸지 못했습니다.');
  }
}

/** + : 같은 색 새 메모를 이 메모 옆에 붙인다 */
async function newNote() {
  try {
    const m = await post('/api/memos', { body: '', color: memo?.color || 'yellow' }, { quiet: true });
    ipc('note', { id: m.id, on: true, focus: true });
    changed();
  } catch {
    setStatus('메모를 만들지 못했습니다.');
  }
}

/** × : 저장하고 바탕화면에서 뗀다. 아무것도 안 쓴 메모는 지운다 */
async function unstick() {
  await save();
  if (memo && !$text.value.trim()) await del(`/api/memos/${id}`, { quiet: true }).catch(() => {});
  closeWindow();
}

async function remove() {
  clearTimeout(timer);
  try {
    await del(`/api/memos/${id}`, { quiet: true });
  } catch (e) {
    if (e.status !== 404) {
      setStatus('삭제하지 못했습니다.');
      return;
    }
  }
  closeWindow();
}

/** ⋯ 메뉴: 색 · 목록에서 열기 · 삭제… */
function showMenu(anchor) {
  const cur = memo?.color;
  menu(anchor, [
    { colors: MEMO_COLORS.map(([k, label]) => ({ label, color: `var(--memo-${k}-dot)`, checked: cur === k, act: () => setColor(k) })) },
    '-',
    {
      label: '목록에서 열기',
      act: async () => {
        await save();
        ipc('open', { path: `#/memo/${id}` });
      },
    },
    { label: '삭제…', danger: true, act: () => askRemove(anchor) },
  ], { label: '메모 메뉴' });
}

/** 지우기 전에 한 번 묻는다 (아무것도 안 썼으면 바로) */
function askRemove(anchor) {
  if (!$text.value.trim()) {
    remove();
    return;
  }
  const pop = popover(
    anchor,
    `<div class="note-confirm"><p><b>이 메모를 삭제하겠습니까?</b><br>삭제하면 되돌릴 수 없습니다.</p>
      <div class="row"><button type="button" class="btn btn-sm" data-no>취소</button>
      <button type="button" class="btn btn-sm btn-destructive" data-yes>삭제</button></div></div>`,
    { label: '메모 삭제', className: 'note-pop', below: true },
  );
  pop.el.querySelector('[data-yes]').addEventListener('click', () => {
    pop.close();
    remove();
  });
  pop.el.querySelector('[data-no]').addEventListener('click', () => pop.close());
  pop.el.querySelector('[data-no]').focus();
}

/** 테두리 없는 창: 위 막대를 끌어 옮기고, 가장자리를 끌어 크기 조절 */
function bindWindowControls() {
  const EDGE = 6;
  const CURSOR = { n: 'ns', s: 'ns', e: 'ew', w: 'ew', ne: 'nesw', sw: 'nesw', nw: 'nwse', se: 'nwse' };
  const edge = (x, y) => {
    const v = y < EDGE ? 'n' : y > innerHeight - EDGE ? 's' : '';
    const h = x < EDGE ? 'w' : x > innerWidth - EDGE ? 'e' : '';
    return v + h;
  };
  let shown = '';
  document.addEventListener('mousemove', (e) => {
    const d = e.buttons ? '' : edge(e.clientX, e.clientY);
    const c = d ? CURSOR[d] : '';
    if (c !== shown) {
      document.documentElement.dataset.resize = c;
      shown = c;
    }
  });
  document.addEventListener(
    'mousedown',
    (e) => {
      if (e.button !== 0) return;
      const d = edge(e.clientX, e.clientY);
      if (d) {
        e.preventDefault();
        e.stopPropagation();
        closePopover();
        ipc('resize', { dir: d });
        return;
      }
      if (e.target.closest('[data-drag]') && !e.target.closest('button')) {
        e.preventDefault();
        closePopover();
        ipc('drag');
      }
    },
    true,
  );
}

function bind() {
  document.querySelector('[data-new]').innerHTML = icon('plus');
  document.querySelector('[data-menu]').innerHTML = icon('more');
  document.querySelector('[data-close]').innerHTML = icon('x');
  document.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.hasAttribute('data-new')) newNote();
    else if (b.hasAttribute('data-menu')) showMenu(b);
    else if (b.hasAttribute('data-close')) unstick();
  });
  $text.addEventListener('input', scheduleSave);
  $text.addEventListener('blur', () => save());
  $text.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      $text.blur();
    }
  });
  if (desktop) bindWindowControls();
  window.addEventListener('focus', () => !dirty() && load());
}

// 데스크톱 앱이 부르는 함수: 다른 창에서 바뀌었을 때 ('memos'면 메모만)
window.haruRefresh = (what) => load({ settings: what !== 'memos' }).catch(() => {});

async function boot() {
  bind();
  if (!id) {
    $note.innerHTML = '<p class="note-off">메모를 찾을 수 없습니다.</p>';
  } else {
    await Promise.all([applyTheme(), load()]);
    if (fresh && !gone) {
      $text.focus();
      $text.setSelectionRange($text.value.length, $text.value.length);
    }
  }
  document.body.classList.add('ready');
  ipc('ready');
}

// 바탕화면에 고정일 때: 누르면 맨 앞으로, 다른 창을 누르면 다시 바탕화면 쪽으로 (데스크톱 앱이 처리)
window.addEventListener('focus', () => ipc('active', { on: true }));
window.addEventListener('blur', () => ipc('active', { on: false }));

boot();
