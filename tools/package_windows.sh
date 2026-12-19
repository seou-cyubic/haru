#!/usr/bin/env bash
# Windows용 Haru.exe를 Linux에서 교차 빌드해 dist/Haru-windows-x64.zip 으로 묶는다.
#
# 필요: rustup target add x86_64-pc-windows-gnu, pip install ziglang, cargo install cargo-zigbuild
#   (rustup으로 타깃을 받을 수 없는 환경이면 BUILD_STD=1 로 표준 라이브러리를 소스에서 빌드)
# 자동 업데이트를 받을 저장소: HARU_UPDATE_REPO=owner/repo (GitHub Actions에서는 그 저장소)
set -euo pipefail
cd "$(dirname "$0")/.."

TARGET=x86_64-pc-windows-gnu
EXTRA=()
if [[ "${BUILD_STD:-0}" == "1" ]]; then
  export RUSTC_BOOTSTRAP=1
  EXTRA=(-Zbuild-std=std,panic_abort)
fi

VERSION=$(grep -m1 '^version' desktop/Cargo.toml | cut -d'"' -f2)
echo "Haru $VERSION (업데이트 저장소: ${HARU_UPDATE_REPO:-없음})"

# 실행 파일 리소스(아이콘·매니페스트·버전 정보)에 버전을 넣어 컴파일
zig_cmd() {
  if command -v zig >/dev/null 2>&1; then zig "$@"; else python3 -m ziglang "$@"; fi
}
(
  cd desktop/assets
  sed -e "s/@VERSION@/$VERSION/g" -e "s/@VERSION_COMMA@/${VERSION//./,},0/g" haru.rc.in > haru.rc
  zig_cmd rc /:no-preprocess /:output-format coff /:target x64 /fo haru-res-x64.o haru.rc
  rm -f haru.rc
)

touch src/web.rs   # web/ 안의 새 파일도 실행 파일에 다시 넣도록
cargo zigbuild --release --locked -p haru-desktop --target "$TARGET" "${EXTRA[@]}"

LOADER=$(ls "${CARGO_HOME:-$HOME/.cargo}"/registry/src/*/webview2-com-sys-*/x64/WebView2Loader.dll | sort | tail -1)
OUT=dist/Haru
rm -rf dist && mkdir -p "$OUT"
cp "target/$TARGET/release/Haru.exe" "$LOADER" "$OUT/"
cp desktop/dist/README.txt desktop/dist/LICENSES.txt "$OUT/"
cp web/fonts/LICENSE-Pretendard.txt "$OUT/"
(cd dist && python3 -m zipfile -c Haru-windows-x64.zip Haru)
ls -la dist/Haru-windows-x64.zip
