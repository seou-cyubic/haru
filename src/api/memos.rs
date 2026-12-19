//! 메모 API: 날짜·일정과 상관없이 늘 보는 글 (스티커 메모).
//! 데스크톱 앱에서는 메모를 바탕화면에 붙여 둘 수 있다 (어느 메모를 어디에 붙였는지는 기기의 desktop.json).

use axum::extract::{Path, State};
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::SqlitePool;

use crate::auth::CurrentUser;
use crate::error::{bad, ApiJson, AppError, AppResult};
use crate::state::AppState;
use crate::util::now_iso;

/// 메모 색 (화면에서 밝은·어두운 테마에 맞는 색으로 바꿔 그린다)
pub const COLORS: [&str; 6] = ["yellow", "green", "blue", "pink", "purple", "gray"];
/// 메모 하나의 최대 글자 수
pub const MAX_BODY: usize = 20_000;
/// 사용자 한 명의 최대 메모 수
const MAX_MEMOS: i64 = 500;

const COLS: &str = "id, body, color, sort_order, created_at, updated_at";

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct Memo {
    pub id: i64,
    pub body: String,
    pub color: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

/// 만들기·고치기. 고칠 때는 보낸 것만 바꾼다.
#[derive(Debug, Deserialize)]
pub struct MemoInput {
    pub body: Option<String>,
    pub color: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct OrderInput {
    pub ids: Vec<i64>,
}

fn check_body(body: Option<String>) -> AppResult<Option<String>> {
    match body {
        Some(b) if b.chars().count() > MAX_BODY => Err(bad(format!("메모는 {MAX_BODY}자까지 쓸 수 있습니다"))),
        // 쓴 그대로 (줄바꿈만 \n으로). 쓰는 중에 저장해도 커서 뒤 빈 줄이 사라지지 않게
        Some(b) => Ok(Some(b.replace("\r\n", "\n"))),
        None => Ok(None),
    }
}

fn check_color(color: Option<String>) -> AppResult<Option<String>> {
    match color {
        Some(c) if COLORS.contains(&c.as_str()) => Ok(Some(c)),
        Some(_) => Err(bad("메모 색이 올바르지 않습니다")),
        None => Ok(None),
    }
}

async fn fetch(db: &SqlitePool, user_id: i64, id: i64) -> AppResult<Memo> {
    sqlx::query_as::<_, Memo>(&format!("SELECT {COLS} FROM memos WHERE id = ? AND user_id = ?"))
        .bind(id)
        .bind(user_id)
        .fetch_optional(db)
        .await?
        .ok_or(AppError::NotFound)
}

pub async fn list_for(db: &SqlitePool, user_id: i64) -> AppResult<Vec<Memo>> {
    Ok(sqlx::query_as::<_, Memo>(&format!(
        "SELECT {COLS} FROM memos WHERE user_id = ? ORDER BY sort_order, id DESC"
    ))
    .bind(user_id)
    .fetch_all(db)
    .await?)
}

pub async fn list(State(st): State<AppState>, user: CurrentUser) -> AppResult<Json<Vec<Memo>>> {
    Ok(Json(list_for(&st.db, user.id).await?))
}

pub async fn get_one(State(st): State<AppState>, user: CurrentUser, Path(id): Path<i64>) -> AppResult<Json<Memo>> {
    Ok(Json(fetch(&st.db, user.id, id).await?))
}

pub async fn create(
    State(st): State<AppState>,
    user: CurrentUser,
    ApiJson(input): ApiJson<MemoInput>,
) -> AppResult<Json<Memo>> {
    let body = check_body(input.body)?.unwrap_or_default();
    let color = check_color(input.color)?.unwrap_or_else(|| COLORS[0].to_string());
    let (count, top): (i64, Option<i64>) =
        sqlx::query_as("SELECT COUNT(*), MIN(sort_order) FROM memos WHERE user_id = ?")
            .bind(user.id)
            .fetch_one(&st.db)
            .await?;
    if count >= MAX_MEMOS {
        return Err(bad(format!("메모는 {MAX_MEMOS}개까지 만들 수 있습니다")));
    }
    // 새 메모는 맨 위
    let id = sqlx::query("INSERT INTO memos (user_id, body, color, sort_order) VALUES (?, ?, ?, ?)")
        .bind(user.id)
        .bind(&body)
        .bind(&color)
        .bind(top.map_or(0, |t| t - 1))
        .execute(&st.db)
        .await?
        .last_insert_rowid();
    Ok(Json(fetch(&st.db, user.id, id).await?))
}

pub async fn update(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<i64>,
    ApiJson(input): ApiJson<MemoInput>,
) -> AppResult<Json<Memo>> {
    let current = fetch(&st.db, user.id, id).await?;
    let body = check_body(input.body)?.unwrap_or(current.body);
    let color = check_color(input.color)?.unwrap_or(current.color);
    sqlx::query("UPDATE memos SET body = ?, color = ?, updated_at = ? WHERE id = ? AND user_id = ?")
        .bind(&body)
        .bind(&color)
        .bind(now_iso())
        .bind(id)
        .bind(user.id)
        .execute(&st.db)
        .await?;
    Ok(Json(fetch(&st.db, user.id, id).await?))
}

pub async fn delete(State(st): State<AppState>, user: CurrentUser, Path(id): Path<i64>) -> AppResult<Json<Value>> {
    let res = sqlx::query("DELETE FROM memos WHERE id = ? AND user_id = ?")
        .bind(id)
        .bind(user.id)
        .execute(&st.db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(Json(json!({ "ok": true })))
}

/// 보이는 순서대로 저장
pub async fn reorder(
    State(st): State<AppState>,
    user: CurrentUser,
    ApiJson(input): ApiJson<OrderInput>,
) -> AppResult<Json<Value>> {
    let mut tx = st.db.begin().await?;
    for (i, id) in input.ids.iter().take(MAX_MEMOS as usize).enumerate() {
        sqlx::query("UPDATE memos SET sort_order = ? WHERE id = ? AND user_id = ?")
            .bind(i as i64)
            .bind(id)
            .bind(user.id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(Json(json!({ "ok": true })))
}

// ───────────────────────── 백업 ─────────────────────────

#[derive(Debug, Serialize, Deserialize)]
pub struct BackupMemo {
    pub body: String,
    pub color: String,
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub updated_at: Option<String>,
}

pub async fn backup_list(db: &SqlitePool, user_id: i64) -> AppResult<Vec<BackupMemo>> {
    Ok(list_for(db, user_id)
        .await?
        .into_iter()
        .map(|m| BackupMemo { body: m.body, color: m.color, created_at: Some(m.created_at), updated_at: Some(m.updated_at) })
        .collect())
}

/// 백업의 메모로 바꾼다 (순서는 백업에 적힌 순서)
pub async fn restore_list(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    user_id: i64,
    list: &[BackupMemo],
) -> AppResult<usize> {
    sqlx::query("DELETE FROM memos WHERE user_id = ?")
        .bind(user_id)
        .execute(&mut **tx)
        .await?;
    let mut n = 0;
    for (i, m) in list.iter().take(MAX_MEMOS as usize).enumerate() {
        let body: String = m.body.chars().take(MAX_BODY).collect();
        let color = if COLORS.contains(&m.color.as_str()) { m.color.clone() } else { COLORS[0].to_string() };
        let now = now_iso();
        sqlx::query(
            "INSERT INTO memos (user_id, body, color, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(user_id)
        .bind(body)
        .bind(color)
        .bind(i as i64)
        .bind(m.created_at.clone().unwrap_or_else(|| now.clone()))
        .bind(m.updated_at.clone().unwrap_or(now))
        .execute(&mut **tx)
        .await?;
        n += 1;
    }
    Ok(n)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn body_and_color_checks() {
        assert_eq!(check_body(Some("장보기\r\n우유\n\n".into())).unwrap(), Some("장보기\n우유\n\n".into()));
        assert!(check_body(Some("가".repeat(MAX_BODY + 1))).is_err());
        assert_eq!(check_body(None).unwrap(), None);
        assert_eq!(check_color(Some("pink".into())).unwrap(), Some("pink".into()));
        assert!(check_color(Some("#ff0000".into())).is_err());
    }
}
