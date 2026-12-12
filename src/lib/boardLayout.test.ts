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
import { overlaps, rectOf, type CanvasDoc, type CanvasNode } from "./board";
import {
  applyPlan,
  arrangeInput,
  arrangeRound,
  buildArrangePrompt,
  describeUnits,
  fixPlan,
  layers,
  parseArrange,
  rulePlan,
  shelf,
  unitTargets,
  type ArrangePlan,
} from "./boardLayout";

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
    const out = applyPlan(doc, got.units, got.edges, plan);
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
    const out = applyPlan(doc, got.units, got.edges, { direction: "TB", groups: [{ title: "", ids: ["p", "q", "r"], shape: "flow" }], reason: "" });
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
    const out = applyPlan(doc, got.units, got.edges, rulePlan(doc, got.units, got.edges, got.comps));
    const g = out.doc.nodes.find((n) => n.id === "g")!;
    const inside = out.doc.nodes.find((n) => n.id === "in")!;
    expect(inside.x - g.x).toBe(20);
    expect(inside.y - g.y).toBe(40);
    noOverlap(out.doc, ["g", "m"]);
  });

  it("규칙 계획 — 이어진 묶음은 흐름, 나머지는 종류별, 선이 가로로 흐르면 LR", () => {
    const doc = scattered();
    const got = arrangeInput(doc, ["a", "b", "c", "x", "y"])!;
    const plan = rulePlan(doc, got.units, got.edges, got.comps);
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
