/**
 * 업무 보드의 **[AI 로 배치]** — 고른 것을 보기 좋게 다시 놓는다(순수 함수, 테스트 `boardLayout.test.ts`).
 *
 * 모델은 좌표를 잘 맞추지 못한다. 그래서 모델은 **구조만** 고르고(```` ```boardarrange ```` — 흐름 방향 · 묶음 · 묶음 안 순서 ·
 * 묶음의 모양) 좌표는 앱이 계산한다.
 *
 * * 단위 — [격자로 정돈] 과 같다(`layoutUnits`): 고른 영역은 안에 든 것과, 업무 카드는 서브카드와 함께 하나로 움직인다.
 * * **선으로 이어진 것은 이어진 채** — 고른 단위 사이의 선으로 연결 요소를 만들고, 한 연결 요소는 절대 두 묶음으로 가르지 않는다
 *   (모델이 가르면 앱이 합친다). 연결 요소는 층으로 나눠(화살표 방향으로 앞 → 뒤) 흐름 방향(`LR` 가로 · `TB` 세로)으로 놓고,
 *   층 안의 순서는 이웃의 무게중심으로 맞춰 선이 덜 엇갈리게 한다.
 * * 이어지지 않은 단위는 모델이 고른 묶음 · 순서대로 격자 · 행 · 열로.
 * * 묶음들은 고른 범위의 왼쪽 위에서부터 선반 채우기로 — 겹치지 않는다. 묶음 사이는 묶음 안보다 넓게 띄워 묶음이 보인다.
 * * 옮긴 노드끼리의 선은 붙은 변(`fromSide` · `toSide`)을 지워 새 자리에서 가까운 변으로 곧게 이어지게 한다.
 *
 * AI 연결이 없거나 답이 깨지면 `rulePlan`(종류별 묶음 · 선이 있으면 가로 흐름)으로 같은 계산을 한다.
 */
import type { AiRoute } from "./ai";
import type { TaskMeta } from "./api";
import { extractFencedJson } from "./fencedJson";
import { CANCELED, runWithRetry, type RunOnceOptions } from "./runOnce";
import {
  checkOf,
  inlineOf,
  isImageNode,
  isInk,
  isSubNode,
  isTaskNode,
  layoutUnits,
  subTitle,
  parseSubId,
  type CanvasDoc,
  type CanvasNode,
  type LayoutUnit,
  type Rect,
} from "./board";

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

export function describeUnits(doc: CanvasDoc, units: LayoutUnit[], tasks: Map<string, TaskMeta>): UnitInfo[] {
  const byId = new Map(doc.nodes.map((n) => [n.id, n]));
  return readingOrder(units).map((u, k) => {
    const n = byId.get(u.id)!;
    const task = isTaskNode(n) ? tasks.get(n.id) : undefined;
    const note = task
      ? [task.category && `카테고리 ${task.category}`, task.status && `상태 ${task.status}`, task.tags?.length ? `#${task.tags.slice(0, 3).join(" #")}` : ""]
          .filter(Boolean)
          .join(" · ")
      : "";
    return {
      key: `u${k + 1}`,
      id: u.id,
      kind: kindOf(n),
      title: clip(titleOf(n, task), 60),
      note,
      w: Math.round(u.r.w),
      h: Math.round(u.r.h),
      carried: u.members.length - 1,
    };
  });
}

// ---- 프롬프트 · 파서 -------------------------------------------------------------------

export function buildArrangeSystemPrompt(): string {
  return [
    "당신은 업무 보드(화이트보드)의 카드 배치를 정리하는 정보 디자이너입니다.",
    "카드의 의미 · 관계를 읽고, 사람이 한눈에 흐름과 묶음을 읽을 수 있는 구성을 고릅니다. 좌표는 앱이 계산하므로 구조만 고릅니다.",
  ].join(" ");
}

export function buildArrangePrompt(i: { units: UnitInfo[]; edges: UnitEdge[]; comps: string[][] }): string {
  const keyOf = new Map(i.units.map((u) => [u.id, u.key]));
  const lines = i.units.map(
    (u) =>
      `- ${u.key} [${u.kind}] ${u.title ? `「${u.title}」` : "(제목 없음)"}${u.note ? ` · ${u.note}` : ""} · ${u.w}×${u.h}${u.carried ? ` · 딸린 것 ${u.carried}` : ""}`,
  );
  const edges = i.edges.map((e) => `- ${keyOf.get(e.from)} → ${keyOf.get(e.to)}${e.label ? ` 「${clip(e.label, 30)}」` : ""}`);
  const comps = i.comps.map((c) => `- [${c.map((id) => keyOf.get(id)).join(", ")}]`);
  return [
    "# 고른 카드 (배치 단위 · 지금 보이는 순서)",
    "",
    ...lines,
    "",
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
    "- `direction`: 선의 흐름을 가로로 읽는 편이 자연스러우면 `LR`(왼 → 오), 단계가 많아 세로가 낫다면 `TB`(위 → 아래).",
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
 * 연결 요소가 여러 묶음에 갈라졌으면 처음 묶음으로 모은다(`fixPlan`). 펜스가 없으면 `null`.
 */
export function parseArrange(text: string, units: UnitInfo[], comps: string[][]): ArrangePlan | null {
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
  );
}

/** 계획을 바로잡는다 — 중복 · 모르는 id 를 빼고, 빠진 단위를 붙이고, 연결 요소를 한 묶음에 모은다. 빈 묶음은 버린다. */
export function fixPlan(plan: ArrangePlan, all: string[], comps: string[][]): ArrangePlan {
  const known = new Set(all);
  const seen = new Set<string>();
  const groups = plan.groups.map((g) => ({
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
  for (const g of groups) if (g.ids.some((id) => comps.some((c) => c.includes(id)))) g.shape = "flow";
  return { ...plan, groups: groups.filter((g) => g.ids.length) };
}

/** AI 없이 — 이어진 묶음은 각각 흐름으로, 나머지는 종류별 묶음(지금 순서대로). 선이 가로로 더 많이 흐르면 `LR`. */
export function rulePlan(doc: CanvasDoc, units: LayoutUnit[], edges: UnitEdge[], comps: string[][]): ArrangePlan {
  const byId = new Map(doc.nodes.map((n) => [n.id, n]));
  const inComp = new Set(comps.flat());
  const groups: ArrangeGroup[] = comps.map((c) => ({ title: "", ids: [...c], shape: "flow" as const }));
  const byKind = new Map<string, string[]>();
  for (const u of readingOrder(units)) {
    if (inComp.has(u.id)) continue;
    const k = kindOf(byId.get(u.id)!);
    byKind.set(k, [...(byKind.get(k) ?? []), u.id]);
  }
  for (const [k, ids] of byKind) groups.push({ title: k, ids, shape: "grid" });
  const rect = new Map(units.map((u) => [u.id, u.r]));
  let wide = 0;
  for (const e of edges) {
    const a = rect.get(e.from)!;
    const b = rect.get(e.to)!;
    wide += Math.abs(b.x - a.x) >= Math.abs(b.y - a.y) ? 1 : -1;
  }
  return { direction: wide >= 0 ? "LR" : "TB", groups, reason: "" };
}

// ---- 좌표 계산 -----------------------------------------------------------------------

interface Block {
  w: number;
  h: number;
  /** 단위 대표 id → 블록 안의 왼쪽 위. */
  at: Map<string, { x: number; y: number }>;
}

/** 선반 채우기 — 목표 너비를 넘으면 다음 줄. 줄 높이는 그 줄에서 가장 큰 것. 돌려주는 값은 블록마다의 왼쪽 위와 전체 크기. */
export function shelf(sizes: { w: number; h: number }[], gap: number, aspect = ASPECT): { at: { x: number; y: number }[]; w: number; h: number } {
  if (!sizes.length) return { at: [], w: 0, h: 0 };
  const area = sizes.reduce((n, s) => n + (s.w + gap) * (s.h + gap), 0);
  const maxW = Math.max(...sizes.map((s) => s.w), Math.sqrt(area * aspect));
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

/** 단위 여럿을 격자 · 행 · 열로 — 열 너비 · 줄 높이는 그 열 · 줄에서 가장 큰 것. */
function gridBlock(ids: string[], size: Map<string, Rect>, shape: GroupShape): Block {
  const n = ids.length;
  const cols = shape === "row" ? n : shape === "column" ? 1 : Math.ceil(Math.sqrt(n));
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

/**
 * 이어진 묶음 하나를 흐름으로 — 층마다 한 줄(LR 이면 세로 열, TB 면 가로 행). 층 안 순서는 처음엔 모델이 준 순서, 그다음
 * 앞 층 · 뒤 층 이웃의 평균 자리로 몇 번 맞춘다(선이 덜 엇갈리게). 각 층은 가장 긴 층의 가운데에 맞춘다.
 */
function flowBlock(ids: string[], edges: UnitEdge[], size: Map<string, Rect>, dir: Direction): Block {
  const layer = layers(ids, edges);
  const depth = Math.max(0, ...layer.values()) + 1;
  const rows: string[][] = Array.from({ length: depth }, () => []);
  for (const id of ids) rows[layer.get(id)!]!.push(id);
  const nbr = (id: string, side: "up" | "down") =>
    edges.filter((e) => (side === "up" ? e.to === id : e.from === id)).map((e) => (side === "up" ? e.from : e.to)).filter((x) => layer.has(x));
  const pos = () => new Map(rows.flatMap((r) => r.map((id, k) => [id, k] as const)));
  for (let sweep = 0; sweep < 4; sweep++) {
    const down = sweep % 2 === 0;
    const p = pos();
    const range = down ? rows.map((_, i) => i).slice(1) : rows.map((_, i) => i).slice(0, -1).reverse();
    for (const i of range) {
      const bary = (id: string) => {
        const ns = nbr(id, down ? "up" : "down");
        return ns.length ? ns.reduce((n, x) => n + p.get(x)!, 0) / ns.length : p.get(id)!;
      };
      const keyed = rows[i]!.map((id, k) => ({ id, b: bary(id), k }));
      keyed.sort((a, b) => a.b - b.b || a.k - b.k);
      rows[i] = keyed.map((x) => x.id);
      rows[i]!.forEach((id, k) => p.set(id, k));
    }
  }
  // 층마다의 굵기(흐름 방향) · 길이(가로지르는 방향).
  const main = (r: Rect) => (dir === "LR" ? r.w : r.h);
  const cross = (r: Rect) => (dir === "LR" ? r.h : r.w);
  const thick = rows.map((r) => Math.max(...r.map((id) => main(size.get(id)!))));
  const span = rows.map((r) => r.reduce((n, id) => n + cross(size.get(id)!), 0) + UNIT_GAP * (r.length - 1));
  const longest = Math.max(...span);
  const at = new Map<string, { x: number; y: number }>();
  let m = 0;
  rows.forEach((r, i) => {
    let c = (longest - span[i]!) / 2;
    for (const id of r) {
      const rr = size.get(id)!;
      // 층 굵기 안에서 가운데.
      const off = (thick[i]! - main(rr)) / 2;
      at.set(id, dir === "LR" ? { x: m + off, y: c } : { x: c, y: m + off });
      c += cross(rr) + UNIT_GAP;
    }
    m += thick[i]! + LAYER_GAP;
  });
  const total = thick.reduce((a, b) => a + b, 0) + LAYER_GAP * (rows.length - 1);
  return dir === "LR" ? { w: total, h: longest, at } : { w: longest, h: total, at };
}

/** 블록 여럿을 선반 채우기로 한 블록에. */
function packBlocks(blocks: Block[], gap: number): Block {
  const sh = shelf(blocks, gap);
  const at = new Map<string, { x: number; y: number }>();
  blocks.forEach((b, k) => {
    const o = sh.at[k]!;
    for (const [id, p] of b.at) at.set(id, { x: o.x + p.x, y: o.y + p.y });
  });
  return { w: sh.w, h: sh.h, at };
}

export interface ArrangeResult {
  doc: CanvasDoc;
  /** 단위 대표 id → 목표 사각형(유령 틀을 그린다). */
  targets: Map<string, Rect>;
  /** 옮긴 노드 id. */
  moved: string[];
}

/**
 * 계획대로 좌표를 계산해 새 문서를 만든다. 묶음마다 — 이어진 묶음은 흐름, 나머지는 모양대로 — 블록을 만들고, 블록들을 고른
 * 범위의 왼쪽 위에서부터 선반 채우기로 놓는다. 옮긴 노드끼리의 선은 붙은 변을 지운다(가까운 변으로 다시 붙는다).
 */
export function applyPlan(doc: CanvasDoc, units: LayoutUnit[], edges: UnitEdge[], plan: ArrangePlan): ArrangeResult {
  const size = new Map(units.map((u) => [u.id, u.r]));
  const comps = components(units, edges);
  const blocks: Block[] = [];
  for (const g of plan.groups) {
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
        parts.push(flowBlock(members, edges, size, plan.direction));
      } else {
        done.add(id);
        loose.push(id);
      }
    }
    if (loose.length) parts.push(gridBlock(loose, size, g.shape === "flow" ? "grid" : g.shape));
    blocks.push(parts.length === 1 ? parts[0]! : packBlocks(parts, UNIT_GAP * 1.5));
  }
  const all = packBlocks(blocks, GROUP_GAP);
  const x0 = Math.min(...units.map((u) => u.r.x));
  const y0 = Math.min(...units.map((u) => u.r.y));
  const shift = new Map<string, { dx: number; dy: number }>();
  const targets = new Map<string, Rect>();
  for (const u of units) {
    const p = all.at.get(u.id);
    if (!p) continue;
    const x = Math.round(x0 + p.x);
    const y = Math.round(y0 + p.y);
    targets.set(u.id, { x, y, w: u.r.w, h: u.r.h });
    for (const m of u.members) shift.set(m, { dx: x - u.r.x, dy: y - u.r.y });
  }
  const moved: string[] = [];
  const nodes = doc.nodes.map((n) => {
    const d = shift.get(n.id);
    if (!d) return n;
    const x = Math.round(n.x + d.dx);
    const y = Math.round(n.y + d.dy);
    if (x === n.x && y === n.y) return n;
    moved.push(n.id);
    return { ...n, x, y };
  });
  if (!moved.length) return { doc, targets, moved };
  const inSet = new Set(shift.keys());
  const freed = doc.edges.map((e) => {
    if (!inSet.has(e.fromNode) || !inSet.has(e.toNode) || (e.fromSide === undefined && e.toSide === undefined)) return e;
    const { fromSide: _f, toSide: _t, ...rest } = e;
    return rest;
  });
  return { doc: { ...doc, nodes, edges: freed }, targets, moved };
}

/** 고른 것의 배치 재료 — 단위 · 단위 사이 선 · 이어진 묶음. 단위가 둘 미만이면 `null`. */
export function arrangeInput(doc: CanvasDoc, ids: string[]): { units: LayoutUnit[]; edges: UnitEdge[]; comps: string[][] } | null {
  const units = layoutUnits(doc, ids);
  if (units.length < 2) return null;
  const edges = unitEdges(doc, units);
  return { units, edges, comps: components(units, edges) };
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
  i: { route: AiRoute | null; doc: CanvasDoc; units: LayoutUnit[]; edges: UnitEdge[]; comps: string[][]; tasks: Map<string, TaskMeta> },
  opts: RunOnceOptions = {},
): Promise<ArrangeRoundResult | null> {
  const rule = (fallback: string): ArrangeRoundResult => ({ plan: rulePlan(i.doc, i.units, i.edges, i.comps), ai: false, fallback });
  if (!i.route) return rule("AI 연결이 없어 종류별로 놓았습니다");
  if (i.units.length > ARRANGE_UNITS_MAX) return rule(`${ARRANGE_UNITS_MAX}개가 넘어 종류별로 놓았습니다`);
  const units = describeUnits(i.doc, i.units, i.tasks);
  const base = {
    model: i.route.model,
    systemPrompt: buildArrangeSystemPrompt(),
    maxTokens: ARRANGE_MAX_TOKENS,
    temperature: ARRANGE_TEMPERATURE,
  };
  const res = await runWithRetry({ ...base, prompt: buildArrangePrompt({ units, edges: i.edges, comps: i.comps }) }, opts);
  if (res.error === CANCELED || opts.signal?.aborted) return null;
  let plan = res.ok || res.text.trim() ? parseArrange(res.text, units, i.comps) : null;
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
    plan = parseArrange(repair.text, units, i.comps);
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
