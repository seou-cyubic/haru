use std::str::FromStr;
use std::time::Duration;

use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous};
use sqlx::SqlitePool;

/// `sqlite://data/haru.db` 같은 주소 또는 파일 경로(예: `C:\Users\…\haru.db`)를 받는다.
pub async fn connect(url: &str) -> Result<SqlitePool, sqlx::Error> {
    let is_url = url.starts_with("sqlite:");
    let path = if is_url {
        let p = url
            .strip_prefix("sqlite://")
            .or_else(|| url.strip_prefix("sqlite:"))
            .unwrap_or(url);
        p.split('?').next().unwrap_or(p).to_string()
    } else {
        url.to_string()
    };
    // 데이터 폴더 만들기
    if let Some(parent) = std::path::Path::new(&path).parent() {
        if !parent.as_os_str().is_empty() {
            let _ = std::fs::create_dir_all(parent);
        }
    }
    let base = if is_url {
        SqliteConnectOptions::from_str(url)?
    } else {
        SqliteConnectOptions::new().filename(&path)
    };
    let opts = base
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Normal)
        .foreign_keys(true)
        .busy_timeout(Duration::from_secs(5));
    let pool = SqlitePoolOptions::new()
        .max_connections(8)
        .connect_with(opts)
        .await?;
    sqlx::migrate!("./migrations").run(&pool).await?;
    Ok(pool)
}

/// 사용자 기본 데이터(캘린더·설정)가 없으면 만든다.
pub async fn ensure_user_defaults(db: &SqlitePool, user_id: i64) -> Result<(), sqlx::Error> {
    let (count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM calendars WHERE user_id = ?")
        .bind(user_id)
        .fetch_one(db)
        .await?;
    if count == 0 {
        for (i, (name, color)) in [("개인", "#0EA5E9"), ("업무", "#10B981")]
            .iter()
            .enumerate()
        {
            sqlx::query(
                "INSERT INTO calendars (user_id, name, color, sort_order) VALUES (?, ?, ?, ?)",
            )
            .bind(user_id)
            .bind(name)
            .bind(color)
            .bind(i as i64)
            .execute(db)
            .await?;
        }
    }
    sqlx::query("INSERT OR IGNORE INTO settings (user_id, data) VALUES (?, '{}')")
        .bind(user_id)
        .execute(db)
        .await?;
    Ok(())
}
