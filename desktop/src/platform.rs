//! 운영체제별 기능: 데이터 폴더, 한 번만 실행, 시작 프로그램, 알림, 오류 창.

use std::path::{Path, PathBuf};

/// 데이터 폴더: Windows는 %APPDATA%\Haru
pub fn data_dir() -> PathBuf {
    #[cfg(windows)]
    if let Some(a) = std::env::var_os("APPDATA") {
        return PathBuf::from(a).join("Haru");
    }
    #[cfg(target_os = "macos")]
    if let Some(h) = std::env::var_os("HOME") {
        return PathBuf::from(h).join("Library/Application Support/Haru");
    }
    if let Some(x) = std::env::var_os("XDG_DATA_HOME") {
        return PathBuf::from(x).join("haru");
    }
    if let Some(h) = std::env::var_os("HOME") {
        return PathBuf::from(h).join(".local/share/haru");
    }
    PathBuf::from("haru-data")
}

/// WebView2 캐시 같은 로밍할 필요 없는 파일: Windows는 %LOCALAPPDATA%\Haru
pub fn cache_dir() -> PathBuf {
    #[cfg(windows)]
    if let Some(a) = std::env::var_os("LOCALAPPDATA") {
        return PathBuf::from(a).join("Haru");
    }
    data_dir()
}

pub const AUTOSTART_SUPPORTED: bool = cfg!(windows);

#[cfg(windows)]
mod imp {
    use std::path::Path;

    use tauri_winrt_notification::{IconCrop, Sound, Toast};
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS};
    use windows_sys::Win32::System::SystemInformation::GetTickCount;
    use windows_sys::Win32::System::Threading::{CreateMutexW, OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        AllowSetForegroundWindow, MessageBoxW, ASFW_ANY, IDYES, MB_ICONERROR, MB_ICONQUESTION, MB_OK, MB_YESNO,
    };
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    const RUN_VALUE: &str = "Haru";
    const AUMID: &str = "Haru.Calendar";

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn already_running() -> bool {
        let name = wide("Local\\Haru.Calendar.Desktop");
        // 핸들은 프로세스가 끝날 때까지 유지 (닫지 않음)
        unsafe {
            let h = CreateMutexW(std::ptr::null(), 0, name.as_ptr());
            !h.is_null() && GetLastError() == ERROR_ALREADY_EXISTS
        }
    }

    /// 두 번째로 실행된 Haru가 이미 떠 있는 Haru에게 창을 앞으로 가져올 권한을 넘긴다
    pub fn allow_foreground() {
        unsafe {
            AllowSetForegroundWindow(ASFW_ANY);
        }
    }

    pub fn error_box(msg: &str) {
        let text = wide(msg);
        let caption = wide("Haru");
        unsafe {
            MessageBoxW(std::ptr::null_mut(), text.as_ptr(), caption.as_ptr(), MB_OK | MB_ICONERROR);
        }
    }

    pub fn confirm_box(msg: &str) -> bool {
        let text = wide(msg);
        let caption = wide("Haru");
        unsafe { MessageBoxW(std::ptr::null_mut(), text.as_ptr(), caption.as_ptr(), MB_YESNO | MB_ICONQUESTION) == IDYES }
    }

    /// 업데이트 뒤 새로 켠 Haru가 옛 Haru가 완전히 끝날 때까지 기다린다
    pub fn wait_for_pid(pid: u32, timeout: std::time::Duration) {
        unsafe {
            let h = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
            if h.is_null() {
                return;
            }
            WaitForSingleObject(h, timeout.as_millis().min(u128::from(u32::MAX - 1)) as u32);
            CloseHandle(h);
        }
    }

    /// 마지막으로 키보드·마우스를 쓴 뒤 지난 초
    pub fn idle_seconds() -> u64 {
        unsafe {
            let mut info = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
            if GetLastInputInfo(&mut info) == 0 {
                return 0;
            }
            u64::from(GetTickCount().wrapping_sub(info.dwTime)) / 1000
        }
    }

    fn exe_command() -> Option<String> {
        let exe = std::env::current_exe().ok()?;
        Some(format!("\"{}\" --autostart", exe.display()))
    }

    fn run_value() -> Option<String> {
        RegKey::predef(HKEY_CURRENT_USER).open_subkey(RUN_KEY).ok()?.get_value::<String, _>(RUN_VALUE).ok()
    }

    pub fn autostart_enabled() -> bool {
        run_value().is_some_and(|value| exe_command().is_some_and(|cmd| value.eq_ignore_ascii_case(&cmd)))
    }

    /// 시작 프로그램에 등록돼 있는데 실행 파일을 다른 폴더로 옮겼으면 새 경로로 고친다
    pub fn refresh_autostart_path() {
        if run_value().is_some() && !autostart_enabled() {
            let _ = set_autostart(true);
        }
    }

    pub fn set_autostart(on: bool) -> Result<(), String> {
        let (key, _) = RegKey::predef(HKEY_CURRENT_USER).create_subkey(RUN_KEY).map_err(|e| e.to_string())?;
        if on {
            let cmd = exe_command().ok_or("실행 파일 경로를 알 수 없습니다")?;
            key.set_value(RUN_VALUE, &cmd).map_err(|e| e.to_string())
        } else {
            match key.delete_value(RUN_VALUE) {
                Ok(()) => Ok(()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(e) => Err(e.to_string()),
            }
        }
    }

    /// 알림 센터에 'Haru 캘린더' 이름과 아이콘으로 표시되도록 등록
    fn register_app_id(icon: &Path) {
        let path = format!(r"Software\Classes\AppUserModelId\{AUMID}");
        if let Ok((key, _)) = RegKey::predef(HKEY_CURRENT_USER).create_subkey(path) {
            let _ = key.set_value("DisplayName", &"Haru 캘린더".to_string());
            if icon.exists() {
                let _ = key.set_value("IconUri", &icon.display().to_string());
            }
        }
    }

    pub fn notify(data_dir: &Path, title: &str, body: &str) {
        let icon = data_dir.join("icon.png");
        let (title, body) = (title.to_string(), body.to_string());
        std::thread::spawn(move || {
            register_app_id(&icon);
            let mut toast = Toast::new(AUMID).title(&title).text1(&body).sound(Some(Sound::Default));
            if icon.exists() {
                toast = toast.icon(&icon, IconCrop::Square, "Haru");
            }
            if toast.show().is_err() {
                let _ = Toast::new(Toast::POWERSHELL_APP_ID).title(&title).text1(&body).show();
            }
        });
    }
}

#[cfg(not(windows))]
mod imp {
    use std::path::Path;

    pub fn already_running() -> bool {
        false
    }
    pub fn allow_foreground() {}
    pub fn confirm_box(msg: &str) -> bool {
        eprintln!("{msg}");
        false
    }
    pub fn wait_for_pid(_pid: u32, _timeout: std::time::Duration) {}
    pub fn idle_seconds() -> u64 {
        0
    }
    pub fn error_box(msg: &str) {
        eprintln!("{msg}");
    }
    pub fn autostart_enabled() -> bool {
        false
    }
    pub fn set_autostart(_on: bool) -> Result<(), String> {
        Ok(())
    }
    pub fn refresh_autostart_path() {}
    pub fn notify(_data_dir: &Path, title: &str, body: &str) {
        eprintln!("[알림] {title}: {body}");
    }
}

pub fn already_running() -> bool {
    imp::already_running()
}

pub fn error_box(msg: &str) {
    imp::error_box(msg)
}

pub fn allow_foreground() {
    imp::allow_foreground()
}

pub fn confirm_box(msg: &str) -> bool {
    imp::confirm_box(msg)
}

pub fn wait_for_pid(pid: u32, timeout: std::time::Duration) {
    imp::wait_for_pid(pid, timeout)
}

pub fn idle_seconds() -> u64 {
    imp::idle_seconds()
}

pub fn autostart_enabled() -> bool {
    imp::autostart_enabled()
}

pub fn set_autostart(on: bool) -> Result<(), String> {
    imp::set_autostart(on)
}

pub fn refresh_autostart_path() {
    imp::refresh_autostart_path()
}

pub fn notify(data_dir: &Path, title: &str, body: &str) {
    imp::notify(data_dir, title, body)
}
