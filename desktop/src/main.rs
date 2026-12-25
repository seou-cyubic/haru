//! Haru 데스크톱 앱
//!
//! - 바탕화면 위젯 두 개 ('일정'·'루틴'): 테두리 없는 작은 창 (바탕화면에 고정 또는 항상 위), 위치·크기 기억.
//!   바탕화면에 고정일 때도 누르면 맨 앞으로 오고, 다른 창을 누르면 다시 바탕화면 쪽으로 내려간다
//! - 바탕화면 메모: 메모를 붙이면 메모마다 작은 창 (위젯처럼 바탕화면에 고정 또는 항상 위), 위치·크기 기억
//! - 캘린더 창: 브라우저 없이 전체 캘린더 (닫으면 메모리 해제, 트레이에서 다시 열기)
//! - 트레이 아이콘: 캘린더 열기, 위젯 보이기, 항상 위, Windows 시작 시 실행, 자동 업데이트, 종료
//! - Haru 서버를 앱 안에 내장 (http://127.0.0.1:3000 — 같은 PC의 브라우저에서도 접속 가능)
//! - 자동 업데이트: 새 버전을 내려받아 두었다가, 캘린더 창이 닫혀 있고 2분 넘게 쓰지 않을 때 바꿔 끼우고 다시 시작

#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod platform;
mod prefs;
mod updater;

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::http::HeaderMap;
use axum::routing::post;
use axum::{Json, Router};
use haru::config::{self, AuthMode, Config};
use haru::server::{self, RunningServer};
use serde::Deserialize;
use tao::dpi::{LogicalSize, PhysicalPosition};
use tao::event::{Event, StartCause, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget};
use tao::window::{Icon as WindowIcon, ResizeDirection, Window, WindowBuilder};
use tray_icon::menu::{CheckMenuItem, Menu, MenuEvent, MenuId, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon as TrayIconImage, MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use wry::{NewWindowResponse, WebContext, WebView, WebViewBuilder};

use crate::prefs::{NotePlace, Prefs, WidgetGeom, NOTE_H, NOTE_W, WIDGET_GAP};

const ICON_64: &[u8] = include_bytes!("../assets/icon-64.rgba");
const ICON_32: &[u8] = include_bytes!("../assets/icon-32.rgba");
const ICON_PNG: &[u8] = include_bytes!("../../web/icon-192.png");
/// 트레이의 업데이트 항목 (지금 버전은 트레이 아이콘의 풍선 도움말에)
const UPDATE_LABEL: &str = "업데이트 확인…";

/// 바탕화면 위젯 종류 (Apple 위젯처럼 하는 일마다 하나씩)
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Kind {
    /// 오늘 날짜·달력·오늘 일정과 마감
    Agenda,
    /// 오늘의 루틴 체크
    Routines,
}

impl Kind {
    const ALL: [Kind; 2] = [Kind::Agenda, Kind::Routines];

    fn param(self) -> &'static str {
        match self {
            Kind::Agenda => "agenda",
            Kind::Routines => "routines",
        }
    }

    fn title(self) -> &'static str {
        match self {
            Kind::Agenda => "Haru 일정 위젯",
            Kind::Routines => "Haru 루틴 위젯",
        }
    }

    fn min_size(self) -> LogicalSize<f64> {
        match self {
            Kind::Agenda => LogicalSize::new(250.0, 260.0),
            Kind::Routines => LogicalSize::new(220.0, 130.0),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Source {
    Widget(Kind),
    Main,
    /// 바탕화면에 붙인 메모 (메모 번호)
    Note(i64),
}

#[derive(Debug)]
enum UserEvent {
    Ipc(Source, String),
    Menu(MenuId),
    Tray(TrayIconEvent),
    ShowMain,
    RestoreWidget,
    /// 위젯 페이지가 'ready'를 못 보내도 일정 시간 뒤에는 창을 보인다
    WidgetTimeout,
    /// 캘린더 창 제목 (페이지 제목을 따라감)
    Title(String),
    /// 업데이트 확인 결과 (manual: 트레이에서 직접 확인)
    Update(updater::Outcome, bool),
    /// 1분마다: 준비된 업데이트를 지금 설치해도 되는지 본다
    Tick,
    /// 메모 창이 'ready'를 못 보내도 일정 시간 뒤에는 보인다
    ShowNote(i64),
    /// '바탕화면 보기'로 최소화된 메모 창을 다시
    RestoreNotes,
}

/// 이 창(또는 그 안의 WebView2)이 지금 맨 앞 창인지
#[cfg(windows)]
fn is_foreground(w: &Window) -> bool {
    use tao::platform::windows::WindowExtWindows;
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetAncestor, GetForegroundWindow, GA_ROOT};
    let hwnd = w.hwnd() as HWND;
    // SAFETY: 창 핸들을 읽기만 한다
    let fg = unsafe { GetForegroundWindow() };
    if fg.is_null() {
        return false;
    }
    fg == hwnd || unsafe { GetAncestor(fg, GA_ROOT) } == hwnd
}

#[cfg(not(windows))]
fn is_foreground(_w: &Window) -> bool {
    false
}

#[derive(Deserialize)]
struct Ipc {
    cmd: String,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    top: Option<bool>,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    dir: Option<String>,
    /// 메모 번호 ('note')
    #[serde(default)]
    id: Option<i64>,
    /// 'note': 붙이기(true) / 떼기(false)
    #[serde(default)]
    on: Option<bool>,
    /// 'note': 열고 바로 쓰게 (창에 초점)
    #[serde(default)]
    focus: Option<bool>,
    /// 'changed': 무엇이 바뀌었는지 ("memos"면 메모만)
    #[serde(default)]
    what: Option<String>,
}

struct TrayItems {
    open: MenuItem,
    memo: MenuItem,
    agenda: CheckMenuItem,
    routines: CheckMenuItem,
    on_top: CheckMenuItem,
    autostart: CheckMenuItem,
    browser: MenuItem,
    auto_update: CheckMenuItem,
    update: MenuItem,
    quit: MenuItem,
}

impl TrayItems {
    fn widget(&self, kind: Kind) -> &CheckMenuItem {
        match kind {
            Kind::Agenda => &self.agenda,
            Kind::Routines => &self.routines,
        }
    }
}

struct App {
    base: String,
    data_dir: PathBuf,
    prefs: Prefs,
    prefs_dirty: Option<Instant>,
    context: WebContext,
    /// 바탕화면 위젯 ('일정'·'루틴')
    widgets: HashMap<Kind, (Window, WebView)>,
    main: Option<(Window, WebView)>,
    /// 바탕화면에 붙인 메모 창 (메모 번호 → 창)
    notes: HashMap<i64, (Window, WebView)>,
    /// 다 뜨면 초점을 줄 메모 창 (새로 만든 메모)
    note_focus: HashSet<i64>,
    /// 누르거나 쓰는 동안만 잠시 다른 창 위로 올린 위젯·메모 창 (바탕화면에 고정일 때)
    raised: HashSet<Source>,
    tray: Option<(TrayIcon, TrayItems)>,
    proxy: EventLoopProxy<UserEvent>,
    /// 내려받아 검사까지 끝낸 새 버전
    pending: Option<haru_update::Ready>,
    update_busy: Arc<AtomicBool>,
    auto_update: Arc<AtomicBool>,
}

/// 앱 밖(기본 브라우저·메일 앱)으로 열어도 되는 주소만. file:// 같은 주소로 프로그램이 실행되지 않게.
fn open_external(url: &str) {
    let lower = url.to_ascii_lowercase();
    if ["https://", "http://", "mailto:", "tel:"].iter().any(|p| lower.starts_with(p)) {
        let _ = open::that_detached(url);
    }
}

fn rgba_icon(bytes: &[u8], size: u32) -> (Vec<u8>, u32) {
    debug_assert_eq!(bytes.len() as u32, size * size * 4);
    (bytes.to_vec(), size)
}

fn window_icon() -> Option<WindowIcon> {
    let (rgba, s) = rgba_icon(ICON_64, 64);
    WindowIcon::from_rgba(rgba, s, s).ok()
}

impl App {
    fn webview(&mut self, window: &Window, url: String, source: Source) -> Result<WebView, String> {
        // 위젯과 메모 창: 투명한 작은 창 (확대·브라우저 단축키 없음, 메모리 적게)
        let widget = source != Source::Main;
        let proxy = self.proxy.clone();
        let title_proxy = self.proxy.clone();
        let base = self.base.clone();
        let base2 = self.base.clone();
        let dark = window.theme() == tao::window::Theme::Dark;
        let background = if widget {
            (0, 0, 0, 0)
        } else if dark {
            (23, 25, 30, 255)
        } else {
            (255, 255, 255, 255)
        };
        let mut b = WebViewBuilder::new_with_web_context(&mut self.context)
            .with_url(url)
            .with_transparent(widget)
            .with_background_color(background)
            .with_devtools(cfg!(debug_assertions))
            .with_hotkeys_zoom(!widget)
            .with_ipc_handler(move |req| {
                let _ = proxy.send_event(UserEvent::Ipc(source, req.into_body()));
            })
            // 외부 링크는 기본 브라우저로
            .with_navigation_handler(move |url| {
                let inside = url == base || url.starts_with(&format!("{base}/")) || ["about:", "blob:", "data:"].iter().any(|p| url.starts_with(p));
                if !inside {
                    open_external(&url);
                }
                inside
            })
            .with_new_window_req_handler(move |url, _| {
                if !url.starts_with(&format!("{base2}/")) {
                    open_external(&url);
                }
                NewWindowResponse::Deny
            });
        if !widget {
            b = b.with_document_title_changed_handler(move |title| {
                let _ = title_proxy.send_event(UserEvent::Title(title));
            });
        }
        #[cfg(windows)]
        {
            use wry::{ScrollBarStyle, WebViewBuilderExtWindows};
            b = b.with_scroll_bar_style(ScrollBarStyle::FluentOverlay);
            if widget {
                let note = matches!(source, Source::Note(_));
                // 위젯·메모에는 새로 고침·찾기·인쇄 같은 브라우저 단축키가 필요 없다
                // (복사·붙여넣기·되돌리기 같은 편집 단축키는 그대로). 메모는 글을 쓰므로 오른쪽 클릭 메뉴를 둔다
                b = b.with_browser_accelerator_keys(false).with_default_context_menus(note);
            }
        }
        let webview = b.build(window).map_err(|e| e.to_string())?;
        #[cfg(windows)]
        if widget {
            // 위젯은 작고 대부분 가만히 있으므로 메모리를 적게 쓰도록
            use wry::{MemoryUsageLevel, WebViewExtWindows};
            let _ = webview.set_memory_usage_level(MemoryUsageLevel::Low);
        }
        Ok(webview)
    }

    fn geom(&self, kind: Kind) -> &WidgetGeom {
        match kind {
            Kind::Agenda => &self.prefs.widget,
            Kind::Routines => &self.prefs.routines,
        }
    }

    fn geom_mut(&mut self, kind: Kind) -> &mut WidgetGeom {
        match kind {
            Kind::Agenda => &mut self.prefs.widget,
            Kind::Routines => &mut self.prefs.routines,
        }
    }

    /// 사용자가 이 위젯을 보이게 해 두었는지
    fn wants(&self, kind: Kind) -> bool {
        match kind {
            Kind::Agenda => self.prefs.widget_visible,
            Kind::Routines => self.prefs.routines_visible,
        }
    }

    /// 처음 띄우는 위젯의 자리: '일정'은 주 모니터 오른쪽 위, '루틴'은 그 아래
    fn default_widget_pos(&self, target: &EventLoopWindowTarget<UserEvent>, kind: Kind, p: &WidgetGeom) -> Option<(i32, i32)> {
        if kind == Kind::Routines {
            if let Some((w, _)) = self.widgets.get(&Kind::Agenda) {
                if let Ok(pos) = w.outer_position() {
                    let s = w.scale_factor();
                    return Some((pos.x, pos.y + w.outer_size().height as i32 + (WIDGET_GAP * s) as i32));
                }
            }
        }
        target.primary_monitor().map(|m| {
            let s = m.scale_factor();
            let (mp, ms) = (m.position(), m.size());
            let w = (p.w * s) as i32;
            let below = if kind == Kind::Routines { self.prefs.widget.h + WIDGET_GAP } else { 0.0 };
            (mp.x + ms.width as i32 - w - (28.0 * s) as i32, mp.y + ((28.0 + below) * s) as i32)
        })
    }

    fn create_widget(&mut self, target: &EventLoopWindowTarget<UserEvent>, kind: Kind) {
        let p = self.geom(kind).clone();
        let mut b = WindowBuilder::new()
            .with_title(kind.title())
            .with_decorations(false)
            .with_transparent(true)
            .with_resizable(true)
            .with_min_inner_size(kind.min_size())
            .with_inner_size(LogicalSize::new(p.w, p.h))
            .with_visible(false)
            .with_focused(false)
            .with_window_icon(window_icon());
        b = if self.prefs.on_top { b.with_always_on_top(true) } else { b.with_always_on_bottom(true) };
        #[cfg(windows)]
        {
            use tao::platform::windows::WindowBuilderExtWindows;
            b = b.with_skip_taskbar(true).with_undecorated_shadow(false);
        }
        // 저장된 위치(물리 픽셀)가 지금 연결된 화면 안에 있으면 그대로, 아니면 기본 자리
        let saved = p.x.zip(p.y).map(|(x, y)| (x as i32, y as i32)).filter(|&(x, y)| {
            target.available_monitors().any(|m| {
                let (mp, ms) = (m.position(), m.size());
                x >= mp.x - 40 && x < mp.x + ms.width as i32 - 60 && y >= mp.y - 10 && y < mp.y + ms.height as i32 - 60
            })
        });
        if let Some((x, y)) = saved.or_else(|| self.default_widget_pos(target, kind, &p)) {
            b = b.with_position(PhysicalPosition::new(x, y));
        }
        let window = match b.build(target) {
            Ok(w) => w,
            Err(e) => {
                platform::error_box(&format!("위젯 창을 만들 수 없습니다: {e}"));
                return;
            }
        };
        let url = format!("{}/widget.html?kind={}", self.base, kind.param());
        match self.webview(&window, url, Source::Widget(kind)) {
            Ok(wv) => {
                self.widgets.insert(kind, (window, wv));
            }
            // WebView2가 없으면 두 위젯 모두 안 되므로 안내는 한 번만
            Err(e) if kind == Kind::Agenda => platform::error_box(&format!(
                "WebView2를 시작할 수 없습니다: {e}\n\nMicrosoft Edge WebView2 런타임을 설치해 주세요:\nhttps://go.microsoft.com/fwlink/p/?LinkId=2124703"
            )),
            Err(e) => eprintln!("루틴 위젯을 열 수 없습니다: {e}"),
        }
    }

    fn open_main(&mut self, target: &EventLoopWindowTarget<UserEvent>, path: Option<&str>) {
        if let Some((window, webview)) = &self.main {
            if let Some(p) = path {
                let js = format!("window.haruOpen && window.haruOpen({})", serde_json::to_string(p).unwrap_or_default());
                let _ = webview.evaluate_script(&js);
            }
            window.set_visible(true);
            window.set_minimized(false);
            window.set_focus();
            return;
        }
        let window = match WindowBuilder::new()
            .with_title("Haru 캘린더")
            .with_inner_size(LogicalSize::new(1280.0, 840.0))
            .with_min_inner_size(LogicalSize::new(380.0, 480.0))
            .with_window_icon(window_icon())
            .build(target)
        {
            Ok(w) => w,
            Err(e) => return platform::error_box(&format!("창을 만들 수 없습니다: {e}")),
        };
        let url = format!("{}/{}", self.base, path.unwrap_or("").trim_start_matches('/'));
        match self.webview(&window, url, Source::Main) {
            Ok(wv) => {
                window.set_focus();
                self.main = Some((window, wv));
            }
            Err(e) => platform::error_box(&format!("WebView2를 시작할 수 없습니다: {e}")),
        }
    }

    fn set_widget_visible(&mut self, kind: Kind, visible: bool) {
        if let Some((w, _)) = self.widgets.get(&kind) {
            w.set_visible(visible);
            if visible {
                w.set_minimized(false);
            }
        }
        match kind {
            Kind::Agenda => self.prefs.widget_visible = visible,
            Kind::Routines => self.prefs.routines_visible = visible,
        }
        self.raised.remove(&Source::Widget(kind));
        self.mark_dirty();
        if let Some((_, items)) = &self.tray {
            items.widget(kind).set_checked(visible);
        }
    }

    fn set_on_top(&mut self, top: bool) {
        self.prefs.on_top = top;
        self.mark_dirty();
        self.raised.clear();
        // 위젯과 바탕화면 메모를 함께
        let windows = self.widgets.values().chain(self.notes.values());
        for (w, _) in windows {
            if top {
                w.set_always_on_bottom(false);
                w.set_always_on_top(true);
            } else {
                w.set_always_on_top(false);
                w.set_always_on_bottom(true);
            }
        }
        for (_, wv) in self.widgets.values() {
            let _ = wv.evaluate_script(&format!("window.haruPinned && window.haruPinned({top})"));
        }
        if let Some((_, items)) = &self.tray {
            items.on_top.set_checked(top);
        }
    }

    /// 바탕화면에 고정일 때, 누른 위젯·메모 창을 다른 창들 위로 올린다 (초점이 있는 동안만)
    fn raise(&mut self, source: Source) {
        if self.prefs.on_top || source == Source::Main {
            return;
        }
        let Some(w) = self.window_of(source) else { return };
        w.set_always_on_bottom(false);
        w.set_always_on_top(true);
        self.raised.insert(source);
    }

    /// 초점이 떠나면 다시 바탕화면 쪽으로 (다른 창 아래).
    /// WebView2가 키보드 초점을 안쪽 창으로 가져가면 tao는 Focused(false)를 보내지만 창은 여전히 맨 앞이다.
    /// 그래서 실제로 다른 창이 앞에 왔을 때만 내린다 (그때는 페이지의 blur가 'active' off로 다시 알려 준다).
    fn lower(&mut self, source: Source) {
        if self.prefs.on_top || !self.raised.contains(&source) {
            return;
        }
        let in_front = match self.window_of(source) {
            Some(w) => is_foreground(w),
            None => {
                self.raised.remove(&source);
                return;
            }
        };
        if in_front {
            return;
        }
        self.raised.remove(&source);
        if let Some(w) = self.window_of(source) {
            w.set_always_on_top(false);
            w.set_always_on_bottom(true);
        }
    }

    fn mark_dirty(&mut self) {
        self.prefs_dirty = Some(Instant::now());
    }

    fn remember_widget_geometry(&mut self, kind: Kind) {
        let Some((w, _)) = self.widgets.get(&kind) else { return };
        if w.is_minimized() || !w.is_visible() {
            return;
        }
        let s = w.scale_factor();
        let pos = w.outer_position().ok();
        let size: LogicalSize<f64> = w.inner_size().to_logical(s);
        let min = kind.min_size();
        let g = self.geom_mut(kind);
        if let Some(pos) = pos {
            g.x = Some(f64::from(pos.x));
            g.y = Some(f64::from(pos.y));
        }
        if size.width >= min.width - 1.0 && size.height >= min.height - 1.0 {
            g.w = size.width;
            g.h = size.height;
        }
        self.mark_dirty();
    }

    fn remember_all_widgets(&mut self) {
        for kind in Kind::ALL {
            self.remember_widget_geometry(kind);
        }
    }

    // ───────── 바탕화면 메모 ─────────

    /// 새로 붙이는 메모의 자리: 위젯 왼쪽에 조금씩 비켜서 (위젯이 없으면 주 모니터 오른쪽 위)
    fn new_note_place(&self, target: &EventLoopWindowTarget<UserEvent>, id: i64) -> NotePlace {
        let step = (self.notes.len() % 8) as f64 * 26.0;
        let widget = self.widgets.get(&Kind::Agenda).or_else(|| self.widgets.get(&Kind::Routines)).map(|(w, _)| w);
        let monitor = widget.and_then(|w| w.current_monitor()).or_else(|| target.primary_monitor());
        let Some(m) = monitor else {
            return NotePlace { id, x: None, y: None, w: NOTE_W, h: NOTE_H };
        };
        let s = m.scale_factor();
        let (mp, ms) = (m.position(), m.size());
        let (nw, nh) = ((NOTE_W * s) as i32, (NOTE_H * s) as i32);
        let gap = (16.0 * s) as i32;
        let (mut x, mut y) = match widget.and_then(|w| w.outer_position().ok()) {
            Some(p) => (p.x - nw - gap - (step * s) as i32, p.y + (step * s) as i32),
            None => (mp.x + ms.width as i32 - nw - (28.0 * s) as i32 - (step * s) as i32, mp.y + (28.0 * s) as i32 + (step * s) as i32),
        };
        // 화면 밖으로 나가지 않게
        x = x.clamp(mp.x + gap, (mp.x + ms.width as i32 - nw - gap).max(mp.x + gap));
        y = y.clamp(mp.y + gap, (mp.y + ms.height as i32 - nh - gap).max(mp.y + gap));
        NotePlace { id, x: Some(f64::from(x)), y: Some(f64::from(y)), w: NOTE_W, h: NOTE_H }
    }

    /// 메모를 바탕화면에 띄운다 (이미 떠 있으면 앞으로). focus: 바로 쓸 수 있게 초점
    fn create_note(&mut self, target: &EventLoopWindowTarget<UserEvent>, id: i64, focus: bool) {
        if let Some((w, _)) = self.notes.get(&id) {
            w.set_visible(true);
            w.set_minimized(false);
            if focus {
                self.focus_note(id);
            }
            return;
        }
        let place = match self.prefs.notes.iter().find(|n| n.id == id) {
            Some(p) => p.clone(),
            None => {
                let p = self.new_note_place(target, id);
                self.prefs.notes.push(p.clone());
                self.mark_dirty();
                p
            }
        };
        let mut b = WindowBuilder::new()
            .with_title("Haru 메모")
            .with_decorations(false)
            .with_transparent(true)
            .with_resizable(true)
            .with_min_inner_size(LogicalSize::new(170.0, 120.0))
            .with_inner_size(LogicalSize::new(place.w.max(170.0), place.h.max(120.0)))
            .with_visible(false)
            .with_focused(false)
            .with_window_icon(window_icon());
        b = if self.prefs.on_top { b.with_always_on_top(true) } else { b.with_always_on_bottom(true) };
        #[cfg(windows)]
        {
            use tao::platform::windows::WindowBuilderExtWindows;
            b = b.with_skip_taskbar(true).with_undecorated_shadow(false);
        }
        // 저장된 자리가 지금 연결된 화면 안이면 그대로, 아니면 새 자리
        let on_screen = |x: i32, y: i32| {
            target.available_monitors().any(|m| {
                let (mp, ms) = (m.position(), m.size());
                x >= mp.x - 40 && x < mp.x + ms.width as i32 - 60 && y >= mp.y - 10 && y < mp.y + ms.height as i32 - 40
            })
        };
        let fallback = self.new_note_place(target, id);
        let pos = place
            .x
            .zip(place.y)
            .map(|(x, y)| (x as i32, y as i32))
            .filter(|&(x, y)| on_screen(x, y))
            .or_else(|| fallback.x.zip(fallback.y).map(|(x, y)| (x as i32, y as i32)));
        if let Some((x, y)) = pos {
            b = b.with_position(PhysicalPosition::new(x, y));
        }
        let window = match b.build(target) {
            Ok(w) => w,
            Err(e) => {
                eprintln!("메모 창을 만들 수 없습니다: {e}");
                return;
            }
        };
        let url = format!("{}/note.html?id={id}{}", self.base, if focus { "&new=1" } else { "" });
        match self.webview(&window, url, Source::Note(id)) {
            Ok(wv) => {
                self.notes.insert(id, (window, wv));
                if focus {
                    self.note_focus.insert(id);
                }
                // 페이지가 'ready'를 못 보내도 잠시 뒤에는 보이게
                let p = self.proxy.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(4));
                    let _ = p.send_event(UserEvent::ShowNote(id));
                });
            }
            Err(e) => eprintln!("메모 창을 열 수 없습니다: {e}"),
        }
    }

    /// 새 메모에 바로 쓸 수 있게 초점을 준다. 바탕화면에 고정 중이면 쓰는 동안만 다른 창 위로
    fn focus_note(&mut self, id: i64) {
        self.raise(Source::Note(id));
        if let Some((w, _)) = self.notes.get(&id) {
            w.set_focus();
        }
    }

    /// 메모를 바탕화면에서 뗀다 (메모 자체는 그대로)
    fn close_note(&mut self, id: i64) {
        if let Some((window, webview)) = self.notes.remove(&id) {
            drop(webview);
            drop(window);
        }
        self.note_focus.remove(&id);
        self.raised.remove(&Source::Note(id));
        let before = self.prefs.notes.len();
        self.prefs.notes.retain(|n| n.id != id);
        if self.prefs.notes.len() != before {
            self.mark_dirty();
        }
    }

    /// 캘린더 창·위젯에 '바탕화면에 붙인 메모'를 알린다
    fn send_notes(&self) {
        let ids: Vec<i64> = self.prefs.notes.iter().map(|n| n.id).collect();
        let js = format!("window.haruNotes && window.haruNotes({})", serde_json::to_string(&ids).unwrap_or_else(|_| "[]".into()));
        for (_, wv) in self.main.iter().chain(self.widgets.values()) {
            let _ = wv.evaluate_script(&js);
        }
    }

    fn remember_note_geometry(&mut self, id: i64) {
        let Some((w, _)) = self.notes.get(&id) else { return };
        if w.is_minimized() || !w.is_visible() {
            return;
        }
        let s = w.scale_factor();
        let pos = w.outer_position().ok();
        let size: LogicalSize<f64> = w.inner_size().to_logical(s);
        if let Some(n) = self.prefs.notes.iter_mut().find(|n| n.id == id) {
            if let Some(p) = pos {
                n.x = Some(f64::from(p.x));
                n.y = Some(f64::from(p.y));
            }
            if size.width >= 120.0 && size.height >= 100.0 {
                n.w = size.width;
                n.h = size.height;
            }
            self.mark_dirty();
        }
    }

    /// 창(위젯·캘린더·메모)의 WebView
    fn webview_of(&self, source: Source) -> Option<&WebView> {
        match source {
            Source::Widget(k) => self.widgets.get(&k).map(|x| &x.1),
            Source::Main => self.main.as_ref().map(|x| &x.1),
            Source::Note(id) => self.notes.get(&id).map(|x| &x.1),
        }
    }

    fn window_of(&self, source: Source) -> Option<&Window> {
        match source {
            Source::Widget(k) => self.widgets.get(&k).map(|x| &x.0),
            Source::Main => self.main.as_ref().map(|x| &x.0),
            Source::Note(id) => self.notes.get(&id).map(|x| &x.0),
        }
    }

    /// 트레이·위젯의 '새 메모': 위젯 페이지가 메모를 만들고 바탕화면에 붙인다
    fn new_memo(&mut self, target: &EventLoopWindowTarget<UserEvent>) {
        match self.widgets.get(&Kind::Agenda).or_else(|| self.widgets.get(&Kind::Routines)) {
            Some((_, wv)) => {
                let _ = wv.evaluate_script("window.haruNewMemo ? window.haruNewMemo() : window.ipc.postMessage('{\"cmd\":\"open\",\"path\":\"#/memos\"}')");
            }
            None => self.open_main(target, Some("#/memos")),
        }
    }

    fn handle_ipc(&mut self, target: &EventLoopWindowTarget<UserEvent>, source: Source, raw: &str) {
        let Ok(msg) = serde_json::from_str::<Ipc>(raw) else { return };
        match msg.cmd.as_str() {
            "ready" if matches!(source, Source::Widget(_)) => {
                let Source::Widget(kind) = source else { return };
                if let Some((w, wv)) = self.widgets.get(&kind) {
                    if self.wants(kind) {
                        w.set_visible(true);
                    }
                    let _ = wv.evaluate_script(&format!("window.haruPinned && window.haruPinned({})", self.prefs.on_top));
                }
            }
            "ready" => {
                if let Source::Note(id) = source {
                    if let Some((w, _)) = self.notes.get(&id) {
                        w.set_visible(true);
                    }
                    if self.note_focus.remove(&id) {
                        self.focus_note(id);
                    }
                }
            }
            "drag" => {
                if let Some(w) = self.window_of(source) {
                    let _ = w.drag_window();
                }
            }
            "resize" => {
                let dir = match msg.dir.as_deref().unwrap_or("se") {
                    "n" => ResizeDirection::North,
                    "s" => ResizeDirection::South,
                    "e" => ResizeDirection::East,
                    "w" => ResizeDirection::West,
                    "ne" => ResizeDirection::NorthEast,
                    "nw" => ResizeDirection::NorthWest,
                    "sw" => ResizeDirection::SouthWest,
                    _ => ResizeDirection::SouthEast,
                };
                // 위젯이나 메모 창 (캘린더 창은 테두리가 있어 스스로 크기를 바꾼다)
                if let Some(w) = self.window_of(source).filter(|_| source != Source::Main) {
                    let _ = w.drag_resize_window(dir);
                }
            }
            "open" => self.open_main(target, msg.path.as_deref()),
            "hide" => {
                if let Source::Widget(kind) = source {
                    self.set_widget_visible(kind, false);
                }
            }
            "pin" => self.set_on_top(msg.top.unwrap_or(!self.prefs.on_top)),
            // 위젯·메모 페이지의 focus/blur: 누르면 맨 앞으로, 다른 창을 누르면 다시 바탕화면 쪽으로
            "active" if source != Source::Main => {
                if msg.on.unwrap_or(false) {
                    self.raise(source);
                } else {
                    self.lower(source);
                }
            }
            "changed" => {
                // 한쪽 창에서 바뀐 내용을 다른 창에도 반영. 메모만 바뀌었으면 위젯은 그대로
                let memos_only = msg.what.as_deref() == Some("memos");
                let js = if memos_only {
                    "window.haruRefresh && window.haruRefresh('memos')"
                } else {
                    "window.haruRefresh && window.haruRefresh()"
                };
                if source != Source::Main {
                    if let Some((_, wv)) = &self.main {
                        let _ = wv.evaluate_script(js);
                    }
                }
                if !memos_only {
                    for (kind, (_, wv)) in &self.widgets {
                        if source != Source::Widget(*kind) {
                            let _ = wv.evaluate_script(js);
                        }
                    }
                }
                // 메모 창들 (설정의 테마가 바뀌었을 수도 있으므로 언제나)
                for (id, (_, wv)) in &self.notes {
                    if source != Source::Note(*id) {
                        let _ = wv.evaluate_script(js);
                    }
                }
            }
            "note" => {
                // 메모를 바탕화면에 붙이기 / 떼기
                if let Some(id) = msg.id.filter(|&id| id > 0) {
                    if msg.on.unwrap_or(true) {
                        self.create_note(target, id, msg.focus.unwrap_or(false));
                    } else {
                        self.close_note(id);
                    }
                    self.send_notes();
                }
            }
            "notes" => {
                // 페이지가 묻는다: 지금 바탕화면에 붙은 메모
                let ids: Vec<i64> = self.prefs.notes.iter().map(|n| n.id).collect();
                if let Some(wv) = self.webview_of(source) {
                    let _ = wv.evaluate_script(&format!("window.haruNotes && window.haruNotes({})", serde_json::to_string(&ids).unwrap_or_default()));
                }
            }
            "notify" => {
                let title = msg.title.unwrap_or_else(|| "Haru".into());
                let body = msg.body.unwrap_or_default();
                platform::notify(&self.data_dir, &title, &body);
            }
            "browser" => {
                let _ = open::that_detached(&self.base);
            }
            _ => {}
        }
    }

    fn build_tray(&mut self) {
        // Apple 메뉴 쓰기 규칙: 짧은 동사·명사, 창이나 확인을 더 띄우는 항목은 '…', 끝내기는 맨 아래 '앱 이름 종료'
        let items = TrayItems {
            open: MenuItem::new("캘린더 열기", true, None),
            memo: MenuItem::new("바탕화면에 새 메모", true, None),
            agenda: CheckMenuItem::new("일정 위젯 보기", true, self.prefs.widget_visible, None),
            routines: CheckMenuItem::new("루틴 위젯 보기", true, self.prefs.routines_visible, None),
            on_top: CheckMenuItem::new("위젯과 메모를 항상 위에", true, self.prefs.on_top, None),
            autostart: CheckMenuItem::new("Windows 시작 시 열기", platform::AUTOSTART_SUPPORTED, platform::autostart_enabled(), None),
            browser: MenuItem::new("브라우저에서 열기", true, None),
            auto_update: CheckMenuItem::new("자동으로 업데이트", true, self.prefs.auto_update, None),
            update: MenuItem::new(UPDATE_LABEL, true, None),
            quit: MenuItem::new("Haru 종료", true, None),
        };
        let menu = Menu::new();
        let _ = menu.append_items(&[
            &items.open,
            &items.memo,
            &PredefinedMenuItem::separator(),
            &items.agenda,
            &items.routines,
            &items.on_top,
            &PredefinedMenuItem::separator(),
            &items.autostart,
            &items.auto_update,
            &items.update,
            &items.browser,
            &PredefinedMenuItem::separator(),
            &items.quit,
        ]);
        let (rgba, s) = rgba_icon(ICON_32, 32);
        let icon = TrayIconImage::from_rgba(rgba, s, s).ok();
        let mut b = TrayIconBuilder::new()
            .with_menu(Box::new(menu))
            .with_menu_on_left_click(false)
            .with_tooltip(format!("Haru 캘린더 {}", updater::CURRENT));
        if let Some(i) = icon {
            b = b.with_icon(i);
        }
        match b.build() {
            Ok(tray) => self.tray = Some((tray, items)),
            Err(e) => eprintln!("트레이 아이콘을 만들 수 없습니다: {e}"),
        }
    }

    fn handle_menu(&mut self, target: &EventLoopWindowTarget<UserEvent>, id: &MenuId, control: &mut ControlFlow) {
        let Some((_, items)) = &self.tray else { return };
        if id == items.open.id() {
            self.open_main(target, None);
        } else if id == items.memo.id() {
            self.new_memo(target);
        } else if id == items.agenda.id() {
            let v = items.agenda.is_checked();
            self.set_widget_visible(Kind::Agenda, v);
        } else if id == items.routines.id() {
            let v = items.routines.is_checked();
            self.set_widget_visible(Kind::Routines, v);
        } else if id == items.on_top.id() {
            let v = items.on_top.is_checked();
            self.set_on_top(v);
        } else if id == items.autostart.id() {
            let v = items.autostart.is_checked();
            if let Err(e) = platform::set_autostart(v) {
                platform::error_box(&format!("시작 프로그램 설정을 바꿀 수 없습니다: {e}"));
            }
            items.autostart.set_checked(platform::autostart_enabled());
        } else if id == items.browser.id() {
            let _ = open::that_detached(&self.base);
        } else if id == items.auto_update.id() {
            let v = items.auto_update.is_checked();
            self.prefs.auto_update = v;
            self.auto_update.store(v, Ordering::SeqCst);
            self.mark_dirty();
        } else if id == items.update.id() {
            if self.pending.is_some() {
                let reopen = self.main.is_some();
                self.install_and_restart(control, reopen);
            } else if updater::channel().is_none() {
                platform::error_box("업데이트를 받을 곳이 정해지지 않은 빌드입니다.\n\nGitHub 릴리스에서 받은 Haru를 쓰거나, 데이터 폴더의 .env에 HARU_UPDATE_REPO=owner/repo 를 적어 주세요.");
            } else {
                items.update.set_text("업데이트 확인 중…");
                items.update.set_enabled(false);
                let p = self.proxy.clone();
                updater::check(self.update_busy.clone(), move |o| {
                    let _ = p.send_event(UserEvent::Update(o, true));
                });
            }
        } else if id == items.quit.id() {
            self.remember_all_widgets();
            let _ = self.prefs.save(&self.data_dir);
            // 자동 업데이트가 켜져 있고 준비된 새 버전이 있으면 바꿔 두고 끝낸다 (다음에 켤 때 새 버전)
            if let Some(ready) = self.pending.take().filter(|_| self.auto_update.load(Ordering::SeqCst)) {
                let _ = updater::install(&ready, &self.data_dir);
            }
            *control = ControlFlow::Exit;
        }
    }

    fn refresh_update_item(&self) {
        let Some((_, items)) = &self.tray else { return };
        items.update.set_enabled(true);
        match &self.pending {
            Some(r) => items.update.set_text(format!("{}로 업데이트하고 다시 시작", r.version)),
            None => items.update.set_text(UPDATE_LABEL),
        }
    }

    fn on_update(&mut self, outcome: updater::Outcome, manual: bool, control: &mut ControlFlow) {
        match outcome {
            updater::Outcome::Ready(ready) => {
                let version = ready.version;
                let notes = updater::first_line(&ready.notes);
                self.pending = Some(ready);
                self.refresh_update_item();
                if manual {
                    let later = if self.auto_update.load(Ordering::SeqCst) {
                        "아니요를 고르면 컴퓨터를 쓰지 않을 때 저절로 업데이트합니다"
                    } else {
                        "아니요를 고르면 나중에 트레이 메뉴에서 업데이트할 수 있습니다"
                    };
                    let msg = format!(
                        "Haru {version}을(를) 내려받았습니다.{}\n\n지금 다시 시작해서 업데이트하겠습니까?\n({later})",
                        if notes.is_empty() { String::new() } else { format!("\n\n{notes}") }
                    );
                    if platform::confirm_box(&msg) {
                        let reopen = self.main.is_some();
                        self.install_and_restart(control, reopen);
                    }
                } else if self.main.is_some() {
                    platform::notify(
                        &self.data_dir,
                        &format!("Haru {version} 업데이트 준비됨"),
                        "캘린더 창을 닫아 두면 잠시 뒤 저절로 업데이트합니다.",
                    );
                }
            }
            updater::Outcome::UpToDate => {
                self.refresh_update_item();
                if manual {
                    platform::notify(&self.data_dir, "Haru가 최신 버전입니다", &format!("지금 버전: {}", updater::CURRENT));
                }
            }
            updater::Outcome::Failed(e) => {
                self.refresh_update_item();
                if manual {
                    platform::error_box(&format!("업데이트를 확인하지 못했습니다.\n\n{e}"));
                }
            }
        }
    }

    /// 새 실행 파일로 바꾸고, 새 버전을 켠 뒤 이 프로세스는 끝낸다
    fn install_and_restart(&mut self, control: &mut ControlFlow, reopen_main: bool) {
        let Some(ready) = self.pending.take() else { return };
        if let Err(e) = updater::install(&ready, &self.data_dir) {
            self.refresh_update_item();
            platform::error_box(&format!("업데이트하지 못했습니다.\n\n{e}"));
            return;
        }
        self.remember_all_widgets();
        let _ = self.prefs.save(&self.data_dir);
        let spawned = std::env::current_exe().and_then(|exe| {
            let mut cmd = std::process::Command::new(exe);
            cmd.arg("--updated").arg("--wait-pid").arg(std::process::id().to_string());
            if reopen_main {
                cmd.arg("--open-main");
            }
            cmd.spawn()
        });
        match spawned {
            Ok(_) => *control = ControlFlow::Exit,
            Err(_) => {
                self.refresh_update_item();
                platform::notify(&self.data_dir, "업데이트를 설치했습니다", "Haru를 다시 켜면 새 버전으로 실행됩니다.");
            }
        }
    }
}

/// 이미 실행 중인 Haru에 "캘린더 창 열기"를 요청
fn signal_running_instance(data_dir: &std::path::Path) {
    use std::io::{Read, Write};
    let Ok(port) = std::fs::read_to_string(data_dir.join("desktop.port")) else { return };
    let Ok(mut s) = std::net::TcpStream::connect_timeout(
        &format!("127.0.0.1:{}", port.trim()).parse().unwrap_or_else(|_| "127.0.0.1:3000".parse().expect("addr")),
        Duration::from_secs(2),
    ) else {
        return;
    };
    let _ = s.set_read_timeout(Some(Duration::from_secs(3)));
    if s.write_all(b"POST /api/desktop/show HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Haru: 1\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").is_ok() {
        // 응답이 올 때까지 기다린다: 보내자마자 연결을 끊으면 서버가 요청을 처리하지 않고 버려서 창이 열리지 않는다
        let _ = s.read(&mut [0u8; 256]);
    }
}

fn desktop_routes(proxy: EventLoopProxy<UserEvent>) -> Router {
    let proxy = Arc::new(Mutex::new(proxy));
    Router::new().route(
        "/api/desktop/show",
        post(move |headers: HeaderMap| {
            let proxy = proxy.clone();
            async move {
                if headers.contains_key("x-haru") {
                    if let Ok(p) = proxy.lock() {
                        let _ = p.send_event(UserEvent::ShowMain);
                    }
                }
                Json(serde_json::json!({ "ok": true }))
            }
        }),
    )
}

fn main() {
    let data_dir = platform::data_dir();
    let _ = std::fs::create_dir_all(&data_dir);
    let _ = std::fs::write(data_dir.join("icon.png"), ICON_PNG);
    let args: Vec<String> = std::env::args().collect();
    let autostarted = args.iter().any(|a| a == "--autostart");
    let open_main_now = args.iter().any(|a| a == "--open-main");
    // 업데이트로 다시 켜졌으면 옛 Haru가 완전히 끝날 때까지 기다린다 (같은 포트·창 위치를 이어받도록)
    if let Some(pid) = args.iter().position(|a| a == "--wait-pid").and_then(|i| args.get(i + 1)).and_then(|p| p.parse().ok()) {
        platform::wait_for_pid(pid, Duration::from_secs(30));
    }
    updater::cleanup_old_exe();

    // 한 번만 실행
    if platform::already_running() {
        platform::allow_foreground();
        signal_running_instance(&data_dir);
        return;
    }

    // 설정: 데이터 폴더의 .env → 환경 변수 → 기본값
    let _ = std::env::set_current_dir(&data_dir);
    config::load_dotenv();
    let mut cfg = Config::from_env();
    if std::env::var_os("HARU_DATABASE").is_none() {
        cfg.database_url = data_dir.join("haru.db").to_string_lossy().into_owned();
    }
    if std::env::var_os("HARU_AUTH").is_none() {
        cfg.auth_mode = AuthMode::Single;
    }

    let mut prefs = Prefs::load(&data_dir);
    let first_run = prefs.first_run;
    platform::refresh_autostart_path();
    if first_run {
        // 처음 실행: 위젯이 늘 떠 있도록 시작 프로그램에 등록
        let _ = platform::set_autostart(true);
        prefs.first_run = false;
        let _ = prefs.save(&data_dir);
    }

    #[allow(unused_mut)]
    let mut event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    #[cfg(target_os = "macos")]
    {
        use tao::platform::macos::{ActivationPolicy, EventLoopExtMacOS};
        event_loop.set_activation_policy(ActivationPolicy::Accessory);
    }
    let proxy = event_loop.create_proxy();

    // 서버 (앱 안에서 실행)
    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .expect("tokio runtime");
    let started: Result<RunningServer, String> = rt.block_on(async {
        let preferred = cfg.bind.clone();
        match server::start(cfg.clone(), Some(desktop_routes(proxy.clone()))).await {
            Ok(s) => Ok(s),
            Err(first_err) => {
                // 3000번 포트를 다른 프로그램이 쓰고 있으면 빈 포트로
                let mut c = cfg.clone();
                c.bind = "127.0.0.1:0".into();
                server::start(c, Some(desktop_routes(proxy.clone())))
                    .await
                    .map_err(|e| format!("{first_err}\n{e} ({preferred})"))
            }
        }
    });
    let mut srv = match started {
        Ok(s) => s,
        Err(e) => {
            platform::error_box(&format!("Haru를 시작할 수 없습니다.\n\n{e}"));
            return;
        }
    };
    let base = srv.url();
    let _ = std::fs::write(data_dir.join("desktop.port"), srv.addr.port().to_string());

    // 트레이·메뉴 이벤트를 이벤트 루프로
    {
        let p = proxy.clone();
        TrayIconEvent::set_event_handler(Some(move |e| {
            let _ = p.send_event(UserEvent::Tray(e));
        }));
        let p = proxy.clone();
        MenuEvent::set_event_handler(Some(Arc::new(move |e: MenuEvent| {
            let _ = p.send_event(UserEvent::Menu(e.id));
        })));
    }

    let auto_update = Arc::new(AtomicBool::new(prefs.auto_update));
    let update_done = updater::take_done(&data_dir);
    let mut app = App {
        base,
        data_dir: data_dir.clone(),
        prefs,
        prefs_dirty: None,
        context: WebContext::new(Some(platform::cache_dir().join("WebView2"))),
        widgets: HashMap::new(),
        main: None,
        notes: HashMap::new(),
        note_focus: HashSet::new(),
        raised: HashSet::new(),
        tray: None,
        proxy: proxy.clone(),
        pending: None,
        update_busy: Arc::new(AtomicBool::new(false)),
        auto_update: auto_update.clone(),
    };

    // 자동 업데이트: 6시간마다 확인하고, 1분마다 설치할 때인지 본다
    {
        let p = proxy.clone();
        updater::schedule(auto_update, app.update_busy.clone(), move |o| {
            let _ = p.send_event(UserEvent::Update(o, false));
        });
        let p = proxy.clone();
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_secs(60));
            if p.send_event(UserEvent::Tick).is_err() {
                break;
            }
        });
    }

    event_loop.run(move |event, target, control| {
        *control = match app.prefs_dirty {
            Some(t) => ControlFlow::WaitUntil(t + Duration::from_millis(700)),
            None => ControlFlow::Wait,
        };
        match event {
            Event::NewEvents(StartCause::Init) => {
                app.build_tray();
                for kind in Kind::ALL {
                    app.create_widget(target, kind);
                }
                // 바탕화면에 붙여 둔 메모
                let ids: Vec<i64> = app.prefs.notes.iter().map(|n| n.id).collect();
                for id in ids {
                    app.create_note(target, id, false);
                }
                let p = app.proxy.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(4));
                    let _ = p.send_event(UserEvent::WidgetTimeout);
                });
                // 직접 실행했는데 위젯을 모두 숨겨 두었으면 아무것도 안 보이므로 캘린더 창을 연다
                let nothing_shown = !Kind::ALL.iter().any(|k| app.wants(*k)) && app.prefs.notes.is_empty();
                let launched_by_user = !autostarted && !args.iter().any(|a| a == "--updated");
                if (launched_by_user && (first_run || nothing_shown)) || open_main_now {
                    app.open_main(target, None);
                }
                if let Some(done) = &update_done {
                    let notes = updater::first_line(&done.notes);
                    platform::notify(
                        &app.data_dir,
                        &format!("Haru {}로 업데이트했습니다", done.to),
                        if notes.is_empty() { "새 버전을 쓰고 있습니다." } else { notes.as_str() },
                    );
                }
                // 옛 실행 파일이 아직 잠겨 있었으면 조금 뒤 다시 정리
                std::thread::spawn(|| {
                    std::thread::sleep(Duration::from_secs(90));
                    updater::cleanup_old_exe();
                });
            }
            Event::UserEvent(UserEvent::Update(outcome, manual)) => app.on_update(outcome, manual, control),
            Event::UserEvent(UserEvent::Tick) => {
                // 캘린더 창이 닫혀 있고 2분 넘게 컴퓨터를 쓰지 않으면 준비된 업데이트를 설치
                if app.pending.is_some() && app.main.is_none() && app.auto_update.load(Ordering::SeqCst) && platform::idle_seconds() >= 120 {
                    app.install_and_restart(control, false);
                }
            }
            Event::NewEvents(StartCause::ResumeTimeReached { .. }) => {}
            Event::UserEvent(UserEvent::Ipc(source, msg)) => app.handle_ipc(target, source, &msg),
            Event::UserEvent(UserEvent::Menu(id)) => app.handle_menu(target, &id, control),
            Event::UserEvent(UserEvent::Tray(TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. })) => {
                app.open_main(target, None);
            }
            Event::UserEvent(UserEvent::Tray(_)) => {}
            Event::UserEvent(UserEvent::ShowMain) => {
                // Haru를 다시 실행하면: 캘린더 창을 열고, 숨겨 둔 '일정' 위젯도 다시 보인다
                if app.widgets.get(&Kind::Agenda).is_some_and(|(w, _)| !w.is_visible()) {
                    app.set_widget_visible(Kind::Agenda, true);
                }
                app.open_main(target, None);
            }
            Event::UserEvent(UserEvent::Title(title)) => {
                if let Some((w, _)) = &app.main {
                    w.set_title(if title.trim().is_empty() { "Haru 캘린더" } else { title.as_str() });
                }
            }
            Event::UserEvent(UserEvent::WidgetTimeout) => {
                for (kind, (w, _)) in &app.widgets {
                    if app.wants(*kind) && !w.is_visible() {
                        w.set_visible(true);
                    }
                }
            }
            Event::UserEvent(UserEvent::ShowNote(id)) => {
                if let Some((w, _)) = app.notes.get(&id) {
                    if !w.is_visible() {
                        w.set_visible(true);
                    }
                }
            }
            Event::UserEvent(UserEvent::RestoreNotes) => {
                if !app.prefs.on_top {
                    for (w, _) in app.notes.values() {
                        if w.is_minimized() {
                            w.set_minimized(false);
                        }
                    }
                }
            }
            Event::UserEvent(UserEvent::RestoreWidget) => {
                for (kind, (w, _)) in &app.widgets {
                    if app.wants(*kind) && w.is_minimized() {
                        w.set_minimized(false);
                    }
                }
            }
            Event::WindowEvent { window_id, event, .. } => {
                // 바탕화면 메모 창
                if let Some(id) = app.notes.iter().find(|(_, (w, _))| w.id() == window_id).map(|(id, _)| *id) {
                    match event {
                        WindowEvent::CloseRequested => {
                            // Alt+F4: 바탕화면에서 떼기 (메모는 목록에 남는다)
                            app.close_note(id);
                            app.send_notes();
                        }
                        WindowEvent::Moved(_) => app.remember_note_geometry(id),
                        // 바탕화면에 고정이어도 누르면 맨 앞으로, 다른 창을 누르면 다시 아래로
                        WindowEvent::Focused(true) => app.raise(Source::Note(id)),
                        WindowEvent::Focused(false) => app.lower(Source::Note(id)),
                        WindowEvent::Resized(_) => {
                            let minimized = app.notes.get(&id).is_some_and(|(w, _)| w.is_minimized());
                            if minimized && !app.prefs.on_top {
                                // '바탕화면 보기'(Win+D)로 최소화돼도 메모는 다시 보이게
                                let p = app.proxy.clone();
                                std::thread::spawn(move || {
                                    std::thread::sleep(Duration::from_millis(250));
                                    let _ = p.send_event(UserEvent::RestoreNotes);
                                });
                            } else {
                                app.remember_note_geometry(id);
                            }
                        }
                        _ => {}
                    }
                    return;
                }
                // 바탕화면 위젯 ('일정'·'루틴')
                if let Some(kind) = app.widgets.iter().find(|(_, (w, _))| w.id() == window_id).map(|(k, _)| *k) {
                    match event {
                        WindowEvent::CloseRequested => app.set_widget_visible(kind, false),
                        WindowEvent::Moved(_) => app.remember_widget_geometry(kind),
                        // 바탕화면에 고정이어도 누르면 맨 앞으로, 다른 창을 누르면 다시 바탕화면 쪽으로
                        WindowEvent::Focused(true) => app.raise(Source::Widget(kind)),
                        WindowEvent::Focused(false) => app.lower(Source::Widget(kind)),
                        WindowEvent::Resized(_) => {
                            let minimized = app.widgets.get(&kind).is_some_and(|(w, _)| w.is_minimized());
                            if minimized && app.wants(kind) && !app.prefs.on_top {
                                // '바탕화면 보기'(Win+D)로 최소화돼도 위젯은 다시 보이게
                                let p = app.proxy.clone();
                                std::thread::spawn(move || {
                                    std::thread::sleep(Duration::from_millis(250));
                                    let _ = p.send_event(UserEvent::RestoreWidget);
                                });
                            } else {
                                app.remember_widget_geometry(kind);
                            }
                        }
                        _ => {}
                    }
                    return;
                }
                if app.main.as_ref().is_some_and(|(w, _)| w.id() == window_id) {
                    if let WindowEvent::CloseRequested = event {
                        // 창을 닫으면 WebView까지 정리해서 메모리를 돌려준다 (앱은 트레이에서 계속)
                        if let Some((window, webview)) = app.main.take() {
                            drop(webview);
                            drop(window);
                        }
                    }
                }
            }
            Event::MainEventsCleared => {
                if let Some(t) = app.prefs_dirty {
                    if t.elapsed() >= Duration::from_millis(700) {
                        app.prefs_dirty = None;
                        let _ = app.prefs.save(&app.data_dir);
                    }
                }
            }
            Event::LoopDestroyed => {
                let _ = app.prefs.save(&app.data_dir);
                let notes: Vec<(Window, WebView)> = app.notes.drain().map(|(_, x)| x).collect();
                let widgets: Vec<(Window, WebView)> = app.widgets.drain().map(|(_, x)| x).collect();
                for (window, webview) in app.main.take().into_iter().chain(widgets).chain(notes) {
                    drop(webview);
                    drop(window);
                }
                srv.shutdown();
                let _ = std::fs::remove_file(app.data_dir.join("desktop.port"));
            }
            _ => {}
        }
    });
}
