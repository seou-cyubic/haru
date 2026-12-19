use axum::extract::{Path, State};
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::auth::CurrentUser;
use crate::error::{bad, ApiJson, ApiQuery, AppError, AppResult};
use crate::state::AppState;
use crate::util::{clip, is_color};

#[derive(Debug, Serialize, Deserialize, sqlx::FromRow, Clone)]
pub struct Calendar {
    pub id: i64,
    pub name: String,
    pub color: String,
    pub visible: bool,
    pub sort_order: i64,
}

#[derive(Deserialize)]
pub struct CalendarInput {
    name: String,
    color: String,
    #[serde(default = "yes")]
    visible: bool,
    sort_order: Option<i64>,
}

fn yes() -> bool {
    true
}

pub async fn list_for(st: &AppState, user_id: i64) -> AppResult<Vec<Calendar>> {
    Ok(sqlx::query_as::<_, Calendar>(
        "SELECT id, name, color, visible, sort_order FROM calendars WHERE user_id = ? ORDER BY sort_order, id",
    )
    .bind(user_id)
    .fetch_all(&st.db)
    .await?)
}

/// 사용자의 캘린더인지 확인하고, 없으면 기본(첫 번째) 캘린더 id
pub async fn resolve(st: &AppState, user_id: i64, id: Option<i64>) -> AppResult<i64> {
    match id {
        Some(id) => {
            let row: Option<(i64,)> =
                sqlx::query_as("SELECT id FROM calendars WHERE id = ? AND user_id = ?")
                    .bind(id)
                    .bind(user_id)
                    .fetch_optional(&st.db)
                    .await?;
            row.map(|r| r.0)
                .ok_or_else(|| bad("캘린더를 찾을 수 없습니다"))
        }
        None => {
            let row: Option<(i64,)> = sqlx::query_as(
                "SELECT id FROM calendars WHERE user_id = ? ORDER BY sort_order, id LIMIT 1",
            )
            .bind(user_id)
            .fetch_optional(&st.db)
            .await?;
            row.map(|r| r.0).ok_or_else(|| bad("캘린더가 없습니다"))
        }
    }
}

fn validate(input: &CalendarInput) -> AppResult<(String, String)> {
    let name = clip(&input.name, 40);
    if name.is_empty() {
        return Err(bad("캘린더 이름을 입력하세요"));
    }
    if !is_color(&input.color) {
        return Err(bad("색은 #RRGGBB 형식이어야 합니다"));
    }
    Ok((name, input.color.to_uppercase()))
}

pub async fn list(State(st): State<AppState>, user: CurrentUser) -> AppResult<Json<Vec<Calendar>>> {
    Ok(Json(list_for(&st, user.id).await?))
}

pub async fn create(
    State(st): State<AppState>,
    user: CurrentUser,
    ApiJson(input): ApiJson<CalendarInput>,
) -> AppResult<Json<Calendar>> {
    let (name, color) = validate(&input)?;
    let (count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM calendars WHERE user_id = ?")
        .bind(user.id)
        .fetch_one(&st.db)
        .await?;
    if count >= 50 {
        return Err(bad("캘린더는 50개까지 만들 수 있습니다"));
    }
    let order = input.sort_order.unwrap_or(count);
    let id = sqlx::query(
        "INSERT INTO calendars (user_id, name, color, visible, sort_order) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(user.id)
    .bind(&name)
    .bind(&color)
    .bind(input.visible)
    .bind(order)
    .execute(&st.db)
    .await?
    .last_insert_rowid();
    Ok(Json(Calendar {
        id,
        name,
        color,
        visible: input.visible,
        sort_order: order,
    }))
}

pub async fn update(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<i64>,
    ApiJson(input): ApiJson<CalendarInput>,
) -> AppResult<Json<Calendar>> {
    let (name, color) = validate(&input)?;
    let current: Option<Calendar> = sqlx::query_as(
        "SELECT id, name, color, visible, sort_order FROM calendars WHERE id = ? AND user_id = ?",
    )
    .bind(id)
    .bind(user.id)
    .fetch_optional(&st.db)
    .await?;
    let current = current.ok_or(AppError::NotFound)?;
    let order = input.sort_order.unwrap_or(current.sort_order);
    sqlx::query("UPDATE calendars SET name = ?, color = ?, visible = ?, sort_order = ? WHERE id = ? AND user_id = ?")
        .bind(&name)
        .bind(&color)
        .bind(input.visible)
        .bind(order)
        .bind(id)
        .bind(user.id)
        .execute(&st.db)
        .await?;
    Ok(Json(Calendar {
        id,
        name,
        color,
        visible: input.visible,
        sort_order: order,
    }))
}

#[derive(Deserialize)]
pub struct DeleteQuery {
    /// 일정·할 일을 옮길 캘린더 (없으면 함께 삭제)
    move_to: Option<i64>,
}

pub async fn delete(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<i64>,
    ApiQuery(q): ApiQuery<DeleteQuery>,
) -> AppResult<Json<Value>> {
    let cals = list_for(&st, user.id).await?;
    if !cals.iter().any(|c| c.id == id) {
        return Err(AppError::NotFound);
    }
    if cals.len() <= 1 {
        return Err(bad("마지막 캘린더는 삭제할 수 없습니다"));
    }
    let mut tx = st.db.begin().await?;
    if let Some(target) = q.move_to {
        if target == id || !cals.iter().any(|c| c.id == target) {
            return Err(bad("옮길 캘린더가 올바르지 않습니다"));
        }
        sqlx::query("UPDATE events SET calendar_id = ? WHERE calendar_id = ? AND user_id = ?")
            .bind(target)
            .bind(id)
            .bind(user.id)
            .execute(&mut *tx)
            .await?;
        sqlx::query("UPDATE todos SET calendar_id = ? WHERE calendar_id = ? AND user_id = ?")
            .bind(target)
            .bind(id)
            .bind(user.id)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query("DELETE FROM calendars WHERE id = ? AND user_id = ?")
        .bind(id)
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({ "ok": true })))
}
