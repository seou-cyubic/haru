#!/usr/bin/env python3
"""
Haru API 통합 테스트 (서버를 띄운 뒤 실행)

    HARU_URL=http://127.0.0.1:3000 python3 tools/smoke_test.py
    HARU_URL=http://127.0.0.1:3000 python3 tools/smoke_test.py --multi   # HARU_AUTH=multi 서버용
"""
import http.cookiejar
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

BASE = os.environ.get("HARU_URL", "http://127.0.0.1:3000").rstrip("/")
MULTI = "--multi" in sys.argv


class Client:
    def __init__(self):
        self.jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))

    def req(self, method, path, body=None, raw=None, csrf=True, expect=200):
        data = None
        headers = {}
        if body is not None:
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        if raw is not None:
            data = raw.encode()
            headers["Content-Type"] = "text/calendar"
        if csrf:
            headers["X-Haru"] = "1"
        r = urllib.request.Request(BASE + urllib.parse.quote(path, safe="/?&=%:,"), data=data, method=method, headers=headers)
        try:
            with self.opener.open(r) as resp:
                status, text = resp.status, resp.read().decode()
        except urllib.error.HTTPError as e:
            status, text = e.code, e.read().decode()
        assert status == expect, f"{method} {path} → {status} (기대 {expect}): {text[:300]}"
        try:
            return json.loads(text)
        except json.JSONDecodeError:
            return text


passed = 0


def ok(cond, msg):
    global passed
    assert cond, msg
    passed += 1
    print(f"  ✓ {msg}")


def occ_dates(events, title):
    return [e["start"][:10] for e in events if e["title"] == title]


def main():
    c = Client()
    print("기본")
    ok(c.req("GET", "/api/health")["ok"], "health")
    me = c.req("GET", "/api/auth/me")
    if MULTI:
        ok(me["mode"] == "multi" and me["user"] is None, "다중 모드: 로그인 전")
        c.req("GET", "/api/events?from=2026-12-01&to=2026-12-31", expect=401)
        c.req("POST", "/api/auth/signup", {"username": "alice", "password": "short"}, expect=400)
        c.req("POST", "/api/auth/signup", {"username": "alice", "password": "correct horse"})
        ok(c.req("GET", "/api/auth/me")["user"]["username"] == "alice", "회원가입 후 로그인 상태")
        c.req("POST", "/api/auth/signup", {"username": "ALICE", "password": "correct horse"}, expect=409)
        ok(True, "중복 아이디 거부(대소문자 무시)")
    else:
        ok(me["mode"] == "single" and me["user"]["username"], "단일 사용자 모드")

    c.req("POST", "/api/events", {"title": "x", "start": "2026-12-01", "end": "2026-12-01", "all_day": True}, csrf=False, expect=403)
    ok(True, "X-Haru 헤더 없는 변경 요청 차단(CSRF)")

    print("공휴일")
    days = c.req("GET", "/api/days?from=2027-01-01&to=2027-12-31")
    kr_sub = [h["date"] for h in days["holidays"] if h["country"] == "kr" and h["kind"] == "substitute"]
    ok(kr_sub == ["2027-02-09", "2027-05-03", "2027-07-19", "2027-08-16", "2027-10-04", "2027-10-11", "2027-12-27"], "2027 한국 대체공휴일 7일")
    ok(len(days["lunar"]) == 365, "음력 365일")
    ok(any(t["name"] == "동지" for t in days["terms"]), "24절기")
    y = c.req("GET", "/api/holidays?year=2026")
    ok(any(h["local_name"] == "国民の休日" and h["date"] == "2026-09-22" for h in y["holidays"]), "2026 일본 국민의 휴일(실버위크)")
    ics = c.req("GET", "/ical/holidays.ics?country=kr,jp&from=2026&to=2026")
    ok("BEGIN:VCALENDAR" in ics and "노동절" in ics and "春分" not in ics and "춘분의 날" in ics, "공휴일 ICS 구독")

    print("설정")
    s = c.req("PUT", "/api/settings", {"kr_color": "#ff0000", "jp_color": "#00AA00", "both_color": "#123456", "week_start": 1})
    ok(s["kr_color"] == "#FF0000" and s["week_start"] == 1, "공휴일 색 변경")
    c.req("PUT", "/api/settings", {"kr_color": "red"}, expect=400)
    ok(True, "잘못된 색 거부")
    feed = c.req("GET", "/api/settings/feed")["path"]
    ok(feed.startswith("/ical/") and feed.endswith(".ics"), "개인 구독 주소")

    print("캘린더")
    cals = c.req("GET", "/api/calendars")
    ok(len(cals) >= 2, "기본 캘린더")
    work = c.req("POST", "/api/calendars", {"name": "운동", "color": "#F59E0B"})
    work = c.req("PUT", f"/api/calendars/{work['id']}", {"name": "운동 🏃", "color": "#F59E0B", "visible": False})
    ok(work["visible"] is False and work["name"] == "운동 🏃", "캘린더 수정")
    cal_id = cals[0]["id"]

    print("일정")
    e1 = c.req("POST", "/api/events", {"title": "점심 약속", "start": "2026-12-21T12:00", "end": "2026-12-21T13:30",
                                        "location": "강남역", "calendar_id": cal_id, "reminders": [10, 60, 10]})
    ok(e1["reminders"] == [10, 60], "시간 일정 생성 + 알림 정리")
    c.req("POST", "/api/events", {"title": "여행", "all_day": True, "start": "2026-12-30", "end": "2027-01-02"})
    c.req("POST", "/api/events", {"title": "역순", "start": "2026-12-21T12:00", "end": "2026-12-21T11:00"}, expect=400)
    ok(True, "종료가 시작보다 빠르면 거부")
    weekly = c.req("POST", "/api/events", {"title": "주간회의", "start": "2026-12-07T10:00", "end": "2026-12-07T11:00",
                                            "rrule": {"freq": "weekly", "weekdays": [1, 3], "count": 8}})
    ok(weekly["repeat_text"] == "매주 월, 수요일, 8회", f"반복 설명: {weekly['repeat_text']}")
    c.req("POST", "/api/events", {"title": "월말정산", "all_day": True, "start": "2026-12-25", "end": "2026-12-25",
                                  "rrule": {"freq": "monthly", "monthly": "last_weekday"}})
    lunar = c.req("POST", "/api/events", {"title": "엄마 생신(음력)", "all_day": True, "start": "2026-12-19", "end": "2026-12-19",
                                           "rrule": {"freq": "lunar_yearly"}})
    ok(lunar["repeat_text"] == "매년 음력 11월 11일", "음력 반복")
    c.req("POST", "/api/events", {"title": "출근", "start": "2026-12-23T09:00", "end": "2026-12-23T18:00",
                                  "rrule": {"freq": "daily", "until": "2026-12-28", "skip_holidays": ["kr"]}})

    ev = c.req("GET", "/api/events?from=2026-11-29&to=2027-01-09")
    ok(occ_dates(ev, "주간회의") == ["2026-12-07", "2026-12-09", "2026-12-14", "2026-12-16", "2026-12-21", "2026-12-23", "2026-12-28", "2026-12-30"], "주간 반복 전개(8회)")
    ok(occ_dates(ev, "월말정산") == ["2026-12-25"], "매월 마지막 금요일")
    ok(occ_dates(ev, "출근") == ["2026-12-23", "2026-12-24", "2026-12-26", "2026-12-27", "2026-12-28"], "공휴일(성탄절) 건너뛰기")
    ok(occ_dates(ev, "여행") == ["2026-12-30"], "여러 날 일정")
    ev2027 = c.req("GET", "/api/events?from=2027-01-01&to=2027-12-31")
    ok(occ_dates(ev2027, "엄마 생신(음력)") == ["2027-12-08"], "음력 생일 2027 (음 11/11 = 12/8)")
    ok(occ_dates(ev2027, "여행") == ["2026-12-30"], "연도를 걸친 일정이 다음 해 조회에도 포함")

    # 이 일정만 수정 (12/14 → 시간 변경)
    body = {"title": "주간회의 (연기)", "start": "2026-12-14T15:00", "end": "2026-12-14T16:00"}
    r = c.req("PUT", f"/api/events/{weekly['id']}?scope=this&occurrence=2026-12-14", body)
    ev = c.req("GET", "/api/events?from=2026-12-01&to=2026-12-31")
    moved = [e for e in ev if e["title"] == "주간회의 (연기)"]
    ok(len(moved) == 1 and moved[0]["start"] == "2026-12-14T15:00" and moved[0]["is_override"], "이 일정만 수정")
    ok("2026-12-14" not in occ_dates(ev, "주간회의"), "원래 발생 제외")
    override_id = r["id"]

    # 이 일정만 삭제 (12/16)
    c.req("DELETE", f"/api/events/{weekly['id']}?scope=this&occurrence=2026-12-16")
    ev = c.req("GET", "/api/events?from=2026-12-01&to=2026-12-31")
    ok("2026-12-16" not in occ_dates(ev, "주간회의"), "이 일정만 삭제")

    # 이후 일정 수정 (12/23부터 제목 변경) → 남은 횟수 유지
    body = {"title": "주간회의 v2", "start": "2026-12-23T10:00", "end": "2026-12-23T11:00",
            "rrule": {"freq": "weekly", "weekdays": [1, 3], "count": 8}}
    c.req("PUT", f"/api/events/{weekly['id']}?scope=following&occurrence=2026-12-23", body)
    ev = c.req("GET", "/api/events?from=2026-12-01&to=2027-01-31")
    ok(occ_dates(ev, "주간회의") == ["2026-12-07", "2026-12-09", "2026-12-21"], "이후 수정: 기존 반복은 이전까지")
    ok(occ_dates(ev, "주간회의 v2") == ["2026-12-23", "2026-12-28", "2026-12-30"], "이후 수정: 남은 3회로 새 반복")

    # 전체 수정: 시간 변경 → 개별 수정본 초기화
    body = {"title": "주간회의", "start": "2026-12-09T09:30", "end": "2026-12-09T10:30",
            "rrule": {"freq": "weekly", "weekdays": [1, 3], "until": "2026-12-22"}}
    c.req("PUT", f"/api/events/{weekly['id']}?scope=all&occurrence=2026-12-09", body)
    ev = c.req("GET", "/api/events?from=2026-12-01&to=2026-12-31")
    starts = [e["start"] for e in ev if e["title"] == "주간회의"]
    ok(starts[0] == "2026-12-07T09:30" and len(starts) == 5, f"전체 수정: 시간 이동 {starts}")
    ok(not any(e["title"] == "주간회의 (연기)" for e in ev), "전체 수정 시 개별 수정본 정리")
    c.req("GET", f"/api/events/{override_id}", expect=404)

    # 드래그 이동(단일 일정)
    c.req("PUT", f"/api/events/{e1['id']}", {**{k: e1[k] for k in ("title", "location", "calendar_id", "reminders")},
                                              "start": "2026-12-22T12:00", "end": "2026-12-22T13:30"})
    ev = c.req("GET", "/api/events?from=2026-12-01&to=2026-12-31")
    ok(occ_dates(ev, "점심 약속") == ["2026-12-22"], "단일 일정 이동")

    print("할 일")
    t1 = c.req("POST", "/api/todos", {"title": "보고서 제출", "due_date": "2026-12-22", "due_time": "18:00", "priority": 3,
                                       "checklist": [{"text": "초안"}, {"text": "검토", "done": True}]})
    ok(t1["priority"] == 3 and len(t1["checklist"]) == 2, "할 일 생성 + 체크리스트")
    t2 = c.req("POST", "/api/todos", {"title": "분리수거", "due_date": "2026-12-21", "rrule": {"freq": "weekly", "weekdays": [1]}})
    r = c.req("POST", f"/api/todos/{t2['id']}/toggle")
    ok(r["advanced"] and r["todo"]["due_date"] == "2026-12-28" and not r["todo"]["done"], "반복 할 일 완료 → 다음 주로")
    r = c.req("POST", f"/api/todos/{t1['id']}/toggle")
    ok(r["todo"]["done"], "할 일 완료")
    opened = c.req("GET", "/api/todos")
    ok([t["title"] for t in opened] == ["분리수거"], "미완료 목록")
    ok(len(c.req("GET", "/api/todos?status=done")) == 1, "완료 목록")
    c.req("POST", "/api/todos", {"title": "날짜 없이 시간", "due_time": "10:00"}, expect=400)
    ok(True, "날짜 없는 시간 거부")
    ok(c.req("DELETE", "/api/todos/done")["deleted"] == 1, "완료 항목 정리")

    print("마감 (n시까지)")
    d1 = c.req("POST", "/api/todos", {"title": "장학금 신청", "due_date": "2026-12-24", "due_time": "23:59",
                                       "reminders": [60, 0, 60, -1, 99999]})
    ok(d1["reminders"] == [0, 60], "마감 알림: 중복·범위 밖을 빼고 저장")
    d2 = c.req("POST", "/api/todos", {"title": "그냥 할 일", "due_date": "2026-12-24"})
    ok(d2["reminders"] == [0], "알림을 정하지 않으면 마감 시각에 한 번")
    d1 = c.req("PUT", f"/api/todos/{d1['id']}", {"title": "장학금 신청서", "due_date": "2026-12-24", "due_time": "18:00"})
    ok(d1["reminders"] == [0, 60] and d1["due_time"] == "18:00", "고칠 때 알림을 보내지 않으면 그대로")
    d1 = c.req("PUT", f"/api/todos/{d1['id']}", {"title": "장학금 신청서", "due_date": "2026-12-24", "due_time": "18:00",
                                                  "reminders": [1440, 180]})
    ok(d1["reminders"] == [180, 1440], "알림 바꾸기")
    c.req("DELETE", f"/api/todos/{d2['id']}")
    ics = c.req("GET", "/api/export.ics")
    ok("TRIGGER;RELATED=END:-PT180M" in ics and "TRIGGER;RELATED=END:-PT1440M" in ics, "마감 알림을 ICS로")
    backup = c.req("GET", "/api/backup")
    ok(any(t["title"] == "장학금 신청서" and t["reminders"] == [180, 1440] for t in backup["todos"]), "마감 알림 백업")

    print("메모")
    m1 = c.req("POST", "/api/memos", {"body": "장보기\n우유, 계란\n"})
    ok(m1["color"] == "yellow" and m1["body"] == "장보기\n우유, 계란\n", "메모 만들기 (쓴 그대로, 기본 색)")
    m2 = c.req("POST", "/api/memos", {"body": "와이파이 비밀번호 적어 두기", "color": "blue"})
    ok([m["id"] for m in c.req("GET", "/api/memos")] == [m2["id"], m1["id"]], "새 메모가 맨 위")
    m1 = c.req("PUT", f"/api/memos/{m1['id']}", {"color": "green"})
    ok(m1["color"] == "green" and m1["body"].startswith("장보기"), "색만 바꾸면 글은 그대로")
    m1 = c.req("PUT", f"/api/memos/{m1['id']}", {"body": "장보기\r\n두부"})
    ok(m1["body"] == "장보기\n두부" and m1["color"] == "green", "글만 바꾸면 색은 그대로")
    c.req("PUT", f"/api/memos/{m1['id']}", {"color": "#ff0000"}, expect=400)
    c.req("POST", "/api/memos", {"body": "가" * 20001}, expect=400)
    ok(True, "잘못된 색·너무 긴 글 거부")
    c.req("POST", "/api/memos/order", {"ids": [m1["id"], m2["id"]]})
    ok([m["id"] for m in c.req("GET", "/api/memos")] == [m1["id"], m2["id"]], "순서 바꾸기")
    ok(c.req("GET", f"/api/memos/{m2['id']}")["body"].startswith("와이파이"), "메모 하나 읽기")
    res = c.req("GET", "/api/search?q=두부")
    ok([m["id"] for m in res["memos"]] == [m1["id"]], "메모 검색")
    backup = c.req("GET", "/api/backup")
    ok(backup["version"] >= 4 and [m["body"] for m in backup["memos"]] == ["장보기\n두부", "와이파이 비밀번호 적어 두기"], "메모 백업")
    c.req("DELETE", f"/api/memos/{m2['id']}")
    c.req("GET", f"/api/memos/{m2['id']}", expect=404)
    ok(True, "메모 삭제")
    r = c.req("POST", "/api/restore", backup)
    ok(r["memos"] == 2 and len(c.req("GET", "/api/memos")) == 2, "메모 복원")
    old = dict(backup)
    old.pop("memos")
    c.req("POST", "/api/restore", old)
    ok(len(c.req("GET", "/api/memos")) == 2, "메모 없는 옛 백업을 복원해도 메모는 그대로")

    print("검색·내보내기·백업")
    res = c.req("GET", "/api/search?q=회의&today=2026-12-19")
    ok(any(e["title"] == "주간회의" for e in res["events"]), "일정 검색")
    res = c.req("GET", "/api/search?q=%25")
    ok(res["events"] == [], "LIKE 특수문자 이스케이프")
    ics = c.req("GET", "/api/export.ics")
    ok("RRULE:FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20261222T145959Z" in ics and "RDATE;VALUE=DATE:" in ics and "BEGIN:VTODO" in ics, "ICS 내보내기")
    imported = c.req("POST", f"/api/import/ics?calendar_id={cal_id}", raw=ics)
    ok(imported["imported"] >= 5, f"ICS 다시 가져오기 {imported}")
    backup = c.req("GET", "/api/backup")
    n_events = len(backup["events"])
    restored = c.req("POST", "/api/restore", backup)
    ok(restored["events"] == n_events and restored["calendars"] == len(backup["calendars"]), "백업 → 복원")
    backup2 = c.req("GET", "/api/backup")
    strip = lambda b: [(e["title"], e["start"], e["end"], json.dumps(e["rrule"], sort_keys=True), e["exdates"]) for e in b["events"]]
    ok(sorted(strip(backup)) == sorted(strip(backup2)), "복원 후 데이터 동일")
    ok(backup2["settings"]["kr_color"] == "#FF0000", "설정도 복원")

    if MULTI:
        print("다중 사용자")
        b = Client()
        b.req("POST", "/api/auth/signup", {"username": "bob", "password": "another pass"})
        ok(b.req("GET", "/api/events?from=2026-12-01&to=2026-12-31") == [], "다른 사용자 일정 격리")
        b.req("GET", f"/api/events/{e1['id']}", expect=404)
        ok(True, "다른 사용자 일정 접근 차단")
        c.req("POST", "/api/auth/logout")
        c.req("GET", "/api/events?from=2026-12-01&to=2026-12-31", expect=401)
        ok(True, "로그아웃")
        for _ in range(8):
            c.req("POST", "/api/auth/login", {"username": "alice", "password": "wrong password"}, expect=403)
        c.req("POST", "/api/auth/login", {"username": "alice", "password": "correct horse"}, expect=429)
        ok(True, "로그인 시도 제한")

    print(f"\n모두 통과: {passed}개 확인")


if __name__ == "__main__":
    main()
