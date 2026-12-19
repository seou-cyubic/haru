//! 프론트엔드 정적 파일. 릴리스 빌드에서는 실행 파일 안에 포함되고,
//! 디버그 빌드에서는 web/ 폴더를 직접 읽어 새로고침만으로 수정 사항이 반영된다.

use axum::body::Body;
use axum::http::{header, HeaderMap, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::Json;
use rust_embed::Embed;
use serde_json::json;

use crate::util::hex;

#[derive(Embed)]
#[folder = "web/"]
struct Assets;

pub async fn static_handler(uri: Uri, headers: HeaderMap) -> Response {
    let path = uri.path().trim_start_matches('/');
    if path.starts_with("api/") || path.starts_with("ical/") {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "찾을 수 없습니다" })),
        )
            .into_response();
    }
    let (file, name) = match Assets::get(path).filter(|_| !path.is_empty()) {
        Some(f) => (f, path),
        None => {
            let last = path.rsplit('/').next().unwrap_or("");
            if last.contains('.') {
                return StatusCode::NOT_FOUND.into_response();
            }
            // SPA: 확장자 없는 경로는 index.html
            match Assets::get("index.html") {
                Some(f) => (f, "index.html"),
                None => return StatusCode::NOT_FOUND.into_response(),
            }
        }
    };
    let etag = format!("\"{}\"", hex(&file.metadata.sha256_hash()[..12]));
    if headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        == Some(etag.as_str())
    {
        return Response::builder()
            .status(StatusCode::NOT_MODIFIED)
            .header(header::ETAG, etag)
            .body(Body::empty())
            .expect("response");
    }
    let mime = if name.ends_with(".webmanifest") {
        "application/manifest+json".to_string()
    } else {
        file.metadata.mimetype().to_string()
    };
    let mime = if mime.starts_with("text/") || mime.contains("javascript") || mime.contains("json")
    {
        format!("{mime}; charset=utf-8")
    } else {
        mime
    };
    Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::ETAG, etag)
        // 글꼴은 바뀌지 않으므로 1년 캐시, 나머지는 매번 ETag로 재검증(변경 없으면 304)
        .header(
            header::CACHE_CONTROL,
            if name.starts_with("fonts/") {
                "public, max-age=31536000, immutable"
            } else {
                "no-cache"
            },
        )
        .body(Body::from(file.data.into_owned()))
        .expect("response")
}
