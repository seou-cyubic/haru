pub mod calendars;
pub mod data;
pub mod days;
pub mod events;
pub mod memos;
pub mod routines;
pub mod search;
pub mod settings;
pub mod todos;

use axum::extract::{DefaultBodyLimit, Request};
use axum::http::{header, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use serde_json::json;
use tower_http::compression::CompressionLayer;
use tower_http::set_header::SetResponseHeaderLayer;
use tower_http::trace::TraceLayer;

use crate::auth;
use crate::state::AppState;
use crate::web;

/// 쿠키를 쓰는 API의 CSRF 방어: 변경 요청에는 커스텀 헤더(X-Haru)를 요구한다.
/// 다른 사이트의 폼/이미지는 이 헤더를 붙일 수 없고, fetch로 붙이려면 CORS 사전 요청에서 막힌다.
async fn csrf_guard(req: Request, next: Next) -> Response {
    let mutating = matches!(
        *req.method(),
        Method::POST | Method::PUT | Method::PATCH | Method::DELETE
    );
    if mutating && req.uri().path().starts_with("/api/") && req.headers().get("x-haru").is_none() {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "요청이 거부되었습니다 (X-Haru 헤더 필요)" })),
        )
            .into_response();
    }
    next.run(req).await
}

async fn health() -> Json<serde_json::Value> {
    Json(json!({ "ok": true, "version": env!("CARGO_PKG_VERSION") }))
}

pub fn router(state: AppState) -> Router {
    let api = Router::new()
        .route("/api/health", get(health))
        .route("/api/auth/me", get(auth::me))
        .route("/api/auth/login", post(auth::login))
        .route("/api/auth/signup", post(auth::signup))
        .route("/api/auth/logout", post(auth::logout))
        .route("/api/days", get(days::get))
        .route("/api/holidays", get(days::year))
        .route("/api/settings", get(settings::get).put(settings::put))
        .route(
            "/api/settings/feed",
            get(settings::feed_url).post(settings::reset_feed),
        )
        .route(
            "/api/calendars",
            get(calendars::list).post(calendars::create),
        )
        .route(
            "/api/calendars/{id}",
            put(calendars::update).delete(calendars::delete),
        )
        .route("/api/events", get(events::list).post(events::create))
        .route(
            "/api/events/{id}",
            get(events::get_one)
                .put(events::update)
                .delete(events::delete),
        )
        .route("/api/todos", get(todos::list).post(todos::create))
        .route("/api/todos/done", axum::routing::delete(todos::clear_done))
        .route("/api/todos/{id}", put(todos::update).delete(todos::delete))
        .route("/api/todos/{id}/toggle", post(todos::toggle))
        .route("/api/memos", get(memos::list).post(memos::create))
        .route("/api/memos/order", post(memos::reorder))
        .route("/api/memos/{id}", get(memos::get_one).put(memos::update).delete(memos::delete))
        .route("/api/routines", get(routines::list).post(routines::create))
        .route("/api/routines/records", get(routines::records))
        .route("/api/routines/order", post(routines::reorder))
        .route("/api/routines/{id}", put(routines::update).delete(routines::delete))
        .route("/api/routines/{id}/archive", post(routines::archive))
        .route("/api/routines/{id}/periods", get(routines::periods))
        .route("/api/routines/{id}/records/{period}", put(routines::put_record))
        .route("/api/search", get(search::search))
        .route("/api/export.ics", get(data::export_ics))
        .route("/api/import/ics", post(data::import_ics))
        .route("/api/backup", get(data::backup))
        .route("/api/restore", post(data::restore))
        .route("/ical/holidays.ics", get(data::holidays_feed))
        .route("/ical/{file}", get(data::feed))
        .layer(DefaultBodyLimit::max(20 * 1024 * 1024));

    let csp = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; \
               img-src 'self' data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; \
               base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

    api.fallback(web::static_handler)
        .layer(middleware::from_fn(csrf_guard))
        .layer(SetResponseHeaderLayer::if_not_present(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
        .layer(SetResponseHeaderLayer::if_not_present(
            header::REFERRER_POLICY,
            HeaderValue::from_static("same-origin"),
        ))
        .layer(SetResponseHeaderLayer::if_not_present(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static(csp),
        ))
        .layer(CompressionLayer::new())
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}
