/**
 * 업무 보드 — Vault 루트의 `업무 보드.canvas`(JSON Canvas 1.0, Obsidian 캔버스와 같은 파일).
 *
 * **왜 .canvas 인가.** 이 앱의 약속은 "Obsidian 에서 보이는 것이 앱에서 보이는 것" 이다. 보드를 앱만 아는
 * 형식으로 두면 Obsidian 에서는 보이지 않고, 앱이 없는 PC 에서는 배치가 사라진다. JSON Canvas 는 Obsidian 이
 * 그대로 여는 열린 형식이라 업무 카드는 그 업무의 `index.md` 를 가리키는 파일 카드가 된다.
 *
 * 보드는 업무 목록의 **보기**다. 자리 · 크기 · 메모 · 영역 · 선은 이 파일에만 있고 업무 리스트 순서(`order`)와
 * 무관하다. 업무 카드의 내용(제목 · 상태 · 카테고리)은 늘 스토어의 업무에서 그린다 — 파일에는 어느 업무인지
 * (`id`)와 경로(`file`)만 있다.
 *
 * 이 모듈은 순수 함수만 둔다(테스트 `board.test.ts`). 그리기 · 조작은 `components/BoardCanvas.tsx`.
 */
import type { TaskMeta } from "./api";
import { normalizeStatus } from "./design";

export const BOARD_FILE = "업무 보드.canvas";
/** 업무 카드의 노드 id 접두사 — 업무 id 로 카드를 찾는다(업무명이 바뀌어 폴더가 옮겨도 따라간다). */
export const TASK_PREFIX = "cf-task-";
/** 첫 배치 · [다시 배치] 가 만드는 카테고리 영역의 id 접두사. 다시 배치할 때 이것만 새로 짓는다. */
export const CAT_PREFIX = "cf-cat-";

export type Side = "top" | "right" | "bottom" | "left";
export type End = "none" | "arrow";

/** JSON Canvas 노드. 모르는 키는 그대로 들고 다닌다(다시 쓸 때 잃지 않게). */
export interface CanvasNode {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
  text?: string;
  file?: string;
  url?: string;
  label?: string;
  [key: string]: unknown;
}

export interface CanvasEdge {
  id: string;
  fromNode: string;
  toNode: string;
  fromSide?: Side;
  toSide?: Side;
  fromEnd?: End;
  toEnd?: End;
  color?: string;
  label?: string;
  [key: string]: unknown;
}

export interface CanvasDoc {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  [key: string]: unknown;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const CARD_W = 260;
export const CARD_H = 104;
export const NOTE_W = 220;
export const NOTE_H = 120;
const GAP = 16;
const PAD = 20;
/** 영역 머리(이름) 몫. */
const HEAD = 36;
const COL_GAP = 48;

/** 프리셋 색(JSON Canvas `"1"`–`"6"`)을 앱의 색으로. 직접 고른 `#rrggbb` 는 그대로 쓴다. */
export const PRESETS: Record<string, { name: string; bd: string; bg: string }> = {
  "1": { name: "빨강", bd: "#e0705a", bg: "#fdf0ec" },
  "2": { name: "주황", bd: "#e0a955", bg: "#fdf5e8" },
  "3": { name: "노랑", bd: "#d4b83c", bg: "#fcf8e1" },
  "4": { name: "초록", bd: "#5fbf8d", bg: "#ecf7f1" },
  "5": { name: "청록", bd: "#5fb3c9", bg: "#eaf5f8" },
  "6": { name: "보라", bd: "#a78bfa", bg: "#f3effe" },
};

export function colorOf(color: string | undefined): { bd: string; bg: string } | null {
  if (!color) return null;
  if (PRESETS[color]) return PRESETS[color];
  if (/^#[0-9a-f]{6}$/i.test(color)) return { bd: color, bg: `${color}1f` };
  return null;
}

// ---- 읽기 · 쓰기 ---------------------------------------------------------------

const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);

/**
 * `.canvas` 를 읽는다. 빈 파일은 빈 보드, JSON 이 아니거나 모양이 틀리면 `null` — 부르는 쪽은 그 파일을 덮지
 * 않는다(사용자가 Obsidian 에서 고치다 만 것일 수 있다).
 */
export function parseCanvas(text: string): CanvasDoc | null {
  if (!text.trim()) return { nodes: [], edges: [] };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if ((obj.nodes !== undefined && !Array.isArray(obj.nodes)) || (obj.edges !== undefined && !Array.isArray(obj.edges)))
    return null;
  const nodes: CanvasNode[] = [];
  for (const n of (obj.nodes as unknown[] | undefined) ?? []) {
    if (!n || typeof n !== "object") continue;
    const o = n as Record<string, unknown>;
    if (typeof o.id !== "string" || typeof o.type !== "string") continue;
    nodes.push({
      ...o,
      id: o.id,
      type: o.type,
      x: num(o.x, 0),
      y: num(o.y, 0),
      width: Math.max(1, num(o.width, CARD_W)),
      height: Math.max(1, num(o.height, CARD_H)),
    });
  }
  const ids = new Set(nodes.map((n) => n.id));
  const edges: CanvasEdge[] = [];
  for (const e of (obj.edges as unknown[] | undefined) ?? []) {
    if (!e || typeof e !== "object") continue;
    const o = e as Record<string, unknown>;
    if (typeof o.id !== "string" || typeof o.fromNode !== "string" || typeof o.toNode !== "string") continue;
    // 끝이 없는 선은 그릴 수 없다 — Obsidian 도 버린다.
    if (!ids.has(o.fromNode) || !ids.has(o.toNode)) continue;
    edges.push({ ...o, id: o.id, fromNode: o.fromNode, toNode: o.toNode } as CanvasEdge);
  }
  return { ...obj, nodes, edges };
}

/** Obsidian 과 같은 탭 들여쓰기. 좌표는 정수로 — 끌기가 남긴 소수가 파일을 어지럽히지 않게. */
export function serializeCanvas(doc: CanvasDoc): string {
  const round = (n: CanvasNode): CanvasNode => ({
    ...n,
    x: Math.round(n.x),
    y: Math.round(n.y),
    width: Math.round(n.width),
    height: Math.round(n.height),
  });
  return JSON.stringify({ ...doc, nodes: doc.nodes.map(round), edges: doc.edges }, null, "\t");
}

// ---- 업무 ----------------------------------------------------------------------

/**
 * 보드에 오르는 업무 — 진행 중 · 보류. 완료 · 보관된 것은 빠진다(목록과 같다). `archived` 는 스토어의
 * `isArchived(t, archDays)` — 보관 기준 일수를 아는 쪽이 넘긴다.
 */
export function isLive(t: Pick<TaskMeta, "status">, archived: boolean): boolean {
  return !archived && normalizeStatus(t.status) !== "completed";
}

export const taskNodeId = (t: Pick<TaskMeta, "id">) => `${TASK_PREFIX}${t.id}`;
export const taskFile = (t: Pick<TaskMeta, "relFolder">) => `${t.relFolder.replace(/\/+$/, "")}/index.md`;
export const isTaskNode = (n: Pick<CanvasNode, "id">) => n.id.startsWith(TASK_PREFIX);
export const taskIdOf = (n: Pick<CanvasNode, "id">) => (isTaskNode(n) ? n.id.slice(TASK_PREFIX.length) : null);

/** 1단계 카테고리 — 첫 배치의 열이 이것으로 갈린다. 미분류는 `""`. */
export function topCategory(cat: string | null): string {
  return cat ? cat.split("/")[0] : "";
}

const catId = (top: string) => `${CAT_PREFIX}${top ? encodeURIComponent(top.toLowerCase()) : "_"}`;

export function rectOf(n: Pick<CanvasNode, "x" | "y" | "width" | "height">): Rect {
  return { x: n.x, y: n.y, w: n.width, h: n.height };
}

export function inside(inner: Rect, outer: Rect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;
}

/** 영역(group) 안에 통째로 든 노드들 — 영역을 끌면 함께 간다(Obsidian 과 같은 규칙). */
export function contained(doc: CanvasDoc, group: CanvasNode): CanvasNode[] {
  const r = rectOf(group);
  return doc.nodes.filter((n) => n.id !== group.id && inside(rectOf(n), r));
}

export function bounds(nodes: Pick<CanvasNode, "x" | "y" | "width" | "height">[]): Rect | null {
  if (!nodes.length) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const n of nodes) {
    x0 = Math.min(x0, n.x);
    y0 = Math.min(y0, n.y);
    x1 = Math.max(x1, n.x + n.width);
    y1 = Math.max(y1, n.y + n.height);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** 업무를 카테고리(1단계)별로 묶는다 — 이름순, 미분류는 마지막. 안에서는 목록과 같이 받은 순서. */
function columns(tasks: TaskMeta[]): [string, TaskMeta[]][] {
  const by = new Map<string, { label: string; list: TaskMeta[] }>();
  for (const t of tasks) {
    const top = topCategory(t.category);
    const k = top.toLowerCase();
    const col = by.get(k) ?? { label: top, list: [] };
    col.list.push(t);
    by.set(k, col);
  }
  return [...by.entries()]
    .sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b, "ko")))
    .map(([, v]) => [v.label, v.list]);
}

/**
 * 카테고리 열 배치 — 열마다 이름 붙은 영역(group), 그 안에 카드를 세로로. `origin` 의 왼쪽 위에서 시작한다.
 * 첫 배치와 [다시 배치] 가 같이 쓴다.
 */
export function layoutColumns(tasks: TaskMeta[], origin = { x: 0, y: 0 }): CanvasNode[] {
  const out: CanvasNode[] = [];
  let x = origin.x;
  for (const [top, list] of columns(tasks)) {
    const h = HEAD + list.length * (CARD_H + GAP) - GAP + PAD;
    out.push({
      id: catId(top),
      type: "group",
      label: top || "미분류",
      x,
      y: origin.y,
      width: CARD_W + PAD * 2,
      height: h,
    });
    list.forEach((t, i) => {
      out.push({
        id: taskNodeId(t),
        type: "file",
        file: taskFile(t),
        x: x + PAD,
        y: origin.y + HEAD + i * (CARD_H + GAP),
        width: CARD_W,
        height: CARD_H,
      });
    });
    x += CARD_W + PAD * 2 + COL_GAP;
  }
  return out;
}

/** 파일이 없을 때의 보드. */
export function initialBoard(tasks: TaskMeta[]): CanvasDoc {
  return { nodes: layoutColumns(tasks), edges: [] };
}

export interface SyncResult {
  doc: CanvasDoc;
  /** 새로 놓은 업무 카드의 노드 id — 처음 나타날 때 한 번 빛난다. */
  added: string[];
  changed: boolean;
}

/**
 * 보드를 업무 목록에 맞춘다.
 *
 * * 살아 있는 업무에 카드가 없으면 놓는다 — 같은 1단계 카테고리의 영역이 있으면 그 안 맨 아래(영역을 늘린다),
 *   없으면 내용 오른쪽 "새 업무" 자리.
 * * 카드가 가리키는 경로(`file`)를 지금 폴더로 고친다 — 업무명을 바꾸면 폴더가 옮긴다.
 * * `prune` 이면 살아 있지 않은 업무의 카드와 거기 붙은 선을 걷는다(완료 · 보관 · 삭제). 목록을 아직 못
 *   읽었으면(`ready` 전 · 스캔 실패) 부르는 쪽이 끈다 — 빈 목록으로 보드를 비우지 않게.
 */
export function syncTasks(doc: CanvasDoc, live: TaskMeta[], prune: boolean): SyncResult {
  const byId = new Map(live.map((t) => [taskNodeId(t), t]));
  let changed = false;
  const drop = new Set<string>();
  let nodes = doc.nodes.map((n) => {
    if (!isTaskNode(n)) return n;
    const t = byId.get(n.id);
    if (!t) {
      if (prune) drop.add(n.id);
      return n;
    }
    const file = taskFile(t);
    if (n.type === "file" && n.file === file) return n;
    changed = true;
    return { ...n, type: "file", file };
  });
  if (drop.size) {
    nodes = nodes.filter((n) => !drop.has(n.id));
    changed = true;
  }
  let edges = doc.edges;
  if (drop.size) edges = edges.filter((e) => !drop.has(e.fromNode) && !drop.has(e.toNode));

  const have = new Set(nodes.map((n) => n.id));
  const missing = live.filter((t) => !have.has(taskNodeId(t)));
  const added: string[] = [];
  if (missing.length) {
    changed = true;
    const box = bounds(nodes);
    let spareY = box ? box.y : 0;
    const spareX = box ? box.x + box.w + COL_GAP * 2 : 0;
    for (const t of missing) {
      const id = taskNodeId(t);
      const group = nodes.find((n) => n.type === "group" && n.id === catId(topCategory(t.category)));
      if (group) {
        const inGroup = contained({ nodes, edges }, group);
        const bottom = inGroup.length ? Math.max(...inGroup.map((n) => n.y + n.height)) + GAP : group.y + HEAD;
        const card: CanvasNode = { id, type: "file", file: taskFile(t), x: group.x + PAD, y: bottom, width: CARD_W, height: CARD_H };
        const need = card.y + card.height + PAD - group.y;
        nodes = nodes.map((n) => (n.id === group.id ? { ...n, height: Math.max(n.height, need), width: Math.max(n.width, CARD_W + PAD * 2) } : n));
        nodes.push(card);
      } else {
        nodes.push({ id, type: "file", file: taskFile(t), x: spareX, y: spareY, width: CARD_W, height: CARD_H });
        spareY += CARD_H + GAP;
      }
      added.push(id);
    }
  }
  return { doc: changed ? { ...doc, nodes, edges } : doc, added, changed };
}

/**
 * [다시 배치] — 업무 카드와 자동 영역(`cf-cat-…`)만 카테고리 열로 다시 놓는다. 메모 · 사용자가 만든 영역 · 선은
 * 그대로 두되, 다시 놓은 열과 겹치지 않게 그 오른쪽으로 민다.
 */
export function relayout(doc: CanvasDoc, live: TaskMeta[]): CanvasDoc {
  const keep = doc.nodes.filter((n) => !isTaskNode(n) && !n.id.startsWith(CAT_PREFIX));
  const laid = layoutColumns(live);
  const box = bounds(laid);
  const other = bounds(keep);
  let shift = 0;
  if (box && other && other.x < box.x + box.w + COL_GAP * 2) shift = box.x + box.w + COL_GAP * 2 - other.x;
  const moved = keep.map((n) => (shift ? { ...n, x: n.x + shift } : n));
  const ids = new Set([...laid, ...moved].map((n) => n.id));
  return { ...doc, nodes: [...laid, ...moved], edges: doc.edges.filter((e) => ids.has(e.fromNode) && ids.has(e.toNode)) };
}

// ---- 카메라 ----------------------------------------------------------------------

/** 화면 좌표 = 캔버스 좌표 × zoom + pan(`bstorm.ts` 의 카메라와 같은 뜻). 보드는 넓으니 더 멀리까지 줄인다. */
export interface Camera {
  zoom: number;
  panX: number;
  panY: number;
}

export const ZOOM_MIN = 0.2;
export const ZOOM_MAX = 2;

export function clampZoom(z: number): number {
  return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));
}

/** 화면의 한 점(ax, ay)을 붙박고 줌을 바꾼다 — 그 점 아래 있던 것이 그 자리에 남는다. */
export function zoomAt(cam: Camera, zoom: number, ax: number, ay: number): Camera {
  const z = clampZoom(zoom);
  const k = z / cam.zoom;
  return { zoom: z, panX: ax - (ax - cam.panX) * k, panY: ay - (ay - cam.panY) * k };
}

/** [전체 보기] — 사각형이 화면(vw × vh)에 들어오는 줌(최대 100%), 가운데에. 빈 보드면 원점. */
export function fitView(r: Rect | null, vw: number, vh: number, pad = 56): Camera {
  if (!r) return { zoom: 1, panX: pad, panY: pad };
  const z = clampZoom(Math.min(1, (vw - pad * 2) / (r.w || 1), (vh - pad * 2) / (r.h || 1)));
  return { zoom: z, panX: (vw - r.w * z) / 2 - r.x * z, panY: (vh - r.h * z) / 2 - r.y * z };
}

// ---- 선 ------------------------------------------------------------------------

export function sidePoint(r: Rect, side: Side): { x: number; y: number } {
  switch (side) {
    case "top":
      return { x: r.x + r.w / 2, y: r.y };
    case "bottom":
      return { x: r.x + r.w / 2, y: r.y + r.h };
    case "left":
      return { x: r.x, y: r.y + r.h / 2 };
    default:
      return { x: r.x + r.w, y: r.y + r.h / 2 };
  }
}

/** 변이 정해지지 않은 선 — 두 사각형의 가운데를 잇는 방향으로 고른다. */
export function autoSides(a: Rect, b: Rect): [Side, Side] {
  const dx = b.x + b.w / 2 - (a.x + a.w / 2);
  const dy = b.y + b.h / 2 - (a.y + a.h / 2);
  if (Math.abs(dx) * (a.h + b.h) >= Math.abs(dy) * (a.w + b.w)) return dx >= 0 ? ["right", "left"] : ["left", "right"];
  return dy >= 0 ? ["bottom", "top"] : ["top", "bottom"];
}

/** 점에서 가장 가까운 변 — 끌어 놓은 자리로 도착 변을 고른다. */
export function nearestSide(r: Rect, p: { x: number; y: number }): Side {
  const d: [Side, number][] = [
    ["top", Math.abs(p.y - r.y)],
    ["bottom", Math.abs(p.y - (r.y + r.h))],
    ["left", Math.abs(p.x - r.x)],
    ["right", Math.abs(p.x - (r.x + r.w))],
  ];
  return d.sort((a, b) => a[1] - b[1])[0][0];
}

const DIR: Record<Side, [number, number]> = { top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0] };

type Pt = { x: number; y: number };

/** 두 끝을 잇는 부드러운 곡선(SVG path), 가운데 점(이름표 자리), 끝 · 조절점(화살촉 방향). */
export function edgePath(
  a: Rect,
  b: Rect,
  fromSide?: Side,
  toSide?: Side,
): { d: string; mid: Pt; from: Pt; to: Pt; c1: Pt; c2: Pt } {
  const [fs0, ts0] = autoSides(a, b);
  const fs = fromSide ?? fs0;
  const ts = toSide ?? ts0;
  const p = sidePoint(a, fs);
  const q = sidePoint(b, ts);
  const k = Math.max(40, Math.min(160, Math.hypot(q.x - p.x, q.y - p.y) / 2));
  const [ax, ay] = DIR[fs];
  const [bx, by] = DIR[ts];
  const c1 = { x: p.x + ax * k, y: p.y + ay * k };
  const c2 = { x: q.x + bx * k, y: q.y + by * k };
  // 3차 베지에의 t = 0.5
  const mid = { x: (p.x + 3 * c1.x + 3 * c2.x + q.x) / 8, y: (p.y + 3 * c1.y + 3 * c2.y + q.y) / 8 };
  const r = (n: number) => Math.round(n * 10) / 10;
  return { d: `M${r(p.x)},${r(p.y)} C${r(c1.x)},${r(c1.y)} ${r(c2.x)},${r(c2.y)} ${r(q.x)},${r(q.y)}`, mid, from: p, to: q, c1, c2 };
}

/** `tip` 에서 `from` 쪽을 등진 화살촉(SVG points). */
export function arrowHead(tip: Pt, from: Pt, size = 9): string {
  const len = Math.hypot(tip.x - from.x, tip.y - from.y) || 1;
  const ux = (tip.x - from.x) / len;
  const uy = (tip.y - from.y) / len;
  const bx = tip.x - ux * size;
  const by = tip.y - uy * size;
  const w = size * 0.55;
  const r = (n: number) => Math.round(n * 10) / 10;
  return `${r(tip.x)},${r(tip.y)} ${r(bx - uy * w)},${r(by + ux * w)} ${r(bx + uy * w)},${r(by - ux * w)}`;
}

/** 새 노드 · 선의 id — JSON Canvas 는 16자리 16진수를 쓴다(Obsidian 과 같은 모양). */
export function newId(): string {
  let s = "";
  for (let i = 0; i < 16; i++) s += Math.floor(Math.random() * 16).toString(16);
  return s;
}
