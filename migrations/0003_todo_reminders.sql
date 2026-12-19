-- 마감 알림: 시각이 있는 할 일(마감)을 몇 분 전에 알릴지 (JSON 배열, 0 = 마감 시각).
-- 예전 할 일은 지금처럼 마감 시각에 한 번 알린다.
ALTER TABLE todos ADD COLUMN reminders TEXT NOT NULL DEFAULT '[0]';
