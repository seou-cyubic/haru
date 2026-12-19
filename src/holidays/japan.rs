//! 일본 국민의 축일 (国民の祝日に関する法律)
//!  * 振替休日(대체휴일): 1973.4.12~ 축일이 일요일이면 다음 날, 2007~ 그 뒤 첫 번째 축일이 아닌 날
//!  * 国民の休日(국민의 휴일): 1986~ 앞뒤 날이 모두 축일인 날 (2006년까지는 일요일·대체휴일 제외)
//!  * 춘분의 날·추분의 날: 천문 계산(JST) — 1949~2099년 공식/참조 데이터와 일치 확인

use chrono::{Datelike, Duration, NaiveDate, Weekday};

use super::{astro_data, Country, Holiday, Kind};

struct Def {
    date: NaiveDate,
    ja: &'static str,
    ko: &'static str,
    kind: Kind,
}

fn equinox_days(year: i32) -> Option<(u32, u32)> {
    let idx = (year - astro_data::TERM_FIRST_YEAR) as usize;
    astro_data::SOLAR_TERM_DAYS
        .get(idx)
        .map(|t| (t[5] as u32, t[17] as u32))
}

pub fn holidays(year: i32) -> Vec<Holiday> {
    let ymd = |m: u32, d: u32| NaiveDate::from_ymd_opt(year, m, d).expect("valid date");
    let nth_mon = |m: u32, n: u8| {
        NaiveDate::from_weekday_of_month_opt(year, m, Weekday::Mon, n).expect("valid")
    };
    let mut defs: Vec<Def> = Vec::with_capacity(24);
    let mut add = |date: NaiveDate, ja: &'static str, ko: &'static str| {
        defs.push(Def {
            date,
            ja,
            ko,
            kind: Kind::Public,
        });
    };

    add(ymd(1, 1), "元日", "새해 첫날");
    add(
        if year <= 1999 {
            ymd(1, 15)
        } else {
            nth_mon(1, 2)
        },
        "成人の日",
        "성인의 날",
    );
    if year >= 1967 {
        add(ymd(2, 11), "建国記念の日", "건국기념일");
    }
    match year {
        ..=1988 => add(ymd(4, 29), "天皇誕生日", "천황탄생일"),
        1989..=2018 => add(ymd(12, 23), "天皇誕生日", "천황탄생일"),
        2019 => {}
        _ => add(ymd(2, 23), "天皇誕生日", "천황탄생일"),
    }
    let (vernal, autumnal) = equinox_days(year).unwrap_or((20, 23));
    add(ymd(3, vernal), "春分の日", "춘분의 날");
    if year >= 2007 {
        add(ymd(4, 29), "昭和の日", "쇼와의 날");
    }
    add(ymd(5, 3), "憲法記念日", "헌법기념일");
    if year >= 2007 {
        add(ymd(5, 4), "みどりの日", "녹색의 날");
    } else if year >= 1989 {
        add(ymd(4, 29), "みどりの日", "녹색의 날");
    }
    add(ymd(5, 5), "こどもの日", "어린이날");
    if year >= 1996 {
        let d = match year {
            ..=2002 => ymd(7, 20),
            2020 => ymd(7, 23),
            2021 => ymd(7, 22),
            _ => nth_mon(7, 3),
        };
        add(d, "海の日", "바다의 날");
    }
    if year >= 2016 {
        let d = match year {
            2020 => ymd(8, 10),
            2021 => ymd(8, 8),
            _ => ymd(8, 11),
        };
        add(d, "山の日", "산의 날");
    }
    if year >= 1966 {
        add(
            if year >= 2003 {
                nth_mon(9, 3)
            } else {
                ymd(9, 15)
            },
            "敬老の日",
            "경로의 날",
        );
    }
    add(ymd(9, autumnal), "秋分の日", "추분의 날");
    if year >= 1966 {
        let d = match year {
            ..=1999 => ymd(10, 10),
            2020 => ymd(7, 24),
            2021 => ymd(7, 23),
            _ => nth_mon(10, 2),
        };
        if year >= 2020 {
            add(d, "スポーツの日", "스포츠의 날");
        } else {
            add(d, "体育の日", "체육의 날");
        }
    }
    add(ymd(11, 3), "文化の日", "문화의 날");
    add(ymd(11, 23), "勤労感謝の日", "근로감사의 날");

    for &(y, m, d, ja, ko) in SPECIALS {
        if y == year {
            defs.push(Def {
                date: ymd(m, d),
                ja,
                ko,
                kind: Kind::Special,
            });
        }
    }

    // 축일(祝日)로 취급되는 날짜 집합
    let is_shukujitsu = |d: NaiveDate| defs.iter().any(|x| x.date == d);
    let mut extra: Vec<Def> = Vec::new();

    // 振替休日
    let furikae_start = NaiveDate::from_ymd_opt(1973, 4, 12).unwrap();
    let new_rule = NaiveDate::from_ymd_opt(2007, 1, 1).unwrap();
    let mut sundays: Vec<NaiveDate> = defs
        .iter()
        .map(|x| x.date)
        .filter(|d| d.weekday() == Weekday::Sun && *d >= furikae_start)
        .collect();
    sundays.sort();
    sundays.dedup();
    for sun in sundays {
        let mut d = sun + Duration::days(1);
        if sun >= new_rule {
            while is_shukujitsu(d) || extra.iter().any(|x| x.date == d) {
                d += Duration::days(1);
            }
        } else if is_shukujitsu(d) {
            continue;
        }
        if d.year() == year {
            extra.push(Def {
                date: d,
                ja: "振替休日",
                ko: "대체휴일",
                kind: Kind::Substitute,
            });
        }
    }

    // 国民の休日
    let kokumin_start = NaiveDate::from_ymd_opt(1985, 12, 27).unwrap();
    let mut d = ymd(1, 2);
    let end = ymd(12, 30);
    while d <= end {
        if d >= kokumin_start
            && !is_shukujitsu(d)
            && is_shukujitsu(d - Duration::days(1))
            && is_shukujitsu(d + Duration::days(1))
        {
            let excluded =
                d < new_rule && (d.weekday() == Weekday::Sun || extra.iter().any(|x| x.date == d));
            if !excluded {
                extra.push(Def {
                    date: d,
                    ja: "国民の休日",
                    ko: "국민의 휴일",
                    kind: Kind::Bridge,
                });
            }
        }
        d += Duration::days(1);
    }

    let mut out: Vec<Holiday> = defs
        .into_iter()
        .chain(extra)
        .map(|x| Holiday {
            date: x.date,
            country: Country::Jp,
            kind: x.kind,
            name: x.ko.to_string(),
            local_name: x.ja.to_string(),
            note: None,
        })
        .collect();
    out.sort_by_key(|h| h.date);
    out
}

const SPECIALS: &[(i32, u32, u32, &str, &str)] = &[
    (1959, 4, 10, "結婚の儀", "황태자 결혼의 의식"),
    (1989, 2, 24, "大喪の礼", "쇼와 천황 대상의 예"),
    (1990, 11, 12, "即位礼正殿の儀", "즉위례정전의 의"),
    (1993, 6, 9, "結婚の儀", "황태자 결혼의 의식"),
    (2019, 5, 1, "天皇の即位の日", "천황 즉위일"),
    (2019, 10, 22, "即位礼正殿の儀", "즉위례정전의 의"),
];

#[cfg(test)]
mod tests {
    use super::*;

    fn md(year: i32) -> Vec<String> {
        holidays(year)
            .iter()
            .map(|h| format!("{} {}", h.date.format("%m-%d"), h.local_name))
            .collect()
    }

    #[test]
    fn golden_week_2019() {
        let v = md(2019);
        for e in [
            "04-29 昭和の日",
            "04-30 国民の休日",
            "05-01 天皇の即位の日",
            "05-02 国民の休日",
            "05-06 振替休日",
        ] {
            assert!(v.contains(&e.to_string()), "{e} in {v:?}");
        }
    }

    #[test]
    fn silver_week_2026() {
        let v = md(2026);
        assert!(v.contains(&"09-21 敬老の日".to_string()));
        assert!(v.contains(&"09-22 国民の休日".to_string()));
        assert!(v.contains(&"09-23 秋分の日".to_string()));
        assert!(v.contains(&"05-06 振替休日".to_string()));
    }
}
