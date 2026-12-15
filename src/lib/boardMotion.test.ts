import { describe, expect, it } from "vitest";
import type { CanvasDoc, CanvasNode } from "./board";
import { ARRANGE_SPAN, DUR_MAX, DUR_MIN, GLOW_MS, backOut, frameAt, fxAt, glide, motionPlan, phaseAt } from "./boardMotion";

const box = (id: string, x: number, y: number): CanvasNode => ({ id, type: "text", x, y, width: 100, height: 60 });

describe("배치 애니메이션", () => {
  const from: CanvasDoc = { nodes: [box("a", 0, 0), box("in", 10, 10), box("b", 500, 0), box("still", 9, 9)], edges: [] };
  const to: CanvasDoc = { nodes: [box("a", 200, 300), box("in", 210, 310), box("b", 0, 0), box("still", 9, 9)], edges: [] };

  it("같은 만큼 옮기는 노드는 한 몸 · 목표 읽는 순서로 늦게 떠난다 · 시간은 거리 비례", () => {
    const p = motionPlan(from, to);
    expect(p.tweens.map((t) => t.ids)).toEqual([["b"], ["a", "in"]]);
    expect(p.tweens[0]!.delay).toBe(0);
    expect(p.tweens[1]!.delay).toBeGreaterThan(0);
    for (const t of p.tweens) {
      expect(t.dur).toBeGreaterThanOrEqual(DUR_MIN);
      expect(t.dur).toBeLessThanOrEqual(DUR_MAX);
    }
    expect(p.total).toBe(Math.max(...p.tweens.map((t) => t.delay + t.dur)));
  });

  it("처음은 출발 자리, 끝은 목표 문서 그대로", () => {
    const p = motionPlan(from, to);
    const first = frameAt(p, 0);
    expect(first.nodes.find((n) => n.id === "a")).toMatchObject({ x: 0, y: 0 });
    expect(first.nodes.find((n) => n.id === "b")).toMatchObject({ x: 500, y: 0 });
    expect(frameAt(p, p.total)).toBe(to);
    const mid = frameAt(p, p.tweens[1]!.delay + p.tweens[1]!.dur / 2);
    const a = mid.nodes.find((n) => n.id === "a")!;
    const inn = mid.nodes.find((n) => n.id === "in")!;
    expect(a.x).toBeGreaterThan(0);
    expect(inn.x - a.x).toBeCloseTo(10);
  });

  it("곡선은 0 → 1 이고 끝 가까이에서 살짝 넘친다", () => {
    expect(backOut(0)).toBeCloseTo(0);
    expect(backOut(1)).toBeCloseTo(1);
    expect(Math.max(...[0.7, 0.8, 0.9].map((t) => backOut(t)))).toBeGreaterThan(1);
  });

  it("떠 있는 것 · 막 내려앉은 것", () => {
    const p = motionPlan(from, to);
    const t = p.tweens[0]!;
    expect(phaseAt(p, t.delay + 10).flying.has("b")).toBe(true);
    expect(phaseAt(p, t.delay + t.dur + 10).landed.has("b")).toBe(true);
    expect(motionPlan(from, from).tweens).toEqual([]);
  });
});

describe("배치 연출", () => {
  it("날아가는 것은 lift, 내려앉은 것은 land, 내려앉은 노드에 이어진 선이 빛난다", () => {
    const from: CanvasDoc = { nodes: [box("a", 0, 0), box("b", 400, 0), box("c", 800, 800)], edges: [{ id: "e", fromNode: "a", toNode: "c" }] };
    const to: CanvasDoc = { ...from, nodes: [box("a", 0, 300), box("b", 400, 0), box("c", 800, 800)] };
    const p = motionPlan(from, to);
    const t = p.tweens[0]!;
    expect(fxAt(p, t.delay + 5, []).nodes.get("a")).toBe("lift");
    const after = fxAt(p, t.delay + t.dur + 5, []);
    expect(after.nodes.get("a")).toBe("land");
    expect(after.glow.has("e")).toBe(true);
    expect(fxAt(p, t.delay + t.dur + GLOW_MS + 5, []).glow.size).toBe(0);
    expect(fxAt(p, 0, []).nodes.has("b")).toBe(false);
  });
});

describe("AI 로 배치 — 무대 연출", () => {
  const group = (id: string, x: number, y: number, w: number, h: number): CanvasNode => ({ id, type: "group", x, y, width: w, height: h });
  // 영역 g 가 넓어지고(자리 만들기), 이웃 n 이 비켜나고, 카드 a · b 가 날아가고, 카테고리 박스 c 는 꼭 맞게 줄어든다.
  const from: CanvasDoc = {
    nodes: [group("g", 0, 0, 300, 400), box("a", 20, 40), box("b", 20, 200), box("n", 340, 0), group("c", 0, 600, 300, 500)],
    edges: [{ id: "e", fromNode: "a", toNode: "b" }],
  };
  const to: CanvasDoc = {
    ...from,
    nodes: [group("g", 0, 0, 600, 400), box("a", 20, 40), box("b", 400, 40), box("n", 640, 0), group("c", 0, 600, 300, 200)],
  };
  const opts = { span: ARRANGE_SPAN, fly: new Set(["a", "b"]) };

  it("크기가 바뀌는 영역은 따로 — 자리와 크기를 함께 보간하고, 크기는 넘치지 않는다", () => {
    const p = motionPlan(from, to, opts);
    const g = p.tweens.find((t) => t.ids.includes("g"))!;
    expect(g).toMatchObject({ kind: "room", dw: 300, dh: 0, ease: "smooth" });
    const mid = frameAt(p, g.delay + g.dur / 2).nodes.find((n) => n.id === "g")!;
    expect(mid.width).toBeGreaterThan(300);
    expect(mid.width).toBeLessThan(600);
    for (let ms = 0; ms <= p.total; ms += 50) {
      const w = frameAt(p, ms).nodes.find((n) => n.id === "g")!.width;
      expect(w).toBeLessThanOrEqual(600);
    }
    expect(frameAt(p, p.total)).toBe(to);
  });

  it("이동 시간은 작은 배치도 큰 배치도 1.5~2.5초", () => {
    const small = motionPlan(
      { nodes: [box("a", 0, 0), box("b", 200, 0)], edges: [] },
      { nodes: [box("a", 0, 10), box("b", 200, 10)], edges: [] },
      { span: ARRANGE_SPAN },
    );
    expect(small.total).toBe(1500);
    const many = Array.from({ length: 30 }, (_, k) => k);
    const big = motionPlan(
      { nodes: many.map((k) => box(`m${k}`, k * 120, 0)), edges: [] },
      { nodes: many.map((k) => box(`m${k}`, 4000 - k * 120, 3000)), edges: [] },
      { span: ARRANGE_SPAN },
    );
    expect(big.total).toBe(2500);
    const mid = motionPlan(from, to, opts);
    expect(mid.total).toBeGreaterThanOrEqual(1500);
    expect(mid.total).toBeLessThanOrEqual(2500);
  });

  it("자리 만들기 → 날아가기 → 줄어들기 — 넓어지는 영역 · 비켜나는 이웃이 먼저, 카드는 그 뒤에 출발해 마지막에 내려앉는다", () => {
    const p = motionPlan(from, to, opts);
    const T = p.total;
    const room = p.tweens.filter((t) => t.kind === "room");
    const fly = p.tweens.filter((t) => t.kind === "fly");
    expect(fly.map((t) => t.ids)).toEqual([["b"]]);
    const grow = room.filter((t) => t.ids.includes("g") || t.ids.includes("n"));
    for (const t of grow) expect(t.delay).toBe(0);
    for (const t of fly) {
      expect(t.delay).toBeGreaterThanOrEqual(Math.round(T * 0.15));
      expect(t.ease).toBe("glide");
    }
    expect(Math.max(...grow.map((t) => t.delay + t.dur))).toBeLessThan(Math.max(...fly.map((t) => t.delay + t.dur)));
    const shrink = room.find((t) => t.ids.includes("c"))!;
    expect(shrink.delay).toBe(Math.round(T * 0.6));
    expect(shrink.delay + shrink.dur).toBeLessThanOrEqual(T);
    expect(p.ghostsOutAt).toBeCloseTo(T * 0.7);
  });

  it("넓어지는 영역은 grow, 날아가는 카드는 lift — 내려앉은 카드의 선만 빛난다", () => {
    const p = motionPlan(from, to, opts);
    const fly = p.tweens.find((t) => t.kind === "fly")!;
    const early = fxAt(p, 100, []);
    expect(early.nodes.get("g")).toBe("grow");
    expect(early.nodes.has("n")).toBe(false);
    expect(fxAt(p, fly.delay + 10, []).nodes.get("b")).toBe("lift");
    expect(fxAt(p, fly.delay + fly.dur + 10, []).glow.has("e")).toBe(true);
    expect(fxAt(p, p.ghostsOutAt - 1, []).ghostsOut).toBe(false);
    expect(fxAt(p, p.ghostsOutAt + 1, []).ghostsOut).toBe(true);
  });

  it("천천히 떠서 끝에서 살짝 넘친다", () => {
    expect(glide(0)).toBeCloseTo(0);
    expect(glide(1)).toBeCloseTo(1);
    expect(glide(0.1)).toBeLessThan(0.1);
    expect(Math.max(...[0.8, 0.85, 0.9, 0.95].map(glide))).toBeGreaterThan(1);
  });

  it("무대 연출이 없으면 지금 타이밍 그대로(격자로 정돈)", () => {
    const p = motionPlan(from, to);
    for (const t of p.tweens) {
      expect(t.ease).toBe("back");
      expect(t.dur).toBeGreaterThanOrEqual(DUR_MIN);
      expect(t.dur).toBeLessThanOrEqual(DUR_MAX);
    }
    expect(p.total).toBeLessThan(1500);
  });
});
