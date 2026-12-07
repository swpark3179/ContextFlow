import { describe, expect, it } from "vitest";
import type { TaskMeta } from "./api";
import {
  BOARD_MEMO_FILE,
  BOARD_MEMO_MARK,
  CARD_H,
  CAT_PREFIX,
  autoSides,
  catKeyOf,
  categoryAt,
  contained,
  dockSub,
  edgePath,
  findSpot,
  initialBoard,
  isBoardMemoText,
  isLive,
  linkedMemos,
  memoMarkdown,
  nearestSide,
  overlaps,
  parseCanvas,
  parseSubId,
  rectOf,
  relayout,
  resizeRect,
  serializeCanvas,
  snapTarget,
  subCandidates,
  subFile,
  subFileName,
  subNodeId,
  subPreview,
  subsOf,
  syncTasks,
  taskFile,
  taskNodeId,
  type CanvasDoc,
  type CanvasNode,
} from "./board";
import type { FileEntry } from "./tree";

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

describe("크기 — 모든 테두리", () => {
  const r = { x: 100, y: 100, w: 200, h: 100 };
  const min: [number, number] = [80, 40];
  it("오른쪽 · 아래는 크기만, 왼쪽 · 위는 반대 변을 붙박고 자리도 옮긴다", () => {
    expect(resizeRect(r, "e", 30, 99, min)).toEqual({ x: 100, y: 100, w: 230, h: 100 });
    expect(resizeRect(r, "s", 99, 30, min)).toEqual({ x: 100, y: 100, w: 200, h: 130 });
    expect(resizeRect(r, "w", -30, 0, min)).toEqual({ x: 70, y: 100, w: 230, h: 100 });
    expect(resizeRect(r, "n", 0, 20, min)).toEqual({ x: 100, y: 120, w: 200, h: 80 });
  });
  it("모서리는 둘 다", () => {
    expect(resizeRect(r, "se", 10, 20, min)).toEqual({ x: 100, y: 100, w: 210, h: 120 });
    expect(resizeRect(r, "nw", 10, 20, min)).toEqual({ x: 110, y: 120, w: 190, h: 80 });
    expect(resizeRect(r, "ne", 10, -20, min)).toEqual({ x: 100, y: 80, w: 210, h: 120 });
    expect(resizeRect(r, "sw", -10, 20, min)).toEqual({ x: 90, y: 100, w: 210, h: 120 });
  });
  it("최소 크기에서 멈추고 반대 변을 넘지 않는다", () => {
    const a = resizeRect(r, "w", 500, 0, min);
    expect(a.w).toBe(80);
    expect(a.x + a.w).toBe(300);
    const b = resizeRect(r, "n", 0, 500, min);
    expect(b.h).toBe(40);
    expect(b.y + b.h).toBe(200);
  });
});

describe("선 끝 자석", () => {
  const n = (id: string, x: number, y: number, type = "text"): CanvasNode => ({ id, type, x, y, width: 100, height: 50 });
  const nodes = [n("g", -500, -500, "group"), n("a", 0, 0), n("b", 200, 0), n(subNodeId({ id: "t" }, "x.md"), 0, 200, "file")];
  it("반경 안의 가장 가까운 카드의 가까운 변", () => {
    expect(snapTarget(nodes, { x: 310, y: 25 }, 24)).toEqual({ id: "b", side: "right" });
    expect(snapTarget(nodes, { x: 250, y: -10 }, 24)).toEqual({ id: "b", side: "top" });
    expect(snapTarget(nodes, { x: 150, y: 25 }, 24)).toBeNull();
  });
  it("품은 카드가 겹치면 위에 그려진(뒤쪽) 것", () => {
    const over = [n("a", 0, 0), n("c", 50, 0)];
    expect(snapTarget(over, { x: 70, y: 25 }, 24)?.id).toBe("c");
  });
  it("영역 · 거른 것(서브업무 · 반대쪽 끝)은 붙지 않는다", () => {
    expect(snapTarget(nodes, { x: -490, y: -490 }, 24)).toBeNull();
    expect(snapTarget(nodes, { x: 50, y: 225 }, 24, (x) => !x.id.startsWith("cf-sub-"))).toBeNull();
    expect(snapTarget(nodes, { x: 50, y: 25 }, 24, (x) => x.id !== "a")).toBeNull();
  });
});

describe("서브업무 카드", () => {
  const entry = (p: string, dir = false): FileEntry => ({ p, name: p, dir, size: "", bytes: 0, bin: false, link: null });

  it("id 는 업무 id 와 폴더 안 경로를 담고 되읽힌다 — 한글 · 하위 폴더", () => {
    const id = subNodeId(task(1), "이슈/2026-12-01 장애.md");
    expect(parseSubId(id)).toEqual({ taskId: "task-1", rel: "이슈/2026-12-01 장애.md" });
    expect(parseSubId(taskNodeId(task(1)))).toBeNull();
    expect(parseSubId("cf-sub-task-1/")).toBeNull();
    expect(subFile(task(1), "a.md")).toBe("Tasks/[2026-12] 업무 1/a.md");
  });

  it("후보 — index.md · 브레인스토밍 · 참고 자료 · 보드 메모 · 폴더는 뺀다", () => {
    const files = [
      entry("index.md"),
      entry("회의록.md"),
      entry("설계.bs.md"),
      entry("reference/", true),
      entry("reference/남의 업무/index.md"),
      entry(BOARD_MEMO_FILE),
      entry("이슈/", true),
      entry("이슈/a.md"),
      entry("그림.png"),
    ];
    expect(subCandidates(files)).toEqual(["회의록.md", "이슈/a.md"]);
  });

  it("만들 이름 — .md 를 붙이고, 같은 이름 · 금지 문자 · 브레인스토밍을 거른다", () => {
    const files = [entry("index.md"), entry("회의록.md")];
    expect(subFileName("  설계 메모  ", files)).toEqual({ rel: "설계 메모.md", error: null });
    expect(subFileName("v1.2 계획", files).rel).toBe("v1.2 계획.md");
    expect(subFileName("회의록", files).error).toContain("같은 이름");
    expect(subFileName("회의록.MD", files).error).toContain("같은 이름");
    expect(subFileName("a/b", files).error).not.toBeNull();
    expect(subFileName("x.bs.md", files).error).not.toBeNull();
    expect(subFileName("index", files).error).not.toBeNull();
    expect(subFileName("   ", files)).toEqual({ rel: "", error: null });
  });

  it("미리보기 — frontmatter · 제목 표시 · 목록 기호를 걷고 파일 이름과 같은 첫 제목은 뺀다", () => {
    const text = "---\nid: x\n---\n# 회의록\n\n- [ ] 일정 확인\n## 결정\n둘째 줄\n셋째 줄";
    expect(subPreview(text, "회의록")).toBe("일정 확인 · 결정");
    expect(subPreview("", "회의록")).toBe("");
  });

  it("동기화 — 업무 폴더가 옮기면 경로를 고치고, 살아 있지 않으면 걷고, 붙은 선은 걷는다", () => {
    const a = task(1);
    const doc = initialBoard([a]);
    const id = subNodeId(a, "회의록.md");
    doc.nodes.push({ id, type: "file", file: subFile(a, "회의록.md"), x: 0, y: 300, width: 200, height: 70 });
    doc.nodes.push({ id: "memo", type: "text", text: "주석", x: 400, y: 300, width: 100, height: 50 });
    doc.edges.push({ id: "e", fromNode: "memo", toNode: id });

    const renamed = { ...a, relFolder: "Tasks/[2026-12] 새 이름/" };
    const r = syncTasks(doc, [renamed], true);
    expect(r.doc.nodes.find((n) => n.id === id)!.file).toBe("Tasks/[2026-12] 새 이름/회의록.md");
    expect(r.doc.edges).toEqual([]);

    const gone = syncTasks(doc, [], true);
    expect(gone.doc.nodes.some((n) => n.id === id)).toBe(false);
    // 디스크에 아직 있는지 모르는 업무는 걷지 않는다.
    const unsure = syncTasks(doc, [], (taskId) => taskId !== "task-1");
    expect(unsure.doc.nodes.some((n) => n.id === id)).toBe(true);
    expect(unsure.doc.nodes.some((n) => n.id === taskNodeId(a))).toBe(true);
  });

  it("Obsidian 에서 파일 이름을 바꿔 file 만 바뀌었으면 그것을 믿고 id 를 다시 짓는다", () => {
    const a = task(1);
    const doc = initialBoard([a]);
    doc.nodes.push({ id: subNodeId(a, "옛 이름.md"), type: "file", file: subFile(a, "새 이름.md"), x: 0, y: 300, width: 200, height: 70 });
    const r = syncTasks(doc, [a], true);
    expect(r.changed).toBe(true);
    expect(subsOf(r.doc.nodes, "task-1").map((n) => n.id)).toEqual([subNodeId(a, "새 이름.md")]);
  });

  it("부모 곁에 놓기 — 열 안이면 바로 아래에 들여 붙이고 아래 카드를 밀며 영역을 늘린다", () => {
    const a = task(1, { category: "운영" });
    const b = task(2, { category: "운영" });
    const doc = initialBoard([a, b]);
    const group = doc.nodes.find((n) => n.type === "group")!;
    const cardB = doc.nodes.find((n) => n.id === taskNodeId(b))!;
    const id = subNodeId(a, "회의록.md");
    const out = dockSub(doc, taskNodeId(a), { id, file: subFile(a, "회의록.md") });
    const sub = out.nodes.find((n) => n.id === id)!;
    const cardA = out.nodes.find((n) => n.id === taskNodeId(a))!;
    expect(sub.x).toBeGreaterThan(cardA.x);
    expect(sub.y).toBeGreaterThanOrEqual(cardA.y + cardA.height);
    const b2 = out.nodes.find((n) => n.id === taskNodeId(b))!;
    expect(b2.y).toBeGreaterThan(cardB.y);
    expect(overlaps(rectOf(sub), rectOf(b2))).toBe(false);
    const g2 = out.nodes.find((n) => n.id === group.id)!;
    expect(contained(out, g2).map((n) => n.id).sort()).toEqual([taskNodeId(a), taskNodeId(b), id].sort());
    // 두 번째 서브카드는 첫 서브카드 아래.
    const id2 = subNodeId(a, "설계.md");
    const out2 = dockSub(out, taskNodeId(a), { id: id2, file: subFile(a, "설계.md") });
    expect(out2.nodes.find((n) => n.id === id2)!.y).toBeGreaterThan(sub.y);
    // 이미 있으면 그대로.
    expect(dockSub(out2, taskNodeId(a), { id, file: "" })).toBe(out2);
  });

  it("영역 밖에서 아래가 막혀 있으면 다른 카드 · 영역과 겹치지 않는 자리", () => {
    const a = task(1);
    const doc: CanvasDoc = {
      nodes: [
        { id: taskNodeId(a), type: "file", file: taskFile(a), x: 0, y: 0, width: 260, height: 104 },
        { id: "m", type: "text", text: "", x: 0, y: 110, width: 300, height: 100 },
        { id: "g", type: "group", x: 280, y: -50, width: 300, height: 400 },
      ],
      edges: [],
    };
    const id = subNodeId(a, "x.md");
    const out = dockSub(doc, taskNodeId(a), { id, file: "x" });
    const sub = out.nodes.find((n) => n.id === id)!;
    for (const other of doc.nodes) expect(overlaps(rectOf(sub), rectOf(other))).toBe(false);
  });

  it("자리 찾기는 비어 있으면 오른쪽부터", () => {
    expect(findSpot([], { x: 0, y: 0, w: 100, h: 50 }, { w: 80, h: 40 })).toEqual({ x: 116, y: 0 });
  });

  it("다시 배치 — 서브카드는 부모 아래로, 메모처럼 오른쪽으로 밀리지 않는다", () => {
    const a = task(1, { category: "운영" });
    const doc = initialBoard([a]);
    const id = subNodeId(a, "회의록.md");
    doc.nodes.push({ id, type: "file", file: subFile(a, "회의록.md"), x: 2000, y: 2000, width: 200, height: 70 });
    const out = relayout(doc, [a]);
    const card = out.nodes.find((n) => n.id === taskNodeId(a))!;
    const sub = out.nodes.find((n) => n.id === id)!;
    expect(sub.x).toBeGreaterThan(card.x);
    expect(sub.x).toBeLessThan(card.x + card.width);
    expect(sub.y).toBeGreaterThan(card.y + card.height);
    const group = out.nodes.find((n) => n.type === "group")!;
    expect(contained(out, group).map((n) => n.id)).toContain(id);
  });
});

describe("카테고리 영역", () => {
  it("점을 품은 가장 안쪽 카테고리 영역 — 사용자 영역은 보지 않는다", () => {
    const doc = initialBoard([task(1, { category: "운영" }), task(2)]);
    const ops = doc.nodes.find((n) => n.label === "운영")!;
    doc.nodes.push({ id: "mine", type: "group", label: "영역", x: ops.x, y: ops.y, width: 50, height: 50 });
    const hit = categoryAt(doc.nodes, { x: ops.x + 10, y: ops.y + 10 })!;
    expect(hit.id).toBe(ops.id);
    expect(catKeyOf(hit)).toBe("운영");
    const uncat = doc.nodes.find((n) => n.label === "미분류")!;
    expect(catKeyOf(uncat)).toBe("");
    expect(catKeyOf({ id: "mine", type: "group" })).toBeNull();
    expect(categoryAt(doc.nodes, { x: -999, y: -999 })).toBeUndefined();
  });

  it("보드에서 만든 새 업무는 우클릭한 자리 — 카테고리가 맞을 때만, 영역을 늘린다", () => {
    const a = task(1, { category: "운영" });
    const doc = initialBoard([a]);
    const group = doc.nodes.find((n) => n.type === "group")!;
    const b = task(2, { category: "운영/서버" });
    const at = { x: group.x + 150, y: group.y + group.height + 60 };
    const r = syncTasks(doc, [a, b], true, { place: { taskId: b.id, ...at, cat: "운영" } });
    const card = r.doc.nodes.find((n) => n.id === taskNodeId(b))!;
    expect(card.y).toBe(at.y - 20);
    const g2 = r.doc.nodes.find((n) => n.id === group.id)!;
    expect(contained(r.doc, g2).map((n) => n.id)).toContain(card.id);

    // 창에서 카테고리를 바꿨다 → 그 영역(없으면 오른쪽) 평소 자리.
    const c = task(3, { category: "다른것" });
    const r2 = syncTasks(doc, [a, c], true, { place: { taskId: c.id, ...at, cat: "운영" } });
    expect(r2.doc.nodes.find((n) => n.id === taskNodeId(c))!.y).not.toBe(at.y - 20);
    // 빈 곳에서 만들었고 그 카테고리 영역이 보드에 없으면 그 자리.
    const r3 = syncTasks(doc, [a, c], true, { place: { taskId: c.id, x: 5000, y: 5000, cat: null } });
    expect(r3.doc.nodes.find((n) => n.id === taskNodeId(c))!.y).toBe(4980);
  });

  it("놓을 자리가 다른 카드와 겹치면 그 아래로 내린다", () => {
    const a = task(1, { category: "운영" });
    const doc = initialBoard([a]);
    const ca = doc.nodes.find((n) => n.id === taskNodeId(a))!;
    const b = task(2, { category: "운영" });
    // 카드 a 의 아래 끝 바로 위를 우클릭했다.
    const at = { x: ca.x + ca.width / 2, y: ca.y + ca.height - 10 };
    const r = syncTasks(doc, [a, b], true, { place: { taskId: b.id, ...at, cat: "운영" } });
    const cb = r.doc.nodes.find((n) => n.id === taskNodeId(b))!;
    expect(cb.y).toBeGreaterThanOrEqual(ca.y + ca.height);
    expect(overlaps(rectOf(cb), rectOf(ca))).toBe(false);
    const g = r.doc.nodes.find((n) => n.type === "group")!;
    expect(contained(r.doc, g).map((n) => n.id)).toContain(cb.id);
  });
});

describe("이은 메모", () => {
  const memo = (id: string, text: string, y = 0, x = 0): CanvasNode => ({ id, type: "text", text, x, y, width: 100, height: 50 });

  it("방향 무관 · 메모 사슬까지 · 다른 업무 카드와 영역은 건너지 않는다 · 고리는 한 번", () => {
    const a = task(1);
    const b = task(2);
    const doc = initialBoard([a, b]);
    doc.nodes.push(memo("m1", "첫 메모", 10), memo("m2", "이어진 메모", 20), memo("m3", "", 30), memo("m4", "빈 메모 너머", 40));
    doc.nodes.push(memo("other", "다른 업무의 메모", 50), memo("m0", "위에 있는 메모", -10));
    doc.edges.push(
      { id: "e1", fromNode: taskNodeId(a), toNode: "m1", label: "근거" },
      { id: "e0", fromNode: "m0", toNode: taskNodeId(a) },
      { id: "e2", fromNode: "m1", toNode: "m2" },
      { id: "e3", fromNode: "m2", toNode: "m3" },
      { id: "e4", fromNode: "m3", toNode: "m4" },
      { id: "e5", fromNode: "m4", toNode: "m3" },
      { id: "e6", fromNode: "m2", toNode: taskNodeId(b) },
      { id: "e7", fromNode: taskNodeId(b), toNode: "other" },
    );
    const out = linkedMemos(doc, "task-1");
    expect(out.map((m) => m.id)).toEqual(["m0", "m1", "m2", "m4"]);
    expect(out[1]).toMatchObject({ via: ["근거"], from: null, depth: 1 });
    expect(out[2]).toMatchObject({ from: "m1", depth: 2 });
    // 빈 메모(m3)는 싣지 않지만 그 너머(m4)는 따라간다.
    expect(out[3]).toMatchObject({ from: "m3", depth: 4 });
    // 업무 2 에서는 m2 를 거쳐 사슬을 따라가되 업무 1 카드는 건너지 않는다(m0 은 업무 1 에만 붙어 있다).
    expect(linkedMemos(doc, "task-2").map((m) => m.id)).toEqual(["m2", "other", "m1", "m4"]);
    expect(linkedMemos(doc, "none")).toEqual([]);
  });

  it("스냅샷 — 표시 줄 · 선 이름 · 사슬", () => {
    const text = memoMarkdown(
      "배포 정리",
      [
        { id: "m1", text: "첫 메모", via: ["근거"], from: null, depth: 1 },
        { id: "m2", text: "둘째", via: [], from: "m1", depth: 2 },
      ],
      "2026-12-07 09:00",
    );
    expect(text.startsWith(BOARD_MEMO_MARK)).toBe(true);
    expect(isBoardMemoText(text)).toBe(true);
    expect(isBoardMemoText("# 내가 쓴 파일")).toBe(false);
    expect(text).toContain("「배포 정리」");
    expect(text).toContain("## 메모 1 — 근거");
    expect(text).toContain("## 메모 2 (메모 1에서 이어짐)");
  });
});
