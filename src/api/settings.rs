use axum::extract::State;
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::auth::CurrentUser;
use crate::error::{bad, ApiJson, AppResult};
use crate::state::AppState;
use crate::util::{is_color, random_token};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// 한국 공휴일 색
    pub kr_color: String,
    /// 일본 공휴일 색
    pub jp_color: String,
    /// 한국·일본 공휴일이 겹치는 날 색
    pub both_color: String,
    pub show_kr: bool,
    pub show_jp: bool,
    pub sun_color: String,
    pub sat_color: String,
    pub color_weekends: bool,
    /// 공휴일 칸 배경 강조
    pub holiday_tint: bool,
    /// 0=일요일, 1=월요일
    pub week_start: u8,
    /// off | key(1일·15일) | all
    pub lunar: String,
    pub solar_terms: bool,
    pub observances: bool,
    /// 일본 공휴일 이름: ko | ja
    pub jp_names: String,
    /// 24h | 12h
    pub time_format: String,
    /// system | light | dark
    pub theme: String,
    /// year | month | week | day | agenda
    pub default_view: String,
    /// 새 일정 기본 길이(분)
    pub default_duration: u32,
    /// 새 일정 기본 알림(분 전), 없으면 null
    pub default_reminder: Option<i32>,
    /// 주/일 보기 시작 스크롤 시각
    pub day_start_hour: u8,
    pub show_week_numbers: bool,
    /// ICS 내보내기 시간대 (KST/JST 모두 UTC+9)
    pub timezone: String,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            kr_color: "#E5484D".into(),
            jp_color: "#8B5CF6".into(),
            both_color: "#F97316".into(),
            show_kr: true,
            show_jp: true,
            sun_color: "#E5484D".into(),
            sat_color: "#3B82F6".into(),
            color_weekends: true,
            holiday_tint: true,
            week_start: 0,
            lunar: "key".into(),
            solar_terms: true,
            observances: false,
            jp_names: "ko".into(),
            time_format: "24h".into(),
            theme: "system".into(),
            default_view: "month".into(),
            default_duration: 60,
            default_reminder: Some(10),
            day_start_hour: 8,
            show_week_numbers: false,
            timezone: "Asia/Seoul".into(),
        }
    }
}

impl Settings {
    pub fn validate(&mut self) -> AppResult<()> {
        for (name, c) in [
            ("kr_color", &mut self.kr_color),
            ("jp_color", &mut self.jp_color),
            ("both_color", &mut self.both_color),
            ("sun_color", &mut self.sun_color),
            ("sat_color", &mut self.sat_color),
        ] {
            if !is_color(c) {
                return Err(bad(format!("{name}: 색은 #RRGGBB 형식이어야 합니다")));
            }
            *c = c.to_uppercase();
        }
        let one_of = |v: &str, opts: &[&str], field: &str| -> AppResult<()> {
            if opts.contains(&v) {
                Ok(())
            } else {
                Err(bad(format!("{field}: {opts:?} 중 하나여야 합니다")))
            }
        };
        one_of(&self.lunar, &["off", "key", "all"], "lunar")?;
        one_of(&self.jp_names, &["ko", "ja"], "jp_names")?;
        one_of(&self.time_format, &["24h", "12h"], "time_format")?;
        one_of(&self.theme, &["system", "light", "dark"], "theme")?;
        one_of(
            &self.default_view,
            &["year", "month", "week", "day", "agenda"],
            "default_view",
        )?;
        one_of(&self.timezone, &["Asia/Seoul", "Asia/Tokyo"], "timezone")?;
        if self.week_start > 1 {
            return Err(bad("week_start는 0(일) 또는 1(월)입니다"));
        }
        if !(5..=1440).contains(&self.default_duration) {
            return Err(bad("기본 일정 길이는 5~1440분입니다"));
        }
        if self
            .default_reminder
            .is_some_and(|m| !(0..=40320).contains(&m))
        {
            return Err(bad("기본 알림은 0~40320분 전입니다"));
        }
        if self.day_start_hour > 23 {
            return Err(bad("day_start_hour는 0~23입니다"));
        }
        Ok(())
    }
}

pub async fn load(st: &AppState, user_id: i64) -> AppResult<Settings> {
    let row: Option<(String,)> = sqlx::query_as("SELECT data FROM settings WHERE user_id = ?")
        .bind(user_id)
        .fetch_optional(&st.db)
        .await?;
    Ok(row
        .and_then(|(s,)| serde_json::from_str(&s).ok())
        .unwrap_or_default())
}

pub async fn get(State(st): State<AppState>, user: CurrentUser) -> AppResult<Json<Settings>> {
    Ok(Json(load(&st, user.id).await?))
}

/// 일부 필드만 보내도 된다 (병합)
pub async fn put(
    State(st): State<AppState>,
    user: CurrentUser,
    ApiJson(patch): ApiJson<Value>,
) -> AppResult<Json<Settings>> {
    let Value::Object(patch) = patch else {
        return Err(bad("객체 형식이어야 합니다"));
    };
    let mut current = serde_json::to_value(load(&st, user.id).await?)?;
    if let Value::Object(map) = &mut current {
        for (k, v) in patch {
            if map.contains_key(&k) {
                map.insert(k, v);
            }
        }
    }
    let mut settings: Settings =
        serde_json::from_value(current).map_err(|e| bad(format!("설정 값 오류: {e}")))?;
    settings.validate()?;
    sqlx::query("INSERT INTO settings (user_id, data) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET data = excluded.data")
        .bind(user.id)
        .bind(serde_json::to_string(&settings)?)
        .execute(&st.db)
        .await?;
    Ok(Json(settings))
}

/// 개인 ICS 구독 주소 (없으면 생성)
pub async fn feed_url(State(st): State<AppState>, user: CurrentUser) -> AppResult<Json<Value>> {
    let (token,): (Option<String>,) = sqlx::query_as("SELECT feed_token FROM users WHERE id = ?")
        .bind(user.id)
        .fetch_one(&st.db)
        .await?;
    let token = match token {
        Some(t) => t,
        None => regenerate_token(&st, user.id).await?,
    };
    Ok(Json(json!({ "path": format!("/ical/{token}.ics") })))
}

pub async fn reset_feed(State(st): State<AppState>, user: CurrentUser) -> AppResult<Json<Value>> {
    let token = regenerate_token(&st, user.id).await?;
    Ok(Json(json!({ "path": format!("/ical/{token}.ics") })))
}

async fn regenerate_token(st: &AppState, user_id: i64) -> AppResult<String> {
    let token = random_token()[..32].to_string();
    sqlx::query("UPDATE users SET feed_token = ? WHERE id = ?")
        .bind(&token)
        .bind(user_id)
        .execute(&st.db)
        .await?;
    Ok(token)
}
