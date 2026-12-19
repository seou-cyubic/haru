// 알림: 페이지가 열려 있는 동안 일정·마감 알림을 보낸다 (브라우저 알림 + 화면 알림)

import { addDays, fmtDateShort, fmtDuration, fmtTime, parseDT, reminderLabel, sameDay, today } from './dates.js';
import { dueAt, isDeadline } from './deadline.js';
import { isCalendarVisible, loadEvents, state } from './store.js';
import { toast } from './ui.js';

const STORE = 'haru.fired';
const WINDOW_MS = 10 * 60 * 1000;

function firedMap() {
  try {
    return JSON.parse(localStorage.getItem(STORE) || '{}');
  } catch {
    return {};
  }
}

function saveFired(map) {
  const cutoff = Date.now() - 3 * 86400000;
  for (const [k, v] of Object.entries(map)) if (v < cutoff) delete map[k];
  try {
    localStorage.setItem(STORE, JSON.stringify(map));
  } catch {
    /* 저장 공간이 없으면 무시 */
  }
}

function send(title, body, tag) {
  // 데스크톱 앱: Windows 알림 센터로
  if (typeof window.ipc?.postMessage === 'function') {
    window.ipc.postMessage(JSON.stringify({ cmd: 'notify', title, body }));
    return;
  }
  if ('Notification' in window && Notification.permission === 'granted') {
    try {
      new Notification(title, { body, tag, icon: '/icon.svg' });
    } catch {
      /* 일부 모바일 브라우저는 서비스 워커를 통해서만 허용 */
    }
  }
  toast(`${title}  ${body}`, { duration: 8000 });
}

async function check() {
  if (!state.settings) return;
  const now = Date.now();
  const from = addDays(today(), -1);
  const to = addDays(today(), 8);
  let events = [];
  try {
    events = await loadEvents(from, to);
  } catch {
    return;
  }
  const fired = firedMap();
  let changed = false;
  for (const o of events) {
    if (!o.reminders?.length || !isCalendarVisible(o.calendar_id)) continue;
    const base = parseDT(o.start);
    if (o.all_day) base.setHours(9, 0, 0, 0);
    for (const m of o.reminders) {
      const at = base.getTime() - m * 60000;
      const key = `${o.key}|${o.start}|${m}`;
      if (now >= at && now - at < WINDOW_MS && !fired[key]) {
        fired[key] = now;
        changed = true;
        const when = o.all_day ? '종일' : fmtTime(parseDT(o.start));
        send(o.title, `${when}${m ? ` (${reminderLabel(m, o.all_day)} 알림)` : ''}${o.location ? `, ${o.location}` : ''}`, key);
      }
    }
  }
  // 마감: 정한 알림마다 (몇 분 전, 0 = 마감 시각). 끝낸 마감은 알리지 않는다
  for (const t of state.todos) {
    if (!isDeadline(t) || t.done) continue;
    const due = dueAt(t);
    for (const m of t.reminders ?? [0]) {
      const at = due.getTime() - m * 60000;
      // 0분 알림은 예전과 같은 이름 (업데이트해도 같은 알림이 두 번 오지 않게)
      const key = `todo|${t.id}|${t.due_date}|${t.due_time}${m ? `|${m}` : ''}`;
      if (now >= at && now - at < WINDOW_MS && !fired[key]) {
        fired[key] = now;
        changed = true;
        const when = `${sameDay(due, new Date()) ? '' : `${fmtDateShort(due)} `}${fmtTime(t.due_time)}까지`;
        send(t.title, m ? `마감 ${fmtDuration(m)} 전 · ${when}` : `지금 마감입니다 · ${when}`, key);
      }
    }
  }
  if (changed) saveFired(fired);
}

export function startReminders() {
  check();
  setInterval(check, 30000);
}
