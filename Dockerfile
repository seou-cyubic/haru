# ---- 빌드 ----
FROM rust:1-bookworm AS build
WORKDIR /app
COPY Cargo.toml Cargo.lock build.rs ./
COPY src ./src
COPY migrations ./migrations
COPY web ./web
# 워크스페이스 구성원 (데스크톱 앱·업데이트는 빌드하지 않지만 Cargo.lock 확인에 필요)
COPY desktop ./desktop
COPY update ./update
RUN cargo build --release --locked -p haru

# ---- 실행 ----
FROM debian:bookworm-slim
RUN useradd --system --uid 10001 haru && mkdir /data && chown haru /data
COPY --from=build /app/target/release/haru /usr/local/bin/haru
USER haru
WORKDIR /data
ENV HARU_BIND=0.0.0.0:3000 \
    HARU_DATABASE=sqlite:///data/haru.db
EXPOSE 3000
VOLUME /data
CMD ["haru"]
