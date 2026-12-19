//! iCalendar(RFC 5545) 내보내기·가져오기

use std::collections::HashMap;

use chrono::{Datelike, Duration, NaiveDate, NaiveDateTime, NaiveTime, Utc};

use crate::api::events::{EventRow, Span};
use crate::api::todos::TodoRow;
use crate::holidays::{Country, Holiday};
use crate::recurrence::{parse_exdates, Freq, MonthlyMode, Rule};

const WD: [&str; 7] = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

pub fn escape(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace(';', "\\;")
        .replace(',', "\\,")
        .replace("\r\n", "\\n")
        .replace('\n', "\\n")
}

fn unescape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('n' | 'N') => out.push('\n'),
                Some(other) => out.push(other),
                None => {}
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// 75바이트 줄 접기 (UTF-8 문자 중간에서 자르지 않음)
fn fold(line: &str, out: &mut String) {
    let mut count = 0;
    for ch in line.chars() {
        let len = ch.len_utf8();
        if count + len > 75 {
            out.push_str("\r\n ");
            count = 1;
        }
        out.push(ch);
        count += len;
    }
    out.push_str("\r\n");
}

pub struct Writer {
    lines: Vec<String>,
    tz: String,
}

impl Writer {
    pub fn new(name: &str, tz: &str) -> Self {
        let tz = if tz == "Asia/Tokyo" {
            "Asia/Tokyo"
        } else {
            "Asia/Seoul"
        }
        .to_string();
        let abbr = if tz == "Asia/Tokyo" { "JST" } else { "KST" };
        let lines = vec![
            "BEGIN:VCALENDAR".into(),
            "VERSION:2.0".into(),
            "PRODID:-//Haru//Haru Calendar//KO".into(),
            "CALSCALE:GREGORIAN".into(),
            "METHOD:PUBLISH".into(),
            format!("X-WR-CALNAME:{}", escape(name)),
            format!("X-WR-TIMEZONE:{tz}"),
            "BEGIN:VTIMEZONE".into(),
            format!("TZID:{tz}"),
            "BEGIN:STANDARD".into(),
            "DTSTART:19700101T000000".into(),
            "TZOFFSETFROM:+0900".into(),
            "TZOFFSETTO:+0900".into(),
            format!("TZNAME:{abbr}"),
            "END:STANDARD".into(),
            "END:VTIMEZONE".into(),
        ];
        Writer { lines, tz }
    }

    pub fn finish(mut self) -> String {
        self.lines.push("END:VCALENDAR".into());
        let mut out = String::new();
        for l in &self.lines {
            fold(l, &mut out);
        }
        out
    }

    fn stamp() -> String {
        Utc::now().format("%Y%m%dT%H%M%SZ").to_string()
    }

    fn dt_prop(&self, name: &str, all_day: bool, d: NaiveDate, t: NaiveTime) -> String {
        if all_day {
            format!("{name};VALUE=DATE:{}", d.format("%Y%m%d"))
        } else {
            format!(
                "{name};TZID={}:{}",
                self.tz,
                NaiveDateTime::new(d, t).format("%Y%m%dT%H%M%S")
            )
        }
    }

    fn rrule(&self, rule: &Rule, span: &Span) -> Option<String> {
        let start = span.start_date();
        let mut parts = vec![format!(
            "FREQ={}",
            match rule.freq {
                Freq::Daily => "DAILY",
                Freq::Weekly => "WEEKLY",
                Freq::Monthly => "MONTHLY",
                Freq::Yearly => "YEARLY",
                Freq::LunarYearly => return None,
            }
        )];
        if rule.interval > 1 {
            parts.push(format!("INTERVAL={}", rule.interval));
        }
        match rule.freq {
            Freq::Weekly => {
                let days: Vec<&str> = rule.weekdays.iter().map(|w| WD[*w as usize % 7]).collect();
                parts.push(format!("BYDAY={}", days.join(",")));
            }
            Freq::Monthly => {
                let wd = WD[start.weekday().num_days_from_sunday() as usize];
                match rule.monthly {
                    MonthlyMode::Day => parts.push(format!("BYMONTHDAY={}", start.day())),
                    MonthlyMode::NthWeekday => {
                        parts.push(format!("BYDAY={}{wd}", (start.day() - 1) / 7 + 1))
                    }
                    MonthlyMode::LastWeekday => parts.push(format!("BYDAY=-1{wd}")),
                }
            }
            Freq::Yearly => {
                parts.push(format!("BYMONTH={}", start.month()));
                parts.push(format!("BYMONTHDAY={}", start.day()));
            }
            _ => {}
        }
        if let Some(c) = rule.count {
            parts.push(format!("COUNT={c}"));
        } else if let Some(u) = rule.until {
            if span.all_day() {
                parts.push(format!("UNTIL={}", u.format("%Y%m%d")));
            } else {
                // TZID가 있는 DTSTART에서는 UNTIL을 UTC로 (현지 23:59:59 = UTC 14:59:59)
                parts.push(format!("UNTIL={}T145959Z", u.format("%Y%m%d")));
            }
        }
        Some(format!("RRULE:{}", parts.join(";")))
    }

    pub fn event(&mut self, row: &EventRow, masters: &HashMap<i64, EventRow>) {
        let Ok(span) = row.span() else { return };
        let (sd, st, ed, et) = match span {
            Span::AllDay { start, end } => (
                start,
                NaiveTime::MIN,
                end + Duration::days(1),
                NaiveTime::MIN,
            ),
            Span::Timed { start, end } => (start.date(), start.time(), end.date(), end.time()),
        };
        let all_day = span.all_day();
        let mut l = vec!["BEGIN:VEVENT".to_string()];
        let uid_id = row.series_id.unwrap_or(row.id);
        l.push(format!("UID:haru-event-{uid_id}@haru"));
        l.push(format!("DTSTAMP:{}", Self::stamp()));
        l.push(self.dt_prop("DTSTART", all_day, sd, st));
        l.push(self.dt_prop("DTEND", all_day, ed, et));
        if let (Some(master_id), Some(orig)) = (row.series_id, row.original_date.as_deref()) {
            if let (Some(master), Ok(orig)) = (
                masters.get(&master_id),
                NaiveDate::parse_from_str(orig, "%Y-%m-%d"),
            ) {
                if let Ok(ms) = master.span() {
                    let t = match ms {
                        Span::Timed { start, .. } => start.time(),
                        Span::AllDay { .. } => NaiveTime::MIN,
                    };
                    l.push(self.dt_prop("RECURRENCE-ID", ms.all_day(), orig, t));
                }
            }
        }
        l.push(format!("SUMMARY:{}", escape(&row.title)));
        if !row.notes.is_empty() {
            l.push(format!("DESCRIPTION:{}", escape(&row.notes)));
        }
        if !row.location.is_empty() {
            l.push(format!("LOCATION:{}", escape(&row.location)));
        }
        if !row.url.is_empty() {
            l.push(format!("URL:{}", row.url));
        }
        if let Some(rule) = row.rule() {
            let base = span.start_date();
            let st_time = st;
            let horizon = rule.until.unwrap_or(base + Duration::days(366 * 10));
            match self.rrule(&rule, &span) {
                Some(rr) => l.push(rr),
                None => {
                    // 음력 반복: RDATE로 날짜를 나열
                    let dates: Vec<NaiveDate> = rule.between(
                        base,
                        base,
                        horizon.max(base + Duration::days(366 * 80)),
                        200,
                    );
                    let vals: Vec<String> = dates
                        .iter()
                        .filter(|d| **d != base)
                        .map(|d| {
                            if all_day {
                                d.format("%Y%m%d").to_string()
                            } else {
                                NaiveDateTime::new(*d, st_time)
                                    .format("%Y%m%dT%H%M%S")
                                    .to_string()
                            }
                        })
                        .collect();
                    if !vals.is_empty() {
                        if all_day {
                            l.push(format!("RDATE;VALUE=DATE:{}", vals.join(",")));
                        } else {
                            l.push(format!("RDATE;TZID={}:{}", self.tz, vals.join(",")));
                        }
                    }
                }
            }
            let mut ex: Vec<NaiveDate> = parse_exdates(&row.exdates).into_iter().collect();
            if !rule.skip_holidays.is_empty() {
                ex.extend(
                    rule.between(base, base, horizon, 2000)
                        .into_iter()
                        .filter(|d| rule.is_skipped_holiday(*d)),
                );
            }
            ex.sort();
            ex.dedup();
            for d in ex {
                l.push(self.dt_prop("EXDATE", all_day, d, st_time));
            }
        }
        for m in row.reminder_list() {
            // 종일 일정의 알림은 당일 오전 9시 기준 (Haru 화면과 동일)
            let offset = if all_day { 540 - m as i64 } else { -(m as i64) };
            let trigger = if offset >= 0 {
                format!("TRIGGER:PT{offset}M")
            } else {
                format!("TRIGGER:-PT{}M", -offset)
            };
            l.push("BEGIN:VALARM".into());
            l.push("ACTION:DISPLAY".into());
            l.push(format!("DESCRIPTION:{}", escape(&row.title)));
            l.push(trigger);
            l.push("END:VALARM".into());
        }
        l.push("END:VEVENT".into());
        self.lines.extend(l);
    }

    pub fn todo(&mut self, t: &TodoRow) {
        let mut l = vec![
            "BEGIN:VTODO".to_string(),
            format!("UID:haru-todo-{}@haru", t.id),
            format!("DTSTAMP:{}", Self::stamp()),
        ];
        l.push(format!("SUMMARY:{}", escape(&t.title)));
        if !t.notes.is_empty() {
            l.push(format!("DESCRIPTION:{}", escape(&t.notes)));
        }
        if let Some(d) = t
            .due_date
            .as_deref()
            .and_then(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d").ok())
        {
            match t
                .due_time
                .as_deref()
                .and_then(|s| NaiveTime::parse_from_str(s, "%H:%M").ok())
            {
                Some(time) => l.push(self.dt_prop("DUE", false, d, time)),
                None => l.push(self.dt_prop("DUE", true, d, NaiveTime::MIN)),
            }
        }
        match t.priority {
            3 => l.push("PRIORITY:1".into()),
            2 => l.push("PRIORITY:5".into()),
            1 => l.push("PRIORITY:9".into()),
            _ => {}
        }
        // 마감(시각이 있는 할 일)의 알림: 마감(DUE) 기준 몇 분 전
        if t.due_time.is_some() && t.due_date.is_some() && !t.done {
            for m in t.reminder_list() {
                l.push("BEGIN:VALARM".into());
                l.push("ACTION:DISPLAY".into());
                l.push(format!("DESCRIPTION:{}", escape(&t.title)));
                l.push(format!("TRIGGER;RELATED=END:{}PT{m}M", if m > 0 { "-" } else { "" }));
                l.push("END:VALARM".into());
            }
        }
        if t.done {
            l.push("STATUS:COMPLETED".into());
            if let Some(at) = t.done_at.as_deref() {
                l.push(format!("COMPLETED:{}", at.replace(['-', ':'], "")));
            }
        } else {
            l.push("STATUS:NEEDS-ACTION".into());
        }
        l.push("END:VTODO".into());
        self.lines.extend(l);
    }

    pub fn holiday(&mut self, h: &Holiday, idx: usize, with_flag: bool, japanese: bool) {
        let name = if japanese && h.country == Country::Jp {
            &h.local_name
        } else {
            &h.name
        };
        let flag = match (with_flag, h.country) {
            (false, _) => "",
            (true, Country::Kr) => "🇰🇷 ",
            (true, Country::Jp) => "🇯🇵 ",
        };
        let summary = match &h.note {
            Some(n) if h.name == "대체공휴일" => format!("{flag}{name} ({n})"),
            _ => format!("{flag}{name}"),
        };
        self.lines.extend([
            "BEGIN:VEVENT".to_string(),
            format!(
                "UID:haru-holiday-{}-{}-{idx}@haru",
                h.country.code(),
                h.date.format("%Y%m%d")
            ),
            format!("DTSTAMP:{}", Self::stamp()),
            format!("DTSTART;VALUE=DATE:{}", h.date.format("%Y%m%d")),
            format!(
                "DTEND;VALUE=DATE:{}",
                (h.date + Duration::days(1)).format("%Y%m%d")
            ),
            format!("SUMMARY:{}", escape(&summary)),
            "TRANSP:TRANSPARENT".to_string(),
            format!("CATEGORIES:{}", h.country.code().to_uppercase()),
            "END:VEVENT".to_string(),
        ]);
    }
}

// ───────────────────────── 가져오기 ─────────────────────────

#[derive(Debug, Clone)]
pub struct Imported {
    pub title: String,
    pub notes: String,
    pub location: String,
    pub url: String,
    pub all_day: bool,
    pub start: String,
    pub end: String,
    pub rule: Option<Rule>,
    pub exdates: Vec<NaiveDate>,
    pub reminders: Vec<i32>,
}

struct Prop {
    name: String,
    params: Vec<(String, String)>,
    value: String,
}

fn parse_prop(line: &str) -> Option<Prop> {
    // 이름;파라미터=값:값  (따옴표 안의 ':'는 무시)
    let mut in_quote = false;
    let mut split = None;
    for (i, c) in line.char_indices() {
        match c {
            '"' => in_quote = !in_quote,
            ':' if !in_quote => {
                split = Some(i);
                break;
            }
            _ => {}
        }
    }
    let i = split?;
    let (head, value) = (&line[..i], &line[i + 1..]);
    let mut parts = head.split(';');
    let name = parts.next()?.trim().to_ascii_uppercase();
    let params = parts
        .filter_map(|p| {
            p.split_once('=')
                .map(|(k, v)| (k.to_ascii_uppercase(), v.trim_matches('"').to_string()))
        })
        .collect();
    Some(Prop {
        name,
        params,
        value: value.to_string(),
    })
}

enum When {
    Date(NaiveDate),
    DateTime(NaiveDateTime),
}

fn parse_when(p: &Prop) -> Option<When> {
    let v = p.value.trim();
    let is_date = p
        .params
        .iter()
        .any(|(k, val)| k == "VALUE" && val.eq_ignore_ascii_case("DATE"))
        || v.len() == 8;
    if is_date {
        return NaiveDate::parse_from_str(&v[..8.min(v.len())], "%Y%m%d")
            .ok()
            .map(When::Date);
    }
    let utc = v.ends_with('Z');
    let dt = NaiveDateTime::parse_from_str(v.trim_end_matches('Z'), "%Y%m%dT%H%M%S").ok()?;
    // UTC는 한국/일본 시간(UTC+9)으로
    Some(When::DateTime(if utc {
        dt + Duration::hours(9)
    } else {
        dt
    }))
}

fn parse_duration(v: &str) -> Option<Duration> {
    // [+-]P[nW][nD][T[nH][nM][nS]]
    let (neg, rest) = match v.strip_prefix('-') {
        Some(r) => (true, r),
        None => (false, v.trim_start_matches('+')),
    };
    let rest = rest.strip_prefix('P')?;
    let mut total = Duration::zero();
    let mut num = String::new();
    for c in rest.chars() {
        match c {
            '0'..='9' => num.push(c),
            'T' => {}
            'W' | 'D' | 'H' | 'M' | 'S' => {
                let n: i64 = num.parse().ok()?;
                num.clear();
                total += match c {
                    'W' => Duration::weeks(n),
                    'D' => Duration::days(n),
                    'H' => Duration::hours(n),
                    'M' => Duration::minutes(n),
                    _ => Duration::seconds(n),
                };
            }
            _ => return None,
        }
    }
    Some(if neg { -total } else { total })
}

fn parse_rrule(v: &str, start: NaiveDate) -> Option<Rule> {
    let mut map: HashMap<String, String> = HashMap::new();
    for kv in v.split(';') {
        if let Some((k, val)) = kv.split_once('=') {
            map.insert(k.to_ascii_uppercase(), val.to_ascii_uppercase());
        }
    }
    let freq = match map.get("FREQ")?.as_str() {
        "DAILY" => Freq::Daily,
        "WEEKLY" => Freq::Weekly,
        "MONTHLY" => Freq::Monthly,
        "YEARLY" => Freq::Yearly,
        _ => return None,
    };
    // 지원하지 않는 세부 규칙이 있으면 반복 없이 가져온다
    for k in ["BYSETPOS", "BYHOUR", "BYMINUTE", "BYWEEKNO", "BYYEARDAY"] {
        if map.contains_key(k) {
            return None;
        }
    }
    let mut rule = Rule {
        freq,
        interval: map
            .get("INTERVAL")
            .and_then(|s| s.parse().ok())
            .unwrap_or(1),
        weekdays: vec![],
        monthly: MonthlyMode::Day,
        until: map
            .get("UNTIL")
            .and_then(|s| NaiveDate::parse_from_str(&s[..8.min(s.len())], "%Y%m%d").ok()),
        count: map.get("COUNT").and_then(|s| s.parse().ok()),
        skip_holidays: vec![],
    };
    if let Some(byday) = map.get("BYDAY") {
        let items: Vec<&str> = byday.split(',').collect();
        match freq {
            Freq::Weekly => {
                for it in items {
                    let code = &it[it.len().saturating_sub(2)..];
                    rule.weekdays
                        .push(WD.iter().position(|w| *w == code)? as u8);
                }
            }
            Freq::Monthly if items.len() == 1 => {
                let it = items[0];
                let code = &it[it.len().saturating_sub(2)..];
                let ord: i32 = it[..it.len() - 2].parse().ok()?;
                let wd = WD.iter().position(|w| *w == code)? as u32;
                if wd != start.weekday().num_days_from_sunday() {
                    return None;
                }
                if ord == -1 {
                    rule.monthly = MonthlyMode::LastWeekday;
                } else if ord as u32 == (start.day() - 1) / 7 + 1 {
                    rule.monthly = MonthlyMode::NthWeekday;
                } else {
                    return None;
                }
            }
            _ => return None,
        }
    }
    if freq == Freq::Monthly {
        if let Some(md) = map.get("BYMONTHDAY") {
            if md.parse::<u32>().ok()? != start.day() {
                return None;
            }
        }
    }
    if freq == Freq::Yearly {
        if map
            .get("BYMONTH")
            .is_some_and(|m| m.parse::<u32>().ok() != Some(start.month()))
        {
            return None;
        }
    }
    Some(rule)
}

/// ICS 텍스트에서 일정 추출. 반환: (일정들, 건너뛴 개수)
pub fn parse(text: &str) -> (Vec<Imported>, usize) {
    // 줄 펼치기
    let mut lines: Vec<String> = Vec::new();
    for raw in text.split('\n') {
        let raw = raw.trim_end_matches('\r');
        if (raw.starts_with(' ') || raw.starts_with('\t')) && !lines.is_empty() {
            lines.last_mut().expect("non-empty").push_str(&raw[1..]);
        } else {
            lines.push(raw.to_string());
        }
    }
    let mut out = Vec::new();
    let mut skipped = 0;
    let mut i = 0;
    while i < lines.len() {
        if !lines[i].eq_ignore_ascii_case("BEGIN:VEVENT") {
            i += 1;
            continue;
        }
        let mut props = Vec::new();
        let mut reminders = Vec::new();
        let mut depth = 0;
        i += 1;
        while i < lines.len() && !(depth == 0 && lines[i].eq_ignore_ascii_case("END:VEVENT")) {
            let line = &lines[i];
            if line.to_ascii_uppercase().starts_with("BEGIN:") {
                depth += 1;
            } else if line.to_ascii_uppercase().starts_with("END:") {
                depth -= 1;
            } else if let Some(p) = parse_prop(line) {
                if depth == 0 {
                    props.push(p);
                } else if p.name == "TRIGGER" {
                    if let Some(d) = parse_duration(p.value.trim()) {
                        reminders.push(-d.num_minutes() as i32);
                    }
                }
            }
            i += 1;
        }
        i += 1;
        let get = |n: &str| props.iter().find(|p| p.name == n);
        if get("RECURRENCE-ID").is_some() {
            skipped += 1;
            continue;
        }
        let Some(start) = get("DTSTART").and_then(parse_when) else {
            skipped += 1;
            continue;
        };
        let end = get("DTEND").and_then(parse_when);
        let duration = get("DURATION").and_then(|p| parse_duration(p.value.trim()));
        let (all_day, s, e) = match (start, end) {
            (When::Date(s), Some(When::Date(e))) => (
                true,
                s.to_string(),
                (if e > s { e - Duration::days(1) } else { s }).to_string(),
            ),
            (When::Date(s), _) => {
                let days = duration.map(|d| d.num_days().max(1)).unwrap_or(1);
                (
                    true,
                    s.to_string(),
                    (s + Duration::days(days - 1)).to_string(),
                )
            }
            (When::DateTime(s), end) => {
                let e = match end {
                    Some(When::DateTime(e)) if e > s => e,
                    Some(When::Date(e)) if NaiveDateTime::new(e, NaiveTime::MIN) > s => {
                        NaiveDateTime::new(e, NaiveTime::MIN)
                    }
                    _ => duration
                        .filter(|d| *d > Duration::zero())
                        .map(|d| s + d)
                        .unwrap_or(s + Duration::hours(1)),
                };
                (
                    false,
                    s.format("%Y-%m-%dT%H:%M").to_string(),
                    e.format("%Y-%m-%dT%H:%M").to_string(),
                )
            }
        };
        let start_date = NaiveDate::parse_from_str(&s[..10], "%Y-%m-%d").expect("formatted");
        let rule = get("RRULE").and_then(|p| parse_rrule(&p.value, start_date));
        let mut exdates = Vec::new();
        for p in props.iter().filter(|p| p.name == "EXDATE") {
            for v in p.value.split(',') {
                let v = v.trim();
                let utc = v.ends_with('Z');
                if utc && v.len() >= 15 {
                    if let Ok(dt) =
                        NaiveDateTime::parse_from_str(v.trim_end_matches('Z'), "%Y%m%dT%H%M%S")
                    {
                        exdates.push((dt + Duration::hours(9)).date());
                        continue;
                    }
                }
                if let Ok(d) = NaiveDate::parse_from_str(&v[..8.min(v.len())], "%Y%m%d") {
                    exdates.push(d);
                }
            }
        }
        // 종일 일정은 오전 9시 기준 → 분 단위로 환산, 시간 일정은 음수(시작 후) 알림 제외
        let reminders: Vec<i32> = reminders
            .into_iter()
            .map(|m| if all_day { m + 540 } else { m })
            .filter(|m| *m >= 0)
            .collect();
        let text_of = |n: &str| get(n).map(|p| unescape(&p.value)).unwrap_or_default();
        out.push(Imported {
            title: text_of("SUMMARY"),
            notes: text_of("DESCRIPTION"),
            location: text_of("LOCATION"),
            url: get("URL")
                .map(|p| p.value.trim().to_string())
                .unwrap_or_default(),
            all_day,
            start: s,
            end: e,
            rule,
            exdates,
            reminders,
        });
    }
    (out, skipped)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_basic() {
        let ics = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:회의\\, 주간\r\nDTSTART;TZID=Asia/Seoul:20261221T100000\r\n\
                   DTEND;TZID=Asia/Seoul:20261221T110000\r\nRRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=10\r\nEXDATE;TZID=Asia/Seoul:20261223T100000\r\n\
                   BEGIN:VALARM\r\nTRIGGER:-PT15M\r\nEND:VALARM\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nSUMMARY:휴가\r\n\
                   DTSTART;VALUE=DATE:20261228\r\nDTEND;VALUE=DATE:20261231\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        let (v, skipped) = parse(ics);
        assert_eq!(skipped, 0);
        assert_eq!(v.len(), 2);
        assert_eq!(v[0].title, "회의, 주간");
        assert_eq!(v[0].start, "2026-12-21T10:00");
        let r = v[0].rule.as_ref().unwrap();
        assert_eq!(r.weekdays, vec![1, 3]);
        assert_eq!(r.count, Some(10));
        assert_eq!(
            v[0].exdates,
            vec![NaiveDate::from_ymd_opt(2026, 12, 23).unwrap()]
        );
        assert_eq!(v[0].reminders, vec![15]);
        assert!(v[1].all_day);
        assert_eq!(
            (v[1].start.as_str(), v[1].end.as_str()),
            ("2026-12-28", "2026-12-30")
        );
    }

    fn todo_row(due_time: Option<&str>, done: bool) -> TodoRow {
        TodoRow {
            id: 7,
            calendar_id: None,
            title: "보고서 제출".into(),
            notes: String::new(),
            due_date: Some("2026-12-24".into()),
            due_time: due_time.map(Into::into),
            priority: 0,
            done,
            done_at: None,
            rrule: None,
            anchor_date: None,
            repeat_done: 0,
            checklist: "[]".into(),
            reminders: "[0,60]".into(),
            created_at: String::new(),
            updated_at: String::new(),
        }
    }

    #[test]
    fn deadline_alarms() {
        let mut w = Writer::new("Haru", "Asia/Seoul");
        w.todo(&todo_row(Some("18:00"), false));
        let out = w.finish();
        assert!(out.contains("DUE;TZID=Asia/Seoul:20261224T180000"), "{out}");
        assert!(out.contains("TRIGGER;RELATED=END:PT0M"), "{out}");
        assert!(out.contains("TRIGGER;RELATED=END:-PT60M"), "{out}");
        // 날짜만 있는 할 일이나 끝낸 마감에는 알림이 없다
        let mut w = Writer::new("Haru", "Asia/Seoul");
        w.todo(&todo_row(None, false));
        w.todo(&todo_row(Some("18:00"), true));
        assert!(!w.finish().contains("VALARM"));
    }

    #[test]
    fn fold_utf8() {
        let mut out = String::new();
        fold(&format!("SUMMARY:{}", "가".repeat(40)), &mut out);
        for line in out.split("\r\n") {
            assert!(line.len() <= 75);
        }
    }
}
