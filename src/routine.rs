//! 루틴 기간 계산. 초기화 시각을 기준으로 매일·매주·매월 기간을 나눈다.
//!
//! 기간은 첫날(키)로 부른다. 예: 매일 오전 4시 초기화면 12월 20일 새벽 2시는 아직 12월 19일 기간,
//! 매주 월요일 0시 초기화면 그 주 월요일이 키, 매월 31일 초기화면 2월에는 28(29)일이 키.

use std::collections::BTreeMap;

use chrono::{Datelike, Duration, NaiveDate, NaiveDateTime, NaiveTime, Timelike};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Period {
    Daily,
    Weekly,
    Monthly,
}

impl Period {
    pub fn parse(s: &str) -> Option<Period> {
        match s {
            "daily" => Some(Period::Daily),
            "weekly" => Some(Period::Weekly),
            "monthly" => Some(Period::Monthly),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Period::Daily => "daily",
            Period::Weekly => "weekly",
            Period::Monthly => "monthly",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rule {
    pub period: Period,
    /// 초기화 시각
    pub reset: NaiveTime,
    /// 매주: 새 기간이 시작하는 요일 (0=일 … 6=토)
    pub weekday: u32,
    /// 매월: 새 기간이 시작하는 날짜 (1~31, 없는 날이면 그달 마지막 날)
    pub day: u32,
    /// 매일: 하는 요일 비트 (1=일, 2=월 … 64=토)
    pub days: u8,
}

pub const ALL_DAYS: u8 = 0x7f;

fn days_in_month(y: i32, m: u32) -> u32 {
    let (ny, nm) = add_months(y, m, 1);
    let first = NaiveDate::from_ymd_opt(y, m, 1).expect("valid month");
    let next = NaiveDate::from_ymd_opt(ny, nm, 1).expect("valid month");
    (next - first).num_days() as u32
}

fn add_months(y: i32, m: u32, n: i32) -> (i32, u32) {
    let t = y * 12 + (m as i32 - 1) + n;
    (t.div_euclid(12), (t.rem_euclid(12) + 1) as u32)
}

fn month_key(y: i32, m: u32, day: u32) -> NaiveDate {
    NaiveDate::from_ymd_opt(y, m, day.clamp(1, 31).min(days_in_month(y, m))).expect("valid date")
}

impl Rule {
    /// 이 시각이 속한 기간의 키
    pub fn period_of(&self, at: NaiveDateTime) -> NaiveDate {
        let shifted = at - Duration::seconds(i64::from(self.reset.num_seconds_from_midnight()));
        let d = shifted.date();
        match self.period {
            Period::Daily => d,
            Period::Weekly => {
                let back = (d.weekday().num_days_from_sunday() + 7 - self.weekday % 7) % 7;
                d - Duration::days(i64::from(back))
            }
            Period::Monthly => {
                let k = month_key(d.year(), d.month(), self.day);
                if d >= k {
                    k
                } else {
                    let (y, m) = add_months(d.year(), d.month(), -1);
                    month_key(y, m, self.day)
                }
            }
        }
    }

    /// 날짜 d가 속한 기간 (그날 초기화 시각 기준)
    pub fn containing(&self, d: NaiveDate) -> NaiveDate {
        self.period_of(d.and_time(self.reset))
    }

    pub fn next(&self, key: NaiveDate) -> NaiveDate {
        match self.period {
            Period::Daily => key + Duration::days(1),
            Period::Weekly => key + Duration::days(7),
            Period::Monthly => {
                let (y, m) = add_months(key.year(), key.month(), 1);
                month_key(y, m, self.day)
            }
        }
    }

    pub fn prev(&self, key: NaiveDate) -> NaiveDate {
        match self.period {
            Period::Daily => key - Duration::days(1),
            Period::Weekly => key - Duration::days(7),
            Period::Monthly => {
                let (y, m) = add_months(key.year(), key.month(), -1);
                month_key(y, m, self.day)
            }
        }
    }

    /// 기간이 걸친 마지막 날
    pub fn last_day(&self, key: NaiveDate) -> NaiveDate {
        self.next(key) - Duration::days(1)
    }

    pub fn starts_at(&self, key: NaiveDate) -> NaiveDateTime {
        key.and_time(self.reset)
    }

    /// 이 기간이 끝나는(초기화되는) 시각
    pub fn ends_at(&self, key: NaiveDate) -> NaiveDateTime {
        self.next(key).and_time(self.reset)
    }

    /// 이 날짜가 기간의 키인지
    pub fn is_key(&self, d: NaiveDate) -> bool {
        self.containing(d) == d
    }

    /// 매일 루틴은 고른 요일에만 한다. 그 밖의 날은 안 해도 '안 한 날'이 아니다.
    pub fn scheduled(&self, key: NaiveDate) -> bool {
        self.period != Period::Daily || self.days & (1 << key.weekday().num_days_from_sunday()) != 0
    }
}

/// 한 기간의 기록
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Mark {
    pub done: bool,
}

/// 연속 기록: (지금 이어지는 연속, 가장 긴 연속).
/// 한 기간은 늘이고 안 한 기간은 끊는다. 기록이 없는 기간(시작 전·쉬는 요일·보관 중)은 건너뛴다.
/// 아직 끝나지 않은 현재 기간은 했으면 세고, 안 했어도 끊지 않는다.
pub fn streaks(rule: &Rule, marks: &BTreeMap<NaiveDate, Mark>, current: NaiveDate) -> (u32, u32) {
    let Some((&first, _)) = marks.iter().next() else { return (0, 0) };
    let mut p = rule.containing(first);
    let (mut run, mut best) = (0u32, 0u32);
    let mut guard = 0;
    while p <= current && guard < 20000 {
        if let Some(m) = marks.get(&p) {
            if m.done {
                run += 1;
                best = best.max(run);
            } else if p != current {
                run = 0;
            }
        }
        p = rule.next(p);
        guard += 1;
    }
    (run, best)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(s: &str) -> NaiveDate {
        NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap()
    }
    fn dt(s: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M").unwrap()
    }
    fn rule(period: Period, reset: &str) -> Rule {
        Rule { period, reset: NaiveTime::parse_from_str(reset, "%H:%M").unwrap(), weekday: 1, day: 1, days: ALL_DAYS }
    }

    #[test]
    fn daily_with_reset_time() {
        let r = rule(Period::Daily, "04:00");
        assert_eq!(r.period_of(dt("2026-12-20T02:00")), d("2026-12-19"));
        assert_eq!(r.period_of(dt("2026-12-20T04:00")), d("2026-12-20"));
        assert_eq!(r.ends_at(d("2026-12-19")), dt("2026-12-20T04:00"));
        assert_eq!(r.last_day(d("2026-12-19")), d("2026-12-19"));
        let midnight = rule(Period::Daily, "00:00");
        assert_eq!(midnight.period_of(dt("2026-12-19T23:59")), d("2026-12-19"));
        assert_eq!(midnight.period_of(dt("2026-12-20T00:00")), d("2026-12-20"));
    }

    #[test]
    fn weekly_periods() {
        // 2026-12-14는 월요일
        let mut r = rule(Period::Weekly, "04:00");
        assert_eq!(r.period_of(dt("2026-12-19T15:00")), d("2026-12-14"));
        assert_eq!(r.period_of(dt("2026-12-21T03:59")), d("2026-12-14"));
        assert_eq!(r.period_of(dt("2026-12-21T04:00")), d("2026-12-21"));
        assert_eq!(r.last_day(d("2026-12-14")), d("2026-12-20"));
        assert!(r.is_key(d("2026-12-14")) && !r.is_key(d("2026-12-15")));
        r.weekday = 0; // 일요일 시작
        assert_eq!(r.period_of(dt("2026-12-19T15:00")), d("2026-12-13"));
        assert_eq!(r.containing(d("2026-12-20")), d("2026-12-20"));
    }

    #[test]
    fn monthly_clamps_to_month_end() {
        let mut r = rule(Period::Monthly, "00:00");
        r.day = 31;
        assert_eq!(r.period_of(dt("2027-02-15T12:00")), d("2027-01-31"));
        assert_eq!(r.period_of(dt("2027-02-28T00:00")), d("2027-02-28"));
        assert_eq!(r.next(d("2027-01-31")), d("2027-02-28"));
        assert_eq!(r.next(d("2027-02-28")), d("2027-03-31"));
        assert_eq!(r.prev(d("2027-03-31")), d("2027-02-28"));
        assert_eq!(r.last_day(d("2027-02-28")), d("2027-03-30"));
        r.day = 1;
        assert_eq!(r.period_of(dt("2026-12-31T23:00")), d("2026-12-01"));
        assert_eq!(r.next(d("2026-12-01")), d("2027-01-01"));
        assert_eq!(r.prev(d("2026-01-01")), d("2025-12-01"));
    }

    #[test]
    fn scheduled_days() {
        let mut r = rule(Period::Daily, "00:00");
        r.days = 0b0101010; // 월·수·금
        assert!(r.scheduled(d("2026-12-14"))); // 월
        assert!(!r.scheduled(d("2026-12-15"))); // 화
        assert!(!r.scheduled(d("2026-12-20"))); // 일
    }

    #[test]
    fn streak_counting() {
        let r = rule(Period::Daily, "00:00");
        let mut m = BTreeMap::new();
        for (k, done) in [("2026-12-10", true), ("2026-12-11", true), ("2026-12-12", false), ("2026-12-13", true), ("2026-12-14", true), ("2026-12-15", true)] {
            m.insert(d(k), Mark { done });
        }
        // 16일(현재)은 아직 기록 없음 → 끊지 않음
        assert_eq!(streaks(&r, &m, d("2026-12-16")), (3, 3));
        m.insert(d("2026-12-16"), Mark { done: false });
        assert_eq!(streaks(&r, &m, d("2026-12-16")), (3, 3));
        m.insert(d("2026-12-16"), Mark { done: true });
        assert_eq!(streaks(&r, &m, d("2026-12-16")), (4, 4));
        // 기록 없는 날(쉬는 요일 등)은 건너뜀
        m.remove(&d("2026-12-14"));
        assert_eq!(streaks(&r, &m, d("2026-12-16")), (3, 3));
    }
}
