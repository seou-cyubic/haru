//! Windows 실행 파일에 아이콘·매니페스트·버전 정보를 넣는다.
//! assets/haru-res-x64.o 는 assets/haru.rc 를 미리 컴파일한 COFF 오브젝트라서
//! rc.exe나 windres가 없어도 (MSVC·GNU 어느 쪽이든) 링크된다.

fn main() {
    let target = std::env::var("TARGET").unwrap_or_default();
    let dir = std::path::PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").expect("manifest dir"));
    let obj = dir.join("assets").join("haru-res-x64.o");
    println!("cargo:rerun-if-changed=build.rs");
    // 자동 업데이트를 받을 GitHub 저장소 (owner/repo)
    println!("cargo:rerun-if-env-changed=HARU_UPDATE_REPO");
    println!("cargo:rerun-if-changed={}", obj.display());
    if target.starts_with("x86_64-pc-windows") && obj.exists() {
        println!("cargo:rustc-link-arg-bins={}", obj.display());
    }
}
