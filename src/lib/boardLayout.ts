/**
 * 업무 보드의 **[AI 로 배치]** — 고른 것을 보기 좋게 다시 놓는다(순수 함수, 테스트 `boardLayout.test.ts`).
 *
 * 모델은 좌표를 잘 맞추지 못한다. 그래서 모델은 **구조만** 고르고(```` ```boardarrange ```` — 흐름 방향 · 묶음 · 묶음 안 순서 ·
 * 묶음의 모양) 좌표는 앱이 계산한다.
 *
 * * 단위 — [격자로 정돈] 과 같다(`layoutUnits`): 고른 영역은 안에 든 것과, 업무 카드는 서브카드와 함께 하나로 움직인다.
 * * **상위 영역** — 단위마다 그것이 든 영역(사용자가 그린 영역 · 카테고리 박스, `boardFit.parentTree`)을 찾아 영역별로
 *   나눈다(`ArrangeScope`). 카드는 자기 영역을 떠나지 않는다 — 영역마다 그 안에서 따로 놓는다. 영역을 건너는 선은 바깥 선이다.
 * * **선으로 이어진 것은 이어진 채** — 한 영역 안의 선으로 연결 요소를 만들고, 한 연결 요소는 절대 두 묶음으로 가르지 않는다
 *   (모델이 가르면 앱이 합친다). 연결 요소는 층으로 나눠(화살표 방향으로 앞 → 뒤) 흐름 방향(`LR` 가로 · `TB` 세로)으로 놓는다.
 *   여러 층을 건너는 선은 가짜 노드로 통로를 비우고, 층 안 순서는 무게중심 훑기 + 이웃 맞바꾸기로 **교차 수가 가장 적은**
 *   것을 남기고, 가로지르는 축 좌표는 이웃 쪽으로 끌어 선을 곧게 한다.
 * * 이어지지 않은 단위는 모델이 고른 묶음 · 순서대로 격자 · 행 · 열로, 묶음들은 선반 채우기로 — 겹치지 않는다.
 * * **후보 고르기** — 영역마다 흐름 방향(AI 것 · 반대) × 선반 너비(영역 안 남은 너비 · 기본 비율 · 한 열 · 한 줄 …) ×
 *   흐름 뒤집기로 후보를 만들어 `boardScore` 로 매긴다: 꼬임 없음 > 영역 안에 담김 > 고르지 않은 것을 덜 밂 > 짧은 선.
 * * **자리 만들기** — 고른 것의 원래 왼쪽 위(영역 안 칸으로 끌어 넣은 점)에 놓고, 부딪히는 형제를 밀고, 영역을 맞추고(사용자
 *   영역은 늘리기만, 카테고리 박스는 꼭 맞게), 영역이 커지면 바깥 이웃을 민다(`boardFit.makeRoom`). 깊은 영역부터.
 * * 다시 놓은 노드에 닿는 선은 붙은 변(`fromSide` · `toSide`)을 지워 새 자리에서 가까운 변으로 곧게 이어지게 한다.
 *
 * AI 연결이 없거나 답이 깨지면 `rulePlan`(영역별 · 종류별 묶음 · 선이 있으면 가로 흐름)으로 같은 계산을 한다.
 */
import type { AiRoute } from "./ai";
import type { TaskMeta } from "./api";
import { extractFencedJson } from "./fencedJson";
import { CANCELED, runWithRetry, type RunOnceOptions } from "./runOnce";
import {
  CARD_H,
  CARD_W,
  GROUP_PAD,
  bounds,
  catKeyOf,
  checkOf,
  contentRect,
  inside,
  inlineOf,
  isImageNode,
  isInk,
  isSubNode,
  isTaskNode,
  layoutUnits,
  overlaps,
  rectOf,
  subTitle,
  parseSubId,
  type CanvasDoc,
  type CanvasNode,
  type LayoutUnit,
  type Rect,
} from "./board";
import { ROOM_GAP, childrenOf, depthOf, makeRoom, outerHits, parentTree, type Tree } from "./boardFit";
import { crossings, edgeHits, segBox, segLength, segOf, totalScore, type ScoreParts, type Seg } from "./boardScore";

export const ARRANGE_FENCE = "boardarrange";
export const ARRANGE_MAX_TOKENS = 4_096;
export const ARRANGE_TEMPERATURE = 0.2;
/** 프롬프트에 싣는 단위 수 — 넘으면 AI 없이 규칙으로 놓는다. */
export const ARRANGE_UNITS_MAX = 80;

/** 단위 사이 · 층 사이 · 묶음 사이 간격. */
export const UNIT_GAP = 32;
export const LAYER_GAP = 72;
export const GROUP_GAP = 72;
/** 선반 채우기의 목표 비율(가로 : 세로). */
const ASPECT = 1.6;
/** 여러 층을 건너는 선이 지나갈 통로 폭. */
const LANE = 24;

export type Direction = "LR" | "TB";
export type GroupShape = "flow" | "grid" | "row" | "column";

export interface ArrangeGroup {
  title: string;
  /** 단위 대표 노드 id — 놓을 순서. */
  ids: string[];
  shape: GroupShape;
}

export interface ArrangePlan {
  direction: Direction;
  groups: ArrangeGroup[];
  reason: string;
}

/** 단위 사이의 선 — 단위 대표 id 로 올린 것. 같은 쌍은 하나. */
export interface UnitEdge {
  from: string;
  to: string;
  label: string;
}

/** 배치 범위 — 같은 상위 영역에 든 단위들. `parent` 가 `null` 이면 보드 바닥. */
export interface ArrangeScope {
  parent: string | null;
  /** 단위 대표 id — 지금 읽는 순서. */
  ids: string[];
  /** 상위 영역의 깊이(보드 바닥 0). */
  depth: number;
}

/** 고른 것의 배치 재료. */
export interface ArrangeInput {
  units: LayoutUnit[];
  /** 단위 사이의 모든 선(영역을 건너는 것 포함). */
  edges: UnitEdge[];
  /** 한 영역 안의 선으로 이어진 묶음. */
  comps: string[][];
  /** 영역별 배치 범위 — 깊은 영역부터. */
  scopes: ArrangeScope[];
  /** 단위 대표 id → `scopes` 의 번호. */
  scopeOf: Map<string, number>;
  /** 상위 영역 나무(시작 문서 기준). */
  tree: Tree;
}

/** 프롬프트에 싣는 단위 설명. */
export interface UnitInfo {
  /** 프롬프트 안의 이름(`u1` …). */
  key: string;
  id: string;
  kind: string;
  title: string;
  /** 카테고리 · 상태 같은 덧말. */
  note: string;
  w: number;
  h: number;
  /** 함께 움직이는 것 수(대표 제외). */
  carried: number;
  /** 든 영역의 이름(`A1` …). 보드 바닥이면 없음. */
  area?: string;
}

/** 프롬프트에 싣는 영역 설명. */
export interface AreaInfo {
  /** 프롬프트 안의 이름(`A1` …). */
  key: string;
  id: string;
  label: string;
  /** 카테고리 박스 · 영역. */
  kind: string;
  /** 카드를 놓을 안쪽 칸의 크기. */
  w: number;
  h: number;
  /** 같은 영역에 든 고르지 않은 것 수. */
  others: number;
}

const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return [...t].length > n ? `${[...t].slice(0, n).join("")}…` : t;
};

// ---- 단위 · 선 · 연결 요소 ------------------------------------------------------------

/** 노드 id → 그 노드를 품은 단위의 대표 id. */
export function unitOf(units: LayoutUnit[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const u of units) for (const m of u.members) out.set(m, u.id);
  return out;
}

/** 고른 단위 사이의 선 — 양 끝이 서로 다른 단위에 든 것만. 방향(from → to)은 그대로, 같은 쌍은 하나만. */
export function unitEdges(doc: CanvasDoc, units: LayoutUnit[]): UnitEdge[] {
  const of = unitOf(units);
  const seen = new Set<string>();
  const out: UnitEdge[] = [];
  for (const e of doc.edges) {
    const a = of.get(e.fromNode);
    const b = of.get(e.toNode);
    if (!a || !b || a === b) continue;
    const key = `${a}\n${b}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ from: a, to: b, label: (e.label ?? "").trim() });
  }
  return out;
}

/** 선으로 이어진 단위 묶음(둘 이상인 것만) — 지금 읽는 순서(위 → 아래, 왼 → 오)로. */
export function components(units: LayoutUnit[], edges: UnitEdge[]): string[][] {
  const parent = new Map(units.map((u) => [u.id, u.id]));
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  for (const e of edges) {
    if (!parent.has(e.from) || !parent.has(e.to)) continue;
    const a = find(e.from);
    const b = find(e.to);
    if (a !== b) parent.set(a, b);
  }
  const order = readingOrder(units);
  const by = new Map<string, string[]>();
  for (const u of order) {
    const r = find(u.id);
    by.set(r, [...(by.get(r) ?? []), u.id]);
  }
  return [...by.values()].filter((c) => c.length > 1);
}

/** 지금 보이는 순서 — 위 → 아래로 줄을 묶고(윗변이 그 줄 첫 단위의 가운데보다 위면 같은 줄), 줄 안에서 왼 → 오. */
export function readingOrder<T extends { r: Rect }>(units: T[]): T[] {
  const byY = [...units].sort((a, b) => a.r.y - b.r.y || a.r.x - b.r.x);
  const rows: { top: number; h: number; items: T[] }[] = [];
  for (const u of byY) {
    const row = rows[rows.length - 1];
    if (row && u.r.y < row.top + row.h / 2) row.items.push(u);
    else rows.push({ top: u.r.y, h: u.r.h, items: [u] });
  }
  return rows.flatMap((row) => row.items.sort((a, b) => a.r.x - b.r.x));
}

/**
 * 고른 것의 배치 재료 — 단위 · 단위 사이 선 · 상위 영역별 범위 · 영역 안에서 이어진 묶음. 단위가 둘 미만이면 `null`.
 * 범위는 깊은 영역부터(안쪽 영역이 먼저 커져야 바깥 배치가 그 크기를 안다), 같은 깊이는 영역의 읽는 순서로.
 */
export function arrangeInput(doc: CanvasDoc, ids: string[]): ArrangeInput | null {
  const units = layoutUnits(doc, ids);
  if (units.length < 2) return null;
  const edges = unitEdges(doc, units);
  const tree = parentTree(doc, units);
  const byParent = new Map<string | null, string[]>();
  for (const u of readingOrder(units)) {
    const p = tree.get(u.id) ?? null;
    byParent.set(p, [...(byParent.get(p) ?? []), u.id]);
  }
  const nodes = new Map(doc.nodes.map((n) => [n.id, n]));
  const at = (id: string | null) => (id && nodes.get(id) ? rectOf(nodes.get(id)!) : { x: 0, y: 0, w: 0, h: 0 });
  const scopes: ArrangeScope[] = [...byParent].map(([parent, list]) => ({ parent, ids: list, depth: depthOf(tree, parent) }));
  scopes.sort((a, b) => b.depth - a.depth || at(a.parent).y - at(b.parent).y || at(a.parent).x - at(b.parent).x);
  const scopeOf = new Map<string, number>();
  scopes.forEach((s, k) => s.ids.forEach((id) => scopeOf.set(id, k)));
  const inner = edges.filter((e) => scopeOf.get(e.from) === scopeOf.get(e.to));
  return { units, edges, comps: components(units, inner), scopes, scopeOf, tree };
}

// ---- 단위 설명(프롬프트) ---------------------------------------------------------------

/** 노드의 종류 이름. */
export function kindOf(n: CanvasNode): string {
  if (isTaskNode(n)) return "업무";
  if (isSubNode(n)) return "서브업무";
  if (n.type === "group") return "영역";
  if (isInk(n)) return "자유선";
  if (inlineOf(n)) return "인라인 기록";
  if (checkOf(n)) return "체크리스트";
  if (isImageNode(n)) return "그림";
  if (n.type === "text") return "메모";
  if (n.type === "link") return "링크";
  if (n.type === "file") return "파일";
  return n.type || "노드";
}

/** 노드의 제목 — 업무는 업무 제목, 메모는 첫 줄, 영역은 이름. */
export function titleOf(n: CanvasNode, task?: TaskMeta): string {
  if (task) return task.title;
  const sub = parseSubId(n.id);
  if (sub) return subTitle(sub.rel);
  if (n.type === "group") return n.label ?? "";
  const inl = inlineOf(n);
  if (inl) return Object.values(inl.vals ?? {}).filter(Boolean).join(" · ");
  const chk = checkOf(n);
  if (chk) return chk.title || chk.items.map((x) => x.text).join(", ");
  if (typeof n.text === "string") return n.text.replace(/[#*>`_~-]/g, " ").split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  if (typeof n.file === "string") return n.file.split("/").pop() ?? n.file;
  if (typeof n.url === "string") return n.url;
  return "";
}

export function describeUnits(
  doc: CanvasDoc,
  units: LayoutUnit[],
  tasks: Map<string, TaskMeta>,
  area: Map<string, string> = new Map(),
): UnitInfo[] {
  const byId = new Map(doc.nodes.map((n) => [n.id, n]));
  return readingOrder(units).map((u, k) => {
    const n = byId.get(u.id)!;
    const task = isTaskNode(n) ? tasks.get(n.id) : undefined;
    const note = task
      ? [task.category && `카테고리 ${task.category}`, task.status && `상태 ${task.status}`, task.tags?.length ? `#${task.tags.slice(0, 3).join(" #")}` : ""]
          .filter(Boolean)
          .join(" · ")
      : "";
    const a = area.get(u.id);
    return {
      key: `u${k + 1}`,
      id: u.id,
      kind: kindOf(n),
      title: clip(titleOf(n, task), 60),
      note,
      w: Math.round(u.r.w),
      h: Math.round(u.r.h),
      carried: u.members.length - 1,
      ...(a ? { area: a } : {}),
    };
  });
}

/** 고른 것이 든 영역들(보드 바닥 제외) — `A1` … 이름과, 단위 → 영역 이름. */
export function describeAreas(doc: CanvasDoc, input: ArrangeInput): { areas: AreaInfo[]; of: Map<string, string> } {
  const byId = new Map(doc.nodes.map((n) => [n.id, n]));
  const scoped = input.scopes
    .filter((s) => s.parent !== null && byId.has(s.parent))
    .map((s) => ({ s, g: byId.get(s.parent!)! }))
    .sort((a, b) => a.g.y - b.g.y || a.g.x - b.g.x);
  const areas: AreaInfo[] = [];
  const of = new Map<string, string>();
  const units = new Map(input.units.map((u) => [u.id, u]));
  scoped.forEach(({ s, g }, k) => {
    const key = `A${k + 1}`;
    const mine = new Set(s.ids.flatMap((id) => units.get(id)?.members ?? []));
    const others = childrenOf(input.tree, g.id).filter((id) => {
      const n = byId.get(id);
      return n && !mine.has(id) && !isInk(n) && !isSubNode(n);
    }).length;
    const c = contentRect(g);
    const cat = catKeyOf(g);
    areas.push({
      key,
      id: g.id,
      label: clip(g.label || (cat === "" ? "미분류" : ""), 30),
      kind: cat !== null ? "카테고리 박스" : "영역",
      w: Math.round(c.w),
      h: Math.round(c.h),
      others,
    });
    for (const id of s.ids) of.set(id, key);
  });
  return { areas, of };
}

// ---- 프롬프트 · 파서 -------------------------------------------------------------------

export function buildArrangeSystemPrompt(): string {
  return [
    "당신은 업무 보드(화이트보드)의 카드 배치를 정리하는 정보 디자이너입니다.",
    "카드의 의미 · 관계를 읽고, 사람이 한눈에 흐름과 묶음을 읽을 수 있는 구성을 고릅니다. 좌표는 앱이 계산하므로 구조만 고릅니다.",
  ].join(" ");
}

const shapeWord = (w: number, h: number) => (w > h * 1.3 ? "가로로 넓은" : h > w * 1.3 ? "세로로 긴" : "네모난");

export function buildArrangePrompt(i: { units: UnitInfo[]; edges: UnitEdge[]; comps: string[][]; areas?: AreaInfo[] }): string {
  const keyOf = new Map(i.units.map((u) => [u.id, u.key]));
  const areaOf = new Map(i.units.map((u) => [u.id, u.area]));
  const areas = i.areas ?? [];
  const lines = i.units.map(
    (u) =>
      `- ${u.key} [${u.kind}] ${u.title ? `「${u.title}」` : "(제목 없음)"}${u.note ? ` · ${u.note}` : ""} · ${u.w}×${u.h}${u.carried ? ` · 딸린 것 ${u.carried}` : ""}${u.area ? ` · 영역 ${u.area}` : ""}`,
  );
  const edges = i.edges.map(
    (e) =>
      `- ${keyOf.get(e.from)} → ${keyOf.get(e.to)}${e.label ? ` 「${clip(e.label, 30)}」` : ""}${areaOf.get(e.from) !== areaOf.get(e.to) ? " (영역을 건넘)" : ""}`,
  );
  const comps = i.comps.map((c) => `- [${c.map((id) => keyOf.get(id)).join(", ")}]`);
  const areaLines = areas.map(
    (a) =>
      `- ${a.key} ${a.kind} ${a.label ? `「${a.label}」` : "(이름 없음)"} · 안쪽 ${a.w}×${a.h}(${shapeWord(a.w, a.h)})${a.others ? ` · 고르지 않은 것 ${a.others}` : ""}`,
  );
  return [
    "# 고른 카드 (배치 단위 · 지금 보이는 순서)",
    "",
    ...lines,
    "",
    ...(areas.length ? ["# 고른 카드가 든 영역 (카드는 자기 영역 밖으로 나가지 않습니다)", "", ...areaLines, ""] : []),
    "# 선 (화살표 방향: 앞 → 뒤)",
    "",
    ...(edges.length ? edges : ["(없음)"]),
    "",
    "# 선으로 이어진 묶음",
    "",
    ...(comps.length ? comps : ["(없음)"]),
    "",
    "# 할 일",
    "",
    "이 카드들을 보기 좋고 이해하기 쉽게 다시 놓을 구성을 정합니다. 좌표는 앱이 계산합니다 — 묶음 · 순서 · 모양만 고릅니다.",
    "- 선으로 이어진 카드는 반드시 같은 묶음에 넣습니다(흐름이 끊기지 않게 — 앱도 지킵니다). 이어진 묶음의 `shape` 는 `flow`.",
    "- 화살표가 서로 엇갈리거나 다른 카드를 가로지르지 않게, 흐름이 한 방향으로 읽히는 구성을 고릅니다(층 순서와 교차 줄이기는 앱이 합니다).",
    "- `direction`: 선의 흐름을 가로로 읽는 편이 자연스러우면 `LR`(왼 → 오), 단계가 많아 세로가 낫다면 `TB`(위 → 아래).",
    ...(areas.length
      ? [
          "- 카드는 자기 영역(A…) 안에 놓입니다. 한 묶음에는 같은 영역의 카드만 넣습니다(섞이면 앱이 영역별로 나눕니다).",
          "- `direction` 은 영역 모양도 봅니다 — 세로로 긴 영역은 `TB`, 가로로 넓은 영역은 `LR` 이 영역 안에 잘 담깁니다. 모자라면 앱이 영역을 넓히고 이웃을 밀어냅니다.",
        ]
      : []),
    "- 이어지지 않은 카드는 같은 업무 · 같은 주제 · 같은 카테고리 · 같은 종류끼리 묶음을 만듭니다. 억지로 묶지 말고, 하나뿐이면 혼자 둡니다.",
    "- 묶음의 순서 = 읽는 순서(먼저 할 일 · 중요한 것 · 앞선 단계부터). 묶음 안 `ids` 의 순서 = 놓을 순서.",
    "- `shape`: `flow`(선 흐름) · `grid`(여럿을 격자로) · `row`(한 줄 가로) · `column`(한 줄 세로).",
    "- 모든 카드(u1 …)를 정확히 한 번씩 씁니다. `title` 은 묶음 이름(짧게), `reason` 은 왜 이렇게 놓았는지 한 줄(40자 안팎).",
    "",
    "아래 펜스 하나만 씁니다.",
    "",
    "```" + ARRANGE_FENCE,
    '{"direction":"LR","groups":[{"title":"…","ids":["u1","u2"],"shape":"flow"}],"reason":"…"}',
    "```",
  ].join("\n");
}

const SHAPES: GroupShape[] = ["flow", "grid", "row", "column"];

/**
 * 펜스 → 계획(단위 대표 id 로). 모르는 이름은 버리고, 두 번 나온 것은 처음 것만, 빠진 단위는 혼자인 묶음으로 뒤에 붙인다.
 * 연결 요소가 여러 묶음에 갈라졌으면 처음 묶음으로 모으고, 여러 영역이 섞인 묶음은 영역별로 나눈다(`fixPlan`). 펜스가 없으면 `null`.
 */
export function parseArrange(text: string, units: UnitInfo[], comps: string[][], scopeOf?: Map<string, number>): ArrangePlan | null {
  const got = extractFencedJson(text, ARRANGE_FENCE);
  if (!got || !got.value || typeof got.value !== "object" || Array.isArray(got.value)) return null;
  const v = got.value as Record<string, unknown>;
  const byKey = new Map(units.map((u) => [u.key.toLowerCase(), u.id]));
  const raw = Array.isArray(v.groups) ? v.groups : [];
  const groups: ArrangeGroup[] = [];
  for (const g of raw) {
    if (!g || typeof g !== "object") continue;
    const r = g as Record<string, unknown>;
    const ids = (Array.isArray(r.ids) ? r.ids : [])
      .map((x) => (typeof x === "string" ? byKey.get(x.trim().toLowerCase()) : undefined))
      .filter((x): x is string => !!x);
    const shape = typeof r.shape === "string" && (SHAPES as string[]).includes(r.shape) ? (r.shape as GroupShape) : "grid";
    groups.push({ title: typeof r.title === "string" ? clip(r.title, 30) : "", ids, shape });
  }
  if (!groups.some((g) => g.ids.length)) return null;
  const dir = typeof v.direction === "string" && v.direction.toUpperCase() === "TB" ? "TB" : "LR";
  return fixPlan(
    { direction: dir, groups, reason: typeof v.reason === "string" ? clip(v.reason, 80) : "" },
    units.map((u) => u.id),
    comps,
    scopeOf,
  );
}

/**
 * 계획을 바로잡는다 — 중복 · 모르는 id 를 빼고, 빠진 단위를 붙이고, 연결 요소를 한 묶음에 모은다. `scopeOf` 가 있으면 여러
 * 영역이 섞인 묶음을 영역별로 나눈다(순서 유지). 빈 묶음은 버린다.
 */
export function fixPlan(plan: ArrangePlan, all: string[], comps: string[][], scopeOf?: Map<string, number>): ArrangePlan {
  const known = new Set(all);
  const seen = new Set<string>();
  let groups = plan.groups.map((g) => ({
    ...g,
    ids: g.ids.filter((id) => {
      if (!known.has(id) || seen.has(id)) return false;
      seen.add(id);
      return true;
    }),
  }));
  for (const id of all) if (!seen.has(id)) groups.push({ title: "", ids: [id], shape: "grid" });
  for (const comp of comps) {
    const set = new Set(comp);
    const holders = groups.filter((g) => g.ids.some((id) => set.has(id)));
    if (holders.length < 2) continue;
    const [first, ...rest] = holders;
    for (const g of rest) {
      first!.ids.push(...g.ids.filter((id) => set.has(id)));
      g.ids = g.ids.filter((id) => !set.has(id));
    }
  }
  if (scopeOf)
    groups = groups.flatMap((g) => {
      const by = new Map<number, string[]>();
      for (const id of g.ids) {
        const k = scopeOf.get(id) ?? -1;
        by.set(k, [...(by.get(k) ?? []), id]);
      }
      return by.size < 2 ? [g] : [...by.values()].map((ids) => ({ ...g, ids }));
    });
  for (const g of groups) if (g.ids.some((id) => comps.some((c) => c.includes(id)))) g.shape = "flow";
  return { ...plan, groups: groups.filter((g) => g.ids.length) };
}

/** AI 없이 — 이어진 묶음은 각각 흐름으로, 나머지는 영역별 · 종류별 묶음(지금 순서대로). 선이 가로로 더 많이 흐르면 `LR`. */
export function rulePlan(doc: CanvasDoc, input: Pick<ArrangeInput, "units" | "edges" | "comps"> & { scopeOf?: Map<string, number> }): ArrangePlan {
  const byId = new Map(doc.nodes.map((n) => [n.id, n]));
  const inComp = new Set(input.comps.flat());
  const groups: ArrangeGroup[] = input.comps.map((c) => ({ title: "", ids: [...c], shape: "flow" as const }));
  const byKind = new Map<string, { title: string; ids: string[] }>();
  for (const u of readingOrder(input.units)) {
    if (inComp.has(u.id)) continue;
    const k = kindOf(byId.get(u.id)!);
    const key = `${input.scopeOf?.get(u.id) ?? 0}\n${k}`;
    const g = byKind.get(key) ?? { title: k, ids: [] };
    g.ids.push(u.id);
    byKind.set(key, g);
  }
  for (const g of byKind.values()) groups.push({ title: g.title, ids: g.ids, shape: "grid" });
  const rect = new Map(input.units.map((u) => [u.id, u.r]));
  let wide = 0;
  for (const e of input.edges) {
    const a = rect.get(e.from)!;
    const b = rect.get(e.to)!;
    wide += Math.abs(b.x - a.x) >= Math.abs(b.y - a.y) ? 1 : -1;
  }
  return { direction: wide >= 0 ? "LR" : "TB", groups, reason: "" };
}

// ---- 블록(상대 좌표) -------------------------------------------------------------------

interface Block {
  w: number;
  h: number;
  /** 단위 대표 id → 블록 안의 왼쪽 위. */
  at: Map<string, { x: number; y: number }>;
}

/**
 * 선반 채우기 — 목표 너비를 넘으면 다음 줄. 줄 높이는 그 줄에서 가장 큰 것. 목표 너비는 `limit`(영역 안 남은 너비 같은 것),
 * 없으면 넓이 × `aspect` 의 제곱근. 돌려주는 값은 블록마다의 왼쪽 위와 전체 크기.
 */
export function shelf(
  sizes: { w: number; h: number }[],
  gap: number,
  aspect = ASPECT,
  limit?: number,
): { at: { x: number; y: number }[]; w: number; h: number } {
  if (!sizes.length) return { at: [], w: 0, h: 0 };
  const area = sizes.reduce((n, s) => n + (s.w + gap) * (s.h + gap), 0);
  const maxW = Math.max(...sizes.map((s) => s.w), limit ?? Math.sqrt(area * aspect));
  const at: { x: number; y: number }[] = [];
  let x = 0;
  let y = 0;
  let rowH = 0;
  let w = 0;
  for (const s of sizes) {
    if (x > 0 && x + s.w > maxW + 0.5) {
      y += rowH + gap;
      x = 0;
      rowH = 0;
    }
    at.push({ x, y });
    x += s.w + gap;
    rowH = Math.max(rowH, s.h);
    w = Math.max(w, x - gap);
  }
  return { at, w, h: y + rowH };
}

/**
 * 단위 여럿을 격자 · 행 · 열로 — 열 너비 · 줄 높이는 그 열 · 줄에서 가장 큰 것. `limit` 가 있으면 격자 · 행은 그 너비에
 * 들어가는 만큼의 열로 접는다(영역 안에 담기게).
 */
function gridBlock(ids: string[], size: Map<string, Rect>, shape: GroupShape, limit?: number): Block {
  const n = ids.length;
  let cols = shape === "row" ? n : shape === "column" ? 1 : Math.ceil(Math.sqrt(n));
  if (limit !== undefined && shape !== "column") {
    const wMax = Math.max(...ids.map((id) => size.get(id)!.w));
    const fit = Math.max(1, Math.floor((limit + UNIT_GAP) / (wMax + UNIT_GAP)));
    cols = Math.max(1, Math.min(n, fit));
  }
  const rows = Math.ceil(n / cols);
  const colW = Array.from({ length: cols }, () => 0);
  const rowH = Array.from({ length: rows }, () => 0);
  ids.forEach((id, k) => {
    const r = size.get(id)!;
    colW[k % cols] = Math.max(colW[k % cols]!, r.w);
    rowH[Math.floor(k / cols)] = Math.max(rowH[Math.floor(k / cols)]!, r.h);
  });
  const colX = colW.map((_, c) => colW.slice(0, c).reduce((a, b) => a + b, 0) + UNIT_GAP * c);
  const rowY = rowH.map((_, r) => rowH.slice(0, r).reduce((a, b) => a + b, 0) + UNIT_GAP * r);
  const at = new Map<string, { x: number; y: number }>();
  ids.forEach((id, k) => at.set(id, { x: colX[k % cols]!, y: rowY[Math.floor(k / cols)]! }));
  return {
    w: colW.reduce((a, b) => a + b, 0) + UNIT_GAP * (cols - 1),
    h: rowH.reduce((a, b) => a + b, 0) + UNIT_GAP * (rows - 1),
    at,
  };
}

/**
 * 층 나누기 — 화살표 방향으로 앞 → 뒤. 되돌아오는 선(순환)은 깊이 우선으로 찾아 층 셈에서 뺀다. 층 = 앞선 것에서 가장 긴 길.
 * `order` 는 시작점을 고르는 순서(지금 읽는 순서).
 */
export function layers(ids: string[], edges: UnitEdge[]): Map<string, number> {
  const set = new Set(ids);
  const out = new Map<string, string[]>();
  for (const e of edges) if (set.has(e.from) && set.has(e.to)) out.set(e.from, [...(out.get(e.from) ?? []), e.to]);
  // 되돌아오는 선 찾기.
  const state = new Map<string, 1 | 2>();
  const back = new Set<string>();
  const visit = (v: string) => {
    state.set(v, 1);
    for (const w of out.get(v) ?? []) {
      if (state.get(w) === 1) back.add(`${v}\n${w}`);
      else if (!state.has(w)) visit(w);
    }
    state.set(v, 2);
  };
  const indeg = new Map(ids.map((id) => [id, 0]));
  for (const e of edges) if (set.has(e.from) && set.has(e.to)) indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  for (const id of [...ids.filter((x) => !indeg.get(x)), ...ids]) if (!state.has(id)) visit(id);
  const fwd = edges.filter((e) => set.has(e.from) && set.has(e.to) && !back.has(`${e.from}\n${e.to}`));
  // 위상 순서로 가장 긴 길.
  const deg = new Map(ids.map((id) => [id, 0]));
  for (const e of fwd) deg.set(e.to, deg.get(e.to)! + 1);
  const layer = new Map(ids.map((id) => [id, 0]));
  const queue = ids.filter((id) => !deg.get(id));
  while (queue.length) {
    const v = queue.shift()!;
    for (const e of fwd) {
      if (e.from !== v) continue;
      layer.set(e.to, Math.max(layer.get(e.to)!, layer.get(v)! + 1));
      deg.set(e.to, deg.get(e.to)! - 1);
      if (!deg.get(e.to)) queue.push(e.to);
    }
  }
  return layer;
}

const DUMMY = "\u0000lane";
const isDummy = (id: string) => id.startsWith(DUMMY);
const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/**
 * 이어진 묶음 하나를 흐름으로(Sugiyama) — 층마다 한 줄(LR 이면 세로 열, TB 면 가로 행).
 *
 * 1. 여러 층을 건너는 선에는 층마다 가짜 노드(통로, `LANE` 폭)를 넣는다 — 순서 정하기가 그 선을 보고, 그 자리를 비워 둔다.
 * 2. 층 안 순서: 처음은 계획의 순서, 그다음 무게중심 훑기(아래 · 위 번갈아) + 이웃 맞바꾸기. 층 쌍마다 교차 수를 세어
 *    **가장 적은 순서를 남긴다**(0 이면 멈춘다).
 * 3. 가로지르는 축 좌표: 이웃 중심의 평균 쪽으로 끌되 순서 · 간격을 지킨다(앞에서 · 뒤에서 한 번씩 놓고 평균) — 선이 곧아진다.
 *
 * `mirror` 면 가로지르는 축을 뒤집는다(바깥으로 가는 선 쪽에 맞추는 후보).
 */
export function flowBlock(ids: string[], edges: UnitEdge[], size: Map<string, Rect>, dir: Direction, mirror = false): Block & { crossings: number } {
  const layer = layers(ids, edges);
  const depth = Math.max(0, ...layer.values()) + 1;
  let rows: string[][] = Array.from({ length: depth }, () => []);
  for (const id of ids) rows[layer.get(id)!]!.push(id);
  const set = new Set(ids);
  const up = new Map<string, string[]>();
  const down = new Map<string, string[]>();
  const link = (a: string, b: string) => {
    down.set(a, [...(down.get(a) ?? []), b]);
    up.set(b, [...(up.get(b) ?? []), a]);
  };
  const seen = new Set<string>();
  let lanes = 0;
  for (const e of edges) {
    if (!set.has(e.from) || !set.has(e.to)) continue;
    let a = e.from;
    let b = e.to;
    if (layer.get(a)! > layer.get(b)!) [a, b] = [b, a];
    const la = layer.get(a)!;
    const lb = layer.get(b)!;
    if (la === lb || seen.has(`${a}\n${b}`)) continue;
    seen.add(`${a}\n${b}`);
    let prev = a;
    for (let l = la + 1; l < lb; l++) {
      const d = `${DUMMY}${lanes++}`;
      rows[l]!.push(d);
      layer.set(d, l);
      link(prev, d);
      prev = d;
    }
    link(prev, b);
  }

  // -- 순서 --
  const pos = new Map<string, number>();
  const index = () => rows.forEach((r) => r.forEach((id, k) => pos.set(id, k)));
  index();
  const crossPair = (i: number) => {
    const es: [number, number][] = [];
    for (const a of rows[i]!) for (const b of down.get(a) ?? []) es.push([pos.get(a)!, pos.get(b)!]);
    let n = 0;
    for (let x = 0; x < es.length; x++)
      for (let y = x + 1; y < es.length; y++) if ((es[x]![0] - es[y]![0]) * (es[x]![1] - es[y]![1]) < 0) n++;
    return n;
  };
  const total = () => rows.slice(0, -1).reduce((n, _, i) => n + crossPair(i), 0);
  const transpose = () => {
    for (let round = 0; round < 8; round++) {
      let better = false;
      for (let i = 0; i < depth; i++) {
        const r = rows[i]!;
        const local = () => (i > 0 ? crossPair(i - 1) : 0) + (i + 1 < depth ? crossPair(i) : 0);
        for (let k = 0; k + 1 < r.length; k++) {
          const before = local();
          [r[k], r[k + 1]] = [r[k + 1]!, r[k]!];
          pos.set(r[k]!, k);
          pos.set(r[k + 1]!, k + 1);
          if (local() < before) better = true;
          else {
            [r[k], r[k + 1]] = [r[k + 1]!, r[k]!];
            pos.set(r[k]!, k);
            pos.set(r[k + 1]!, k + 1);
          }
        }
      }
      if (!better) break;
    }
  };
  let best = rows.map((r) => [...r]);
  let bestN = total();
  let stale = 0;
  for (let it = 0; it < 24 && bestN > 0 && stale < 6; it++) {
    const downward = it % 2 === 0;
    const range = downward ? rows.map((_, i) => i).slice(1) : rows.map((_, i) => i).slice(0, -1).reverse();
    for (const i of range) {
      const nb = downward ? up : down;
      const keyed = rows[i]!.map((id, k) => {
        const ns = nb.get(id) ?? [];
        return { id, k, b: ns.length ? avg(ns.map((x) => pos.get(x)!)) : k };
      });
      keyed.sort((a, b) => a.b - b.b || a.k - b.k);
      rows[i] = keyed.map((x) => x.id);
      rows[i]!.forEach((id, k) => pos.set(id, k));
    }
    transpose();
    const n = total();
    if (n < bestN) {
      bestN = n;
      best = rows.map((r) => [...r]);
      stale = 0;
    } else stale++;
  }
  rows = best;
  index();

  // -- 가로지르는 축 좌표 --
  const main = (r: Rect) => (dir === "LR" ? r.w : r.h);
  const cross = (r: Rect) => (dir === "LR" ? r.h : r.w);
  const cs = (id: string) => (isDummy(id) ? LANE : cross(size.get(id)!));
  const gapOf = (a: string, b: string) => (isDummy(a) || isDummy(b) ? UNIT_GAP / 2 : UNIT_GAP);
  const c = new Map<string, number>();
  const span = rows.map((r) => r.reduce((n, id, k) => n + cs(id) + (k ? gapOf(r[k - 1]!, id) : 0), 0));
  const longest = Math.max(...span);
  rows.forEach((r, i) => {
    let x = (longest - span[i]!) / 2;
    r.forEach((id, k) => {
      if (k) x += gapOf(r[k - 1]!, id);
      c.set(id, x);
      x += cs(id);
    });
  });
  const mid = (id: string) => c.get(id)! + cs(id) / 2;
  /**
   * 한 층을 놓는다(우선순위 방법) — 우선순위가 높은 것부터 원하는 가운데로 옮기고, 이미 놓은 것(더 높은 것)은 밀지 않으며
   * 아직 놓지 않은 이웃만 밀어 순서 · 간격을 지킨다. 통로가 가장 높고(곧게), 카드는 이음이 많을수록 높다.
   */
  const place = (r: string[], want: number[], prio: number[]) => {
    const n = r.length;
    const pos = r.map((id) => c.get(id)!);
    const span = (j: number) => cs(r[j]!) + gapOf(r[j]!, r[j + 1]!);
    const done = new Set<number>();
    const order = r.map((_, k) => k).sort((a, b) => prio[b]! - prio[a]! || a - b);
    for (const k of order) {
      let t = want[k]! - cs(r[k]!) / 2;
      // 이미 놓은 것을 넘지 않게.
      let acc = 0;
      for (let j = k - 1; j >= 0; j--) {
        acc += span(j);
        if (done.has(j)) {
          t = Math.max(t, pos[j]! + acc);
          break;
        }
      }
      acc = 0;
      for (let j = k + 1; j < n; j++) {
        acc += span(j - 1);
        if (done.has(j)) {
          t = Math.min(t, pos[j]! - acc);
          break;
        }
      }
      pos[k] = t;
      // 놓지 않은 이웃은 밀어 간격을 지킨다.
      for (let j = k - 1; j >= 0 && !done.has(j); j--) {
        const most = pos[j + 1]! - span(j);
        if (pos[j]! <= most) break;
        pos[j] = most;
      }
      for (let j = k + 1; j < n && !done.has(j); j++) {
        const least = pos[j - 1]! + span(j - 1);
        if (pos[j]! >= least) break;
        pos[j] = least;
      }
      done.add(k);
    }
    r.forEach((id, k) => c.set(id, pos[k]!));
  };
  for (let it = 0; it < 8 && depth > 1; it++) {
    const downward = it % 2 === 0;
    const range = downward ? rows.map((_, i) => i).slice(1) : rows.map((_, i) => i).slice(0, -1).reverse();
    for (const i of range) {
      const nb = downward ? up : down;
      const r = rows[i]!;
      const want = r.map((id) => {
        const ns = [...(nb.get(id) ?? [])].sort((a, b) => mid(a) - mid(b));
        if (!ns.length) return mid(id);
        // 이웃의 가운데 값(median) — 둘 중 하나를 골라야 하면 통로 쪽으로(여러 층을 건너는 선이 곧게, 카드를 덜 가로지르게).
        if (ns.length % 2) return mid(ns[(ns.length - 1) / 2]!);
        const a = ns[ns.length / 2 - 1]!;
        const b = ns[ns.length / 2]!;
        if (isDummy(a) !== isDummy(b)) return mid(isDummy(a) ? a : b);
        return (mid(a) + mid(b)) / 2;
      });
      const prio = r.map((id) => (isDummy(id) ? 1_000 : (nb.get(id) ?? []).some(isDummy) ? 500 : (nb.get(id) ?? []).length));
      place(r, want, prio);
    }
  }
  const all = rows.flat();
  const lo = Math.min(...all.map((id) => c.get(id)!));
  const extent = Math.max(...all.map((id) => c.get(id)! + cs(id))) - lo;
  for (const id of all) c.set(id, c.get(id)! - lo);
  if (mirror) for (const id of all) c.set(id, extent - c.get(id)! - cs(id));

  // -- 흐름 축 --
  const thick = rows.map((r) => Math.max(0, ...r.filter((id) => !isDummy(id)).map((id) => main(size.get(id)!))));
  const at = new Map<string, { x: number; y: number }>();
  let m = 0;
  rows.forEach((r, i) => {
    for (const id of r) {
      if (isDummy(id)) continue;
      const rr = size.get(id)!;
      // 층 굵기 안에서 가운데.
      const off = (thick[i]! - main(rr)) / 2;
      at.set(id, dir === "LR" ? { x: m + off, y: c.get(id)! } : { x: c.get(id)!, y: m + off });
    }
    m += thick[i]! + LAYER_GAP;
  });
  const flowLen = thick.reduce((a, b) => a + b, 0) + LAYER_GAP * (rows.length - 1);
  return dir === "LR" ? { w: flowLen, h: extent, at, crossings: bestN } : { w: extent, h: flowLen, at, crossings: bestN };
}

/** 블록 여럿을 선반 채우기로 한 블록에. */
function packBlocks(blocks: Block[], gap: number, limit?: number): Block {
  const sh = shelf(blocks, gap, ASPECT, limit);
  const at = new Map<string, { x: number; y: number }>();
  blocks.forEach((b, k) => {
    const o = sh.at[k]!;
    for (const [id, p] of b.at) at.set(id, { x: o.x + p.x, y: o.y + p.y });
  });
  return { w: sh.w, h: sh.h, at };
}

/** 한 범위의 묶음들을 한 블록으로 — 묶음마다 흐름(이어진 것) · 격자(나머지), 묶음들은 선반 채우기. */
function buildBlock(
  groups: ArrangeGroup[],
  edges: UnitEdge[],
  comps: string[][],
  size: Map<string, Rect>,
  dir: Direction,
  mirror: boolean,
  limit?: number,
): Block {
  const blocks: Block[] = [];
  for (const g of groups) {
    const ids = g.ids.filter((id) => size.has(id));
    if (!ids.length) continue;
    const parts: Block[] = [];
    const loose: string[] = [];
    const done = new Set<string>();
    for (const id of ids) {
      if (done.has(id)) continue;
      const comp = comps.find((c) => c.includes(id));
      if (comp) {
        // 이 묶음에 든 구성원만(fixPlan 뒤에는 늘 전부다), 계획의 순서대로.
        const members = ids.filter((x) => comp.includes(x));
        members.forEach((x) => done.add(x));
        parts.push(flowBlock(members, edges, size, dir, mirror));
      } else {
        done.add(id);
        loose.push(id);
      }
    }
    if (loose.length) parts.push(gridBlock(loose, size, g.shape === "flow" ? "grid" : g.shape, limit));
    blocks.push(parts.length === 1 ? parts[0]! : packBlocks(parts, UNIT_GAP * 1.5, limit));
  }
  return packBlocks(blocks, GROUP_GAP, limit);
}

// ---- 후보 고르기 -----------------------------------------------------------------------

const CARD_AREA = CARD_W * CARD_H;
const CARD_DIAG = Math.hypot(CARD_W, CARD_H);

function overlapArea(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

const growRect = (r: Rect, d: number): Rect => ({ x: r.x - d, y: r.y - d, w: r.w + d * 2, h: r.h + d * 2 });

/** 고른 후보 — 단위 대표 id → 놓을 왼쪽 위(캔버스 좌표), 그리고 어떤 후보였는지. */
export interface Choice {
  at: Map<string, { x: number; y: number }>;
  dir: Direction;
  mirror: boolean;
  limit?: number;
  parts: ScoreParts;
  score: number;
}

/**
 * 한 범위(같은 상위 영역)의 놓을 자리를 고른다 — 후보(방향 × 선반 너비 × 흐름 뒤집기)를 기준점에 놓아 보고 점수가 가장 낮은 것.
 * 기준점은 고른 것의 지금 왼쪽 위를 영역 안 칸으로 끌어 넣은 점(보드 바닥이면 그대로).
 */
export function chooseLayout(
  doc: CanvasDoc,
  input: ArrangeInput,
  scope: ArrangeScope,
  units: LayoutUnit[],
  groups: ArrangeGroup[],
  dir: Direction,
): Choice {
  const byId = new Map(doc.nodes.map((n) => [n.id, n]));
  const size = new Map(units.map((u) => [u.id, u.r]));
  const ids = new Set(units.map((u) => u.id));
  const edges = input.edges.filter((e) => ids.has(e.from) && ids.has(e.to));
  const comps = input.comps.filter((c) => c.every((id) => ids.has(id)));
  const parent = scope.parent ? byId.get(scope.parent) : undefined;
  const wMax = Math.max(...units.map((u) => u.r.w));
  const x0 = Math.min(...units.map((u) => u.r.x));
  const y0 = Math.min(...units.map((u) => u.r.y));
  const region = parent ? contentRect(parent) : bounds(units.map((u) => ({ x: u.r.x, y: u.r.y, width: u.r.w, height: u.r.h })))!;
  const anchor = parent
    ? { x: Math.max(region.x, Math.min(x0, Math.max(region.x, region.x + region.w - wMax))), y: Math.max(region.y, y0) }
    : { x: x0, y: y0 };
  const avail = parent ? region.x + region.w - anchor.x : region.w;

  // -- 평가 재료 --
  const memberOf = new Map<string, string>();
  for (const u of units) for (const m of u.members) memberOf.set(m, u.id);
  const unitR = new Map(units.map((u) => [u.id, u.r]));
  const solid = (n: CanvasNode) => n.type !== "group" && !isInk(n);
  const moving = doc.edges.filter((e) => memberOf.has(e.fromNode) || memberOf.has(e.toNode));
  const fixedSegs: Seg[] = doc.edges
    .filter((e) => !memberOf.has(e.fromNode) && !memberOf.has(e.toNode) && byId.has(e.fromNode) && byId.has(e.toNode))
    .map((e) => segOf(e.fromNode, rectOf(byId.get(e.fromNode)!), e.toNode, rectOf(byId.get(e.toNode)!), e.fromSide, e.toSide));
  const others = doc.nodes.filter((n) => !memberOf.has(n.id) && solid(n)).map((n) => ({ id: n.id, r: rectOf(n) }));
  const mine = doc.nodes.filter((n) => memberOf.has(n.id) && solid(n));
  const level = childrenOf(input.tree, scope.parent)
    .map((id) => byId.get(id))
    .filter((n): n is CanvasNode => !!n && !memberOf.has(n.id) && !isInk(n))
    .map(rectOf);
  const hasFlow = comps.length > 0;
  const hasOuter = moving.some((e) => !memberOf.has(e.fromNode) || !memberOf.has(e.toNode));

  const evaluate = (at: Map<string, { x: number; y: number }>, d: Direction): ScoreParts => {
    const delta = (id: string) => {
      const u = memberOf.get(id);
      if (!u) return { dx: 0, dy: 0 };
      const p = at.get(u)!;
      const r = unitR.get(u)!;
      return { dx: p.x - r.x, dy: p.y - r.y };
    };
    const rectAt = (n: CanvasNode): Rect => {
      const { dx, dy } = delta(n.id);
      return { x: n.x + dx, y: n.y + dy, w: n.width, h: n.height };
    };
    const segs = moving
      .filter((e) => byId.has(e.fromNode) && byId.has(e.toNode))
      .map((e) => segOf(e.fromNode, rectAt(byId.get(e.fromNode)!), e.toNode, rectAt(byId.get(e.toNode)!)));
    const placed = units.map((u) => ({ ...at.get(u.id)!, w: u.r.w, h: u.r.h }));
    const block = bounds(placed.map((r) => ({ x: r.x, y: r.y, width: r.w, height: r.h })))!;
    const near = growRect(bounds([block, ...segs.map(segBox)].map((r) => ({ x: r.x, y: r.y, width: r.w, height: r.h })))!, 40);
    const fixedNear = fixedSegs.filter((s) => overlaps(growRect(segBox(s), 1), near));
    const othersNear = others.filter((o) => overlaps(o.r, near));
    const mineAt = mine.map((n) => ({ id: n.id, r: rectAt(n) }));
    let outer = 0;
    if (parent) {
      const grown: Rect = {
        x: parent.x,
        y: parent.y,
        w: Math.max(parent.width, block.x + block.w + GROUP_PAD - parent.x),
        h: Math.max(parent.height, block.y + block.h + GROUP_PAD - parent.y),
      };
      outer = outerHits(doc, input.tree, parent.id, grown);
    }
    return {
      cross: crossings(segs, fixedNear),
      hit: edgeHits(segs, [...mineAt, ...othersNear]) + edgeHits(fixedNear, mineAt),
      overflow: (block.w * block.h - overlapArea(block, region)) / CARD_AREA,
      displaced: level.filter((r) => placed.some((p) => overlaps(growRect(p, ROOM_GAP / 2), r))).length,
      outer,
      turn: hasFlow && d !== dir ? 1 : 0,
      length: segs.reduce((n, s) => n + segLength(s), 0) / CARD_DIAG,
    };
  };

  const sumW = units.reduce((n, u) => n + u.r.w, 0) + UNIT_GAP * (units.length - 1);
  const limits: (number | undefined)[] = [undefined];
  for (const w of [avail, avail * 0.75, wMax, sumW]) {
    const v = Math.round(Math.max(wMax, w));
    if (!limits.includes(v)) limits.push(v);
  }
  const dirs: Direction[] = hasFlow ? [dir, dir === "LR" ? "TB" : "LR"] : [dir];
  const mirrors = hasFlow && hasOuter ? [false, true] : [false];
  let best: Choice | null = null;
  for (const d of dirs)
    for (const mirror of mirrors)
      for (const limit of limits) {
        const b = buildBlock(groups, edges, comps, size, d, mirror, limit);
        const at = new Map<string, { x: number; y: number }>();
        for (const [id, p] of b.at) at.set(id, { x: Math.round(anchor.x + p.x), y: Math.round(anchor.y + p.y) });
        if (at.size < units.length) continue;
        const parts = evaluate(at, d);
        const score = totalScore(parts);
        if (!best || score < best.score - 1e-6) best = { at, dir: d, mirror, limit, parts, score };
      }
  return best!;
}

// ---- 계획 적용 ------------------------------------------------------------------------

export interface ArrangeResult {
  doc: CanvasDoc;
  /** 단위 대표 id → 목표 사각형(유령 틀을 그린다). */
  targets: Map<string, Rect>;
  /** 다시 놓아 자리가 바뀐 노드 id. */
  moved: string[];
  /** 자리를 비켜 주느라 밀린 노드 id(고르지 않은 것). */
  pushed: string[];
  /** 크기가 바뀐 영역 — 전 · 후. */
  boxes: { id: string; from: Rect; to: Rect }[];
  /** 다시 놓은 단위의 노드 전부(애니메이션에서 날아가는 것). */
  fly: string[];
  /** 범위마다 고른 후보(상위 영역 id, 보드 바닥은 `null`). */
  choices: { parent: string | null; choice: Choice }[];
}

/**
 * 계획대로 좌표를 계산해 새 문서를 만든다 — 깊은 영역부터 범위마다: 지금 문서에서 단위를 다시 재고 → 후보를 골라 놓고 →
 * 자리를 만든다(형제 밀기 · 영역 맞춤 · 바깥 이웃 밀기). 다시 놓은 노드에 닿는 선은 붙은 변을 지운다.
 */
export function applyPlan(doc: CanvasDoc, input: ArrangeInput, plan: ArrangePlan): ArrangeResult {
  let cur = doc;
  const pushedSet = new Set<string>();
  const relaid = new Set<string>();
  const byUnit = new Map(input.units.map((u) => [u.id, u]));
  const choices: ArrangeResult["choices"] = [];
  for (const scope of input.scopes) {
    const nodes = new Map(cur.nodes.map((n) => [n.id, n]));
    const units = scope.ids
      .map((id) => byUnit.get(id))
      .filter((u): u is LayoutUnit => !!u)
      .map((u) => {
        const members = u.members.filter((m) => nodes.has(m));
        const r = bounds(members.map((m) => nodes.get(m)!));
        return r ? { id: u.id, members, r } : null;
      })
      .filter((u): u is LayoutUnit => !!u);
    if (!units.length) continue;
    const inScope = new Set(units.map((u) => u.id));
    const groups = plan.groups.map((g) => ({ ...g, ids: g.ids.filter((id) => inScope.has(id)) })).filter((g) => g.ids.length);
    const listed = new Set(groups.flatMap((g) => g.ids));
    for (const u of units) if (!listed.has(u.id)) groups.push({ title: "", ids: [u.id], shape: "grid" });
    const choice = chooseLayout(cur, input, scope, units, groups, plan.direction);
    choices.push({ parent: scope.parent, choice });
    const shift = new Map<string, { dx: number; dy: number }>();
    for (const u of units) {
      const p = choice.at.get(u.id)!;
      for (const m of u.members) {
        shift.set(m, { dx: p.x - u.r.x, dy: p.y - u.r.y });
        relaid.add(m);
      }
    }
    cur = {
      ...cur,
      nodes: cur.nodes.map((n) => {
        const d = shift.get(n.id);
        return d && (d.dx || d.dy) ? { ...n, x: Math.round(n.x + d.dx), y: Math.round(n.y + d.dy) } : n;
      }),
    };
    const rects = units.map((u) => ({ ...choice.at.get(u.id)!, w: u.r.w, h: u.r.h }));
    cur = makeRoom(cur, input.tree, scope.parent, { ids: new Set(units.flatMap((u) => u.members)), rects }, pushedSet);
  }

  const before = new Map(doc.nodes.map((n) => [n.id, n]));
  const moved: string[] = [];
  const pushed: string[] = [];
  const boxes: ArrangeResult["boxes"] = [];
  for (const n of cur.nodes) {
    const b = before.get(n.id);
    if (!b) continue;
    if (b.x !== n.x || b.y !== n.y) (relaid.has(n.id) ? moved : pushed).push(n.id);
    if (n.type === "group" && (b.width !== n.width || b.height !== n.height)) boxes.push({ id: n.id, from: rectOf(b), to: rectOf(n) });
  }
  const after = new Map(cur.nodes.map((n) => [n.id, n]));
  const targets = new Map<string, Rect>();
  for (const u of input.units) {
    const r = bounds(u.members.map((m) => after.get(m)).filter((n): n is CanvasNode => !!n));
    if (r) targets.set(u.id, r);
  }
  const fly = [...relaid];
  if (!moved.length && !pushed.length && !boxes.length) return { doc, targets, moved, pushed, boxes, fly, choices };
  const shifted = new Set(moved);
  const edges = cur.edges.map((e) => {
    if ((!shifted.has(e.fromNode) && !shifted.has(e.toNode)) || (e.fromSide === undefined && e.toSide === undefined)) return e;
    const { fromSide: _f, toSide: _t, ...rest } = e;
    return rest;
  });
  return { doc: { ...cur, edges }, targets, moved, pushed, boxes, fly, choices };
}

/**
 * 토스트 덧말 — 어느 영역 안에서 놓았는지, 영역을 넓혔는지 · 맞췄는지, 이웃을 몇 비켜 놓았는지. 없으면 빈 문자열,
 * 있으면 ` · ` 로 시작한다. 이웃 수는 밀린 덩어리(영역은 안의 것과 하나, 서브카드는 업무 카드와 하나)로 센다.
 */
export function arrangeSummary(out: ArrangeResult): string {
  const byId = new Map(out.doc.nodes.map((n) => [n.id, n]));
  const parts: string[] = [];
  const areas = out.choices.flatMap((c) => (c.parent && byId.has(c.parent) ? [byId.get(c.parent)!] : []));
  const name = (g: CanvasNode) => g.label || (catKeyOf(g) === "" ? "미분류" : "이름 없는 영역");
  if (areas.length === 1) parts.push(`「${clip(name(areas[0]!), 20)}」 안에서`);
  else if (areas.length > 1) parts.push(`영역 ${areas.length}곳에서 각각`);
  const grown = out.boxes.filter((b) => b.to.w > b.from.w || b.to.h > b.from.h).length;
  const fitted = out.boxes.length - grown;
  if (grown) parts.push(`영역 ${grown}개를 넓혔습니다`);
  if (fitted) parts.push(`카테고리 박스 ${fitted}개를 내용에 맞췄습니다`);
  const pushed = out.pushed.map((id) => byId.get(id)).filter((n): n is CanvasNode => !!n);
  const boxes = pushed.filter((n) => n.type === "group");
  // 밀린 영역 안에 든 것은 그 영역과 한 덩어리.
  const lumps = pushed.filter((n) => !isSubNode(n) && !isInk(n) && !boxes.some((g) => g.id !== n.id && inside(rectOf(n), rectOf(g))));
  if (lumps.length) parts.push(`이웃 ${lumps.length}개를 비켜 놓았습니다`);
  return parts.length ? ` · ${parts.join(" · ")}` : "";
}

// ---- 한 번 --------------------------------------------------------------------------

export interface ArrangeRoundResult {
  plan: ArrangePlan;
  /** AI 가 고른 계획인가 — 아니면 규칙(`rulePlan`). */
  ai: boolean;
  /** 규칙으로 대신한 까닭(연결 없음 · 너무 많음 · 답이 깨짐). AI 계획이면 `null`. */
  fallback: string | null;
}

/**
 * AI 에 구조를 묻고 계획으로 — 펜스가 깨지면 한 번 고쳐 묻고, 그래도 안 되거나 연결이 없으면 규칙으로 대신한다.
 * 끊었으면(`signal`) `null`.
 */
export async function arrangeRound(
  i: { route: AiRoute | null; doc: CanvasDoc; tasks: Map<string, TaskMeta> } & ArrangeInput,
  opts: RunOnceOptions = {},
): Promise<ArrangeRoundResult | null> {
  const rule = (fallback: string): ArrangeRoundResult => ({ plan: fixPlan(rulePlan(i.doc, i), i.units.map((u) => u.id), i.comps, i.scopeOf), ai: false, fallback });
  if (!i.route) return rule("AI 연결이 없어 종류별로 놓았습니다");
  if (i.units.length > ARRANGE_UNITS_MAX) return rule(`${ARRANGE_UNITS_MAX}개가 넘어 종류별로 놓았습니다`);
  const { areas, of } = describeAreas(i.doc, i);
  const units = describeUnits(i.doc, i.units, i.tasks, of);
  const base = {
    model: i.route.model,
    systemPrompt: buildArrangeSystemPrompt(),
    maxTokens: ARRANGE_MAX_TOKENS,
    temperature: ARRANGE_TEMPERATURE,
  };
  const res = await runWithRetry({ ...base, prompt: buildArrangePrompt({ units, edges: i.edges, comps: i.comps, areas }) }, opts);
  if (res.error === CANCELED || opts.signal?.aborted) return null;
  let plan = res.ok || res.text.trim() ? parseArrange(res.text, units, i.comps, i.scopeOf) : null;
  if (!plan && res.text.trim()) {
    const repair = await runWithRetry(
      {
        ...base,
        prompt: [
          "아래 답은 출력 형식을 지키지 않았습니다. 같은 구성을 ```" + ARRANGE_FENCE + " 펜스 하나(JSON)로만 다시 씁니다.",
          "카드 이름은 u1, u2 … 그대로 씁니다.",
          "",
          "<answer>",
          res.text.slice(0, 6_000),
          "</answer>",
        ].join("\n"),
      },
      opts,
    );
    if (repair.error === CANCELED || opts.signal?.aborted) return null;
    plan = parseArrange(repair.text, units, i.comps, i.scopeOf);
  }
  if (!plan) return rule(res.ok || res.text.trim() ? "AI 답의 형식이 깨져 종류별로 놓았습니다" : `AI 를 부르지 못해 종류별로 놓았습니다 — ${res.error ?? "응답 없음"}`);
  return { plan, ai: true, fallback: null };
}

/** 단위마다 갈 자리 — `before` 의 단위 범위를 대표 노드가 옮긴 만큼 밀어서(유령 틀). 움직이지 않은 단위는 뺀다. */
export function unitTargets(before: CanvasDoc, after: CanvasDoc, units: LayoutUnit[]): Rect[] {
  const a = new Map(before.nodes.map((n) => [n.id, n]));
  const b = new Map(after.nodes.map((n) => [n.id, n]));
  const out: Rect[] = [];
  for (const u of units) {
    const from = a.get(u.id);
    const to = b.get(u.id);
    if (!from || !to || (from.x === to.x && from.y === to.y)) continue;
    out.push({ x: u.r.x + to.x - from.x, y: u.r.y + to.y - from.y, w: u.r.w, h: u.r.h });
  }
  return out;
}
