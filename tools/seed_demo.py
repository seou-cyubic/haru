#!/usr/bin/env python3
"""
데모 데이터 넣기 (화면 확인용). 빈 데이터베이스로 띄운 서버에 실행하세요.

    HARU_URL=http://127.0.0.1:3000 python3 tools/seed_demo.py
"""
import datetime as dt
import json
import os
import urllib.request

BASE = os.environ.get("HARU_URL", "http://127.0.0.1:3000").rstrip("/")


def call(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method,
                                 headers={"X-Haru": "1", "Content-Type": "application/json"})
    with urllib.request.urlopen(req) as r:
        return json.loads(r.read().decode() or "null")


today = dt.date.today()
y, m = today.year, today.month


def d(day, month=m, year=y):
    return dt.date(year, month, day).isoformat()


cals = call("GET", "/api/calendars")
personal, work = cals[0]["id"], cals[1]["id"]
exercise = call("POST", "/api/calendars", {"name": "운동", "color": "#F5A524"})["id"]

events = [
    {"title": "주간 회의", "start": f"{d(1)}T10:00", "end": f"{d(1)}T11:00", "calendar_id": work,
     "rrule": {"freq": "weekly", "weekdays": [1], "skip_holidays": ["kr"]}, "location": "3층 회의실", "reminders": [10]},
    {"title": "도쿄 출장", "all_day": True, "start": d(9), "end": d(11), "calendar_id": work, "location": "도쿄 시나가와"},
    {"title": "치과 정기검진", "start": f"{d(15)}T15:00", "end": f"{d(15)}T16:00", "calendar_id": personal},
    {"title": "송년회", "start": f"{d(23)}T19:00", "end": f"{d(23)}T22:00", "calendar_id": personal, "location": "을지로",
     "notes": "회비 3만 원"},
    {"title": "헬스", "start": f"{d(1)}T07:00", "end": f"{d(1)}T08:00", "calendar_id": exercise,
     "rrule": {"freq": "weekly", "weekdays": [2, 4]}},
    {"title": "일본어 수업", "start": f"{d(2)}T20:00", "end": f"{d(2)}T21:00", "calendar_id": personal,
     "rrule": {"freq": "weekly", "weekdays": [3], "skip_holidays": ["kr"]}},
    {"title": "엄마 생신", "all_day": True, "start": d(28), "end": d(28), "calendar_id": personal,
     "rrule": {"freq": "lunar_yearly"}, "reminders": [1440]},
    {"title": "월말 정산", "all_day": True, "start": d(25), "end": d(25), "calendar_id": work,
     "rrule": {"freq": "monthly", "monthly": "last_weekday"}},
    {"title": "프로젝트 마감", "all_day": True, "start": d(30), "end": d(30), "calendar_id": work, "color": "#E5484D"},
    {"title": "디자인 리뷰", "start": f"{d(17)}T14:00", "end": f"{d(17)}T15:30", "calendar_id": work},
    {"title": "1:1 미팅", "start": f"{d(17)}T14:30", "end": f"{d(17)}T15:00", "calendar_id": work},
    {"title": "연말 휴가", "all_day": True, "start": d(31), "end": (dt.date(y, m, 31) + dt.timedelta(days=3)).isoformat(),
     "calendar_id": personal},
]
for e in events:
    call("POST", "/api/events", e)

todos = [
    {"title": "보고서 초안 작성", "due_date": today.isoformat(), "due_time": "18:00", "priority": 3, "calendar_id": work,
     "checklist": [{"text": "자료 조사", "done": True}, {"text": "초안"}, {"text": "검토 요청"}]},
    {"title": "항공권 예약", "due_date": (today + dt.timedelta(days=2)).isoformat(), "priority": 2, "calendar_id": personal},
    {"title": "분리수거", "due_date": (today + dt.timedelta(days=(7 - today.weekday()) % 7 or 7)).isoformat(),
     "rrule": {"freq": "weekly", "weekdays": [1]}},
    {"title": "책 반납", "due_date": (today - dt.timedelta(days=2)).isoformat()},
    {"title": "연말정산 서류 준비", "due_date": dt.date(y + 1 if m == 12 else y, 1 if m == 12 else m + 1, 10).isoformat(),
     "calendar_id": work},
    {"title": "선물 고르기"},
]
for t in todos:
    call("POST", "/api/todos", t)
print(f"일정 {len(events)}개, 할 일 {len(todos)}개를 넣었습니다.")
