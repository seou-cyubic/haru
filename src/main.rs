//! Haru — 한국·일본 공휴일을 함께 보는 캘린더 서버
//!
//! 사용법:
//!   haru                              서버 실행 (기본 http://127.0.0.1:3000)
//!   haru set-password <아이디>        비밀번호 설정/계정 생성 (다중 사용자 모드용)
//!   haru dump-holidays [시작] [끝]    공휴일 CSV 출력 (검증용)

use std::io::{self, BufRead, Write};

use haru::config::{self, Config};
use haru::{auth, db, holidays, server};
use tracing_subscriber::EnvFilter;

fn print_help() {
    println!(
        "Haru 캘린더 서버 v{}\n\n\
         사용법:\n  haru                            서버 실행\n  \
         haru set-password <아이디>      비밀번호 설정 (없으면 계정 생성)\n  \
         haru dump-holidays [시작] [끝]  공휴일 목록 CSV 출력\n\n\
         환경 변수 (.env 파일도 지원):\n  \
         HARU_BIND=127.0.0.1:3000        접속 주소\n  \
         HARU_DATABASE=sqlite://data/haru.db\n  \
         HARU_AUTH=single|multi          single: 로그인 없음(개인용), multi: 회원가입/로그인\n  \
         HARU_ALLOW_SIGNUP=true          multi 모드에서 회원가입 허용\n  \
         HARU_COOKIE_SECURE=false        HTTPS 배포 시 true\n  \
         HARU_SESSION_DAYS=30            로그인 유지 기간",
        env!("CARGO_PKG_VERSION")
    );
}

fn main() {
    config::load_dotenv();
    let args: Vec<String> = std::env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("dump-holidays") => {
            let from: i32 = args
                .get(2)
                .and_then(|s| s.parse().ok())
                .unwrap_or(holidays::FIRST_YEAR);
            let to: i32 = args
                .get(3)
                .and_then(|s| s.parse().ok())
                .unwrap_or(holidays::LAST_YEAR);
            let stdout = io::stdout();
            let mut out = stdout.lock();
            for year in from..=to {
                for h in holidays::for_year(year) {
                    let _ = writeln!(
                        out,
                        "{},{},{:?},{},{}",
                        h.date,
                        h.country.code(),
                        h.kind,
                        h.name,
                        h.local_name
                    );
                }
            }
        }
        Some("set-password") => {
            let Some(username) = args.get(2) else {
                eprintln!("사용법: haru set-password <아이디>");
                std::process::exit(2);
            };
            eprint!("새 비밀번호 (8자 이상): ");
            let _ = io::stderr().flush();
            let mut pw = String::new();
            io::stdin().lock().read_line(&mut pw).expect("stdin");
            let pw = pw.trim_end_matches(['\r', '\n']).to_string();
            let rt = tokio::runtime::Runtime::new().expect("runtime");
            rt.block_on(async {
                let cfg = Config::from_env();
                let pool = db::connect(&cfg.database_url).await.expect("데이터베이스 연결 실패");
                match auth::set_password(&pool, username, &pw).await {
                    Ok(()) => eprintln!("'{username}' 비밀번호를 설정했습니다. HARU_AUTH=multi 로 실행하면 로그인할 수 있습니다."),
                    Err(e) => {
                        eprintln!("실패: {e}");
                        std::process::exit(1);
                    }
                }
            });
        }
        Some("-h" | "--help" | "help") => print_help(),
        Some("serve") | None => serve(),
        Some(other) => {
            eprintln!("알 수 없는 명령: {other}\n");
            print_help();
            std::process::exit(2);
        }
    }
}

fn serve() {
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_env("HARU_LOG").unwrap_or_else(|_| EnvFilter::new("info,sqlx=warn")))
        .init();
    let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().expect("runtime");
    rt.block_on(async {
        let mut srv = match server::start(Config::from_env(), None).await {
            Ok(s) => s,
            Err(e) => {
                eprintln!("{e}");
                std::process::exit(1);
            }
        };
        let _ = tokio::signal::ctrl_c().await;
        srv.shutdown();
        let _ = srv.handle.await;
    });
}
