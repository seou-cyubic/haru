// 설정: 공휴일 색, 표시, 일정 기본값, 캘린더 관리, 데이터, 계정

import { api, del, get, post, put } from './api.js';
import { calendarById, saveSettings, state } from './store.js';
import { brandMark, choose, colorPicker, compact, confirmDialog, dialog, download, esc, icon, on, toast, toastError } from './ui.js';

// 설정 창 (macOS 시스템 설정): 왼쪽 사이드바의 색 아이콘 타일 + 오른쪽 묶음 목록. 바꾸면 바로 적용.
const TABS = [
  ['holidays', '공휴일', 'flag', 'var(--red)'],
  ['display', '표시', 'sun', 'var(--blue)'],
  ['events', '일정 기본값', 'clock', 'var(--orange)'],
  ['notify', '알림', 'bell', 'var(--pink)'],
  ['calendars', '캘린더', 'calendar', 'var(--green)'],
  ['data', '데이터와 구독', 'database', '#7C7C80'],
  ['account', '계정', 'person', '#7C7C80'],
];

let tab = 'holidays';

const group = (title, rows, foot = '') =>
  `<section class="group">${title ? `<h3 class="group-head">${title}</h3>` : ''}<div class="group-list">${rows}</div>${foot ? `<p class="group-foot">${foot}</p>` : ''}</section>`;
const text = (label, hint = '') => `<span class="row-text">${label}${hint ? `<small>${hint}</small>` : ''}</span>`;

function colorField(key, label, hint = '') {
  const v = state.settings[key];
  return `<div class="group-row">${text(label, hint)}
    <input class="input pill hex" value="${esc(v)}" data-hex="${key}" maxlength="7" spellcheck="false" aria-label="${label} 16진수 색">
    <button type="button" class="well" style="--c:${esc(v)}" data-pick="${key}" aria-label="${label} 색 바꾸기"></button></div>`;
}

function toggle(key, label, hint = '') {
  return `<label class="group-row">${text(label, hint)}<input type="checkbox" class="switch" data-bool="${key}" ${state.settings[key] ? 'checked' : ''}></label>`;
}

function select(key, label, options, hint = '') {
  const v = String(state.settings[key]);
  return `<label class="group-row">${text(label, hint)}
    <select class="select pop-select" data-sel="${key}">${options
      .map(([val, l]) => `<option value="${val}" ${String(val) === v ? 'selected' : ''}>${l}</option>`)
      .join('')}</select></label>`;
}

function previewStrip() {
  const s = state.settings;
  const cell = (cls, hc, num, cap) =>
    `<div class="pv${hc ? ' hol' : ''}" ${hc ? `style="--hc:var(--${hc})"` : ''}><div class="pv-num ${cls}">${num}</div><div class="pv-cap ${hc ? cls : ''}">${cap}</div></div>`;
  return `<div class="preview-strip" aria-label="미리 보기">
    ${cell('c-both', 'both', 1, '두 나라 모두')}
    ${cell('c-kr', 'kr', 17, '한국만')}
    ${cell('c-jp', 'jp', 18, '일본만')}
    ${cell(s.color_weekends ? 'c-sat' : '', '', 15, '토요일')}
    ${cell(s.color_weekends ? 'c-sun' : '', '', 16, '일요일')}
    ${cell('', '', 14, '평일')}
  </div>`;
}

const copyRow = (label, value, attrs = '') =>
  `<div class="group-row copy-row">${text(label)}<input class="input pill copy-input" readonly value="${value}" ${attrs} aria-label="${label} 주소"><button type="button" class="btn btn-sm" data-copy>복사</button></div>`;

function paneHTML(t) {
  switch (t) {
    case 'holidays':
      return `<section class="group"><h3 class="group-head">미리 보기</h3>${previewStrip()}</section>
        ${group('색', `${colorField('kr_color', '한국 공휴일')}${colorField('jp_color', '일본 공휴일')}${colorField('both_color', '두 나라 모두 쉬는 날', '한국·일본 공휴일이 겹치는 날')}${toggle('holiday_tint', '공휴일 칸에 옅은 배경색', '월 보기와 주 보기에서 공휴일 칸을 칠합니다')}`)}
        ${group(
          '보일 공휴일',
          `${toggle('show_kr', '한국', '대체공휴일·임시공휴일·선거일 포함')}${toggle('show_jp', '일본', '振替休日·国民の休日 포함')}${select('jp_names', '일본 공휴일 이름', [['ko', '한국어 (춘분의 날)'], ['ja', '日本語 (春分の日)']])}`,
          '1949~2100년을 법에 따라 계산합니다. 음력 1900~2049년은 한국천문연구원 자료, 이후는 천문 계산 값입니다.',
        )}`;
    case 'display':
      return `${group('화면', `${select('theme', '모양', [['system', '자동 (기기 설정)'], ['light', '밝게'], ['dark', '어둡게']])}${select('week_start', '한 주의 시작', [[0, '일요일'], [1, '월요일']])}${toggle('show_week_numbers', '주 번호', '월 보기 왼쪽에 ISO 주 번호')}`)}
        ${group('주말', `${toggle('color_weekends', '토·일요일 날짜에 색')}${colorField('sat_color', '토요일')}${colorField('sun_color', '일요일')}`)}
        ${group('달력에 함께 표시', `${select('lunar', '음력 날짜', [['off', '안 함'], ['key', '초하루·보름만'], ['all', '매일']])}${toggle('solar_terms', '24절기', '입춘, 하지, 동지 등')}${toggle('observances', '기념일·명절', '어버이날, 정월대보름, 단오, 초복 등 (쉬는 날 아님)')}`)}`;
    case 'events':
      return group(
        '',
        `${select('default_view', '처음 여는 보기', [['year', '연'], ['month', '월'], ['week', '주'], ['day', '일'], ['agenda', '목록']])}
        ${select('default_duration', '새 일정 길이', [[15, '15분'], [30, '30분'], [45, '45분'], [60, '1시간'], [90, '1시간 30분'], [120, '2시간']])}
        ${select('time_format', '시간 표시', [['24h', '24시간 (14:30)'], ['12h', '12시간 (오후 2:30)']])}
        ${select('day_start_hour', '주·일 보기 시작 위치', Array.from({ length: 13 }, (_, i) => [i + 5, `${i + 5}시`]))}`,
      );
    case 'notify': {
      const desktopApp = typeof window.ipc?.postMessage === 'function';
      const perm = 'Notification' in window ? Notification.permission : 'unsupported';
      const permText = { granted: '허용됨', denied: '차단됨 · 브라우저 설정에서 바꿀 수 있습니다', default: '아직 묻지 않음', unsupported: '이 브라우저는 지원하지 않음' }[perm];
      return `${group('', select('default_reminder', '새 일정 기본 알림', [['null', '없음'], [0, '정시'], [5, '5분 전'], [10, '10분 전'], [30, '30분 전'], [60, '1시간 전']]))}
        ${
          desktopApp
            ? group('', `<div class="group-row">${text('Windows 알림', '바탕화면 위젯이 일정·마감 알림을 보냅니다')}</div>`)
            : group(
                '',
                `<div class="group-row">${text('브라우저 알림', permText)}${perm === 'default' ? '<button type="button" class="btn btn-sm" data-act="notify">허용…</button>' : ''}</div>`,
                'Haru를 열어 둔 동안 일정·할 일 알림을 보냅니다.',
              )
        }`;
    }
    case 'calendars':
      return group(
        '',
        `${state.calendars
          .map(
            (c) => `<div class="group-row" data-cal="${c.id}">
              <button type="button" class="well" style="--c:${esc(c.color)}" data-cal-color="${c.id}" aria-label="${esc(c.name)} 색 바꾸기"></button>
              <input class="row-input" value="${esc(c.name)}" data-cal-name="${c.id}" maxlength="40" aria-label="캘린더 이름">
              <button type="button" class="icon-btn" data-cal-del="${c.id}" aria-label="${esc(c.name)} 삭제">${icon('trash')}</button></div>`,
          )
          .join('')}
        <form class="group-row" data-cal-new>
          <button type="button" class="well" style="--c:${newColor}" data-new-color aria-label="새 캘린더 색"></button>
          <input class="row-input" name="name" placeholder="새 캘린더" aria-label="새 캘린더 이름" maxlength="40">
          <button class="btn btn-sm" type="submit">추가</button></form>`,
        '이름을 고치면 바로 저장됩니다. 색은 사이드바에서 캘린더를 오른쪽 클릭해도 바꿀 수 있습니다.',
      );
    case 'data': {
      const origin = location.origin;
      return `${group(
        '내보내기·가져오기',
        `<div class="group-row">${text('iCalendar로 내보내기', '구글·아이폰 캘린더, Outlook에서 가져올 수 있는 .ics 파일')}<a class="btn btn-sm" href="/api/export.ics" download="haru.ics">내보내기</a></div>
        <div class="group-row">${text('iCalendar 가져오기', '다른 캘린더에서 내보낸 .ics 파일의 일정을 추가합니다')}<label class="btn btn-sm">파일 선택…<input type="file" accept=".ics,text/calendar" data-import-ics hidden></label></div>
        <div class="group-row">${text('전체 백업', '일정·할 일·루틴 기록·메모·캘린더·설정 (JSON)')}<button type="button" class="btn btn-sm" data-act="backup">백업</button></div>
        <div class="group-row">${text('백업에서 복원', '지금 데이터가 백업 내용으로 바뀝니다')}<label class="btn btn-sm">파일 선택…<input type="file" accept=".json,application/json" data-restore hidden></label></div>`,
      )}
        ${group(
          '구독 주소',
          `${copyRow('한국·일본 공휴일', `${origin}/ical/holidays.ics?country=kr,jp`)}
          ${copyRow('한국 공휴일만', `${origin}/ical/holidays.ics?country=kr`)}
          ${copyRow('일본 공휴일만 (日本語)', `${origin}/ical/holidays.ics?country=jp&amp;lang=ja`)}
          ${copyRow('내 일정 (비공개)', '불러오는 중…', 'data-feed')}
          <button type="button" class="group-row act" data-act="reset-feed">비공개 주소 새로 만들기…</button>`,
          '휴대폰·구글 캘린더의 ‘URL로 구독’에 붙여 넣으면 자동으로 갱신됩니다. 서버가 인터넷에서 접속 가능해야 합니다.',
        )}`;
    }
    case 'account': {
      const me = state.me;
      if (me.mode === 'single') {
        return group(
          '개인용 모드',
          `<div class="group-row tall">${text('로그인 없이 혼자 쓰는 모드', `여러 사람이 쓰도록 배포하려면 서버를 HARU_AUTH=multi로 실행하세요. 지금 데이터는 ‘haru set-password ${esc(me.user.username)}’로 비밀번호를 정하면 그대로 이어서 쓸 수 있습니다.`)}</div>`,
        );
      }
      return `${group('', `<div class="group-row">${text('아이디')}<span class="hint">${esc(me.user.username)}</span></div>`)}
        ${group('', '<button type="button" class="group-row danger" data-act="logout">로그아웃</button>')}`;
    }
  }
  return '';
}

let newColor = '#34C759';

export function openSettings(app, initial = null) {
  if (initial) tab = initial;
  // 좁은 화면: 먼저 분류 목록 (iPhone 설정), 고르면 그 화면
  let showList = compact() && !initial;
  const wrap = document.createElement('div');
  wrap.className = 'settings';
  const dl = dialog({ title: '설정', body: '', className: 'wide settings-sheet', onClose: () => app.settingsChanged() });
  dl.body.replaceWith(wrap);
  const render = () => {
    const cur = TABS.find(([k]) => k === tab) || TABS[0];
    const nav = `<nav class="set-nav" aria-label="설정 분류">${TABS.map(
      ([k, l, ic, c]) => `<button type="button" class="set-tab" data-tab="${k}" ${k === tab && !showList ? 'aria-current="page"' : ''}>
        <span class="tile" style="--c:${c}">${icon(ic)}</span><span class="row-text">${l}</span>${icon('chevR', 'chev')}</button>`,
    ).join('')}</nav>`;
    const pane = `<div class="set-pane"><div class="set-pane-head">${
      compact() ? `<button type="button" class="glass-text" data-back>${icon('chevL')}<span>설정</span></button>` : ''
    }<h2>${cur[1]}</h2></div><div class="set-scroll">${paneHTML(tab)}</div></div>`;
    wrap.classList.toggle('list-only', showList);
    wrap.innerHTML = showList ? nav : `${compact() ? '' : nav}${pane}`;
    if (tab === 'data' && !showList) {
      get('/api/settings/feed')
        .then((r) => {
          const i = wrap.querySelector('[data-feed]');
          if (i) i.value = location.origin + r.path;
        })
        .catch(() => {});
    }
  };
  render();

  const changed = (patch) => {
    saveSettings(patch);
    app.settingsChanged({ quiet: true });
    if (wrap.querySelector('.preview-strip')) wrap.querySelector('.preview-strip').outerHTML = previewStrip();
    wrap.querySelectorAll('[data-pick]').forEach((w) => w.style.setProperty('--c', state.settings[w.dataset.pick]));
  };

  on(wrap, 'click', '[data-tab]', (_, b) => {
    tab = b.dataset.tab;
    showList = false;
    render();
  });
  on(wrap, 'click', '[data-back]', () => {
    showList = true;
    render();
  });
  wrap.addEventListener('change', async (e) => {
    const t = e.target;
    if (t.dataset.bool) changed({ [t.dataset.bool]: t.checked });
    else if (t.dataset.sel) {
      const k = t.dataset.sel;
      let v = t.value;
      if (['week_start', 'default_duration', 'day_start_hour'].includes(k)) v = Number(v);
      if (k === 'default_reminder') v = v === 'null' ? null : Number(v);
      changed({ [k]: v });
    } else if (t.dataset.hex) {
      let v = t.value.trim();
      if (!v.startsWith('#')) v = `#${v}`;
      if (/^#[0-9a-fA-F]{6}$/.test(v)) {
        changed({ [t.dataset.hex]: v.toUpperCase() });
        render();
      } else t.value = state.settings[t.dataset.hex];
    } else if (t.dataset.calName) {
      const c = calendarById(Number(t.dataset.calName));
      const name = t.value.trim();
      if (!name) return (t.value = c.name);
      try {
        Object.assign(c, await put(`/api/calendars/${c.id}`, { ...c, name }));
        app.calendarsChanged();
      } catch (err) {
        toastError(err);
      }
    } else if (t.matches('[data-import-ics]') && t.files[0]) {
      const text = await t.files[0].text();
      const calId = await choose(
        '어느 캘린더로 가져올까요?',
        state.calendars.map((c) => ({ value: c.id, label: c.name })),
        { ok: '가져오기' },
      );
      if (calId == null) return;
      try {
        const r = await api('POST', `/api/import/ics?calendar_id=${calId}`, text, { raw: true, type: 'text/calendar' });
        app.eventsChanged();
        toast(`${r.imported}개 일정을 가져왔습니다${r.skipped ? ` (${r.skipped}개 건너뜀)` : ''}`);
      } catch (err) {
        toastError(err);
      }
      t.value = '';
    } else if (t.matches('[data-restore]') && t.files[0]) {
      let data;
      try {
        data = JSON.parse(await t.files[0].text());
      } catch {
        toastError(new Error('JSON 파일을 읽을 수 없습니다'));
        return;
      }
      const ok = await confirmDialog(
        `백업(${data.exported_at || '날짜 모름'})으로 복원할까요?\n지금 데이터가 백업의 일정 ${data.events?.length ?? 0}개, 할 일 ${data.todos?.length ?? 0}개${
          data.routines ? `, 루틴 ${data.routines.length}개` : ''
        }로 바뀝니다.`,
        { ok: '복원', title: '백업에서 복원' },
      );
      if (!ok) return;
      try {
        const r = await post('/api/restore', data);
        toast(`복원함 · 일정 ${r.events}개, 할 일 ${r.todos}개${r.routines != null ? `, 루틴 ${r.routines}개` : ''}`);
        dl.close();
        app.reloadAll();
      } catch (err) {
        toastError(err);
      }
      t.value = '';
    }
  });

  on(wrap, 'click', '[data-pick]', (_, b) => {
    const k = b.dataset.pick;
    colorPicker(b, state.settings[k], (c) => {
      if (!c) return;
      changed({ [k]: c });
      render();
    }, { title: b.getAttribute('aria-label').replace(' 바꾸기', '') });
  });
  on(wrap, 'click', '[data-cal-color]', (_, b) => {
    const c = calendarById(Number(b.dataset.calColor));
    colorPicker(b, c.color, async (color) => {
      if (!color) return;
      try {
        Object.assign(c, await put(`/api/calendars/${c.id}`, { ...c, color }));
        app.calendarsChanged();
        render();
      } catch (err) {
        toastError(err);
      }
    });
  });
  on(wrap, 'click', '[data-new-color]', (_, b) => {
    colorPicker(b, newColor, (c) => {
      if (!c) return;
      newColor = c;
      b.style.setProperty('--c', c);
    });
  });
  wrap.addEventListener('submit', async (e) => {
    if (!e.target.matches('[data-cal-new]')) return;
    e.preventDefault();
    const name = e.target.elements.name.value.trim();
    if (!name) return;
    try {
      const c = await post('/api/calendars', { name, color: newColor });
      state.calendars.push(c);
      app.calendarsChanged();
      render();
    } catch (err) {
      toastError(err);
    }
  });
  on(wrap, 'click', '[data-cal-del]', async (_, b) => {
    const c = calendarById(Number(b.dataset.calDel));
    const others = state.calendars.filter((x) => x.id !== c.id);
    if (!others.length) return toastError(new Error('마지막 캘린더는 삭제할 수 없습니다'));
    const choice = await choose(`‘${c.name}’ 캘린더를 삭제할까요?`, [
      { value: 'move', label: `일정·할 일을 ‘${others[0].name}’(으)로 옮기고 삭제` },
      { value: 'all', label: '캘린더와 그 안의 일정·할 일을 모두 삭제' },
    ], { ok: '삭제', danger: true });
    if (!choice) return;
    try {
      await del(`/api/calendars/${c.id}${choice === 'move' ? `?move_to=${others[0].id}` : ''}`);
      state.calendars = others;
      app.reloadAll();
      render();
    } catch (err) {
      toastError(err);
    }
  });
  on(wrap, 'click', '[data-copy]', async (_, b) => {
    const input = b.parentElement.querySelector('input');
    try {
      await navigator.clipboard.writeText(input.value);
      toast('주소를 복사함');
    } catch {
      input.select();
    }
  });
  on(wrap, 'click', '[data-act]', async (_, b) => {
    const act = b.dataset.act;
    if (act === 'backup') {
      try {
        const data = await get('/api/backup');
        download(`haru-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(data, null, 2), 'application/json');
      } catch (err) {
        toastError(err);
      }
    } else if (act === 'reset-feed') {
      if (!(await confirmDialog('새 주소를 만들면 이전 구독 주소는 더 이상 작동하지 않습니다.', { title: '비공개 주소를 새로 만들까요?', ok: '새로 만들기' }))) return;
      const r = await post('/api/settings/feed').catch(toastError);
      if (r) wrap.querySelector('[data-feed]').value = location.origin + r.path;
    } else if (act === 'logout') {
      await post('/api/auth/logout').catch(() => {});
      location.reload();
    } else if (act === 'notify') {
      await Notification.requestPermission();
      render();
    }
  });
  return dl;
}

export { brandMark };
