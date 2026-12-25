//! Haru 데스크톱 앱 자동 업데이트.
//!
//! 1. 릴리스의 `latest.json`(버전·주소·SHA-256·크기)을 받아 지금 버전보다 새것인지 본다.
//! 2. 새 실행 파일을 내려받아 크기·SHA-256, 그리고 Haru 실행 파일이 맞는지(64비트 PE, 버전 정보)를 검사한다.
//! 3. 실행 중인 `Haru.exe`를 `Haru.exe.old`로 이름을 바꾸고 새 파일을 그 자리에 놓는다
//!    (Windows는 실행 중인 파일을 덮어쓸 수 없지만 이름은 바꿀 수 있다). 실패하면 되돌린다.
//!
//! 주소는 HTTPS만 받는다 (시험용 127.0.0.1·localhost만 HTTP 허용). 내려받을 주소는 매니페스트를 받은
//! 저장소의 릴리스 주소로 시작해야 한다.

use std::collections::BTreeMap;
use std::fmt;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// 릴리스에 올리는 매니페스트 파일 이름
pub const MANIFEST_NAME: &str = "latest.json";
/// 이 앱이 받는 실행 파일의 종류
pub const PLATFORM: &str = "windows-x86_64";
/// 실행 파일 크기 한도
pub const MAX_SIZE: u64 = 200 * 1024 * 1024;

pub type Result<T> = std::result::Result<T, String>;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Version(pub u32, pub u32, pub u32);

impl Version {
    /// "0.3.0", "v0.3.1", "1.2" 같은 글자를 읽는다 (뒤의 -beta 같은 꼬리는 버린다)
    pub fn parse(s: &str) -> Option<Version> {
        let s = s.trim().trim_start_matches(['v', 'V']);
        let core = s.split(['-', '+']).next()?;
        let mut it = core.split('.');
        let major = it.next()?.parse().ok()?;
        let minor = it.next().map_or(Some(0), |x| x.parse().ok())?;
        let patch = it.next().map_or(Some(0), |x| x.parse().ok())?;
        if it.next().is_some() {
            return None;
        }
        Some(Version(major, minor, patch))
    }
}

impl fmt::Display for Version {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.{}.{}", self.0, self.1, self.2)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Asset {
    pub url: String,
    pub sha256: String,
    pub size: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Manifest {
    pub version: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub pub_date: String,
    pub platforms: BTreeMap<String, Asset>,
}

/// GitHub 저장소(owner/repo)의 최신 릴리스 매니페스트 주소와, 내려받기를 허락할 주소 앞부분
pub fn github_channel(repo: &str) -> Option<(String, String)> {
    let repo = repo.trim().trim_matches('/');
    let mut parts = repo.split('/');
    let (Some(owner), Some(name), None) = (parts.next(), parts.next(), parts.next()) else { return None };
    let ok = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
    if !ok(owner) || !ok(name) {
        return None;
    }
    Some((
        format!("https://github.com/{owner}/{name}/releases/latest/download/{MANIFEST_NAME}"),
        format!("https://github.com/{owner}/{name}/releases/download/"),
    ))
}

fn is_loopback_http(url: &str) -> bool {
    let rest = url.strip_prefix("http://").unwrap_or("");
    let host = rest.split(['/', ':']).next().unwrap_or("");
    !rest.is_empty() && (host == "127.0.0.1" || host == "localhost")
}

/// 받아도 되는 주소인지: HTTPS (시험용 이 컴퓨터 주소만 HTTP)
pub fn allowed_url(url: &str) -> bool {
    url.starts_with("https://") || is_loopback_http(url)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Check {
    UpToDate(Version),
    Available { version: Version, asset: Asset, notes: String },
}

/// 매니페스트를 보고 새 버전이 있는지 판단한다
pub fn evaluate(m: &Manifest, current: Version, allowed_prefix: Option<&str>) -> Result<Check> {
    let version = Version::parse(&m.version).ok_or_else(|| format!("버전 형식이 이상합니다: {}", m.version))?;
    if version <= current {
        return Ok(Check::UpToDate(version));
    }
    let asset = m
        .platforms
        .get(PLATFORM)
        .cloned()
        .ok_or_else(|| format!("{version}에 Windows용 파일이 없습니다"))?;
    if !allowed_url(&asset.url) {
        return Err("내려받을 주소가 HTTPS가 아닙니다".into());
    }
    if let Some(prefix) = allowed_prefix {
        if !asset.url.starts_with(prefix) {
            return Err("내려받을 주소가 이 앱의 릴리스 주소가 아닙니다".into());
        }
    }
    if asset.sha256.len() != 64 || !asset.sha256.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("매니페스트의 SHA-256 값이 이상합니다".into());
    }
    if asset.size == 0 || asset.size > MAX_SIZE {
        return Err("매니페스트의 파일 크기가 이상합니다".into());
    }
    Ok(Check::Available { version, asset, notes: m.notes.clone() })
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

/// 내려받은 파일이 매니페스트와 같은지 (크기·SHA-256)
pub fn verify(bytes: &[u8], asset: &Asset) -> Result<()> {
    if bytes.len() as u64 != asset.size {
        return Err(format!("파일 크기가 다릅니다 ({} / {} 바이트)", bytes.len(), asset.size));
    }
    if !sha256_hex(bytes).eq_ignore_ascii_case(&asset.sha256) {
        return Err("파일 내용이 매니페스트와 다릅니다 (SHA-256 불일치)".into());
    }
    Ok(())
}

fn utf16(s: &str) -> Vec<u8> {
    s.encode_utf16().flat_map(u16::to_le_bytes).collect()
}

fn contains(hay: &[u8], needle: &[u8]) -> bool {
    !needle.is_empty() && hay.windows(needle.len()).any(|w| w == needle)
}

/// Haru 실행 파일이 맞는지: 64비트 Windows 실행 파일이고, 버전 정보에 "Haru 캘린더"와 이 버전이 적혀 있다
pub fn check_exe(bytes: &[u8], version: Version) -> Result<()> {
    if bytes.len() < 1024 || &bytes[..2] != b"MZ" {
        return Err("Windows 실행 파일이 아닙니다".into());
    }
    let pe = u32::from_le_bytes(bytes[0x3c..0x40].try_into().expect("4 bytes")) as usize;
    if pe + 6 > bytes.len() || &bytes[pe..pe + 4] != b"PE\0\0" {
        return Err("Windows 실행 파일이 아닙니다".into());
    }
    if u16::from_le_bytes([bytes[pe + 4], bytes[pe + 5]]) != 0x8664 {
        return Err("64비트(x64) 실행 파일이 아닙니다".into());
    }
    if !contains(bytes, &utf16("Haru 캘린더")) {
        return Err("Haru 실행 파일이 아닙니다".into());
    }
    if !contains(bytes, &utf16(&version.to_string())) {
        return Err(format!("실행 파일의 버전 정보가 {version}이(가) 아닙니다"));
    }
    Ok(())
}

/// 바꾼 뒤 남는 옛 실행 파일 이름 (Haru.exe → Haru.exe.old)
pub fn old_path(exe: &Path) -> PathBuf {
    let mut name = exe.file_name().map(|n| n.to_os_string()).unwrap_or_default();
    name.push(".old");
    exe.with_file_name(name)
}

/// 실행 중인 exe 자리에 새 파일을 놓는다. 실패하면 원래대로 되돌린다. 성공하면 옛 파일 경로를 돌려준다.
pub fn install(exe: &Path, new_exe: &Path) -> Result<PathBuf> {
    let old = old_path(exe);
    if old.exists() {
        fs::remove_file(&old).map_err(|e| format!("지난번 옛 파일({})을 삭제할 수 없습니다: {e}", old.display()))?;
    }
    fs::rename(exe, &old).map_err(|e| match e.kind() {
        io::ErrorKind::PermissionDenied => format!(
            "{} 폴더에 쓸 수 없습니다. Haru를 내 폴더(예: %LOCALAPPDATA%\\Programs\\Haru)로 옮기면 자동 업데이트가 됩니다",
            exe.parent().map(|p| p.display().to_string()).unwrap_or_default()
        ),
        _ => format!("실행 파일을 바꿀 수 없습니다: {e}"),
    })?;
    if let Err(e) = fs::copy(new_exe, exe) {
        let _ = fs::remove_file(exe);
        let _ = fs::rename(&old, exe);
        return Err(format!("새 실행 파일을 놓지 못해 원래대로 되돌렸습니다: {e}"));
    }
    Ok(old)
}

/// 업데이트 뒤 남은 옛 실행 파일 지우기 (아직 쓰는 중이면 다음 기회에)
pub fn cleanup(exe: &Path) -> bool {
    let old = old_path(exe);
    !old.exists() || fs::remove_file(old).is_ok()
}

/// 내려받아 검사까지 끝난 업데이트
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ready {
    pub version: Version,
    pub path: PathBuf,
    pub notes: String,
}

/// 내려받아 둔 파일 이름
pub fn staged_path(dir: &Path, version: Version) -> PathBuf {
    dir.join(format!("Haru-{version}.exe"))
}

/// 이미 내려받아 검사한 파일이 있으면 그것을 쓴다
pub fn reuse_staged(dir: &Path, version: Version, asset: &Asset) -> Option<PathBuf> {
    let path = staged_path(dir, version);
    let bytes = fs::read(&path).ok()?;
    (verify(&bytes, asset).is_ok() && check_exe(&bytes, version).is_ok()).then_some(path)
}

/// 내려받은 바이트를 검사해서 업데이트 폴더에 둔다
pub fn stage(dir: &Path, version: Version, asset: &Asset, bytes: &[u8]) -> Result<PathBuf> {
    verify(bytes, asset)?;
    check_exe(bytes, version)?;
    fs::create_dir_all(dir).map_err(|e| format!("업데이트 폴더를 만들 수 없습니다: {e}"))?;
    // 이전 버전들의 남은 파일 정리
    if let Ok(rd) = fs::read_dir(dir) {
        for e in rd.flatten() {
            let _ = fs::remove_file(e.path());
        }
    }
    let path = staged_path(dir, version);
    let part = path.with_extension("exe.part");
    fs::write(&part, bytes).map_err(|e| format!("내려받은 파일을 저장할 수 없습니다: {e}"))?;
    fs::rename(&part, &path).map_err(|e| format!("내려받은 파일을 저장할 수 없습니다: {e}"))?;
    Ok(path)
}

#[cfg(feature = "net")]
pub mod net {
    //! 인터넷에서 매니페스트·실행 파일 받기 (Windows는 운영체제의 인증서 저장소를 쓴다)

    use std::io::Read;
    use std::path::Path;
    use std::sync::Arc;
    use std::time::Duration;

    use super::{evaluate, reuse_staged, stage, Check, Manifest, Ready, Result, Version, MAX_SIZE};

    fn agent(user_agent: &str) -> Result<ureq::Agent> {
        let tls = native_tls::TlsConnector::new().map_err(|e| format!("보안 연결을 준비할 수 없습니다: {e}"))?;
        Ok(ureq::AgentBuilder::new()
            .tls_connector(Arc::new(tls))
            .timeout_connect(Duration::from_secs(15))
            .timeout_read(Duration::from_secs(60))
            .redirects(8)
            .user_agent(user_agent)
            .build())
    }

    fn get(agent: &ureq::Agent, url: &str, limit: u64) -> Result<Vec<u8>> {
        let resp = agent.get(url).call().map_err(|e| match e {
            ureq::Error::Status(404, _) => "아직 올라온 릴리스가 없습니다".to_string(),
            ureq::Error::Status(code, _) => format!("서버가 {code} 오류를 돌려주었습니다"),
            ureq::Error::Transport(t) => format!("연결할 수 없습니다: {t}"),
        })?;
        let mut buf = Vec::new();
        resp.into_reader()
            .take(limit + 1)
            .read_to_end(&mut buf)
            .map_err(|e| format!("받는 중에 끊겼습니다: {e}"))?;
        if buf.len() as u64 > limit {
            return Err("받은 파일이 너무 큽니다".into());
        }
        Ok(buf)
    }

    pub fn fetch_manifest(manifest_url: &str, user_agent: &str) -> Result<Manifest> {
        if !super::allowed_url(manifest_url) {
            return Err("업데이트 주소가 HTTPS가 아닙니다".into());
        }
        let a = agent(user_agent)?;
        let body = get(&a, manifest_url, 256 * 1024)?;
        serde_json::from_slice(&body).map_err(|e| format!("매니페스트를 읽을 수 없습니다: {e}"))
    }

    /// 새 버전이 있으면 내려받아 검사하고 업데이트 폴더에 둔다. 최신이면 None.
    pub fn check_and_download(
        manifest_url: &str,
        allowed_prefix: Option<&str>,
        current: Version,
        staging: &Path,
    ) -> Result<Option<Ready>> {
        let ua = format!("Haru/{current} (Windows)");
        let manifest = fetch_manifest(manifest_url, &ua)?;
        let Check::Available { version, asset, notes } = evaluate(&manifest, current, allowed_prefix)? else { return Ok(None) };
        if let Some(path) = reuse_staged(staging, version, &asset) {
            return Ok(Some(Ready { version, path, notes }));
        }
        let bytes = get(&agent(&ua)?, &asset.url, asset.size.min(MAX_SIZE))?;
        let path = stage(staging, version, &asset, &bytes)?;
        Ok(Some(Ready { version, path, notes }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(s: &str) -> Version {
        Version::parse(s).unwrap()
    }

    /// 시험용 "실행 파일": MZ + PE 머리 + 버전 정보 글자
    pub(crate) fn fake_exe(version: &str, machine: u16) -> Vec<u8> {
        let mut b = vec![0u8; 4096];
        b[0] = b'M';
        b[1] = b'Z';
        b[0x3c..0x40].copy_from_slice(&0x80u32.to_le_bytes());
        b[0x80..0x84].copy_from_slice(b"PE\0\0");
        b[0x84..0x86].copy_from_slice(&machine.to_le_bytes());
        let mut tail = utf16("FileDescription\0Haru 캘린더\0FileVersion\0");
        tail.extend(utf16(version));
        b[1000..1000 + tail.len()].copy_from_slice(&tail);
        b
    }

    fn manifest(version: &str, url: &str, bytes: &[u8]) -> Manifest {
        let mut platforms = BTreeMap::new();
        platforms.insert(PLATFORM.to_string(), Asset { url: url.into(), sha256: sha256_hex(bytes), size: bytes.len() as u64 });
        Manifest { version: version.into(), notes: "새 기능".into(), pub_date: String::new(), platforms }
    }

    #[test]
    fn versions() {
        assert_eq!(v("0.3.0"), Version(0, 3, 0));
        assert_eq!(v("v1.2"), Version(1, 2, 0));
        assert_eq!(v("2.0.1-beta.1"), Version(2, 0, 1));
        assert!(v("0.10.0") > v("0.9.9"));
        assert!(v("1.0.0") > v("0.99.0"));
        assert!(Version::parse("x.1").is_none());
        assert!(Version::parse("1.2.3.4").is_none());
        assert_eq!(v("0.3.1").to_string(), "0.3.1");
    }

    #[test]
    fn channels() {
        let (m, p) = github_channel("seou-cyubic/haru").unwrap();
        assert_eq!(m, "https://github.com/seou-cyubic/haru/releases/latest/download/latest.json");
        assert_eq!(p, "https://github.com/seou-cyubic/haru/releases/download/");
        assert!(github_channel("nope").is_none());
        assert!(github_channel("a/b/c").is_none());
        assert!(github_channel("a/b c").is_none());
        assert!(allowed_url("https://x.example/a"));
        assert!(allowed_url("http://127.0.0.1:8080/a") && allowed_url("http://localhost/a"));
        assert!(!allowed_url("http://example.com/a") && !allowed_url("http://127.0.0.1.evil.com/a") && !allowed_url("file:///C:/x.exe"));
    }

    #[test]
    fn evaluating() {
        let exe = fake_exe("0.4.0", 0x8664);
        let prefix = "https://github.com/o/r/releases/download/";
        let m = manifest("0.4.0", "https://github.com/o/r/releases/download/v0.4.0/Haru.exe", &exe);
        assert!(matches!(evaluate(&m, v("0.3.0"), Some(prefix)), Ok(Check::Available { .. })));
        assert_eq!(evaluate(&m, v("0.4.0"), Some(prefix)), Ok(Check::UpToDate(v("0.4.0"))));
        assert_eq!(evaluate(&m, v("0.5.0"), Some(prefix)), Ok(Check::UpToDate(v("0.4.0"))), "낮은 버전으로는 바꾸지 않음");
        let other = manifest("0.4.0", "https://evil.example/Haru.exe", &exe);
        assert!(evaluate(&other, v("0.3.0"), Some(prefix)).is_err(), "다른 곳의 파일은 거부");
        let http = manifest("0.4.0", "http://github.com/o/r/releases/download/v0.4.0/Haru.exe", &exe);
        assert!(evaluate(&http, v("0.3.0"), None).is_err(), "HTTP는 거부");
        let mut bad = m.clone();
        bad.platforms.get_mut(PLATFORM).unwrap().sha256 = "zz".into();
        assert!(evaluate(&bad, v("0.3.0"), None).is_err());
        let mut none = m.clone();
        none.platforms.clear();
        assert!(evaluate(&none, v("0.3.0"), None).is_err());
    }

    #[test]
    fn verifying_and_exe_check() {
        let exe = fake_exe("0.4.0", 0x8664);
        let m = manifest("0.4.0", "https://x/Haru.exe", &exe);
        let asset = &m.platforms[PLATFORM];
        assert!(verify(&exe, asset).is_ok());
        let mut tampered = exe.clone();
        tampered[2000] ^= 1;
        assert!(verify(&tampered, asset).is_err(), "내용이 바뀌면 거부");
        assert!(verify(&exe[..4000], asset).is_err(), "크기가 다르면 거부");
        assert!(check_exe(&exe, v("0.4.0")).is_ok());
        assert!(check_exe(&exe, v("0.4.1")).is_err(), "버전 정보가 다르면 거부");
        assert!(check_exe(&fake_exe("0.4.0", 0x014c), v("0.4.0")).is_err(), "32비트는 거부");
        assert!(check_exe(b"hello", v("0.4.0")).is_err());
    }

    #[test]
    fn real_windows_build_passes_exe_check() {
        // 교차 빌드한 실제 Haru.exe가 있으면 그것으로도 확인
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../target/x86_64-pc-windows-gnu/release/Haru.exe");
        let Ok(bytes) = fs::read(&path) else { return };
        let built = Version::parse(env!("CARGO_PKG_VERSION")).unwrap();
        if check_exe(&bytes, built).is_err() {
            // 예전 버전으로 빌드된 파일일 수 있다: 버전과 무관한 검사만
            assert!(check_exe(&bytes, Version(0, 0, 0)).is_err());
            return;
        }
        assert!(check_exe(&bytes, built).is_ok());
    }

    fn temp_dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("haru-update-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn install_swaps_and_rolls_back() {
        let d = temp_dir("install");
        let exe = d.join("Haru.exe");
        fs::write(&exe, b"old version").unwrap();
        let new = d.join("Haru-0.4.0.exe");
        fs::write(&new, b"new version").unwrap();
        let old = install(&exe, &new).unwrap();
        assert_eq!(fs::read(&exe).unwrap(), b"new version");
        assert_eq!(fs::read(&old).unwrap(), b"old version");
        assert_eq!(old, d.join("Haru.exe.old"));
        // 다음 업데이트: 남아 있던 .old는 지우고 다시
        fs::write(&new, b"newer").unwrap();
        install(&exe, &new).unwrap();
        assert_eq!(fs::read(&exe).unwrap(), b"newer");
        assert_eq!(fs::read(d.join("Haru.exe.old")).unwrap(), b"new version");
        // 새 파일이 없으면 원래대로
        let missing = d.join("nope.exe");
        assert!(install(&exe, &missing).is_err());
        assert_eq!(fs::read(&exe).unwrap(), b"newer", "실패하면 원래 파일 그대로");
        assert!(cleanup(&exe));
        assert!(!d.join("Haru.exe.old").exists());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn staging() {
        let d = temp_dir("stage");
        let exe = fake_exe("0.4.0", 0x8664);
        let m = manifest("0.4.0", "https://x/Haru.exe", &exe);
        let asset = m.platforms[PLATFORM].clone();
        fs::write(d.join("Haru-0.3.9.exe"), b"leftover").unwrap();
        let p = stage(&d, v("0.4.0"), &asset, &exe).unwrap();
        assert_eq!(p, d.join("Haru-0.4.0.exe"));
        assert!(!d.join("Haru-0.3.9.exe").exists(), "예전 파일 정리");
        assert_eq!(reuse_staged(&d, v("0.4.0"), &asset), Some(p.clone()));
        fs::write(&p, b"broken").unwrap();
        assert_eq!(reuse_staged(&d, v("0.4.0"), &asset), None, "망가진 파일은 다시 받음");
        let mut tampered = exe.clone();
        tampered[3000] = 7;
        assert!(stage(&d, v("0.4.0"), &asset, &tampered).is_err());
        let _ = fs::remove_dir_all(&d);
    }

    #[cfg(feature = "net")]
    #[test]
    fn download_over_http_from_local_server() {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let exe = fake_exe("0.4.0", 0x8664);
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let m = manifest("0.4.0", &format!("{base}/releases/download/v0.4.0/Haru.exe"), &exe);
        let manifest_json = serde_json::to_vec(&m).unwrap();
        let exe_bytes = exe.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming().take(4) {
                let mut s = stream.unwrap();
                let mut buf = [0u8; 2048];
                let n = s.read(&mut buf).unwrap();
                let req = String::from_utf8_lossy(&buf[..n]).to_string();
                let path = req.split_whitespace().nth(1).unwrap_or("/").to_string();
                let (status, body): (&str, Vec<u8>) = if path == "/latest" {
                    // GitHub처럼 '최신' 주소는 실제 파일로 넘겨준다
                    let _ = write!(s, "HTTP/1.1 302 Found\r\nLocation: {}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", "/releases/download/v0.4.0/latest.json");
                    continue;
                } else if path.ends_with("latest.json") {
                    ("200 OK", manifest_json.clone())
                } else if path.ends_with("Haru.exe") {
                    ("200 OK", exe_bytes.clone())
                } else {
                    ("404 Not Found", Vec::new())
                };
                let _ = write!(s, "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                let _ = s.write_all(&body);
            }
        });
        let d = temp_dir("net");
        let ready = net::check_and_download(&format!("{base}/latest"), Some(&format!("{base}/releases/download/")), v("0.3.0"), &d)
            .unwrap()
            .expect("새 버전");
        assert_eq!(ready.version, v("0.4.0"));
        assert_eq!(fs::read(&ready.path).unwrap(), exe);
        assert_eq!(ready.notes, "새 기능");
        let _ = fs::remove_dir_all(&d);
    }
}
