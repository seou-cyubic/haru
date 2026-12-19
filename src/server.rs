//! 서버 시작/종료. 명령줄 서버와 데스크톱 앱이 같은 코드를 쓴다.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use axum::extract::Request;
use axum::http::{header, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::Router;
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

use crate::config::{AuthMode, Config};
use crate::state::AppState;
use crate::{api, auth, db, holidays};

pub struct RunningServer {
    pub addr: SocketAddr,
    shutdown: Option<oneshot::Sender<()>>,
    pub handle: JoinHandle<()>,
}

impl RunningServer {
    /// 브라우저로 열 주소 (0.0.0.0으로 열었어도 127.0.0.1로)
    pub fn url(&self) -> String {
        let host = if self.addr.ip().is_unspecified() { "127.0.0.1".to_string() } else { self.addr.ip().to_string() };
        format!("http://{host}:{}", self.addr.port())
    }

    pub fn shutdown(&mut self) {
        if let Some(tx) = self.shutdown.take() {
            let _ = tx.send(());
        }
    }
}

/// Host 헤더가 이 컴퓨터(127.0.0.1·localhost·[::1])인지
fn is_loopback_host(host: &str) -> bool {
    let name = if let Some(rest) = host.strip_prefix('[') {
        rest.split(']').next().unwrap_or("")
    } else {
        host.rsplit_once(':').map_or(host, |(h, p)| if p.chars().all(|c| c.is_ascii_digit()) { h } else { host })
    };
    let name = name.trim_end_matches('.').to_ascii_lowercase();
    name == "localhost"
        || name.ends_with(".localhost")
        || name == "::1"
        || name.parse::<std::net::Ipv4Addr>().is_ok_and(|ip| ip.is_loopback())
}

/// 로그인 없는 개인용 서버를 이 컴퓨터에서만 열었을 때: 다른 이름(Host)으로 들어온 요청을 거부한다.
/// 악성 웹페이지가 자기 도메인을 127.0.0.1로 바꿔 접근하는 DNS 리바인딩 공격을 막는다.
async fn loopback_host_guard(req: Request, next: Next) -> Response {
    let ok = req
        .headers()
        .get(header::HOST)
        .and_then(|h| h.to_str().ok())
        .map_or(true, is_loopback_host);
    if !ok {
        return (StatusCode::MISDIRECTED_REQUEST, "이 서버는 이 컴퓨터(127.0.0.1)에서만 열 수 있습니다").into_response();
    }
    next.run(req).await
}

fn is_loopback_bind(bind: &str) -> bool {
    match bind.parse::<SocketAddr>() {
        Ok(a) => a.ip().is_loopback(),
        Err(_) => bind.to_ascii_lowercase().starts_with("localhost:"),
    }
}

/// 서버를 띄우고 바로 돌려준다 (요청 처리는 tokio 작업에서 계속).
/// `extra`로 데스크톱 앱 전용 경로를 덧붙일 수 있다.
pub async fn start(cfg: Config, extra: Option<Router>) -> Result<RunningServer, String> {
    let t = Instant::now();
    let n = holidays::warm_up();
    tracing::info!("공휴일 {n}건 계산 완료 ({:?}, {}~{}년)", t.elapsed(), holidays::FIRST_YEAR, holidays::LAST_YEAR);
    let pool = db::connect(&cfg.database_url)
        .await
        .map_err(|e| format!("데이터베이스 연결 실패 ({}): {e}", cfg.database_url))?;
    let local_user = if cfg.auth_mode == AuthMode::Single {
        Some(auth::ensure_local_user(&pool).await.map_err(|e| format!("기본 사용자 생성 실패: {e}"))?)
    } else {
        None
    };
    let state = AppState {
        db: pool,
        cfg: Arc::new(cfg.clone()),
        local_user,
        login_failures: Arc::new(Mutex::new(HashMap::new())),
    };
    let mut app = api::router(state);
    if let Some(extra) = extra {
        app = extra.merge(app);
    }
    if cfg.auth_mode == AuthMode::Single && is_loopback_bind(&cfg.bind) {
        app = app.layer(middleware::from_fn(loopback_host_guard));
    }
    let listener = tokio::net::TcpListener::bind(&cfg.bind)
        .await
        .map_err(|e| format!("{} 에 바인드할 수 없습니다: {e}", cfg.bind))?;
    let addr = listener.local_addr().map_err(|e| e.to_string())?;
    let (tx, rx) = oneshot::channel::<()>();
    let handle = tokio::spawn(async move {
        let result = axum::serve(listener, app)
            .with_graceful_shutdown(async {
                let _ = rx.await;
            })
            .await;
        if let Err(e) = result {
            tracing::error!("서버 오류: {e}");
        }
    });
    let mode = if cfg.auth_mode == AuthMode::Single { "개인용(로그인 없음)" } else { "다중 사용자(로그인)" };
    tracing::info!("Haru 실행 중 → http://{addr}  [{mode}]");
    Ok(RunningServer { addr, shutdown: Some(tx), handle })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loopback_hosts() {
        for h in ["127.0.0.1:3000", "localhost:3000", "LOCALHOST", "[::1]:3000", "127.0.0.1", "app.localhost:8080"] {
            assert!(is_loopback_host(h), "{h}");
        }
        for h in ["evil.example:3000", "192.168.0.2:3000", "127.0.0.1.evil.com", "[::2]:3000", "0.0.0.0:3000"] {
            assert!(!is_loopback_host(h), "{h}");
        }
        assert!(is_loopback_bind("127.0.0.1:3000"));
        assert!(is_loopback_bind("[::1]:3000"));
        assert!(!is_loopback_bind("0.0.0.0:3000"));
    }
}
