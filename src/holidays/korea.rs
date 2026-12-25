//! 대한민국 관공서 공휴일 (「공휴일에 관한 법률」, 「관공서의 공휴일에 관한 규정」, 「공직선거법」 제34조)
//!
//! 대체공휴일 규칙 (규정 제3조, 2021.8.4. 전문개정 / 2023.5.4. / 2026.4.30. 개정):
//!  1. 국경일(3·1절·제헌절·광복절·개천절·한글날), 부처님오신날, 노동절, 어린이날, 기독탄신일이
//!     토요일·일요일과 겹치면 → 다음 첫 번째 비공휴일
//!  2. 설날·추석 연휴가 일요일과 겹치면 → 다음 첫 번째 비공휴일
//!  3. 공휴일끼리 평일에 겹치면 → 다음 첫 번째 비공휴일
//!  ② 대체공휴일끼리 겹치면 그다음 비공휴일까지, ③ 대체공휴일이 토요일이면 그다음 비공휴일.
//! 제도 도입 시기: 설·추석·어린이날 2014년, 국경일 4개 2021년, 부처님오신날·성탄절 2023년, 노동절·제헌절 2026년.

use std::collections::BTreeSet;

use chrono::{Datelike, Duration, NaiveDate, Weekday};

use super::{lunar, Country, Holiday, Kind};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Weekend {
    /// 주말과 겹쳐도 대체공휴일 없음 (신정, 현충일 등)
    No,
    /// 토·일요일과 겹치면 대체
    SatSun,
    /// 일요일과 겹칠 때만 대체 (설날·추석 연휴)
    SunOnly,
}

struct Base {
    date: NaiveDate,
    name: &'static str,
    note: Option<&'static str>,
    kind: Kind,
    weekend: Weekend,
    /// 이 공휴일에 대체공휴일 제도가 적용되기 시작한 해
    since: Option<i32>,
}

fn is_weekend(d: NaiveDate) -> bool {
    matches!(d.weekday(), Weekday::Sat | Weekday::Sun)
}

/// `from` 당일 포함, 그 이후 첫 번째 수요일
fn first_wed_from(from: NaiveDate) -> NaiveDate {
    let mut d = from;
    while d.weekday() != Weekday::Wed {
        d += Duration::days(1);
    }
    d
}

fn nth_weekday(year: i32, month: u32, weekday: Weekday, n: u32) -> NaiveDate {
    NaiveDate::from_weekday_of_month_opt(year, month, weekday, n as u8).expect("valid nth weekday")
}

pub fn holidays(year: i32) -> Vec<Holiday> {
    let ymd = |m: u32, d: u32| NaiveDate::from_ymd_opt(year, m, d).expect("valid date");
    let mut base: Vec<Base> = Vec::with_capacity(32);
    let mut add = |date: NaiveDate,
                   name: &'static str,
                   note: Option<&'static str>,
                   weekend: Weekend,
                   since: Option<i32>| {
        base.push(Base {
            date,
            name,
            note,
            kind: Kind::Public,
            weekend,
            since,
        });
    };

    // 신정
    add(ymd(1, 1), "신정", None, Weekend::No, Some(2021));
    if year <= 1998 {
        add(ymd(1, 2), "신정 연휴", None, Weekend::No, None);
    }
    if year <= 1989 {
        add(ymd(1, 3), "신정 연휴", None, Weekend::No, None);
    }

    // 설날 (1985~1988: 민속의 날 하루)
    if year >= 1985 {
        if let Some(seollal) = lunar::lunar_to_solar(year, 1, 1, false) {
            if year >= 1989 {
                add(
                    seollal - Duration::days(1),
                    "설날",
                    Some("설날 전날"),
                    Weekend::SunOnly,
                    Some(2014),
                );
                add(seollal, "설날", None, Weekend::SunOnly, Some(2014));
                add(
                    seollal + Duration::days(1),
                    "설날",
                    Some("설날 다음날"),
                    Weekend::SunOnly,
                    Some(2014),
                );
            } else {
                add(seollal, "민속의 날", None, Weekend::No, None);
            }
        }
    }

    add(ymd(3, 1), "삼일절", None, Weekend::SatSun, Some(2021));

    if year <= 2005 && year != 1960 {
        add(ymd(4, 5), "식목일", None, Weekend::No, None);
    }

    if year >= 1975 {
        if let Some(d) = lunar::lunar_to_solar(year, 4, 8, false) {
            let name = if year >= 2017 {
                "부처님오신날"
            } else {
                "석가탄신일"
            };
            add(d, name, None, Weekend::SatSun, Some(2023));
        }
    }

    if year >= 2026 {
        add(ymd(5, 1), "노동절", None, Weekend::SatSun, Some(2026));
    }

    if year >= 1975 {
        add(ymd(5, 5), "어린이날", None, Weekend::SatSun, Some(2014));
    }

    if year >= 1956 {
        add(ymd(6, 6), "현충일", None, Weekend::No, Some(2021));
    }

    if year <= 2007 || year >= 2026 {
        add(ymd(7, 17), "제헌절", None, Weekend::SatSun, Some(2026));
    }

    add(ymd(8, 15), "광복절", None, Weekend::SatSun, Some(2021));

    if (1976..=1990).contains(&year) {
        add(ymd(10, 1), "국군의 날", None, Weekend::No, None);
    }

    add(ymd(10, 3), "개천절", None, Weekend::SatSun, Some(2021));

    if year <= 1990 || year >= 2013 {
        add(ymd(10, 9), "한글날", None, Weekend::SatSun, Some(2021));
    }

    if (1950..=1975).contains(&year) {
        add(ymd(10, 24), "국제연합일", None, Weekend::No, None);
    }

    if let Some(chuseok) = lunar::lunar_to_solar(year, 8, 15, false) {
        if year >= 1989 {
            add(
                chuseok - Duration::days(1),
                "추석",
                Some("추석 전날"),
                Weekend::SunOnly,
                Some(2014),
            );
            add(chuseok, "추석", None, Weekend::SunOnly, Some(2014));
            add(
                chuseok + Duration::days(1),
                "추석",
                Some("추석 다음날"),
                Weekend::SunOnly,
                Some(2014),
            );
        } else {
            add(chuseok, "추석", None, Weekend::No, None);
            if year >= 1986 {
                add(
                    chuseok + Duration::days(1),
                    "추석",
                    Some("추석 다음날"),
                    Weekend::No,
                    None,
                );
            }
        }
    }

    add(
        ymd(12, 25),
        "성탄절",
        Some("기독탄신일"),
        Weekend::SatSun,
        Some(2023),
    );

    // 선거일 (공직선거법 제34조: 임기만료 선거) — 2007년부터 규칙으로 계산
    if year >= 2007 {
        let mut election = |date: NaiveDate, name: &'static str| {
            base.push(Base {
                date,
                name,
                note: None,
                kind: Kind::Election,
                weekend: Weekend::No,
                since: None,
            });
        };
        if (year - 2008) % 4 == 0 {
            // 국회의원 임기만료일(5/29) 전 50일(4/9) 이후 첫 번째 수요일
            election(first_wed_from(ymd(4, 9)), "국회의원선거");
        }
        if year <= 2024 && (year - 2007) % 5 == 0 {
            if year <= 2012 {
                election(nth_weekday(year, 12, Weekday::Wed, 3), "대통령선거");
            } else if year >= 2022 {
                // 3/1 다음날이라 다음 주 수요일로 연기 (공직선거법 제34조 제2항)
                election(nth_weekday(year, 3, Weekday::Wed, 2), "대통령선거");
            }
        } else if year >= 2030 && (year - 2030) % 5 == 0 {
            // 2025년 보궐선거 이후 임기만료일 6/3, 70일 전 3/25 이후 첫 수요일
            election(first_wed_from(ymd(3, 25)), "대통령선거");
        }
        if (year - 2010) % 4 == 0 {
            // 임기만료일(6/30) 전 30일(5/31) 이후 첫 수요일. 현충일과 겹치거나 인접하면 다음 주로.
            let jun6 = ymd(6, 6).weekday();
            let first = first_wed_from(ymd(5, 31));
            let date = if matches!(jun6, Weekday::Wed | Weekday::Thu) {
                first + Duration::days(7)
            } else {
                first
            };
            election(date, "전국동시지방선거");
        }
    }

    // 임시공휴일·과거 선거일 등
    for &(y, m, d, name, kind) in SPECIALS {
        if y == year {
            base.push(Base {
                date: ymd(m, d),
                name,
                note: None,
                kind,
                weekend: Weekend::No,
                since: None,
            });
        }
    }

    let mut out: Vec<Holiday> = base
        .iter()
        .map(|b| Holiday {
            date: b.date,
            country: Country::Kr,
            kind: b.kind,
            name: b.name.to_string(),
            local_name: b.name.to_string(),
            note: b.note.map(str::to_string),
        })
        .collect();

    // 2014년 이전의 개별 대체 휴일
    for &(y, m, d, of) in OLD_SUBSTITUTES {
        if y == year {
            out.push(substitute(ymd(m, d), of));
        }
    }

    if year >= 2014 {
        out.extend(substitutes(year, &base));
    }

    out.sort_by(|a, b| {
        a.date
            .cmp(&b.date)
            .then(kind_order(a.kind).cmp(&kind_order(b.kind)))
    });
    out
}

fn kind_order(k: Kind) -> u8 {
    match k {
        Kind::Public => 0,
        Kind::Election => 1,
        Kind::Special => 2,
        Kind::Bridge => 3,
        Kind::Substitute => 4,
    }
}

fn substitute(date: NaiveDate, of: &str) -> Holiday {
    Holiday {
        date,
        country: Country::Kr,
        kind: Kind::Substitute,
        name: "대체공휴일".to_string(),
        local_name: "대체공휴일".to_string(),
        note: Some(of.to_string()),
    }
}

/// 대체공휴일 계산 ("잃어버린 휴일" 단위로 하나씩 다음 비공휴일에 배정)
fn substitutes(year: i32, base: &[Base]) -> Vec<Holiday> {
    let mut taken: BTreeSet<NaiveDate> = base.iter().map(|b| b.date).collect();
    let dates: Vec<NaiveDate> = taken.iter().copied().collect();
    let mut out = Vec::new();
    for date in dates {
        let on_day: Vec<&Base> = base.iter().filter(|b| b.date == date).collect();
        let eligible: Vec<&Base> = on_day
            .iter()
            .copied()
            .filter(|b| b.since.is_some_and(|s| year >= s))
            .collect();
        let mut sources: Vec<String> = Vec::new();
        if is_weekend(date) {
            for b in &eligible {
                let applies = match b.weekend {
                    Weekend::SatSun => true,
                    Weekend::SunOnly => date.weekday() == Weekday::Sun,
                    Weekend::No => false,
                };
                if applies {
                    sources.push(b.name.to_string());
                }
            }
        } else if on_day.len() >= 2 && !eligible.is_empty() {
            // 평일에 공휴일 n개가 겹치면 n-1일을 보전
            let mut names: Vec<&str> = Vec::new();
            for b in &on_day {
                if !names.contains(&b.name) {
                    names.push(b.name);
                }
            }
            for _ in 1..on_day.len() {
                sources.push(names.join(", "));
            }
        }
        for src in sources {
            let mut d = date + Duration::days(1);
            while is_weekend(d) || taken.contains(&d) {
                d += Duration::days(1);
            }
            taken.insert(d);
            out.push(substitute(d, &src));
        }
    }
    out
}

/// 2014년 이전 개별적으로 시행된 대체 휴일
const OLD_SUBSTITUTES: &[(i32, u32, u32, &str)] = &[
    (1959, 4, 6, "식목일"),
    (1960, 7, 18, "제헌절"),
    (1960, 10, 10, "한글날"),
    (1960, 12, 26, "성탄절"),
    (1989, 10, 2, "국군의 날"),
];

/// 임시공휴일, 2007년 이전 선거일 등 규칙으로 계산할 수 없는 날
const SPECIALS: &[(i32, u32, u32, &str, Kind)] = &[
    (1949, 5, 10, "제헌의회선거 1주년", Kind::Special),
    (1949, 7, 5, "백범 김구 선생 국민장", Kind::Special),
    (1950, 5, 30, "국회의원선거", Kind::Election),
    (1950, 6, 21, "전몰군인 합동위령제", Kind::Special),
    (1951, 5, 16, "부통령선거", Kind::Election),
    (1952, 4, 25, "지방선거", Kind::Election),
    (1952, 5, 10, "지방선거", Kind::Election),
    (1952, 8, 5, "대통령선거", Kind::Election),
    (1954, 5, 20, "국회의원선거", Kind::Election),
    (1956, 5, 15, "대통령선거", Kind::Election),
    (1956, 8, 8, "지방선거", Kind::Election),
    (1956, 8, 13, "지방선거", Kind::Election),
    (1957, 3, 26, "대통령 탄신일", Kind::Special),
    (1958, 3, 26, "대통령 탄신일", Kind::Special),
    (1958, 5, 2, "국회의원선거", Kind::Election),
    (1959, 3, 26, "대통령 탄신일", Kind::Special),
    (1960, 3, 15, "대통령선거", Kind::Election),
    (1960, 3, 16, "사방의 날", Kind::Special),
    (1960, 3, 26, "대통령 탄신일", Kind::Special),
    (1960, 7, 29, "국회의원선거", Kind::Election),
    (1960, 8, 12, "대통령선거", Kind::Election),
    (1960, 10, 1, "신정부 경축의 날", Kind::Special),
    (1960, 12, 12, "지방선거", Kind::Election),
    (1960, 12, 19, "지방선거", Kind::Election),
    (1960, 12, 26, "지방선거", Kind::Election),
    (1960, 12, 29, "지방선거", Kind::Election),
    (1961, 4, 19, "4·19 혁명 기념일", Kind::Special),
    (1962, 4, 19, "4·19 혁명 기념일", Kind::Special),
    (1962, 5, 16, "5·16 기념일", Kind::Special),
    (1963, 4, 19, "4·19 혁명 기념일", Kind::Special),
    (1963, 5, 16, "5·16 기념일", Kind::Special),
    (1963, 10, 15, "대통령선거", Kind::Election),
    (1963, 11, 26, "국회의원선거", Kind::Election),
    (1963, 12, 17, "대통령 취임식", Kind::Special),
    (1966, 10, 1, "국군의 날", Kind::Special),
    (1967, 1, 4, "임시공휴일", Kind::Special),
    (1967, 5, 3, "대통령선거", Kind::Election),
    (1967, 6, 8, "국회의원선거", Kind::Election),
    (1967, 7, 1, "대통령 취임식", Kind::Special),
    (1969, 7, 21, "아폴로 11호 달 착륙", Kind::Special),
    (1969, 10, 17, "개헌 국민투표", Kind::Special),
    (1971, 4, 27, "대통령선거", Kind::Election),
    (1971, 5, 25, "국회의원선거", Kind::Election),
    (1971, 7, 1, "대통령 취임식", Kind::Special),
    (1972, 11, 21, "유신헌법 국민투표", Kind::Special),
    (1972, 12, 15, "통일주체국민회의 선거", Kind::Election),
    (1972, 12, 23, "대통령선거", Kind::Election),
    (1972, 12, 27, "대통령 취임식", Kind::Special),
    (1973, 2, 27, "국회의원선거", Kind::Election),
    (1974, 8, 19, "육영수 여사 국민장", Kind::Special),
    (1975, 2, 12, "유신헌법 국민투표", Kind::Special),
    (1978, 5, 18, "통일주체국민회의 선거", Kind::Election),
    (1978, 7, 6, "대통령선거", Kind::Election),
    (1978, 12, 12, "국회의원선거", Kind::Election),
    (1978, 12, 27, "대통령 취임식", Kind::Special),
    (1979, 11, 3, "박정희 대통령 국장", Kind::Special),
    (1979, 12, 6, "대통령선거", Kind::Election),
    (1979, 12, 21, "대통령 취임식", Kind::Special),
    (1980, 8, 27, "대통령선거", Kind::Election),
    (1980, 9, 1, "대통령 취임식", Kind::Special),
    (1980, 10, 22, "개헌 국민투표", Kind::Special),
    (1981, 2, 11, "대통령선거인단 선거", Kind::Election),
    (1981, 2, 25, "대통령선거", Kind::Election),
    (1981, 3, 3, "대통령 취임식", Kind::Special),
    (1981, 3, 25, "국회의원선거", Kind::Election),
    (1982, 10, 2, "임시공휴일", Kind::Special),
    (1985, 2, 12, "국회의원선거", Kind::Election),
    (1987, 10, 27, "개헌 국민투표", Kind::Special),
    (1987, 12, 16, "대통령선거", Kind::Election),
    (1988, 2, 25, "대통령 취임식", Kind::Special),
    (1988, 4, 26, "국회의원선거", Kind::Election),
    (1988, 9, 17, "서울올림픽 개막식", Kind::Special),
    (1991, 3, 26, "지방선거", Kind::Election),
    (1991, 6, 20, "지방선거", Kind::Election),
    (1992, 3, 24, "국회의원선거", Kind::Election),
    (1992, 12, 18, "대통령선거", Kind::Election),
    (1995, 6, 27, "전국동시지방선거", Kind::Election),
    (1996, 4, 11, "국회의원선거", Kind::Election),
    (1997, 12, 18, "대통령선거", Kind::Election),
    (1998, 6, 4, "전국동시지방선거", Kind::Election),
    (2000, 4, 13, "국회의원선거", Kind::Election),
    (2002, 6, 13, "전국동시지방선거", Kind::Election),
    (2002, 7, 1, "임시공휴일", Kind::Special), // 월드컵 4강
    (2002, 12, 19, "대통령선거", Kind::Election),
    (2004, 4, 15, "국회의원선거", Kind::Election),
    (2006, 5, 31, "전국동시지방선거", Kind::Election),
    (2015, 8, 14, "임시공휴일", Kind::Special),
    (2016, 5, 6, "임시공휴일", Kind::Special),
    (2017, 5, 9, "대통령선거", Kind::Election), // 보궐선거
    (2017, 10, 2, "임시공휴일", Kind::Special),
    (2020, 8, 17, "임시공휴일", Kind::Special),
    (2023, 10, 2, "임시공휴일", Kind::Special),
    (2024, 10, 1, "임시공휴일", Kind::Special), // 국군의 날
    (2025, 1, 27, "임시공휴일", Kind::Special),
    (2025, 6, 3, "대통령선거", Kind::Election), // 보궐선거
];

#[cfg(test)]
mod tests {
    use super::*;

    fn dates(year: i32) -> Vec<String> {
        holidays(year)
            .iter()
            .map(|h| format!("{} {}", h.date.format("%m-%d"), h.name))
            .collect()
    }

    #[test]
    fn year_2025() {
        let v = dates(2025);
        for expect in [
            "01-27 임시공휴일",
            "01-28 설날",
            "01-29 설날",
            "01-30 설날",
            "03-03 대체공휴일",
            "05-05 어린이날",
            "05-05 부처님오신날",
            "05-06 대체공휴일",
            "06-03 대통령선거",
            "10-05 추석",
            "10-08 대체공휴일",
        ] {
            assert!(v.contains(&expect.to_string()), "{expect} missing in {v:?}");
        }
        assert_eq!(
            holidays(2025)
                .iter()
                .filter(|h| h.kind == Kind::Substitute)
                .count(),
            3
        );
    }

    #[test]
    fn year_2026() {
        let subs: Vec<String> = holidays(2026)
            .iter()
            .filter(|h| h.kind == Kind::Substitute)
            .map(|h| h.date.format("%m-%d").to_string())
            .collect();
        assert_eq!(subs, ["03-02", "05-25", "08-17", "10-05"]);
        let v = dates(2026);
        assert!(v.contains(&"05-01 노동절".to_string()));
        assert!(v.contains(&"07-17 제헌절".to_string()));
        assert!(v.contains(&"06-03 전국동시지방선거".to_string()));
    }

    #[test]
    fn year_2027_seven_substitutes() {
        let subs: Vec<String> = holidays(2027)
            .iter()
            .filter(|h| h.kind == Kind::Substitute)
            .map(|h| h.date.format("%m-%d").to_string())
            .collect();
        assert_eq!(
            subs,
            ["02-09", "05-03", "07-19", "08-16", "10-04", "10-11", "12-27"]
        );
    }

    #[test]
    fn overlap_2017() {
        // 개천절 + 추석 전날 → 10/6 대체공휴일 (+ 10/2 임시공휴일)
        let v = dates(2017);
        assert!(v.contains(&"10-06 대체공휴일".to_string()));
        assert!(v.contains(&"10-02 임시공휴일".to_string()));
    }
}
