//! 한국·일본 공휴일 엔진 + 음력/24절기/기념일.
//!
//! 지원 범위: 1949 ~ 2100년. 서버 시작 시 전체를 한 번 계산해 메모리에 두고(수 ms)
//! 이후 조회는 이진 탐색으로 처리한다.

#[rustfmt::skip]
pub mod astro_data;
pub mod japan;
pub mod korea;
pub mod lunar;

use std::sync::LazyLock;

use chrono::{Datelike, Duration, NaiveDate};
use serde::{Deserialize, Serialize};

pub const FIRST_YEAR: i32 = 1949;
pub const LAST_YEAR: i32 = 2100;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Country {
    Kr,
    Jp,
}

impl Country {
    pub fn code(self) -> &'static str {
        match self {
            Country::Kr => "kr",
            Country::Jp => "jp",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    /// 법정 공휴일 / 国民の祝日
    Public,
    /// 대체공휴일 / 振替休日
    Substitute,
    /// 国民の休日 (앞뒤가 축일인 날)
    Bridge,
    /// 임시공휴일·특별 휴일
    Special,
    /// 선거일
    Election,
}

#[derive(Clone, Debug, Serialize)]
pub struct Holiday {
    pub date: NaiveDate,
    pub country: Country,
    pub kind: Kind,
    /// 한국어 이름
    pub name: String,
    /// 현지 이름 (한국은 동일, 일본은 일본어)
    pub local_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

static HOLIDAYS: LazyLock<Vec<Holiday>> = LazyLock::new(|| {
    let mut v = Vec::with_capacity(8000);
    for year in FIRST_YEAR..=LAST_YEAR {
        v.extend(korea::holidays(year));
        v.extend(japan::holidays(year));
    }
    v.sort_by(|a, b| a.date.cmp(&b.date).then(a.country.cmp(&b.country)));
    v
});

/// 서버 시작 시 미리 계산
pub fn warm_up() -> usize {
    HOLIDAYS.len() + OBSERVANCES.len()
}

fn slice_range<T>(v: &[T], from: NaiveDate, to: NaiveDate, key: impl Fn(&T) -> NaiveDate) -> &[T] {
    let start = v.partition_point(|x| key(x) < from);
    let end = v.partition_point(|x| key(x) <= to);
    &v[start..end.max(start)]
}

/// [from, to] 구간의 공휴일 (양 끝 포함, 날짜·국가 순)
pub fn in_range(from: NaiveDate, to: NaiveDate) -> &'static [Holiday] {
    slice_range(&HOLIDAYS, from, to, |h| h.date)
}

pub fn for_year(year: i32) -> &'static [Holiday] {
    match (
        NaiveDate::from_ymd_opt(year, 1, 1),
        NaiveDate::from_ymd_opt(year, 12, 31),
    ) {
        (Some(a), Some(b)) => in_range(a, b),
        _ => &[],
    }
}

// ───────────────────────── 24절기 ─────────────────────────

#[derive(Clone, Debug, Serialize)]
pub struct SolarTerm {
    pub date: NaiveDate,
    pub name: &'static str,
}

pub fn solar_terms_in_range(from: NaiveDate, to: NaiveDate) -> Vec<SolarTerm> {
    let mut out = Vec::new();
    for year in from.year()..=to.year() {
        let Some(days) =
            astro_data::SOLAR_TERM_DAYS.get((year - astro_data::TERM_FIRST_YEAR) as usize)
        else {
            continue;
        };
        for (i, &day) in days.iter().enumerate() {
            if let Some(date) = NaiveDate::from_ymd_opt(year, i as u32 / 2 + 1, day as u32) {
                if date >= from && date <= to {
                    out.push(SolarTerm {
                        date,
                        name: astro_data::TERM_NAMES[i],
                    });
                }
            }
        }
    }
    out
}

pub fn solar_term_date(year: i32, index: usize) -> Option<NaiveDate> {
    let days = astro_data::SOLAR_TERM_DAYS.get((year - astro_data::TERM_FIRST_YEAR) as usize)?;
    NaiveDate::from_ymd_opt(year, index as u32 / 2 + 1, days[index] as u32)
}

// ───────────────────────── 기념일 (쉬는 날 아님) ─────────────────────────

#[derive(Clone, Debug, Serialize)]
pub struct Observance {
    pub date: NaiveDate,
    pub country: Country,
    pub name: &'static str,
}

/// 일진의 천간 (0=갑 … 6=경 … 9=계)
fn day_stem(d: NaiveDate) -> u32 {
    ((d.num_days_from_ce() as i64 + 4).rem_euclid(10)) as u32
}

/// `start` 당일 포함 n번째 경일(庚日)
fn nth_gyeong_day(start: NaiveDate, n: u32) -> NaiveDate {
    let mut d = start;
    let mut k = 0;
    loop {
        if day_stem(d) == 6 {
            k += 1;
            if k == n {
                return d;
            }
        }
        d += Duration::days(1);
    }
}

fn observances_for_year(year: i32) -> Vec<Observance> {
    let mut v = Vec::new();
    let mut add = |date: Option<NaiveDate>, name: &'static str| {
        if let Some(date) = date {
            v.push(Observance {
                date,
                country: Country::Kr,
                name,
            });
        }
    };
    let ymd = |m, d| NaiveDate::from_ymd_opt(year, m, d);
    add(lunar::lunar_to_solar(year, 1, 15, false), "정월대보름");
    add(lunar::lunar_to_solar(year, 5, 5, false), "단오");
    add(lunar::lunar_to_solar(year, 7, 7, false), "칠석");
    if year >= 2006 {
        add(ymd(4, 5), "식목일");
    }
    if (1994..=2025).contains(&year) {
        add(ymd(5, 1), "근로자의 날");
    }
    if year >= 1973 {
        add(ymd(5, 8), "어버이날");
    }
    if year >= 1982 {
        add(ymd(5, 15), "스승의 날");
    }
    if (2008..=2025).contains(&year) {
        add(ymd(7, 17), "제헌절");
    }
    if year >= 1991 && year != 2024 {
        add(ymd(10, 1), "국군의 날");
    }
    if (1991..=2012).contains(&year) {
        add(ymd(10, 9), "한글날");
    }
    // 삼복: 하지 후 셋째·넷째 경일, 입추 후 첫 경일
    if let (Some(haji), Some(ipchu)) = (solar_term_date(year, 11), solar_term_date(year, 14)) {
        add(Some(nth_gyeong_day(haji, 3)), "초복");
        add(Some(nth_gyeong_day(haji, 4)), "중복");
        add(Some(nth_gyeong_day(ipchu, 1)), "말복");
    }
    v
}

static OBSERVANCES: LazyLock<Vec<Observance>> = LazyLock::new(|| {
    let mut v = Vec::new();
    for year in FIRST_YEAR..=LAST_YEAR {
        v.extend(observances_for_year(year));
    }
    v.sort_by_key(|o| o.date);
    v
});

pub fn observances_in_range(from: NaiveDate, to: NaiveDate) -> &'static [Observance] {
    slice_range(&OBSERVANCES, from, to, |o| o.date)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn boknal_2023() {
        let d = |m, dd| NaiveDate::from_ymd_opt(2023, m, dd).unwrap();
        let obs: Vec<_> = observances_in_range(d(7, 1), d(8, 31))
            .iter()
            .map(|o| (o.date, o.name))
            .collect();
        assert!(obs.contains(&(d(7, 11), "초복")));
        assert!(obs.contains(&(d(7, 21), "중복")));
        assert!(obs.contains(&(d(8, 10), "말복")));
    }

    #[test]
    fn range_query() {
        let a = NaiveDate::from_ymd_opt(2026, 9, 20).unwrap();
        let b = NaiveDate::from_ymd_opt(2026, 9, 30).unwrap();
        let names: Vec<_> = in_range(a, b)
            .iter()
            .map(|h| (h.country, h.name.as_str()))
            .collect();
        assert!(names.contains(&(Country::Jp, "국민의 휴일")));
        assert!(names.contains(&(Country::Kr, "추석")));
    }
}
