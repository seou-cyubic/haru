//! 환경 변수 설정. 실행 폴더의 `.env` 파일도 읽는다 (이미 설정된 환경 변수가 우선).

use std::env;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AuthMode {
    /// 개인용: 로그인 없이 단일 사용자
    Single,
    /// 배포용: 회원가입/로그인
    Multi,
}

#[derive(Clone, Debug)]
pub struct Config {
    pub bind: String,
    pub database_url: String,
    pub auth_mode: AuthMode,
    pub allow_signup: bool,
    pub cookie_secure: bool,
    pub session_days: i64,
}

fn var(key: &str) -> Option<String> {
    env::var(key)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

fn flag(key: &str, default: bool) -> bool {
    match var(key).as_deref().map(str::to_ascii_lowercase).as_deref() {
        Some("1" | "true" | "yes" | "on") => true,
        Some("0" | "false" | "no" | "off") => false,
        _ => default,
    }
}

/// 아주 단순한 .env 로더 (KEY=VALUE, # 주석, 따옴표 제거)
pub fn load_dotenv() {
    let Ok(text) = std::fs::read_to_string(".env") else {
        return;
    };
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            let k = k.trim();
            let v = v.trim().trim_matches('"').trim_matches('\'');
            if env::var_os(k).is_none() {
                // 단일 스레드인 시작 시점에서만 호출된다.
                env::set_var(k, v);
            }
        }
    }
}

impl Config {
    pub fn from_env() -> Self {
        let auth_mode = match var("HARU_AUTH")
            .as_deref()
            .map(str::to_ascii_lowercase)
            .as_deref()
        {
            Some("multi" | "accounts" | "login") => AuthMode::Multi,
            _ => AuthMode::Single,
        };
        Config {
            bind: var("HARU_BIND").unwrap_or_else(|| "127.0.0.1:3000".into()),
            database_url: var("HARU_DATABASE").unwrap_or_else(|| "sqlite://data/haru.db".into()),
            auth_mode,
            allow_signup: flag("HARU_ALLOW_SIGNUP", true),
            cookie_secure: flag("HARU_COOKIE_SECURE", false),
            session_days: var("HARU_SESSION_DAYS")
                .and_then(|v| v.parse().ok())
                .unwrap_or(30)
                .clamp(1, 365),
        }
    }
}
