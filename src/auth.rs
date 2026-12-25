//! 인증: 단일 사용자 모드(로그인 없음)와 다중 사용자 모드(아이디/비밀번호 + 세션 쿠키).
//! 비밀번호는 Argon2id로 해시, 세션 토큰은 SHA-256 해시만 DB에 저장한다.

use std::time::{Duration as StdDuration, Instant};

use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::Argon2;
use axum::extract::{FromRequestParts, State};
use axum::http::{header, request::Parts, HeaderMap, HeaderValue};
use axum::response::{IntoResponse, Response};
use axum::Json;
use chrono::{Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::SqlitePool;

use crate::config::AuthMode;
use crate::db;
use crate::error::{bad, ApiJson, AppError, AppResult};
use crate::state::AppState;
use crate::util::{now_iso, random_token, sha256_hex};

pub const SESSION_COOKIE: &str = "haru_session";
const MAX_FAILURES: u32 = 8;
const FAILURE_WINDOW: StdDuration = StdDuration::from_secs(15 * 60);

#[derive(Clone, Debug, Serialize)]
pub struct CurrentUser {
    pub id: i64,
    pub username: String,
}

fn cookie_value<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .map(str::trim)
        .find_map(|kv| {
            kv.strip_prefix(name)
                .and_then(|rest| rest.strip_prefix('='))
        })
}

async fn user_from_headers(st: &AppState, headers: &HeaderMap) -> AppResult<Option<CurrentUser>> {
    if let Some(local) = &st.local_user {
        return Ok(Some(local.clone()));
    }
    let Some(token) = cookie_value(headers, SESSION_COOKIE) else {
        return Ok(None);
    };
    let row: Option<(i64, String)> = sqlx::query_as(
        "SELECT u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id \
         WHERE s.token_hash = ? AND s.expires_at > ?",
    )
    .bind(sha256_hex(token))
    .bind(now_iso())
    .fetch_optional(&st.db)
    .await?;
    Ok(row.map(|(id, username)| CurrentUser { id, username }))
}

impl FromRequestParts<AppState> for CurrentUser {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, st: &AppState) -> Result<Self, Self::Rejection> {
        user_from_headers(st, &parts.headers)
            .await?
            .ok_or(AppError::Unauthorized)
    }
}

pub fn hash_password(password: &str) -> Result<String, String> {
    let mut salt_bytes = [0u8; 16];
    getrandom::fill(&mut salt_bytes).map_err(|e| e.to_string())?;
    let salt = SaltString::encode_b64(&salt_bytes).map_err(|e| e.to_string())?;
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| e.to_string())
}

fn verify_password(password: &str, hash: &str) -> bool {
    PasswordHash::new(hash)
        .map(|h| {
            Argon2::default()
                .verify_password(password.as_bytes(), &h)
                .is_ok()
        })
        .unwrap_or(false)
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> AppResult<T> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))
}

fn validate_username(name: &str) -> AppResult<String> {
    let name = name.trim();
    let len = name.chars().count();
    if !(2..=32).contains(&len)
        || !name
            .chars()
            .all(|c| c.is_alphanumeric() || "_.-".contains(c))
    {
        return Err(bad("아이디는 2~32자의 문자, 숫자, 기호(_ . -)만 사용할 수 있습니다"));
    }
    Ok(name.to_string())
}

fn validate_password(pw: &str) -> AppResult<()> {
    let len = pw.chars().count();
    if !(8..=128).contains(&len) {
        return Err(bad("비밀번호는 8자 이상이어야 합니다"));
    }
    Ok(())
}

async fn create_session(st: &AppState, user_id: i64) -> AppResult<String> {
    let token = random_token();
    let expires = (Utc::now() + Duration::days(st.cfg.session_days))
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string();
    sqlx::query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
        .bind(sha256_hex(&token))
        .bind(user_id)
        .bind(expires)
        .execute(&st.db)
        .await?;
    Ok(token)
}

fn session_cookie(st: &AppState, token: &str, max_age: i64) -> HeaderValue {
    let secure = if st.cfg.cookie_secure { "; Secure" } else { "" };
    HeaderValue::from_str(&format!(
        "{SESSION_COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age}{secure}"
    ))
    .expect("valid cookie")
}

#[derive(Serialize)]
pub struct MeResponse {
    mode: &'static str,
    allow_signup: bool,
    user: Option<CurrentUser>,
}

pub async fn me(State(st): State<AppState>, headers: HeaderMap) -> AppResult<Json<MeResponse>> {
    let user = user_from_headers(&st, &headers).await?;
    Ok(Json(MeResponse {
        mode: if st.cfg.auth_mode == AuthMode::Single {
            "single"
        } else {
            "multi"
        },
        allow_signup: st.cfg.allow_signup && st.cfg.auth_mode == AuthMode::Multi,
        user,
    }))
}

#[derive(Deserialize)]
pub struct Credentials {
    username: String,
    password: String,
}

pub async fn signup(
    State(st): State<AppState>,
    ApiJson(c): ApiJson<Credentials>,
) -> AppResult<Response> {
    if st.cfg.auth_mode == AuthMode::Single {
        return Err(bad(
            "단일 사용자 모드에서는 가입할 수 없습니다 (HARU_AUTH=multi 필요)",
        ));
    }
    if !st.cfg.allow_signup {
        return Err(AppError::Forbidden("회원가입이 닫혀 있습니다".into()));
    }
    let username = validate_username(&c.username)?;
    validate_password(&c.password)?;
    let pw = c.password.clone();
    let hash = blocking(move || hash_password(&pw))
        .await?
        .map_err(AppError::Internal)?;
    let res = sqlx::query("INSERT INTO users (username, password_hash) VALUES (?, ?)")
        .bind(&username)
        .bind(&hash)
        .execute(&st.db)
        .await;
    let user_id = match res {
        Ok(r) => r.last_insert_rowid(),
        Err(sqlx::Error::Database(e)) if e.is_unique_violation() => {
            return Err(AppError::Conflict("이미 사용 중인 아이디입니다".into()))
        }
        Err(e) => return Err(e.into()),
    };
    db::ensure_user_defaults(&st.db, user_id).await?;
    let token = create_session(&st, user_id).await?;
    let mut resp = Json(json!({ "user": { "id": user_id, "username": username } })).into_response();
    resp.headers_mut().insert(
        header::SET_COOKIE,
        session_cookie(&st, &token, st.cfg.session_days * 86400),
    );
    Ok(resp)
}

/// 존재하지 않는 아이디에도 같은 시간만큼 검증하도록 쓰는 가짜 해시
static DUMMY_HASH: std::sync::LazyLock<String> =
    std::sync::LazyLock::new(|| hash_password("haru-dummy-password").expect("hash"));

pub async fn login(
    State(st): State<AppState>,
    ApiJson(c): ApiJson<Credentials>,
) -> AppResult<Response> {
    if st.cfg.auth_mode == AuthMode::Single {
        return Err(bad("단일 사용자 모드에서는 로그인이 필요 없습니다"));
    }
    let key = c.username.trim().to_lowercase();
    {
        let mut map = st.login_failures.lock().expect("lock");
        map.retain(|_, (_, at)| at.elapsed() < FAILURE_WINDOW);
        if map.get(&key).is_some_and(|(n, _)| *n >= MAX_FAILURES) {
            return Err(AppError::TooManyRequests);
        }
    }
    let row: Option<(i64, String, Option<String>)> =
        sqlx::query_as("SELECT id, username, password_hash FROM users WHERE username = ?")
            .bind(c.username.trim())
            .fetch_optional(&st.db)
            .await?;
    let (stored, user) = match row {
        Some((id, name, Some(h))) => (h, Some((id, name))),
        _ => (DUMMY_HASH.clone(), None), // 아이디 존재 여부가 응답 시간으로 드러나지 않도록
    };
    let pw = c.password.clone();
    let ok = blocking(move || verify_password(&pw, &stored)).await?;
    let Some((user_id, username)) = user.filter(|_| ok) else {
        let mut map = st.login_failures.lock().expect("lock");
        let entry = map.entry(key).or_insert((0, Instant::now()));
        entry.0 += 1;
        return Err(AppError::Forbidden(
            "아이디 또는 비밀번호가 올바르지 않습니다".into(),
        ));
    };
    st.login_failures.lock().expect("lock").remove(&key);
    sqlx::query("DELETE FROM sessions WHERE expires_at <= ?")
        .bind(now_iso())
        .execute(&st.db)
        .await?;
    let token = create_session(&st, user_id).await?;
    let mut resp = Json(json!({ "user": { "id": user_id, "username": username } })).into_response();
    resp.headers_mut().insert(
        header::SET_COOKIE,
        session_cookie(&st, &token, st.cfg.session_days * 86400),
    );
    Ok(resp)
}

pub async fn logout(State(st): State<AppState>, headers: HeaderMap) -> AppResult<Response> {
    if let Some(token) = cookie_value(&headers, SESSION_COOKIE) {
        sqlx::query("DELETE FROM sessions WHERE token_hash = ?")
            .bind(sha256_hex(token))
            .execute(&st.db)
            .await?;
    }
    let mut resp = Json(json!({ "ok": true })).into_response();
    resp.headers_mut()
        .insert(header::SET_COOKIE, session_cookie(&st, "", 0));
    Ok(resp)
}

/// 단일 사용자 모드의 사용자 확보 (가장 먼저 만든 사용자, 없으면 'me' 생성)
pub async fn ensure_local_user(db: &SqlitePool) -> Result<CurrentUser, sqlx::Error> {
    let row: Option<(i64, String)> =
        sqlx::query_as("SELECT id, username FROM users ORDER BY id LIMIT 1")
            .fetch_optional(db)
            .await?;
    let user = match row {
        Some((id, username)) => CurrentUser { id, username },
        None => {
            let id = sqlx::query("INSERT INTO users (username) VALUES ('me')")
                .execute(db)
                .await?
                .last_insert_rowid();
            CurrentUser {
                id,
                username: "me".into(),
            }
        }
    };
    db::ensure_user_defaults(db, user.id).await?;
    Ok(user)
}

/// CLI: 비밀번호 설정 (사용자가 없으면 생성)
pub async fn set_password(db: &SqlitePool, username: &str, password: &str) -> Result<(), String> {
    validate_username(username).map_err(|e| format!("{e:?}"))?;
    validate_password(password).map_err(|e| format!("{e:?}"))?;
    let hash = hash_password(password)?;
    let existing: Option<(i64,)> = sqlx::query_as("SELECT id FROM users WHERE username = ?")
        .bind(username)
        .fetch_optional(db)
        .await
        .map_err(|e| e.to_string())?;
    let id = match existing {
        Some((id,)) => {
            sqlx::query("UPDATE users SET password_hash = ? WHERE id = ?")
                .bind(&hash)
                .bind(id)
                .execute(db)
                .await
                .map_err(|e| e.to_string())?;
            sqlx::query("DELETE FROM sessions WHERE user_id = ?")
                .bind(id)
                .execute(db)
                .await
                .map_err(|e| e.to_string())?;
            id
        }
        None => sqlx::query("INSERT INTO users (username, password_hash) VALUES (?, ?)")
            .bind(username)
            .bind(&hash)
            .execute(db)
            .await
            .map_err(|e| e.to_string())?
            .last_insert_rowid(),
    };
    db::ensure_user_defaults(db, id)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}
