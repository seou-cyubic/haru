//! 내보내기·가져오기·백업·구독(ICS)

use std::collections::HashMap;

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::header;
use axum::response::{IntoResponse, Response};
use axum::Json;
use chrono::{Datelike, Local, NaiveDate};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::api::calendars::{self, Calendar};
use crate::api::events::{self, EventInput, EventRow, Fields, Span, COLS as EVENT_COLS};
use crate::api::memos;
use crate::api::routines;
use crate::api::settings::{self, Settings};
use crate::api::todos::{TodoRow, COLS as TODO_COLS};
use crate::auth::CurrentUser;
use crate::error::{bad, ApiJson, ApiQuery, AppError, AppResult};
use crate::holidays::{self, Country};
use crate::ics::{self, Writer};
use crate::recurrence::{parse_exdates, Rule};
use crate::state::AppState;
use crate::util::{fmt_date, now_iso, parse_date};

async fn user_ics(st: &AppState, user_id: i64, name: &str) -> AppResult<String> {
    let s = settings::load(st, user_id).await?;
    let rows = sqlx::query_as::<_, EventRow>(&format!(
        "SELECT {EVENT_COLS} FROM events WHERE user_id = ? ORDER BY id"
    ))
    .bind(user_id)
    .fetch_all(&st.db)
    .await?;
    let masters: HashMap<i64, EventRow> = rows
        .iter()
        .filter(|r| r.rrule.is_some())
        .map(|r| (r.id, r.clone()))
        .collect();
    let todos = sqlx::query_as::<_, TodoRow>(&format!(
        "SELECT {TODO_COLS} FROM todos WHERE user_id = ? ORDER BY id"
    ))
    .bind(user_id)
    .fetch_all(&st.db)
    .await?;
    let mut w = Writer::new(name, &s.timezone);
    for r in &rows {
        w.event(r, &masters);
    }
    for t in &todos {
        w.todo(t);
    }
    Ok(w.finish())
}

fn ics_response(body: String, filename: Option<&str>) -> Response {
    let mut headers = vec![
        (
            header::CONTENT_TYPE,
            "text/calendar; charset=utf-8".to_string(),
        ),
        (header::CACHE_CONTROL, "no-cache".to_string()),
    ];
    if let Some(f) = filename {
        headers.push((
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{f}\""),
        ));
    }
    let mut resp = body.into_response();
    for (k, v) in headers {
        resp.headers_mut().insert(k, v.parse().expect("header"));
    }
    resp
}

pub async fn export_ics(State(st): State<AppState>, user: CurrentUser) -> AppResult<Response> {
    let body = user_ics(&st, user.id, "Haru").await?;
    Ok(ics_response(body, Some("haru.ics")))
}

/// 개인 구독 주소: /ical/{token}.ics
pub async fn feed(State(st): State<AppState>, Path(file): Path<String>) -> AppResult<Response> {
    let token = file.strip_suffix(".ics").unwrap_or(&file);
    if token.len() < 16 {
        return Err(AppError::NotFound);
    }
    let row: Option<(i64,)> = sqlx::query_as("SELECT id FROM users WHERE feed_token = ?")
        .bind(token)
        .fetch_optional(&st.db)
        .await?;
    let (user_id,) = row.ok_or(AppError::NotFound)?;
    Ok(ics_response(user_ics(&st, user_id, "Haru").await?, None))
}

#[derive(Deserialize)]
pub struct HolidayFeedQuery {
    /// kr,jp
    country: Option<String>,
    from: Option<i32>,
    to: Option<i32>,
    /// 일본 공휴일 이름: ko | ja
    lang: Option<String>,
}

/// 공개 공휴일 구독 주소: /ical/holidays.ics?country=kr,jp
pub async fn holidays_feed(ApiQuery(q): ApiQuery<HolidayFeedQuery>) -> AppResult<Response> {
    let countries: Vec<Country> = q
        .country
        .as_deref()
        .unwrap_or("kr,jp")
        .split(',')
        .filter_map(|c| match c.trim().to_ascii_lowercase().as_str() {
            "kr" => Some(Country::Kr),
            "jp" => Some(Country::Jp),
            _ => None,
        })
        .collect();
    if countries.is_empty() {
        return Err(bad("country는 kr, jp 중 하나 이상이어야 합니다"));
    }
    let this_year = Local::now().year();
    let from = q
        .from
        .unwrap_or(this_year - 1)
        .clamp(holidays::FIRST_YEAR, holidays::LAST_YEAR);
    let to =
        q.to.unwrap_or(this_year + 3)
            .clamp(from, holidays::LAST_YEAR)
            .min(from + 30);
    let name = match countries.as_slice() {
        [Country::Kr] => "한국 공휴일",
        [Country::Jp] => "일본 공휴일",
        _ => "한국, 일본 공휴일",
    };
    let mut w = Writer::new(name, "Asia/Seoul");
    let with_flag = countries.len() > 1;
    let japanese = q.lang.as_deref() == Some("ja");
    let mut idx: HashMap<(Country, NaiveDate), usize> = HashMap::new();
    for year in from..=to {
        for h in holidays::for_year(year)
            .iter()
            .filter(|h| countries.contains(&h.country))
        {
            let n = idx.entry((h.country, h.date)).or_default();
            w.holiday(h, *n, with_flag, japanese);
            *n += 1;
        }
    }
    Ok(ics_response(w.finish(), None))
}

#[derive(Deserialize)]
pub struct ImportQuery {
    calendar_id: Option<i64>,
}

/// ICS 가져오기 (본문: .ics 파일 내용)
pub async fn import_ics(
    State(st): State<AppState>,
    user: CurrentUser,
    ApiQuery(q): ApiQuery<ImportQuery>,
    body: Bytes,
) -> AppResult<Json<Value>> {
    let text = String::from_utf8_lossy(&body);
    if !text.contains("BEGIN:VCALENDAR") {
        return Err(bad("iCalendar(.ics) 파일이 아닙니다"));
    }
    let calendar_id = calendars::resolve(&st, user.id, q.calendar_id).await?;
    let (items, mut skipped) = ics::parse(&text);
    let mut imported = 0;
    for it in items.into_iter().take(5000) {
        let input = EventInput {
            title: it.title,
            notes: it.notes,
            location: it.location,
            url: it.url,
            all_day: it.all_day,
            start: it.start,
            end: it.end,
            calendar_id: Some(calendar_id),
            color: None,
            rrule: it.rule,
            reminders: it.reminders,
        };
        let Ok(mut f) = events::validate(&st, user.id, input).await else {
            skipped += 1;
            continue;
        };
        if let Some(rule) = f.rule.as_mut() {
            let start = f.span.start_date();
            match rule.normalize(start) {
                Ok(first) if first != start => f.span = f.span.shift((first - start).num_days()),
                Ok(_) => {}
                Err(_) => f.rule = None,
            }
        }
        if events::insert_row(&st.db, user.id, &f, None, &it.exdates)
            .await
            .is_ok()
        {
            imported += 1;
        } else {
            skipped += 1;
        }
    }
    Ok(Json(json!({ "imported": imported, "skipped": skipped })))
}

// ───────────────────────── JSON 백업 ─────────────────────────

#[derive(Serialize, Deserialize)]
pub struct BackupEvent {
    id: i64,
    calendar_id: i64,
    series_id: Option<i64>,
    original_date: Option<String>,
    title: String,
    notes: String,
    location: String,
    url: String,
    all_day: bool,
    start: String,
    end: String,
    color: Option<String>,
    rrule: Option<Rule>,
    exdates: Vec<NaiveDate>,
    reminders: Vec<i32>,
}

#[derive(Serialize, Deserialize)]
pub struct BackupTodo {
    calendar_id: Option<i64>,
    title: String,
    notes: String,
    due_date: Option<String>,
    due_time: Option<String>,
    priority: i64,
    done: bool,
    done_at: Option<String>,
    rrule: Option<Rule>,
    anchor_date: Option<String>,
    repeat_done: i64,
    checklist: Value,
    /// 마감 알림 (버전 3부터). 옛 백업은 마감 시각에 한 번.
    #[serde(default = "crate::api::todos::default_reminders")]
    reminders: Vec<i32>,
}

#[derive(Serialize, Deserialize)]
pub struct Backup {
    app: String,
    version: u32,
    exported_at: String,
    settings: Settings,
    calendars: Vec<Calendar>,
    events: Vec<BackupEvent>,
    todos: Vec<BackupTodo>,
    /// 루틴과 기록 (버전 2부터). 없는 옛 백업을 복원하면 지금 루틴을 그대로 둔다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    routines: Option<Vec<routines::BackupRoutine>>,
    /// 메모 (버전 4부터). 없는 옛 백업을 복원하면 지금 메모를 그대로 둔다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    memos: Option<Vec<memos::BackupMemo>>,
}

pub async fn backup(State(st): State<AppState>, user: CurrentUser) -> AppResult<Response> {
    let rows = sqlx::query_as::<_, EventRow>(&format!(
        "SELECT {EVENT_COLS} FROM events WHERE user_id = ? ORDER BY id"
    ))
    .bind(user.id)
    .fetch_all(&st.db)
    .await?;
    let todos = sqlx::query_as::<_, TodoRow>(&format!(
        "SELECT {TODO_COLS} FROM todos WHERE user_id = ? ORDER BY id"
    ))
    .bind(user.id)
    .fetch_all(&st.db)
    .await?;
    let data = Backup {
        app: "haru".into(),
        version: 4,
        routines: Some(routines::backup_list(&st.db, user.id).await?),
        memos: Some(memos::backup_list(&st.db, user.id).await?),
        exported_at: now_iso(),
        settings: settings::load(&st, user.id).await?,
        calendars: calendars::list_for(&st, user.id).await?,
        events: rows
            .iter()
            .map(|r| BackupEvent {
                id: r.id,
                calendar_id: r.calendar_id,
                series_id: r.series_id,
                original_date: r.original_date.clone(),
                title: r.title.clone(),
                notes: r.notes.clone(),
                location: r.location.clone(),
                url: r.url.clone(),
                all_day: r.all_day,
                start: r.start_at.clone(),
                end: r.end_at.clone(),
                color: r.color.clone(),
                rrule: r.rule(),
                exdates: {
                    let mut v: Vec<NaiveDate> = parse_exdates(&r.exdates).into_iter().collect();
                    v.sort();
                    v
                },
                reminders: r.reminder_list(),
            })
            .collect(),
        todos: todos
            .into_iter()
            .map(|t| BackupTodo {
                reminders: t.reminder_list(),
                calendar_id: t.calendar_id,
                title: t.title,
                notes: t.notes,
                due_date: t.due_date,
                due_time: t.due_time,
                priority: t.priority,
                done: t.done,
                done_at: t.done_at,
                rrule: t
                    .rrule
                    .as_deref()
                    .and_then(|s| serde_json::from_str(s).ok()),
                anchor_date: t.anchor_date,
                repeat_done: t.repeat_done,
                checklist: serde_json::from_str(&t.checklist).unwrap_or(Value::Array(vec![])),
            })
            .collect(),
    };
    let name = format!("haru-backup-{}.json", Local::now().format("%Y%m%d"));
    let mut resp = Json(data).into_response();
    resp.headers_mut().insert(
        header::CONTENT_DISPOSITION,
        format!("attachment; filename=\"{name}\"")
            .parse()
            .expect("header"),
    );
    Ok(resp)
}

/// 백업 복원: 현재 사용자의 일정·할 일·캘린더·설정을 모두 백업 내용으로 바꾼다.
pub async fn restore(
    State(st): State<AppState>,
    user: CurrentUser,
    ApiJson(b): ApiJson<Backup>,
) -> AppResult<Json<Value>> {
    if b.app != "haru" {
        return Err(bad("Haru 백업 파일이 아닙니다"));
    }
    if b.calendars.is_empty() {
        return Err(bad("백업에 캘린더가 없습니다"));
    }
    let mut tx = st.db.begin().await?;
    sqlx::query("DELETE FROM events WHERE user_id = ?")
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM todos WHERE user_id = ?")
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM calendars WHERE user_id = ?")
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    let mut cal_map: HashMap<i64, i64> = HashMap::new();
    for c in b.calendars.iter().take(50) {
        let color = if crate::util::is_color(&c.color) {
            c.color.clone()
        } else {
            "#3B82F6".into()
        };
        let id = sqlx::query("INSERT INTO calendars (user_id, name, color, visible, sort_order) VALUES (?, ?, ?, ?, ?)")
            .bind(user.id)
            .bind(crate::util::clip(&c.name, 40))
            .bind(color)
            .bind(c.visible)
            .bind(c.sort_order)
            .execute(&mut *tx)
            .await?
            .last_insert_rowid();
        cal_map.insert(c.id, id);
    }
    let default_cal = *cal_map.values().min().expect("non-empty");
    let mut event_map: HashMap<i64, i64> = HashMap::new();
    let mut restored = 0;
    // 원본(반복 포함)을 먼저, 개별 수정본은 나중에
    let mut evs: Vec<&BackupEvent> = b.events.iter().collect();
    evs.sort_by_key(|e| e.series_id.is_some());
    for e in evs {
        let Ok(span) = Span::parse(e.all_day, &e.start, &e.end) else {
            continue;
        };
        let series = match (e.series_id, e.original_date.as_deref()) {
            (Some(sid), Some(od)) => match (event_map.get(&sid), parse_date(od)) {
                (Some(new_sid), Ok(d)) => Some((*new_sid, d)),
                _ => continue,
            },
            _ => None,
        };
        let mut rule = e.rrule.clone();
        if let Some(r) = rule.as_mut() {
            if r.normalize(span.start_date()).is_err() {
                rule = None;
            }
        }
        let f = Fields {
            calendar_id: cal_map.get(&e.calendar_id).copied().unwrap_or(default_cal),
            title: crate::util::clip(&e.title, 200),
            notes: crate::util::clip(&e.notes, 10000),
            location: crate::util::clip(&e.location, 300),
            url: crate::util::clip(&e.url, 2000),
            span,
            color: e.color.clone().filter(|c| crate::util::is_color(c)),
            rule,
            reminders: e
                .reminders
                .iter()
                .copied()
                .filter(|m| (0..=40320).contains(m))
                .take(5)
                .collect(),
        };
        // 트랜잭션 안에서 같은 로직을 쓰기 위해 직접 INSERT
        let (start, end) = f.span.strings();
        let first = fmt_date(f.span.start_date());
        let last = match &f.rule {
            None => Some(fmt_date(f.span.last_date())),
            Some(r) => r
                .last(f.span.start_date())
                .map(|d| fmt_date(d + chrono::Duration::days(f.span.day_span()))),
        };
        let id = sqlx::query(
            "INSERT INTO events (user_id, calendar_id, series_id, original_date, title, notes, location, url, all_day, \
             start_at, end_at, color, rrule, exdates, reminders, first_date, last_date) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(user.id)
        .bind(f.calendar_id)
        .bind(series.map(|s| s.0))
        .bind(series.map(|s| fmt_date(s.1)))
        .bind(&f.title)
        .bind(&f.notes)
        .bind(&f.location)
        .bind(&f.url)
        .bind(f.span.all_day())
        .bind(start)
        .bind(end)
        .bind(&f.color)
        .bind(f.rule.as_ref().map(serde_json::to_string).transpose()?)
        .bind(serde_json::to_string(&e.exdates)?)
        .bind(serde_json::to_string(&f.reminders)?)
        .bind(first)
        .bind(last)
        .execute(&mut *tx)
        .await?
        .last_insert_rowid();
        event_map.insert(e.id, id);
        restored += 1;
    }
    let mut todo_count = 0;
    for t in &b.todos {
        sqlx::query(
            "INSERT INTO todos (user_id, calendar_id, title, notes, due_date, due_time, priority, done, done_at, rrule, \
             anchor_date, repeat_done, checklist, reminders) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(user.id)
        .bind(t.calendar_id.and_then(|c| cal_map.get(&c).copied()))
        .bind(crate::util::clip(&t.title, 300))
        .bind(crate::util::clip(&t.notes, 10000))
        .bind(t.due_date.as_deref().filter(|d| parse_date(d).is_ok()))
        .bind(&t.due_time)
        .bind(t.priority.clamp(0, 3))
        .bind(t.done)
        .bind(&t.done_at)
        .bind(t.rrule.as_ref().map(serde_json::to_string).transpose()?)
        .bind(t.anchor_date.as_deref().filter(|d| parse_date(d).is_ok()))
        .bind(t.repeat_done)
        .bind(serde_json::to_string(&t.checklist)?)
        .bind(serde_json::to_string(&crate::util::normalize_reminders(t.reminders.clone()))?)
        .execute(&mut *tx)
        .await?;
        todo_count += 1;
    }
    let mut s = b.settings;
    // 유효하지 않은 값은 기본값으로
    if s.validate().is_err() {
        s = Settings::default();
    }
    sqlx::query("INSERT INTO settings (user_id, data) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET data = excluded.data")
        .bind(user.id)
        .bind(serde_json::to_string(&s)?)
        .execute(&mut *tx)
        .await?;
    let routine_count = match &b.routines {
        Some(list) => Some(routines::restore_list(&mut tx, user.id, list).await?),
        None => None,
    };
    let memo_count = match &b.memos {
        Some(list) => Some(memos::restore_list(&mut tx, user.id, list).await?),
        None => None,
    };
    tx.commit().await?;
    Ok(Json(json!({
        "events": restored, "todos": todo_count, "calendars": cal_map.len(),
        "routines": routine_count, "memos": memo_count,
    })))
}
