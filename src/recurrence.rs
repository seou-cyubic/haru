//! 반복 규칙과 전개 (RFC 5545 RRULE의 실용적인 부분집합 + 음력 매년 반복 + 공휴일 건너뛰기)

use std::collections::HashSet;

use chrono::{Datelike, Duration, NaiveDate, Weekday};
use serde::{Deserialize, Serialize};

use crate::holidays::{self, lunar, Country};

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Freq {
    Daily,
    Weekly,
    Monthly,
    Yearly,
    /// 음력 매년 (음력 생일·제사 등)
    LunarYearly,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum MonthlyMode {
    /// 매월 n일 (그 날이 없는 달은 건너뜀)
    #[default]
    Day,
    /// 매월 n번째 x요일 (시작일 기준)
    NthWeekday,
    /// 매월 마지막 x요일
    LastWeekday,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Rule {
    pub freq: Freq,
    #[serde(default = "one")]
    pub interval: u32,
    /// 매주 반복 요일 (0=일 … 6=토)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub weekdays: Vec<u8>,
    #[serde(default)]
    pub monthly: MonthlyMode,
    /// 이 날짜까지 (포함)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub until: Option<NaiveDate>,
    /// 총 반복 횟수
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub count: Option<u32>,
    /// 이 나라의 공휴일에 해당하는 날은 건너뜀
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub skip_holidays: Vec<Country>,
}

fn one() -> u32 {
    1
}

const MAX_STEPS: usize = 200_000;

fn weekday_from_sun0(w: u8) -> Weekday {
    match w {
        0 => Weekday::Sun,
        1 => Weekday::Mon,
        2 => Weekday::Tue,
        3 => Weekday::Wed,
        4 => Weekday::Thu,
        5 => Weekday::Fri,
        _ => Weekday::Sat,
    }
}

fn last_weekday_of_month(year: i32, month: u32, wd: Weekday) -> Option<NaiveDate> {
    let first_next = if month == 12 {
        NaiveDate::from_ymd_opt(year + 1, 1, 1)?
    } else {
        NaiveDate::from_ymd_opt(year, month + 1, 1)?
    };
    let mut d = first_next - Duration::days(1);
    while d.weekday() != wd {
        d -= Duration::days(1);
    }
    Some(d)
}

impl Rule {
    /// 입력값 정리·검증. 시작일이 규칙과 맞지 않으면 첫 발생일을 돌려준다(시작일 보정용).
    pub fn normalize(&mut self, start: NaiveDate) -> Result<NaiveDate, String> {
        if self.interval == 0 || self.interval > 999 {
            return Err("반복 간격은 1~999 사이여야 합니다".into());
        }
        self.weekdays.retain(|w| *w <= 6);
        self.weekdays.sort_unstable();
        self.weekdays.dedup();
        if self.freq == Freq::Weekly && self.weekdays.is_empty() {
            self.weekdays
                .push(start.weekday().num_days_from_sunday() as u8);
        }
        if self.freq != Freq::Weekly {
            self.weekdays.clear();
        }
        if self.freq != Freq::Monthly {
            self.monthly = MonthlyMode::Day;
        }
        if let Some(c) = self.count {
            if c == 0 || c > 5000 {
                return Err("반복 횟수는 1~5000 사이여야 합니다".into());
            }
        }
        if self.count.is_some() && self.until.is_some() {
            self.until = None;
        }
        if let Some(u) = self.until {
            if u < start {
                return Err("반복 종료일이 시작일보다 빠릅니다".into());
            }
        }
        if self.freq == Freq::LunarYearly && lunar::solar_to_lunar(start).is_none() {
            return Err("음력 반복은 1900~2100년 사이 날짜만 지원합니다".into());
        }
        self.skip_holidays.sort();
        self.skip_holidays.dedup();
        let mut first = None;
        self.iterate(start, None, |d| {
            first = Some(d);
            false
        });
        first.ok_or_else(|| "반복 규칙에 해당하는 날짜가 없습니다".to_string())
    }

    /// 발생일(시작 날짜)을 순서대로 콜백. 콜백이 false를 반환하면 중단.
    /// `hint`가 주어지고 count가 없으면 hint 근처까지 건너뛰어 계산을 줄인다.
    pub fn iterate(
        &self,
        start: NaiveDate,
        hint: Option<NaiveDate>,
        mut f: impl FnMut(NaiveDate) -> bool,
    ) {
        let interval = self.interval.max(1) as i64;
        let can_jump = self.count.is_none();
        let hint = hint.filter(|h| can_jump && *h > start);
        let mut emitted: u32 = 0;
        let mut steps = 0usize;
        let until = self.until;
        let count = self.count;
        // true = 계속, false = 중단
        let mut emit = |d: NaiveDate| -> bool {
            if until.is_some_and(|u| d > u) {
                return false;
            }
            if count.is_some_and(|c| emitted >= c) {
                return false;
            }
            emitted += 1;
            f(d)
        };

        match self.freq {
            Freq::Daily => {
                let mut k = hint.map(|h| (h - start).num_days() / interval).unwrap_or(0);
                loop {
                    steps += 1;
                    if steps > MAX_STEPS {
                        return;
                    }
                    let Some(d) = start.checked_add_signed(Duration::days(k * interval)) else {
                        return;
                    };
                    if !emit(d) {
                        return;
                    }
                    k += 1;
                }
            }
            Freq::Weekly => {
                // 주의 시작은 월요일 (RFC 5545 기본 WKST)
                let mut offsets: Vec<i64> = self
                    .weekdays
                    .iter()
                    .map(|w| weekday_from_sun0(*w).num_days_from_monday() as i64)
                    .collect();
                if offsets.is_empty() {
                    offsets.push(start.weekday().num_days_from_monday() as i64);
                }
                offsets.sort_unstable();
                let week0 = start - Duration::days(start.weekday().num_days_from_monday() as i64);
                let mut w = hint
                    .map(|h| ((h - week0).num_days() / 7 / interval - 1).max(0) * interval)
                    .unwrap_or(0);
                loop {
                    steps += 1;
                    if steps > MAX_STEPS {
                        return;
                    }
                    for off in &offsets {
                        let Some(d) = week0.checked_add_signed(Duration::days(w * 7 + off)) else {
                            return;
                        };
                        if d < start {
                            continue;
                        }
                        if !emit(d) {
                            return;
                        }
                    }
                    w += interval;
                }
            }
            Freq::Monthly => {
                let base = start.year() as i64 * 12 + start.month0() as i64;
                let nth = (start.day() - 1) / 7 + 1;
                let wd = start.weekday();
                let mut k = hint
                    .map(|h| {
                        let diff = h.year() as i64 * 12 + h.month0() as i64 - base;
                        (diff / interval - 1).max(0) * interval
                    })
                    .unwrap_or(0);
                loop {
                    steps += 1;
                    if steps > MAX_STEPS {
                        return;
                    }
                    let idx = base + k;
                    let y = idx.div_euclid(12) as i32;
                    let m = idx.rem_euclid(12) as u32 + 1;
                    if y > 9999 {
                        return;
                    }
                    let cand = match self.monthly {
                        MonthlyMode::Day => NaiveDate::from_ymd_opt(y, m, start.day()),
                        MonthlyMode::NthWeekday => {
                            NaiveDate::from_weekday_of_month_opt(y, m, wd, nth as u8)
                        }
                        MonthlyMode::LastWeekday => last_weekday_of_month(y, m, wd),
                    };
                    if let Some(d) = cand {
                        if d >= start && !emit(d) {
                            return;
                        }
                    }
                    if until
                        .is_some_and(|u| NaiveDate::from_ymd_opt(y, m, 1).is_some_and(|f| f > u))
                    {
                        return;
                    }
                    k += interval;
                }
            }
            Freq::Yearly => {
                let mut k = hint
                    .map(|h| ((h.year() - start.year()) as i64 / interval - 1).max(0) * interval)
                    .unwrap_or(0);
                loop {
                    steps += 1;
                    if steps > MAX_STEPS {
                        return;
                    }
                    let y = start.year() as i64 + k;
                    if y > 9999 {
                        return;
                    }
                    if let Some(d) = NaiveDate::from_ymd_opt(y as i32, start.month(), start.day()) {
                        if !emit(d) {
                            return;
                        }
                    }
                    if until.is_some_and(|u| (u.year() as i64) < y) {
                        return;
                    }
                    k += interval;
                }
            }
            Freq::LunarYearly => {
                let Some(l) = lunar::solar_to_lunar(start) else {
                    return;
                };
                if hint.is_none() && !emit(start) {
                    return;
                }
                let mut k = hint
                    .map(|h| ((h.year() - start.year()) as i64 / interval - 1).max(0) * interval)
                    .unwrap_or(0);
                if hint.is_some() && k == 0 && !emit(start) {
                    return;
                }
                if k == 0 {
                    k = interval;
                }
                loop {
                    steps += 1;
                    if steps > MAX_STEPS {
                        return;
                    }
                    let y = l.year as i64 + k;
                    if y > holidays::LAST_YEAR as i64 {
                        return;
                    }
                    if let Some(d) = lunar::lunar_anniversary(y as i32, l.month, l.day) {
                        if d > start && !emit(d) {
                            return;
                        }
                    }
                    k += interval;
                }
            }
        }
    }

    /// [from, to] 사이의 발생일 (최대 max개)
    pub fn between(
        &self,
        start: NaiveDate,
        from: NaiveDate,
        to: NaiveDate,
        max: usize,
    ) -> Vec<NaiveDate> {
        let mut out = Vec::new();
        if to < start {
            return out;
        }
        self.iterate(start, Some(from), |d| {
            if d > to {
                return false;
            }
            if d >= from {
                out.push(d);
            }
            out.len() < max
        });
        out
    }

    /// 마지막 발생일. 끝이 없으면 None.
    pub fn last(&self, start: NaiveDate) -> Option<NaiveDate> {
        if self.until.is_none() && self.count.is_none() {
            // 음력 반복은 데이터 범위(2100년)에서 끝난다
            if self.freq != Freq::LunarYearly {
                return None;
            }
        }
        let mut last = None;
        self.iterate(start, None, |d| {
            last = Some(d);
            true
        });
        last
    }

    /// `after` 이후(초과) 첫 발생일
    pub fn next_after(&self, start: NaiveDate, after: NaiveDate) -> Option<NaiveDate> {
        let mut found = None;
        self.iterate(start, Some(after), |d| {
            if d > after {
                found = Some(d);
                false
            } else {
                true
            }
        });
        found
    }

    /// `before` 이전(미만) 발생 횟수
    pub fn count_before(&self, start: NaiveDate, before: NaiveDate) -> u32 {
        let mut n = 0;
        self.iterate(start, None, |d| {
            if d >= before {
                return false;
            }
            n += 1;
            true
        });
        n
    }

    pub fn is_skipped_holiday(&self, d: NaiveDate) -> bool {
        if self.skip_holidays.is_empty() {
            return false;
        }
        holidays::in_range(d, d)
            .iter()
            .any(|h| self.skip_holidays.contains(&h.country))
    }

    /// 사람이 읽을 수 있는 요약 (검색 결과 등에서 사용)
    pub fn describe(&self, start: NaiveDate) -> String {
        const WD: [&str; 7] = ["일", "월", "화", "수", "목", "금", "토"];
        let n = self.interval;
        let every = |unit: &str| {
            if n == 1 {
                format!("매{unit}")
            } else {
                format!("{n}{unit}마다")
            }
        };
        let mut s = match self.freq {
            Freq::Daily => {
                if n == 1 {
                    "매일".to_string()
                } else {
                    format!("{n}일마다")
                }
            }
            Freq::Weekly => {
                let days: Vec<&str> = self.weekdays.iter().map(|w| WD[*w as usize % 7]).collect();
                format!(
                    "{} {}요일",
                    if n == 1 {
                        "매주".to_string()
                    } else {
                        format!("{n}주마다")
                    },
                    days.join(", ")
                )
            }
            Freq::Monthly => {
                let base = every("월");
                let nth =
                    ["첫째", "둘째", "셋째", "넷째", "다섯째"][((start.day() - 1) / 7) as usize];
                let wd = WD[start.weekday().num_days_from_sunday() as usize];
                match self.monthly {
                    MonthlyMode::Day => format!("{base} {}일", start.day()),
                    MonthlyMode::NthWeekday => format!("{base} {nth} {wd}요일"),
                    MonthlyMode::LastWeekday => format!("{base} 마지막 {wd}요일"),
                }
            }
            Freq::Yearly => format!("{} {}월 {}일", every("년"), start.month(), start.day()),
            Freq::LunarYearly => {
                let l = lunar::solar_to_lunar(start);
                match l {
                    Some(l) => format!(
                        "{} 음력 {}월 {}일",
                        if n == 1 {
                            "매년".to_string()
                        } else {
                            format!("{n}년마다")
                        },
                        l.month,
                        l.day
                    ),
                    None => "음력 매년".to_string(),
                }
            }
        };
        if let Some(c) = self.count {
            s.push_str(&format!(", {c}회"));
        } else if let Some(u) = self.until {
            s.push_str(&format!(", {}까지", u.format("%Y년 %-m월 %-d일")));
        }
        if !self.skip_holidays.is_empty() {
            s.push_str(", 공휴일 제외");
        }
        s
    }
}

/// 예외 날짜 목록(JSON) 파싱
pub fn parse_exdates(json: &str) -> HashSet<NaiveDate> {
    serde_json::from_str::<Vec<NaiveDate>>(json)
        .unwrap_or_default()
        .into_iter()
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(y: i32, m: u32, dd: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, dd).unwrap()
    }

    fn rule(freq: Freq) -> Rule {
        Rule {
            freq,
            interval: 1,
            weekdays: vec![],
            monthly: MonthlyMode::Day,
            until: None,
            count: None,
            skip_holidays: vec![],
        }
    }

    #[test]
    fn weekly_multiple_days() {
        let mut r = rule(Freq::Weekly);
        r.weekdays = vec![1, 3, 5]; // 월 수 금
        let start = d(2026, 12, 2); // 수
        assert_eq!(r.normalize(start).unwrap(), start);
        let v = r.between(start, d(2026, 12, 1), d(2026, 12, 13), 100);
        assert_eq!(
            v,
            vec![
                d(2026, 12, 2),
                d(2026, 12, 4),
                d(2026, 12, 7),
                d(2026, 12, 9),
                d(2026, 12, 11)
            ]
        );
    }

    #[test]
    fn biweekly_with_jump_matches_full() {
        let mut r = rule(Freq::Weekly);
        r.interval = 2;
        r.weekdays = vec![2, 4];
        let start = d(2020, 1, 7);
        r.normalize(start).unwrap();
        let mut full = Vec::new();
        r.iterate(start, None, |x| {
            if x > d(2026, 12, 31) {
                return false;
            }
            if x >= d(2026, 6, 1) {
                full.push(x);
            }
            true
        });
        assert_eq!(r.between(start, d(2026, 6, 1), d(2026, 12, 31), 1000), full);
    }

    #[test]
    fn monthly_31_skips_short_months() {
        let r = rule(Freq::Monthly);
        let v = r.between(d(2026, 1, 31), d(2026, 1, 1), d(2026, 6, 30), 100);
        assert_eq!(v, vec![d(2026, 1, 31), d(2026, 3, 31), d(2026, 5, 31)]);
    }

    #[test]
    fn monthly_nth_and_last_weekday() {
        let mut r = rule(Freq::Monthly);
        r.monthly = MonthlyMode::NthWeekday;
        // 2026-12-15 = 셋째 화요일
        let v = r.between(d(2026, 12, 15), d(2026, 12, 1), d(2027, 2, 28), 10);
        assert_eq!(v, vec![d(2026, 12, 15), d(2027, 1, 19), d(2027, 2, 16)]);
        r.monthly = MonthlyMode::LastWeekday;
        // 2026-12-25 = 마지막 금요일
        let v = r.between(d(2026, 12, 25), d(2026, 12, 1), d(2027, 3, 31), 10);
        assert_eq!(
            v,
            vec![
                d(2026, 12, 25),
                d(2027, 1, 29),
                d(2027, 2, 26),
                d(2027, 3, 26)
            ]
        );
    }

    #[test]
    fn yearly_feb29_and_count() {
        let mut r = rule(Freq::Yearly);
        r.count = Some(3);
        let v = r.between(d(2024, 2, 29), d(2024, 1, 1), d(2040, 1, 1), 10);
        assert_eq!(v, vec![d(2024, 2, 29), d(2028, 2, 29), d(2032, 2, 29)]);
        assert_eq!(r.last(d(2024, 2, 29)), Some(d(2032, 2, 29)));
    }

    #[test]
    fn lunar_birthday() {
        // 음력 8월 15일(추석)에 태어난 경우 → 매년 추석
        let r = rule(Freq::LunarYearly);
        let start = d(2025, 10, 6); // 2025 추석
        let v = r.between(start, d(2025, 1, 1), d(2027, 12, 31), 10);
        assert_eq!(v, vec![d(2025, 10, 6), d(2026, 9, 25), d(2027, 9, 15)]);
        // 힌트로 건너뛴 결과도 같아야 함
        let v2 = r.between(start, d(2027, 1, 1), d(2027, 12, 31), 10);
        assert_eq!(v2, vec![d(2027, 9, 15)]);
    }

    #[test]
    fn until_and_skip_holidays() {
        let mut r = rule(Freq::Daily);
        r.until = Some(d(2026, 12, 27));
        r.skip_holidays = vec![Country::Kr];
        let v: Vec<_> = r
            .between(d(2026, 12, 23), d(2026, 12, 1), d(2026, 12, 31), 100)
            .into_iter()
            .filter(|x| !r.is_skipped_holiday(*x))
            .collect();
        assert_eq!(
            v,
            vec![
                d(2026, 12, 23),
                d(2026, 12, 24),
                d(2026, 12, 26),
                d(2026, 12, 27)
            ]
        );
    }

    #[test]
    fn next_after_and_count_before() {
        let mut r = rule(Freq::Weekly);
        r.weekdays = vec![1];
        let start = d(2026, 12, 7);
        assert_eq!(r.next_after(start, d(2026, 12, 7)), Some(d(2026, 12, 14)));
        assert_eq!(r.count_before(start, d(2026, 12, 28)), 3);
    }

    #[test]
    fn normalize_moves_start_to_first_match() {
        let mut r = rule(Freq::Weekly);
        r.weekdays = vec![5]; // 금
        assert_eq!(r.normalize(d(2026, 12, 21)).unwrap(), d(2026, 12, 25));
    }
}
