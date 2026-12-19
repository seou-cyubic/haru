//! 일정 API. 반복 일정은 원본 1행 + 개별 수정본(series_id) + 예외 날짜(exdates)로 저장하고,
//! 조회할 때 요청 구간만 Rust에서 전개한다.

use std::collections::HashSet;

use axum::extract::{Path, State};
use axum::Json;
use chrono::{Duration, NaiveDate, NaiveDateTime, NaiveTime};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::SqlitePool;

use crate::api::calendars;
use crate::auth::CurrentUser;
use crate::error::{bad, ApiJson, ApiQuery, AppError, AppResult};
use crate::recurrence::{parse_exdates, Rule};
use crate::state::AppState;
use crate::util::{clip, fmt_date, fmt_datetime, is_color, now_iso, parse_date, parse_datetime};

pub const COLS: &str =
    "id, calendar_id, series_id, original_date, title, notes, location, url, all_day, \
                        start_at, end_at, color, rrule, exdates, reminders";

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct EventRow {
    pub id: i64,
    pub calendar_id: i64,
    pub series_id: Option<i64>,
    pub original_date: Option<String>,
    pub title: String,
    pub notes: String,
    pub location: String,
    pub url: String,
    pub all_day: bool,
    pub start_at: String,
    pub end_at: String,
    pub color: Option<String>,
    pub rrule: Option<String>,
    pub exdates: String,
    pub reminders: String,
}

impl EventRow {
    pub fn rule(&self) -> Option<Rule> {
        self.rrule
            .as_deref()
            .and_then(|s| serde_json::from_str(s).ok())
    }
    pub fn span(&self) -> AppResult<Span> {
        Span::parse(self.all_day, &self.start_at, &self.end_at)
    }
    pub fn reminder_list(&self) -> Vec<i32> {
        serde_json::from_str(&self.reminders).unwrap_or_default()
    }
}

// ───────────────────────── 시간 구간 ─────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Span {
    /// 종일: 시작일 ~ 마지막 날(포함)
    AllDay { start: NaiveDate, end: NaiveDate },
    /// 시간 지정: 시작 시각 ~ 종료 시각
    Timed {
        start: NaiveDateTime,
        end: NaiveDateTime,
    },
}

impl Span {
    pub fn parse(all_day: bool, start: &str, end: &str) -> AppResult<Span> {
        if all_day {
            let s = parse_date(&start[..start.len().min(10)])?;
            let e = parse_date(&end[..end.len().min(10)])?;
            if e < s {
                return Err(bad("종료일이 시작일보다 빠릅니다"));
            }
            Ok(Span::AllDay { start: s, end: e })
        } else {
            let s = parse_datetime(start)?;
            let e = parse_datetime(end)?;
            if e <= s {
                return Err(bad("종료 시각은 시작 시각보다 늦어야 합니다"));
            }
            Ok(Span::Timed { start: s, end: e })
        }
    }

    pub fn start_date(&self) -> NaiveDate {
        match self {
            Span::AllDay { start, .. } => *start,
            Span::Timed { start, .. } => start.date(),
        }
    }

    /// 일정이 걸치는 마지막 날 (자정에 끝나는 일정은 전날까지)
    pub fn last_date(&self) -> NaiveDate {
        match self {
            Span::AllDay { end, .. } => *end,
            Span::Timed { start, end } => {
                if end.time() == NaiveTime::MIN && end.date() > start.date() {
                    end.date() - Duration::days(1)
                } else {
                    end.date()
                }
            }
        }
    }

    pub fn day_span(&self) -> i64 {
        (self.last_date() - self.start_date()).num_days()
    }

    pub fn shift(&self, days: i64) -> Span {
        let d = Duration::days(days);
        match *self {
            Span::AllDay { start, end } => Span::AllDay {
                start: start + d,
                end: end + d,
            },
            Span::Timed { start, end } => Span::Timed {
                start: start + d,
                end: end + d,
            },
        }
    }

    pub fn strings(&self) -> (String, String) {
        match self {
            Span::AllDay { start, end } => (fmt_date(*start), fmt_date(*end)),
            Span::Timed { start, end } => (fmt_datetime(*start), fmt_datetime(*end)),
        }
    }

    pub fn all_day(&self) -> bool {
        matches!(self, Span::AllDay { .. })
    }
}

// ───────────────────────── 응답 형식 ─────────────────────────

/// 화면에 그릴 일정 하나 (반복 일정은 발생 1회)
#[derive(Debug, Serialize)]
pub struct Occurrence {
    pub key: String,
    pub id: i64,
    pub series_id: Option<i64>,
    /// 반복 일정에서 이 발생의 원래 날짜
    pub occurrence: Option<NaiveDate>,
    pub recurring: bool,
    pub is_override: bool,
    pub calendar_id: i64,
    pub title: String,
    pub notes: String,
    pub location: String,
    pub url: String,
    pub all_day: bool,
    pub start: String,
    pub end: String,
    pub color: Option<String>,
    pub reminders: Vec<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rrule: Option<Rule>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repeat_text: Option<String>,
}

/// 편집용 원본
#[derive(Debug, Serialize)]
pub struct EventDetail {
    pub id: i64,
    pub series_id: Option<i64>,
    pub original_date: Option<String>,
    pub calendar_id: i64,
    pub title: String,
    pub notes: String,
    pub location: String,
    pub url: String,
    pub all_day: bool,
    pub start: String,
    pub end: String,
    pub color: Option<String>,
    pub rrule: Option<Rule>,
    pub exdates: Vec<NaiveDate>,
    pub reminders: Vec<i32>,
    pub repeat_text: Option<String>,
}

impl From<&EventRow> for EventDetail {
    fn from(r: &EventRow) -> Self {
        let rule = r.rule();
        let repeat_text = rule
            .as_ref()
            .and_then(|rule| r.span().ok().map(|s| rule.describe(s.start_date())));
        let mut exdates: Vec<NaiveDate> = parse_exdates(&r.exdates).into_iter().collect();
        exdates.sort();
        EventDetail {
            id: r.id,
            series_id: r.series_id,
            original_date: r.original_date.clone(),
            calendar_id: r.calendar_id,
            title: r.title.clone(),
            notes: r.notes.clone(),
            location: r.location.clone(),
            url: r.url.clone(),
            all_day: r.all_day,
            start: r.start_at.clone(),
            end: r.end_at.clone(),
            color: r.color.clone(),
            rrule: rule,
            exdates,
            reminders: r.reminder_list(),
            repeat_text,
        }
    }
}

fn occurrence_of(
    row: &EventRow,
    span: Span,
    occ: Option<NaiveDate>,
    rule: Option<&Rule>,
) -> Occurrence {
    let (start, end) = span.strings();
    let is_override = row.series_id.is_some();
    let recurring = rule.is_some() || is_override;
    let original = row
        .original_date
        .as_deref()
        .and_then(|s| parse_date(s).ok());
    Occurrence {
        key: match occ {
            Some(d) if rule.is_some() => format!("{}:{}", row.id, d),
            _ => row.id.to_string(),
        },
        id: row.id,
        series_id: if rule.is_some() {
            Some(row.id)
        } else {
            row.series_id
        },
        occurrence: occ.or(original),
        recurring,
        is_override,
        calendar_id: row.calendar_id,
        title: row.title.clone(),
        notes: row.notes.clone(),
        location: row.location.clone(),
        url: row.url.clone(),
        all_day: span.all_day(),
        start,
        end,
        color: row.color.clone(),
        reminders: row.reminder_list(),
        rrule: rule.cloned(),
        repeat_text: rule.map(|r| r.describe(span.start_date())),
    }
}

/// 한 행을 [from, to] 구간에 맞게 전개
pub fn expand(row: &EventRow, from: NaiveDate, to: NaiveDate, out: &mut Vec<Occurrence>) {
    let Ok(span) = row.span() else { return };
    match row.rule() {
        None => {
            if span.start_date() <= to && span.last_date() >= from {
                out.push(occurrence_of(row, span, None, None));
            }
        }
        Some(rule) => {
            let ex: HashSet<NaiveDate> = parse_exdates(&row.exdates);
            let base = span.start_date();
            for d in rule.between(base, from - Duration::days(span.day_span()), to, 5000) {
                if ex.contains(&d) || rule.is_skipped_holiday(d) {
                    continue;
                }
                let s = span.shift((d - base).num_days());
                out.push(occurrence_of(row, s, Some(d), Some(&rule)));
            }
        }
    }
}

// ───────────────────────── 입력 검증 ─────────────────────────

#[derive(Debug, Clone, Deserialize)]
pub struct EventInput {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub location: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub all_day: bool,
    pub start: String,
    pub end: String,
    pub calendar_id: Option<i64>,
    pub color: Option<String>,
    pub rrule: Option<Rule>,
    #[serde(default)]
    pub reminders: Vec<i32>,
}

#[derive(Debug, Clone)]
pub struct Fields {
    pub calendar_id: i64,
    pub title: String,
    pub notes: String,
    pub location: String,
    pub url: String,
    pub span: Span,
    pub color: Option<String>,
    pub rule: Option<Rule>,
    pub reminders: Vec<i32>,
}

pub async fn validate(st: &AppState, user_id: i64, input: EventInput) -> AppResult<Fields> {
    let mut title = clip(&input.title, 200);
    if title.is_empty() {
        title = "(제목 없음)".into();
    }
    let span = Span::parse(input.all_day, &input.start, &input.end)?;
    if span.day_span() > 731 {
        return Err(bad("일정 기간은 2년을 넘을 수 없습니다"));
    }
    let color = match input.color.as_deref().map(str::trim) {
        None | Some("") => None,
        Some(c) if is_color(c) => Some(c.to_uppercase()),
        Some(_) => return Err(bad("색은 #RRGGBB 형식이어야 합니다")),
    };
    let mut url = clip(&input.url, 2000);
    if !url.is_empty() && !url.contains("://") {
        url = format!("https://{url}");
    }
    if !url.is_empty() && !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err(bad("링크는 http(s) 주소만 사용할 수 있습니다"));
    }
    let reminders = crate::util::normalize_reminders(input.reminders);
    Ok(Fields {
        calendar_id: calendars::resolve(st, user_id, input.calendar_id).await?,
        title,
        notes: clip(&input.notes, 10000),
        location: clip(&input.location, 300),
        url,
        span,
        color,
        rule: input.rrule,
        reminders,
    })
}

/// 반복 규칙을 정리하고, 시작일이 규칙에 맞지 않으면 첫 발생일로 옮긴다.
fn finalize(fields: &mut Fields) -> AppResult<()> {
    if let Some(rule) = fields.rule.as_mut() {
        let start = fields.span.start_date();
        let first = rule.normalize(start).map_err(bad)?;
        if first != start {
            fields.span = fields.span.shift((first - start).num_days());
        }
    }
    Ok(())
}

fn range_dates(span: &Span, rule: Option<&Rule>) -> (String, Option<String>) {
    let first = fmt_date(span.start_date());
    let last = match rule {
        None => Some(span.last_date()),
        Some(r) => r
            .last(span.start_date())
            .map(|d| d + Duration::days(span.day_span())),
    };
    (first, last.map(fmt_date))
}

// ───────────────────────── DB 헬퍼 ─────────────────────────

pub async fn fetch_row(db: &SqlitePool, user_id: i64, id: i64) -> AppResult<EventRow> {
    sqlx::query_as::<_, EventRow>(&format!(
        "SELECT {COLS} FROM events WHERE id = ? AND user_id = ?"
    ))
    .bind(id)
    .bind(user_id)
    .fetch_optional(db)
    .await?
    .ok_or(AppError::NotFound)
}

pub async fn insert_row(
    db: &SqlitePool,
    user_id: i64,
    f: &Fields,
    series: Option<(i64, NaiveDate)>,
    exdates: &[NaiveDate],
) -> AppResult<i64> {
    let (start, end) = f.span.strings();
    let (first, last) = range_dates(&f.span, f.rule.as_ref());
    let rule_json = f.rule.as_ref().map(serde_json::to_string).transpose()?;
    let id = sqlx::query(
        "INSERT INTO events (user_id, calendar_id, series_id, original_date, title, notes, location, url, all_day, \
         start_at, end_at, color, rrule, exdates, reminders, first_date, last_date) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(user_id)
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
    .bind(rule_json)
    .bind(serde_json::to_string(exdates)?)
    .bind(serde_json::to_string(&f.reminders)?)
    .bind(first)
    .bind(last)
    .execute(db)
    .await?
    .last_insert_rowid();
    Ok(id)
}

async fn update_row(
    db: &SqlitePool,
    user_id: i64,
    id: i64,
    f: &Fields,
    exdates: &[NaiveDate],
) -> AppResult<()> {
    let (start, end) = f.span.strings();
    let (first, last) = range_dates(&f.span, f.rule.as_ref());
    let rule_json = f.rule.as_ref().map(serde_json::to_string).transpose()?;
    sqlx::query(
        "UPDATE events SET calendar_id = ?, title = ?, notes = ?, location = ?, url = ?, all_day = ?, start_at = ?, \
         end_at = ?, color = ?, rrule = ?, exdates = ?, reminders = ?, first_date = ?, last_date = ?, updated_at = ? \
         WHERE id = ? AND user_id = ?",
    )
    .bind(f.calendar_id)
    .bind(&f.title)
    .bind(&f.notes)
    .bind(&f.location)
    .bind(&f.url)
    .bind(f.span.all_day())
    .bind(start)
    .bind(end)
    .bind(&f.color)
    .bind(rule_json)
    .bind(serde_json::to_string(exdates)?)
    .bind(serde_json::to_string(&f.reminders)?)
    .bind(first)
    .bind(last)
    .bind(now_iso())
    .bind(id)
    .bind(user_id)
    .execute(db)
    .await?;
    Ok(())
}

fn fields_of(row: &EventRow) -> AppResult<Fields> {
    Ok(Fields {
        calendar_id: row.calendar_id,
        title: row.title.clone(),
        notes: row.notes.clone(),
        location: row.location.clone(),
        url: row.url.clone(),
        span: row.span()?,
        color: row.color.clone(),
        rule: row.rule(),
        reminders: row.reminder_list(),
    })
}

async fn add_exdate(db: &SqlitePool, row: &EventRow, date: NaiveDate) -> AppResult<()> {
    let mut ex: Vec<NaiveDate> = parse_exdates(&row.exdates).into_iter().collect();
    if !ex.contains(&date) {
        ex.push(date);
    }
    ex.sort();
    sqlx::query("UPDATE events SET exdates = ?, updated_at = ? WHERE id = ?")
        .bind(serde_json::to_string(&ex)?)
        .bind(now_iso())
        .bind(row.id)
        .execute(db)
        .await?;
    Ok(())
}

/// 반복 일정을 `at` 직전에서 끝낸다 (그 이후 개별 수정본도 삭제)
async fn truncate_series(
    db: &SqlitePool,
    user_id: i64,
    master: &EventRow,
    at: NaiveDate,
) -> AppResult<()> {
    let mut f = fields_of(master)?;
    let Some(rule) = f.rule.as_mut() else {
        return Ok(());
    };
    rule.count = None;
    rule.until = Some(at - Duration::days(1));
    let ex: Vec<NaiveDate> = parse_exdates(&master.exdates)
        .into_iter()
        .filter(|d| *d < at)
        .collect();
    update_row(db, user_id, master.id, &f, &ex).await?;
    sqlx::query("DELETE FROM events WHERE series_id = ? AND original_date >= ?")
        .bind(master.id)
        .bind(fmt_date(at))
        .execute(db)
        .await?;
    Ok(())
}

// ───────────────────────── 핸들러 ─────────────────────────

#[derive(Deserialize)]
pub struct RangeQuery {
    from: String,
    to: String,
}

pub async fn list(
    State(st): State<AppState>,
    user: CurrentUser,
    ApiQuery(q): ApiQuery<RangeQuery>,
) -> AppResult<Json<Vec<Occurrence>>> {
    let from = parse_date(&q.from)?;
    let to = parse_date(&q.to)?;
    if to < from || (to - from).num_days() > 800 {
        return Err(bad("조회 기간은 800일 이내여야 합니다"));
    }
    let rows = sqlx::query_as::<_, EventRow>(&format!(
        "SELECT {COLS} FROM events WHERE user_id = ? AND first_date <= ? AND (last_date IS NULL OR last_date >= ?)"
    ))
    .bind(user.id)
    .bind(fmt_date(to))
    .bind(fmt_date(from))
    .fetch_all(&st.db)
    .await?;
    let mut out = Vec::new();
    for row in &rows {
        expand(row, from, to, &mut out);
    }
    out.sort_by(|a, b| {
        a.start
            .cmp(&b.start)
            .then(a.end.cmp(&b.end))
            .then(a.id.cmp(&b.id))
    });
    Ok(Json(out))
}

pub async fn get_one(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<i64>,
) -> AppResult<Json<EventDetail>> {
    let row = fetch_row(&st.db, user.id, id).await?;
    Ok(Json(EventDetail::from(&row)))
}

pub async fn create(
    State(st): State<AppState>,
    user: CurrentUser,
    ApiJson(input): ApiJson<EventInput>,
) -> AppResult<Json<EventDetail>> {
    let mut f = validate(&st, user.id, input).await?;
    finalize(&mut f)?;
    let id = insert_row(&st.db, user.id, &f, None, &[]).await?;
    let row = fetch_row(&st.db, user.id, id).await?;
    Ok(Json(EventDetail::from(&row)))
}

#[derive(Deserialize)]
pub struct ScopeQuery {
    /// this | following | all
    scope: Option<String>,
    /// 반복 일정에서 선택한 발생의 원래 날짜
    occurrence: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Scope {
    This,
    Following,
    All,
}

fn scope_of(q: &ScopeQuery, default: Scope) -> AppResult<Scope> {
    match q.scope.as_deref() {
        None | Some("") => Ok(default),
        Some("this") => Ok(Scope::This),
        Some("following") => Ok(Scope::Following),
        Some("all") => Ok(Scope::All),
        Some(other) => Err(bad(format!("알 수 없는 범위: {other}"))),
    }
}

pub async fn update(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<i64>,
    ApiQuery(q): ApiQuery<ScopeQuery>,
    ApiJson(input): ApiJson<EventInput>,
) -> AppResult<Json<Value>> {
    let row = fetch_row(&st.db, user.id, id).await?;
    let mut f = validate(&st, user.id, input).await?;
    let occurrence = q.occurrence.as_deref().map(parse_date).transpose()?;
    let db = &st.db;

    // 1) 단일 일정
    if row.rrule.is_none() && row.series_id.is_none() {
        finalize(&mut f)?;
        update_row(db, user.id, id, &f, &[]).await?;
        return Ok(Json(json!({ "id": id })));
    }

    // 2) 개별 수정본
    if let Some(master_id) = row.series_id {
        let original = row
            .original_date
            .as_deref()
            .map(parse_date)
            .transpose()?
            .ok_or_else(|| bad("손상된 일정"))?;
        match scope_of(&q, Scope::This)? {
            Scope::This => {
                f.rule = None;
                update_row(db, user.id, id, &f, &[]).await?;
                return Ok(Json(json!({ "id": id })));
            }
            scope => {
                let master = fetch_row(db, user.id, master_id).await?;
                let new_id = edit_series(db, user.id, &master, f, original, scope).await?;
                return Ok(Json(json!({ "id": new_id })));
            }
        }
    }

    // 3) 반복 원본
    let scope = scope_of(&q, Scope::All)?;
    let occ = match (scope, occurrence) {
        (Scope::All, None) => row.span()?.start_date(),
        (_, Some(d)) => d,
        (_, None) => return Err(bad("occurrence(발생 날짜)가 필요합니다")),
    };
    if scope == Scope::This {
        f.rule = None;
        let mut tx = db.begin().await?;
        // 같은 날짜의 기존 수정본이 있으면 정리
        sqlx::query("DELETE FROM events WHERE series_id = ? AND original_date = ?")
            .bind(row.id)
            .bind(fmt_date(occ))
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        add_exdate(db, &row, occ).await?;
        let new_id = insert_row(db, user.id, &f, Some((row.id, occ)), &[]).await?;
        return Ok(Json(json!({ "id": new_id })));
    }
    let new_id = edit_series(db, user.id, &row, f, occ, scope).await?;
    Ok(Json(json!({ "id": new_id })))
}

/// 반복 일정 전체(All) 또는 이후(Following) 수정
async fn edit_series(
    db: &SqlitePool,
    user_id: i64,
    master: &EventRow,
    mut f: Fields,
    occurrence: NaiveDate,
    scope: Scope,
) -> AppResult<i64> {
    let master_span = master.span()?;
    let master_start = master_span.start_date();
    let old_rule = master.rule();

    if scope == Scope::Following && occurrence > master_start {
        // 기존 반복은 occurrence 전날까지, 새 반복은 occurrence부터
        if let (Some(old), Some(new_rule)) = (old_rule.as_ref(), f.rule.as_mut()) {
            if old.count.is_some() && new_rule.count == old.count {
                let before = old.count_before(master_start, occurrence);
                new_rule.count = Some(old.count.unwrap_or(1).saturating_sub(before).max(1));
            }
        }
        finalize(&mut f)?;
        let carried: Vec<NaiveDate> = if f.span.start_date() == occurrence {
            parse_exdates(&master.exdates)
                .into_iter()
                .filter(|d| *d > occurrence)
                .collect()
        } else {
            Vec::new()
        };
        truncate_series(db, user_id, master, occurrence).await?;
        return insert_row(db, user_id, &f, None, &carried).await;
    }

    // 전체 수정: 편집한 발생에서의 변화를 반복 시작점 기준으로 옮겨 적용
    f.span = f.span.shift((master_start - occurrence).num_days());
    finalize(&mut f)?;
    let schedule_changed = f.span != master_span || f.rule != old_rule;
    let exdates: Vec<NaiveDate> = if schedule_changed || f.rule.is_none() {
        sqlx::query("DELETE FROM events WHERE series_id = ?")
            .bind(master.id)
            .execute(db)
            .await?;
        Vec::new()
    } else {
        parse_exdates(&master.exdates).into_iter().collect()
    };
    update_row(db, user_id, master.id, &f, &exdates).await?;
    Ok(master.id)
}

pub async fn delete(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<i64>,
    ApiQuery(q): ApiQuery<ScopeQuery>,
) -> AppResult<Json<Value>> {
    let db = &st.db;
    let row = fetch_row(db, user.id, id).await?;
    let uid = user.id;
    let delete_row = |rid: i64| async move {
        sqlx::query("DELETE FROM events WHERE id = ? AND user_id = ?")
            .bind(rid)
            .bind(uid)
            .execute(db)
            .await
    };

    if row.rrule.is_none() && row.series_id.is_none() {
        delete_row(id).await?;
        return Ok(Json(json!({ "ok": true })));
    }
    if let Some(master_id) = row.series_id {
        let original = row
            .original_date
            .as_deref()
            .map(parse_date)
            .transpose()?
            .ok_or_else(|| bad("손상된 일정"))?;
        match scope_of(&q, Scope::This)? {
            Scope::This => {
                delete_row(id).await?;
            }
            Scope::All => {
                delete_row(master_id).await?;
            }
            Scope::Following => {
                let master = fetch_row(db, user.id, master_id).await?;
                if original <= master.span()?.start_date() {
                    delete_row(master_id).await?;
                } else {
                    truncate_series(db, user.id, &master, original).await?;
                }
            }
        }
        return Ok(Json(json!({ "ok": true })));
    }
    let scope = scope_of(&q, Scope::All)?;
    let occ = q.occurrence.as_deref().map(parse_date).transpose()?;
    match (scope, occ) {
        (Scope::All, _) => {
            delete_row(id).await?;
        }
        (Scope::This, Some(d)) => {
            add_exdate(db, &row, d).await?;
        }
        (Scope::Following, Some(d)) => {
            if d <= row.span()?.start_date() {
                delete_row(id).await?;
            } else {
                truncate_series(db, user.id, &row, d).await?;
            }
        }
        (_, None) => return Err(bad("occurrence(발생 날짜)가 필요합니다")),
    }
    Ok(Json(json!({ "ok": true })))
}
