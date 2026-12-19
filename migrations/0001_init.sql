-- Haru 초기 스키마. 모든 개인 데이터는 user_id로 분리되어 있어 다중 사용자 배포에 그대로 쓸 수 있다.

CREATE TABLE users (
    id            INTEGER PRIMARY KEY,
    username      TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT,                 -- 단일 사용자 모드의 기본 사용자는 NULL
    feed_token    TEXT    UNIQUE,       -- 개인 ICS 구독 주소용 토큰
    created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE sessions (
    token_hash  TEXT    PRIMARY KEY,     -- 쿠키 토큰의 SHA-256 (원문은 저장하지 않음)
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    expires_at  TEXT    NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE settings (
    user_id  INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    data     TEXT    NOT NULL DEFAULT '{}'
);

CREATE TABLE calendars (
    id          INTEGER PRIMARY KEY,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name        TEXT    NOT NULL,
    color       TEXT    NOT NULL,
    visible     INTEGER NOT NULL DEFAULT 1,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX calendars_user ON calendars(user_id);

CREATE TABLE events (
    id            INTEGER PRIMARY KEY,
    user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    calendar_id   INTEGER NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
    series_id     INTEGER REFERENCES events(id) ON DELETE CASCADE,  -- 반복 일정의 개별 수정본이면 원본 id
    original_date TEXT,                                             -- 개별 수정본이 대체한 원래 날짜
    title         TEXT    NOT NULL,
    notes         TEXT    NOT NULL DEFAULT '',
    location      TEXT    NOT NULL DEFAULT '',
    url           TEXT    NOT NULL DEFAULT '',
    all_day       INTEGER NOT NULL DEFAULT 0,
    start_at      TEXT    NOT NULL,   -- 종일: YYYY-MM-DD / 시간: YYYY-MM-DDTHH:MM
    end_at        TEXT    NOT NULL,   -- 종일: 마지막 날(포함) / 시간: 종료 시각
    color         TEXT,
    rrule         TEXT,               -- 반복 규칙 JSON
    exdates       TEXT    NOT NULL DEFAULT '[]',
    reminders     TEXT    NOT NULL DEFAULT '[]',
    first_date    TEXT    NOT NULL,   -- 조회 최적화: 첫날
    last_date     TEXT,               -- 조회 최적화: 마지막으로 걸치는 날 (끝없는 반복은 NULL)
    created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX events_range ON events(user_id, first_date, last_date);
CREATE INDEX events_series ON events(series_id);

CREATE TABLE todos (
    id           INTEGER PRIMARY KEY,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    calendar_id  INTEGER REFERENCES calendars(id) ON DELETE CASCADE,
    title        TEXT    NOT NULL,
    notes        TEXT    NOT NULL DEFAULT '',
    due_date     TEXT,
    due_time     TEXT,
    priority     INTEGER NOT NULL DEFAULT 0,   -- 0 없음, 1 낮음, 2 보통, 3 높음
    done         INTEGER NOT NULL DEFAULT 0,
    done_at      TEXT,
    rrule        TEXT,                         -- 반복 할 일: 완료하면 다음 날짜로 넘어감
    anchor_date  TEXT,                         -- 반복 기준일
    repeat_done  INTEGER NOT NULL DEFAULT 0,   -- 반복 중 완료한 횟수
    checklist    TEXT    NOT NULL DEFAULT '[]',
    created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX todos_user ON todos(user_id, done, due_date);
