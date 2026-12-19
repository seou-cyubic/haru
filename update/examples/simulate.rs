//! 업데이트 흐름 시험: 매니페스트 주소에서 새 버전을 받아 검사하고, 가짜 "설치된" 실행 파일 자리에 바꿔 끼운다.
//! cargo run -p haru-update --features net --example simulate -- <매니페스트 주소> <지금 버전> <설치된 exe 경로> <받을 폴더>

use std::path::Path;

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let (url, current, exe, staging) = (&a[1], &a[2], &a[3], &a[4]);
    let current = haru_update::Version::parse(current).expect("version");
    match haru_update::net::check_and_download(url, None, current, Path::new(staging)) {
        Ok(None) => println!("최신 버전 ({current})"),
        Ok(Some(ready)) => {
            println!("받음: {} → {}", ready.version, ready.path.display());
            let old = haru_update::install(Path::new(exe), &ready.path).expect("install");
            println!("설치함: 옛 파일 {}", old.display());
        }
        Err(e) => println!("실패: {e}"),
    }
}
