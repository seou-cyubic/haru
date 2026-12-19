//! Haru 라이브러리: 서버(`server::start`)와 공휴일·반복 엔진.
//! 명령줄 서버(`src/main.rs`)와 데스크톱 위젯 앱(`desktop/`)이 함께 쓴다.

pub mod api;
pub mod auth;
pub mod config;
pub mod db;
pub mod error;
pub mod holidays;
pub mod ics;
pub mod recurrence;
pub mod routine;
pub mod server;
pub mod state;
pub mod util;
pub mod web;
