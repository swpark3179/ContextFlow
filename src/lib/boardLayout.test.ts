import { beforeEach, describe, expect, it, vi } from "vitest";

const runs: string[] = [];
const replies: { text: string; ok?: boolean; error?: string | null }[] = [];
vi.mock("./runOnce", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./runOnce")>()),
  runWithRetry: vi.fn(async (args: { prompt: string }) => {
    runs.push(args.prompt);
    const r = replies.shift() ?? { text: "" };
    return { text: r.text, ok: r.ok ?? true, error: r.error ?? null, truncated: false };
  }),
}));
import type { TaskMeta } from "./api";
import { inside, layoutColumns, overlaps, rectOf, type CanvasDoc, type CanvasNode } from "./board";
import {
  applyPlan,
  arrangeInput,
  arrangeRound,
  arrangeSummary,
  buildArrangePrompt,
  describeAreas,
  describeUnits,
  fixPlan,
  flowBlock,
  layers,
  parseArrange,
  rulePlan,
  shelf,
  unitTargets,
  type ArrangePlan,
  type UnitEdge,
} from "./boardLayout";
import { crossings, edgeHits, segOf } from "./boardScore";

const box = (id: string, x: number, y: number, w = 100, h = 60, type = "text", extra: Partial<CanvasNode> = {}): CanvasNode => ({
  id,
  type,
  x,
  y,
  width: w,
  height: h,
  text: id,
  ...extra,
});
const edge = (id: string, from: string, to: string, extra = {}) => ({ id, fromNode: from, toNode: to, ...extra });

/** 흩어진 보드 — a → b → c 의 흐름(c 에서 b 로 가는 선은 오른쪽 · 왼쪽 변에 붙어 있다), 이어지지 않은 메모 둘. */
const scattered = (): CanvasDoc => ({
  nodes: [box("c", 900, 40), box("x", 40, 500), box("a", 600, 600), box("b", 200, 50), box("y", 700, 300), box("far", 3000, 3000)],
  edges: [edge("e1", "a", "b"), edge("e2", "b", "c", { fromSide: "top", toSide: "bottom" }), edge("e3", "far", "a")],
});

const noOverlap = (doc: CanvasDoc, ids: string[]) => {
  const rs = doc.nodes.filter((n) => ids.includes(n.id)).map(rectOf);
  for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) expect(overlaps(rs[i]!, rs[j]!)).toBe(false);
};

describe("AI 로 배치 — 재료", () => {
  it("단위 사이의 선과 이어진 묶음 — 고르지 않은 끝의 선은 빼고, 지금 읽는 순서로", () => {
    const got = arrangeInput(scattered(), ["a", "b", "c", "x", "y"])!;
    expect(got.edges.map((e) => `${e.from}>${e.to}`)).toEqual(["a>b", "b>c"]);
    expect(got.comps).toEqual([["b", "c", "a"]]);
    expect(arrangeInput(scattered(), ["a"])).toBeNull();
  });

  it("프롬프트는 u1 … 이름 · 선 · 이어진 묶음을 싣는다", () => {
    const doc = scattered();
    const got = arrangeInput(doc, ["a", "b", "c", "x", "y"])!;
    const units = describeUnits(doc, got.units, new Map());
    expect(units.map((u) => u.id)).toEqual(["b", "c", "y", "x", "a"]);
    const p = buildArrangePrompt({ units, edges: got.edges, comps: got.comps });
    expect(p).toContain("- u1 [메모] 「b」");
    expect(p).toContain("- u5 → u1");
    expect(p).toContain("- [u1, u2, u5]");
    expect(p).toContain("```boardarrange");
  });
});

describe("AI 로 배치 — 계획 파서", () => {
  const doc = scattered();
  const got = arrangeInput(doc, ["a", "b", "c", "x", "y"])!;
  const units = describeUnits(doc, got.units, new Map());

  it("모르는 이름 · 중복은 버리고, 빠진 단위는 혼자인 묶음으로, 이어진 묶음이 갈라지면 합친다", () => {
    const text = [
      "```boardarrange",
      JSON.stringify({
        direction: "tb",
        groups: [
          { title: "흐름", ids: ["u5", "u1", "u99"], shape: "grid" },
          { title: "메모", ids: ["u2", "u4", "u1"], shape: "row" },
        ],
        reason: "흐름과 메모를 나눴습니다",
      }),
      "```",
    ].join("\n");
    const plan = parseArrange(text, units, got.comps)!;
    expect(plan.direction).toBe("TB");
    expect(plan.groups.map((g) => [g.ids, g.shape])).toEqual([
      [["a", "b", "c"], "flow"],
      [["x"], "row"],
      [["y"], "grid"],
    ]);
    expect(plan.reason).toBe("흐름과 메모를 나눴습니다");
  });

  it("펜스가 없거나 쓸 묶음이 없으면 null", () => {
    expect(parseArrange("배치했습니다", units, got.comps)).toBeNull();
    expect(parseArrange('```boardarrange\n{"groups":[{"ids":["zz"]}]}\n```', units, got.comps)).toBeNull();
  });
});

describe("AI 로 배치 — 좌표", () => {
  it("이어진 것은 화살표 방향으로 앞 → 뒤(LR 이면 왼 → 오), 겹치지 않고, 붙은 변을 지운다", () => {
    const doc = scattered();
    const got = arrangeInput(doc, ["a", "b", "c", "x", "y"])!;
    const plan: ArrangePlan = fixPlan(
      { direction: "LR", groups: [{ title: "", ids: ["a", "b", "c"], shape: "flow" }, { title: "", ids: ["x", "y"], shape: "row" }], reason: "" },
      got.units.map((u) => u.id),
      got.comps,
    );
    const out = applyPlan(doc, got, plan);
    const at = (id: string) => out.doc.nodes.find((n) => n.id === id)!;
    expect(at("a").x).toBeLessThan(at("b").x);
    expect(at("b").x).toBeLessThan(at("c").x);
    // 고른 범위의 왼쪽 위(40, 40)에서 시작한다.
    expect(Math.min(...["a", "b", "c", "x", "y"].map((id) => at(id).x))).toBe(40);
    expect(Math.min(...["a", "b", "c", "x", "y"].map((id) => at(id).y))).toBe(40);
    noOverlap(out.doc, ["a", "b", "c", "x", "y"]);
    // 고르지 않은 것은 그대로, 선은 지켜진다.
    expect(at("far")).toMatchObject({ x: 3000, y: 3000 });
    expect(out.doc.edges.map((e) => e.id)).toEqual(["e1", "e2", "e3"]);
    expect(out.doc.edges.find((e) => e.id === "e2")).not.toHaveProperty("fromSide");
    expect(out.targets.size).toBe(5);
    const ghosts = unitTargets(doc, out.doc, got.units);
    expect(ghosts).toHaveLength(out.moved.length);
    expect(ghosts).toContainEqual({ x: at("a").x, y: at("a").y, w: 100, h: 60 });
  });

  it("TB 면 위 → 아래, 순환은 한 선을 거슬러 층을 나눈다", () => {
    const doc: CanvasDoc = {
      nodes: [box("p", 0, 0), box("q", 500, 0), box("r", 250, 400)],
      edges: [edge("1", "p", "q"), edge("2", "q", "r"), edge("3", "r", "p")],
    };
    expect([...layers(["p", "q", "r"], [{ from: "p", to: "q", label: "" }, { from: "q", to: "r", label: "" }, { from: "r", to: "p", label: "" }]).values()]).toEqual([0, 1, 2]);
    const got = arrangeInput(doc, ["p", "q", "r"])!;
    const out = applyPlan(doc, got, { direction: "TB", groups: [{ title: "", ids: ["p", "q", "r"], shape: "flow" }], reason: "" });
    const at = (id: string) => out.doc.nodes.find((n) => n.id === id)!;
    expect(at("p").y).toBeLessThan(at("q").y);
    expect(at("q").y).toBeLessThan(at("r").y);
  });

  it("영역은 안에 든 것과 한 몸으로 간다", () => {
    const doc: CanvasDoc = {
      nodes: [box("g", 500, 500, 300, 200, "group"), box("in", 520, 540), box("m", 0, 0)],
      edges: [],
    };
    const got = arrangeInput(doc, ["g", "in", "m"])!;
    const out = applyPlan(doc, got, rulePlan(doc, got));
    const g = out.doc.nodes.find((n) => n.id === "g")!;
    const inside = out.doc.nodes.find((n) => n.id === "in")!;
    expect(inside.x - g.x).toBe(20);
    expect(inside.y - g.y).toBe(40);
    noOverlap(out.doc, ["g", "m"]);
  });

  it("규칙 계획 — 이어진 묶음은 흐름, 나머지는 종류별, 선이 가로로 흐르면 LR", () => {
    const doc = scattered();
    const got = arrangeInput(doc, ["a", "b", "c", "x", "y"])!;
    const plan = rulePlan(doc, got);
    expect(plan.groups[0]).toMatchObject({ ids: ["b", "c", "a"], shape: "flow" });
    expect(plan.groups[1]).toMatchObject({ title: "메모", ids: ["y", "x"] });
    expect(plan.direction).toBe("LR");
  });

  it("선반 채우기 — 목표 너비를 넘으면 다음 줄", () => {
    const sh = shelf([{ w: 100, h: 50 }, { w: 100, h: 80 }, { w: 100, h: 50 }, { w: 100, h: 50 }], 10, 2);
    expect(sh.at).toEqual([
      { x: 0, y: 0 },
      { x: 110, y: 0 },
      { x: 0, y: 90 },
      { x: 110, y: 90 },
    ]);
    expect(sh).toMatchObject({ w: 210, h: 140 });
  });
});

describe("AI 로 배치 — 한 번", () => {
  beforeEach(() => {
    runs.length = 0;
    replies.length = 0;
  });
  const doc = scattered();
  const got = arrangeInput(doc, ["a", "b", "c", "x", "y"])!;
  const input = { route: { model: "m" }, doc, ...got, tasks: new Map() };
  const good = '```boardarrange\n{"direction":"LR","groups":[{"title":"흐름","ids":["u1","u2","u5"],"shape":"flow"},{"title":"메모","ids":["u3","u4"],"shape":"row"}],"reason":"흐름 · 메모"}\n```';

  it("AI 계획을 쓴다", async () => {
    replies.push({ text: good });
    const r = (await arrangeRound(input))!;
    expect(r).toMatchObject({ ai: true, fallback: null, plan: { reason: "흐름 · 메모" } });
    expect(runs).toHaveLength(1);
  });

  it("형식이 깨지면 한 번 고쳐 묻고, 그래도 안 되면 규칙으로", async () => {
    replies.push({ text: "흐름을 왼쪽에 두겠습니다" }, { text: good });
    expect((await arrangeRound(input))!.ai).toBe(true);
    expect(runs[1]).toContain("<answer>");
    replies.push({ text: "흐름을 왼쪽에 두겠습니다" }, { text: "역시 모르겠습니다" });
    const r = (await arrangeRound(input))!;
    expect(r.ai).toBe(false);
    expect(r.fallback).toContain("형식");
    expect(r.plan.groups[0]!.shape).toBe("flow");
  });

  it("연결이 없으면 묻지 않고 규칙으로, 끊으면 null", async () => {
    expect((await arrangeRound({ ...input, route: null }))!.fallback).toContain("AI 연결");
    expect(runs).toHaveLength(0);
    replies.push({ text: "", ok: false, error: "취소했습니다" });
    expect(await arrangeRound(input)).toBeNull();
  });
});

// ---- 상위 영역 --------------------------------------------------------------------------

const task = (name: string, category: string): TaskMeta => ({
  id: name,
  title: name,
  status: "in-progress",
  tags: [],
  category,
  created: "2026-12-01 09:00",
  updated: "2026-12-01 09:00",
  parentTask: null,
  templateRef: null,
  completedAt: null,
  archived: null,
  archivedAt: null,
  runs: 1,
  order: null,
  folder: `/v/Tasks/${name}`,
  relFolder: `Tasks/${name}`,
  indexPath: `/v/Tasks/${name}/index.md`,
  tagline: "",
  highlight: false,
});
const T = (name: string) => `cf-task-${name}`;
const link = (id: string, a: string, b: string, extra = {}) => edge(id, T(a), T(b), extra);
const node = (doc: CanvasDoc, id: string) => doc.nodes.find((n) => n.id === id)!;
const boxOf = (doc: CanvasDoc, label: string) => doc.nodes.find((n) => n.type === "group" && n.label === label)!;
const segsOf = (doc: CanvasDoc) => {
  const by = new Map(doc.nodes.map((n) => [n.id, n]));
  return doc.edges.map((e) => segOf(e.fromNode, rectOf(by.get(e.fromNode)!), e.toNode, rectOf(by.get(e.toNode)!), e.fromSide, e.toSide));
};
const cardsOf = (doc: CanvasDoc) => doc.nodes.filter((n) => n.type !== "group").map((n) => ({ id: n.id, r: rectOf(n) }));
/** 영역끼리 겹치지 않고, 카드는 자기 카테고리 박스 안에, 카드끼리 겹치지 않는다. */
const tidy = (doc: CanvasDoc, cats: Record<string, string[]>) => {
  const groups = doc.nodes.filter((n) => n.type === "group").map(rectOf);
  for (let i = 0; i < groups.length; i++) for (let j = i + 1; j < groups.length; j++) expect(overlaps(groups[i]!, groups[j]!)).toBe(false);
  for (const [label, names] of Object.entries(cats))
    for (const name of names) expect(inside(rectOf(node(doc, T(name))), rectOf(boxOf(doc, label)))).toBe(true);
  noOverlap(doc, doc.nodes.filter((n) => n.type !== "group").map((n) => n.id));
};

/** 카테고리 열 셋 — 개발 박스 안 다섯 카드가 엇갈린 선으로 이어져 있다. */
const columnsBoard = (): CanvasDoc => ({
  nodes: layoutColumns([
    ...["d1", "d2", "d3", "d4", "d5"].map((x) => task(x, "개발")),
    ...["p1", "p2", "p3"].map((x) => task(x, "기획")),
    ...["o1", "o2"].map((x) => task(x, "운영")),
  ]),
  edges: [
    link("1", "d5", "d1"),
    link("2", "d1", "d3", { fromSide: "bottom", toSide: "top" }),
    link("3", "d2", "d4"),
    link("4", "d5", "d2"),
    link("5", "d3", "d4"),
    link("6", "p1", "p2", { fromSide: "bottom", toSide: "top" }),
  ],
});
const CATS = { 개발: ["d1", "d2", "d3", "d4", "d5"], 기획: ["p1", "p2", "p3"], 운영: ["o1", "o2"] };
const arrange = (doc: CanvasDoc, names: string[]) => {
  const got = arrangeInput(doc, names.map(T))!;
  const plan = fixPlan(rulePlan(doc, got), got.units.map((u) => u.id), got.comps, got.scopeOf);
  return { got, out: applyPlan(doc, got, plan) };
};

describe("AI 로 배치 — 상위 영역", () => {
  it("카테고리 박스 안의 엇갈린 흐름 — 박스 안에서 꼬임 · 관통 없이, 박스를 넓히고 이웃 박스를 밀어 겹치지 않게", () => {
    const doc = columnsBoard();
    // 한 열에 쌓인 채 이어져 선이 사이 카드를 관통한다.
    expect(edgeHits(segsOf(doc), cardsOf(doc))).toBeGreaterThan(0);
    const { got, out } = arrange(doc, CATS.개발);
    expect(got.scopes.map((s) => s.parent)).toEqual([boxOf(doc, "개발").id]);
    tidy(out.doc, CATS);
    expect(crossings(segsOf(out.doc))).toBe(0);
    expect(edgeHits(segsOf(out.doc), cardsOf(out.doc))).toBe(0);
    // 개발 박스가 넓어져 기획 · 운영 박스가 안의 카드와 함께 오른쪽으로 비켜났다.
    expect(boxOf(out.doc, "개발").width).toBeGreaterThan(boxOf(doc, "개발").width);
    expect(boxOf(out.doc, "기획").x).toBeGreaterThan(boxOf(doc, "기획").x);
    expect(node(out.doc, T("p1")).x - boxOf(out.doc, "기획").x).toBe(node(doc, T("p1")).x - boxOf(doc, "기획").x);
    expect(out.pushed).toContain(T("p1"));
    expect(out.boxes.map((b) => b.id)).toContain(boxOf(doc, "개발").id);
    // 다시 놓은 카드에 닿는 선은 붙은 변을 지우고, 밀리기만 한 이웃끼리의 선은 그대로.
    expect(out.doc.edges.find((e) => e.id === "2")).not.toHaveProperty("fromSide");
    expect(out.doc.edges.find((e) => e.id === "6")).toMatchObject({ fromSide: "bottom", toSide: "top" });
    expect(arrangeSummary(out)).toContain("「개발」 안에서");
    expect(arrangeSummary(out)).toContain("영역 1개를 넓혔습니다");
  });

  it("박스 일부만 고르면 — 고르지 않은 형제는 제자리, 부딪히는 것만 아래로 밀리고 박스가 늘어난다", () => {
    const doc: CanvasDoc = {
      nodes: layoutColumns([...["k1", "k2", "k3", "k4", "k5", "k6"].map((x) => task(x, "개발")), task("z1", "운영")]),
      edges: [link("1", "k4", "k2"), link("2", "k2", "k3")],
    };
    const { out } = arrange(doc, ["k2", "k3", "k4"]);
    tidy(out.doc, { 개발: ["k1", "k2", "k3", "k4", "k5", "k6"], 운영: ["z1"] });
    expect(node(out.doc, T("k1"))).toMatchObject({ x: node(doc, T("k1")).x, y: node(doc, T("k1")).y });
    const y = (n: string) => node(out.doc, T(n)).y;
    const x = (n: string) => node(out.doc, T(n)).x;
    // 흐름 k4 → k2 → k3 이 화살표 방향으로 앞 → 뒤.
    expect(y("k4") < y("k2") || x("k4") < x("k2")).toBe(true);
    expect(y("k2") < y("k3") || x("k2") < x("k3")).toBe(true);
    expect(crossings(segsOf(out.doc))).toBe(0);
    for (const k of ["k5", "k6"]) expect(y(k)).toBeGreaterThanOrEqual(node(doc, T(k)).y);
  });

  it("두 박스에 걸친 선택 — 카드는 자기 박스에 남고, 섞인 묶음은 박스별로 나뉜다", () => {
    const doc = columnsBoard();
    const got = arrangeInput(doc, ["d1", "d3", "p1", "p2"].map(T))!;
    expect(got.scopes).toHaveLength(2);
    const all = got.units.map((u) => u.id);
    const plan = fixPlan({ direction: "LR", groups: [{ title: "섞임", ids: [T("p1"), T("d1"), T("d3"), T("p2")], shape: "grid" }], reason: "" }, all, got.comps, got.scopeOf);
    expect(plan.groups.map((g) => g.ids)).toEqual([
      [T("p1"), T("p2")],
      [T("d1"), T("d3")],
    ]);
    const out = applyPlan(doc, got, plan);
    tidy(out.doc, CATS);
    expect(out.choices.map((c) => c.parent).sort()).toEqual([boxOf(doc, "개발").id, boxOf(doc, "기획").id].sort());
    expect(arrangeSummary(out)).toContain("영역 2곳에서 각각");
  });

  it("넓지 않은 영역 — 이어지지 않은 카드는 영역 너비에 맞는 한 열로, 사용자 영역은 줄지 않는다", () => {
    const doc: CanvasDoc = {
      nodes: [
        { ...box("g", 0, 0, 400, 900, "group"), label: "할 일" },
        box("a", 20, 36, 260, 104),
        box("b", 120, 200, 260, 104),
        box("c", 40, 380, 260, 104),
        box("d", 100, 560, 260, 104),
      ],
      edges: [],
    };
    const got = arrangeInput(doc, ["a", "b", "c", "d"])!;
    const out = applyPlan(doc, got, rulePlan(doc, got));
    const xs = ["a", "b", "c", "d"].map((id) => node(out.doc, id).x);
    expect(new Set(xs).size).toBe(1);
    for (const id of ["a", "b", "c", "d"]) expect(inside(rectOf(node(out.doc, id)), rectOf(node(out.doc, "g")))).toBe(true);
    expect(node(out.doc, "g")).toMatchObject({ width: 400, height: 900 });
    noOverlap(out.doc, ["a", "b", "c", "d"]);
    expect(out.boxes).toEqual([]);
  });

  it("프롬프트에 고른 카드가 든 영역 · 영역을 건너는 선을 싣는다", () => {
    const doc = columnsBoard();
    doc.edges.push(link("x", "d3", "p1"));
    const got = arrangeInput(doc, ["d1", "d3", "p1", "p2"].map(T))!;
    const { areas, of } = describeAreas(doc, got);
    expect(areas.map((a) => [a.key, a.label, a.kind])).toEqual([
      ["A1", "개발", "카테고리 박스"],
      ["A2", "기획", "카테고리 박스"],
    ]);
    expect(areas[0]!.others).toBe(3);
    const units = describeUnits(doc, got.units, new Map(), of);
    const p = buildArrangePrompt({ units, edges: got.edges, comps: got.comps, areas });
    expect(p).toContain("# 고른 카드가 든 영역");
    expect(p).toContain("- A1 카테고리 박스 「개발」 · 안쪽 260×");
    expect(p).toContain("· 영역 A2");
    expect(p).toMatch(/→ u\d \(영역을 건넘\)/);
    // 영역이 없으면(보드 바닥) 그 절도 없다.
    expect(buildArrangePrompt({ units: describeUnits(doc, got.units, new Map()), edges: got.edges, comps: got.comps })).not.toContain("# 고른 카드가 든 영역");
  });
});

describe("AI 로 배치 — 흐름 블록", () => {
  const size = (ids: string[]) => new Map(ids.map((id) => [id, { x: 0, y: 0, w: 100, h: 60 }]));
  const placed = (ids: string[], edges: UnitEdge[], b: ReturnType<typeof flowBlock>): CanvasDoc => ({
    nodes: ids.map((id) => box(id, b.at.get(id)!.x, b.at.get(id)!.y)),
    edges: edges.map((e, k) => edge(`${k}`, e.from, e.to)),
  });
  const E = (from: string, to: string): UnitEdge => ({ from, to, label: "" });

  it("엇갈린 순서를 풀어 교차 0", () => {
    const ids = ["a", "b", "c", "d", "e", "f"];
    const edges = [E("a", "f"), E("b", "e"), E("c", "d"), E("a", "e")];
    for (const dir of ["LR", "TB"] as const) {
      const b = flowBlock(ids, edges, size(ids), dir);
      expect(b.crossings).toBe(0);
      expect(crossings(segsOf(placed(ids, edges, b)))).toBe(0);
    }
  });

  it("여러 층을 건너는 선은 사이 카드를 관통하지 않는다", () => {
    const ids = ["a", "b", "c", "d"];
    const edges = [E("a", "b"), E("b", "c"), E("c", "d"), E("a", "d")];
    for (const dir of ["LR", "TB"] as const) {
      const doc = placed(ids, edges, flowBlock(ids, edges, size(ids), dir));
      expect(edgeHits(segsOf(doc), cardsOf(doc))).toBe(0);
      noOverlap(doc, ids);
    }
  });
});
