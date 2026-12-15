import { describe, expect, it } from "vitest";
import { WEIGHTS, crossings, edgeHits, segHitsRect, segOf, segsCross, totalScore, type Seg } from "./boardScore";

const seg = (from: string, ax: number, ay: number, to: string, bx: number, by: number): Seg => ({ a: { x: ax, y: ay }, b: { x: bx, y: by }, from, to });

describe("선 꼬임 평가", () => {
  it("엇갈린 두 선분은 가로지르고, 끝이 닿거나 나란한 것은 아니다", () => {
    expect(segsCross(seg("a", 0, 0, "b", 100, 100), seg("c", 0, 100, "d", 100, 0))).toBe(true);
    expect(segsCross(seg("a", 0, 0, "b", 100, 0), seg("c", 0, 50, "d", 100, 50))).toBe(false);
    expect(segsCross(seg("a", 0, 0, "b", 100, 100), seg("c", 100, 100, "d", 200, 0))).toBe(false);
  });

  it("엇갈림 수 — 같은 노드에 닿는 선끼리는 세지 않고, 정지한 선끼리는 세지 않는다", () => {
    const x1 = seg("a", 0, 0, "b", 100, 100);
    const x2 = seg("c", 0, 100, "d", 100, 0);
    const shared = seg("a", 0, 100, "e", 100, 0);
    expect(crossings([x1, x2])).toBe(1);
    expect(crossings([x1, shared])).toBe(0);
    expect(crossings([x1], [x2])).toBe(1);
    expect(crossings([], [x1, x2])).toBe(0);
  });

  it("카드 관통 — 끝 노드는 빼고, 테두리를 스치는 것은 아니다", () => {
    const s = seg("a", 0, 50, "b", 300, 50);
    const mid = { x: 100, y: 0, w: 100, h: 100 };
    expect(segHitsRect(s, mid)).toBe(true);
    expect(segHitsRect(s, { x: 100, y: 52, w: 100, h: 100 })).toBe(false);
    expect(segHitsRect(s, { x: 400, y: 0, w: 100, h: 100 })).toBe(false);
    expect(edgeHits([s], [{ id: "a", r: { x: -100, y: 0, w: 100, h: 100 } }, { id: "m", r: mid }])).toBe(1);
  });

  it("선분은 마주 보는 변의 가운데를 잇는다", () => {
    const s = segOf("a", { x: 0, y: 0, w: 100, h: 60 }, "b", { x: 300, y: 0, w: 100, h: 60 });
    expect(s.a).toEqual({ x: 100, y: 30 });
    expect(s.b).toEqual({ x: 300, y: 30 });
    const t = segOf("a", { x: 0, y: 0, w: 100, h: 60 }, "b", { x: 300, y: 0, w: 100, h: 60 }, "bottom", "top");
    expect(t.a).toEqual({ x: 50, y: 60 });
  });

  it("점수 — 꼬임이 영역 넘침 · 밀기보다 무겁다", () => {
    const zero = { cross: 0, hit: 0, overflow: 0, displaced: 0, outer: 0, turn: 0, length: 0 };
    expect(totalScore({ ...zero, cross: 1 })).toBe(WEIGHTS.cross);
    expect(totalScore({ ...zero, cross: 1 })).toBeGreaterThan(totalScore({ ...zero, overflow: 4, displaced: 2 }));
    expect(totalScore({ ...zero, hit: 1 })).toBeGreaterThan(totalScore({ ...zero, displaced: 2 }));
  });
});
