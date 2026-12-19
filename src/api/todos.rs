//! 할 일 API. 반복 할 일은 완료할 때 다음 날짜로 넘어간다 (Todoist 방식).
//! 시각까지 정한 할 일은 '마감'으로 보여 주고, `reminders`(몇 분 전)에 알린다.

use axum::extract::{Path, State};
use axum::Json;
use chrono::{NaiveDate, NaiveTime};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::api::calendars;
use crate::auth::CurrentUser;
use crate::error::{bad, ApiJson, ApiQuery, AppError, AppResult};
use crate::recurrence::Rule;
use crate::state::AppState;
use crate::util::{clip, fmt_date, normalize_reminders, now_iso, parse_date};

pub const COLS: &str =
    "id, calendar_id, title, notes, due_date, due_time, priority, done, done_at, rrule, \
                        anchor_date, repeat_done, checklist, reminders, created_at, updated_at";

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct TodoRow {
    pub id: i64,
    pub calendar_id: Option<i64>,
    pub title: String,
    pub notes: String,
    pub due_date: Option<String>,
    pub due_time: Option<String>,
    pub priority: i64,
    pub done: bool,
    pub done_at: Option<String>,
    pub rrule: Option<String>,
    pub anchor_date: Option<String>,
    pub repeat_done: i64,
    pub checklist: String,
    pub reminders: String,
    pub created_at: String,
    pub updated_at: String,
}

impl TodoRow {
    /// 마감 알림 (몇 분 전, 0 = 마감 시각)
    pub fn reminder_list(&self) -> Vec<i32> {
        serde_json::from_str(&self.reminders).unwrap_or_else(|_| vec![0])
    }
}

/// 알림을 정하지 않고 만든 할 일은 마감 시각에 한 번 알린다 (예전과 같음)
pub fn default_reminders() -> Vec<i32> {
    vec![0]
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CheckItem {
    pub text: String,
    #[serde(default)]
    pub done: bool,
}

#[derive(Debug, Serialize)]
pub struct Todo {
    pub id: i64,
    pub calendar_id: Option<i64>,
    pub title: String,
    pub notes: String,
    pub due_date: Option<String>,
    pub due_time: Option<String>,
    pub priority: i64,
    pub done: bool,
    pub done_at: Option<String>,
    pub rrule: Option<Rule>,
    pub repeat_text: Option<String>,
    pub repeat_done: i64,
    pub checklist: Vec<CheckItem>,
    pub reminders: Vec<i32>,
    pub created_at: String,
    pub updated_at: String,
}

impl From<TodoRow> for Todo {
    fn from(r: TodoRow) -> Self {
        let rule: Option<Rule> = r
            .rrule
            .as_deref()
            .and_then(|s| serde_json::from_str(s).ok());
        let anchor = r
            .anchor_date
            .as_deref()
            .or(r.due_date.as_deref())
            .and_then(|s| parse_date(s).ok());
        let repeat_text = match (&rule, anchor) {
            (Some(rule), Some(a)) => Some(rule.describe(a)),
            _ => None,
        };
        let reminders = r.reminder_list();
        Todo {
            id: r.id,
            calendar_id: r.calendar_id,
            title: r.title,
            notes: r.notes,
            due_date: r.due_date,
            due_time: r.due_time,
            priority: r.priority,
            done: r.done,
            done_at: r.done_at,
            rrule: rule,
            repeat_text,
            repeat_done: r.repeat_done,
            checklist: serde_json::from_str(&r.checklist).unwrap_or_default(),
            reminders,
            created_at: r.created_at,
            updated_at: r.updated_at,
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct TodoInput {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub notes: String,
    pub due_date: Option<String>,
    pub due_time: Option<String>,
    #[serde(default)]
    pub priority: i64,
    pub calendar_id: Option<i64>,
    pub rrule: Option<Rule>,
    #[serde(default)]
    pub checklist: Vec<CheckItem>,
    pub done: Option<bool>,
    /// 마감 알림 (몇 분 전). 없으면 만들 때는 마감 시각, 고칠 때는 그대로
    pub reminders: Option<Vec<i32>>,
}

struct Valid {
    title: String,
    notes: String,
    due_date: Option<NaiveDate>,
    due_time: Option<String>,
    priority: i64,
    calendar_id: Option<i64>,
    rule: Option<Rule>,
    anchor: Option<NaiveDate>,
    checklist: Vec<CheckItem>,
    reminders: Option<Vec<i32>>,
}

async fn validate(st: &AppState, user_id: i64, input: TodoInput) -> AppResult<Valid> {
    let mut title = clip(&input.title, 300);
    if title.is_empty() {
        title = "(제목 없음)".into();
    }
    let mut due_date = match input.due_date.as_deref().map(str::trim) {
        None | Some("") => None,
        Some(s) => Some(parse_date(s)?),
    };
    let due_time = match input.due_time.as_deref().map(str::trim) {
        None | Some("") => None,
        Some(s) => {
            let t = NaiveTime::parse_from_str(s, "%H:%M")
                .map_err(|_| bad("시간은 HH:MM 형식입니다"))?;
            if due_date.is_none() {
                return Err(bad("시간을 정하려면 날짜도 필요합니다"));
            }
            Some(t.format("%H:%M").to_string())
        }
    };
    if !(0..=3).contains(&input.priority) {
        return Err(bad("우선순위는 0~3입니다"));
    }
    let calendar_id = match input.calendar_id {
        Some(id) => Some(calendars::resolve(st, user_id, Some(id)).await?),
        None => None,
    };
    let mut rule = input.rrule;
    let mut anchor = None;
    if let Some(r) = rule.as_mut() {
        let Some(d) = due_date else {
            return Err(bad("반복 할 일에는 날짜가 필요합니다"));
        };
        let first = r.normalize(d).map_err(bad)?;
        due_date = Some(first);
        anchor = Some(first);
    }
    let mut checklist: Vec<CheckItem> = input
        .checklist
        .into_iter()
        .map(|c| CheckItem {
            text: clip(&c.text, 200),
            done: c.done,
        })
        .filter(|c| !c.text.is_empty())
        .collect();
    checklist.truncate(50);
    let reminders = input.reminders.map(normalize_reminders);
    Ok(Valid {
        title,
        notes: clip(&input.notes, 10000),
        due_date,
        due_time,
        priority: input.priority,
        calendar_id,
        rule,
        anchor,
        checklist,
        reminders,
    })
}

async fn fetch(st: &AppState, user_id: i64, id: i64) -> AppResult<TodoRow> {
    sqlx::query_as::<_, TodoRow>(&format!(
        "SELECT {COLS} FROM todos WHERE id = ? AND user_id = ?"
    ))
    .bind(id)
    .bind(user_id)
    .fetch_optional(&st.db)
    .await?
    .ok_or(AppError::NotFound)
}

#[derive(Deserialize)]
pub struct ListQuery {
    /// open(기본) | done | all
    status: Option<String>,
    from: Option<String>,
    to: Option<String>,
    limit: Option<i64>,
}

pub async fn list(
    State(st): State<AppState>,
    user: CurrentUser,
    ApiQuery(q): ApiQuery<ListQuery>,
) -> AppResult<Json<Vec<Todo>>> {
    let mut sql = format!("SELECT {COLS} FROM todos WHERE user_id = ?");
    let status = q.status.as_deref().unwrap_or("open");
    match status {
        "open" => sql.push_str(" AND done = 0"),
        "done" => sql.push_str(" AND done = 1"),
        "all" => {}
        _ => return Err(bad("status는 open, done, all 중 하나입니다")),
    }
    let from = q.from.as_deref().map(parse_date).transpose()?;
    let to = q.to.as_deref().map(parse_date).transpose()?;
    if from.is_some() {
        sql.push_str(" AND due_date >= ?");
    }
    if to.is_some() {
        sql.push_str(" AND due_date <= ?");
    }
    if status == "done" {
        sql.push_str(" ORDER BY done_at DESC, id DESC");
    } else {
        sql.push_str(
            " ORDER BY due_date IS NULL, due_date, due_time IS NULL, due_time, priority DESC, id",
        );
    }
    sql.push_str(" LIMIT ?");
    let mut query = sqlx::query_as::<_, TodoRow>(&sql).bind(user.id);
    if let Some(f) = from {
        query = query.bind(fmt_date(f));
    }
    if let Some(t) = to {
        query = query.bind(fmt_date(t));
    }
    let rows = query
        .bind(q.limit.unwrap_or(1000).clamp(1, 5000))
        .fetch_all(&st.db)
        .await?;
    Ok(Json(rows.into_iter().map(Todo::from).collect()))
}

pub async fn create(
    State(st): State<AppState>,
    user: CurrentUser,
    ApiJson(input): ApiJson<TodoInput>,
) -> AppResult<Json<Todo>> {
    let done = input.done.unwrap_or(false);
    let v = validate(&st, user.id, input).await?;
    let id = sqlx::query(
        "INSERT INTO todos (user_id, calendar_id, title, notes, due_date, due_time, priority, done, done_at, rrule, \
         anchor_date, checklist, reminders) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(user.id)
    .bind(v.calendar_id)
    .bind(&v.title)
    .bind(&v.notes)
    .bind(v.due_date.map(fmt_date))
    .bind(&v.due_time)
    .bind(v.priority)
    .bind(done)
    .bind(done.then(now_iso))
    .bind(v.rule.as_ref().map(serde_json::to_string).transpose()?)
    .bind(v.anchor.map(fmt_date))
    .bind(serde_json::to_string(&v.checklist)?)
    .bind(serde_json::to_string(&v.reminders.clone().unwrap_or_else(default_reminders))?)
    .execute(&st.db)
    .await?
    .last_insert_rowid();
    Ok(Json(fetch(&st, user.id, id).await?.into()))
}

pub async fn update(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<i64>,
    ApiJson(input): ApiJson<TodoInput>,
) -> AppResult<Json<Todo>> {
    let current = fetch(&st, user.id, id).await?;
    let done = input.done.unwrap_or(current.done);
    let v = validate(&st, user.id, input).await?;
    // 반복 규칙이 그대로면 기준일 유지
    let old_rule: Option<Rule> = current
        .rrule
        .as_deref()
        .and_then(|s| serde_json::from_str(s).ok());
    let anchor = if v.rule.is_some()
        && v.rule == old_rule
        && current.due_date.as_deref() == v.due_date.map(fmt_date).as_deref()
    {
        current.anchor_date.clone()
    } else {
        v.anchor.map(fmt_date)
    };
    let done_at = if done {
        current.done_at.clone().or_else(|| Some(now_iso()))
    } else {
        None
    };
    let reminders = match &v.reminders {
        Some(list) => serde_json::to_string(list)?,
        None => current.reminders.clone(),
    };
    sqlx::query(
        "UPDATE todos SET calendar_id = ?, title = ?, notes = ?, due_date = ?, due_time = ?, priority = ?, done = ?, \
         done_at = ?, rrule = ?, anchor_date = ?, checklist = ?, reminders = ?, updated_at = ? WHERE id = ? AND user_id = ?",
    )
    .bind(v.calendar_id)
    .bind(&v.title)
    .bind(&v.notes)
    .bind(v.due_date.map(fmt_date))
    .bind(&v.due_time)
    .bind(v.priority)
    .bind(done)
    .bind(done_at)
    .bind(v.rule.as_ref().map(serde_json::to_string).transpose()?)
    .bind(anchor)
    .bind(serde_json::to_string(&v.checklist)?)
    .bind(reminders)
    .bind(now_iso())
    .bind(id)
    .bind(user.id)
    .execute(&st.db)
    .await?;
    Ok(Json(fetch(&st, user.id, id).await?.into()))
}

/// 완료 토글. 반복 할 일은 다음 날짜로 넘어가고 `advanced: true`를 돌려준다.
pub async fn toggle(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<i64>,
) -> AppResult<Json<Value>> {
    let row = fetch(&st, user.id, id).await?;
    let rule: Option<Rule> = row
        .rrule
        .as_deref()
        .and_then(|s| serde_json::from_str(s).ok());
    if !row.done {
        if let (Some(rule), Some(due)) = (
            rule.as_ref(),
            row.due_date.as_deref().map(parse_date).transpose()?,
        ) {
            let anchor = row
                .anchor_date
                .as_deref()
                .map(parse_date)
                .transpose()?
                .unwrap_or(due);
            let mut next = rule.next_after(anchor, due);
            while let Some(n) = next {
                if !rule.is_skipped_holiday(n) {
                    break;
                }
                next = rule.next_after(anchor, n);
            }
            if let Some(next) = next {
                let mut checklist: Vec<CheckItem> =
                    serde_json::from_str(&row.checklist).unwrap_or_default();
                for c in &mut checklist {
                    c.done = false;
                }
                sqlx::query(
                    "UPDATE todos SET due_date = ?, repeat_done = repeat_done + 1, checklist = ?, updated_at = ? \
                     WHERE id = ? AND user_id = ?",
                )
                .bind(fmt_date(next))
                .bind(serde_json::to_string(&checklist)?)
                .bind(now_iso())
                .bind(id)
                .bind(user.id)
                .execute(&st.db)
                .await?;
                let todo: Todo = fetch(&st, user.id, id).await?.into();
                return Ok(Json(
                    json!({ "todo": todo, "advanced": true, "next": fmt_date(next) }),
                ));
            }
        }
    }
    let done = !row.done;
    sqlx::query(
        "UPDATE todos SET done = ?, done_at = ?, updated_at = ? WHERE id = ? AND user_id = ?",
    )
    .bind(done)
    .bind(done.then(now_iso))
    .bind(now_iso())
    .bind(id)
    .bind(user.id)
    .execute(&st.db)
    .await?;
    let todo: Todo = fetch(&st, user.id, id).await?.into();
    Ok(Json(json!({ "todo": todo, "advanced": false })))
}

pub async fn delete(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<i64>,
) -> AppResult<Json<Value>> {
    let res = sqlx::query("DELETE FROM todos WHERE id = ? AND user_id = ?")
        .bind(id)
        .bind(user.id)
        .execute(&st.db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(Json(json!({ "ok": true })))
}

/// 완료된 할 일 일괄 삭제
pub async fn clear_done(State(st): State<AppState>, user: CurrentUser) -> AppResult<Json<Value>> {
    let res = sqlx::query("DELETE FROM todos WHERE user_id = ? AND done = 1")
        .bind(user.id)
        .execute(&st.db)
        .await?;
    Ok(Json(json!({ "deleted": res.rows_affected() })))
}
