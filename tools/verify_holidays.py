#!/usr/bin/env python3
"""
Haru 공휴일 엔진 교차 검증.

Rust 엔진 결과(`haru dump-holidays`)를 python-holidays(한국·일본)와 jpholiday(일본)와 비교한다.
사용법:
    pip install holidays jpholiday
    cargo build && python3 tools/verify_holidays.py [시작연도] [끝연도]
"""
import collections
import datetime as dt
import os
import subprocess
import sys

import holidays
import jpholiday

ROOT = os.path.join(os.path.dirname(__file__), "..")
first = int(sys.argv[1]) if len(sys.argv) > 1 else 1949
last = int(sys.argv[2]) if len(sys.argv) > 2 else 2100

binary = os.path.join(ROOT, "target", "debug", "haru")
out = subprocess.run([binary, "dump-holidays", str(first), str(last)], capture_output=True, text=True, check=True).stdout
ours = collections.defaultdict(lambda: collections.defaultdict(set))
for line in out.splitlines():
    date, country, kind, name, local = line.split(",", 4)
    d = dt.date.fromisoformat(date)
    ours[country][d.year].add(d)

problems = 0


def report(label, year, extra, missing, names_ours=None, names_ref=None):
    global problems
    if extra or missing:
        problems += 1
        print(f"[{label}] {year}: Haru에만 {sorted(map(str, extra))} / 참조에만 {sorted(map(str, missing))}")


for year in range(first, last + 1):
    kr_ref = set(holidays.KR(years=year).keys())
    report("KR vs python-holidays", year, ours["kr"][year] - kr_ref, kr_ref - ours["kr"][year])
    if year <= 2099:
        jp_ref = set(holidays.JP(years=year).keys())
        report("JP vs python-holidays", year, ours["jp"][year] - jp_ref, jp_ref - ours["jp"][year])
    if 1955 <= year <= 2099:
        jp2 = {d for d, _ in jpholiday.year_holidays(year)}
        report("JP vs jpholiday", year, ours["jp"][year] - jp2, jp2 - ours["jp"][year])

print(f"검증 범위 {first}~{last}: 차이 있는 연도 {problems}건")
