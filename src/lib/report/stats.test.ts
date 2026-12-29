/**
 * 업무 리포트의 집계. 지킬 약속: 같은 카테고리의 다른 일이 유형으로 갈리고, 여러 날 한 업무는 업무 하나로 세며,
 * 추정한 카테고리와 빈 시간을 숨기지 않는다.
 */
import { describe, expect, it } from "vitest";
import { CATS, DNS, row, task, TYPES, work } from "./fixtures";
import { share, statsOf, trendOf, typeChanges, UNCLASSIFIED, type StatsContext } from "./stats";

const T = "/v/Tasks";
const ctx = (over: Partial<StatsContext> = {}): StatsContext => ({
  types: TYPES,
  templates: [DNS],
  categories: CATS,
  tasks: [task(`${T}/a`, { category: "운영/배치" }), task(`${T}/b`, { category: "프로젝트/결제" }), task(`${T}/c`)],
  metric: "count",
  ...over,
});

const ROWS = [
  row("2026-12-01", "배치 지연", { folder: `${T}/a`, typeId: 1, typeSource: "ai", work: work("ops", 60) }),
  row("2026-12-02", "배치 지연 원인", { folder: `${T}/a`, typeId: 1, typeSource: "ai", work: work("ops", 30) }),
  // 카테고리를 고르지 않았다 — 업무 카테고리 `프로젝트/결제` 로 추정된다.
  row("2026-12-02", "결제 배치", { folder: `${T}/b`, typeId: 2, typeSource: "user", work: work(null, 120) }),
  // 같은 카테고리(서비스 운영)지만 하는 일이 다르다.
  row("2026-12-03", "야간 배치 추가", { typeId: 2, typeSource: "ai", work: work("ops", null) }),
  row("2026-12-03", "DNS 서버에 a.com 을 1.1.1.1 에 맵핑", { tplId: "dns", work: work("ops", 10) }),
  row("2026-12-03", "DNS 서버에 b.com 을 1.1.1.2 에 맵핑", { tplId: "dns" }),
  row("2026-12-04", "회의"),
];

describe("집계", () => {
  const s = statsOf(ROWS, ctx());

  it("여러 날 한 업무는 하나로, 건수는 줄마다", () => {
    expect({ count: s.count, units: s.units, days: s.days, minutes: s.minutes }).toEqual({ count: 7, units: 5, days: 4, minutes: 220 });
    const a = s.unitList.find((u) => u.folder === `${T}/a`)!;
    // 제목은 마지막 줄의 것이다.
    expect(a).toMatchObject({ title: "배치 지연 원인", count: 2, days: 2, minutes: 90, first: "2026-12-01", last: "2026-12-02" });
  });

  it("같은 카테고리도 유형으로 갈린다", () => {
    const ops = s.categories.find((c) => c.id === "ops")!;
    expect(ops.types.map((t) => [t.name, t.count, t.inline])).toEqual([
      ["장애 원인 분석", 2, false],
      ["DNS 매핑", 2, true],
      ["배치 개발", 1, false],
    ]);
    // 유형은 카테고리를 가로질러서도 모인다.
    expect(s.types.find((t) => t.name === "배치 개발")!.units).toHaveLength(2);
  });

  it("고르지 않은 카테고리는 매핑으로 추정하고, 못 하면 미정으로 맨 뒤에 둔다", () => {
    expect(s.guessed).toBe(2); // 결제 배치 · 카테고리를 안 고른 DNS 줄
    expect(s.categories.find((c) => c.id === "dev")!.guessed).toBe(1);
    expect(s.noCategory).toBe(1);
    expect(s.categories[s.categories.length - 1]!.name).toBe("카테고리 미정");
    expect(s.byPrice).toEqual({ O: { count: 5, minutes: 100 }, N: { count: 1, minutes: 120 } });
  });

  it("빈 시간을 채우지 않고 몇 건인지 센다", () => {
    expect(s.noTime).toBe(3);
  });

  it("미분류에 인라인은 들지 않는다", () => {
    expect(s.unclassified.map((u) => u.title)).toEqual(["회의"]);
    expect(s.types[s.types.length - 1]!.key).toBe(UNCLASSIFIED);
  });

  it("기준을 시간으로 바꾸면 순서가 바뀐다", () => {
    const m = statsOf(ROWS, ctx({ metric: "minutes" }));
    expect(m.categories.map((c) => c.id)).toEqual(["dev", "ops", ""]);
    expect(m.unitList[0]!.title).toBe("결제 배치");
  });

  it("지워진 유형 · 템플릿이어도 센다", () => {
    const g = statsOf([row("2026-12-01", "x", { typeId: 99 }), row("2026-12-01", "y", { tplId: "gone" })], ctx());
    expect(g.types.map((t) => t.name).sort()).toEqual(["미분류", "지워진 인라인 템플릿"]);
  });

  it("기록이 없어도 터지지 않는다", () => {
    expect(statsOf([], ctx())).toMatchObject({ count: 0, units: 0, categories: [], types: [] });
    expect(share(1, 0)).toBe(0);
  });
});

it("추이는 칸마다 나눠 센다", () => {
  const b = (key: string, from: string, to: string) => ({ key, label: key, from, to });
  expect(trendOf(ROWS, [b("앞", "2026-12-01", "2026-12-02"), b("뒤", "2026-12-03", "2026-12-06")]).map((x) => [x.count, x.minutes])).toEqual([
    [3, 210],
    [4, 10],
  ]);
});

it("증감은 차이가 큰 유형부터, 미분류와 그대로인 것은 뺀다", () => {
  const now = statsOf(ROWS, ctx()).types;
  const before = statsOf(
    [
      row("2026-11-01", "결제 배치", { folder: `${T}/b`, typeId: 2 }),
      row("2026-11-02", "결제 배치", { folder: `${T}/b`, typeId: 2 }),
      row("2026-11-03", "x"),
      row("2026-11-03", "y"),
    ],
    ctx(),
  ).types;
  expect(typeChanges(now, before, "count")).toEqual([
    { name: "장애 원인 분석", now: 2, before: 0 },
    { name: "DNS 매핑", now: 2, before: 0 },
  ].sort((a, b) => a.name.localeCompare(b.name, "ko")));
});
