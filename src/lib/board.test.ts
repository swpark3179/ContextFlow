import { describe, expect, it } from "vitest";
import type { TaskMeta } from "./api";
import {
  BOARD_MEMO_FILE,
  BOARD_MEMO_MARK,
  CARD_H,
  CAT_PREFIX,
  INK_TYPE,
  arrangeGrid,
  autoSides,
  canLink,
  dropCard,
  inkNode,
  inkPath,
  inkPoints,
  inlineCardText,
  inlineNode,
  inlineOf,
  isInlineNode,
  marqueeHits,
  memoLine,
  movingSet,
  restack,
  restackable,
  restrokeInk,
  simplifyStroke,
  translate,
  withInline,
  catKeyOf,
  categoryAt,
  contained,
  dockSub,
  edgePath,
  findSpot,
  initialBoard,
  isBoardMemoText,
  isLive,
  linkedObjects,
  boardNoteMarkdown,
  checkHeight,
  checkLine,
  checkNode,
  checkOf,
  checkText,
  doneOf,
  dueOf,
  hiddenOf,
  hiddenTaskIds,
  hideCategory,
  hideTask,
  imageSize,
  isImageNode,
  logOf,
  loggable,
  markable,
  reconcileHidden,
  textStyleOf,
  toggleCheck,
  unhide,
  withCheck,
  withDone,
  withDue,
  withHiddenMerged,
  withLog,
  withTextStyle,
  absentCategories,
  boardCatKeys,
  pullCategory,
  type LinkedObject,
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
  NOW_KEY,
  NOW_MAX,
  nowOf,
  toggleNow,
  withNow,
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

  it("다시 배치 — 업무 카드의 자리 · 크기만 새로, 완료 표시 · 예정일 · 색은 그대로", () => {
    const a = task(1, { category: "운영" });
    const doc = initialBoard([a]);
    doc.nodes = doc.nodes.map((n) =>
      n.id === taskNodeId(a) ? { ...n, x: 900, y: 900, width: 400, color: "4", cfDone: true, cfDue: "12/10" } : n,
    );
    const card = relayout(doc, [a]).nodes.find((n) => n.id === taskNodeId(a))!;
    expect(card.x).toBeLessThan(100);
    expect(card.width).toBe(initialBoard([a]).nodes.find((n) => n.id === taskNodeId(a))!.width);
    expect(doneOf(card)).toBe(true);
    expect(dueOf(card)).toBe("12/10");
    expect(card.color).toBe("4");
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

  it("후보 — index.md · 브레인스토밍 · 참고 자료 · 보드 메모 · 요청 분석 원본 · 폴더는 뺀다", () => {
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
      entry("요청 분석/2026-12-12 배포 요청/1차 상세 분석.md"),
      entry("요청 분석/2026-12-12 배포 요청/파일별 리포트/01 절차 (docx).md"),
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
    const out = linkedObjects(doc, "task-1");
    expect(out.map((m) => m.id)).toEqual(["m0", "m1", "m2", "m4"]);
    expect(out[1]).toMatchObject({ via: ["근거"], from: null, depth: 1 });
    expect(out[2]).toMatchObject({ from: "m1", depth: 2 });
    // 빈 메모(m3)는 싣지 않지만 그 너머(m4)는 따라간다.
    expect(out[3]).toMatchObject({ from: "m3", depth: 4 });
    // 업무 2 에서는 m2 를 거쳐 사슬을 따라가되 업무 1 카드는 건너지 않는다(m0 은 업무 1 에만 붙어 있다).
    expect(linkedObjects(doc, "task-2").map((m) => m.id)).toEqual(["m2", "other", "m1", "m4"]);
    expect(linkedObjects(doc, "none")).toEqual([]);
    expect(out.every((o) => o.kind === "memo")).toBe(true);
  });

  it("스냅샷 — 표시 줄 · 선 이름 · 사슬", () => {
    const node = (id: string, text: string): CanvasNode => ({ id, type: "text", text, x: 0, y: 0, width: 1, height: 1 });
    const objs: LinkedObject[] = [
      { id: "m1", kind: "memo", node: node("m1", "첫 메모"), via: ["근거"], from: null, depth: 1 },
      { id: "m2", kind: "memo", node: { ...node("m2", "둘째"), cfDue: "12/10" }, via: [], from: "m1", depth: 2 },
    ];
    const text = boardNoteMarkdown("배포 정리", objs, "2026-12-07 09:00");
    expect(text.startsWith(BOARD_MEMO_MARK)).toBe(true);
    expect(isBoardMemoText(text)).toBe(true);
    expect(isBoardMemoText("# 내가 쓴 파일")).toBe(false);
    expect(text).toContain("「배포 정리」");
    expect(text).toContain("## 메모 1 — 근거");
    expect(text).toContain("## 메모 2 (메모 1에서 이어짐)");
    expect(text).toContain("예정일: 12/10");
    expect(text).toContain("이어 둔 것 2개(메모 2)");
  });
});

// ---- 겹침 순서 · 선택 · 정돈 ---------------------------------------------------------------

const box = (id: string, x: number, y: number, w = 100, h = 60, type = "text"): CanvasNode => ({ id, type, x, y, width: w, height: h });

describe("겹침 순서", () => {
  // a · b · c 는 서로 겹치고, far 는 멀리 떨어져 있다. g1 · g2 는 영역.
  const doc: CanvasDoc = {
    nodes: [
      box("g1", 0, 0, 400, 400, "group"),
      box("a", 10, 10),
      box("g2", 500, 0, 300, 300, "group"),
      box("b", 30, 30),
      box("far", 900, 900),
      box("c", 50, 50),
    ],
    edges: [],
  };

  it("맨 앞으로 · 맨 뒤로 — 같은 층 안에서만, 영역 자리는 그대로", () => {
    expect(ids(restack(doc, ["a"], "front"))).toEqual(["g1", "b", "g2", "far", "c", "a"]);
    expect(ids(restack(doc, ["c"], "back"))).toEqual(["g1", "c", "g2", "a", "b", "far"]);
    // 영역은 영역끼리 — 카드 사이로 끼어들지 않는다.
    expect(ids(restack(doc, ["g1"], "front"))).toEqual(["g2", "a", "g1", "b", "far", "c"]);
  });

  it("여러 개 — 고른 것끼리의 순서를 지킨다", () => {
    expect(ids(restack(doc, ["c", "a"], "front"))).toEqual(["g1", "b", "g2", "far", "a", "c"]);
    expect(ids(restack(doc, ["c", "a"], "back"))).toEqual(["g1", "a", "g2", "c", "b", "far"]);
  });

  it("앞으로 · 뒤로 — 겹치는 첫 노드 너머로 한 칸(겹치지 않는 것은 건너뛴다)", () => {
    // b 위에는 far(겹치지 않음) · c(겹침) — c 너머로.
    expect(ids(restack(doc, ["b"], "forward"))).toEqual(["g1", "a", "g2", "far", "c", "b"]);
    // c 아래에는 far(겹치지 않음) · b(겹침) — b 밑으로.
    expect(ids(restack(doc, ["c"], "backward"))).toEqual(["g1", "a", "g2", "c", "b", "far"]);
    // far 는 아무와도 겹치지 않는다 — 그래도 바로 다음 것 너머로 한 칸은 간다.
    expect(ids(restack(doc, ["far"], "forward"))).toEqual(["g1", "a", "g2", "b", "c", "far"]);
  });

  it("이미 맨 위(아래)면 같은 문서 · 메뉴를 끌 수 있게 알린다", () => {
    expect(restack(doc, ["c"], "front")).toBe(doc);
    expect(restack(doc, ["c"], "forward")).toBe(doc);
    expect(restack(doc, ["a"], "back")).toBe(doc);
    expect(restackable(doc, ["c"])).toEqual({ up: false, down: true });
    expect(restackable(doc, ["a"])).toEqual({ up: true, down: false });
    expect(restackable(doc, ["g2"])).toEqual({ up: false, down: true });
    expect(restackable(doc, ["a", "b", "far", "c"])).toEqual({ up: false, down: false });
  });
});

describe("범위 선택 · 옮기기", () => {
  it("영역은 통째로 들어와야, 나머지는 겹치기만 해도", () => {
    const nodes = [box("g", 0, 0, 400, 300, "group"), box("a", 20, 40), box("b", 300, 200)];
    // 영역 안에서 a 만 걸치게 끌었다 — 영역은 안 골라진다.
    expect(marqueeHits(nodes, { x: 50, y: 50, w: 100, h: 100 })).toEqual(["a"]);
    expect(marqueeHits(nodes, { x: -10, y: -10, w: 500, h: 400 })).toEqual(["g", "a", "b"]);
  });

  it("영역은 안에 든 것과, 업무 카드는 서브카드와 함께 간다", () => {
    const t = task(1);
    const doc: CanvasDoc = {
      nodes: [
        box("g", 0, 0, 400, 300, "group"),
        box("in", 20, 40),
        { ...box(taskNodeId(t), 600, 0, 260, 104, "file") },
        { ...box(subNodeId(t, "a.md"), 624, 120, 236, 76, "file") },
      ],
      edges: [],
    };
    expect([...movingSet(doc, ["g"])].sort()).toEqual(["g", "in"]);
    expect([...movingSet(doc, [taskNodeId(t)])].sort()).toEqual([subNodeId(t, "a.md"), taskNodeId(t)].sort());
    const moved = translate(doc, movingSet(doc, ["g"]), 10.4, -5);
    expect(moved.nodes.find((n) => n.id === "in")).toMatchObject({ x: 30, y: 35 });
    expect(moved.nodes.find((n) => n.id === taskNodeId(t))).toMatchObject({ x: 600, y: 0 });
    expect(translate(doc, [], 5, 5)).toBe(doc);
  });
});

describe("격자로 정돈", () => {
  it("보이는 순서(위 → 아래 줄, 줄 안에서 왼쪽 → 오른쪽)로 √n 열, 고른 범위의 왼쪽 위에서", () => {
    const doc: CanvasDoc = {
      nodes: [box("c", 400, 210), box("a", 300, 100), box("b", 520, 120), box("d", 100, 400, 50, 40), box("stay", 0, 0)],
      edges: [],
    };
    const out = arrangeGrid(doc, ["a", "b", "c", "d"], 10);
    const at = (id: string) => out.nodes.find((n) => n.id === id)!;
    // 줄: [a, b](a 의 가운데 130 보다 위에서 시작) · [c] · [d] → a b / c d
    expect(at("a")).toMatchObject({ x: 100, y: 100 });
    expect(at("b")).toMatchObject({ x: 210, y: 100 });
    expect(at("c")).toMatchObject({ x: 100, y: 170 });
    expect(at("d")).toMatchObject({ x: 210, y: 170 });
    expect(at("stay")).toMatchObject({ x: 0, y: 0 });
  });

  it("고른 영역에 든 것은 영역을 따라가고 따로 놓이지 않는다 · 하나면 그대로", () => {
    const doc: CanvasDoc = {
      nodes: [box("g", 500, 500, 200, 200, "group"), box("in", 520, 540), box("m", 0, 0)],
      edges: [],
    };
    const out = arrangeGrid(doc, ["g", "in", "m"], 10);
    const at = (id: string) => out.nodes.find((n) => n.id === id)!;
    // 단위는 m · g(안의 in 과 함께) 둘 — 2열 한 줄, 왼쪽 위(0,0)에서.
    expect(at("m")).toMatchObject({ x: 0, y: 0 });
    expect(at("g")).toMatchObject({ x: 110, y: 0 });
    expect(at("in")).toMatchObject({ x: 130, y: 40 });
    expect(arrangeGrid(doc, ["m"])).toBe(doc);
  });
});

// ---- 자유선 --------------------------------------------------------------------------

describe("자유선", () => {
  it("단순화 — 곧은 줄의 가운데 점은 걷고 꺾인 점 · 양 끝은 남긴다", () => {
    const line = [0, 1, 2, 3, 4].map((i) => ({ x: i * 10, y: 0.2 * (i % 2) }));
    expect(simplifyStroke(line, 1)).toEqual([line[0], line[4]]);
    const bent = [
      { x: 0, y: 0 },
      { x: 5, y: 0.1 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
    ];
    expect(simplifyStroke(bent, 1)).toEqual([bent[0], bent[2], bent[3]]);
  });

  it("노드 — 테두리는 점의 범위 + 굵기 반 + 여유, 점은 정수 왼쪽 위 기준 한 줄 글", () => {
    const n = inkNode(
      [
        { x: 10.25, y: 20 },
        { x: 50, y: 60.5 },
      ],
      4,
      "2",
      "ink1",
    );
    expect(n).toMatchObject({ id: "ink1", type: INK_TYPE, x: 4, y: 14, width: 52, height: 53, inkWidth: 4, color: "2" });
    expect(n.inkPoints).toBe("6.3,6 46,46.5");
    expect(inkPoints(n)).toEqual([
      { x: 6.3, y: 6 },
      { x: 46, y: 46.5 },
    ]);
    // 파일에 쓰고 다시 읽어도 그대로 — 좌표가 정수라 반올림에 어긋나지 않는다.
    const back = parseCanvas(serializeCanvas({ nodes: [n], edges: [] }))!;
    expect(back.nodes[0]).toEqual(n);
    expect(canLink(n)).toBe(false);
  });

  it("굵기를 바꿔도 점의 자리는 그대로 · 여유만 다시", () => {
    const n = inkNode(
      [
        { x: 100, y: 100 },
        { x: 140, y: 120 },
      ],
      2,
      undefined,
      "ink2",
    );
    const abs = (m: CanvasNode) => inkPoints(m).map((p) => ({ x: p.x + m.x, y: p.y + m.y }));
    const thick = restrokeInk({ ...n, keep: 1 }, 8);
    expect(thick).toMatchObject({ id: "ink2", inkWidth: 8, keep: 1 });
    expect(thick.width).toBeGreaterThan(n.width);
    expect(abs(thick)).toEqual(abs(n));
  });

  it("경로 — 점 둘은 직선, 셋부터 가운데를 지나는 곡선", () => {
    expect(inkPath([])).toBe("");
    expect(inkPath([{ x: 1, y: 2 }])).toBe("M1,2 L1,2");
    expect(
      inkPath([
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 10 },
      ]),
    ).toBe("M0,0 Q10,0 10,5 L10,10");
  });
});

// ---- 인라인 템플릿 카드 · 메모 한 줄 ------------------------------------------------------------

describe("인라인 템플릿 카드", () => {
  const tpl = { id: "tpl-1", name: "DNS 매핑", pattern: "DNS 서버에 {도메인} 을 {IP:ip} 에 맵핑" };

  it("새 카드 — 텍스트 노드(Obsidian 에서도 문장), 칸은 비고 기록 전", () => {
    const n = inlineNode(tpl, { x: 300, y: 200 });
    expect(n.type).toBe("text");
    expect(isInlineNode(n)).toBe(true);
    expect(inlineOf(n)).toEqual({ tpl: "tpl-1", vals: {}, note: "", entry: null, day: null });
    expect(n.text).toBe("⚡ DNS 매핑\n\nDNS 서버에 {도메인} 을 {IP} 에 맵핑");
    expect(n).toMatchObject({ x: 180, y: 180 });
  });

  it("값을 채우면 글도 다시 — 키를 잃은 카드 · 모양이 틀린 값은 메모로 돌아간다", () => {
    const n = inlineNode(tpl, { x: 0, y: 0 });
    const done = withInline(n, { tpl: "tpl-1", vals: { 도메인: "a.com", IP: "1.2.3.4" }, note: "요청: 김", entry: 7, day: "2026-12-07" }, tpl);
    expect(done.text).toBe(inlineCardText("DNS 매핑", "DNS 서버에 a.com 을 1.2.3.4 에 맵핑", "요청: 김"));
    expect(inlineOf(done)).toMatchObject({ entry: 7, day: "2026-12-07", vals: { 도메인: "a.com" } });
    const lost = { ...done };
    delete lost.cfInline;
    expect(isInlineNode(lost)).toBe(false);
    expect(isInlineNode({ ...done, cfInline: { vals: {} } })).toBe(false);
    expect(isInlineNode({ ...done, id: "plain" })).toBe(false);
  });

  it("카테고리 영역 안에 놓으면 이름표 아래로, 영역을 늘려 그 열과 함께 간다", () => {
    const g: CanvasNode = { id: `${CAT_PREFIX}infra`, type: "group", label: "infra", x: 0, y: 0, width: 300, height: 200 };
    const doc: CanvasDoc = { nodes: [g], edges: [] };
    const out = dropCard(doc, inlineNode(tpl, { x: 100, y: 150 }), { x: 100, y: 150 });
    const card = out.nodes[1];
    const grown = out.nodes.find((n) => n.id === g.id)!;
    expect(card.x).toBeGreaterThanOrEqual(20);
    expect(grown.width * grown.height).toBeGreaterThan(300 * 200);
    expect(contained(out, grown).map((n) => n.id)).toContain(card.id);
  });

  it("업무에 이으면 이은 오브젝트로 싣고, 그 너머의 사슬도 따라간다", () => {
    const t = task(1);
    const card = withInline(inlineNode(tpl, { x: 0, y: 300 }), { tpl: "tpl-1", vals: {}, note: "", entry: null, day: null }, tpl);
    const doc: CanvasDoc = {
      nodes: [{ ...box(taskNodeId(t), 0, 0, 260, 104, "file") }, card, { ...box("memo", 400, 300), text: "메모" }],
      edges: [
        { id: "e1", fromNode: taskNodeId(t), toNode: card.id },
        { id: "e2", fromNode: card.id, toNode: "memo" },
      ],
    };
    expect(linkedObjects(doc, t.id).map((o) => [o.id, o.kind])).toEqual([
      [card.id, "inline"],
      ["memo", "memo"],
    ]);
  });
});

describe("메모 → 오늘의 한일 한 줄", () => {
  it("첫 줄이 제목(제목 표시 · 목록 기호를 걷고), 나머지가 내용", () => {
    expect(memoLine("## 장애 공유\n\n- 원인: DNS\n- 조치: 재시작\n")).toEqual({ title: "장애 공유", body: "- 원인: DNS\n- 조치: 재시작" });
    expect(memoLine("\n  - [ ] 회의록 정리  ")).toEqual({ title: "회의록 정리", body: "" });
    expect(memoLine("   \n")).toEqual({ title: "", body: "" });
    expect(memoLine(undefined)).toEqual({ title: "", body: "" });
  });
});

// ---- 체크리스트 · 예정일 · 글자 · 기록 링크 · 그림 ------------------------------------------

describe("체크리스트", () => {
  it("여러 건 — 제목 · 항목 왕복, 빈 항목은 걷고 항목이 늘면 카드를 늘린다", () => {
    const n = checkNode("many", { x: 200, y: 100 });
    expect(n.id.startsWith("cf-chk-")).toBe(true);
    expect(checkOf(n)).toEqual({ mode: "many", title: "", items: [] });
    const filled = withCheck(n, {
      mode: "many",
      title: "배포 전 확인",
      items: [
        { text: "백업", done: true },
        { text: "  ", done: false },
        { text: "공지", done: false },
        { text: "롤백 계획", done: false },
        { text: "모니터링", done: false },
      ],
    });
    expect(filled.text).toBe("배포 전 확인\n\n- [x] 백업\n- [ ] 공지\n- [ ] 롤백 계획\n- [ ] 모니터링");
    expect(checkOf(filled)).toMatchObject({ title: "배포 전 확인", items: [{ text: "백업", done: true }, { text: "공지" }, {}, {}] });
    expect(filled.height).toBe(checkHeight({ mode: "many", items: new Array(4) }));
    // 손으로 키운 카드는 줄이지 않는다.
    expect(withCheck({ ...filled, height: 900 }, checkOf(filled)!).height).toBe(900);
  });

  it("체크 — 그 항목만 뒤집고 글도 다시 쓴다", () => {
    const n = withCheck(checkNode("many", { x: 0, y: 0 }), { mode: "many", title: "", items: [{ text: "a", done: false }, { text: "b", done: false }] });
    const t = toggleCheck(n, 1);
    expect(t.text).toBe("- [ ] a\n- [x] b");
    expect(toggleCheck(t, 1).text).toBe("- [ ] a\n- [ ] b");
    expect(toggleCheck(t, 9)).toBe(t);
  });

  it("Obsidian 에서 덧붙인 평범한 줄 · 목록도 항목으로, 제목 표시는 걷는다 · 키를 잃으면 메모", () => {
    const n: CanvasNode = { ...checkNode("many", { x: 0, y: 0 }), text: "## 할 일\n- [X] 하나\n- 둘\n셋" };
    expect(checkOf(n)).toEqual({
      mode: "many",
      title: "할 일",
      items: [
        { text: "하나", done: true },
        { text: "둘", done: false },
        { text: "셋", done: false },
      ],
    });
    const lost = { ...n };
    delete lost.cfCheck;
    expect(checkOf(lost)).toBeNull();
    expect(checkOf({ ...n, id: "plain" })).toBeNull();
  });

  it("한 건 — 제목 없이 한 줄 · 오늘의 한일 줄", () => {
    const one = withCheck(checkNode("one", { x: 0, y: 0 }), { mode: "one", title: "무시", items: [{ text: "견적 회신", done: true }] });
    expect(one.text).toBe("- [x] 견적 회신");
    expect(checkLine(checkOf(one)!)).toEqual({ title: "견적 회신", body: "[x] 완료" });
    const many = checkOf({ ...checkNode("many", { x: 0, y: 0 }), text: "- [ ] a\n- [x] b" })!;
    expect(checkLine(many)).toEqual({ title: "a", body: "[ ] a\n[x] b" });
    expect(checkText({ mode: "many", title: "제목", items: [] })).toBe("제목");
  });
});

describe("예정일 · 글자 · 기록 링크", () => {
  it("예정일 — 형식 없이 다듬어 40자까지, 빈 글이면 뗀다", () => {
    const n = box("m", 0, 0);
    const d = withDue(n, "  12/10 오전  ");
    expect(dueOf(d)).toBe("12/10 오전");
    expect(dueOf(withDue(n, "가".repeat(60)))).toHaveLength(40);
    expect("cfDue" in withDue(d, "  ")).toBe(false);
    expect(dueOf(withDue(d, null))).toBeNull();
  });

  it("글자 — 보통 · 기본색은 키를 두지 않고, 모르는 색은 버린다", () => {
    const n = withTextStyle(box("m", 0, 0), { size: "xl", color: "red" });
    expect(textStyleOf(n)).toEqual({ size: "xl", color: "red", bold: false });
    const back = withTextStyle(n, { size: "m", color: null });
    expect("cfTextSize" in back || "cfTextColor" in back).toBe(false);
    expect(textStyleOf({ cfTextSize: "huge", cfTextColor: "pink" })).toEqual({ size: "m", color: null, bold: false });
    // 메모 전체 굵게 — 켜면 `cfTextBold: true`, 끄면 키를 지운다. 크기 · 색은 그대로.
    const bold = withTextStyle(n, { bold: true });
    expect(bold.cfTextBold).toBe(true);
    expect(textStyleOf(bold)).toEqual({ size: "xl", color: "red", bold: true });
    expect("cfTextBold" in withTextStyle(bold, { bold: false })).toBe(false);
    expect(textStyleOf({ cfTextBold: "yes" }).bold).toBe(false);
  });

  it("기록 링크 — 하루에 하나, 오래된 날부터 · 인라인 카드의 옛 entry/day 도 읽고 새 등록으로 맞춘다", () => {
    const tpl = { id: "tpl-1", name: "DNS", pattern: "{a}" };
    const old = withInline(inlineNode(tpl, { x: 0, y: 0 }), { tpl: "tpl-1", vals: {}, note: "", entry: 3, day: "2026-12-01" });
    expect(logOf(old)).toEqual([{ day: "2026-12-01", entry: 3 }]);
    const a = withLog(old, { day: "2026-12-08", entry: 10 });
    expect(logOf(a)).toEqual([
      { day: "2026-12-01", entry: 3 },
      { day: "2026-12-08", entry: 10 },
    ]);
    expect(inlineOf(a)).toMatchObject({ entry: 10, day: "2026-12-08" });
    // 같은 날 다시 등록하면 그날 것을 바꾼다.
    expect(logOf(withLog(a, { day: "2026-12-08", entry: 11 })).map((l) => l.entry)).toEqual([3, 11]);
    expect(logOf({ ...box("m", 0, 0), cfLog: [{ day: "어제", entry: 1 }, { day: "2026-12-02", entry: "x" }, null] })).toEqual([]);
  });

  it("완료 표시 — 켜면 cfDone: true, 끄면 키를 두지 않는다. 참이 아닌 값은 표시가 아니다", () => {
    const n = box("m", 0, 0);
    expect(doneOf(n)).toBe(false);
    const d = withDone(n, true);
    expect(d.cfDone).toBe(true);
    expect(doneOf(d)).toBe(true);
    expect("cfDone" in withDone(d, false)).toBe(false);
    expect(doneOf({ ...n, cfDone: "yes" })).toBe(false);
    // 되읽어도 남는다.
    const back = parseCanvas(serializeCanvas({ nodes: [d], edges: [] }))!;
    expect(doneOf(back.nodes[0])).toBe(true);
  });

  it("완료 표시할 수 있는 카드 — 등록할 수 있는 카드와 같다(영역 · 그림 · 자유선은 아니다)", () => {
    const t = task(1);
    expect(markable(box(taskNodeId(t), 0, 0, 260, 104, "file"))).toBe(true);
    expect(markable(box(subNodeId(t, "a.md"), 0, 0, 260, 76, "file"))).toBe(true);
    expect(markable(box("m", 0, 0))).toBe(true);
    expect(markable(checkNode("one", { x: 0, y: 0 }))).toBe(true);
    expect(markable(inlineNode({ id: "t", name: "n", pattern: "p" }, { x: 0, y: 0 }))).toBe(true);
    expect(markable(box("g", 0, 0, 100, 100, "group"))).toBe(false);
    expect(markable({ ...box("img", 0, 0, 100, 100, "file"), file: "업무 보드 이미지/a.png" })).toBe(false);
    expect(markable(inkNode([{ x: 0, y: 0 }, { x: 10, y: 10 }], 2))).toBe(false);
  });

  it("등록할 수 있는 카드 — 업무 · 서브업무 · 메모 · 체크리스트 · 인라인, 영역 · 그림은 아니다", () => {
    const t = task(1);
    expect(loggable(box(taskNodeId(t), 0, 0, 260, 104, "file"))).toBe("task");
    expect(loggable(box(subNodeId(t, "a.md"), 0, 0, 260, 76, "file"))).toBe("sub");
    expect(loggable(box("m", 0, 0))).toBe("memo");
    expect(loggable(checkNode("one", { x: 0, y: 0 }))).toBe("check");
    expect(loggable(inlineNode({ id: "t", name: "n", pattern: "p" }, { x: 0, y: 0 }))).toBe("inline");
    expect(loggable(box("g", 0, 0, 100, 100, "group"))).toBeNull();
    expect(loggable({ ...box("img", 0, 0, 100, 100, "file"), file: "업무 보드 이미지/a.png" })).toBeNull();
  });
});

describe("크기 — Shift 로 비율 고정", () => {
  const r = { x: 0, y: 0, w: 200, h: 100 };
  it("모서리는 더 많이 끈 축을 따르고 반대 모서리를 붙박는다", () => {
    expect(resizeRect(r, "se", 100, 10, [24, 24], true)).toEqual({ x: 0, y: 0, w: 300, h: 150 });
    expect(resizeRect(r, "nw", 10, -50, [24, 24], true)).toEqual({ x: -100, y: -50, w: 300, h: 150 });
  });
  it("변을 끌면 다른 축이 비율대로 따라온다(가운데 붙박이) · 최소 크기도 비율대로", () => {
    expect(resizeRect(r, "e", 200, 0, [24, 24], true)).toEqual({ x: 0, y: -50, w: 400, h: 200 });
    expect(resizeRect(r, "s", 0, -90, [24, 24], true)).toEqual({ x: 76, y: 0, w: 48, h: 24 });
    // 끄지 않으면 지금처럼 비율 무관.
    expect(resizeRect(r, "e", 200, 0, [24, 24])).toEqual({ x: 0, y: 0, w: 400, h: 100 });
  });
});

describe("그림 카드", () => {
  it("업무 · 서브업무가 아닌 그림 파일 노드 · 처음 크기는 긴 변 480 까지", () => {
    const t = task(1);
    expect(isImageNode({ id: "a", type: "file", file: "업무 보드 이미지/x.png" })).toBe(true);
    expect(isImageNode({ id: "a", type: "file", file: "문서.pdf" })).toBe(false);
    expect(isImageNode({ id: subNodeId(t, "그림.png"), type: "file", file: "Tasks/x/그림.png" })).toBe(false);
    expect(imageSize(1920, 1080)).toEqual({ w: 480, h: 270 });
    expect(imageSize(100, 50)).toEqual({ w: 100, h: 50 });
  });
});

// ---- 이은 오브젝트 · 숨기기 ------------------------------------------------------------------

describe("이은 오브젝트", () => {
  const card = (t: TaskMeta, y = 0) => box(taskNodeId(t), 0, y, 260, 104, "file");
  const img = (id: string, y: number): CanvasNode => ({ ...box(id, 400, y, 200, 100, "file"), file: `업무 보드 이미지/${id}.png` });

  it("그림 · 체크리스트를 거쳐 가며 모으고, 다른 업무 · 서브업무 · 영역에서 멈춘다", () => {
    const a = task(1);
    const b = task(2);
    const chk = withCheck(checkNode("many", { x: 400, y: 200 }), { mode: "many", title: "점검", items: [{ text: "a", done: false }] });
    const doc: CanvasDoc = {
      nodes: [
        card(a),
        card(b, 600),
        img("i1", 0),
        chk,
        { ...box("m", 400, 400), text: "그림 너머 메모" },
        box(subNodeId(b, "s.md"), 0, 720, 236, 76, "file"),
        box("g", 800, 0, 300, 300, "group"),
        { ...box("past", 800, 400), text: "업무 2 너머" },
      ],
      edges: [
        { id: "e1", fromNode: taskNodeId(a), toNode: "i1", label: "화면" },
        { id: "e2", fromNode: "i1", toNode: chk.id },
        { id: "e3", fromNode: chk.id, toNode: "m" },
        { id: "e4", fromNode: "m", toNode: taskNodeId(b) },
        { id: "e5", fromNode: taskNodeId(b), toNode: "past" },
        { id: "e6", fromNode: "i1", toNode: "g" },
        { id: "e7", fromNode: "m", toNode: subNodeId(b, "s.md") },
      ],
    };
    const out = linkedObjects(doc, a.id);
    expect(out.map((o) => [o.id, o.kind, o.depth])).toEqual([
      ["i1", "image", 1],
      [chk.id, "check", 2],
      ["m", "memo", 3],
    ]);
    const md = boardNoteMarkdown(a.title, out, "2026-12-08 10:00", new Map([["i1", "업무 보드 이미지/i1.png"]]));
    expect(md).toContain("## 이미지 1 — 화면");
    expect(md).toContain("![](업무%20보드%20이미지/i1.png)");
    expect(md).toContain("## 체크리스트 1 (이미지 1에서 이어짐)\n\n점검\n\n- [ ] a");
    expect(md).toContain("## 메모 1 (체크리스트 1에서 이어짐)");
    expect(md).toContain("(메모 1 · 체크리스트 1 · 이미지 1)");
    // 옮기지 못한 그림은 원래 경로를 적는다.
    expect(boardNoteMarkdown(a.title, out, "x")).toContain("그림 파일을 옮기지 못했다 — 보드의 `업무 보드 이미지/i1.png`");
  });
});

describe("숨기기", () => {
  const card = (t: TaskMeta, x = 0, y = 0) => box(taskNodeId(t), x, y, 260, 104, "file");
  const memo = (id: string, x: number, y: number, text = id) => ({ ...box(id, x, y), text });

  function board() {
    const a = task(1, { category: "인프라/DNS" });
    const b = task(2, { category: "개발" });
    const doc: CanvasDoc = {
      nodes: [
        card(a),
        box(subNodeId(a, "s.md"), 24, 112, 236, 76, "file"),
        card(b, 600),
        memo("mine", 300, 0),
        memo("chain", 300, 200),
        memo("shared", 300, 400),
        memo("free", 900, 900),
      ],
      edges: [
        { id: "e1", fromNode: taskNodeId(a), toNode: "mine" },
        { id: "e2", fromNode: "mine", toNode: "chain" },
        { id: "e3", fromNode: taskNodeId(a), toNode: "shared" },
        { id: "e4", fromNode: "shared", toNode: taskNodeId(b) },
      ],
    };
    return { a, b, doc };
  }

  it("업무 — 카드 · 서브업무 · 이은 사슬을 옮기고, 다른 업무에도 이어진 것은 남긴다 · 되돌리면 제자리", () => {
    const { a, b, doc } = board();
    const hid = hideTask(doc, a.id, a.title, "2026-12-08 10:00");
    expect(ids(hid)).toEqual([taskNodeId(b), "shared", "free"]);
    expect(hid.edges.map((e) => e.id)).toEqual(["e4"]);
    const [h] = hiddenOf(hid);
    expect(h).toMatchObject({ kind: "task", key: a.id, label: a.title });
    expect(h.nodes.map((n) => n.id).sort()).toEqual([taskNodeId(a), subNodeId(a, "s.md"), "chain", "mine"].sort());
    expect(h.edges.map((e) => e.id).sort()).toEqual(["e1", "e2", "e3"]);
    // 파일로 왕복해도 남고, 동기화가 숨긴 업무의 카드를 다시 놓지 않는다.
    const again = parseCanvas(serializeCanvas(hid))!;
    expect(hiddenOf(again)).toHaveLength(1);
    const skip = hiddenTaskIds(again, [a, b]);
    expect([...skip]).toEqual([a.id]);
    expect(syncTasks(again, [a, b], false, { skip }).added).toEqual([]);
    expect(syncTasks(again, [a, b], false).added).toEqual([taskNodeId(a)]);
    // 합친 문서에서는 숨긴 업무의 오브젝트도 찾는다.
    expect(linkedObjects(withHiddenMerged(again), a.id).map((o) => o.id)).toEqual(["mine", "shared", "chain"]);
    const back = unhide(again, "task", a.id);
    expect(hiddenOf(back)).toEqual([]);
    expect("cfHidden" in back).toBe(false);
    expect(new Set(ids(back))).toEqual(new Set(ids(doc)));
    expect(back.edges.map((e) => e.id).sort()).toEqual(["e1", "e2", "e3", "e4"]);
  });

  it("카테고리 — 영역과 그 안의 것, 영역 밖 카드까지 · 다른 카테고리 카드는 남기고 개별 숨김은 합친다", () => {
    const a = task(1, { category: "인프라/DNS" });
    const a2 = task(3, { category: "인프라" });
    const b = task(2, { category: "개발" });
    const g: CanvasNode = { id: `${CAT_PREFIX}${encodeURIComponent("인프라")}`, type: "group", label: "인프라", x: -20, y: -40, width: 700, height: 400 };
    let doc: CanvasDoc = {
      nodes: [g, card(a), card(b, 300, 0), memo("inside", 0, 200), card(a2, 2000, 2000), memo("a2memo", 2400, 2000)],
      edges: [{ id: "e1", fromNode: taskNodeId(a2), toNode: "a2memo" }],
    };
    doc = hideTask(doc, a2.id, a2.title, "t0");
    const hid = hideCategory(doc, "인프라", "인프라", [a, a2, b], "t1");
    expect(ids(hid)).toEqual([taskNodeId(b)]);
    const list = hiddenOf(hid);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ kind: "cat", key: "인프라", label: "인프라" });
    expect(list[0].nodes.map((n) => n.id).sort()).toEqual([g.id, taskNodeId(a), taskNodeId(a2), "a2memo", "inside"].sort());
    expect([...hiddenTaskIds(hid, [a, a2, b])].sort()).toEqual([a.id, a2.id].sort());
    // 새로 생긴 그 카테고리 업무도 카드를 놓지 않는다.
    const c = task(4, { category: "인프라/LB" });
    expect(hiddenTaskIds(hid, [a, a2, b, c]).has(c.id)).toBe(true);
    const back = unhide(hid, "cat", "인프라");
    expect(back.nodes[0].id).toBe(g.id);
    expect(back.edges.map((e) => e.id)).toEqual(["e1"]);
  });

  it("맞추기 — 숨긴 업무를 완료하면 목록에서 빼고 함께 숨긴 메모는 보드로 · 목록을 못 믿으면 그대로", () => {
    const { a, b, doc } = board();
    const hid = hideTask(doc, a.id, a.title, "t");
    expect(reconcileHidden(hid, [b], () => false)).toEqual({ doc: hid, changed: false });
    const { doc: out, changed } = reconcileHidden(hid, [b], () => true);
    expect(changed).toBe(true);
    expect(hiddenOf(out)).toEqual([]);
    expect(ids(out).sort()).toEqual([taskNodeId(b), "shared", "free", "mine", "chain"].sort());
    expect(out.edges.map((e) => e.id).sort()).toEqual(["e2", "e4"]);
  });

  it("맞추기 — 카테고리를 바꿔 숨긴 카테고리로 들어가면 그 항목으로, 나오면 보드로", () => {
    const a = task(1, { category: "인프라" });
    const b = task(2, { category: "개발" });
    const doc: CanvasDoc = { nodes: [card(a), card(b, 600), memo("bm", 900, 600)], edges: [{ id: "e", fromNode: taskNodeId(b), toNode: "bm" }] };
    const hid = hideCategory(doc, "인프라", "인프라", [a, b], "t");
    const moved = { ...b, category: "인프라/웹" };
    const inn = reconcileHidden(hid, [a, moved], () => true).doc;
    expect(ids(inn)).toEqual([]);
    expect(hiddenOf(inn)[0].nodes.map((n) => n.id).sort()).toEqual([taskNodeId(a), taskNodeId(b), "bm"].sort());
    const outDoc = reconcileHidden(inn, [a, b], () => true).doc;
    expect(ids(outDoc).sort()).toEqual([taskNodeId(b), "bm"].sort());
    expect(outDoc.edges.map((e) => e.id)).toEqual(["e"]);
    expect(hiddenOf(outDoc)[0].nodes.map((n) => n.id)).toEqual([taskNodeId(a)]);
    // 카테고리의 업무가 모두 끝나면 항목도 걷는다.
    const done = reconcileHidden(outDoc, [b], () => true).doc;
    expect(hiddenOf(done)).toEqual([]);
  });
});

describe("보드에 없는 카테고리 가져오기", () => {
  const card = (t: TaskMeta, x = 0, y = 0) => box(taskNodeId(t), x, y, 260, 104, "file");
  const area = (top: string, x: number, y: number, w = 300, h = 400): CanvasNode => ({
    id: `${CAT_PREFIX}${encodeURIComponent(top.toLowerCase())}`,
    type: "group",
    label: top,
    x,
    y,
    width: w,
    height: h,
  });

  it("목록 — 영역 없는 카테고리만, 진행 중이 있는 것부터 · 끝난 카테고리 · 숨긴 카테고리 · 미분류는 업무가 있을 때만", () => {
    const a = task(1, { category: "인프라/DNS" });
    const b = task(2, { category: "개발" });
    const c = task(3, { category: "개발", status: "on-hold" });
    const d = task(4, { category: "보안" });
    const done = task(5, { category: "교육", status: "completed" });
    const doc: CanvasDoc = { nodes: [area("인프라", 0, 0), card(a, 20, 40), card(b, 900, 0), card(c, 900, 120), card(d, 900, 240)], edges: [] };
    const hid = { ...doc, cfHidden: [{ kind: "cat", key: "보안", label: "보안", at: "t", nodes: [card(d)], edges: [] }] };
    hid.nodes = hid.nodes.filter((n) => n.id !== taskNodeId(d));
    const list = absentCategories(hid, [a, b, c, d, done], [a, b, c, d]);
    expect(list.map((r) => r.key)).toEqual(["개발", "보안", "교육"]);
    expect(list[0]).toEqual({ key: "개발", label: "개발", run: 1, hold: 1, hidden: false });
    expect(list[1].hidden).toBe(true);
    expect(list[2]).toMatchObject({ run: 0, hold: 0 });
    // 미분류 — 보드에 오르는 업무가 있을 때만, 이름은 비어 있다(화면이 "미분류" 로 적는다).
    const none = task(6);
    expect(absentCategories(doc, [none], [none]).map((r) => r.key)).toContain("");
    expect(absentCategories(doc, [none], []).map((r) => r.key)).not.toContain("");
    expect(boardCatKeys(doc)).toEqual(new Set(["인프라"]));
  });

  it("흩어진 카드와 다른 카테고리 영역 안의 카드를 모은다 · 사용자 영역 안의 카드는 둔다 · 서브업무는 부모 아래로", () => {
    const loose = task(1, { category: "개발/웹" });
    const stray = task(2, { category: "개발" });
    const kept = task(3, { category: "개발" });
    const other = task(4, { category: "인프라" });
    const userBox: CanvasNode = { id: "mine", type: "group", label: "내 묶음", x: 2000, y: 0, width: 400, height: 300 };
    const sub: CanvasNode = { id: subNodeId(loose, "회의록.md"), type: "file", file: subFile(loose, "회의록.md"), x: 1200, y: 200, width: 236, height: 76 };
    const doc: CanvasDoc = {
      nodes: [area("인프라", 0, 0), card(other, 20, 40), card(stray, 20, 160), userBox, card(kept, 2020, 40), card(loose, 1200, 0), sub],
      edges: [],
    };
    const { doc: out, groupId, moved } = pullCategory(doc, "개발", "개발", [loose, stray, kept, other]);
    const g = out.nodes.find((n) => n.id === groupId)!;
    expect(out.nodes[0].id).toBe(groupId);
    expect(g).toMatchObject({ type: "group", label: "개발" });
    expect(moved.sort()).toEqual([taskNodeId(loose), sub.id, taskNodeId(stray)].sort());
    const at = (id: string) => out.nodes.find((n) => n.id === id)!;
    // 목록 순서대로 쌓이고 모두 새 영역 안에 든다 — 서브업무는 부모 바로 아래, 들여서.
    expect(at(taskNodeId(loose)).y).toBeLessThan(at(sub.id).y);
    expect(at(sub.id).y).toBeLessThan(at(taskNodeId(stray)).y);
    expect(at(sub.id).x).toBe(at(taskNodeId(loose)).x + 24);
    for (const id of moved) expect(contained(out, g).map((n) => n.id)).toContain(id);
    // 사용자 영역 안의 카드 · 다른 카테고리 카드는 그대로.
    expect(at(taskNodeId(kept))).toEqual(card(kept, 2020, 40));
    expect(at(taskNodeId(other))).toEqual(card(other, 20, 40));
    // 새 영역은 옮기지 않은 것들의 오른쪽 — 겹치지 않는다.
    expect(g.x).toBeGreaterThanOrEqual(2400);
    // 두 번 가져와도 그대로.
    expect(pullCategory(out, "개발", "개발", [loose, stray, kept, other]).doc).toBe(out);
  });

  it("끌어 놓은 점에 이름표 가운데가 오고 · 업무가 없으면 빈 영역 · 미분류 키", () => {
    const a = task(1, { category: "교육" });
    const doc: CanvasDoc = { nodes: [card(a, 500, 500)], edges: [] };
    const { doc: out, groupId } = pullCategory(doc, "교육", "교육", [a], { x: 1000, y: 100 });
    const g = out.nodes.find((n) => n.id === groupId)!;
    expect(g.x + g.width / 2).toBeCloseTo(1000, 0);
    expect(g.y).toBe(100 - 18);
    const empty = pullCategory({ nodes: [], edges: [] }, "보안", "보안", []);
    expect(empty.moved).toEqual([]);
    expect(empty.doc.nodes[0]).toMatchObject({ type: "group", label: "보안", height: 36 + CARD_H + 20 });
    expect(catKeyOf(pullCategory({ nodes: [], edges: [] }, "", "", []).doc.nodes[0])).toBe("");
  });
});
describe("지금 하는 업무 — cfNow", () => {
  const a = task(1);
  const b = task(2);
  const c = task(3);
  const d = task(4);
  const node = (t: TaskMeta, x = 0): CanvasNode => ({ id: taskNodeId(t), type: "file", file: `x/${t.id}.md`, x, y: 0, width: 260, height: 104 });
  const sub: CanvasNode = { id: subNodeId(a, "회의록.md"), type: "file", file: subFile(a, "회의록.md"), x: 0, y: 120, width: 236, height: 76 };
  const memo: CanvasNode = { id: "m1", type: "text", text: "메모", x: 0, y: 300, width: 200, height: 80 };
  const base: CanvasDoc = { nodes: [node(a), node(b, 300), node(c, 600), node(d, 900), sub, memo], edges: [] };

  it("업무 · 서브업무 카드를 넣고 빼고, 메모는 넣지 않는다", () => {
    let doc = toggleNow(base, taskNodeId(a), true).doc;
    doc = toggleNow(doc, sub.id, true).doc;
    expect(nowOf(doc)).toEqual([taskNodeId(a), sub.id]);
    expect(toggleNow(doc, "m1", true).doc).toBe(doc);
    const off = toggleNow(doc, taskNodeId(a), false).doc;
    expect(nowOf(off)).toEqual([sub.id]);
    // 이미 든 것을 또 넣거나 없는 것을 빼면 같은 문서.
    expect(toggleNow(off, sub.id, true).doc).toBe(off);
    expect(toggleNow(off, taskNodeId(b), false).doc).toBe(off);
    // 다 빼면 키도 없다 — 파일을 어지럽히지 않게.
    expect(NOW_KEY in toggleNow(off, sub.id, false).doc).toBe(false);
  });

  it(`${NOW_MAX}장까지 — 넘치면 full 이고 그대로`, () => {
    let doc = base;
    for (const t of [a, b, c]) doc = toggleNow(doc, taskNodeId(t), true).doc;
    const r = toggleNow(doc, taskNodeId(d), true);
    expect(r.full).toBe(true);
    expect(r.doc).toBe(doc);
    expect(nowOf(doc)).toHaveLength(NOW_MAX);
  });

  it("문서에 없는 카드 · 중복 · 모양이 틀린 값은 읽을 때 걸러지고, 고칠 때 걷힌다", () => {
    const doc: CanvasDoc = { ...base, [NOW_KEY]: ["gone", taskNodeId(b), taskNodeId(b), 3, "m1", taskNodeId(c)] };
    expect(nowOf(doc)).toEqual([taskNodeId(b), taskNodeId(c)]);
    expect(nowOf({ ...base, [NOW_KEY]: "x" })).toEqual([]);
    const next = toggleNow(doc, taskNodeId(a), true).doc;
    expect(next[NOW_KEY]).toEqual([taskNodeId(b), taskNodeId(c), taskNodeId(a)]);
    expect(withNow(base, [taskNodeId(a), taskNodeId(a)])[NOW_KEY]).toEqual([taskNodeId(a)]);
  });
});
