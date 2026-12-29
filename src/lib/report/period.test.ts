/** 업무 리포트의 기간 — 연말 · 연초의 ISO 주, 진행 중인 기간의 비교 범위, 추이의 칸이 기간을 빈틈없이 덮는지. */
import { describe, expect, it } from "vitest";
import { addDays, bucketsOf, isoWeek, periodLabel, periodOf, periodStem, previousRange, shiftPeriod, spanDays } from "./period";

describe("기간", () => {
  it("주는 월요일에 시작하고 ISO 번호를 쓴다 — 연말의 주는 해를 넘는다", () => {
    expect(periodOf("week", "2026-12-29")).toEqual({ kind: "week", key: "2026-W53", from: "2026-12-28", to: "2027-01-03" });
    // 새해 첫날도 같은 주다.
    expect(periodOf("week", "2027-01-01").key).toBe("2026-W53");
    expect(periodOf("week", "2027-01-04").key).toBe("2027-W01");
    // 12월 말이 이듬해 1주에 드는 해.
    expect(isoWeek("2025-12-29")).toEqual({ year: 2026, week: 1 });
    expect(isoWeek("2026-01-01")).toEqual({ year: 2026, week: 1 });
  });

  it("달과 해의 끝을 안다 — 윤년도", () => {
    expect(periodOf("month", "2028-02-10")).toMatchObject({ key: "2028-02", from: "2028-02-01", to: "2028-02-29" });
    expect(periodOf("month", "2026-12-31").to).toBe("2026-12-31");
    expect(periodOf("year", "2026-07-01")).toEqual({ kind: "year", key: "2026", from: "2026-01-01", to: "2026-12-31" });
  });

  it("앞뒤로 넘기면 빈틈도 겹침도 없다", () => {
    for (const kind of ["week", "month", "year"] as const) {
      let p = periodOf(kind, "2026-12-29");
      for (let i = 0; i < 14; i++) {
        const prev = shiftPeriod(p, -1);
        expect(addDays(prev.to, 1)).toBe(p.from);
        expect(shiftPeriod(prev, 1)).toEqual(p);
        p = prev;
      }
    }
  });

  it("이름과 파일 이름", () => {
    expect(periodLabel(periodOf("week", "2026-12-29"))).toBe("2026년 53주");
    expect(periodStem(periodOf("week", "2026-12-29"))).toBe("2026-W53 주간");
    expect(periodLabel(periodOf("month", "2026-03-02"))).toBe("2026년 3월");
    expect(periodStem(periodOf("month", "2026-03-02"))).toBe("2026-03 월간");
    expect(periodStem(periodOf("year", "2026-03-02"))).toBe("2026 연간");
  });
});

describe("직전 기간", () => {
  it("끝난 기간은 직전 전체와 견준다", () => {
    expect(previousRange(periodOf("month", "2026-11-15"), "2026-12-29")).toEqual({
      from: "2026-10-01",
      to: "2026-10-31",
      partial: false,
      label: "지난달",
    });
    // 마지막 날이면 이미 다 찬 것이다.
    expect(previousRange(periodOf("month", "2026-12-01"), "2026-12-31").partial).toBe(false);
  });

  it("진행 중이면 같은 날 수만큼만 — 짧은 달을 넘지 않는다", () => {
    expect(previousRange(periodOf("month", "2026-12-10"), "2026-12-10")).toMatchObject({
      from: "2026-11-01",
      to: "2026-11-10",
      label: "지난달 같은 기간",
    });
    expect(previousRange(periodOf("month", "2026-03-30"), "2026-03-30").to).toBe("2026-02-28");
    expect(previousRange(periodOf("week", "2026-12-29"), "2026-12-29")).toMatchObject({ from: "2026-12-21", to: "2026-12-22" });
  });
});

describe("추이의 칸", () => {
  it("기간을 빈틈없이 덮는다", () => {
    for (const p of [periodOf("week", "2026-12-29"), periodOf("month", "2026-12-29"), periodOf("month", "2027-02-01"), periodOf("year", "2028-05-01")]) {
      const b = bucketsOf(p);
      expect(b[0]!.from).toBe(p.from);
      expect(b[b.length - 1]!.to).toBe(p.to);
      expect(b.reduce((n, x) => n + spanDays(x.from, x.to), 0)).toBe(spanDays(p.from, p.to));
    }
  });

  it("달은 월요일마다 끊되 달 밖으로 나가지 않는다", () => {
    expect(bucketsOf(periodOf("month", "2026-12-01")).map((b) => b.label)).toEqual([
      "12.1 ~ 12.6",
      "12.7 ~ 12.13",
      "12.14 ~ 12.20",
      "12.21 ~ 12.27",
      "12.28 ~ 12.31",
    ]);
    // 2027-02-01 은 월요일이라 꼭 네 주다.
    expect(bucketsOf(periodOf("month", "2027-02-01"))).toHaveLength(4);
  });
});
