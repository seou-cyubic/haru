-- 메모: 날짜·일정과 상관없이 늘 보는 글.
-- 어느 메모를 바탕화면에 붙였는지와 그 위치는 기기마다 다르므로 데스크톱 앱(desktop.json)에 둔다.
CREATE TABLE memos (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,      -- 지운 메모 번호를 다시 쓰지 않는다 (바탕화면 메모가 번호로 기억하므로)
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body        TEXT    NOT NULL DEFAULT '',
    color       TEXT    NOT NULL DEFAULT 'yellow',   -- yellow green blue pink purple gray
    sort_order  INTEGER NOT NULL DEFAULT 0,           -- 작을수록 위 (새 메모는 맨 위)
    created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX memos_user ON memos(user_id, sort_order);
