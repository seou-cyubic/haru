//! 자동 업데이트: 백그라운드에서 새 버전을 확인해 내려받아 두고, 쓰지 않을 때 바꿔 끼운 뒤 다시 시작한다.
//!
//! 받을 곳은 GitHub 저장소의 최신 릴리스(`latest.json`)다. 저장소는 빌드할 때 `HARU_UPDATE_REPO`로 정하고,
//! 데이터 폴더의 `.env`에서 `HARU_UPDATE_REPO=owner/repo` 또는 `HARU_UPDATE_URL=매니페스트 주소`로 바꿀 수 있다.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use haru_update::{github_channel, net, Ready, Version};
use serde::{Deserialize, Serialize};

pub const CURRENT: &str = env!("CARGO_PKG_VERSION");
/// 자동 확인 간격
const EVERY: Duration = Duration::from_secs(6 * 3600);

pub fn current() -> Version {
    Version::parse(CURRENT).expect("package version")
}

#[derive(Clone, Debug)]
pub struct Channel {
    pub manifest: String,
    pub prefix: Option<String>,
}

pub fn channel() -> Option<Channel> {
    if let Some(url) = std::env::var("HARU_UPDATE_URL").ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        return Some(Channel { manifest: url, prefix: None });
    }
    let repo = std::env::var("HARU_UPDATE_REPO")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| option_env!("HARU_UPDATE_REPO").map(str::to_string))?;
    let (manifest, prefix) = github_channel(&repo)?;
    Some(Channel { manifest, prefix: Some(prefix) })
}

#[derive(Debug)]
pub enum Outcome {
    Ready(Ready),
    UpToDate,
    Failed(String),
}

pub fn staging_dir() -> PathBuf {
    crate::platform::cache_dir().join("updates")
}

/// 한 번 확인 (다른 스레드에서). 끝나면 done(결과)을 부른다.
pub fn check(busy: Arc<AtomicBool>, done: impl Fn(Outcome) + Send + 'static) {
    if busy.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || {
        let outcome = match channel() {
            None => Outcome::Failed("업데이트를 받을 곳이 정해지지 않았습니다".into()),
            Some(ch) => match net::check_and_download(&ch.manifest, ch.prefix.as_deref(), current(), &staging_dir()) {
                Ok(Some(r)) => Outcome::Ready(r),
                Ok(None) => Outcome::UpToDate,
                Err(e) => Outcome::Failed(e),
            },
        };
        busy.store(false, Ordering::SeqCst);
        done(outcome);
    });
}

fn stamp_path() -> PathBuf {
    crate::platform::cache_dir().join("update-check")
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

fn due() -> bool {
    let last = std::fs::read_to_string(stamp_path()).ok().and_then(|s| s.trim().parse::<u64>().ok()).unwrap_or(0);
    now_secs().saturating_sub(last) >= EVERY.as_secs()
}

/// 켜져 있는 동안 6시간마다 (켠 직후 1분 뒤 첫 확인) 새 버전을 확인한다
pub fn schedule(enabled: Arc<AtomicBool>, busy: Arc<AtomicBool>, done: impl Fn(Outcome) + Send + Clone + 'static) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(60));
        loop {
            if enabled.load(Ordering::SeqCst) && due() && channel().is_some() {
                let _ = std::fs::create_dir_all(crate::platform::cache_dir());
                let _ = std::fs::write(stamp_path(), now_secs().to_string());
                check(busy.clone(), done.clone());
            }
            // 절전에서 깨어난 뒤에도 늦지 않게 짧게 자고 시계를 다시 본다
            std::thread::sleep(Duration::from_secs(600));
        }
    });
}

/// 업데이트 뒤 새 버전이 띄울 안내 (데이터 폴더의 update-done.json)
#[derive(Debug, Serialize, Deserialize)]
pub struct Done {
    pub from: String,
    pub to: String,
    #[serde(default)]
    pub notes: String,
}

fn done_path(data_dir: &Path) -> PathBuf {
    data_dir.join("update-done.json")
}

/// 실행 파일을 바꿔 끼운다 (다시 시작은 부르는 쪽에서)
pub fn install(ready: &Ready, data_dir: &Path) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| format!("실행 파일 위치를 알 수 없습니다: {e}"))?;
    haru_update::install(&exe, &ready.path)?;
    let _ = std::fs::remove_file(&ready.path);
    let done = Done { from: CURRENT.into(), to: ready.version.to_string(), notes: ready.notes.clone() };
    let _ = std::fs::write(done_path(data_dir), serde_json::to_vec(&done).unwrap_or_default());
    Ok(())
}

/// 새 버전으로 처음 켰을 때: 안내 내용을 꺼내고 옛 파일을 정리한다
pub fn take_done(data_dir: &Path) -> Option<Done> {
    let path = done_path(data_dir);
    let done: Done = serde_json::from_slice(&std::fs::read(&path).ok()?).ok()?;
    let _ = std::fs::remove_file(&path);
    (done.to == CURRENT).then_some(done)
}

pub fn cleanup_old_exe() {
    if let Ok(exe) = std::env::current_exe() {
        haru_update::cleanup(&exe);
    }
}

/// 안내 글의 첫 줄 (알림에 넣을 만큼만)
pub fn first_line(notes: &str) -> String {
    let line = notes
        .lines()
        .map(|l| l.trim().trim_start_matches(['-', '*', '•']).trim())
        .find(|l| !l.is_empty() && !l.starts_with('#'))
        .unwrap_or("");
    let mut s: String = line.chars().take(90).collect();
    if line.chars().count() > 90 {
        s.push('…');
    }
    s
}
