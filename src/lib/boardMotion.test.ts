import { describe, expect, it } from "vitest";
import type { CanvasDoc, CanvasNode } from "./board";
import { DUR_MAX, DUR_MIN, GLOW_MS, backOut, frameAt, fxAt, motionPlan, phaseAt } from "./boardMotion";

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
