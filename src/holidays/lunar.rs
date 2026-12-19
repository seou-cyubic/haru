//! 한국 음력(태음태양력) 변환.
//! 데이터: 음력 1900~2049년은 한국천문연구원(KASI) 자료, 2050~2100년은 천문 계산 결과 (`tools/gen_astro.py`).

use chrono::{Datelike, Duration, NaiveDate};
use serde::Serialize;

use super::astro_data::{LUNAR_FIRST_YEAR, LUNAR_LAST_YEAR, LUNAR_YEARS};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct LunarDate {
    pub year: i32,
    pub month: u8,
    pub day: u8,
    pub leap: bool,
}

#[derive(Clone, Copy, Debug)]
struct Month {
    month: u8,
    leap: bool,
    len: u8,
}

#[derive(Clone, Copy, Debug)]
struct YearInfo {
    new_year: NaiveDate,
    months: [Month; 13],
    count: usize,
}

fn year_info(year: i32) -> Option<YearInfo> {
    if !(LUNAR_FIRST_YEAR..=LUNAR_LAST_YEAR).contains(&year) {
        return None;
    }
    let v = LUNAR_YEARS[(year - LUNAR_FIRST_YEAR) as usize];
    let bits = v & 0x1fff;
    let leap_month = ((v >> 13) & 0xf) as u8;
    let offset = (v >> 17) as i64;
    let new_year = NaiveDate::from_ymd_opt(year, 1, 1)? + Duration::days(offset);
    let mut months = [Month {
        month: 0,
        leap: false,
        len: 0,
    }; 13];
    let mut idx = 0usize;
    for m in 1..=12u8 {
        months[idx] = Month {
            month: m,
            leap: false,
            len: 0,
        };
        idx += 1;
        if m == leap_month {
            months[idx] = Month {
                month: m,
                leap: true,
                len: 0,
            };
            idx += 1;
        }
    }
    for (i, month) in months.iter_mut().take(idx).enumerate() {
        month.len = if bits & (1 << i) != 0 { 30 } else { 29 };
    }
    Some(YearInfo {
        new_year,
        months,
        count: idx,
    })
}

/// 양력 → 음력. 지원 범위(1900-01-31 ~ 2101년 초) 밖이면 None.
pub fn solar_to_lunar(date: NaiveDate) -> Option<LunarDate> {
    let mut year = date.year();
    let mut info = year_info(year);
    match info {
        Some(i) if date >= i.new_year => {}
        _ => {
            year -= 1;
            info = year_info(year);
        }
    }
    let info = info?;
    if date < info.new_year {
        return None;
    }
    let mut days = (date - info.new_year).num_days();
    for m in &info.months[..info.count] {
        if days < m.len as i64 {
            return Some(LunarDate {
                year,
                month: m.month,
                day: days as u8 + 1,
                leap: m.leap,
            });
        }
        days -= m.len as i64;
    }
    None
}

/// 음력 → 양력. 존재하지 않는 날짜(예: 작은달의 30일, 없는 윤달)는 None.
pub fn lunar_to_solar(year: i32, month: u8, day: u8, leap: bool) -> Option<NaiveDate> {
    let info = year_info(year)?;
    let mut offset = 0i64;
    for m in &info.months[..info.count] {
        if m.month == month && m.leap == leap {
            if day == 0 || day > m.len {
                return None;
            }
            return Some(info.new_year + Duration::days(offset + day as i64 - 1));
        }
        offset += m.len as i64;
    }
    None
}

/// 해당 음력 달의 길이(29 또는 30). 없는 달이면 None.
pub fn month_length(year: i32, month: u8, leap: bool) -> Option<u8> {
    let info = year_info(year)?;
    info.months[..info.count]
        .iter()
        .find(|m| m.month == month && m.leap == leap)
        .map(|m| m.len)
}

/// 음력 기념일(생일 등)을 특정 음력 연도에서 양력으로 변환.
/// 윤달 날짜는 평달로, 그 해 달이 29일까지면 29일로 맞춘다 (한국의 일반적인 관례).
pub fn lunar_anniversary(year: i32, month: u8, day: u8) -> Option<NaiveDate> {
    let len = month_length(year, month, false)?;
    lunar_to_solar(year, month, day.min(len), false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(y: i32, m: u32, dd: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, dd).unwrap()
    }

    #[test]
    fn known_dates() {
        // 2026-12-19 = 음력 2026-11-11 (KASI)
        assert_eq!(
            solar_to_lunar(d(2026, 12, 19)),
            Some(LunarDate {
                year: 2026,
                month: 11,
                day: 11,
                leap: false
            })
        );
        // 2027 설날 2/7, 추석 9/15
        assert_eq!(lunar_to_solar(2027, 1, 1, false), Some(d(2027, 2, 7)));
        assert_eq!(lunar_to_solar(2027, 8, 15, false), Some(d(2027, 9, 15)));
        // 2033 윤11월 1일 = 2033-12-22 (KASI)
        assert_eq!(lunar_to_solar(2033, 11, 1, true), Some(d(2033, 12, 22)));
        assert_eq!(
            solar_to_lunar(d(2033, 12, 22)).map(|l| (l.month, l.leap)),
            Some((11, true))
        );
        // 범위 시작
        assert_eq!(
            solar_to_lunar(d(1900, 1, 31)),
            Some(LunarDate {
                year: 1900,
                month: 1,
                day: 1,
                leap: false
            })
        );
        assert_eq!(solar_to_lunar(d(1900, 1, 30)), None);
    }

    #[test]
    fn roundtrip_all_days() {
        let mut date = d(1900, 1, 31);
        let end = d(2100, 12, 31);
        while date <= end {
            let l = solar_to_lunar(date).expect("in range");
            assert_eq!(lunar_to_solar(l.year, l.month, l.day, l.leap), Some(date));
            date += Duration::days(1);
        }
    }
}
