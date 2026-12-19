-- 루틴: 매일·매주·매월 하는 일. 기간마다 한 줄씩 기록한다 (한 날 / 안 한 날 / 숫자 기록).
-- 초기화 시각이 지나면 그 기간은 마감되고, 기록이 없던 기간은 '안 한 날'(done = 0) 줄이 생긴다.

CREATE TABLE routines (
    id               INTEGER PRIMARY KEY,
    user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title            TEXT    NOT NULL,
    kind             TEXT    NOT NULL DEFAULT 'check',   -- check: 체크 / number: 숫자 기록
    unit             TEXT    NOT NULL DEFAULT '',        -- number: 단위 (km, 쪽 …)
    target           REAL,                               -- number: 목표 (있으면 목표 이상이어야 '한 날')
    period           TEXT    NOT NULL DEFAULT 'daily',   -- daily / weekly / monthly
    reset_time       TEXT    NOT NULL DEFAULT '00:00',   -- 초기화 시각 (사용자 현지 시각)
    reset_weekday    INTEGER NOT NULL DEFAULT 1,         -- weekly: 새 기간이 시작하는 요일 (0=일 … 6=토)
    reset_day        INTEGER NOT NULL DEFAULT 1,         -- monthly: 새 기간이 시작하는 날짜 (없는 날이면 그달 마지막 날)
    days             INTEGER NOT NULL DEFAULT 127,       -- daily: 하는 요일 (1=일, 2=월, 4=화 … 64=토의 합)
    color            TEXT    NOT NULL,
    show_in_calendar INTEGER NOT NULL DEFAULT 1,
    start_period     TEXT    NOT NULL,                   -- 기록을 시작한 기간 (그 전은 '안 한 날'로 치지 않음)
    closed_through   TEXT,                               -- 이 기간까지는 마감됨
    archived         INTEGER NOT NULL DEFAULT 0,
    sort_order       INTEGER NOT NULL DEFAULT 0,
    created_at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX routines_user ON routines(user_id, archived, sort_order);

CREATE TABLE routine_logs (
    routine_id  INTEGER NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
    period      TEXT    NOT NULL,    -- 기간의 첫날 (YYYY-MM-DD)
    done        INTEGER NOT NULL DEFAULT 0,
    value       REAL,                -- number 루틴의 기록값
    checked_at  TEXT,                -- 체크하거나 값을 적은 현지 시각 (YYYY-MM-DDTHH:MM)
    updated_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    PRIMARY KEY (routine_id, period)
) WITHOUT ROWID;
