use chrono::{NaiveDate, NaiveDateTime, Utc};
use sha2::{Digest, Sha256};

use crate::error::{bad, AppResult};

pub fn parse_date(s: &str) -> AppResult<NaiveDate> {
    NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d")
        .map_err(|_| bad(format!("날짜 형식이 올바르지 않습니다: {s}")))
}

pub fn parse_datetime(s: &str) -> AppResult<NaiveDateTime> {
    let s = s.trim();
    NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M")
        .or_else(|_| NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S"))
        .map_err(|_| bad(format!("시간 형식이 올바르지 않습니다: {s}")))
}

pub fn fmt_date(d: NaiveDate) -> String {
    d.format("%Y-%m-%d").to_string()
}

pub fn fmt_datetime(d: NaiveDateTime) -> String {
    d.format("%Y-%m-%dT%H:%M").to_string()
}

pub fn now_iso() -> String {
    Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

pub fn is_color(s: &str) -> bool {
    s.len() == 7 && s.starts_with('#') && s[1..].chars().all(|c| c.is_ascii_hexdigit())
}

pub fn random_token() -> String {
    let mut buf = [0u8; 32];
    getrandom::fill(&mut buf).expect("OS random source");
    hex(&buf)
}

pub fn sha256_hex(s: &str) -> String {
    hex(&Sha256::digest(s.as_bytes()))
}

pub fn hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0xf) as usize] as char);
    }
    out
}

/// 문자 수 기준으로 자르기 + 앞뒤 공백 제거
pub fn clip(s: &str, max_chars: usize) -> String {
    s.trim().chars().take(max_chars).collect()
}

/// 알림 목록 정리: 0분(그 시각)~28일 전, 중복 없이 짧은 것부터, 최대 5개
pub fn normalize_reminders(list: Vec<i32>) -> Vec<i32> {
    let mut v: Vec<i32> = list.into_iter().filter(|m| (0..=40320).contains(m)).collect();
    v.sort_unstable();
    v.dedup();
    v.truncate(5);
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reminders_are_normalized() {
        assert_eq!(normalize_reminders(vec![60, 0, 60, -5, 50000, 10]), vec![0, 10, 60]);
        assert_eq!(normalize_reminders(vec![1, 2, 3, 4, 5, 6, 7]), vec![1, 2, 3, 4, 5]);
        assert!(normalize_reminders(vec![]).is_empty());
    }
}
