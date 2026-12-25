// 화면 공용 도구: 아이콘, 팝오버, 대화상자, 알림(토스트), 색 선택

import { fmtTime, parseISO, today, WD } from './dates.js';

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** 이벤트 위임 */
export function on(root, type, selector, fn, opts) {
  root.addEventListener(
    type,
    (e) => {
      const t = e.target.closest(selector);
      if (t && root.contains(t)) fn(e, t);
    },
    opts,
  );
}

const ICONS = {
  chevL: '<path d="M15 18l-6-6 6-6"/>',
  chevR: '<path d="M9 18l6-6-6-6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
  sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  menu: '<path d="M4 6.5h16M4 12h16M4 17.5h16"/>',
  x: '<path d="M18 6L6 18M6 6l12 12"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7"/>',
  todo: '<rect x="4" y="4" width="16" height="16" rx="4.5"/><path d="M8.5 12l2.5 2.5 4.5-5"/>',
  grip: '<path d="M9 6.5h.01M15 6.5h.01M9 12h.01M15 12h.01M9 17.5h.01M15 17.5h.01"/>',
  routine: '<path d="M3.8 6.6l1.7 1.7 3-3.3"/><path d="M3.8 12.6l1.7 1.7 3-3.3"/><path d="M3.8 18.6l1.7 1.7 3-3.3"/><path d="M12 7h8.2M12 13h8.2M12 19h8.2"/>',
  repeat: '<path d="M17 2.5l3 3-3 3"/><path d="M4 11.5V10a4.5 4.5 0 014.5-4.5H20"/><path d="M7 21.5l-3-3 3-3"/><path d="M20 12.5V14a4.5 4.5 0 01-4.5 4.5H4"/>',
  pin: '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0113 0C18.5 15.4 12 21 12 21z"/><circle cx="12" cy="10" r="2.3"/>',
  link: '<path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1"/>',
  bell: '<path d="M6 16v-5a6 6 0 1112 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 004 0"/>',
  trash: '<path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13"/>',
  copy: '<rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2.5"/><path d="M15.5 8.5V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7.5a2 2 0 002 2h2.5"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  eyeOff:
    '<path d="M3 3l18 18"/><path d="M10.6 5.6c.5-.1.9-.1 1.4-.1 6 0 9.5 6.5 9.5 6.5a17 17 0 01-3.2 4M6.6 6.6C4 8.3 2.5 12 2.5 12S6 18.5 12 18.5c1.6 0 3-.4 4.3-1"/><path d="M9.9 9.9a2.8 2.8 0 004 4"/>',
  note: '<path d="M6 3.5h12v17H6z"/><path d="M9 8.5h6M9 12h6M9 15.5h3.5"/>',
  sticky: '<path d="M5 4.5h14v9.2L13.2 19.5H5z"/><path d="M13 19.5v-6h6"/><path d="M8.5 8.8h7M8.5 12h3.5"/>',
  tack: '<path d="M9.5 3.5h5l-.8 5.2 3.3 3.3v2H7v-2l3.3-3.3z"/><path d="M12 14v6.5"/>',
  logout: '<path d="M15 4h3a2 2 0 012 2v12a2 2 0 01-2 2h-3"/><path d="M10 16l-4-4 4-4M6 12h10"/>',
  sidebar: '<rect x="3" y="4.5" width="18" height="15" rx="3"/><path d="M9.5 4.5v15M5.6 8.5h1.6M5.6 11.5h1.6"/>',
  compose: '<path d="M11 4.5H7a2.5 2.5 0 00-2.5 2.5v10A2.5 2.5 0 007 19.5h10a2.5 2.5 0 002.5-2.5v-4"/><path d="M17.6 3.9a1.9 1.9 0 012.7 2.7L12.5 14.4 9 15l.6-3.5z"/>',
  keyboard: '<rect x="2.5" y="6" width="19" height="12" rx="2.5"/><path d="M6 9.5h.01M9 9.5h.01M12 9.5h.01M15 9.5h.01M18 9.5h.01M6 12.5h.01M18 12.5h.01M9 12.5h6M7.5 15.3h9"/>',
  person: '<circle cx="12" cy="8.5" r="3.8"/><path d="M4.5 20.5c.8-3.8 3.8-6 7.5-6s6.7 2.2 7.5 6"/>',
  chevUD: '<path d="M8 9.5l4-4 4 4M8 14.5l4 4 4-4"/>',
  chevD: '<path d="M6 9l6 6 6-6"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.6 3.5 5.4 3.5 8.5s-1.1 5.9-3.5 8.5c-2.4-2.6-3.5-5.4-3.5-8.5s1.1-5.9 3.5-8.5z"/>',
  sun: '<circle cx="12" cy="12" r="3.8"/><path d="M12 2.8v2.1M12 19.1v2.1M2.8 12h2.1M19.1 12h2.1M5.5 5.5l1.5 1.5M17 17l1.5 1.5M5.5 18.5L7 17M17 7l1.5-1.5"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8.5 10.5V8a3.5 3.5 0 017 0v2.5"/>',
  archive: '<rect x="3.5" y="4.5" width="17" height="4.5" rx="1.5"/><path d="M5 9v9.5A1.5 1.5 0 006.5 20h11a1.5 1.5 0 001.5-1.5V9M10 13h4"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5M12 7.8h.01"/>',
  database: '<ellipse cx="12" cy="6" rx="7.5" ry="2.8"/><path d="M4.5 6v12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8V6M4.5 12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8"/>',
  circle: '<circle cx="12" cy="12" r="8.5"/>',
  gear: '<circle cx="12" cy="12" r="3.1"/><path d="M19.4 13.6a7.6 7.6 0 000-3.2l2-1.5-2-3.4-2.3 1a7.6 7.6 0 00-2.8-1.6L14 2.5h-4l-.3 2.4a7.6 7.6 0 00-2.8 1.6l-2.3-1-2 3.4 2 1.5a7.6 7.6 0 000 3.2l-2 1.5 2 3.4 2.3-1a7.6 7.6 0 002.8 1.6l.3 2.4h4l.3-2.4a7.6 7.6 0 002.8-1.6l2.3 1 2-3.4z"/>',
  more: '<circle cx="5.5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="18.5" cy="12" r="1.2"/>',
  download: '<path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/>',
  upload: '<path d="M12 16V5M7 9.5l5-5 5 5M5 20h14"/>',
  moon: '<path d="M19.5 14.5A7.5 7.5 0 119.5 4.5a6 6 0 0010 10z"/>',
  flag: '<path d="M5.5 21V4M5.5 4h11l-2 4 2 4h-11"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r=".9"/><circle cx="4.5" cy="12" r=".9"/><circle cx="4.5" cy="18" r=".9"/>',
  palette: '<path d="M12 3.5a8.5 8.5 0 100 17c1.2 0 1.7-.8 1.4-1.8-.4-1.2.4-2.2 1.6-2.2h2A3.5 3.5 0 0020.5 13 8.9 8.9 0 0012 3.5z"/><circle cx="7.8" cy="11" r="1"/><circle cx="10.5" cy="7.5" r="1"/><circle cx="15" cy="7.8" r="1"/>',
};

export function icon(name, cls = '') {
  return `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}

/** 앱 표시: 한국·일본 두 원과 겹치는 부분 (사용자 색을 따라감) */
export function brandMark() {
  return `<svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="15" fill="var(--ink)"/>
  <circle cx="25.5" cy="32" r="13" fill="var(--kr)"/><circle cx="38.5" cy="32" r="13" fill="var(--jp)"/>
  <path d="M32 20.7A13 13 0 0132 43.3 13 13 0 0132 20.7z" fill="var(--both)"/></svg>`;
}

// ───────── 팝오버 ─────────

let currentPop = null;

export function closePopover() {
  if (currentPop) currentPop.close();
}

/** 요소 · 사각형(DOMRect) · 점({x, y}) → 사각형 */
function rectOf(anchor) {
  if (anchor instanceof Element) return anchor.getBoundingClientRect();
  if (anchor && anchor.left != null) return anchor;
  return { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y, width: 0, height: 0 };
}

function place(el, anchor, below = false) {
  const m = 8;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const r = rectOf(anchor);
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  let left;
  let top;
  if (below) {
    // 메뉴: 단추 아래(또는 누른 자리)에서 내려온다
    left = r.width ? r.left : r.left + 2;
    top = r.bottom + (r.height ? 4 : 2);
    if (top + h > vh - m) top = Math.max(m, r.top - h - 4);
    if (left + w > vw - m) left = r.width ? r.right - w : r.left - w - 2;
    el.style.transformOrigin = `${top < r.top ? 'bottom' : 'top'} ${left < r.left ? 'right' : 'left'}`;
  } else if (vw < 560) {
    left = (vw - w) / 2;
    top = r.bottom + m;
    if (top + h > vh - m) top = r.top - h - m;
  } else {
    left = r.right + m;
    top = r.top;
    if (left + w > vw - m) left = r.left - w - m;
    if (left < m) {
      left = r.left + r.width / 2 - w / 2;
      top = r.bottom + m;
      if (top + h > vh - m) top = r.top - h - m;
    }
  }
  left = Math.max(m, Math.min(vw - w - m, left));
  top = Math.max(m, Math.min(vh - h - m, top));
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
}

export function popover(anchor, content, { onClose, className = '', label = '', below = false, nested = false } = {}) {
  // nested: 열린 팝오버 위에 겹쳐 띄우는 메뉴 (아래 팝오버는 그대로)
  if (!nested) {
    // 앵커가 지금 열린 팝오버 안에 있으면 닫기 전에 자리를 재어 둔다
    if (anchor instanceof Element && currentPop?.el.contains(anchor)) anchor = anchor.getBoundingClientRect();
    closePopover();
  }
  const el = document.createElement('div');
  el.className = `popover ${className}`;
  el.setAttribute('role', 'dialog');
  if (label) el.setAttribute('aria-label', label);
  if (typeof content === 'string') el.innerHTML = content;
  else el.append(content);
  // 열린 대화상자 안에서 띄우면 그 대화상자 안에 넣는다 (대화상자 밖은 누를 수 없으므로)
  const host = anchor instanceof Element ? anchor.closest('dialog[open]') : document.querySelector('dialog[open]:not(.search-screen)');
  (host || document.body).append(el);
  place(el, anchor, below);
  const onDown = (e) => {
    if (el.contains(e.target)) return;
    const dlg = e.target.closest('dialog');
    if (dlg && dlg !== host) return;
    if (e.target.closest('.popover')) return;
    close();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      if (child && !child.closed) return; // 위에 뜬 메뉴부터 닫는다
      e.stopPropagation();
      if (host) e.preventDefault(); // 팝오버만 닫고 대화상자는 그대로
      close();
    }
  };
  const onResize = () => close();
  setTimeout(() => document.addEventListener('pointerdown', onDown, true), 0);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', onResize);
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    document.removeEventListener('pointerdown', onDown, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', onResize);
    const inside = el.contains(document.activeElement);
    el.remove();
    if (inside && anchor instanceof Element) anchor.focus({ preventScroll: true }); // 연 단추로 초점을 돌려준다
    if (currentPop === api) currentPop = null;
    if (!nested) child?.close();
    onClose?.();
  }
  let child = null;
  const api = {
    el,
    close,
    reposition: () => place(el, anchor, below),
    get closed() {
      return closed;
    },
    set child(c) {
      child = c;
    },
  };
  if (nested && currentPop) currentPop.child = api;
  else currentPop = api;
  return api;
}

// ───────── 메뉴 (오른쪽 클릭 · ⋯ 단추) ─────────

/**
 * Apple 메뉴. items: { label, act, checked?, color?, kbd?, danger?, disabled?, role? } 또는 '-'(구분선)
 * - { colors: [{ label, color, checked, act }] }: 색 동그라미를 한 줄로
 * - keep: 눌러도 메뉴가 닫히지 않고 체크만 바뀐다 (여러 개 고르기). act(고름)
 * anchor: 요소(⋯ 단추) 또는 {x, y}(오른쪽 클릭 자리). max: keep 항목을 이만큼 고르면 나머지는 흐려진다
 */
export function menu(anchor, items, { label = '', max = 0 } = {}) {
  const list = items.filter(Boolean);
  const html = list
    .map((it, i) => {
      if (it === '-') return '<div class="menu-sep" role="separator"></div>';
      if (it.colors) {
        return `<div class="menu-colors" role="group" aria-label="색">${it.colors
          .map(
            (c, j) => `<button type="button" class="menu-color" role="menuitemradio" aria-checked="${!!c.checked}" data-i="${i}" data-j="${j}"
              style="--c:${esc(c.color)}" aria-label="${esc(c.label)}" title="${esc(c.label)}"></button>`,
          )
          .join('')}</div>`;
      }
      const role = it.role || (it.checked == null ? 'menuitem' : it.radio ? 'menuitemradio' : 'menuitemcheckbox');
      const mark = it.checked ? icon('check') : '';
      const dot = it.color ? `<i class="menu-dot" style="--c:${esc(it.color)}"></i>` : '';
      return `<button type="button" class="menu-item${it.danger ? ' danger' : ''}" role="${role}" data-i="${i}"${it.checked != null ? ` aria-checked="${!!it.checked}"` : ''}${
        it.disabled ? ' disabled' : ''}><span class="menu-ck">${mark}</span>${dot}<span class="menu-label">${esc(it.label)}</span>${
        it.kbd ? `<span class="menu-kbd">${esc(it.kbd)}</span>` : ''}</button>`;
    })
    .join('')
    .replace(/^(<div class="menu-sep"[^>]*><\/div>)+|(<div class="menu-sep"[^>]*><\/div>)+$/g, '');
  const nested = anchor instanceof Element && !!currentPop?.el.contains(anchor);
  const pop = popover(anchor, `<div class="menu" role="menu"${label ? ` aria-label="${esc(label)}"` : ''}>${html}</div>`, {
    className: 'menu-pop',
    label,
    below: true,
    nested,
  });
  const limit = () => {
    const full = max > 0 && list.filter((it) => it.checked).length >= max;
    pop.el.querySelectorAll('.menu-item').forEach((b) => {
      const it = list[Number(b.dataset.i)];
      if (it.keep) b.disabled = full && !it.checked;
    });
  };
  limit();
  on(pop.el, 'click', '.menu-item', (_, b) => {
    const it = list[Number(b.dataset.i)];
    if (it?.keep) {
      it.checked = !it.checked;
      b.setAttribute('aria-checked', String(it.checked));
      b.querySelector('.menu-ck').innerHTML = it.checked ? icon('check') : '';
      it.act?.(it.checked);
      limit();
      return;
    }
    pop.close();
    it?.act?.();
  });
  on(pop.el, 'click', '.menu-color', (_, b) => {
    pop.close();
    list[Number(b.dataset.i)].colors[Number(b.dataset.j)].act();
  });
  // 위·아래 화살표는 줄 사이를, 왼쪽·오른쪽은 색 줄 안에서 옮긴다 (색 줄은 고른 색부터)
  const rows = () => [...pop.el.querySelectorAll('.menu-item:not([disabled]), .menu-colors')];
  const enter = (row) => (row?.querySelector('[aria-checked=true].menu-color') || row?.querySelector('.menu-color') || row)?.focus({ preventScroll: true });
  pop.el.addEventListener('keydown', (e) => {
    const cur = document.activeElement;
    const move = (all, i, d) => all[(i + d + all.length) % all.length];
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const all = rows();
      const i = all.findIndex((x) => x.contains(cur));
      enter(move(all, i < 0 && e.key === 'ArrowUp' ? 0 : i, e.key === 'ArrowDown' ? 1 : -1));
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && cur?.matches('.menu-color')) {
      e.preventDefault();
      const all = [...cur.parentElement.children];
      move(all, all.indexOf(cur), e.key === 'ArrowRight' ? 1 : -1).focus();
    }
  });
  enter(rows()[0]);
  return pop;
}

/** 오른쪽 클릭(또는 메뉴 키·길게 누르기)에 메뉴를 띄운다. items(el, e) → 메뉴 항목 */
export function contextMenu(root, selector, items) {
  root.addEventListener('contextmenu', (e) => {
    const el = e.target.closest(selector);
    if (!el || !root.contains(el)) return;
    const list = items(el, e);
    if (!list) return;
    e.preventDefault();
    const r = el.getBoundingClientRect();
    const at = e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : { x: r.left + 12, y: r.bottom };
    menu(at, list);
  });
}

// ───────── 대화상자 ─────────

/** 좁은 화면(휴대폰)인지 — 시트의 단추 자리가 달라진다 */
export const compact = () => window.matchMedia('(max-width: 743px)').matches;

/**
 * 시트(대화상자). foot의 단추는 Apple 자리로 옮긴다:
 * - 넓은 화면: 아래쪽. 취소·주된 단추는 오른쪽 끝(주된 단추가 맨 오른쪽), 삭제 같은 나머지는 왼쪽
 * - 좁은 화면: 위 막대. 왼쪽 ✕(취소), 가운데 제목, 오른쪽 ✓(주된 단추). 나머지는 내용 맨 아래 줄로
 * foot이 없으면 넓은 화면은 오른쪽 아래 '완료', 좁은 화면은 위 막대 오른쪽 ✓로 닫는다.
 */
export function dialog({ title, body = '', foot = '', className = '', onClose, dismissible = true, instant = false }) {
  closePopover();
  const d = document.createElement('dialog');
  d.className = `dialog ${className}${instant ? ' no-anim' : ''}`;
  d.innerHTML = `<div class="dlg-head"><span class="dlg-lead"></span><h2></h2><span class="dlg-trail"></span></div>
    <div class="dlg-body"></div><div class="dlg-foot"></div>`;
  d.querySelector('h2').textContent = title;
  d.setAttribute('aria-label', title);
  const bodyEl = d.querySelector('.dlg-body');
  const footEl = d.querySelector('.dlg-foot');
  if (typeof body === 'string') bodyEl.innerHTML = body;
  else bodyEl.append(body);
  if (!foot) footEl.innerHTML = '<span class="spacer"></span><button type="button" class="btn btn-primary" data-close data-done>완료</button>';
  else if (typeof foot === 'string') footEl.innerHTML = foot;
  else footEl.append(foot);
  arrangeSheet(d);
  document.body.append(d);
  d.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) d.close();
    else if (dismissible && e.target === d) d.close();
  });
  if (!dismissible) d.addEventListener('cancel', (e) => e.preventDefault());
  d.addEventListener('close', () => {
    d.remove();
    onClose?.(d.returnValue);
  });
  d.tabIndex = -1;
  d.showModal();
  d.focus({ preventScroll: true });
  return { el: d, body: bodyEl, foot: d.querySelector('.dlg-foot'), close: (v = '') => d.close(v) };
}

/** 시트 단추를 화면 너비에 맞는 Apple 자리로 (foot을 나중에 다시 채웠을 때도 부른다) */
export function arrangeSheet(d) {
  const footEl = d.querySelector('.dlg-foot');
  if (!footEl) return;
  const lead = d.querySelector('.dlg-lead');
  const trail = d.querySelector('.dlg-trail');
  // 위 막대에 옮겨 두었던 단추는 다시 아래로 (다시 배치할 때)
  for (const b of [...lead.children, ...trail.children]) {
    if (b.dataset.label) b.textContent = b.dataset.label;
    footEl.append(b);
  }
  const buttons = [...footEl.querySelectorAll('button')];
  const cancel = buttons.find((b) => b.hasAttribute('data-close') && !b.classList.contains('btn-primary'));
  const primary = buttons.filter((b) => b.classList.contains('btn-primary') || b.classList.contains('btn-destructive')).at(-1);
  const others = buttons.filter((b) => b !== cancel && b !== primary);
  if (compact() && !d.classList.contains('alert')) {
    d.classList.add('sheet-compact');
    const toIcon = (b, name, cls) => {
      if (!b) return;
      b.dataset.label = b.textContent.trim();
      b.setAttribute('aria-label', b.dataset.label);
      b.title = b.dataset.label;
      b.innerHTML = icon(name);
      b.classList.add('sheet-btn', cls);
    };
    toIcon(cancel, 'x', 'sheet-cancel');
    // 위험한 동작(삭제)은 기호 대신 빨간 글자 단추로 둔다
    if (primary?.classList.contains('btn-destructive')) primary.classList.add('sheet-btn', 'sheet-danger');
    else toIcon(primary, 'check', 'sheet-done');
    if (cancel) lead.append(cancel);
    if (primary) trail.append(primary);
    others.forEach((b) => b.classList.add('sheet-row'));
    footEl.hidden = !others.length;
  } else {
    d.classList.remove('sheet-compact');
    footEl.hidden = false;
    // 왼쪽: 나머지(삭제 등) · 오른쪽: 취소, 주된 단추 (주된 단추가 맨 끝)
    const left = others.filter((b) => !b.hasAttribute('data-close'));
    footEl.replaceChildren(...left, Object.assign(document.createElement('span'), { className: 'spacer' }), ...others.filter((b) => b.hasAttribute('data-close')), ...[cancel, primary].filter(Boolean));
  }
}

/**
 * 새로 만들 때 대화 상자 제목 자리에 '일정 | 마감' 전환을 둔다.
 * 다른 쪽을 누르면 onPick('event' | 'deadline')
 */
export function kindSwitch(dl, current, onPick) {
  const kinds = [
    ['event', 'calendar', '일정'],
    ['deadline', 'flag', '마감'],
  ];
  const h2 = dl.el.querySelector('.dlg-head h2');
  h2.innerHTML = `<span class="segmented kind-switch" role="group" aria-label="만들 항목">${kinds
    .map(([k, , label]) => `<button type="button" data-kind="${k}" aria-pressed="${k === current}">${label}</button>`)
    .join('')}</span>`;
  dl.el.setAttribute('aria-label', current === 'event' ? '새 일정' : '새 마감');
  h2.addEventListener('click', (e) => {
    const b = e.target.closest('[data-kind]');
    if (b && b.dataset.kind !== current) onPick(b.dataset.kind);
  });
}

export function confirmDialog(message, { title = '확인', ok = '확인', danger = false } = {}) {
  return new Promise((resolve) => {
    let result = false;
    const dl = dialog({
      title,
      className: 'small alert',
      body: message ? `<p>${esc(message)}</p>` : '',
      foot: `<span class="spacer"></span><button class="btn" data-close>취소</button>
             <button class="btn ${danger ? 'btn-destructive' : 'btn-primary'}" data-ok>${esc(ok)}</button>`,
      onClose: () => resolve(result),
    });
    dl.el.querySelector('[data-ok]').addEventListener('click', () => {
      result = true;
      dl.close();
    });
    // 위험한 동작은 기본 단추가 아니다 (Enter로 바로 지우지 않게 취소에 초점)
    (danger ? dl.el.querySelector('[data-close]') : dl.el.querySelector('[data-ok]'))?.focus();
  });
}

/** 선택지 중 하나 고르기 → 값 또는 null (Apple 확인 시트: 묶음 목록의 체크 표시 행) */
export function choose(title, options, { danger = false, message = '' } = {}) {
  return new Promise((resolve) => {
    let result = null;
    const dl = dialog({
      title,
      className: 'small alert choices',
      body: `${message ? `<p>${esc(message)}</p>` : ''}<div class="choice-list">${options
        .map((o, i) => `<button type="button" class="btn${danger ? ' btn-danger' : ''}" data-i="${i}">${esc(o.label)}</button>`)
        .join('')}</div>`,
      foot: '<button type="button" class="btn" data-close>취소</button>',
      onClose: () => resolve(result),
    });
    on(dl.el, 'click', '[data-i]', (_, b) => {
      result = options[Number(b.dataset.i)].value;
      dl.close();
    });
  });
}

// ───────── 토스트 ─────────

let toastRoot = null;
export function toast(message, { action, duration = 4200 } = {}) {
  if (!toastRoot) {
    toastRoot = document.createElement('div');
    toastRoot.className = 'toasts';
    toastRoot.setAttribute('role', 'status');
    toastRoot.setAttribute('aria-live', 'polite');
    document.body.append(toastRoot);
  }
  const t = document.createElement('div');
  t.className = 'toast';
  t.innerHTML = `<span>${esc(message)}</span>`;
  if (action) {
    const b = document.createElement('button');
    b.textContent = action.label;
    b.addEventListener('click', () => {
      action.fn();
      t.remove();
    });
    t.append(b);
  }
  toastRoot.append(t);
  setTimeout(() => t.remove(), duration);
}

export function toastError(err) {
  toast(err?.message || String(err), { duration: 6000 });
}

// ───────── 색 선택 ─────────

/** Apple 시스템 색 (빨강·주황·노랑·초록·민트·청록·하늘·파랑·남색·보라·분홍·갈색) */
export const PRESETS = [
  '#FF383C', '#FF8D28', '#FFCC00', '#34C759', '#00C8B3', '#00C3D0',
  '#00C0E8', '#0088FF', '#6155F5', '#CB30E0', '#FF2D55', '#AC7F5E',
];
export const PRESET_NAMES = ['빨강', '주황', '노랑', '초록', '민트', '청록', '하늘', '파랑', '남색', '보라', '분홍', '갈색'];

export function colorPicker(anchor, current, onPick, { allowNone = false, noneLabel = '기본 색', noneColor = '', title = '색' } = {}) {
  const cur = (current || '').toUpperCase();
  const known = PRESETS.includes(cur);
  const el = document.createElement('div');
  el.className = 'picker';
  el.innerHTML = `<div class="picker-grid">
      ${PRESETS.map((c, i) => `<button type="button" class="color-dot" style="--c:${c}" data-c="${c}" aria-label="${PRESET_NAMES[i]}" title="${PRESET_NAMES[i]}" aria-pressed="${c === cur}">${c === cur ? icon('check') : ''}</button>`).join('')}
    </div>
    ${allowNone ? `<button type="button" class="picker-row" data-c="" aria-pressed="${!cur}"><i class="cal-dot" style="--c:${esc(noneColor)}"></i><span>${esc(noneLabel)}</span>${cur ? '' : icon('check')}</button>` : ''}
    <label class="picker-row"><input type="color" value="${cur || '#0088FF'}" aria-label="사용자 지정 색"><span>사용자 지정</span>${cur && !known ? icon('check') : ''}</label>`;
  const pop = popover(anchor, el, { label: title });
  const done = (c) => {
    onPick(c);
    pop.close();
  };
  on(el, 'click', '[data-c]', (_, b) => done(b.dataset.c || null));
  el.querySelector('input[type=color]').addEventListener('change', (e) => done(e.target.value.toUpperCase()));
  return pop;
}

export function debounce(fn, ms) {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
}

export function isTyping(e) {
  const t = e.target;
  return t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
}

export function download(filename, blobOrText, type = 'application/octet-stream') {
  const blob = blobOrText instanceof Blob ? blobOrText : new Blob([blobOrText], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.append(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
}

// ───────── 값 칸 ─────────

/** 날짜·시각 입력란: 평소에는 앱의 표기로 보이고, 고칠 때만 원래 입력란이 나온다 */
export function dateFields(root) {
  root.querySelectorAll('input[type=date].pill, input[type=time].pill').forEach((input) => {
    if (input.parentElement.classList.contains('dt')) return;
    const box = document.createElement('span');
    box.className = `dt dt-${input.type}`;
    input.before(box);
    box.append(Object.assign(document.createElement('span'), { className: 'dt-t' }), input);
    box.querySelector('.dt-t').setAttribute('aria-hidden', 'true');
    if (input.type === 'date') input.max = '9999-12-31'; // 연도 네 자리를 다 쓰면 달로 넘어간다
    // 숫자를 쓰는 동안에는 덜 쓴 값이 들어온다 (연도 0002, 0020, 달 0은 빈 값). 다 쓸 때까지 바뀐 것으로 알리지 않는다
    let full = '';
    let typing = false;
    const writing = () => typing && (!input.value || (input.type === 'date' && input.value < '1000'));
    const settle = () => {
      if (writing()) input.value = full;
      syncDates(root);
    };
    for (const type of ['input', 'change']) {
      input.addEventListener(type, (e) => {
        if (writing()) e.stopPropagation();
        else full = input.value;
      });
    }
    input.addEventListener('focus', () => {
      full = input.value;
      typing = false;
    });
    input.addEventListener('blur', settle);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') settle();
      typing = /^(\d|Process)$/.test(e.key); // Process: 한글 입력 상태에서 누른 숫자
    });
    input.addEventListener('input', () => syncDates(root));
    input.addEventListener('click', () => {
      typing = false;
      try {
        input.showPicker();
      } catch {}
    });
  });
  syncDates(root);
}

export function syncDates(root) {
  root.querySelectorAll('.dt').forEach((box) => {
    const input = box.querySelector('input');
    const t = box.querySelector('.dt-t');
    let s = '없음';
    if (input.value && input.type === 'time') s = fmtTime(input.value);
    else if (input.value) {
      const d = parseISO(input.value);
      const y = d.getFullYear() === today().getFullYear() ? '' : `${d.getFullYear()}년 `;
      s = `${y}${d.getMonth() + 1}월 ${d.getDate()}일 (${WD[d.getDay()]})`;
    }
    t.textContent = s;
    box.classList.toggle('empty', !input.value);
  });
}

/** 값 단추: 고른 값이 보이고, 누르면 메뉴가 열린다 */
export const valueButton = (attr, text, label) =>
  `<button type="button" class="value-btn" ${attr} aria-haspopup="menu" aria-label="${esc(label)}: ${esc(text)}"><span>${esc(text)}</span>${icon('chevUD')}</button>`;

export function setValue(btn, text) {
  btn.querySelector('span').textContent = text;
  btn.setAttribute('aria-label', `${btn.getAttribute('aria-label').split(':')[0]}: ${text}`);
}

/** 여러 개 고른 값: '1시간 전, 마감 시각', 셋부터는 '1일 전 외 2개' */
export function listValue(names, none = '없음') {
  if (!names.length) return none;
  return names.length > 2 ? `${names[0]} 외 ${names.length - 1}개` : names.join(', ');
}

/** 빈 상태: 이름과 단추 하나 */
export const emptyState = (title, attr, action) =>
  `<div class="empty-state"><p>${esc(title)}</p><button type="button" class="btn" ${attr}>${esc(action)}</button></div>`;
