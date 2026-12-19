use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use sqlx::SqlitePool;

use crate::auth::CurrentUser;
use crate::config::Config;

#[derive(Clone)]
pub struct AppState {
    pub db: SqlitePool,
    pub cfg: Arc<Config>,
    /// 단일 사용자 모드일 때의 사용자
    pub local_user: Option<CurrentUser>,
    /// 로그인 실패 횟수 (아이디별)
    pub login_failures: Arc<Mutex<HashMap<String, (u32, Instant)>>>,
}
