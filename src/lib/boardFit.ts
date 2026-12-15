/**
 * 업무 보드 [AI 로 배치] 의 **상위 영역 · 자리 만들기** — 고른 카드가 든 영역(사용자가 그린 영역 · 카테고리 박스)을 찾고,
 * 새로 놓은 카드가 들어가게 영역을 맞추고, 부딪히는 것을 밀어낸다(순수 함수, 테스트 `boardFit.test.ts`).
 *
 * * **상위 영역 나무**(`parentTree`) — 노드마다 그것을 통째로 품은 가장 작은 영역. 고른 단위는 가운데 점을 품고 절반 이상
 *   겹치는 영역에도 든다(살짝 삐져나온 카드). 배치 내내 시작 문서의 나무를 쓴다 — 밀기는 같은 층 안에서만 일어난다.
 * * **밀기**(`pushAside`) — 같은 층(같은 상위)의 고르지 않은 것을 오른쪽 · 아래로만, 필요한 만큼만 민다(왼쪽 위 기준점은
 *   그대로). 영역은 안의 것과, 업무 카드는 서브카드와 한 몸. 밀린 것이 또 다른 것을 미는 연쇄도 따라가되, 원래부터 겹쳐
 *   있던 쌍은 건드리지 않고(사용자가 그렇게 둔 것), 원래 간격이 좁았으면 그 간격을 지킨다. 자유선은 그림이라 밀지 않는다.
 * * **영역 맞춤**(`fitBox`) — 사용자가 그린 영역은 **늘리기만**, 자동 카테고리 박스(`cf-cat-…`)는 내용에 **꼭 맞게**
 *   (늘리고 줄인다). 어느 쪽이든 왼쪽 위는 그대로다.
 * * **자리 만들기**(`makeRoom`) — 영역 안 형제 밀기 → 영역 맞춤 → 영역이 커졌으면 그 바깥 층에서 이웃 밀기 → 조부모 맞춤 …
 *   보드 바닥까지. 그래서 고른 카드만이 아니라 필요한 만큼 범위가 넓어진다.
 */
import {
  CARD_W,
  GROUP_HEAD,
  GROUP_PAD,
  bounds,
  catKeyOf,
  inside,
  TASK_PREFIX,
  isInk,
  isTaskNode,
  overlaps,
  parseSubId,
  rectOf,
  taskIdOf,
  type CanvasDoc,
  type CanvasNode,
  type LayoutUnit,
  type Rect,
} from "./board";

/** 노드 id → 그 노드가 든 상위 영역(group) id. 보드 바닥은 `null`. */
export type Tree = Map<string, string | null>;

/** 카드끼리 · 영역이 낄 때의 간격. */
export const ROOM_GAP = 24;
export const BOX_GAP = 48;

const area = (r: Rect) => r.w * r.h;

function overlapArea(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

const grow = (r: Rect, d: number): Rect => ({ x: r.x - d, y: r.y - d, w: r.w + d * 2, h: r.h + d * 2 });

/**
 * 상위 영역 나무. `units`(고른 단위)는 단위의 바깥 사각형(서브카드 포함)으로 보고, 통째로 품은 영역이 없으면 가운데 점을 품고
 * 넓이의 절반 이상 겹치는 영역에 든다. 고른 단위에 든 영역은 다른 단위의 상위가 되지 않는다(함께 움직이는 것이라).
 * 단위에 딸린 것(서브카드)은 단위와 같은 영역에 들고, 고른 영역의 내용은 그 영역 아래 그대로다.
 */
export function parentTree(doc: CanvasDoc, units: LayoutUnit[] = []): Tree {
  const order = new Map(doc.nodes.map((n, k) => [n.id, k]));
  const groups = doc.nodes
    .filter((n) => n.type === "group")
    .map((g) => ({ id: g.id, r: rectOf(g), a: g.width * g.height, k: order.get(g.id)! }))
    .sort((a, b) => a.a - b.a || a.k - b.k);
  const tree: Tree = new Map();
  for (const n of doc.nodes) {
    const r = rectOf(n);
    const own = area(r);
    const k = order.get(n.id)!;
    // 같은 크기의 영역 둘이면 먼저 놓인 것이 바깥 — 서로를 품는 고리가 생기지 않게.
    const g = groups.find((g) => g.id !== n.id && inside(r, g.r) && (n.type !== "group" || g.a > own || (g.a === own && g.k < k)));
    tree.set(n.id, g ? g.id : null);
  }
  const moving = new Set(units.flatMap((u) => u.members));
  for (const u of units) {
    const own = new Set(u.members);
    const free = (g: (typeof groups)[number]) => !own.has(g.id) && !moving.has(g.id);
    let p = groups.find((g) => free(g) && inside(u.r, g.r))?.id;
    if (!p) {
      const c = { x: u.r.x + u.r.w / 2, y: u.r.y + u.r.h / 2 };
      p = groups.find(
        (g) =>
          free(g) &&
          g.a > area(u.r) &&
          c.x >= g.r.x &&
          c.x <= g.r.x + g.r.w &&
          c.y >= g.r.y &&
          c.y <= g.r.y + g.r.h &&
          overlapArea(u.r, g.r) >= area(u.r) / 2,
      )?.id;
    }
    const parent = p ?? null;
    tree.set(u.id, parent);
    for (const m of u.members) {
      if (m === u.id) continue;
      const cur = tree.get(m) ?? null;
      if (cur === null || !own.has(cur)) tree.set(m, parent);
    }
  }
  return tree;
}

/** 영역의 깊이 — 보드 바닥(`null`)이 0, 바닥에 놓인 영역이 1. */
export function depthOf(tree: Tree, id: string | null): number {
  let d = 0;
  for (let cur = id; cur !== null && d < 64; cur = tree.get(cur) ?? null) d++;
  return d;
}

/** 한 층(그 영역 바로 안, `null` 이면 보드 바닥)에 놓인 노드 id. */
export function childrenOf(tree: Tree, level: string | null): string[] {
  const out: string[] = [];
  for (const [id, p] of tree) if (p === level) out.push(id);
  return out;
}

/** 미는 것 — 새로 놓은 카드(`p0` 없음, 사방으로 민다) 또는 커지거나 밀려 움직인 것(`p0` 에서 `p1` 으로). */
export interface Pusher {
  /** 움직이기 전 자리 — 있으면 원래 겹쳐 있던 것은 두고, 원래 간격이 좁았으면 그 간격을 지킨다. */
  p0?: Rect;
  p1: Rect;
  /** 영역이 미는가 — 간격을 넓게. */
  box?: boolean;
  /** 미는 것 자신(밀리는 쪽에서 뺀다). */
  id?: string;
}

/**
 * 하나를 얼마나 밀어야 하나 — 오른쪽(`dx`) 또는 아래(`dy`) 하나만, 필요한 만큼. 안 밀어도 되면 `null`.
 * `cur` 는 밀릴 것의 지금 자리, `orig` 는 이번 밀기를 시작할 때의 자리(원래 관계를 본다).
 */
export function pushVector(p: Pusher, cur: Rect, orig: Rect, m: number): { dx: number; dy: number } | null {
  const P = p.p1;
  let dx = 0;
  let dy = 0;
  if (p.p0) {
    const o = p.p0;
    if (overlaps(o, orig)) return null;
    const right = orig.x >= o.x + o.w - 0.5;
    const below = orig.y >= o.y + o.h - 0.5;
    // 왼쪽 · 위에 있던 것에는 오른쪽 · 아래로만 움직이는 것이 닿지 않는다.
    if (!right && !below) return null;
    const gx = right ? Math.max(0, Math.min(m, orig.x - (o.x + o.w))) : m;
    const gy = below ? Math.max(0, Math.min(m, orig.y - (o.y + o.h))) : m;
    if (!overlaps({ x: P.x, y: P.y, w: P.w + gx, h: P.h + gy }, cur)) return null;
    const nx = P.x + P.w + gx - cur.x;
    const ny = P.y + P.h + gy - cur.y;
    if (right && !below) dx = nx;
    else if (below && !right) dy = ny;
    else if (nx <= ny) dx = nx;
    else dy = ny;
  } else {
    if (!overlaps(grow(P, m), cur)) return null;
    const nx = P.x + P.w + m - cur.x;
    const ny = P.y + P.h + m - cur.y;
    if (overlaps(P, cur)) {
      // 겹친 것은 가장 적게 움직이는 쪽으로(같으면 아래 — 카드 열은 아래로 흐른다).
      if (nx < ny) dx = nx;
      else dy = ny;
    } else if (cur.x >= P.x + P.w) dx = nx;
    else if (cur.y >= P.y + P.h) dy = ny;
    else return null;
  }
  dx = Math.max(0, Math.ceil(dx));
  dy = Math.max(0, Math.ceil(dy));
  return dx || dy ? { dx, dy } : null;
}

/**
 * 한 층의 밀 덩어리 — 그 층의 노드마다 나무에서 그 아래 든 것 전부(영역의 내용)와 함께, 업무 카드는 같은 층의 서브카드와 함께.
 * 지금 겹친 모양(기하)이 아니라 **시작 문서의 나무**로 묶는다 — 막 놓은 카드가 이웃 영역 위에 걸쳐 있어도 그 영역에 딸려
 * 가지 않게. 자유선 · `exclude` 는 덩어리가 되지 않는다(영역 안의 자유선은 영역을 따라간다).
 */
function levelItems(tree: Tree, level: string | null, byId: Map<string, CanvasNode>, exclude: Set<string>) {
  const kids = new Map<string | null, string[]>();
  for (const [id, p] of tree) kids.set(p, [...(kids.get(p) ?? []), id]);
  const under = (id: string) => {
    const out: string[] = [];
    const stack = [id];
    while (stack.length) for (const k of kids.get(stack.pop()!) ?? []) out.push(k), stack.push(k);
    return out;
  };
  const here = (kids.get(level) ?? []).filter((id) => byId.has(id) && !exclude.has(id) && !isInk(byId.get(id)!));
  const tasks = new Set(here.filter((id) => isTaskNode({ id })));
  const items: { id: string; members: string[]; r0: Rect; r: Rect; box: boolean }[] = [];
  for (const id of here) {
    const sub = parseSubId(id);
    if (sub && tasks.has(`${TASK_PREFIX}${sub.taskId}`)) continue;
    const tid = taskIdOf({ id });
    const subs = tid ? here.filter((x) => parseSubId(x)?.taskId === tid) : [];
    const members = [id, ...under(id), ...subs].filter((m) => byId.has(m) && !exclude.has(m));
    const r0 = bounds(members.map((m) => byId.get(m)!));
    if (r0) items.push({ id, members, r0, r: r0, box: byId.get(id)!.type === "group" });
  }
  return items;
}

/**
 * 한 층의 고르지 않은 것을 민다 — 층의 노드를 덩어리로 묶어(`levelItems`) 미는 것과 부딪히는 것을 오른쪽 · 아래로, 밀린 것이
 * 또 미는 연쇄가 멎을 때까지. `exclude` 는 밀지 않는 것(새로 놓은 카드, 미는 영역 자신), 밀린 노드는 `pushed` 에 담는다.
 */
export function pushAside(
  doc: CanvasDoc,
  tree: Tree,
  level: string | null,
  pushers: Pusher[],
  exclude: Set<string>,
  pushed: Set<string>,
): CanvasDoc {
  if (!pushers.length) return doc;
  const byId = new Map(doc.nodes.map((n) => [n.id, n]));
  const items = levelItems(tree, level, byId, exclude);
  if (!items.length) return doc;
  for (let pass = 0; pass < 200; pass++) {
    let moved = false;
    const all: Pusher[] = [
      ...pushers,
      ...items.filter((i) => i.r !== i.r0).map((i) => ({ id: i.id, p0: i.r0, p1: i.r, box: i.box })),
    ];
    for (const p of all) {
      for (const it of items) {
        if (it.id === p.id) continue;
        const d = pushVector(p, it.r, it.r0, p.box || it.box ? BOX_GAP : ROOM_GAP);
        if (!d) continue;
        it.r = { ...it.r, x: it.r.x + d.dx, y: it.r.y + d.dy };
        moved = true;
      }
    }
    if (!moved) break;
  }
  const delta = new Map<string, { dx: number; dy: number }>();
  for (const it of items) {
    const dx = it.r.x - it.r0.x;
    const dy = it.r.y - it.r0.y;
    if (!dx && !dy) continue;
    for (const m of it.members) {
      delta.set(m, { dx, dy });
      pushed.add(m);
    }
  }
  if (!delta.size) return doc;
  return {
    ...doc,
    nodes: doc.nodes.map((n) => {
      const d = delta.get(n.id);
      return d ? { ...n, x: Math.round(n.x + d.dx), y: Math.round(n.y + d.dy) } : n;
    }),
  };
}

/**
 * 영역을 바로 안의 것에 맞춘다 — 사용자가 그린 영역은 모자랄 때만 늘리고, 카테고리 박스(`cf-cat-…`)는 꼭 맞게 늘리고
 * 줄인다(최소 카드 한 장 폭). 왼쪽 위는 그대로. 바뀌지 않으면 같은 문서.
 */
export function fitBox(doc: CanvasDoc, tree: Tree, id: string): CanvasDoc {
  const g = doc.nodes.find((n) => n.id === id);
  if (!g || g.type !== "group") return doc;
  const kids = new Set(childrenOf(tree, id));
  const b = bounds(doc.nodes.filter((n) => kids.has(n.id)));
  if (!b) return doc;
  const right = b.x + b.w + GROUP_PAD;
  const bottom = b.y + b.h + GROUP_PAD;
  const cat = catKeyOf(g) !== null;
  const width = Math.round(cat ? Math.max(CARD_W + GROUP_PAD * 2, right - g.x) : Math.max(g.width, right - g.x));
  const height = Math.round(cat ? Math.max(GROUP_HEAD + GROUP_PAD + 24, bottom - g.y) : Math.max(g.height, bottom - g.y));
  if (width === g.width && height === g.height) return doc;
  return { ...doc, nodes: doc.nodes.map((n) => (n.id === id ? { ...n, width, height } : n)) };
}

/** 영역이 커지면 밀어낼 바깥 이웃 — 영역의 상위 층에서, 원래 자리와는 부딪히지 않았는데 커진 자리와 부딪히는 것. */
export function outerHits(doc: CanvasDoc, tree: Tree, id: string, grown: Rect): number {
  const g = doc.nodes.find((n) => n.id === id);
  if (!g) return 0;
  const was = rectOf(g);
  const up = tree.get(id) ?? null;
  const byId = new Map(doc.nodes.map((n) => [n.id, n]));
  let n = 0;
  for (const sid of childrenOf(tree, up)) {
    const s = byId.get(sid);
    if (!s || sid === id || isInk(s)) continue;
    const r = rectOf(s);
    if (overlaps(grow(grown, BOX_GAP / 2), r) && !overlaps(grow(was, BOX_GAP / 2), r)) n++;
  }
  return n;
}

/**
 * 새로 놓은 것(`fixed`)을 위해 자리를 만든다 — 그 층의 형제를 밀고, 영역을 맞추고, 영역이 커졌으면 바깥 층의 이웃을
 * 밀고 조부모를 맞추고 … 보드 바닥까지. 밀린 노드는 `pushed` 에 담는다.
 */
export function makeRoom(
  doc: CanvasDoc,
  tree: Tree,
  level: string | null,
  fixed: { ids: Set<string>; rects: Rect[] },
  pushed: Set<string>,
): CanvasDoc {
  let d = pushAside(doc, tree, level, fixed.rects.map((p1) => ({ p1 })), fixed.ids, pushed);
  let child = level;
  for (let guard = 0; child !== null && guard < 64; guard++) {
    const node = d.nodes.find((n) => n.id === child);
    if (!node) break;
    const before = rectOf(node);
    d = fitBox(d, tree, child);
    const after = rectOf(d.nodes.find((n) => n.id === child)!);
    if (after.w === before.w && after.h === before.h) break;
    const up = tree.get(child) ?? null;
    d = pushAside(d, tree, up, [{ id: child, p0: before, p1: after, box: true }], new Set([child]), pushed);
    child = up;
  }
  return d;
}
