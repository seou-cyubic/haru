// 마이그레이션 파일을 새로 추가해도 다시 빌드되도록 (sqlx::migrate!는 컴파일할 때 폴더를 읽는다)
fn main() {
    println!("cargo:rerun-if-changed=migrations");
}
