//! 공휴일·음력·절기·기념일 조회 (로그인 불필요, 캐시 가능)

use axum::http::header;
use axum::response::{IntoResponse, Response};
use axum::Json;
use chrono::{Duration, NaiveDate};
use serde::{Deserialize, Serialize};

use crate::error::{bad, ApiQuery, AppResult};
use crate::holidays::{self, lunar, Holiday, Observance, SolarTerm};
use crate::util::parse_date;

#[derive(Deserialize)]
pub struct RangeQuery {
    from: String,
    to: String,
}

#[derive(Serialize)]
struct DaysResponse {
    from: NaiveDate,
    to: NaiveDate,
    holidays: &'static [Holiday],
    /// from부터 하루씩 [음력월, 음력일, 윤달(0/1)] — 범위 밖이면 null
    lunar: Vec<Option<[u8; 3]>>,
    terms: Vec<SolarTerm>,
    observances: &'static [Observance],
}

pub async fn get(ApiQuery(q): ApiQuery<RangeQuery>) -> AppResult<Response> {
    let from = parse_date(&q.from)?;
    let to = parse_date(&q.to)?;
    if to < from || (to - from).num_days() > 400 {
        return Err(bad("조회 기간은 400일 이내여야 합니다"));
    }
    let mut lunar_days = Vec::with_capacity((to - from).num_days() as usize + 1);
    let mut d = from;
    while d <= to {
        lunar_days.push(lunar::solar_to_lunar(d).map(|l| [l.month, l.day, l.leap as u8]));
        d += Duration::days(1);
    }
    let body = DaysResponse {
        from,
        to,
        holidays: holidays::in_range(from, to),
        lunar: lunar_days,
        terms: holidays::solar_terms_in_range(from, to),
        observances: holidays::observances_in_range(from, to),
    };
    Ok((
        [(header::CACHE_CONTROL, "public, max-age=86400")],
        Json(body),
    )
        .into_response())
}

#[derive(Serialize)]
pub struct YearSummary {
    year: i32,
    supported: [i32; 2],
    holidays: &'static [Holiday],
}

#[derive(Deserialize)]
pub struct YearQuery {
    year: i32,
}

/// 연도별 공휴일 목록
pub async fn year(ApiQuery(q): ApiQuery<YearQuery>) -> AppResult<Response> {
    if !(holidays::FIRST_YEAR..=holidays::LAST_YEAR).contains(&q.year) {
        return Err(bad(format!(
            "{}~{}년만 지원합니다",
            holidays::FIRST_YEAR,
            holidays::LAST_YEAR
        )));
    }
    let body = YearSummary {
        year: q.year,
        supported: [holidays::FIRST_YEAR, holidays::LAST_YEAR],
        holidays: holidays::for_year(q.year),
    };
    Ok((
        [(header::CACHE_CONTROL, "public, max-age=86400")],
        Json(body),
    )
        .into_response())
}
