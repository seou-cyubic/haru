#!/usr/bin/env python3
"""
Haru 천문 데이터 생성기

생성물: src/holidays/astro_data.rs
  * 한국 음력 테이블 (음력 1900년 ~ 2100년)
      - 음력 1900~2049년: 한국천문연구원(KASI) 데이터 (korean_lunar_calendar 패키지)
      - 음력 2050~2100년: 천문 계산(PyEphem, KST=UTC+9 기준, 1645년 이후 시헌력 치윤법)
      - 두 방식이 겹치는 구간에서 서로 일치하는지 검증한다.
  * 24절기 (1900~2100년, KST)  -> 일본 춘분의 날/추분의 날도 같은 UTC+9 기준이라 그대로 사용

사용법:
    pip install ephem korean-lunar-calendar
    python3 tools/gen_astro.py            # src/holidays/astro_data.rs 갱신
    python3 tools/gen_astro.py --check    # 검증만
"""
from __future__ import annotations

import datetime as dt
import math
import os
import sys

import ephem
from korean_lunar_calendar import KoreanLunarCalendar

UTC9 = 9 / 24.0
EPHEM_EPOCH = dt.date(1899, 12, 31)  # ephem.Date(0) == 1899/12/31 12:00 UT
FIRST_YEAR, LAST_YEAR = 1900, 2100
KASI_LAST_LUNAR_YEAR = 2049  # 패키지가 음력 2050년 11월 18일까지만 지원

TERM_NAMES = [  # 1월부터 순서대로 (태양 황경 285°, 300°, ...)
    "소한", "대한", "입춘", "우수", "경칩", "춘분", "청명", "곡우", "입하", "소만", "망종", "하지",
    "소서", "대서", "입추", "처서", "백로", "추분", "한로", "상강", "입동", "소설", "대설", "동지",
]


def local_date(d: float) -> tuple[dt.date, float]:
    """ephem 날짜 -> (UTC+9 날짜, 자정까지의 최소 거리[분])"""
    t = float(d) + 0.5 + UTC9
    day = math.floor(t)
    frac = t - day
    return EPHEM_EPOCH + dt.timedelta(days=day), min(frac, 1 - frac) * 1440


def true_obliquity(d: float) -> float:
    """참 황도경사 (평균 황도경사 + 장동, Meeus 22장 근사)"""
    jd = float(d) + 2415020.0
    T = (jd - 2451545.0) / 36525.0
    eps0 = (84381.448 - 46.8150 * T - 0.00059 * T**2 + 0.001813 * T**3) / 3600.0
    omega = math.radians(125.04452 - 1934.136261 * T)
    L = math.radians(280.4665 + 36000.7698 * T)
    Lp = math.radians(218.3165 + 481267.8813 * T)
    deps = (9.20 * math.cos(omega) + 0.57 * math.cos(2 * L) + 0.10 * math.cos(2 * Lp) - 0.09 * math.cos(2 * omega)) / 3600.0
    return math.radians(eps0 + deps)


_sun = ephem.Sun()


def sun_apparent_longitude(d: float) -> float:
    _sun.compute(ephem.Date(d))
    ra, dec = float(_sun.g_ra), float(_sun.g_dec)
    eps = true_obliquity(d)
    lon = math.atan2(math.sin(ra) * math.cos(eps) + math.tan(dec) * math.sin(eps), math.cos(ra))
    return lon % (2 * math.pi)


def solar_term_moment(target_deg: float, guess: float) -> float:
    """태양 겉보기 황경이 target_deg가 되는 순간 (ephem 날짜)"""
    target = math.radians(target_deg)

    def f(x):
        return (sun_apparent_longitude(x) - target + math.pi) % (2 * math.pi) - math.pi

    x0, x1 = guess, guess + 0.5
    f0, f1 = f(x0), f(x1)
    for _ in range(50):
        if f1 == f0:
            break
        x2 = x1 - f1 * (x1 - x0) / (f1 - f0)
        x0, f0, x1, f1 = x1, f1, x2, f(x2)
        if abs(x1 - x0) < 1e-6:  # ~0.1초
            break
    return x1


def compute_solar_terms() -> dict[int, list[tuple[dt.date, float]]]:
    """연도별 24절기 [(날짜, 자정거리분)] (소한부터)"""
    out: dict[int, list] = {}
    for year in range(FIRST_YEAR - 2, LAST_YEAR + 2):
        ve = float(ephem.next_vernal_equinox(f"{year}/1/1"))
        terms = []
        for i in range(24):
            deg = (285 + 15 * i) % 360
            # 춘분(0°)으로부터의 대략적인 경과일로 초기값 추정
            delta = ((deg - 0) % 360) / 360 * 365.2422
            if i < 5:  # 소한~경칩: 춘분 이전
                delta -= 365.2422
            moment = solar_term_moment(deg, ve + delta)
            date, edge = local_date(moment)
            assert date.year == year, (year, i, date)
            terms.append((date, edge, moment))
        out[year] = terms
    return out


def compute_new_moons(start: str, end: str) -> list[tuple[dt.date, float]]:
    res = []
    d = ephem.Date(start)
    end_d = ephem.Date(end)
    while d < end_d:
        d = ephem.next_new_moon(d)
        res.append(local_date(d))
    return res


def build_astro_lunar(terms) -> dict[int, dict]:
    """천문 계산으로 음력 연도 테이블 생성. 반환: {음력연도: {ny: 양력설날, leap: 윤달(0=없음), lens: [월 길이...]}}"""
    moons = compute_new_moons(f"{FIRST_YEAR - 2}/10/1", f"{LAST_YEAR + 2}/3/1")
    starts = [m[0] for m in moons]
    # 중기(中氣): 황경 0,30,...,330 -> 24절기 인덱스 홀수(대한, 우수, 춘분, ...)
    zhongqi = []
    for year in sorted(terms):
        for i, (date, _edge, _m) in enumerate(terms[year]):
            if i % 2 == 1:
                zhongqi.append((date, i))
    winter_solstices = {year: terms[year][23][0] for year in terms}

    def month_index_containing(date: dt.date) -> int:
        for k in range(len(starts) - 1):
            if starts[k] <= date < starts[k + 1]:
                return k
        raise ValueError(date)

    def has_zhongqi(k: int) -> bool:
        return any(starts[k] <= z < starts[k + 1] for z, _ in zhongqi)

    # 각 동지가 들어 있는 달 = 11월
    labels: dict[int, tuple[int, int, bool]] = {}  # 달 index -> (음력연도, 월, 윤달여부)
    for year in range(FIRST_YEAR - 2, LAST_YEAR + 1):
        a = month_index_containing(winter_solstices[year])
        b = month_index_containing(winter_solstices[year + 1])
        count = b - a
        assert count in (12, 13), (year, count)
        leap_done = count == 12
        num = 11
        lunar_year = year  # 11월, 12월은 같은 음력연도
        labels[a] = (lunar_year, 11, False)
        for k in range(a + 1, b):
            if not leap_done and not has_zhongqi(k):
                labels[k] = (lunar_year, num, True)
                leap_done = True
                continue
            num += 1
            if num == 13:
                num = 1
                lunar_year += 1
            labels[k] = (lunar_year, num, False)
    table: dict[int, dict] = {}
    for k, (ly, m, leap) in sorted(labels.items()):
        if not (FIRST_YEAR <= ly <= LAST_YEAR):
            continue
        length = (starts[k + 1] - starts[k]).days
        entry = table.setdefault(ly, {"ny": None, "leap": 0, "lens": [], "edges": []})
        if m == 1 and not leap:
            entry["ny"] = starts[k]
        if leap:
            entry["leap"] = m
        entry["lens"].append(length)
        entry["edges"].append(min(moons[k][1], moons[k + 1][1]))
    for ly, e in table.items():
        assert e["ny"] is not None and len(e["lens"]) == (13 if e["leap"] else 12), (ly, e)
    return table


def build_kasi_lunar() -> dict[int, dict]:
    table = {}
    for ly in range(FIRST_YEAR, KASI_LAST_LUNAR_YEAR + 1):
        c = KoreanLunarCalendar()
        assert c.setLunarDate(ly, 1, 1, False)
        ny = dt.date(c.solarYear, c.solarMonth, c.solarDay)
        leap = 0
        for m in range(1, 13):
            c2 = KoreanLunarCalendar()
            if c2.setLunarDate(ly, m, 1, True) and c2.isIntercalation:
                leap = m
        lens = []
        months = []
        for m in range(1, 13):
            months.append((m, False))
            if m == leap:
                months.append((m, True))
        for m, is_leap in months:
            c3 = KoreanLunarCalendar()
            n = 30 if c3.setLunarDate(ly, m, 30, is_leap) and c3.lunarDay == 30 else 29
            lens.append(n)
        table[ly] = {"ny": ny, "leap": leap, "lens": lens}
    return table


def main() -> int:
    check_only = "--check" in sys.argv
    print("24절기 계산 중...", file=sys.stderr)
    terms = compute_solar_terms()
    print("음력(천문 계산) 생성 중...", file=sys.stderr)
    astro = build_astro_lunar(terms)
    print("KASI 음력 데이터 읽는 중...", file=sys.stderr)
    kasi = build_kasi_lunar()

    mism = [ly for ly in kasi if (kasi[ly]["ny"], kasi[ly]["leap"], kasi[ly]["lens"]) != (astro[ly]["ny"], astro[ly]["leap"], astro[ly]["lens"])]
    print(f"KASI vs 천문계산 불일치 음력연도: {len(mism)}개 {mism[:40]}", file=sys.stderr)
    modern_mism = [y for y in mism if y >= 1962]
    assert not modern_mism, f"1962년 이후 불일치: {modern_mism}"

    # 음력 2050년: KASI 지원 범위(11월 18일까지)와 일치하는지 확인
    c = KoreanLunarCalendar()
    c.setSolarDate(2050, 12, 31)
    assert (c.lunarYear, c.lunarMonth, c.lunarDay) == (2050, 11, 18)
    e = astro[2050]
    d = e["ny"]
    seq = []
    for m in range(1, 13):
        seq.append((m, False))
        if e["leap"] == m:
            seq.append((m, True))
    for (m, is_leap), n in zip(seq, e["lens"]):
        if d > dt.date(2050, 12, 31):
            break
        c2 = KoreanLunarCalendar()
        c2.setSolarDate(d.year, d.month, d.day)
        assert (c2.lunarYear, c2.lunarMonth, c2.lunarDay, c2.isIntercalation) == (2050, m, 1, is_leap), (m, d)
        d += dt.timedelta(days=n)
    assert kasi[2049]["ny"] + dt.timedelta(days=sum(kasi[2049]["lens"])) == astro[2050]["ny"]

    final = {ly: (kasi[ly] if ly in kasi else astro[ly]) for ly in range(FIRST_YEAR, LAST_YEAR + 1)}
    for ly in range(FIRST_YEAR, LAST_YEAR):
        assert final[ly]["ny"] + dt.timedelta(days=sum(final[ly]["lens"])) == final[ly + 1]["ny"], ly

    # 계산 구간(2050~2100)에서 삭(朔)이 자정에 가까운 경우 보고
    close = [(ly, round(min(astro[ly]["edges"]), 1)) for ly in range(KASI_LAST_LUNAR_YEAR + 1, LAST_YEAR + 1) if min(astro[ly]["edges"]) < 10]
    print(f"계산 구간에서 합삭이 자정 ±10분 이내인 연도: {close}", file=sys.stderr)
    close_terms = [(y, TERM_NAMES[i], round(t[1], 1)) for y in range(FIRST_YEAR, LAST_YEAR + 1) for i, t in enumerate(terms[y]) if t[1] < 5]
    print(f"절기가 자정 ±5분 이내: {close_terms}", file=sys.stderr)

    if check_only:
        return 0

    lines = []
    lines.append("// 이 파일은 tools/gen_astro.py 가 생성합니다. 직접 수정하지 마세요.")
    lines.append("// 음력 1900~2049: 한국천문연구원(KASI) 자료 / 2050~2100: 천문 계산(KST 기준)")
    lines.append("// 24절기: 천문 계산(KST=JST=UTC+9 기준)")
    lines.append("")
    lines.append(f"pub const LUNAR_FIRST_YEAR: i32 = {FIRST_YEAR};")
    lines.append(f"pub const LUNAR_LAST_YEAR: i32 = {LAST_YEAR};")
    lines.append("")
    lines.append("/// 음력 연도별 정보 (bit 0..13: 각 달의 대(30일)/소(29일) 여부 - 윤달 포함 순서,")
    lines.append("/// bit 13..17: 윤달(0=없음), bit 17..23: 양력 1월 1일부터 음력 설날까지의 일수)")
    lines.append(f"pub static LUNAR_YEARS: [u32; {LAST_YEAR - FIRST_YEAR + 1}] = [")
    for ly in range(FIRST_YEAR, LAST_YEAR + 1):
        e = final[ly]
        bits = 0
        for i, n in enumerate(e["lens"]):
            if n == 30:
                bits |= 1 << i
        offset = (e["ny"] - dt.date(ly, 1, 1)).days
        assert 0 <= offset < 64 and e["leap"] < 16
        val = bits | (e["leap"] << 13) | (offset << 17)
        lines.append(f"    0x{val:07x}, // {ly}: 설날 {e['ny'].isoformat()}" + (f", 윤{e['leap']}월" if e["leap"] else ""))
    lines.append("];")
    lines.append("")
    lines.append("pub const TERM_FIRST_YEAR: i32 = 1900;")
    lines.append(f"pub static TERM_NAMES: [&str; 24] = [{', '.join(repr(n).replace(chr(39), chr(34)) for n in TERM_NAMES)}];")
    lines.append("/// 연도별 24절기의 '일(day)' (월은 고정: 소한·대한=1월, 입춘·우수=2월, ...)")
    lines.append(f"pub static SOLAR_TERM_DAYS: [[u8; 24]; {LAST_YEAR - FIRST_YEAR + 1}] = [")
    for y in range(FIRST_YEAR, LAST_YEAR + 1):
        days = []
        for i, (date, _e, _m) in enumerate(terms[y]):
            assert date.month == i // 2 + 1, (y, i, date)
            days.append(str(date.day))
        lines.append(f"    [{', '.join(days)}], // {y}")
    lines.append("];")
    out_path = os.path.join(os.path.dirname(__file__), "..", "src", "holidays", "astro_data.rs")
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    print(f"작성 완료: {os.path.normpath(out_path)}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
