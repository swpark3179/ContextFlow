import { describe, expect, it } from "vitest";
import { INK_TYPE, rectOf, type CanvasDoc, type CanvasNode } from "./board";
import { BOX_GAP, ROOM_GAP, childrenOf, depthOf, fitBox, makeRoom, outerHits, parentTree, pushAside } from "./boardFit";

const box = (id: string, x: number, y: number, w = 100, h = 60, type = "text"): CanvasNode => ({ id, type, x, y, width: w, height: h, text: id });
const group = (id: string, x: number, y: number, w: number, h: number): CanvasNode => ({ ...box(id, x, y, w, h, "group"), label: id });
const at = (doc: CanvasDoc, id: string) => doc.nodes.find((n) => n.id === id)!;
const unit = (doc: CanvasDoc, id: string, members = [id]) => {
  const rs = members.map((m) => rectOf(at(doc, m)));
  const x = Math.min(...rs.map((r) => r.x));
  const y = Math.min(...rs.map((r) => r.y));
  return { id, members, r: { x, y, w: Math.max(...rs.map((r) => r.x + r.w)) - x, h: Math.max(...rs.map((r) => r.y + r.h)) - y } };
};

describe("상위 영역 나무", () => {
  const doc: CanvasDoc = {
    nodes: [
      group("G", 0, 0, 400, 300),
      group("H", 20, 36, 200, 150),
      box("c", 40, 72),
      box("d", 250, 72),
      box("e", 600, 0),
      box("f", 300, 200, 140, 60),
      box("cf-task-t1", 240, 180, 100, 40),
      box("cf-sub-t1/a.md", 260, 250, 100, 60),
    ],
    edges: [],
  };

  it("통째로 품은 가장 작은 영역 — 영역 안의 영역, 바닥은 null", () => {
    const t = parentTree(doc);
    expect(t.get("c")).toBe("H");
    expect(t.get("d")).toBe("G");
    expect(t.get("H")).toBe("G");
    expect(t.get("G")).toBeNull();
    expect(t.get("e")).toBeNull();
    // 삐져나온 카드는 고르지 않았으면 바닥.
    expect(t.get("f")).toBeNull();
    expect(depthOf(t, "H")).toBe(2);
    expect(depthOf(t, null)).toBe(0);
    expect(childrenOf(t, "H")).toEqual(["c"]);
  });

  it("고른 단위는 가운데 점을 품고 절반 넘게 겹친 영역에도 든다 — 딸린 서브카드도 같은 영역", () => {
    const t = parentTree(doc, [unit(doc, "f"), unit(doc, "cf-task-t1", ["cf-task-t1", "cf-sub-t1/a.md"])]);
    expect(t.get("f")).toBe("G");
    expect(t.get("cf-task-t1")).toBe("G");
    expect(t.get("cf-sub-t1/a.md")).toBe("G");
  });

  it("고른 영역의 내용은 그 영역 아래 그대로, 고른 영역은 다른 단위의 상위가 되지 않는다", () => {
    const t = parentTree(doc, [unit(doc, "G", ["G", "H", "c", "d"]), unit(doc, "e")]);
    expect(t.get("G")).toBeNull();
    expect(t.get("H")).toBe("G");
    expect(t.get("c")).toBe("H");
    expect(t.get("e")).toBeNull();
  });
});

describe("형제 밀기", () => {
  it("부딪히는 것만 아래로 필요한 만큼, 밀린 것이 미는 연쇄는 원래 간격을 지킨다", () => {
    const doc: CanvasDoc = {
      nodes: [box("new", 0, 0, 100, 100), box("s1", 0, 200), box("s2", 0, 270), box("left", -300, 0), box("far", 600, 600)],
      edges: [],
    };
    const t = parentTree(doc);
    const placed = { ...doc, nodes: doc.nodes.map((n) => (n.id === "new" ? { ...n, y: 150 } : n)) };
    const pushed = new Set<string>();
    const out = pushAside(placed, t, null, [{ p1: rectOf(at(placed, "new")) }], new Set(["new"]), pushed);
    expect(at(out, "s1").y).toBe(150 + 100 + ROOM_GAP);
    expect(at(out, "s2").y - (at(out, "s1").y + 60)).toBe(10);
    expect(at(out, "s1").x).toBe(0);
    expect(at(out, "left")).toMatchObject({ x: -300, y: 0 });
    expect(at(out, "far")).toMatchObject({ x: 600, y: 600 });
    expect([...pushed].sort()).toEqual(["s1", "s2"]);
  });

  it("원래부터 겹쳐 있던 쌍 · 자유선은 건드리지 않는다", () => {
    const doc: CanvasDoc = {
      nodes: [box("new", 0, 100, 100, 100), box("s1", 0, 200), box("t1", 60, 240), { ...box("ink", 0, 205), type: INK_TYPE }],
      edges: [],
    };
    const t = parentTree(doc);
    const pushed = new Set<string>();
    const out = pushAside(doc, t, null, [{ p1: rectOf(at(doc, "new")) }], new Set(["new"]), pushed);
    expect(at(out, "s1").y).toBe(224);
    expect(at(out, "t1")).toMatchObject({ x: 60, y: 240 });
    expect(at(out, "ink")).toMatchObject({ x: 0, y: 205 });
    expect([...pushed]).toEqual(["s1"]);
  });
});

describe("영역 맞춤 · 자리 만들기", () => {
  it("사용자 영역은 늘리기만, 카테고리 박스는 꼭 맞게 늘리고 줄인다", () => {
    const doc: CanvasDoc = {
      nodes: [group("G", 0, 0, 600, 400), box("g1", 20, 36), group("cf-cat-a", 700, 0, 600, 400), box("a1", 720, 36)],
      edges: [],
    };
    const t = parentTree(doc);
    expect(fitBox(doc, t, "G")).toBe(doc);
    const cat = at(fitBox(doc, t, "cf-cat-a"), "cf-cat-a");
    // 카드 한 장 폭보다는 줄지 않는다(260 + 여백 20 × 2).
    expect(cat).toMatchObject({ x: 700, y: 0, width: 300, height: 36 + 60 + 20 });
    const wide = { ...doc, nodes: doc.nodes.map((n) => (n.id === "g1" ? { ...n, x: 560 } : n)) };
    expect(at(fitBox(wide, t, "G"), "G")).toMatchObject({ x: 0, y: 0, width: 680, height: 400 });
  });

  it("카테고리 박스가 넓어지면 오른쪽 박스를 안의 것과 함께 밀고, 겹치지 않는 아래 박스는 그대로 — 막 놓은 카드는 이웃 박스를 따라가지 않는다", () => {
    const doc: CanvasDoc = {
      nodes: [
        group("cf-cat-a", 0, 0, 300, 300),
        box("a1", 20, 36, 260, 104),
        box("a2", 20, 160, 260, 104),
        group("cf-cat-b", 348, 0, 300, 200),
        box("b1", 368, 36, 260, 104),
        group("cf-cat-c", 0, 348, 300, 200),
        box("c1", 20, 384, 260, 104),
      ],
      edges: [],
    };
    const t = parentTree(doc);
    // a2 를 a1 오른쪽에 놓았다 — 지금은 b 박스 위에 걸쳐 있다.
    const placed = { ...doc, nodes: doc.nodes.map((n) => (n.id === "a2" ? { ...n, x: 312, y: 36 } : n)) };
    const grown = { x: 0, y: 0, w: 592, h: 160 };
    expect(outerHits(placed, t, "cf-cat-a", grown)).toBe(1);
    const pushed = new Set<string>();
    const out = makeRoom(placed, t, "cf-cat-a", { ids: new Set(["a1", "a2"]), rects: [rectOf(at(placed, "a1")), rectOf(at(placed, "a2"))] }, pushed);
    expect(at(out, "cf-cat-a")).toMatchObject({ x: 0, y: 0, width: 592, height: 160 });
    expect(at(out, "cf-cat-b").x).toBe(592 + BOX_GAP);
    expect(at(out, "b1").x).toBe(592 + BOX_GAP + 20);
    expect(at(out, "a2")).toMatchObject({ x: 312, y: 36 });
    expect(at(out, "cf-cat-c")).toMatchObject({ x: 0, y: 348 });
    expect([...pushed].sort()).toEqual(["b1", "cf-cat-b"]);
  });

  it("안쪽 영역이 커지면 바깥 영역도 늘고, 바깥 영역의 이웃이 밀린다", () => {
    const doc: CanvasDoc = {
      nodes: [
        group("O", 0, 0, 400, 500),
        group("cf-cat-i", 20, 36, 300, 300),
        box("i1", 40, 72, 260, 104),
        box("i2", 40, 196, 260, 104),
        box("N", 448, 0, 200, 100),
      ],
      edges: [],
    };
    const t = parentTree(doc);
    expect(t.get("i2")).toBe("cf-cat-i");
    expect(t.get("cf-cat-i")).toBe("O");
    const placed = { ...doc, nodes: doc.nodes.map((n) => (n.id === "i2" ? { ...n, x: 332, y: 72 } : n)) };
    const pushed = new Set<string>();
    const out = makeRoom(placed, t, "cf-cat-i", { ids: new Set(["i2"]), rects: [rectOf(at(placed, "i2"))] }, pushed);
    expect(at(out, "cf-cat-i")).toMatchObject({ width: 592, height: 160 });
    expect(at(out, "O")).toMatchObject({ x: 0, y: 0, width: 20 + 592 + 20, height: 500 });
    expect(at(out, "N").x).toBe(632 + BOX_GAP);
    expect(pushed.has("N")).toBe(true);
  });
});
