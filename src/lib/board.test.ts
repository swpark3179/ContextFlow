import { describe, expect, it } from "vitest";
import type { TaskMeta } from "./api";
import {
  CARD_H,
  CAT_PREFIX,
  autoSides,
  contained,
  edgePath,
  initialBoard,
  isLive,
  nearestSide,
  parseCanvas,
  relayout,
  serializeCanvas,
  syncTasks,
  taskFile,
  taskNodeId,
  type CanvasDoc,
} from "./board";

function task(n: number, over: Partial<TaskMeta> = {}): TaskMeta {
  const folder = `/v/Tasks/[2026-12] 업무 ${n}`;
  return {
    id: `task-${n}`,
    title: `업무 ${n}`,
    status: "in-progress",
    tags: [],
    category: null,
    created: "2026-12-01 09:00",
    updated: "2026-12-01 09:00",
    parentTask: null,
    templateRef: null,
    completedAt: null,
    archived: null,
    archivedAt: null,
    runs: 1,
    order: null,
    folder,
    relFolder: `Tasks/[2026-12] 업무 ${n}`,
    indexPath: `${folder}/index.md`,
    tagline: "",
    highlight: false,
    ...over,
  };
}

const ids = (doc: CanvasDoc) => doc.nodes.map((n) => n.id);

describe(".canvas 읽기 · 쓰기", () => {
  it("모르는 키를 지키며 왕복한다 — Obsidian 이 쓴 값을 잃지 않는다", () => {
    const src = JSON.stringify({
      nodes: [
        { id: "a", type: "text", text: "메모", x: 1.4, y: 2.6, width: 200, height: 80, color: "4", styleAttributes: { shape: "pill" } },
        { id: "b", type: "link", url: "https://x", x: 300, y: 0, width: 200, height: 80 },
      ],
      edges: [{ id: "e", fromNode: "a", toNode: "b", toEnd: "arrow", label: "다음", extra: 1 }],
      metadata: { version: "1.0" },
    });
    const doc = parseCanvas(src)!;
    expect(doc.nodes[0].styleAttributes).toEqual({ shape: "pill" });
    expect(doc.metadata).toEqual({ version: "1.0" });
    const out = serializeCanvas(doc);
    expect(out).toContain('\t"nodes"');
    const again = JSON.parse(out);
    expect(again.nodes[0].x).toBe(1);
    expect(again.nodes[0].y).toBe(3);
    expect(again.edges[0].extra).toBe(1);
    expect(again.metadata).toEqual({ version: "1.0" });
  });

  it("빈 파일은 빈 보드, 깨진 파일은 null(덮지 않는다), 끝이 없는 선은 버린다", () => {
    expect(parseCanvas("")).toEqual({ nodes: [], edges: [] });
    expect(parseCanvas("{ nodes: [")).toBeNull();
    expect(parseCanvas("[]")).toBeNull();
    expect(parseCanvas('{"nodes":{}}')).toBeNull();
    const doc = parseCanvas(
      JSON.stringify({
        nodes: [{ id: "a", type: "text", x: 0, y: 0, width: 10, height: 10 }, { type: "text" }],
        edges: [{ id: "e", fromNode: "a", toNode: "gone" }],
      }),
    )!;
    expect(ids(doc)).toEqual(["a"]);
    expect(doc.edges).toEqual([]);
  });
});

describe("업무 카드", () => {
  it("살아 있는 업무 — 진행 중 · 보류, 완료 · 보관은 빠진다", () => {
    expect(isLive(task(1), false)).toBe(true);
    expect(isLive(task(1, { status: "on-hold" }), false)).toBe(true);
    expect(isLive(task(1, { status: "reopened" }), false)).toBe(true);
    expect(isLive(task(1, { status: "completed" }), false)).toBe(false);
    expect(isLive(task(1), true)).toBe(false);
  });

  it("첫 배치 — 1단계 카테고리별 열과 영역, 미분류는 마지막", () => {
    const tasks = [
      task(1, { category: "운영/네트워크" }),
      task(2),
      task(3, { category: "개발" }),
      task(4, { category: "운영" }),
    ];
    const doc = initialBoard(tasks);
    const groups = doc.nodes.filter((n) => n.type === "group");
    expect(groups.map((g) => g.label)).toEqual(["개발", "운영", "미분류"]);
    expect(groups.every((g) => g.id.startsWith(CAT_PREFIX))).toBe(true);
    // 운영 영역 안에 1 · 4 가 위아래로.
    const ops = groups[1];
    expect(contained(doc, ops).map((n) => n.id)).toEqual([taskNodeId(tasks[0]), taskNodeId(tasks[3])]);
    const card = doc.nodes.find((n) => n.id === taskNodeId(tasks[0]))!;
    expect(card.type).toBe("file");
    expect(card.file).toBe("Tasks/[2026-12] 업무 1/index.md");
  });

  it("새 업무는 같은 카테고리 영역 맨 아래에 놓고 영역을 늘린다 · 없으면 오른쪽", () => {
    const a = task(1, { category: "운영" });
    const doc = initialBoard([a]);
    const group = doc.nodes.find((n) => n.type === "group")!;
    const b = task(2, { category: "운영/서버" });
    const c = task(3, { category: "새것" });
    const r = syncTasks(doc, [a, b, c], true);
    expect(r.changed).toBe(true);
    expect(r.added).toEqual([taskNodeId(b), taskNodeId(c)]);
    const g2 = r.doc.nodes.find((n) => n.id === group.id)!;
    expect(g2.height).toBeGreaterThan(group.height);
    expect(contained(r.doc, g2).map((n) => n.id)).toEqual([taskNodeId(a), taskNodeId(b)]);
    const cardA = r.doc.nodes.find((n) => n.id === taskNodeId(a))!;
    const cardB = r.doc.nodes.find((n) => n.id === taskNodeId(b))!;
    expect(cardB.y).toBeGreaterThanOrEqual(cardA.y + CARD_H);
    const cardC = r.doc.nodes.find((n) => n.id === taskNodeId(c))!;
    expect(cardC.x).toBeGreaterThan(g2.x + g2.width);
  });

  it("업무명이 바뀌어 폴더가 옮기면 id 로 따라가 경로를 고친다", () => {
    const a = task(1);
    const doc = initialBoard([a]);
    const renamed = { ...a, relFolder: "Tasks/[2026-12] 새 이름" };
    const r = syncTasks(doc, [renamed], true);
    expect(r.changed).toBe(true);
    expect(r.added).toEqual([]);
    expect(r.doc.nodes.find((n) => n.id === taskNodeId(a))!.file).toBe(taskFile(renamed));
  });

  it("살아 있지 않은 업무의 카드와 그 선을 걷는다 — 목록을 못 읽었으면 걷지 않는다", () => {
    const a = task(1);
    const b = task(2);
    const doc = initialBoard([a, b]);
    doc.nodes.push({ id: "memo", type: "text", text: "주석", x: 0, y: 500, width: 100, height: 50 });
    doc.edges.push(
      { id: "e1", fromNode: taskNodeId(a), toNode: taskNodeId(b) },
      { id: "e2", fromNode: "memo", toNode: taskNodeId(a) },
    );
    // 2 가 완료됐다.
    const r = syncTasks(doc, [a], true);
    expect(ids(r.doc)).not.toContain(taskNodeId(b));
    expect(ids(r.doc)).toContain("memo");
    expect(r.doc.edges.map((e) => e.id)).toEqual(["e2"]);

    const kept = syncTasks(doc, [], false);
    expect(ids(kept.doc)).toContain(taskNodeId(b));
    expect(kept.changed).toBe(false);
    expect(kept.doc).toBe(doc);
  });

  it("다시 배치 — 업무 카드 · 자동 영역만 새로, 메모는 겹치지 않게 오른쪽으로", () => {
    const a = task(1, { category: "운영" });
    const doc = initialBoard([a]);
    doc.nodes = doc.nodes.map((n) => (n.id === taskNodeId(a) ? { ...n, x: 900, y: 900 } : n));
    doc.nodes.push({ id: "memo", type: "text", text: "주석", x: 10, y: 10, width: 100, height: 50 });
    doc.edges.push({ id: "e", fromNode: "memo", toNode: taskNodeId(a) });
    const out = relayout(doc, [a]);
    const card = out.nodes.find((n) => n.id === taskNodeId(a))!;
    expect(card.x).toBeLessThan(100);
    const memo = out.nodes.find((n) => n.id === "memo")!;
    expect(memo.x).toBeGreaterThan(card.x + card.width);
    expect(out.edges.map((e) => e.id)).toEqual(["e"]);
  });
});

describe("선", () => {
  const a = { x: 0, y: 0, w: 100, h: 50 };
  it("변이 없으면 두 사각형의 방향으로 고른다", () => {
    expect(autoSides(a, { x: 300, y: 0, w: 100, h: 50 })).toEqual(["right", "left"]);
    expect(autoSides(a, { x: 0, y: 300, w: 100, h: 50 })).toEqual(["bottom", "top"]);
    expect(autoSides(a, { x: -300, y: 10, w: 100, h: 50 })).toEqual(["left", "right"]);
  });
  it("끌어 놓은 점에서 가장 가까운 변", () => {
    expect(nearestSide(a, { x: 50, y: 48 })).toBe("bottom");
    expect(nearestSide(a, { x: 2, y: 25 })).toBe("left");
  });
  it("곡선은 변의 가운데에서 시작해 끝난다", () => {
    const { d } = edgePath(a, { x: 300, y: 0, w: 100, h: 50 });
    expect(d.startsWith("M100,25 C")).toBe(true);
    expect(d.endsWith(" 300,25")).toBe(true);
  });
});
