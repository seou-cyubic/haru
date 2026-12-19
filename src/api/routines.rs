//! 루틴 API: 매일·매주·매월 체크리스트와 기간별 기록.
//!
//! 사용자 현지 시각은 화면이 `now`(YYYY-MM-DDTHH:MM)로 보낸다. 그 시각을 기준으로 지난 기간을 마감해
//! 기록이 없던 기간에는 '안 한 날' 줄을 만든다 (컴퓨터가 꺼져 있던 동안의 기간도 다음에 열 때 마감된다).

use std::collections::{BTreeMap, HashMap};

use axum::extract::{Path, State};
use axum::Json;
use chrono::{Datelike, Duration, Local, NaiveDate, NaiveDateTime, NaiveTime};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::SqlitePool;

use crate::api::settings;
use crate::auth::CurrentUser;
use crate::error::{bad, ApiJson, ApiQuery, AppError, AppResult};
use crate::routine::{streaks, Mark, Period, Rule, ALL_DAYS};
use crate::state::AppState;
use crate::util::{clip, fmt_date, fmt_datetime, is_color, now_iso, parse_date, parse_datetime};

pub const COLS: &str = "id, title, kind, unit, target, period, reset_time, reset_weekday, reset_day, days, color, \
                        show_in_calendar, start_period, closed_through, archived, sort_order";

const DEFAULT_COLORS: [&str; 6] = ["#F97316", "#10B981", "#0EA5E9", "#8B5CF6", "#EC4899", "#EAB308"];

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct RoutineRow {
    pub id: i64,
    pub title: String,
    pub kind: String,
    pub unit: String,
    pub target: Option<f64>,
    pub period: String,
    pub reset_time: String,
    pub reset_weekday: i64,
    pub reset_day: i64,
    pub days: i64,
    pub color: String,
    pub show_in_calendar: bool,
    pub start_period: String,
    pub closed_through: Option<String>,
    pub archived: bool,
    pub sort_order: i64,
}

impl RoutineRow {
    pub fn rule(&self) -> Rule {
        Rule {
            period: Period::parse(&self.period).unwrap_or(Period::Daily),
            reset: NaiveTime::parse_from_str(&self.reset_time, "%H:%M").unwrap_or(NaiveTime::MIN),
            weekday: self.reset_weekday.clamp(0, 6) as u32,
            day: self.reset_day.clamp(1, 31) as u32,
            days: match (self.days & 0x7f) as u8 {
                0 => ALL_DAYS,
                d => d,
            },
        }
    }

    fn is_number(&self) -> bool {
        self.kind == "number"
    }

    /// 기록을 시작한 기간 (지금 규칙에 맞춘 키)
    fn start(&self) -> NaiveDate {
        let rule = self.rule();
        parse_date(&self.start_period).map(|d| rule.containing(d)).unwrap_or(NaiveDate::MIN)
    }

    fn closed(&self) -> Option<NaiveDate> {
        self.closed_through.as_deref().and_then(|s| parse_date(s).ok())
    }

    /// 숫자 루틴은 목표 이상(목표가 없으면 0이 아닌 값)이면 '한 날'
    fn meets(&self, value: Option<f64>) -> bool {
        match (value, self.target) {
            (Some(v), Some(t)) => v >= t,
            (Some(v), None) => v != 0.0,
            (None, _) => false,
        }
    }
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct LogRow {
    pub routine_id: i64,
    pub period: String,
    pub done: bool,
    pub value: Option<f64>,
    pub checked_at: Option<String>,
}

#[derive(Debug, Clone)]
struct Log {
    done: bool,
    value: Option<f64>,
    checked_at: Option<String>,
}

fn log_of(row: &RoutineRow, l: &LogRow) -> Log {
    Log {
        done: if row.is_number() { row.meets(l.value) } else { l.done },
        value: l.value,
        checked_at: l.checked_at.clone(),
    }
}

/// 화면이 보낸 현지 시각 (없으면 서버 시각)
fn parse_now(now: Option<&str>) -> AppResult<NaiveDateTime> {
    match now.map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) => parse_datetime(s),
        None => Ok(Local::now().naive_local()),
    }
}

// ───────────────────────── 기간 마감 ─────────────────────────

/// 이 루틴의 지난 기간을 마감한다: 기록이 없던 (해야 하는) 기간은 '안 한 날'로 남긴다.
async fn close_one(db: &SqlitePool, r: &RoutineRow, now: NaiveDateTime) -> AppResult<()> {
    if r.archived {
        return Ok(());
    }
    let rule = r.rule();
    let current = rule.period_of(now);
    let start = r.start();
    let mut p = match r.closed() {
        Some(c) => {
            let x = rule.containing(c + Duration::days(1));
            if x <= c {
                rule.next(x)
            } else {
                x
            }
        }
        None => start,
    };
    if p < start {
        p = start;
    }
    if p >= current {
        return Ok(());
    }
    let mut tx = db.begin().await?;
    let mut guard = 0;
    while p < current && guard < 5000 {
        if rule.scheduled(p) {
            sqlx::query("INSERT OR IGNORE INTO routine_logs (routine_id, period, done) VALUES (?, ?, 0)")
                .bind(r.id)
                .bind(fmt_date(p))
                .execute(&mut *tx)
                .await?;
        }
        p = rule.next(p);
        guard += 1;
    }
    sqlx::query("UPDATE routines SET closed_through = ? WHERE id = ?")
        .bind(fmt_date(rule.prev(current)))
        .bind(r.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

async fn close_all(db: &SqlitePool, user_id: i64, now: NaiveDateTime) -> AppResult<()> {
    let rows = sqlx::query_as::<_, RoutineRow>(&format!("SELECT {COLS} FROM routines WHERE user_id = ? AND archived = 0"))
        .bind(user_id)
        .fetch_all(db)
        .await?;
    for r in &rows {
        close_one(db, r, now).await?;
    }
    Ok(())
}

// ───────────────────────── 조회 ─────────────────────────

async fn fetch_rows(db: &SqlitePool, user_id: i64) -> AppResult<Vec<RoutineRow>> {
    Ok(sqlx::query_as::<_, RoutineRow>(&format!(
        "SELECT {COLS} FROM routines WHERE user_id = ? ORDER BY archived, sort_order, id"
    ))
    .bind(user_id)
    .fetch_all(db)
    .await?)
}

async fn fetch_row(db: &SqlitePool, user_id: i64, id: i64) -> AppResult<RoutineRow> {
    sqlx::query_as::<_, RoutineRow>(&format!("SELECT {COLS} FROM routines WHERE id = ? AND user_id = ?"))
        .bind(id)
        .bind(user_id)
        .fetch_optional(db)
        .await?
        .ok_or(AppError::NotFound)
}

/// 루틴별 기록 (기간 키 순서)
async fn fetch_logs(db: &SqlitePool, rows: &[RoutineRow], user_id: i64) -> AppResult<HashMap<i64, BTreeMap<NaiveDate, Log>>> {
    let by_id: HashMap<i64, &RoutineRow> = rows.iter().map(|r| (r.id, r)).collect();
    let logs = if let [only] = rows {
        sqlx::query_as::<_, LogRow>(
            "SELECT l.routine_id, l.period, l.done, l.value, l.checked_at FROM routine_logs l \
             JOIN routines r ON r.id = l.routine_id WHERE r.user_id = ? AND l.routine_id = ?",
        )
        .bind(user_id)
        .bind(only.id)
        .fetch_all(db)
        .await?
    } else {
        sqlx::query_as::<_, LogRow>(
            "SELECT l.routine_id, l.period, l.done, l.value, l.checked_at FROM routine_logs l \
             JOIN routines r ON r.id = l.routine_id WHERE r.user_id = ?",
        )
        .bind(user_id)
        .fetch_all(db)
        .await?
    };
    let mut out: HashMap<i64, BTreeMap<NaiveDate, Log>> = HashMap::new();
    for l in &logs {
        let (Some(row), Ok(key)) = (by_id.get(&l.routine_id), parse_date(&l.period)) else { continue };
        out.entry(l.routine_id).or_default().insert(key, log_of(row, l));
    }
    Ok(out)
}

#[derive(Debug, Serialize)]
pub struct Slot {
    pub period: String,
    pub first_day: String,
    pub last_day: String,
    pub starts_at: String,
    pub ends_at: String,
    /// past: 지난 기간 / open: 지금 기간 / future: 아직 오지 않은 기간
    pub state: &'static str,
    /// done: 한 날 / missed: 안 한 날 / open: 아직 안 함(진행 중) / none: 기록 대상 아님 / future
    pub status: &'static str,
    pub scheduled: bool,
    pub value: Option<f64>,
    pub checked_at: Option<String>,
}

fn slot(rule: &Rule, key: NaiveDate, current: NaiveDate, logs: Option<&BTreeMap<NaiveDate, Log>>) -> Slot {
    let log = logs.and_then(|m| m.get(&key));
    let state = if key < current {
        "past"
    } else if key == current {
        "open"
    } else {
        "future"
    };
    let status = match (state, log) {
        ("future", _) => "future",
        (_, Some(l)) if l.done => "done",
        ("open", _) => "open",
        (_, Some(_)) => "missed",
        _ => "none",
    };
    Slot {
        period: fmt_date(key),
        first_day: fmt_date(key),
        last_day: fmt_date(rule.last_day(key)),
        starts_at: fmt_datetime(rule.starts_at(key)),
        ends_at: fmt_datetime(rule.ends_at(key)),
        state,
        status,
        scheduled: rule.scheduled(key),
        value: log.and_then(|l| l.value),
        checked_at: log.and_then(|l| l.checked_at.clone()),
    }
}

#[derive(Debug, Serialize)]
pub struct Totals {
    /// 지금 기간이 든 주(설정의 주 시작 요일 기준)·달·해의 합계
    pub week: f64,
    pub month: f64,
    pub year: f64,
}

#[derive(Debug, Serialize)]
pub struct Routine {
    pub id: i64,
    pub title: String,
    pub kind: String,
    pub unit: String,
    pub target: Option<f64>,
    pub period: String,
    pub reset_time: String,
    pub reset_weekday: i64,
    pub reset_day: i64,
    pub days: i64,
    pub color: String,
    pub show_in_calendar: bool,
    pub archived: bool,
    pub sort: i64,
    pub start_period: String,
    pub current: Slot,
    pub slot: Option<Slot>,
    pub streak: u32,
    pub best: u32,
    pub totals: Option<Totals>,
}

fn summarize(
    row: &RoutineRow,
    logs: Option<&BTreeMap<NaiveDate, Log>>,
    now: NaiveDateTime,
    date: Option<NaiveDate>,
    week_start: u8,
) -> Routine {
    let rule = row.rule();
    let current = rule.period_of(now);
    let marks: BTreeMap<NaiveDate, Mark> = logs
        .map(|m| m.iter().map(|(k, l)| (*k, Mark { done: l.done })).collect())
        .unwrap_or_default();
    let (streak, best) = streaks(&rule, &marks, current);
    let totals = row.is_number().then(|| {
        let back = (current.weekday().num_days_from_sunday() + 7 - u32::from(week_start % 7)) % 7;
        let week_from = current - Duration::days(i64::from(back));
        let week_to = week_from + Duration::days(6);
        let mut t = Totals { week: 0.0, month: 0.0, year: 0.0 };
        for (k, l) in logs.into_iter().flatten() {
            let Some(v) = l.value else { continue };
            if *k >= week_from && *k <= week_to {
                t.week += v;
            }
            if k.year() == current.year() {
                t.year += v;
                if k.month() == current.month() {
                    t.month += v;
                }
            }
        }
        t
    });
    Routine {
        id: row.id,
        title: row.title.clone(),
        kind: row.kind.clone(),
        unit: row.unit.clone(),
        target: row.target,
        period: rule.period.as_str().to_string(),
        reset_time: row.reset_time.clone(),
        reset_weekday: row.reset_weekday,
        reset_day: row.reset_day,
        days: i64::from(rule.days),
        color: row.color.clone(),
        show_in_calendar: row.show_in_calendar,
        archived: row.archived,
        sort: row.sort_order,
        start_period: row.start_period.clone(),
        current: slot(&rule, current, current, logs),
        slot: date.map(|d| slot(&rule, rule.containing(d), current, logs)),
        streak,
        best,
        totals,
    }
}

#[derive(Debug, Deserialize)]
pub struct ListQuery {
    pub now: Option<String>,
    /// 이 날짜가 든 기간의 기록도 함께 (slot)
    pub date: Option<String>,
}

pub async fn list(
    State(st): State<AppState>,
    user: CurrentUser,
    ApiQuery(q): ApiQuery<ListQuery>,
) -> AppResult<Json<Value>> {
    let now = parse_now(q.now.as_deref())?;
    let date = q.date.as_deref().map(parse_date).transpose()?;
    close_all(&st.db, user.id, now).await?;
    let rows = fetch_rows(&st.db, user.id).await?;
    let logs = fetch_logs(&st.db, &rows, user.id).await?;
    let week_start = settings::load(&st, user.id).await?.week_start;
    let list: Vec<Routine> = rows
        .iter()
        .map(|r| summarize(r, logs.get(&r.id), now, date, week_start))
        .collect();
    Ok(Json(json!({ "now": fmt_datetime(now), "routines": list })))
}

async fn summary_of(st: &AppState, user_id: i64, id: i64, now: NaiveDateTime) -> AppResult<Routine> {
    let row = fetch_row(&st.db, user_id, id).await?;
    let rows = vec![row];
    let logs = fetch_logs(&st.db, &rows, user_id).await?;
    let week_start = settings::load(st, user_id).await?.week_start;
    Ok(summarize(&rows[0], logs.get(&id), now, None, week_start))
}

#[derive(Debug, Deserialize)]
pub struct RangeQuery {
    pub from: String,
    pub to: String,
    pub now: Option<String>,
}

fn parse_range(q: &RangeQuery) -> AppResult<(NaiveDate, NaiveDate)> {
    let from = parse_date(&q.from)?;
    let to = parse_date(&q.to)?;
    if to < from || (to - from).num_days() > 800 {
        return Err(bad("기간이 올바르지 않습니다"));
    }
    Ok((from, to))
}

/// 캘린더에 그릴 기록. 매일 루틴은 그날에, 매주·매월 루틴은 한 날(체크한 날) 또는 기간의 마지막 날에 놓는다.
pub async fn records(
    State(st): State<AppState>,
    user: CurrentUser,
    ApiQuery(q): ApiQuery<RangeQuery>,
) -> AppResult<Json<Value>> {
    let now = parse_now(q.now.as_deref())?;
    let (from, to) = parse_range(&q)?;
    close_all(&st.db, user.id, now).await?;
    let rows: Vec<RoutineRow> = fetch_rows(&st.db, user.id)
        .await?
        .into_iter()
        .filter(|r| r.show_in_calendar)
        .collect();
    let by_id: HashMap<i64, &RoutineRow> = rows.iter().map(|r| (r.id, r)).collect();
    let logs = sqlx::query_as::<_, LogRow>(
        "SELECT l.routine_id, l.period, l.done, l.value, l.checked_at FROM routine_logs l \
         JOIN routines r ON r.id = l.routine_id \
         WHERE r.user_id = ? AND r.show_in_calendar = 1 AND l.period >= ? AND l.period <= ?",
    )
    .bind(user.id)
    .bind(fmt_date(from - Duration::days(32)))
    .bind(fmt_date(to))
    .fetch_all(&st.db)
    .await?;
    let mut out = Vec::new();
    for l in &logs {
        let (Some(row), Ok(key)) = (by_id.get(&l.routine_id), parse_date(&l.period)) else { continue };
        let rule = row.rule();
        let current = rule.period_of(now);
        if key > current {
            continue;
        }
        let log = log_of(row, l);
        let open = key == current;
        if open && !log.done && log.value.is_none() {
            continue;
        }
        let last = rule.last_day(key);
        let checked_day = log
            .checked_at
            .as_deref()
            .and_then(|s| parse_datetime(s).ok())
            .map(|t| t.date())
            .filter(|d| *d >= key && *d <= last);
        let date = match rule.period {
            Period::Daily => key,
            _ if log.done || open => checked_day.unwrap_or(last),
            _ => last,
        };
        if date < from || date > to {
            continue;
        }
        let status = if log.done {
            "done"
        } else if open {
            "open"
        } else {
            "missed"
        };
        out.push(json!({
            "routine_id": row.id,
            "period": fmt_date(key),
            "last_day": fmt_date(last),
            "date": fmt_date(date),
            "status": status,
            "value": log.value,
        }));
    }
    Ok(Json(Value::Array(out)))
}

/// 한 루틴의 기간별 기록 (기록 화면의 달력용) + 통계
pub async fn periods(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<i64>,
    ApiQuery(q): ApiQuery<RangeQuery>,
) -> AppResult<Json<Value>> {
    let now = parse_now(q.now.as_deref())?;
    let (from, to) = parse_range(&q)?;
    close_all(&st.db, user.id, now).await?;
    let row = fetch_row(&st.db, user.id, id).await?;
    let rows = vec![row];
    let logs = fetch_logs(&st.db, &rows, user.id).await?;
    let row = &rows[0];
    let rule = row.rule();
    let current = rule.period_of(now);
    let mine = logs.get(&id);
    let mut list = Vec::new();
    let (mut done, mut tracked, mut sum) = (0u32, 0u32, 0f64);
    let mut p = rule.containing(from);
    let mut guard = 0;
    while p <= to && guard < 1000 {
        let s = slot(&rule, p, current, mine);
        if s.state != "future" {
            if s.status == "done" {
                done += 1;
            }
            if s.status == "done" || s.status == "missed" {
                tracked += 1;
            }
            if p >= from {
                sum += s.value.unwrap_or(0.0);
            }
        }
        list.push(s);
        p = rule.next(p);
        guard += 1;
    }
    let week_start = settings::load(&st, user.id).await?.week_start;
    let routine = summarize(row, mine, now, None, week_start);
    Ok(Json(json!({
        "routine": routine,
        "periods": list,
        "stats": { "done": done, "tracked": tracked, "sum": sum },
    })))
}

// ───────────────────────── 기록 ─────────────────────────

#[derive(Debug, Deserialize)]
pub struct RecordInput {
    /// 체크 루틴: 한 날(true) / 안 한 날(false)
    pub done: Option<bool>,
    /// 숫자 루틴: 기록값 (null이면 지움)
    pub value: Option<f64>,
    pub now: Option<String>,
}

pub async fn put_record(
    State(st): State<AppState>,
    user: CurrentUser,
    Path((id, period)): Path<(i64, String)>,
    ApiJson(input): ApiJson<RecordInput>,
) -> AppResult<Json<Value>> {
    let now = parse_now(input.now.as_deref())?;
    close_all(&st.db, user.id, now).await?;
    let row = fetch_row(&st.db, user.id, id).await?;
    let rule = row.rule();
    let key = parse_date(&period)?;
    if !rule.is_key(key) {
        return Err(bad("기간이 맞지 않습니다. 화면을 새로 고쳐 주세요"));
    }
    let current = rule.period_of(now);
    if key > current {
        return Err(bad("아직 오지 않은 기간은 기록할 수 없습니다"));
    }
    let (done, value) = if row.is_number() {
        let v = input.value.filter(|v| v.is_finite() && v.abs() < 1e9);
        if input.value.is_some() && v.is_none() {
            return Err(bad("숫자가 올바르지 않습니다"));
        }
        (row.meets(v), v)
    } else {
        (input.done.ok_or_else(|| bad("한 날인지 안 한 날인지 알려 주세요"))?, None)
    };
    // 해야 했던 지난 기간을 '안 함'으로 돌리면 안 한 날로 남기고, 그 밖에는 기록을 지운다
    let tracked = rule.scheduled(key) && key >= row.start();
    let keep_missed = key < current && tracked;
    if done || value.is_some() || keep_missed {
        let checked = (done || value.is_some()).then(|| fmt_datetime(now));
        sqlx::query(
            "INSERT INTO routine_logs (routine_id, period, done, value, checked_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) \
             ON CONFLICT(routine_id, period) DO UPDATE SET done = excluded.done, value = excluded.value, \
             checked_at = excluded.checked_at, updated_at = excluded.updated_at",
        )
        .bind(id)
        .bind(fmt_date(key))
        .bind(done)
        .bind(value)
        .bind(checked)
        .bind(now_iso())
        .execute(&st.db)
        .await?;
    } else {
        sqlx::query("DELETE FROM routine_logs WHERE routine_id = ? AND period = ?")
            .bind(id)
            .bind(fmt_date(key))
            .execute(&st.db)
            .await?;
    }
    let routine = summary_of(&st, user.id, id, now).await?;
    Ok(Json(json!({ "routine": routine })))
}

// ───────────────────────── 만들기·고치기 ─────────────────────────

fn default_kind() -> String {
    "check".into()
}
fn default_period() -> String {
    "daily".into()
}
fn default_reset() -> String {
    "00:00".into()
}
fn default_one() -> i64 {
    1
}
fn default_days() -> i64 {
    i64::from(ALL_DAYS)
}
fn default_true() -> bool {
    true
}

#[derive(Debug, Deserialize)]
pub struct RoutineInput {
    #[serde(default)]
    pub title: String,
    #[serde(default = "default_kind")]
    pub kind: String,
    #[serde(default)]
    pub unit: String,
    pub target: Option<f64>,
    #[serde(default = "default_period")]
    pub period: String,
    #[serde(default = "default_reset")]
    pub reset_time: String,
    #[serde(default = "default_one")]
    pub reset_weekday: i64,
    #[serde(default = "default_one")]
    pub reset_day: i64,
    #[serde(default = "default_days")]
    pub days: i64,
    pub color: Option<String>,
    #[serde(default = "default_true")]
    pub show_in_calendar: bool,
    pub now: Option<String>,
}

struct Valid {
    title: String,
    kind: &'static str,
    unit: String,
    target: Option<f64>,
    period: Period,
    reset_time: String,
    reset_weekday: i64,
    reset_day: i64,
    days: i64,
    color: Option<String>,
    show_in_calendar: bool,
}

fn validate(input: &RoutineInput) -> AppResult<Valid> {
    let title = clip(&input.title, 100);
    if title.is_empty() {
        return Err(bad("루틴 이름을 적어 주세요"));
    }
    let kind = match input.kind.as_str() {
        "check" => "check",
        "number" => "number",
        _ => return Err(bad("기록 방식이 올바르지 않습니다")),
    };
    let period = Period::parse(&input.period).ok_or_else(|| bad("주기가 올바르지 않습니다"))?;
    let reset = NaiveTime::parse_from_str(input.reset_time.trim(), "%H:%M")
        .map_err(|_| bad("초기화 시각이 올바르지 않습니다"))?;
    if !(0..=6).contains(&input.reset_weekday) {
        return Err(bad("초기화 요일이 올바르지 않습니다"));
    }
    if !(1..=31).contains(&input.reset_day) {
        return Err(bad("초기화 날짜가 올바르지 않습니다"));
    }
    let days = input.days & 0x7f;
    if period == Period::Daily && days == 0 {
        return Err(bad("하는 요일을 하나 이상 골라 주세요"));
    }
    let target = match input.target {
        Some(t) if !t.is_finite() || t.abs() >= 1e9 => return Err(bad("목표가 올바르지 않습니다")),
        Some(t) if kind == "number" && t != 0.0 => Some(t),
        _ => None,
    };
    let color = match input.color.as_deref() {
        Some(c) if is_color(c) => Some(c.to_string()),
        Some(_) => return Err(bad("색이 올바르지 않습니다")),
        None => None,
    };
    Ok(Valid {
        title,
        kind,
        unit: if kind == "number" { clip(&input.unit, 12) } else { String::new() },
        target,
        period,
        reset_time: reset.format("%H:%M").to_string(),
        reset_weekday: input.reset_weekday,
        reset_day: input.reset_day,
        days: if days == 0 { i64::from(ALL_DAYS) } else { days },
        color,
        show_in_calendar: input.show_in_calendar,
    })
}

fn rule_of(v: &Valid) -> Rule {
    Rule {
        period: v.period,
        reset: NaiveTime::parse_from_str(&v.reset_time, "%H:%M").unwrap_or(NaiveTime::MIN),
        weekday: v.reset_weekday as u32,
        day: v.reset_day as u32,
        days: v.days as u8,
    }
}

pub async fn create(
    State(st): State<AppState>,
    user: CurrentUser,
    ApiJson(input): ApiJson<RoutineInput>,
) -> AppResult<Json<Value>> {
    let now = parse_now(input.now.as_deref())?;
    let v = validate(&input)?;
    let count: (i64, Option<i64>) = sqlx::query_as("SELECT COUNT(*), MAX(sort_order) FROM routines WHERE user_id = ?")
        .bind(user.id)
        .fetch_one(&st.db)
        .await?;
    if count.0 >= 200 {
        return Err(bad("루틴은 200개까지 만들 수 있습니다"));
    }
    let color = v
        .color
        .clone()
        .unwrap_or_else(|| DEFAULT_COLORS[(count.0 as usize) % DEFAULT_COLORS.len()].to_string());
    let start = rule_of(&v).period_of(now);
    let id = sqlx::query(
        "INSERT INTO routines (user_id, title, kind, unit, target, period, reset_time, reset_weekday, reset_day, days, \
         color, show_in_calendar, start_period, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(user.id)
    .bind(&v.title)
    .bind(v.kind)
    .bind(&v.unit)
    .bind(v.target)
    .bind(v.period.as_str())
    .bind(&v.reset_time)
    .bind(v.reset_weekday)
    .bind(v.reset_day)
    .bind(v.days)
    .bind(&color)
    .bind(v.show_in_calendar)
    .bind(fmt_date(start))
    .bind(count.1.map_or(0, |m| m + 1))
    .execute(&st.db)
    .await?
    .last_insert_rowid();
    let routine = summary_of(&st, user.id, id, now).await?;
    Ok(Json(json!({ "routine": routine })))
}

pub async fn update(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<i64>,
    ApiJson(input): ApiJson<RoutineInput>,
) -> AppResult<Json<Value>> {
    let now = parse_now(input.now.as_deref())?;
    // 규칙이 바뀌기 전에 지난 기간을 옛 규칙대로 마감
    close_all(&st.db, user.id, now).await?;
    let old = fetch_row(&st.db, user.id, id).await?;
    let v = validate(&input)?;
    let old_rule = old.rule();
    let new_rule = rule_of(&v);
    if old_rule.period != new_rule.period {
        let (n,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM routine_logs WHERE routine_id = ?")
            .bind(id)
            .fetch_one(&st.db)
            .await?;
        if n > 0 {
            return Err(bad("기록이 있는 루틴은 주기를 바꿀 수 없습니다. 새 루틴을 만들어 주세요"));
        }
    }
    if old.kind != v.kind {
        let (n,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM routine_logs WHERE routine_id = ? AND (done = 1 OR value IS NOT NULL)")
            .bind(id)
            .fetch_one(&st.db)
            .await?;
        if n > 0 {
            return Err(bad("기록이 있는 루틴은 기록 방식을 바꿀 수 없습니다"));
        }
    }
    let mut tx = st.db.begin().await?;
    let mut start = old.start_period.clone();
    let mut closed = old.closed_through.clone();
    if old_rule != new_rule {
        // 지금 기간의 기록은 새 규칙의 지금 기간으로 옮기고, 마감은 새 규칙 기준으로 다시 시작
        let old_cur = old_rule.period_of(now);
        let new_cur = new_rule.period_of(now);
        if old_cur != new_cur {
            sqlx::query(
                "UPDATE routine_logs SET period = ? WHERE routine_id = ? AND period = ? \
                 AND NOT EXISTS (SELECT 1 FROM routine_logs WHERE routine_id = ? AND period = ?)",
            )
            .bind(fmt_date(new_cur))
            .bind(id)
            .bind(fmt_date(old_cur))
            .bind(id)
            .bind(fmt_date(new_cur))
            .execute(&mut *tx)
            .await?;
        }
        let s = parse_date(&old.start_period).map(|d| new_rule.containing(d)).unwrap_or(new_cur);
        start = fmt_date(s.min(new_cur));
        closed = Some(fmt_date(new_rule.prev(new_cur)));
    }
    sqlx::query(
        "UPDATE routines SET title = ?, kind = ?, unit = ?, target = ?, period = ?, reset_time = ?, reset_weekday = ?, \
         reset_day = ?, days = ?, color = COALESCE(?, color), show_in_calendar = ?, start_period = ?, closed_through = ?, \
         updated_at = ? WHERE id = ? AND user_id = ?",
    )
    .bind(&v.title)
    .bind(v.kind)
    .bind(&v.unit)
    .bind(v.target)
    .bind(v.period.as_str())
    .bind(&v.reset_time)
    .bind(v.reset_weekday)
    .bind(v.reset_day)
    .bind(v.days)
    .bind(&v.color)
    .bind(v.show_in_calendar)
    .bind(&start)
    .bind(&closed)
    .bind(now_iso())
    .bind(id)
    .bind(user.id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    let routine = summary_of(&st, user.id, id, now).await?;
    Ok(Json(json!({ "routine": routine })))
}

pub async fn delete(State(st): State<AppState>, user: CurrentUser, Path(id): Path<i64>) -> AppResult<Json<Value>> {
    let res = sqlx::query("DELETE FROM routines WHERE id = ? AND user_id = ?")
        .bind(id)
        .bind(user.id)
        .execute(&st.db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(Json(json!({ "ok": true })))
}

#[derive(Debug, Deserialize)]
pub struct ArchiveInput {
    pub archived: bool,
    pub now: Option<String>,
}

/// 보관: 체크리스트와 마감에서 빼되 기록은 남긴다. 되돌리면 그 사이 기간은 '안 한 날'로 치지 않는다.
pub async fn archive(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<i64>,
    ApiJson(input): ApiJson<ArchiveInput>,
) -> AppResult<Json<Value>> {
    let now = parse_now(input.now.as_deref())?;
    let row = fetch_row(&st.db, user.id, id).await?;
    if input.archived {
        close_one(&st.db, &row, now).await?;
        sqlx::query("UPDATE routines SET archived = 1, updated_at = ? WHERE id = ?")
            .bind(now_iso())
            .bind(id)
            .execute(&st.db)
            .await?;
    } else if row.archived {
        let rule = row.rule();
        let current = rule.period_of(now);
        let (max_sort,): (Option<i64>,) = sqlx::query_as("SELECT MAX(sort_order) FROM routines WHERE user_id = ? AND archived = 0")
            .bind(user.id)
            .fetch_one(&st.db)
            .await?;
        sqlx::query("UPDATE routines SET archived = 0, closed_through = ?, sort_order = ?, updated_at = ? WHERE id = ?")
            .bind(fmt_date(rule.prev(current)))
            .bind(max_sort.map_or(0, |m| m + 1))
            .bind(now_iso())
            .bind(id)
            .execute(&st.db)
            .await?;
    }
    let routine = summary_of(&st, user.id, id, now).await?;
    Ok(Json(json!({ "routine": routine })))
}

#[derive(Debug, Deserialize)]
pub struct OrderInput {
    pub ids: Vec<i64>,
}

pub async fn reorder(
    State(st): State<AppState>,
    user: CurrentUser,
    ApiJson(input): ApiJson<OrderInput>,
) -> AppResult<Json<Value>> {
    let mut tx = st.db.begin().await?;
    for (i, id) in input.ids.iter().take(500).enumerate() {
        sqlx::query("UPDATE routines SET sort_order = ? WHERE id = ? AND user_id = ?")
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
pub struct BackupLog {
    pub period: String,
    pub done: bool,
    pub value: Option<f64>,
    pub checked_at: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct BackupRoutine {
    pub title: String,
    pub kind: String,
    pub unit: String,
    pub target: Option<f64>,
    pub period: String,
    pub reset_time: String,
    pub reset_weekday: i64,
    pub reset_day: i64,
    pub days: i64,
    pub color: String,
    pub show_in_calendar: bool,
    pub start_period: String,
    pub closed_through: Option<String>,
    pub archived: bool,
    pub sort: i64,
    pub logs: Vec<BackupLog>,
}

pub async fn backup_list(db: &SqlitePool, user_id: i64) -> AppResult<Vec<BackupRoutine>> {
    let rows = fetch_rows(db, user_id).await?;
    let logs = sqlx::query_as::<_, LogRow>(
        "SELECT l.routine_id, l.period, l.done, l.value, l.checked_at FROM routine_logs l \
         JOIN routines r ON r.id = l.routine_id WHERE r.user_id = ? ORDER BY l.routine_id, l.period",
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;
    let mut by: HashMap<i64, Vec<BackupLog>> = HashMap::new();
    for l in logs {
        by.entry(l.routine_id).or_default().push(BackupLog {
            period: l.period,
            done: l.done,
            value: l.value,
            checked_at: l.checked_at,
        });
    }
    Ok(rows
        .into_iter()
        .map(|r| BackupRoutine {
            logs: by.remove(&r.id).unwrap_or_default(),
            title: r.title,
            kind: r.kind,
            unit: r.unit,
            target: r.target,
            period: r.period,
            reset_time: r.reset_time,
            reset_weekday: r.reset_weekday,
            reset_day: r.reset_day,
            days: r.days,
            color: r.color,
            show_in_calendar: r.show_in_calendar,
            start_period: r.start_period,
            closed_through: r.closed_through,
            archived: r.archived,
            sort: r.sort_order,
        })
        .collect())
}

/// 백업의 루틴으로 바꾼다 (트랜잭션 안에서)
pub async fn restore_list(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    user_id: i64,
    list: &[BackupRoutine],
) -> AppResult<usize> {
    sqlx::query("DELETE FROM routines WHERE user_id = ?")
        .bind(user_id)
        .execute(&mut **tx)
        .await?;
    let mut n = 0;
    for (i, r) in list.iter().take(200).enumerate() {
        let input = RoutineInput {
            title: r.title.clone(),
            kind: r.kind.clone(),
            unit: r.unit.clone(),
            target: r.target,
            period: r.period.clone(),
            reset_time: r.reset_time.clone(),
            reset_weekday: r.reset_weekday,
            reset_day: r.reset_day,
            days: r.days,
            color: Some(r.color.clone()).filter(|c| is_color(c)),
            show_in_calendar: r.show_in_calendar,
            now: None,
        };
        let Ok(v) = validate(&input) else { continue };
        let start = parse_date(&r.start_period).map(fmt_date).unwrap_or_else(|_| fmt_date(Local::now().date_naive()));
        let id = sqlx::query(
            "INSERT INTO routines (user_id, title, kind, unit, target, period, reset_time, reset_weekday, reset_day, days, \
             color, show_in_calendar, start_period, closed_through, archived, sort_order) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(user_id)
        .bind(&v.title)
        .bind(v.kind)
        .bind(&v.unit)
        .bind(v.target)
        .bind(v.period.as_str())
        .bind(&v.reset_time)
        .bind(v.reset_weekday)
        .bind(v.reset_day)
        .bind(v.days)
        .bind(v.color.as_deref().unwrap_or(DEFAULT_COLORS[i % DEFAULT_COLORS.len()]))
        .bind(v.show_in_calendar)
        .bind(start)
        .bind(r.closed_through.as_deref().filter(|d| parse_date(d).is_ok()))
        .bind(r.archived)
        .bind(r.sort)
        .execute(&mut **tx)
        .await?
        .last_insert_rowid();
        for l in &r.logs {
            if parse_date(&l.period).is_err() {
                continue;
            }
            sqlx::query("INSERT OR IGNORE INTO routine_logs (routine_id, period, done, value, checked_at) VALUES (?, ?, ?, ?, ?)")
                .bind(id)
                .bind(&l.period)
                .bind(l.done)
                .bind(l.value.filter(|v| v.is_finite()))
                .bind(l.checked_at.as_deref().filter(|s| parse_datetime(s).is_ok()))
                .execute(&mut **tx)
                .await?;
        }
        n += 1;
    }
    Ok(n)
}
