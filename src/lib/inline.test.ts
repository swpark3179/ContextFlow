import { describe, expect, it } from "vitest";
import type { DayEntry } from "./daylog";
import {
  checkValue,
  missingFields,
  parsePattern,
  recentValues,
  render,
  statsOf,
} from "./inline";

const DNS = "DNS 서버에 {도메인:url} 을 {IP:ip} 에 맵핑";

const entry = (id: number, title: string, extra: Partial<DayEntry> = {}): DayEntry => ({
  id,
  day: "2026-12-01",
  folder: null,
  title,
  body: "",
  at: "09:00",
  tplId: null,
  vals: null,
  ...extra,
});

describe("패턴", () => {
  it("칸을 읽는다 — 형식 · 보기 · 같은 이름은 한 칸", () => {
    const p = parsePattern("{환경:운영|개발} 서버 {IP:ip} 재기동 — {IP:ip} 확인 · {메모}");
    expect(p.fields).toEqual([
      { name: "환경", type: "choice", options: ["운영", "개발"] },
      { name: "IP", type: "ip", options: [] },
      { name: "메모", type: "text", options: [] },
    ]);
    expect(p.parts.filter((x) => x.kind === "field")).toHaveLength(4);
  });

  it("칸을 채운 문장 — 빈 칸은 자리표시로 남는다", () => {
    expect(render(DNS, { 도메인: "test1.com", IP: "1.2.3.4" })).toBe("DNS 서버에 test1.com 을 1.2.3.4 에 맵핑");
    expect(render(DNS, { 도메인: "test1.com" })).toBe("DNS 서버에 test1.com 을 {IP} 에 맵핑");
    expect(missingFields(parsePattern(DNS).fields, { 도메인: "a.com", IP: " " })).toEqual(["IP"]);
  });

  it("형식을 짚되 막지는 않는다", () => {
    const [domain, ip] = parsePattern(DNS).fields;
    expect(checkValue(ip!, "1.2.3.4")).toBeNull();
    expect(checkValue(ip!, "10.0.0.0/24")).toBeNull();
    expect(checkValue(ip!, "1.2.3")).toContain("IP");
    expect(checkValue(domain!, "test1.com")).toBeNull();
    expect(checkValue(domain!, "localhost")).toContain("도메인");
    expect(checkValue(ip!, "")).toBeNull();
  });
});

describe("최근 값 · 건수", () => {
  it("칸마다 최근 값을 겹침 없이", () => {
    const es = [
      entry(3, "c", { tplId: "t", vals: { 도메인: "b.com", IP: "1.1.1.1" } }),
      entry(2, "b", { tplId: "t", vals: { 도메인: "a.com", IP: "1.1.1.1" } }),
      entry(1, "a", { tplId: "x", vals: { 도메인: "z.com" } }),
    ];
    expect(recentValues(es, "t")).toEqual({ 도메인: ["b.com", "a.com"], IP: ["1.1.1.1"] });
  });

  it("오늘 · 이번 주(월요일부터) · 이번 달 · 누적 · 8주 막대", () => {
    // 2026-12-02 는 수요일 — 이번 주는 11-30(월)부터.
    const counts = [
      { tplId: "t", day: "2026-12-02", count: 2 },
      { tplId: "t", day: "2026-11-30", count: 1 },
      { tplId: "t", day: "2026-11-29", count: 4 },
      { tplId: "t", day: "2026-10-01", count: 3 },
      { tplId: "u", day: "2026-12-02", count: 9 },
    ];
    const s = statsOf(counts, "t", "2026-12-02");
    expect(s).toMatchObject({ today: 2, week: 3, month: 2, total: 10, last: "2026-12-02" });
    expect(s.weeks[7]).toBe(3);
    expect(s.weeks[6]).toBe(4);
    expect(s.weeks.reduce((a, b) => a + b, 0)).toBe(7); // 10-01 은 8주 밖
  });
});
