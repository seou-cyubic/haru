#!/usr/bin/env python3
"""루틴 API 시나리오 점검: 초기화 시각, 마감(안 한 날), 나중에 고치기, 숫자 기록, 보관, 백업.

새 데이터베이스로 띄운 서버에 대해 실행한다 (시각은 now 매개변수로 흉내 낸다):
  HARU_DATABASE=/tmp/rt.db HARU_BIND=127.0.0.1:3920 cargo run &
  HARU_URL=http://127.0.0.1:3920 python3 tools/routine_test.py
"""

import json
import os
import sys
import urllib.error
import urllib.request

BASE = os.environ.get("HARU_URL", "http://127.0.0.1:3920")
checks = 0


def call(method, path, body=None, expect=200):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(BASE + path, data=data, method=method)
    req.add_header("X-Haru", "1")
    if data is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req) as r:
            status, text = r.status, r.read().decode()
    except urllib.error.HTTPError as e:
        status, text = e.code, e.read().decode()
    if status != expect:
        sys.exit(f"✗ {method} {path} → {status} (기대 {expect}): {text}")
    return json.loads(text) if text else None


def ok(cond, msg):
    global checks
    checks += 1
    if not cond:
        sys.exit(f"✗ {msg}")
    print(f"✓ {msg}")


def routines(now, date=None):
    q = f"/api/routines?now={now}" + (f"&date={date}" if date else "")
    return {r["title"]: r for r in call("GET", q)["routines"]}


def put(rid, period, now, **body):
    return call("PUT", f"/api/routines/{rid}/records/{period}", {"now": now, **body})["routine"]


def records(frm, to, now):
    return call("GET", f"/api/routines/records?from={frm}&to={to}&now={now}")


# ── 만들기 (2026-12-14 월요일 오전 10시) ──
T0 = "2026-12-14T10:00"
mk = lambda **b: call("POST", "/api/routines", {"now": T0, **b})["routine"]
water = mk(title="물 2L", period="daily", reset_time="04:00")
run = mk(title="달리기", kind="number", unit="km", target=3, period="daily", reset_time="04:00")
clean = mk(title="대청소", period="weekly", reset_weekday=1, reset_time="04:00")
budget = mk(title="가계부 정리", period="monthly", reset_day=1)
gym = mk(title="헬스", period="daily", days=0b0101010)  # 월·수·금
ok(water["current"]["period"] == "2026-12-14" and water["current"]["status"] == "open", "매일 루틴: 지금 기간 12-14, 아직 안 함")
ok(clean["current"]["period"] == "2026-12-14" and clean["current"]["last_day"] == "2026-12-20", "매주 루틴: 12-14~12-20")
ok(budget["current"]["period"] == "2026-12-01" and budget["current"]["last_day"] == "2026-12-31", "매월 루틴: 12-01~12-31")
ok(run["totals"] == {"week": 0, "month": 0, "year": 0}, "숫자 루틴 합계 0")
call("POST", "/api/routines", {"now": T0, "title": ""}, expect=400)
call("POST", "/api/routines", {"now": T0, "title": "x", "period": "daily", "days": 0}, expect=400)
ok(True, "빈 이름·요일 없는 매일 루틴은 거부")

# ── 체크하고, 초기화 시각 전후 ──
put(water["id"], "2026-12-14", "2026-12-14T22:00", done=True)
r = routines("2026-12-15T02:00")
ok(r["물 2L"]["current"]["period"] == "2026-12-14" and r["물 2L"]["current"]["status"] == "done", "새벽 2시(초기화 전): 아직 12-14 기간, 체크 유지")
r = routines("2026-12-15T04:30")
ok(r["물 2L"]["current"]["period"] == "2026-12-15" and r["물 2L"]["current"]["status"] == "open", "오전 4시 30분: 새 기간, 체크가 풀림")
ok(r["물 2L"]["streak"] == 1, "연속 1일")

# 숫자 기록
put(run["id"], "2026-12-14", "2026-12-14T20:00", value=5.2)
put(run["id"], "2026-12-15", "2026-12-15T20:00", value=2.0)
put(run["id"], "2026-12-16", "2026-12-16T20:00", value=2.5)
# 12-15 물은 체크하지 않고 12-16 오전으로
r = routines("2026-12-16T05:00", date="2026-12-15")
ok(r["물 2L"]["slot"]["status"] == "missed", "체크하지 않은 12-15는 '안 한 날'로 마감")
ok(r["달리기"]["slot"]["status"] == "missed" and r["달리기"]["slot"]["value"] == 2.0, "목표(3km)에 못 미친 2km는 안 한 날, 값은 남음")
ok(abs(r["달리기"]["totals"]["week"] - 9.7) < 1e-9, "이번 주 합계 9.7km (5.2 + 2 + 오늘 2.5)")
ok(r["헬스"]["slot"]["status"] == "none", "헬스(월·수·금)는 화요일을 안 한 날로 치지 않음")

# ── 나중에 고치기 ──
w = put(water["id"], "2026-12-15", "2026-12-16T05:00", done=True)
ok(w["streak"] == 2, "12-15를 한 날로 고치면 연속 2일")
r = routines("2026-12-16T05:00", date="2026-12-15")
ok(r["물 2L"]["slot"]["status"] == "done", "고친 기록이 반영됨")
put(water["id"], "2026-12-15", "2026-12-16T05:00", done=False)
r = routines("2026-12-16T05:00", date="2026-12-15")
ok(r["물 2L"]["slot"]["status"] == "missed", "다시 안 한 날로 되돌림 (기록은 안 한 날로 남음)")
put(run["id"], "2026-12-15", "2026-12-16T05:00", value=3.5)
r = routines("2026-12-16T05:00", date="2026-12-15")
ok(r["달리기"]["slot"]["status"] == "done" and abs(r["달리기"]["totals"]["week"] - 11.2) < 1e-9, "숫자 고치기: 2km → 3.5km면 한 날, 합계 11.2")
call("PUT", f"/api/routines/{water['id']}/records/2026-12-17", {"now": "2026-12-16T05:00", "done": True}, expect=400)
ok(True, "아직 오지 않은 기간은 기록할 수 없음")
call("PUT", f"/api/routines/{clean['id']}/records/2026-12-16", {"now": "2026-12-16T05:00", "done": True}, expect=400)
ok(True, "기간 첫날이 아닌 날짜는 거부")

# 쉬는 요일에 한 것 (추가 기록)
put(gym["id"], "2026-12-15", "2026-12-16T05:00", done=True)
r = routines("2026-12-16T05:00", date="2026-12-15")
ok(r["헬스"]["slot"]["status"] == "done", "쉬는 요일에 한 것도 기록됨")
put(gym["id"], "2026-12-15", "2026-12-16T05:00", done=False)
r = routines("2026-12-16T05:00", date="2026-12-15")
ok(r["헬스"]["slot"]["status"] == "none", "쉬는 요일 체크를 풀면 기록 없음으로")

# ── 매주: 수요일에 체크 → 그 주는 한 날, 다음 주는 안 함 ──
put(clean["id"], "2026-12-14", "2026-12-16T19:00", done=True)
recs = records("2026-12-01", "2027-01-03", "2026-12-28T05:00")
mine = [x for x in recs if x["routine_id"] == clean["id"]]
ok({(x["date"], x["status"]) for x in mine} == {("2026-12-16", "done"), ("2026-12-27", "missed")},
   "매주: 한 주는 체크한 날(12-16)에, 안 한 주는 마지막 날(12-27)에 기록")
water_recs = {x["date"]: x["status"] for x in recs if x["routine_id"] == water["id"]}
ok(water_recs.get("2026-12-14") == "done" and water_recs.get("2026-12-15") == "missed" and water_recs.get("2026-12-27") == "missed",
   "매일: 한 날·안 한 날이 캘린더 기록에 나옴")
gym_days = sorted(x["date"] for x in recs if x["routine_id"] == gym["id"])
ok(all(d in ("2026-12-14", "2026-12-16", "2026-12-18", "2026-12-21", "2026-12-23", "2026-12-25") for d in gym_days) and len(gym_days) == 6,
   "헬스: 월·수·금만 안 한 날로 마감 (12-14~12-25)")
ok(not any(x["date"] > "2026-12-28" for x in recs), "지금 기간(체크 전)과 앞날은 기록에 없음")

# 매월
r = routines("2027-01-01T00:30")
ok(r["가계부 정리"]["current"]["period"] == "2027-01-01", "매월 1일 0시에 새 기간")
recs = records("2026-12-01", "2027-01-31", "2027-01-01T00:30")
ok(any(x["routine_id"] == budget["id"] and x["date"] == "2026-12-31" and x["status"] == "missed" for x in recs), "12월에 안 한 가계부는 12-31에 안 한 날")

# ── 기록 화면 (기간별) ──
h = call("GET", f"/api/routines/{water['id']}/periods?from=2026-12-01&to=2026-12-31&now=2026-12-20T12:00")
st = {p["period"]: p["status"] for p in h["periods"]}
ok(st["2026-12-13"] == "none" and st["2026-12-14"] == "done" and st["2026-12-19"] == "missed" and st["2026-12-20"] == "open" and st["2026-12-21"] == "future",
   "기록 화면: 시작 전·한 날·안 한 날·진행 중·앞날 구분")
ok(h["stats"]["done"] == 1 and h["stats"]["tracked"] == 6, "통계: 6일 중 1일")

# ── 보관하고 되돌리기: 그 사이는 안 한 날로 치지 않음 ──
call("POST", f"/api/routines/{water['id']}/archive", {"archived": True, "now": "2027-01-02T12:00"})
r = routines("2027-01-09T12:00")
ok(r["물 2L"]["archived"], "보관됨")
call("POST", f"/api/routines/{water['id']}/archive", {"archived": False, "now": "2027-01-09T12:00"})
h = call("GET", f"/api/routines/{water['id']}/periods?from=2027-01-01&to=2027-01-12&now=2027-01-11T12:00")
st = {p["period"]: p["status"] for p in h["periods"]}
ok(st["2027-01-01"] == "missed" and st["2027-01-05"] == "none" and st["2027-01-10"] == "missed" and st["2027-01-11"] == "open",
   "보관 전은 안 한 날, 보관한 동안(1/2~1/8)은 기록 없음, 되돌린 뒤 다시 마감")

# ── 설정 바꾸기 ──
call("PUT", f"/api/routines/{clean['id']}", {"now": "2027-01-11T12:00", "title": "대청소", "period": "daily"}, expect=400)
ok(True, "기록이 있으면 주기는 못 바꿈")
r = routines("2027-01-11T12:00", date="2026-12-16")
ok(r["달리기"]["slot"]["status"] == "missed", "2.5km는 목표 3km 미만 → 안 한 날")
call("PUT", f"/api/routines/{run['id']}", {"now": "2027-01-11T12:00", "title": "달리기", "kind": "number", "unit": "km", "target": 2, "period": "daily", "reset_time": "04:00"})
r = routines("2027-01-11T12:00", date="2026-12-16")
ok(r["달리기"]["slot"]["status"] == "done", "목표를 2km로 낮추면 지난 기록도 새 목표로 판단")

# ── 백업 → 복원 ──
backup = call("GET", "/api/backup")
ok(backup["version"] >= 2 and len(backup["routines"]) == 5, "백업에 루틴 5개 포함")
n_logs = sum(len(x["logs"]) for x in backup["routines"])
res = call("POST", "/api/restore", backup)
ok(res["routines"] == 5, "복원: 루틴 5개")
backup2 = call("GET", "/api/backup")
ok(sum(len(x["logs"]) for x in backup2["routines"]) == n_logs, f"복원 뒤 기록 {n_logs}개 그대로")
old = dict(backup)
old.pop("routines")
old["version"] = 1
res = call("POST", "/api/restore", old)
ok(res["routines"] is None and len(call("GET", "/api/backup")["routines"]) == 5, "루틴이 없는 옛 백업을 복원해도 루틴은 그대로")

# ── 지우기 ──
call("DELETE", f"/api/routines/{routines('2027-01-11T12:00')['헬스']['id']}")
ok("헬스" not in routines("2027-01-11T12:00"), "삭제")

print(f"\n모두 통과: {checks}개 확인")
