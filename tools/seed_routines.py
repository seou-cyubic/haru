#!/usr/bin/env python3
"""루틴 예시 데이터: 몇 주치 기록이 있는 루틴 몇 개 (스크린샷·시험용).
HARU_URL=http://127.0.0.1:3000 python3 tools/seed_routines.py"""

import datetime as dt
import json
import os
import random
import urllib.request

BASE = os.environ.get("HARU_URL", "http://127.0.0.1:3000")
random.seed(7)


def call(method, path, body=None):
    req = urllib.request.Request(BASE + path, data=None if body is None else json.dumps(body).encode(), method=method)
    req.add_header("X-Haru", "1")
    req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req) as r:
        return json.loads(r.read().decode() or "null")


today = dt.date.fromisoformat(os.environ.get("HARU_TODAY", dt.date.today().isoformat()))
start = today - dt.timedelta(days=30)
t0 = f"{start}T09:00"
mk = lambda **b: call("POST", "/api/routines", {"now": t0, **b})["routine"]
water = mk(title="물 2L 마시기", period="daily", reset_time="04:00", color="#0EA5E9")
run = mk(title="달리기", kind="number", unit="km", target=3, period="daily", days=0b1101010, color="#F97316")
words = mk(title="영어 단어 30개", period="daily", days=62, color="#8B5CF6")
read = mk(title="독서", kind="number", unit="쪽", period="daily", color="#10B981")
clean = mk(title="대청소", period="weekly", reset_weekday=1, color="#14B8A6")
budget = mk(title="가계부 정리", period="monthly", reset_day=1, color="#D6409F")

d = start
while d < today:
    now = f"{d}T21:30"
    wd = (d.weekday() + 1) % 7  # 0=일
    if random.random() < 0.8:
        call("PUT", f"/api/routines/{water['id']}/records/{d}", {"now": now, "done": True})
    if wd in (1, 3, 5, 6) and random.random() < 0.85:
        call("PUT", f"/api/routines/{run['id']}/records/{d}", {"now": now, "value": round(random.uniform(1.5, 7.5), 1)})
    if 1 <= wd <= 5 and random.random() < 0.7:
        call("PUT", f"/api/routines/{words['id']}/records/{d}", {"now": now, "done": True})
    if random.random() < 0.75:
        call("PUT", f"/api/routines/{read['id']}/records/{d}", {"now": now, "value": random.randint(8, 60)})
    if wd == 6 and random.random() < 0.7:  # 토요일에 대청소
        monday = d - dt.timedelta(days=5)
        if monday >= start - dt.timedelta(days=6):
            try:
                call("PUT", f"/api/routines/{clean['id']}/records/{monday}", {"now": now, "done": True})
            except Exception:
                pass
    d += dt.timedelta(days=1)
# 오늘: 일부만 체크
now = dt.datetime.now().strftime("%Y-%m-%dT%H:%M") if "HARU_TODAY" not in os.environ else f"{today}T15:00"
call("PUT", f"/api/routines/{water['id']}/records/{today}", {"now": now, "done": True})
call("PUT", f"/api/routines/{read['id']}/records/{today}", {"now": now, "value": 24})
print("루틴 6개와 30일치 기록을 만들었습니다")
