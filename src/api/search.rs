use axum::extract::State;
use axum::Json;
use chrono::{Duration, Local, NaiveDate};
use serde::{Deserialize, Serialize};

use crate::api::events::{EventRow, COLS as EVENT_COLS};
use crate::api::memos::Memo;
use crate::api::todos::{Todo, TodoRow, COLS as TODO_COLS};
use crate::auth::CurrentUser;
use crate::error::{ApiQuery, AppResult};
use crate::recurrence::parse_exdates;
use crate::state::AppState;
use crate::util::parse_date;

#[derive(Deserialize)]
pub struct SearchQuery {
    q: String,
    /// 클라이언트의 오늘 날짜 (다음 발생일 계산용)
    today: Option<String>,
}

#[derive(Serialize)]
pub struct SearchEvent {
    id: i64,
    title: String,
    location: String,
    notes: String,
    all_day: bool,
    start: String,
    end: String,
    calendar_id: i64,
    color: Option<String>,
    recurring: bool,
    repeat_text: Option<String>,
    /// 다음(또는 해당) 발생 날짜
    date: Option<NaiveDate>,
}

#[derive(Serialize)]
pub struct SearchResult {
    events: Vec<SearchEvent>,
    todos: Vec<Todo>,
    memos: Vec<Memo>,
}

fn like_pattern(q: &str) -> String {
    let escaped = q
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{escaped}%")
}

pub async fn search(
    State(st): State<AppState>,
    user: CurrentUser,
    ApiQuery(q): ApiQuery<SearchQuery>,
) -> AppResult<Json<SearchResult>> {
    let term = q.q.trim();
    if term.is_empty() {
        return Ok(Json(SearchResult {
            events: vec![],
            todos: vec![],
            memos: vec![],
        }));
    }
    let today = q
        .today
        .as_deref()
        .and_then(|s| parse_date(s).ok())
        .unwrap_or_else(|| Local::now().date_naive());
    let pat = like_pattern(term);
    let rows = sqlx::query_as::<_, EventRow>(&format!(
        "SELECT {EVENT_COLS} FROM events WHERE user_id = ?1 AND \
         (title LIKE ?2 ESCAPE '\\' OR notes LIKE ?2 ESCAPE '\\' OR location LIKE ?2 ESCAPE '\\') \
         ORDER BY start_at DESC LIMIT 200"
    ))
    .bind(user.id)
    .bind(&pat)
    .fetch_all(&st.db)
    .await?;
    let mut events: Vec<SearchEvent> = rows
        .iter()
        .filter_map(|r| {
            let span = r.span().ok()?;
            let rule = r.rule();
            let date = match &rule {
                None => Some(span.start_date()),
                Some(rule) => {
                    let ex = parse_exdates(&r.exdates);
                    let base = span.start_date();
                    rule.between(
                        base,
                        today.max(base),
                        today.max(base) + Duration::days(366 * 5),
                        200,
                    )
                    .into_iter()
                    .find(|d| !ex.contains(d) && !rule.is_skipped_holiday(*d))
                    .or(Some(base))
                }
            };
            Some(SearchEvent {
                id: r.id,
                title: r.title.clone(),
                location: r.location.clone(),
                notes: r.notes.chars().take(120).collect(),
                all_day: r.all_day,
                start: r.start_at.clone(),
                end: r.end_at.clone(),
                calendar_id: r.calendar_id,
                color: r.color.clone(),
                recurring: rule.is_some() || r.series_id.is_some(),
                repeat_text: rule.as_ref().map(|x| x.describe(span.start_date())),
                date,
            })
        })
        .collect();
    // 다가오는 일정 먼저, 그다음 지난 일정(최근 순)
    events.sort_by(|a, b| {
        let ka = a.date.map(|d| {
            (
                d < today,
                if d < today {
                    -(d - today).num_days()
                } else {
                    (d - today).num_days()
                },
            )
        });
        let kb = b.date.map(|d| {
            (
                d < today,
                if d < today {
                    -(d - today).num_days()
                } else {
                    (d - today).num_days()
                },
            )
        });
        ka.cmp(&kb)
    });
    events.truncate(60);
    let todos = sqlx::query_as::<_, TodoRow>(&format!(
        "SELECT {TODO_COLS} FROM todos WHERE user_id = ?1 AND (title LIKE ?2 ESCAPE '\\' OR notes LIKE ?2 ESCAPE '\\') \
         ORDER BY done, due_date IS NULL, due_date LIMIT 40"
    ))
    .bind(user.id)
    .bind(&pat)
    .fetch_all(&st.db)
    .await?
    .into_iter()
    .map(Todo::from)
    .collect();
    // 메모: 고친 지 오래되지 않은 것부터
    let memos = sqlx::query_as::<_, Memo>(
        "SELECT id, body, color, sort_order, created_at, updated_at FROM memos \
         WHERE user_id = ?1 AND body LIKE ?2 ESCAPE '\\' ORDER BY updated_at DESC LIMIT 30",
    )
    .bind(user.id)
    .bind(&pat)
    .fetch_all(&st.db)
    .await?;
    Ok(Json(SearchResult { events, todos, memos }))
}
