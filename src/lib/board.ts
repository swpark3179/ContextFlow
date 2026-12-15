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
import { isImagePath, normalizeStatus } from "./design";
import { normalizeName, renameProblem } from "./explorerTree";
import { imageMarkdown } from "./images";
import { render } from "./inline";
import type { FileEntry } from "./tree";

export const BOARD_FILE = "업무 보드.canvas";
/** 업무 카드의 노드 id 접두사 — 업무 id 로 카드를 찾는다(업무명이 바뀌어 폴더가 옮겨도 따라간다). */
export const TASK_PREFIX = "cf-task-";
/** 첫 배치 · [다시 배치] 가 만드는 카테고리 영역의 id 접두사. 다시 배치할 때 이것만 새로 짓는다. */
export const CAT_PREFIX = "cf-cat-";
/**
 * 서브업무 카드(업무 폴더 안의 md 파일)의 노드 id 접두사 — `cf-sub-<업무 id>/<폴더 안 경로>`. 업무 id 에는 `/` 가
 * 없으므로 첫 `/` 로 가른다. 경로를 id 에 담는 까닭은 Obsidian 이 모르는 키를 버려도 어느 파일인지 잃지 않게다.
 */
export const SUB_PREFIX = "cf-sub-";
/**
 * 완료할 때 업무에 선으로 이어 둔 메모를 옮겨 적는 파일(업무 폴더 최상위). 위키 리더가 `index.md` 다음에 싣는다 —
 * `src-tauri/src/wiki.rs` 의 `BOARD_MEMO_FILE` 과 같은 이름이어야 한다.
 */
export const BOARD_MEMO_FILE = "업무 보드 메모.md";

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
/** 서브업무 카드 — 부모 카드 아래에 들여 붙는다. */
export const SUB_H = 76;
export const SUB_INDENT = 24;
const MIN_SUB_W = 180;
const SUB_GAP = 8;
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
    const node = readNode(n);
    if (node) nodes.push(node);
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

/** 노드 하나를 읽는다 — id · type 이 없으면 `null`, 좌표 · 크기가 틀리면 기본값. */
function readNode(n: unknown): CanvasNode | null {
  if (!n || typeof n !== "object" || Array.isArray(n)) return null;
  const o = n as Record<string, unknown>;
  if (typeof o.id !== "string" || typeof o.type !== "string") return null;
  return {
    ...o,
    id: o.id,
    type: o.type,
    x: num(o.x, 0),
    y: num(o.y, 0),
    width: Math.max(1, num(o.width, CARD_W)),
    height: Math.max(1, num(o.height, CARD_H)),
  };
}

function readEdge(e: unknown): CanvasEdge | null {
  if (!e || typeof e !== "object" || Array.isArray(e)) return null;
  const o = e as Record<string, unknown>;
  if (typeof o.id !== "string" || typeof o.fromNode !== "string" || typeof o.toNode !== "string") return null;
  return { ...o, id: o.id, fromNode: o.fromNode, toNode: o.toNode } as CanvasEdge;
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

// ---- 서브업무 카드 -------------------------------------------------------------------

export const subNodeId = (t: Pick<TaskMeta, "id">, rel: string) => `${SUB_PREFIX}${t.id}/${rel}`;
export const subFile = (t: Pick<TaskMeta, "relFolder">, rel: string) => `${t.relFolder.replace(/\/+$/, "")}/${rel}`;

/** 서브업무 카드의 id → 어느 업무의 어느 파일인가. 서브업무 카드가 아니면 `null`. */
export function parseSubId(id: string): { taskId: string; rel: string } | null {
  if (!id.startsWith(SUB_PREFIX)) return null;
  const rest = id.slice(SUB_PREFIX.length);
  const i = rest.indexOf("/");
  if (i <= 0 || i === rest.length - 1) return null;
  return { taskId: rest.slice(0, i), rel: rest.slice(i + 1) };
}

export const isSubNode = (n: Pick<CanvasNode, "id">) => parseSubId(n.id) !== null;

/**
 * 선을 이을 수 있는 노드인가 — 서브업무 카드는 선을 갖지 않는다(부모와는 점선 끈으로만 보인다). 자유선도 잇지 않는다
 * (그림일 뿐 카드가 아니다).
 */
export const canLink = (n: Pick<CanvasNode, "id" | "type">) => !isSubNode(n) && n.type !== INK_TYPE;

/** 업무 카드에 딸린 서브업무 카드들(보드에 있는 것). */
export function subsOf(nodes: CanvasNode[], taskId: string): CanvasNode[] {
  return nodes.filter((n) => parseSubId(n.id)?.taskId === taskId);
}

/**
 * 서브업무로 고를 수 있는 파일 — 업무 폴더의 `.md` 중 `index.md`(업무 카드 자체) · 브레인스토밍(`.bs.md`) ·
 * 다른 업무에서 옮겨 온 참고 자료(`reference/`) · 보드 메모 스냅샷(`BOARD_MEMO_FILE`) · 요청 분석의 원본 리포트(`요청 분석/`)를
 * 뺀 것. 받은 순서 그대로.
 */
/** 요청 분석의 원본 리포트(1차 · 2차 · 파일별 · 원본 메일 · 그림)를 두는 업무 폴더 안의 폴더. */
export const REVIEW_DIR = "요청 분석";

export function subCandidates(files: Pick<FileEntry, "p" | "dir">[]): string[] {
  return files
    .filter(
      (f) =>
        !f.dir &&
        /\.md$/i.test(f.p) &&
        !/\.bs\.md$/i.test(f.p) &&
        f.p !== "index.md" &&
        f.p !== BOARD_MEMO_FILE &&
        !/^reference\//i.test(f.p) &&
        !f.p.startsWith(`${REVIEW_DIR}/`),
    )
    .map((f) => f.p);
}

/**
 * [서브업무 만들기] 의 이름 → 업무 폴더 최상위의 `.md` 경로와 거절 사유. 확장자가 없거나 `.md` 가 아니면 `.md` 를
 * 붙인다(`v1.2 계획` 도 노트가 되게 — 백엔드는 점이 든 이름에 붙이지 않는다). 빈 이름은 `rel: ""`(취소).
 */
export function subFileName(raw: string, files: FileEntry[]): { rel: string; error: string | null } {
  const name = normalizeName(raw);
  if (!name) return { rel: "", error: null };
  const rel = /\.md$/i.test(name) ? name : `${name}.md`;
  if (/\.bs\.md$/i.test(rel)) return { rel, error: "브레인스토밍(.bs.md)은 서브업무로 만들지 않습니다" };
  if (rel.toLowerCase() === "index.md") return { rel, error: "index.md 는 업무 카드 자체입니다" };
  // 새 이름은 아직 목록에 없다 — 자기 자신으로 여겨 빠지지 않게 없는 경로를 넘긴다.
  return { rel, error: renameProblem(rel, "\u0000", files) };
}

/** 화면에 적는 이름 — 폴더 · 확장자를 뗀 파일 이름. */
export function subTitle(rel: string): string {
  return (rel.split("/").pop() ?? rel).replace(/\.md$/i, "");
}

/**
 * 카드에 보일 미리보기 — frontmatter 와 제목 표시(`#`) · 목록 기호를 걷고 앞의 몇 줄만. 파일 이름과 같은 첫 제목은
 * 거듭 보이지 않게 뺀다.
 */
export function subPreview(text: string, title = "", lines = 2): string {
  let body = text.replace(/^\uFEFF/, "");
  if (body.startsWith("---")) {
    const end = body.indexOf("\n---", 3);
    if (end >= 0) body = body.slice(body.indexOf("\n", end + 4) + 1 || body.length);
  }
  const out: string[] = [];
  for (const raw of body.split(/\r?\n/)) {
    const line = raw
      .replace(/^\s*#{1,6}\s+/, "")
      .replace(/^\s*(?:[-*+]|\d+\.)\s+(?:\[[ xX]\]\s+)?/, "")
      .trim();
    if (!line || /^(-{3,}|\*{3,}|_{3,})$/.test(line)) continue;
    if (!out.length && title && line === title) continue;
    out.push(line);
    if (out.length >= lines) break;
  }
  return out.join(" · ");
}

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

/** 두 사각형이 겹치는가(맞닿기만 한 것은 아니다). */
export function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

const grow = (r: Rect, d: number): Rect => ({ x: r.x - d, y: r.y - d, w: r.w + d * 2, h: r.h + d * 2 });

/** 영역의 안쪽 여백 · 이름표 몫 — [AI 로 배치] 가 영역 안 칸과 영역 맞춤에 쓴다. */
export const GROUP_PAD = PAD;
export const GROUP_HEAD = HEAD;

/** 영역 안에 카드를 놓을 칸 — 이름표 아래, 안쪽 여백을 뺀 것. */
export function contentRect(g: Pick<CanvasNode, "x" | "y" | "width" | "height">): Rect {
  return { x: g.x + PAD, y: g.y + HEAD, w: Math.max(0, g.width - PAD * 2), h: Math.max(0, g.height - HEAD - PAD) };
}

const holds = (r: Rect, p: { x: number; y: number }) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;

/** 영역을 `r` 이 들어가게 넓힌 것(안쪽 여백 `PAD`). 이미 들어가면 그대로. */
export function fitGroup(group: CanvasNode, r: Rect): CanvasNode {
  const x0 = Math.min(group.x, r.x - PAD);
  const y0 = Math.min(group.y, r.y - PAD);
  const x1 = Math.max(group.x + group.width, r.x + r.w + PAD);
  const y1 = Math.max(group.y + group.height, r.y + r.h + PAD);
  if (x0 === group.x && y0 === group.y && x1 === group.x + group.width && y1 === group.y + group.height) return group;
  return { ...group, x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** 사각형을 통째로 품은 영역 중 가장 작은 것 — 그 노드가 "들어 있는" 영역. */
export function groupOf(nodes: CanvasNode[], r: Rect, except?: string): CanvasNode | undefined {
  return nodes
    .filter((g) => g.type === "group" && g.id !== except && inside(r, rectOf(g)))
    .sort((a, b) => a.width * a.height - b.width * b.height)[0];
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
 * 첫 배치와 [다시 배치] 가 같이 쓴다. `subs`(업무 id → 서브업무 카드)가 있으면 부모 카드 바로 아래에 들여 쌓고
 * 열 높이에 넣는다.
 */
export function layoutColumns(
  tasks: TaskMeta[],
  origin = { x: 0, y: 0 },
  subs: Map<string, CanvasNode[]> = new Map(),
): CanvasNode[] {
  const out: CanvasNode[] = [];
  let x = origin.x;
  for (const [top, list] of columns(tasks)) {
    const group: CanvasNode = {
      id: catId(top),
      type: "group",
      label: top || "미분류",
      x,
      y: origin.y,
      width: CARD_W + PAD * 2,
      height: 0,
    };
    out.push(group);
    let y = origin.y + HEAD;
    for (const t of list) {
      out.push({ id: taskNodeId(t), type: "file", file: taskFile(t), x: x + PAD, y, width: CARD_W, height: CARD_H });
      y += CARD_H;
      for (const s of subs.get(t.id) ?? []) {
        y += SUB_GAP;
        out.push({ ...s, x: x + PAD + SUB_INDENT, y, width: CARD_W - SUB_INDENT, height: SUB_H });
        y += SUB_H;
      }
      y += GAP;
    }
    group.height = y - GAP + PAD - origin.y;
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
 * 보드에서 만든 새 업무를 놓을 자리(우클릭한 점). `cat` 은 그 점을 품은 카테고리 영역의 키(`catKeyOf`), 영역
 * 밖이면 `null`. 만든 업무의 1단계 카테고리가 그 자리와 맞을 때만 그 자리에 놓는다 — 새 업무 창에서 카테고리를
 * 바꿨으면 그 카테고리 영역 맨 아래(평소 규칙)로 가서 카테고리 열을 깨지 않는다.
 */
export interface Place {
  taskId: string;
  x: number;
  y: number;
  cat: string | null;
}

/**
 * 보드를 업무 목록에 맞춘다.
 *
 * * 살아 있는 업무에 카드가 없으면 놓는다 — 같은 1단계 카테고리의 영역이 있으면 그 안 맨 아래(영역을 늘린다),
 *   없으면 내용 오른쪽 "새 업무" 자리. `place` 가 그 업무를 가리키면 그 자리.
 * * 카드가 가리키는 경로(`file`)를 지금 폴더로 고친다 — 업무명을 바꾸면 폴더가 옮긴다. 서브업무 카드도 같다.
 *   Obsidian 에서 서브업무 파일 이름을 바꾸면 `file` 만 바뀐다 — 지금 업무 폴더 안을 가리키면 그것을 믿고 id 를
 *   다시 짓는다.
 * * 서브업무 카드에 붙은 선은 걷는다 — 서브업무는 선을 갖지 않는다(Obsidian 에서 이어 둔 것도).
 * * `prune` 이 허락한 업무(살아 있지 않은 업무)의 카드 · 서브업무 카드와 거기 붙은 선을 걷는다(완료 · 보관 ·
 *   삭제). 목록을 아직 못 읽었거나 디스크에 아직 있는지 모르면 부르는 쪽이 막는다 — 빈 목록 · 읽다 만 업무로
 *   보드를 비우지 않게.
 * * `skip` 의 업무(숨긴 업무)에는 카드를 놓지 않는다.
 */
export function syncTasks(
  doc: CanvasDoc,
  live: TaskMeta[],
  prune: boolean | ((taskId: string) => boolean),
  opts: { place?: Place | null; skip?: ReadonlySet<string> } = {},
): SyncResult {
  const byId = new Map(live.map((t) => [taskNodeId(t), t]));
  const byTask = new Map(live.map((t) => [t.id, t]));
  const canPrune = (taskId: string) => (typeof prune === "function" ? prune(taskId) : prune);
  let changed = false;
  const drop = new Set<string>();
  const taken = new Set(doc.nodes.map((n) => n.id));
  let nodes = doc.nodes.map((n) => {
    if (isTaskNode(n)) {
      const t = byId.get(n.id);
      if (!t) {
        if (canPrune(n.id.slice(TASK_PREFIX.length))) drop.add(n.id);
        return n;
      }
      const file = taskFile(t);
      if (n.type === "file" && n.file === file) return n;
      changed = true;
      return { ...n, type: "file", file };
    }
    const sub = parseSubId(n.id);
    if (!sub) return n;
    const t = byTask.get(sub.taskId);
    if (!t) {
      if (canPrune(sub.taskId)) drop.add(n.id);
      return n;
    }
    const base = `${t.relFolder.replace(/\/+$/, "")}/`;
    const file = subFile(t, sub.rel);
    if (n.type === "file" && typeof n.file === "string" && n.file !== file && n.file.startsWith(base) && n.file.length > base.length) {
      const id = subNodeId(t, n.file.slice(base.length));
      changed = true;
      if (taken.has(id)) {
        drop.add(n.id);
        return n;
      }
      taken.add(id);
      return { ...n, id };
    }
    if (n.type === "file" && n.file === file) return n;
    changed = true;
    return { ...n, type: "file", file };
  });
  if (drop.size) {
    nodes = nodes.filter((n) => !drop.has(n.id));
    changed = true;
  }
  const subIds = new Set(nodes.filter(isSubNode).map((n) => n.id));
  const kept = doc.edges.filter(
    (e) => !drop.has(e.fromNode) && !drop.has(e.toNode) && !subIds.has(e.fromNode) && !subIds.has(e.toNode),
  );
  let edges = doc.edges;
  if (kept.length !== doc.edges.length) {
    edges = kept;
    changed = true;
  }

  const have = new Set(nodes.map((n) => n.id));
  // 숨긴 업무(`hiddenTaskIds`)는 카드를 새로 놓지 않는다 — 카드는 숨긴 목록 안에 있다.
  const missing = live.filter((t) => !have.has(taskNodeId(t)) && !opts.skip?.has(t.id));
  const added: string[] = [];
  if (missing.length) {
    changed = true;
    const box = bounds(nodes);
    let spareY = box ? box.y : 0;
    const spareX = box ? box.x + box.w + COL_GAP * 2 : 0;
    for (const t of missing) {
      const id = taskNodeId(t);
      const key = topCategory(t.category).toLowerCase();
      const group = nodes.find((n) => n.type === "group" && n.id === catId(topCategory(t.category)));
      const place = opts.place?.taskId === t.id ? opts.place : null;
      const here = place && (place.cat === null ? !group : place.cat === key) ? place : null;
      if (here) {
        // 우클릭한 점이 카드의 가운데 위쪽에 오게. 영역 안이면 이름표 아래로 넣고 영역을 늘린다.
        const card: CanvasNode = {
          id,
          type: "file",
          file: taskFile(t),
          x: Math.round(here.x - CARD_W / 2),
          y: Math.round(here.y - 20),
          width: CARD_W,
          height: CARD_H,
        };
        nodes = settle(nodes, card, group);
      } else if (group) {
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
 * [다시 배치] — 업무 카드와 자동 영역(`cf-cat-…`)만 카테고리 열로 다시 놓는다. 서브업무 카드는 부모 아래에 들여
 * 쌓는다. 메모 · 사용자가 만든 영역 · 선은 그대로 두되, 다시 놓은 열과 겹치지 않게 그 오른쪽으로 민다.
 */
export function relayout(doc: CanvasDoc, live: TaskMeta[]): CanvasDoc {
  const liveIds = new Set(live.map((t) => t.id));
  const subs = new Map<string, CanvasNode[]>();
  for (const t of live) {
    const list = subsOf(doc.nodes, t.id).sort((a, b) => a.y - b.y || a.x - b.x);
    if (list.length) subs.set(t.id, list);
  }
  const keep = doc.nodes.filter((n) => {
    if (isTaskNode(n) || n.id.startsWith(CAT_PREFIX)) return false;
    const sub = parseSubId(n.id);
    return !(sub && liveIds.has(sub.taskId));
  });
  // 업무 카드는 자리 · 크기만 새로 — 색 · 예정일 · 완료 표시 같은 나머지 키는 그대로 둔다.
  const old = new Map(doc.nodes.filter(isTaskNode).map((n) => [n.id, n]));
  const laid = layoutColumns(live, { x: 0, y: 0 }, subs).map((n) => {
    const o = old.get(n.id);
    return o ? { ...o, ...n } : n;
  });
  const box = bounds(laid);
  const other = bounds(keep);
  let shift = 0;
  if (box && other && other.x < box.x + box.w + COL_GAP * 2) shift = box.x + box.w + COL_GAP * 2 - other.x;
  const moved = keep.map((n) => (shift ? { ...n, x: n.x + shift } : n));
  const ids = new Set([...laid, ...moved].map((n) => n.id));
  return { ...doc, nodes: [...laid, ...moved], edges: doc.edges.filter((e) => ids.has(e.fromNode) && ids.has(e.toNode)) };
}

/**
 * 카드를 그 자리에 놓는다(`card` 를 고쳐 쓴다). 영역 안이면 이름표 아래로 넣고, 다른 카드와 겹치면 그 아래로 내린
 * 뒤(카드 사이에 우클릭해도 위 카드를 덮지 않게 — 몇 번이면 빈 줄에 닿는다) 영역을 늘려 계속 그 안에 들게 한다.
 * 자유선은 그림이라 피하지 않는다.
 */
function settle(nodes: CanvasNode[], card: CanvasNode, group: CanvasNode | undefined): CanvasNode[] {
  if (group) {
    card.x = Math.max(card.x, group.x + PAD);
    card.y = Math.max(card.y, group.y + HEAD);
  }
  for (let i = 0; i < 50; i++) {
    const r = grow(rectOf(card), GAP / 2 - 0.5);
    const hit = nodes.find((n) => n.type !== "group" && n.type !== INK_TYPE && overlaps(r, rectOf(n)));
    if (!hit) break;
    card.y = Math.round(hit.y + hit.height + GAP);
  }
  const out = group ? nodes.map((n) => (n.id === group.id ? fitGroup(n, rectOf(card)) : n)) : nodes;
  return [...out, card];
}

/**
 * 우클릭한 자리(`at`)에 카드를 놓는다 — 그 점을 품은 카테고리 영역이 있으면 그 안에(영역을 늘려 열과 함께 움직이게).
 * 보드에서 만든 새 업무 카드와 같은 규칙이다.
 */
export function dropCard(doc: CanvasDoc, card: CanvasNode, at: { x: number; y: number }): CanvasDoc {
  return { ...doc, nodes: settle(doc.nodes, { ...card }, categoryAt(doc.nodes, at)) };
}

// ---- 자리 찾기 --------------------------------------------------------------------

/**
 * `anchor` 둘레에서 `size` 가 다른 카드와 겹치지 않는 첫 자리 — 오른쪽 → 아래 → 왼쪽 → 위, 한 바퀴씩 넓혀 간다.
 * `avoidGroups` 면 영역과도 겹치지 않는다(다른 카테고리 열에 잘못 들어가 그 영역과 함께 끌려다니지 않게).
 */
export function findSpot(
  nodes: CanvasNode[],
  anchor: Rect,
  size: { w: number; h: number },
  opts: { avoidGroups?: boolean; gap?: number } = {},
): { x: number; y: number } {
  const gap = opts.gap ?? GAP;
  const solid = nodes.filter((n) => opts.avoidGroups || n.type !== "group").map(rectOf);
  const free = (x: number, y: number) => !solid.some((s) => overlaps(grow({ x, y, w: size.w, h: size.h }, gap / 2 - 0.5), s));
  for (let i = 0; i < 12; i++) {
    const step = i * (size.h + gap);
    const cands: [number, number][] = [
      [anchor.x + anchor.w + gap, anchor.y + step],
      [anchor.x, anchor.y + anchor.h + gap + step],
      [anchor.x - gap - size.w, anchor.y + step],
      [anchor.x, anchor.y - gap - size.h - step],
    ];
    for (const [x, y] of cands) if (free(x, y)) return { x: Math.round(x), y: Math.round(y) };
  }
  const b = bounds(nodes);
  return { x: Math.round(b ? b.x + b.w + COL_GAP : anchor.x), y: Math.round(anchor.y) };
}

/**
 * 서브업무 카드를 부모 업무 카드 곁에 놓는다.
 *
 * * 부모가 영역(카테고리 열) 안이면 부모(와 이미 붙은 서브카드) 바로 아래에 들여 붙이고, 그 열에서 아래에 있는
 *   카드들을 필요한 만큼 밀어 내린 뒤 영역을 늘린다 — [다시 배치] 와 같은 모양.
 * * 영역 밖이면 바로 아래가 비어 있을 때 거기, 아니면 `findSpot`(영역도 피한다).
 *
 * 이미 보드에 있으면 그대로 돌려준다.
 */
export function dockSub(doc: CanvasDoc, parentId: string, sub: { id: string; file: string }): CanvasDoc {
  const parent = doc.nodes.find((n) => n.id === parentId);
  if (!parent || doc.nodes.some((n) => n.id === sub.id)) return doc;
  const taskId = taskIdOf(parent);
  const pr = rectOf(parent);
  const stack = (taskId ? subsOf(doc.nodes, taskId) : []).filter(
    (s) => s.y >= pr.y + pr.h - 1 && s.x < pr.x + pr.w && s.x + s.width > pr.x,
  );
  const w = Math.max(MIN_SUB_W, parent.width - SUB_INDENT);
  const h = SUB_H;
  const lineY = Math.max(pr.y + pr.h, ...stack.map((s) => s.y + s.height));
  const want: Rect = { x: pr.x + SUB_INDENT, y: lineY + SUB_GAP, w, h };
  const card: CanvasNode = { id: sub.id, type: "file", file: sub.file, x: want.x, y: want.y, width: w, height: h };
  const skip = new Set([parent.id, ...stack.map((s) => s.id)]);
  const group = groupOf(doc.nodes, pr);

  if (!group) {
    const blocked = doc.nodes.some((n) => !skip.has(n.id) && overlaps(grow(want, SUB_GAP / 2 - 0.5), rectOf(n)));
    if (blocked) {
      const at = findSpot(doc.nodes, pr, { w, h }, { avoidGroups: true });
      card.x = at.x;
      card.y = at.y;
    }
    return { ...doc, nodes: [...doc.nodes, card] };
  }

  // 열 안 — 아래 카드를 민다. 부모 열과 가로로 겹치고 붙일 줄 아래에서 시작하는 것만.
  const gr = rectOf(group);
  const x0 = Math.min(pr.x, want.x);
  const x1 = Math.max(pr.x + pr.w, want.x + w);
  const below = doc.nodes.filter(
    (n) =>
      n.id !== group.id &&
      !skip.has(n.id) &&
      inside(rectOf(n), gr) &&
      n.y >= lineY - 0.5 &&
      n.x < x1 &&
      n.x + n.width > x0,
  );
  const top = below.length ? Math.min(...below.map((n) => n.y)) : Infinity;
  const shift = Math.max(0, want.y + h + GAP - top);
  const pushed = new Set(shift ? below.map((n) => n.id) : []);
  let nodes = doc.nodes.map((n) => (pushed.has(n.id) ? { ...n, y: n.y + shift } : n));
  nodes = [...nodes, card];
  // 부모를 품은 영역들을 안쪽부터 늘린다 — 들어온 카드와 밀려난 카드가 계속 그 안에 들도록.
  const holders = doc.nodes
    .filter((g) => g.type === "group" && inside(pr, rectOf(g)))
    .sort((a, b) => a.width * a.height - b.width * b.height);
  let need: Rect[] = [rectOf(card), ...nodes.filter((n) => pushed.has(n.id)).map(rectOf)];
  for (const g of holders) {
    const cur = nodes.find((n) => n.id === g.id)!;
    const grown = need.reduce((acc, r) => fitGroup(acc, r), cur);
    nodes = nodes.map((n) => (n.id === g.id ? grown : n));
    need = [rectOf(grown)];
  }
  return { ...doc, nodes };
}

// ---- 카테고리 영역 -----------------------------------------------------------------

/** 자동 카테고리 영역(`cf-cat-…`)의 카테고리 키 — 1단계, 소문자. 미분류는 `""`, 카테고리 영역이 아니면 `null`. */
export function catKeyOf(n: Pick<CanvasNode, "id" | "type">): string | null {
  if (n.type !== "group" || !n.id.startsWith(CAT_PREFIX)) return null;
  const raw = n.id.slice(CAT_PREFIX.length);
  if (raw === "_") return "";
  try {
    return decodeURIComponent(raw).toLowerCase();
  } catch {
    return null;
  }
}

/** 점을 품은 카테고리 영역 중 가장 안쪽(작은) 것. 사용자가 그린 영역은 보지 않는다. */
export function categoryAt(nodes: CanvasNode[], p: { x: number; y: number }): CanvasNode | undefined {
  return nodes
    .filter((n) => catKeyOf(n) !== null && holds(rectOf(n), p))
    .sort((a, b) => a.width * a.height - b.width * b.height)[0];
}

// ---- 보드에 없는 카테고리 ----------------------------------------------------------

/**
 * 보드에 영역이 없는 1단계 카테고리 — [카테고리] 패널의 한 줄. 영역은 첫 배치와 [다시 배치] 만 만든다(`syncTasks` 는
 * 만들지 않는다). 그래서 나중에 생긴 카테고리, 칩으로 바꾼 카테고리, 지운 영역은 카드만 오른쪽 빈자리에 흩어져 있다.
 */
export interface AbsentCategory {
  /** 1단계 카테고리 키(소문자). 미분류는 `""`. */
  key: string;
  /** 표시 철자 — 업무들이 가장 많이 쓴 것. 미분류는 `""`. */
  label: string;
  /** 진행 중 · 보류 업무 수(보드에 오르는 것). */
  run: number;
  hold: number;
  /** 보드에서 숨긴 카테고리 — 가져오면 숨길 때의 자리로 돌아온다(`unhide`). */
  hidden: boolean;
}

/** 문서에 있는 자동 카테고리 영역(`cf-cat-…`)의 키. */
export function boardCatKeys(doc: CanvasDoc): Set<string> {
  const out = new Set<string>();
  for (const n of doc.nodes) {
    const k = catKeyOf(n);
    if (k !== null) out.add(k);
  }
  return out;
}

/**
 * 보드에 영역이 없는 카테고리 — 업무 전체(진행 중 · 보관)의 1단계 카테고리 중 문서에 `cf-cat-…` 영역이 없는 것.
 * 진행 중 업무가 있는 것이 앞(많은 순, 같으면 이름순)이고, 업무가 모두 끝난 것은 뒤(이름순 — 가져오면 빈 영역이다).
 * 미분류는 보드에 오르는 업무가 있을 때만. 숨긴 카테고리도 여기 든다(`hidden`).
 */
export function absentCategories(
  doc: CanvasDoc,
  all: Pick<TaskMeta, "category">[],
  live: Pick<TaskMeta, "category" | "status">[],
): AbsentCategory[] {
  const have = boardCatKeys(doc);
  const hidden = new Map(hiddenOf(doc).filter((h) => h.kind === "cat").map((h) => [h.key, h.label]));
  const acc = new Map<string, { spell: Map<string, number>; run: number; hold: number }>();
  const touch = (cat: string | null) => {
    const top = topCategory(cat);
    const k = top.toLowerCase();
    let a = acc.get(k);
    if (!a) acc.set(k, (a = { spell: new Map(), run: 0, hold: 0 }));
    a.spell.set(top, (a.spell.get(top) ?? 0) + 1);
    return a;
  };
  for (const t of all) if (topCategory(t.category)) touch(t.category);
  for (const t of live) {
    const a = touch(t.category);
    if (normalizeStatus(t.status) === "on-hold") a.hold++;
    else a.run++;
  }
  for (const k of hidden.keys()) if (!acc.has(k) && k) acc.set(k, { spell: new Map(), run: 0, hold: 0 });

  const out: AbsentCategory[] = [];
  for (const [key, a] of acc) {
    if (have.has(key)) continue;
    if (key === "" && a.run + a.hold === 0 && !hidden.has("")) continue;
    const spell = [...a.spell.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0], "ko"))[0]?.[0];
    out.push({ key, label: spell ?? hidden.get(key) ?? key, run: a.run, hold: a.hold, hidden: hidden.has(key) });
  }
  const name = (c: AbsentCategory) => c.label || "￿";
  return out.sort((x, y) => {
    const nx = x.run + x.hold;
    const ny = y.run + y.hold;
    if (!nx !== !ny) return nx ? -1 : 1;
    return ny - nx || name(x).localeCompare(name(y), "ko");
  });
}

export interface PullResult {
  doc: CanvasDoc;
  /** 만든 영역의 노드 id. 이미 있었으면 그것. */
  groupId: string;
  /** 영역 안으로 옮긴 업무 · 서브업무 카드. */
  moved: string[];
}

/**
 * [카테고리 가져오기] — 보드에 그 카테고리의 영역(`cf-cat-…`)을 만들고 그 카테고리의 카드를 모은다.
 *
 * * 자리: `at`(패널에서 끌어 놓은 점 — 영역의 이름표 가운데)이 있으면 거기, 없으면 옮기지 않는 노드들의 오른쪽.
 * * 모으는 카드: 그 카테고리의 업무 카드 중 **영역 밖에 흩어진 것**과 **다른 카테고리 영역 안에 든 것**(칩으로 바꾼 뒤
 *   그 자리에 남은 카드). 사용자가 그린 영역 안의 카드는 일부러 둔 것이라 건드리지 않는다. 서브업무 카드는 부모 아래에
 *   들여 쌓는다(`layoutColumns` 와 같은 모양). 카드의 크기 · 색 같은 나머지 키는 그대로다.
 * * 모을 카드가 없으면(업무가 모두 끝났거나 숨겼다) 카드 한 장 들어갈 빈 영역 — 그 영역에서 새 업무를 만들 수 있다.
 * * 영역이 이미 있으면 문서를 그대로 돌려준다.
 */
export function pullCategory(
  doc: CanvasDoc,
  key: string,
  label: string,
  live: Pick<TaskMeta, "id" | "category">[],
  at?: { x: number; y: number },
): PullResult {
  const groupId = catId(key);
  if (doc.nodes.some((n) => n.id === groupId)) return { doc, groupId, moved: [] };

  const members: { card: CanvasNode; subs: CanvasNode[] }[] = [];
  for (const t of live) {
    if (taskCatKey(t) !== key) continue;
    const card = doc.nodes.find((n) => n.id === taskNodeId(t));
    if (!card) continue;
    const holder = groupOf(doc.nodes, rectOf(card), card.id);
    if (holder && catKeyOf(holder) === null) continue; // 사용자가 그린 영역 — 그대로 둔다
    const subs = subsOf(doc.nodes, t.id).sort((a, b) => a.y - b.y || a.x - b.x);
    members.push({ card, subs });
  }
  const moving = new Set(members.flatMap((m) => [m.card.id, ...m.subs.map((s) => s.id)]));
  const width = Math.max(CARD_W, ...members.map((m) => m.card.width)) + PAD * 2;

  let x0: number;
  let y0: number;
  if (at) {
    x0 = Math.round(at.x - width / 2);
    y0 = Math.round(at.y - HEAD / 2);
  } else {
    const rest = bounds(doc.nodes.filter((n) => !moving.has(n.id)));
    x0 = rest ? rest.x + rest.w + COL_GAP : 0;
    y0 = rest ? rest.y : 0;
  }

  const placed = new Map<string, CanvasNode>();
  let y = y0 + HEAD;
  for (const { card, subs } of members) {
    placed.set(card.id, { ...card, x: x0 + PAD, y });
    y += card.height;
    for (const s of subs) {
      y += SUB_GAP;
      placed.set(s.id, { ...s, x: x0 + PAD + SUB_INDENT, y, width: card.width - SUB_INDENT, height: SUB_H });
      y += SUB_H;
    }
    y += GAP;
  }
  const height = members.length ? y - GAP + PAD - y0 : HEAD + CARD_H + PAD;
  const group: CanvasNode = { id: groupId, type: "group", label: label || "미분류", x: x0, y: y0, width, height };
  // 영역은 맨 앞(아래 층)에 — 카드를 덮지 않는다.
  const nodes = [group, ...doc.nodes.map((n) => placed.get(n.id) ?? n)];
  return { doc: { ...doc, nodes }, groupId, moved: [...placed.keys()] };
}

// ---- 크기 · 자석 --------------------------------------------------------------------

/** 크기 손잡이의 방향 — 변(n · s · e · w)과 모서리. */
export type Dir = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

/**
 * 손잡이를 (dx, dy) 만큼 끈 사각형. 왼쪽 · 위쪽 손잡이는 반대 변을 붙박고 x · y 를 옮긴다. 최소 크기에서 멈춘다 —
 * 반대 변을 넘어 뒤집히지 않는다.
 *
 * `keepAspect`(끄는 동안 Shift)면 처음 비율을 지킨다. 모서리는 더 많이 끈 축을 따르고, 변을 끌면 다른 축이 비율대로
 * 따라온다(가운데를 붙박고 양쪽으로). 최소 크기도 비율을 지키며 넘긴다.
 */
export function resizeRect(r: Rect, dir: Dir, dx: number, dy: number, min: [number, number], keepAspect = false): Rect {
  const [mw, mh] = min;
  if (keepAspect && r.w > 0 && r.h > 0) return resizeKeep(r, dir, dx, dy, mw, mh);
  let { x, y, w, h } = r;
  if (dir.includes("e")) w = Math.max(mw, r.w + dx);
  if (dir.includes("w")) {
    w = Math.max(mw, r.w - dx);
    x = r.x + r.w - w;
  }
  if (dir.includes("s")) h = Math.max(mh, r.h + dy);
  if (dir.includes("n")) {
    h = Math.max(mh, r.h - dy);
    y = r.y + r.h - h;
  }
  return { x, y, w, h };
}

function resizeKeep(r: Rect, dir: Dir, dx: number, dy: number, mw: number, mh: number): Rect {
  const ratio = r.w / r.h;
  const hx = dir.includes("e") ? 1 : dir.includes("w") ? -1 : 0;
  const hy = dir.includes("s") ? 1 : dir.includes("n") ? -1 : 0;
  let w = r.w + hx * dx;
  let h = r.h + hy * dy;
  if (hx && hy) {
    if (Math.abs(w / r.w - 1) >= Math.abs(h / r.h - 1)) h = w / ratio;
    else w = h * ratio;
  } else if (hx) h = w / ratio;
  else w = h * ratio;
  if (w < mw) {
    w = mw;
    h = w / ratio;
  }
  if (h < mh) {
    h = mh;
    w = h * ratio;
  }
  const x = hx < 0 ? r.x + r.w - w : hx > 0 ? r.x : r.x + (r.w - w) / 2;
  const y = hy < 0 ? r.y + r.h - h : hy > 0 ? r.y : r.y + (r.h - h) / 2;
  return { x, y, w, h };
}

const distTo = (r: Rect, p: { x: number; y: number }) =>
  Math.hypot(Math.max(r.x - p.x, 0, p.x - (r.x + r.w)), Math.max(r.y - p.y, 0, p.y - (r.y + r.h)));

/**
 * 선 끝의 자석 — 점에서 `radius` 안에 있는 카드 중 붙을 것과 그 변. 점을 품은 카드가 있으면 그중 위에 그려진 것
 * (배열 뒤쪽), 없으면 가장 가까운 것. 영역은 보지 않는다(큰 영역 몸통에서 놓으면 취소가 되도록 — 영역에는 이름표에
 * 놓아 잇는다). `ok` 가 거른다(서브업무 카드 · 반대쪽 끝의 노드).
 */
export function snapTarget(
  nodes: CanvasNode[],
  p: { x: number; y: number },
  radius: number,
  ok: (n: CanvasNode) => boolean = () => true,
): { id: string; side: Side } | null {
  let best: { n: CanvasNode; d: number; i: number } | null = null;
  nodes.forEach((n, i) => {
    if (n.type === "group" || !ok(n)) return;
    const d = distTo(rectOf(n), p);
    if (d > radius) return;
    // 품은 것끼리는 위에 그려진 것(뒤쪽), 아니면 가까운 것.
    if (!best || d < best.d || (d === 0 && best.d === 0 && i > best.i)) best = { n, d, i };
  });
  if (!best) return null;
  const { n } = best as { n: CanvasNode };
  return { id: n.id, side: nearestSide(rectOf(n), p) };
}

// ---- 이은 오브젝트 -------------------------------------------------------------------

/** 완료할 때 업무 폴더로 따라가는 오브젝트의 종류. */
export type LinkedKind = "memo" | "check" | "inline" | "image";

/** 업무에 선으로 이어진 오브젝트 하나(사슬이면 앞 오브젝트를 `from` 으로). */
export interface LinkedObject {
  id: string;
  kind: LinkedKind;
  node: CanvasNode;
  /** 이어 온 선의 이름들(없으면 빈 배열). */
  via: string[];
  /** 앞 오브젝트의 노드 id — 업무 카드에 바로 이어졌으면 `null`. */
  from: string | null;
  depth: number;
}

/**
 * 오브젝트의 종류 — 메모 · 체크리스트 · 인라인 카드 · 그림. 업무 · 서브업무 카드, 영역, 자유선, 링크 · 그림이 아닌 파일은
 * `null` 이고 사슬은 거기서 멈춘다(다른 업무의 것을 끌어오지 않게).
 */
export function linkedKind(n: CanvasNode): LinkedKind | null {
  if (isTaskNode(n) || isSubNode(n)) return null;
  if (n.type === "text") return checkOf(n) ? "check" : isInlineNode(n) ? "inline" : "memo";
  return isImageNode(n) ? "image" : null;
}

/** 실을 것이 있는가 — 빈 메모 · 빈 체크리스트는 지나가되 싣지 않는다. */
function hasContent(kind: LinkedKind, n: CanvasNode): boolean {
  if (kind === "memo") return !!(n.text ?? "").trim();
  if (kind === "check") {
    const c = checkOf(n);
    return !!c && (!!c.title || c.items.length > 0);
  }
  return true;
}

/** 업무 카드에서 선(방향 무관)을 따라 닿는 오브젝트 전부 — 빈 것까지. 너비 우선, 같은 깊이에서는 위 → 아래, 왼 → 오른. */
function walkLinked(doc: CanvasDoc, taskId: string): LinkedObject[] {
  const start = `${TASK_PREFIX}${taskId}`;
  const byId = new Map(doc.nodes.map((n) => [n.id, n]));
  if (!byId.has(start)) return [];
  const adj = new Map<string, { to: string; label: string }[]>();
  const link = (a: string, b: string, label: string) => {
    const l = adj.get(a) ?? [];
    l.push({ to: b, label });
    adj.set(a, l);
  };
  for (const e of doc.edges) {
    const label = (e.label ?? "").trim();
    link(e.fromNode, e.toNode, label);
    link(e.toNode, e.fromNode, label);
  }
  const seen = new Set([start]);
  const out: LinkedObject[] = [];
  let frontier = [start];
  let depth = 0;
  while (frontier.length) {
    depth++;
    const next = new Map<string, { from: string; via: string[]; kind: LinkedKind }>();
    for (const cur of frontier) {
      for (const { to, label } of adj.get(cur) ?? []) {
        const node = byId.get(to);
        const kind = node ? linkedKind(node) : null;
        if (seen.has(to) || !node || !kind) continue;
        const ent = next.get(to) ?? { from: cur, via: [], kind };
        if (label && ent.from === cur && !ent.via.includes(label)) ent.via.push(label);
        next.set(to, ent);
      }
    }
    const level = [...next.keys()].map((id) => byId.get(id)!).sort((a, b) => a.y - b.y || a.x - b.x);
    for (const n of level) {
      seen.add(n.id);
      const ent = next.get(n.id)!;
      out.push({ id: n.id, kind: ent.kind, node: n, via: ent.via, from: ent.from === start ? null : ent.from, depth });
    }
    frontier = level.map((n) => n.id);
  }
  return out;
}

/**
 * 업무 카드에서 선(방향 무관)을 따라 닿는 오브젝트 — 메모 · 체크리스트 · 인라인 카드 · 그림과 그것들끼리 이어진 사슬까지.
 * 업무 카드 · 서브업무 · 영역 · 자유선 · 그 밖의 노드는 건너지 않는다. 빈 메모 · 빈 체크리스트는 싣지 않지만 그 너머의
 * 사슬은 따라간다. 완료할 때 이것들이 업무 폴더로 간다(`useStore.snapshotBoardObjects`).
 */
export function linkedObjects(doc: CanvasDoc, taskId: string): LinkedObject[] {
  return walkLinked(doc, taskId).filter((o) => hasContent(o.kind, o.node));
}

/** 보드 메모 스냅샷의 첫 줄 — 이 표시가 있는 파일만 다시 덮어쓴다(사용자가 같은 이름으로 만든 파일은 건드리지 않는다). */
export const BOARD_MEMO_MARK = "<!-- contextflow:board-memos -->";

export const isBoardMemoText = (text: string) => text.replace(/^﻿/, "").trimStart().startsWith(BOARD_MEMO_MARK);

const KIND_LABEL: Record<LinkedKind, string> = { memo: "메모", check: "체크리스트", inline: "인라인 기록", image: "이미지" };

/**
 * `BOARD_MEMO_FILE` 의 본문 — 위키 반영 · 보관함에서 읽힌다. 오브젝트마다 절이 하나다. `images` 는 그림 노드 id →
 * 업무 폴더로 옮긴 파일의 업무 폴더 기준 경로(옮기지 못했으면 없다).
 */
export function boardNoteMarkdown(
  title: string,
  objs: LinkedObject[],
  stamp: string,
  images: ReadonlyMap<string, string> = new Map(),
): string {
  const count: Record<LinkedKind, number> = { memo: 0, check: 0, inline: 0, image: 0 };
  const name = new Map<string, string>();
  for (const o of objs) name.set(o.id, `${KIND_LABEL[o.kind]} ${++count[o.kind]}`);
  const kinds = (Object.keys(count) as LinkedKind[]).filter((k) => count[k]).map((k) => `${KIND_LABEL[k]} ${count[k]}`);
  const parts = [
    BOARD_MEMO_MARK,
    "# 업무 보드 메모",
    "",
    `업무 보드에서 「${title}」 업무 카드에 선으로 이어 둔 것 ${objs.length}개${kinds.length ? `(${kinds.join(" · ")})` : ""} — 보관할 때 옮겨 적었다(${stamp}). 다시 완료하면 그때의 것으로 바뀐다.`,
  ];
  for (const o of objs) {
    const via = o.via.length ? ` — ${o.via.join(" · ")}` : "";
    const from = o.from ? (name.has(o.from) ? ` (${name.get(o.from)}에서 이어짐)` : " (다른 오브젝트에서 이어짐)") : "";
    parts.push("", `## ${name.get(o.id)}${via}${from}`);
    const due = dueOf(o.node);
    if (due) parts.push("", `예정일: ${due}`);
    parts.push("", objectBody(o, images));
  }
  return `${parts.join("\n")}\n`;
}

function objectBody(o: LinkedObject, images: ReadonlyMap<string, string>): string {
  if (o.kind === "check") return checkText(checkOf(o.node)!);
  if (o.kind === "image") {
    const rel = images.get(o.id);
    return rel ? imageMarkdown(rel) : `(그림 파일을 옮기지 못했다 — 보드의 \`${o.node.file ?? ""}\`)`;
  }
  return (o.node.text ?? "").trim();
}

// ---- 겹침 순서 ----------------------------------------------------------------------

/** 맨 앞으로 · 맨 뒤로 · 앞으로(한 칸) · 뒤로(한 칸). */
export type StackOp = "front" | "back" | "forward" | "backward";

/**
 * 그리기 층 — 영역은 늘 카드 밑에 깔린다(캔버스가 영역을 먼저, 카드를 위에 그린다). 순서는 같은 층 안에서만 바꾼다.
 * 메모 · 인라인 카드 · 자유선 · 업무 카드는 한 층이다.
 */
const layerOf = (n: Pick<CanvasNode, "type">) => (n.type === "group" ? 0 : 1);

function reorderLayer(seq: CanvasNode[], pick: Set<string>, op: StackOp): CanvasNode[] {
  if (!seq.some((n) => pick.has(n.id))) return seq;
  let arr: CanvasNode[];
  if (op === "front" || op === "back") {
    const mine = seq.filter((n) => pick.has(n.id));
    const rest = seq.filter((n) => !pick.has(n.id));
    arr = op === "front" ? [...rest, ...mine] : [...mine, ...rest];
  } else {
    arr = [...seq];
    const up = op === "forward";
    // 앞으로는 위에서부터, 뒤로는 아래에서부터 — 고른 것끼리의 순서를 지킨다.
    const order = up ? [...arr.keys()].reverse() : [...arr.keys()];
    for (const start of order) {
      const n = seq[start];
      if (!pick.has(n.id)) continue;
      const i = arr.indexOf(n);
      const step = up ? 1 : -1;
      // 겹치는 첫 노드 너머로 — 겹치는 것이 없으면 바로 다음 것 너머로(어쨌든 한 칸은 간다).
      let first = -1;
      let hit = -1;
      for (let j = i + step; j >= 0 && j < arr.length; j += step) {
        if (pick.has(arr[j].id)) continue;
        if (first < 0) first = j;
        if (overlaps(rectOf(arr[j]), rectOf(n))) {
          hit = j;
          break;
        }
      }
      const j = hit >= 0 ? hit : first;
      if (j < 0) continue;
      arr.splice(i, 1);
      // 같은 j 에 끼우면 된다 — 위로 가면 뺀 자리만큼 그 노드가 당겨져 j 는 그 바로 위, 아래로 가면 그 바로 밑이다.
      arr.splice(j, 0, n);
    }
  }
  return arr.every((n, i) => n === seq[i]) ? seq : arr;
}

/**
 * 고른 노드들의 겹침 순서를 바꾼다 — JSON Canvas 는 노드 배열의 순서가 곧 쌓는 순서라 Obsidian 에서도 같게 보인다.
 * 층(영역 · 그 밖)마다 따로, 층끼리 섞인 배열의 자리는 그대로 둔 채 그 층의 자리 안에서만 돌린다(파일의 변화를 줄인다).
 * 바뀐 것이 없으면 같은 문서를 돌려준다.
 */
export function restack(doc: CanvasDoc, ids: string[], op: StackOp): CanvasDoc {
  const pick = new Set(ids);
  const out = [...doc.nodes];
  let changed = false;
  for (const layer of [0, 1]) {
    const slots: number[] = [];
    out.forEach((n, i) => {
      if (layerOf(n) === layer) slots.push(i);
    });
    const seq = slots.map((i) => out[i]);
    const next = reorderLayer(seq, pick, op);
    if (next === seq) continue;
    changed = true;
    slots.forEach((i, k) => {
      out[i] = next[k];
    });
  }
  return changed ? { ...doc, nodes: out } : doc;
}

/** 더 올릴(내릴) 수 있는가 — 같은 층에서 고른 것 위(아래)에 고르지 않은 것이 하나라도 있으면. 메뉴 항목을 끈다. */
export function restackable(doc: CanvasDoc, ids: string[]): { up: boolean; down: boolean } {
  const pick = new Set(ids);
  let up = false;
  let down = false;
  for (const layer of [0, 1]) {
    const seq = doc.nodes.filter((n) => layerOf(n) === layer);
    const at = seq.map((n, i) => (pick.has(n.id) ? i : -1)).filter((i) => i >= 0);
    if (!at.length) continue;
    const others = seq.map((n, i) => (pick.has(n.id) ? -1 : i)).filter((i) => i >= 0);
    if (others.some((i) => i > Math.min(...at))) up = true;
    if (others.some((i) => i < Math.max(...at))) down = true;
  }
  return { up, down };
}

// ---- 선택 · 옮기기 · 정돈 ----------------------------------------------------------------

/**
 * 범위 선택 — 영역은 범위 안에 통째로 들어와야 고른다(카테고리 영역 안에서 끌어 카드를 고를 때 그 영역까지 딸려
 * 오지 않게). 그 밖의 노드는 겹치기만 해도 고른다.
 */
export function marqueeHits(nodes: CanvasNode[], r: Rect): string[] {
  return nodes.filter((n) => (n.type === "group" ? inside(rectOf(n), r) : overlaps(rectOf(n), r))).map((n) => n.id);
}

/** 고른 것을 옮길 때 함께 가는 것 — 영역은 안에 든 것과, 업무 카드는 그 서브업무 카드와. */
export function movingSet(doc: CanvasDoc, ids: string[]): Set<string> {
  const moving = new Set(ids);
  for (const id of ids) {
    const g = doc.nodes.find((x) => x.id === id);
    if (g?.type === "group") for (const c of contained(doc, g)) moving.add(c.id);
  }
  for (const id of [...moving]) {
    const tid = taskIdOf({ id });
    if (tid) for (const s of subsOf(doc.nodes, tid)) moving.add(s.id);
  }
  return moving;
}

/** 노드들을 (dx, dy) 만큼 — 좌표는 정수로. */
export function translate(doc: CanvasDoc, ids: Iterable<string>, dx: number, dy: number): CanvasDoc {
  const set = new Set(ids);
  if (!set.size || (!dx && !dy)) return doc;
  return {
    ...doc,
    nodes: doc.nodes.map((n) => (set.has(n.id) ? { ...n, x: Math.round(n.x + dx), y: Math.round(n.y + dy) } : n)),
  };
}

/** 정돈 · 배치의 한 단위 — 대표 노드(`id`)와 함께 움직이는 것(`members`, 대표 포함), 그 바깥 사각형. */
export interface LayoutUnit {
  id: string;
  members: string[];
  r: Rect;
}

/**
 * 고른 것을 따로 놓을 단위로 — 고른 영역에 든 것 · 고른 업무 카드의 서브카드는 따로 놓지 않고 그 부모를 따라간다
 * (`movingSet`). 큰 것부터 거둬 가서 안에 든 것이 두 번 잡히지 않는다. 순서는 큰 것부터.
 */
export function layoutUnits(doc: CanvasDoc, ids: string[]): LayoutUnit[] {
  const want = new Set(ids);
  const picked = doc.nodes.filter((n) => want.has(n.id));
  const units: LayoutUnit[] = [];
  const taken = new Set<string>();
  const foot = (m: Iterable<string>) => {
    const set = new Set(m);
    return bounds(doc.nodes.filter((n) => set.has(n.id)))!;
  };
  const sized = picked
    .map((n) => ({ n, m: movingSet(doc, [n.id]) }))
    .sort((a, b) => {
      const ra = foot(a.m);
      const rb = foot(b.m);
      return rb.w * rb.h - ra.w * ra.h;
    });
  for (const { n, m } of sized) {
    if (taken.has(n.id)) continue;
    const members = [...m].filter((x) => x === n.id || !taken.has(x));
    for (const x of members) taken.add(x);
    units.push({ id: n.id, members, r: foot(members) });
  }
  return units;
}

/**
 * [격자로 정돈] — 고른 것만 고른 범위의 왼쪽 위에서부터 격자로 늘어놓는다. 고르지 않은 것은 움직이지 않는다.
 *
 * * 단위: 고른 영역에 든 것 · 고른 업무 카드의 서브카드는 따로 놓지 않고 그 부모를 따라간다(`movingSet`). 단위의 자리는
 *   따라가는 것까지 품은 바깥 사각형이다.
 * * 순서: 지금 보이는 대로 — 위 → 아래로 줄을 묶고(윗변이 그 줄 첫 단위의 가운데보다 위면 같은 줄), 줄 안에서 왼쪽 → 오른쪽.
 * * 열 수는 `ceil(√n)`, 열 너비 · 줄 높이는 그 열 · 줄에서 가장 큰 것, 사이는 `gap`.
 */
export function arrangeGrid(doc: CanvasDoc, ids: string[], gap = 24): CanvasDoc {
  const units = layoutUnits(doc, ids);
  if (units.length < 2) return doc;

  const byY = [...units].sort((a, b) => a.r.y - b.r.y || a.r.x - b.r.x);
  const rows: { top: number; h: number; items: typeof units }[] = [];
  for (const u of byY) {
    const row = rows[rows.length - 1];
    if (row && u.r.y < row.top + row.h / 2) row.items.push(u);
    else rows.push({ top: u.r.y, h: u.r.h, items: [u] });
  }
  const order = rows.flatMap((row) => row.items.sort((a, b) => a.r.x - b.r.x));

  const cols = Math.ceil(Math.sqrt(order.length));
  const nrows = Math.ceil(order.length / cols);
  const colW = Array.from({ length: cols }, () => 0);
  const rowH = Array.from({ length: nrows }, () => 0);
  order.forEach((u, k) => {
    colW[k % cols] = Math.max(colW[k % cols], u.r.w);
    rowH[Math.floor(k / cols)] = Math.max(rowH[Math.floor(k / cols)], u.r.h);
  });
  const x0 = Math.min(...order.map((u) => u.r.x));
  const y0 = Math.min(...order.map((u) => u.r.y));
  const colX = colW.map((_, c) => x0 + colW.slice(0, c).reduce((a, b) => a + b, 0) + gap * c);
  const rowY = rowH.map((_, r) => y0 + rowH.slice(0, r).reduce((a, b) => a + b, 0) + gap * r);

  const shift = new Map<string, { dx: number; dy: number }>();
  order.forEach((u, k) => {
    const dx = colX[k % cols] - u.r.x;
    const dy = rowY[Math.floor(k / cols)] - u.r.y;
    for (const id of u.members) shift.set(id, { dx, dy });
  });
  let changed = false;
  const nodes = doc.nodes.map((n) => {
    const d = shift.get(n.id);
    if (!d) return n;
    const x = Math.round(n.x + d.dx);
    const y = Math.round(n.y + d.dy);
    if (x === n.x && y === n.y) return n;
    changed = true;
    return { ...n, x, y };
  });
  return changed ? { ...doc, nodes } : doc;
}

// ---- 자유선 ------------------------------------------------------------------------

/**
 * 자유선 노드의 type — JSON Canvas 에 없는 앱 전용 노드다. Obsidian 은 모르는 노드를 그리지 않으므로 거기서는 보이지
 * 않는다(앱은 모르는 키처럼 지켜서 다시 쓴다). 점은 노드 왼쪽 위 기준 상대 좌표를 `"x,y x,y …"` 한 줄로 —
 * 숫자 배열이면 탭 들여쓰기 JSON 에서 숫자마다 한 줄이 되어 파일이 부푼다.
 */
export const INK_TYPE = "cf-ink";
export const isInk = (n: Pick<CanvasNode, "type">) => n.type === INK_TYPE;
/** 굵기 — 가늘게 · 보통 · 굵게. */
export const INK_WIDTHS = [2, 4, 8] as const;
export const INK_WIDTH = 4;
/** 색을 고르지 않은 자유선의 색. */
export const INK_COLOR = "#3a3630";
/** 획 둘레의 여유 — 테두리에 걸린 획 끝이 잘리지 않고, 눌러 고르기 쉽게. */
const INK_PAD = 4;

const r1 = (n: number) => Math.round(n * 10) / 10;

/** Ramer–Douglas–Peucker — `eps` 안쪽으로 휜 점을 걷는다(손떨림 · 촘촘한 mousemove). 처음 · 끝 점은 남긴다. */
export function simplifyStroke(points: Pt[], eps: number): Pt[] {
  if (points.length <= 2) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const pa = points[a];
    const pb = points[b];
    const len = Math.hypot(pb.x - pa.x, pb.y - pa.y);
    let far = -1;
    let dist = eps;
    for (let i = a + 1; i < b; i++) {
      const p = points[i];
      const d = len
        ? Math.abs((pb.y - pa.y) * p.x - (pb.x - pa.x) * p.y + pb.x * pa.y - pb.y * pa.x) / len
        : Math.hypot(p.x - pa.x, p.y - pa.y);
      if (d > dist) {
        dist = d;
        far = i;
      }
    }
    if (far >= 0) {
      keep[far] = 1;
      stack.push([a, far], [far, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

/** 점들(캔버스 좌표)로 자유선 노드를 만든다 — 테두리는 점의 범위에 굵기 반 + 여유. x · y 는 정수(파일이 반올림한다). */
export function inkNode(points: Pt[], width: number, color?: string, id = newId()): CanvasNode {
  const pad = width / 2 + INK_PAD;
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x = Math.floor(Math.min(...xs) - pad);
  const y = Math.floor(Math.min(...ys) - pad);
  const x1 = Math.ceil(Math.max(...xs) + pad);
  const y1 = Math.ceil(Math.max(...ys) + pad);
  return {
    id,
    type: INK_TYPE,
    x,
    y,
    width: Math.max(1, x1 - x),
    height: Math.max(1, y1 - y),
    inkPoints: points.map((p) => `${r1(p.x - x)},${r1(p.y - y)}`).join(" "),
    inkWidth: width,
    ...(color ? { color } : {}),
  };
}

/** 노드에 적힌 점(노드 기준 상대 좌표). 모양이 틀린 쌍은 건너뛴다. */
export function inkPoints(n: CanvasNode): Pt[] {
  if (typeof n.inkPoints !== "string") return [];
  const out: Pt[] = [];
  for (const pair of n.inkPoints.trim().split(/\s+/)) {
    const [a, b] = pair.split(",").map(Number);
    if (Number.isFinite(a) && Number.isFinite(b)) out.push({ x: a, y: b });
  }
  return out;
}

export function inkWidthOf(n: CanvasNode): number {
  return typeof n.inkWidth === "number" && n.inkWidth > 0 ? n.inkWidth : INK_WIDTH;
}

/** 굵기를 바꾼다 — 점의 자리(캔버스 좌표)는 그대로, 여유만 다시. 색 · 모르는 키는 지킨다. */
export function restrokeInk(n: CanvasNode, width: number): CanvasNode {
  const abs = inkPoints(n).map((p) => ({ x: p.x + n.x, y: p.y + n.y }));
  if (!abs.length) return { ...n, inkWidth: width };
  const m = inkNode(abs, width, undefined, n.id);
  return { ...n, x: m.x, y: m.y, width: m.width, height: m.height, inkPoints: m.inkPoints, inkWidth: width };
}

/** 점을 잇는 부드러운 SVG 경로 — 점과 점의 가운데를 지나는 2차 곡선. 점 하나면 제자리 선(둥근 끝으로 점이 된다). */
export function inkPath(points: Pt[]): string {
  if (!points.length) return "";
  const f = (p: Pt) => `${r1(p.x)},${r1(p.y)}`;
  if (points.length === 1) return `M${f(points[0])} L${f(points[0])}`;
  if (points.length === 2) return `M${f(points[0])} L${f(points[1])}`;
  let d = `M${f(points[0])}`;
  for (let i = 1; i < points.length - 1; i++) {
    const mid = { x: (points[i].x + points[i + 1].x) / 2, y: (points[i].y + points[i + 1].y) / 2 };
    d += ` Q${f(points[i])} ${f(mid)}`;
  }
  return `${d} L${f(points[points.length - 1])}`;
}

// ---- 인라인 템플릿 카드 --------------------------------------------------------------

/**
 * 인라인 템플릿 업무 카드의 id 접두사. 카드는 텍스트 노드라 Obsidian 에서도 문장으로 보이고, 앱은 `cfInline`
 * (템플릿 · 칸 값 · 상세 내용 · 오늘의 한일 기록)을 읽는다. 키를 잃으면(Obsidian 이 버렸다) 평범한 메모로 돌아간다.
 */
export const INLINE_PREFIX = "cf-inl-";
export const INLINE_W = 240;
export const INLINE_H = 110;

export interface InlineData {
  /** 인라인 템플릿 id. */
  tpl: string;
  vals: Record<string, string>;
  /** 상세 내용 — 오늘의 한일 줄의 본문. */
  note: string;
  /** 오늘의 한일 줄 id — 아직 남기지 않았으면 `null`. */
  entry: number | null;
  /** 남긴 날짜(`YYYY-MM-DD`). */
  day: string | null;
}

/** 인라인 카드의 값. 인라인 카드가 아니면 `null`. */
export function inlineOf(n: { id: string; type: string; cfInline?: unknown }): InlineData | null {
  if (!n.id.startsWith(INLINE_PREFIX) || n.type !== "text") return null;
  const raw = n.cfInline;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.tpl !== "string" || !o.tpl) return null;
  const vals: Record<string, string> = {};
  if (o.vals && typeof o.vals === "object" && !Array.isArray(o.vals))
    for (const [k, v] of Object.entries(o.vals as Record<string, unknown>)) if (typeof v === "string") vals[k] = v;
  return {
    tpl: o.tpl,
    vals,
    note: typeof o.note === "string" ? o.note : "",
    entry: typeof o.entry === "number" && Number.isFinite(o.entry) ? o.entry : null,
    day: typeof o.day === "string" && o.day ? o.day : null,
  };
}

export const isInlineNode = (n: { id: string; type: string; cfInline?: unknown }) => inlineOf(n) !== null;

/** Obsidian 에서 보일 카드의 글 — 템플릿 이름, 채운 문장, 상세 내용. 상세 입력을 저장할 때마다 다시 쓴다. */
export function inlineCardText(name: string, sentence: string, note: string): string {
  const tail = note.trim() ? `\n\n${note.trim()}` : "";
  return `⚡ ${name}\n\n${sentence}${tail}`;
}

type TplLike = { id: string; name: string; pattern: string };

/** 새 인라인 카드 — 칸은 비어 있고 아직 기록 전. 우클릭한 점이 카드의 가운데 위쪽에 오게. */
export function inlineNode(tpl: TplLike, at: Pt): CanvasNode {
  const data: InlineData = { tpl: tpl.id, vals: {}, note: "", entry: null, day: null };
  return {
    id: `${INLINE_PREFIX}${newId()}`,
    type: "text",
    text: inlineCardText(tpl.name, render(tpl.pattern, {}), ""),
    x: Math.round(at.x - INLINE_W / 2),
    y: Math.round(at.y - 20),
    width: INLINE_W,
    height: INLINE_H,
    cfInline: data,
  };
}

/** 카드의 값을 바꾼다 — 글도 다시 쓴다(템플릿을 모르면 글은 그대로). */
export function withInline(n: CanvasNode, data: InlineData, tpl?: TplLike): CanvasNode {
  const next: CanvasNode = { ...n, cfInline: { ...data, vals: { ...data.vals } } };
  if (tpl) next.text = inlineCardText(tpl.name, render(tpl.pattern, data.vals), data.note);
  return next;
}

// ---- 메모 → 오늘의 한일 --------------------------------------------------------------

/**
 * 메모를 오늘의 한일 한 줄로 — 첫 줄(제목 표시 · 목록 기호를 걷은 것)이 제목, 나머지 줄이 내용. 빈 메모면 제목이 빈다.
 */
export function memoLine(text: string | undefined): { title: string; body: string } {
  const raw = (text ?? "").replace(/^﻿/, "").replace(/\r\n?/g, "\n").split("\n");
  const i = raw.findIndex((l) => l.trim());
  if (i < 0) return { title: "", body: "" };
  const first = raw[i].trim();
  const title =
    first
      .replace(/^#{1,6}\s+/, "")
      .replace(/^(?:[-*+]|\d+\.)\s+(?:\[[ xX]\]\s+)?/, "")
      .trim() || first;
  const body = raw
    .slice(i + 1)
    .join("\n")
    .replace(/^\s*\n/, "")
    .trimEnd();
  return { title, body };
}

// ---- 체크리스트 ----------------------------------------------------------------------

/**
 * 체크리스트 카드의 id 접두사. 카드는 텍스트 노드이고 글은 마크다운 할 일 목록(`- [ ] 항목`)이라 Obsidian 캔버스에서도
 * 체크박스로 보인다. 앱은 `cfCheck`(한 건 · 여러 건)를 읽는다 — 키를 잃으면 할 일 목록이 든 평범한 메모가 된다.
 */
export const CHECK_PREFIX = "cf-chk-";
export const CHECK_W = 240;
const CHECK_ROW = 24;

export type CheckMode = "one" | "many";

export interface CheckItem {
  text: string;
  done: boolean;
}

export interface CheckData {
  mode: CheckMode;
  /** 여러 건의 제목(선택). 한 건은 늘 빈다. */
  title: string;
  items: CheckItem[];
}

const CHECK_LINE = /^\s*(?:[-*+]|\d+\.)\s+\[([ xX])\]\s?(.*)$/;
const LIST_LINE = /^\s*(?:[-*+]|\d+\.)\s+(.*)$/;

/**
 * 할 일 목록 글 → 제목 · 항목. 첫 항목 앞의 줄은 제목(제목 표시 `#` 는 걷는다), 첫 항목 뒤의 평범한 줄은 안 한 항목이다
 * (Obsidian 에서 `- 항목` 으로 덧붙여도 잃지 않게). 빈 항목은 걷는다.
 */
export function parseChecklist(text: string): { title: string; items: CheckItem[] } {
  const lines = (text ?? "").replace(/^﻿/, "").replace(/\r\n?/g, "\n").split("\n");
  const head: string[] = [];
  const items: CheckItem[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const m = CHECK_LINE.exec(raw);
    if (m) {
      if (m[2].trim()) items.push({ text: m[2].trim(), done: m[1] !== " " });
      continue;
    }
    if (!items.length) {
      head.push(line.replace(/^#{1,6}\s+/, ""));
      continue;
    }
    const li = LIST_LINE.exec(raw);
    const t = (li ? li[1] : line).trim();
    if (t) items.push({ text: t, done: false });
  }
  return { title: head.join(" ").trim(), items };
}

/** 체크리스트 카드의 값. 체크리스트가 아니면 `null`. */
export function checkOf(n: { id: string; type: string; text?: string; cfCheck?: unknown }): CheckData | null {
  if (!n.id.startsWith(CHECK_PREFIX) || n.type !== "text") return null;
  const mode = n.cfCheck === "one" || n.cfCheck === "many" ? n.cfCheck : null;
  if (!mode) return null;
  const p = parseChecklist(n.text ?? "");
  if (mode === "one") {
    const items = p.items.length ? p.items : p.title ? [{ text: p.title, done: false }] : [];
    return { mode, title: "", items };
  }
  return { mode, title: p.title, items: p.items };
}

export const isCheckNode = (n: { id: string; type: string; text?: string; cfCheck?: unknown }) => checkOf(n) !== null;

/** 체크리스트의 글 — 제목 줄(여러 건만), 빈 줄, `- [ ] 항목`. 빈 항목은 쓰지 않는다. */
export function checkText(d: CheckData): string {
  const items = d.items.filter((i) => i.text.trim()).map((i) => `- [${i.done ? "x" : " "}] ${i.text.trim()}`);
  const title = d.mode === "many" ? d.title.trim() : "";
  return [...(title ? [title] : []), ...(title && items.length ? [""] : []), ...items].join("\n");
}

/** 카드 높이 — 한 건은 한 줄, 여러 건은 머리(제목 · 진행) + 항목 줄. */
export function checkHeight(d: Pick<CheckData, "mode" | "items">): number {
  if (d.mode === "one") return 52;
  return Math.min(640, 46 + CHECK_ROW * Math.max(1, d.items.length));
}

/** 새 체크리스트 카드 — 비어 있다(곧바로 입력 상태가 된다). 우클릭한 점이 카드의 가운데 위쪽에 오게. */
export function checkNode(mode: CheckMode, at: Pt): CanvasNode {
  return {
    id: `${CHECK_PREFIX}${newId()}`,
    type: "text",
    text: "",
    x: Math.round(at.x - CHECK_W / 2),
    y: Math.round(at.y - 20),
    width: CHECK_W,
    height: checkHeight({ mode, items: [] }),
    cfCheck: mode,
  };
}

/** 값을 바꾼다 — 빈 항목은 걷고, 항목이 늘었으면 카드를 늘린다(줄이지는 않는다 — 손으로 키운 크기를 지킨다). */
export function withCheck(n: CanvasNode, d: CheckData): CanvasNode {
  const items = d.items.filter((i) => i.text.trim()).map((i) => ({ text: i.text.trim(), done: i.done }));
  const data = { ...d, items };
  return { ...n, cfCheck: d.mode, text: checkText(data), height: Math.max(n.height, checkHeight(data)) };
}

/** `i` 번째 항목의 완료를 뒤집는다. */
export function toggleCheck(n: CanvasNode, i: number): CanvasNode {
  const d = checkOf(n);
  if (!d || !d.items[i]) return n;
  const items = d.items.map((it, k) => (k === i ? { ...it, done: !it.done } : it));
  return { ...n, text: checkText({ ...d, items }) };
}

/** 체크리스트를 오늘의 한일 한 줄로 — 제목(없으면 첫 항목)이 제목, 항목들이 내용(`[x]` · `[ ]`). */
export function checkLine(d: CheckData): { title: string; body: string } {
  const lines = d.items.map((i) => `[${i.done ? "x" : " "}] ${i.text}`);
  if (d.mode === "one") return { title: d.items[0]?.text ?? "", body: d.items[0]?.done ? "[x] 완료" : "" };
  return { title: d.title || d.items[0]?.text || "", body: lines.join("\n") };
}

// ---- 예정일 ------------------------------------------------------------------------

/** 예정일 — 형식을 강제하지 않는 글(`12/10`, `다음 주 화`, `릴리스 전`). 카드 오른쪽 위 빨간 상자로 보인다. */
export const DUE_MAX = 40;

export function dueOf(n: Readonly<Record<string, unknown>>): string | null {
  return typeof n.cfDue === "string" && n.cfDue.trim() ? n.cfDue.trim().slice(0, DUE_MAX) : null;
}

/** 예정일을 붙이거나(다듬어 40자까지) 뗀다(빈 글 · `null`). */
export function withDue(n: CanvasNode, due: string | null): CanvasNode {
  const v = (due ?? "").trim().slice(0, DUE_MAX);
  const next: CanvasNode = { ...n };
  if (v) next.cfDue = v;
  else delete next.cfDue;
  return next;
}

// ---- 완료 표시 -----------------------------------------------------------------------

/**
 * 보드의 완료 표시(`cfDone`) — 카드에 사선을 긋고 내용을 흐리게 한다. 업무의 진행 상태와는 따로다: 업무를 완료하면
 * 보드에서 빠지지만, 이것은 아직 이어지는 흐름에서 끝난 단계가 얼마나 되는지 보려는 표시일 뿐이다. 오늘의 한일 ·
 * 위키에는 아무것도 남기지 않는다.
 */
export const doneOf = (n: Readonly<Record<string, unknown>>) => n.cfDone === true;

/** 완료 표시를 붙이거나 뗀다(뗄 때는 키를 두지 않는다). */
export function withDone(n: CanvasNode, on: boolean): CanvasNode {
  const next: CanvasNode = { ...n };
  if (on) next.cfDone = true;
  else delete next.cfDone;
  return next;
}

// ---- 지금 하는 업무 ------------------------------------------------------------------------

/**
 * 지금 하는 업무 — 보드에 오른 업무 · 서브업무 카드 중 지금 손대는 2~3장(`.canvas` 최상위 키 `cfNow`, 노드 id 목록). 업무의
 * 강조(frontmatter `highlight`, 개수 제한 없음)와는 따로다 — 보드 전용이고 `NOW_MAX` 장까지. 왼쪽 패널(`BoardNowPanel`)에
 * 모이고 캔버스에서는 도는 고리로 그린다. Obsidian 이 이 키를 버리면 고른 것이 풀릴 뿐이다.
 */
export const NOW_KEY = "cfNow";
export const NOW_MAX = 3;

/** 지금 하는 업무로 고를 수 있는 카드 — 업무 · 서브업무. */
export const nowable = (n: Pick<CanvasNode, "id">) => isTaskNode(n) || isSubNode(n);

/** 고른 카드 id — 문서에 있는 업무 · 서브업무 카드만, 중복 없이, 고른 순서대로 `NOW_MAX` 장까지. */
export function nowOf(doc: CanvasDoc): string[] {
  const raw = doc[NOW_KEY];
  if (!Array.isArray(raw)) return [];
  const ids = new Set(doc.nodes.filter(nowable).map((n) => n.id));
  const out: string[] = [];
  for (const id of raw) {
    if (typeof id !== "string" || !ids.has(id) || out.includes(id)) continue;
    out.push(id);
    if (out.length === NOW_MAX) break;
  }
  return out;
}

/** 목록을 통째로 바꾼다 — 비면 키를 두지 않는다. */
export function withNow(doc: CanvasDoc, ids: string[]): CanvasDoc {
  const next: CanvasDoc = { ...doc };
  const list = [...new Set(ids)].slice(0, NOW_MAX);
  if (list.length) next[NOW_KEY] = list;
  else delete next[NOW_KEY];
  return next;
}

/**
 * 하나를 넣거나 뺀다. 가득 찼으면 넣지 않고 `full`. 바뀐 것이 없으면 같은 문서를 돌려준다(되돌리기 지점을 찍지 않게).
 * 문서에 없는 id(완료 · 숨김으로 빠진 카드)는 이때 함께 걷힌다.
 */
export function toggleNow(doc: CanvasDoc, id: string, on: boolean): { doc: CanvasDoc; full: boolean } {
  const cur = nowOf(doc);
  const has = cur.includes(id);
  if (on === has) return { doc, full: false };
  if (!on) return { doc: withNow(doc, cur.filter((x) => x !== id)), full: false };
  if (!doc.nodes.some((n) => n.id === id && nowable(n))) return { doc, full: false };
  if (cur.length >= NOW_MAX) return { doc, full: true };
  return { doc: withNow(doc, [...cur, id]), full: false };
}

// ---- 메모 글자 -----------------------------------------------------------------------

/** 메모 하나 전체의 글자 크기. 보통(`m`)은 키를 두지 않는다. */
export type TextSize = "s" | "m" | "l" | "xl";

export const TEXT_SIZES: { key: TextSize; label: string; px: number }[] = [
  { key: "s", label: "작게", px: 11 },
  { key: "m", label: "보통", px: 12.5 },
  { key: "l", label: "크게", px: 15 },
  { key: "xl", label: "아주 크게", px: 19 },
];

/** 메모 글자 색 프리셋. 키만 파일에 적는다. */
export const TEXT_COLORS: Record<string, { name: string; fg: string }> = {
  red: { name: "빨강", fg: "#c8412e" },
  orange: { name: "주황", fg: "#c26a10" },
  green: { name: "초록", fg: "#2e8a57" },
  blue: { name: "파랑", fg: "#2f68c8" },
  purple: { name: "보라", fg: "#7b4fd6" },
  gray: { name: "회색", fg: "#8a847a" },
};

export interface TextStyle {
  size: TextSize;
  /** `TEXT_COLORS` 의 키. 없으면 기본 글자색. */
  color: string | null;
  /**
   * 메모 전체 굵게(`cfTextBold`). 글 일부의 굵게는 본문의 `**…**` 가 맡는다(Obsidian 도 그렇게 읽는다) — 이것은
   * 크기 · 색처럼 메모 하나 전체에 거는 모양이다.
   */
  bold: boolean;
}

export function textStyleOf(n: Readonly<Record<string, unknown>>): TextStyle {
  const size = n.cfTextSize === "s" || n.cfTextSize === "l" || n.cfTextSize === "xl" ? n.cfTextSize : "m";
  const color = typeof n.cfTextColor === "string" && TEXT_COLORS[n.cfTextColor] ? n.cfTextColor : null;
  return { size, color, bold: n.cfTextBold === true };
}

export const textPx = (size: TextSize) => TEXT_SIZES.find((t) => t.key === size)?.px ?? 12.5;

export function withTextStyle(n: CanvasNode, patch: Partial<TextStyle>): CanvasNode {
  const cur = textStyleOf(n);
  const size = patch.size ?? cur.size;
  const color = patch.color !== undefined ? patch.color : cur.color;
  const next: CanvasNode = { ...n };
  if (size === "m") delete next.cfTextSize;
  else next.cfTextSize = size;
  if (color && TEXT_COLORS[color]) next.cfTextColor = color;
  else delete next.cfTextColor;
  const bold = patch.bold ?? cur.bold;
  if (bold) next.cfTextBold = true;
  else delete next.cfTextBold;
  return next;
}

// ---- 오늘의 한일 링크 -----------------------------------------------------------------

/**
 * 메모 · 체크리스트 · 인라인 카드가 오늘의 한일에 남긴 줄 — 하루에 하나. 줄이 지워졌는지는 DB 가 안다
 * (`api.liveEntryIds`) — 지운 뒤에도 링크는 남기고, 표시는 줄이 있는지로 정한다(되돌리기가 그대로 산다).
 */
export interface LogLink {
  day: string;
  entry: number;
}

const LOG_MAX = 30;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 카드의 기록 링크 — 오래된 날부터. 인라인 카드의 옛 `cfInline.entry/day` 도 하나로 읽는다. */
export function logOf(n: { id: string; type: string; cfLog?: unknown; cfInline?: unknown }): LogLink[] {
  const out: LogLink[] = [];
  const add = (day: unknown, entry: unknown) => {
    if (typeof day !== "string" || !DAY_RE.test(day)) return;
    if (typeof entry !== "number" || !Number.isFinite(entry) || out.some((l) => l.entry === entry)) return;
    out.push({ day, entry });
  };
  if (Array.isArray(n.cfLog))
    for (const l of n.cfLog) if (l && typeof l === "object") add((l as LogLink).day, (l as LogLink).entry);
  const inl = inlineOf(n);
  if (inl && inl.entry !== null && inl.day) add(inl.day, inl.entry);
  return out.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.entry - b.entry));
}

/** 새 기록 링크를 붙인다 — 같은 날의 링크는 바꾼다. 인라인 카드는 `cfInline.entry/day` 도 이 줄로(상세 수정이 고칠 줄). */
export function withLog(n: CanvasNode, link: LogLink): CanvasNode {
  const list = [...logOf(n).filter((l) => l.day !== link.day && l.entry !== link.entry), link]
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.entry - b.entry))
    .slice(-LOG_MAX);
  const next: CanvasNode = { ...n, cfLog: list };
  const inl = inlineOf(n);
  if (inl) next.cfInline = { ...inl, vals: { ...inl.vals }, entry: link.entry, day: link.day };
  return next;
}

/** 보드에서 오늘의 한일로 등록할 수 있는 카드 — 업무 · 서브업무 · 메모 · 체크리스트 · 인라인. */
export function loggable(n: CanvasNode): "task" | "sub" | "memo" | "check" | "inline" | null {
  if (isTaskNode(n)) return "task";
  if (isSubNode(n)) return "sub";
  if (n.type !== "text") return null;
  if (checkOf(n)) return "check";
  if (isInlineNode(n)) return "inline";
  return "memo";
}

/** 완료 표시를 할 수 있는 카드 — 등록할 수 있는 카드와 같다(업무 · 서브업무 · 메모 · 체크리스트 · 인라인). */
export const markable = (n: CanvasNode) => loggable(n) !== null;

// ---- 그림 -----------------------------------------------------------------------------

/** 그림 카드 — 업무 · 서브업무가 아닌 파일 노드 중 그림 파일. Obsidian 에서 넣은 그림도 그림으로 보인다. */
export function isImageNode(n: Pick<CanvasNode, "id" | "type"> & { file?: unknown }): boolean {
  return n.type === "file" && typeof n.file === "string" && !isTaskNode(n) && !isSubNode(n) && isImagePath(n.file);
}

/** 붙여넣은 그림의 처음 크기 — 긴 변이 `max` 를 넘지 않게 줄인다(늘리지는 않는다). */
export function imageSize(w: number, h: number, max = 480): { w: number; h: number } {
  if (!(w > 0) || !(h > 0)) return { w: 320, h: 200 };
  const k = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(24, Math.round(w * k)), h: Math.max(24, Math.round(h * k)) };
}

/** 그림 카드 — 가운데가 `at` 에 오게. `file` 은 Vault 기준 경로. */
export function imageNode(file: string, at: Pt, size: { w: number; h: number }): CanvasNode {
  return {
    id: newId(),
    type: "file",
    file,
    x: Math.round(at.x - size.w / 2),
    y: Math.round(at.y - size.h / 2),
    width: size.w,
    height: size.h,
  };
}

// ---- 숨기기 ----------------------------------------------------------------------------

/**
 * 숨긴 업무 · 카테고리 — `.canvas` 최상위 키 `cfHidden`. 숨긴 노드와 선은 `nodes` · `edges` 에서 빼 이 안으로 옮겨 둔다
 * (그래서 앱에서도 Obsidian 에서도 사라진다). Obsidian 이 이 키를 버리면 숨긴 업무는 평소 자리에 다시 나타날 뿐이다.
 */
export const HIDDEN_KEY = "cfHidden";

export type HiddenKind = "task" | "cat";

export interface HiddenEntry {
  kind: HiddenKind;
  /** 업무 id, 또는 1단계 카테고리 키(소문자, 미분류는 `""`). */
  key: string;
  /** 숨길 때의 이름(업무 제목 · 카테고리 이름). */
  label: string;
  /** 숨긴 시각. */
  at: string;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
}

export function hiddenOf(doc: CanvasDoc): HiddenEntry[] {
  const raw = doc[HIDDEN_KEY];
  if (!Array.isArray(raw)) return [];
  const out: HiddenEntry[] = [];
  for (const h of raw) {
    if (!h || typeof h !== "object" || Array.isArray(h)) continue;
    const o = h as Record<string, unknown>;
    if ((o.kind !== "task" && o.kind !== "cat") || typeof o.key !== "string") continue;
    if (out.some((x) => x.kind === o.kind && x.key === o.key)) continue;
    const nodes = (Array.isArray(o.nodes) ? o.nodes : []).map(readNode).filter((n): n is CanvasNode => !!n);
    const edges = (Array.isArray(o.edges) ? o.edges : []).map(readEdge).filter((e): e is CanvasEdge => !!e);
    out.push({
      kind: o.kind,
      key: o.key,
      label: typeof o.label === "string" && o.label ? o.label : o.key,
      at: typeof o.at === "string" ? o.at : "",
      nodes,
      edges,
    });
  }
  return out;
}

function withHidden(doc: CanvasDoc, list: HiddenEntry[]): CanvasDoc {
  const next: CanvasDoc = { ...doc };
  if (list.length) next[HIDDEN_KEY] = list;
  else delete next[HIDDEN_KEY];
  return next;
}

const taskCatKey = (t: Pick<TaskMeta, "category">) => topCategory(t.category).toLowerCase();
const ownerOf = (n: Pick<CanvasNode, "id">) => taskIdOf(n) ?? parseSubId(n.id)?.taskId ?? null;

/** 보드와 숨긴 목록을 합친 문서 — 완료할 때 숨긴 업무에 이어 둔 것도 찾게(`snapshotBoardObjects`). */
export function withHiddenMerged(doc: CanvasDoc): CanvasDoc {
  const ids = new Set(doc.nodes.map((n) => n.id));
  const eids = new Set(doc.edges.map((e) => e.id));
  const nodes = [...doc.nodes];
  const edges = [...doc.edges];
  for (const h of hiddenOf(doc)) {
    for (const n of h.nodes) if (!ids.has(n.id)) (ids.add(n.id), nodes.push(n));
    for (const e of h.edges) if (!eids.has(e.id)) (eids.add(e.id), edges.push(e));
  }
  return { ...doc, nodes, edges: edges.filter((e) => ids.has(e.fromNode) && ids.has(e.toNode)) };
}

/** 숨긴 업무 id — 개별로 숨긴 업무, 숨긴 카테고리 안의 카드, 1단계 카테고리가 숨긴 카테고리인 살아 있는 업무. */
export function hiddenTaskIds(doc: CanvasDoc, live: Pick<TaskMeta, "id" | "category">[]): Set<string> {
  const list = hiddenOf(doc);
  const cats = new Set(list.filter((h) => h.kind === "cat").map((h) => h.key));
  const out = new Set(list.filter((h) => h.kind === "task").map((h) => h.key));
  for (const h of list) {
    if (h.kind !== "cat") continue;
    for (const n of h.nodes) {
      const id = taskIdOf(n);
      if (id) out.add(id);
    }
  }
  for (const t of live) if (cats.has(taskCatKey(t))) out.add(t.id);
  return out;
}

/**
 * 업무들과 함께 숨길 노드 — 업무 카드 · 서브업무 카드 · 이은 오브젝트(사슬까지). 다른 업무 카드에서도 닿는 오브젝트는
 * 남긴다(보이는 업무에 이어진 것을 감추지 않게). `extra`(카테고리 영역과 그 안의 것)도 같은 규칙이되 영역 자체는 늘 싣는다.
 */
function hideSet(doc: CanvasDoc, taskIds: ReadonlySet<string>, extra: CanvasNode[] = []): Set<string> {
  const pick = new Set<string>();
  for (const n of doc.nodes) {
    const owner = ownerOf(n);
    if (owner && taskIds.has(owner)) pick.add(n.id);
  }
  const shared = new Set<string>();
  for (const n of doc.nodes) {
    const tid = taskIdOf(n);
    if (!tid || taskIds.has(tid)) continue;
    for (const o of walkLinked(doc, tid)) shared.add(o.id);
  }
  for (const tid of taskIds) for (const o of walkLinked(doc, tid)) if (!shared.has(o.id)) pick.add(o.id);
  for (const n of extra) if (n.type === "group" || !shared.has(n.id)) pick.add(n.id);
  return pick;
}

/** 문서에서 `pick` 노드와 거기 닿는 선을 빼 숨긴 항목(`head`)에 보탠다(없으면 만든다). */
function stash(doc: CanvasDoc, head: Omit<HiddenEntry, "nodes" | "edges">, pick: ReadonlySet<string>, list = hiddenOf(doc)): CanvasDoc {
  if (!pick.size) return doc;
  const nodes = doc.nodes.filter((n) => pick.has(n.id));
  const edges = doc.edges.filter((e) => pick.has(e.fromNode) || pick.has(e.toNode));
  const eids = new Set(edges.map((e) => e.id));
  const prev = list.find((h) => h.kind === head.kind && h.key === head.key);
  const entry: HiddenEntry = prev
    ? { ...prev, nodes: [...prev.nodes, ...nodes], edges: [...prev.edges, ...edges] }
    : { ...head, nodes, edges };
  const rest = list.filter((h) => h !== prev);
  return withHidden(
    { ...doc, nodes: doc.nodes.filter((n) => !pick.has(n.id)), edges: doc.edges.filter((e) => !eids.has(e.id)) },
    [...rest, entry],
  );
}

/** 숨긴 노드 · 선을 보드로 되돌린다 — 영역은 앞(뒤에 그려지게), 나머지는 뒤. 이미 있는 id 는 건너뛰고, 선은 양 끝이 다 있을 때만. */
function restore(doc: CanvasDoc, nodes: CanvasNode[], edges: CanvasEdge[]): CanvasDoc {
  const have = new Set(doc.nodes.map((n) => n.id));
  const back: CanvasNode[] = [];
  for (const n of nodes) if (!have.has(n.id)) (have.add(n.id), back.push(n));
  const all = [...back.filter((n) => n.type === "group"), ...doc.nodes, ...back.filter((n) => n.type !== "group")];
  const eids = new Set(doc.edges.map((e) => e.id));
  const backEdges: CanvasEdge[] = [];
  for (const e of edges) {
    if (eids.has(e.id) || !have.has(e.fromNode) || !have.has(e.toNode)) continue;
    eids.add(e.id);
    backEdges.push(e);
  }
  return { ...doc, nodes: all, edges: [...doc.edges, ...backEdges] };
}

/** 항목에서 `pick` 노드를 꺼낸다 — 선은 다른 끝이 항목에 남지 않는 것만 함께(남는 것은 항목에 둔다). */
function takeFrom(h: HiddenEntry, pick: ReadonlySet<string>): { left: HiddenEntry; nodes: CanvasNode[]; edges: CanvasEdge[] } {
  const nodes = h.nodes.filter((n) => pick.has(n.id));
  const stay = new Set(h.nodes.filter((n) => !pick.has(n.id)).map((n) => n.id));
  const edges = h.edges.filter(
    (e) => (pick.has(e.fromNode) || pick.has(e.toNode)) && !stay.has(e.fromNode) && !stay.has(e.toNode),
  );
  const eids = new Set(edges.map((e) => e.id));
  return {
    left: { ...h, nodes: h.nodes.filter((n) => !pick.has(n.id)), edges: h.edges.filter((e) => !eids.has(e.id)) },
    nodes,
    edges,
  };
}

/** 업무를 보드에서 숨긴다 — 카드 · 서브업무 카드 · 이은 오브젝트(다른 보이는 업무에도 이어진 것은 남긴다). */
export function hideTask(doc: CanvasDoc, taskId: string, label: string, at: string): CanvasDoc {
  if (!doc.nodes.some((n) => n.id === `${TASK_PREFIX}${taskId}`)) return doc;
  return stash(doc, { kind: "task", key: taskId, label, at }, hideSet(doc, new Set([taskId])));
}

/**
 * 카테고리를 숨긴다 — 카테고리 영역과 그 안에 든 것(다른 카테고리의 업무 카드는 빼고), 그 카테고리 업무 전부(영역 밖으로
 * 옮겨 둔 카드도)와 각 업무의 서브업무 · 이은 오브젝트. 그 카테고리 업무를 개별로 숨긴 항목은 이 항목으로 합친다.
 */
export function hideCategory(
  doc: CanvasDoc,
  key: string,
  label: string,
  live: Pick<TaskMeta, "id" | "category">[],
  at: string,
): CanvasDoc {
  const ids = new Set(live.filter((t) => taskCatKey(t) === key).map((t) => t.id));
  const group = doc.nodes.find((n) => catKeyOf(n) === key);
  const extra: CanvasNode[] = [];
  if (group) {
    extra.push(group);
    for (const n of contained(doc, group)) {
      const owner = ownerOf(n);
      if (owner && !ids.has(owner)) continue;
      extra.push(n);
    }
  }
  const pick = hideSet(doc, ids, extra);
  const list = hiddenOf(doc);
  const singles = list.filter((h) => h.kind === "task" && ids.has(h.key));
  if (!pick.size && !singles.length) return doc;
  const prev = list.find((h) => h.kind === "cat" && h.key === key);
  const head: HiddenEntry = {
    kind: "cat",
    key,
    label: prev?.label ?? label,
    at: prev?.at ?? at,
    nodes: [...(prev?.nodes ?? []), ...singles.flatMap((h) => h.nodes)],
    edges: [...(prev?.edges ?? []), ...singles.flatMap((h) => h.edges)],
  };
  const rest = [...list.filter((h) => h !== prev && !singles.includes(h)), head];
  return stash(withHidden(doc, rest), head, pick, rest);
}

/** 숨긴 항목을 보드로 되돌린다. */
export function unhide(doc: CanvasDoc, kind: HiddenKind, key: string): CanvasDoc {
  const list = hiddenOf(doc);
  const h = list.find((x) => x.kind === kind && x.key === key);
  if (!h) return doc;
  return withHidden(restore(doc, h.nodes, h.edges), list.filter((x) => x !== h));
}

/**
 * 숨긴 목록을 업무 목록에 맞춘다(`syncTasks` 앞에서).
 *
 * * 보이던 업무의 카테고리가 숨긴 카테고리로 바뀌면 그 카테고리 항목으로 옮긴다(개별로 숨긴 업무도).
 * * 숨긴 카테고리 안 업무의 카테고리가 바뀌어 나가면 제자리(보드)로 되돌린다 — 새 카테고리도 숨겼으면 그 항목으로.
 * * 숨긴 업무가 완료 · 보관 · 삭제되면(`canPrune`) 목록에서 뺀다 — 카드 · 서브업무 카드는 걷고, 함께 숨겼던 메모 등은
 *   보이는 업무를 완료했을 때처럼 보드에 남긴다(글을 잃지 않게). 카테고리의 업무가 하나도 남지 않으면 그 항목도 걷는다.
 */
export function reconcileHidden(
  doc: CanvasDoc,
  live: Pick<TaskMeta, "id" | "category">[],
  canPrune: (taskId: string) => boolean,
): { doc: CanvasDoc; changed: boolean } {
  if (!hiddenOf(doc).length) return { doc, changed: false };
  const byId = new Map(live.map((t) => [t.id, t]));
  let cur = doc;
  let changed = false;
  const cats = () => new Set(hiddenOf(cur).filter((h) => h.kind === "cat").map((h) => h.key));

  // 1. 보이는 업무 → 숨긴 카테고리.
  {
    const hidden = cats();
    const byKey = new Map<string, Set<string>>();
    for (const n of cur.nodes) {
      const t = byId.get(taskIdOf(n) ?? "");
      if (!t || !hidden.has(taskCatKey(t))) continue;
      const set = byKey.get(taskCatKey(t)) ?? new Set<string>();
      set.add(t.id);
      byKey.set(taskCatKey(t), set);
    }
    for (const [key, ids] of byKey) {
      const head = hiddenOf(cur).find((h) => h.kind === "cat" && h.key === key)!;
      cur = stash(cur, head, hideSet(cur, ids));
      changed = true;
    }
  }

  // 2. 개별로 숨긴 업무.
  for (const h of hiddenOf(cur).filter((x) => x.kind === "task")) {
    const t = byId.get(h.key);
    const list = hiddenOf(cur);
    const me = list.find((x) => x.kind === "task" && x.key === h.key)!;
    if (!t) {
      if (!canPrune(h.key)) continue;
      const keep = me.nodes.filter((n) => ownerOf(n) !== h.key);
      cur = withHidden(restore(cur, keep, me.edges), list.filter((x) => x !== me));
      changed = true;
      continue;
    }
    const key = taskCatKey(t);
    if (!cats().has(key)) continue;
    const target = list.find((x) => x.kind === "cat" && x.key === key)!;
    const merged = { ...target, nodes: [...target.nodes, ...me.nodes], edges: [...target.edges, ...me.edges] };
    cur = withHidden(cur, list.filter((x) => x !== me && x !== target).concat(merged));
    changed = true;
  }

  // 3. 숨긴 카테고리.
  for (const h of hiddenOf(cur).filter((x) => x.kind === "cat")) {
    let me = hiddenOf(cur).find((x) => x.kind === "cat" && x.key === h.key);
    if (!me) continue;
    const gone = new Set<string>();
    const out: string[] = [];
    for (const n of me.nodes) {
      const tid = taskIdOf(n);
      if (!tid) continue;
      const t = byId.get(tid);
      if (!t) {
        if (canPrune(tid)) gone.add(tid);
      } else if (taskCatKey(t) !== h.key) out.push(tid);
    }
    if (!gone.size && !out.length) continue;
    changed = true;
    if (gone.size) {
      const drop = new Set(me.nodes.filter((n) => gone.has(ownerOf(n) ?? "")).map((n) => n.id));
      me = {
        ...me,
        nodes: me.nodes.filter((n) => !drop.has(n.id)),
        edges: me.edges.filter((e) => !drop.has(e.fromNode) && !drop.has(e.toNode)),
      };
    }
    // 나간 업무는 업무마다 — 새 카테고리도 숨겼으면 그 항목으로, 아니면 보드로.
    const leave: { key: string; nodes: CanvasNode[]; edges: CanvasEdge[] }[] = [];
    for (const tid of out) {
      const taken = takeFrom(me, hideSet({ nodes: me.nodes, edges: me.edges }, new Set([tid])));
      me = taken.left;
      leave.push({ key: taskCatKey(byId.get(tid)!), nodes: taken.nodes, edges: taken.edges });
    }
    const empty = !me.nodes.some((n) => taskIdOf(n)) && !live.some((t) => taskCatKey(t) === h.key);
    const others = hiddenOf(cur).filter((x) => !(x.kind === "cat" && x.key === h.key));
    cur = withHidden(cur, empty ? others : [...others, me]);
    if (empty) cur = restore(cur, me.nodes, me.edges);
    for (const m of leave) {
      const list = hiddenOf(cur);
      const target = list.find((x) => x.kind === "cat" && x.key === m.key);
      cur = target
        ? withHidden(cur, list.map((x) => (x === target ? { ...x, nodes: [...x.nodes, ...m.nodes], edges: [...x.edges, ...m.edges] } : x)))
        : restore(cur, m.nodes, m.edges);
    }
  }
  return { doc: cur, changed };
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
