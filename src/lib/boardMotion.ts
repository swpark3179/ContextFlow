/**
 * 업무 보드의 배치 애니메이션 — [AI 로 배치] · [격자로 정돈] 이 카드를 새 자리로 **날려 보낸다**(순수 함수, 테스트 `boardMotion.test.ts`).
 *
 * * 같은 만큼 옮기는 노드(한 단위 — 영역과 안의 것, 업무 카드와 서브카드)는 한 몸으로 함께 간다. 크기가 바뀌는 노드(넓어지거나
 *   꼭 맞게 줄어드는 영역)는 따로 — 자리와 크기를 함께 보간한다.
 * * 기본(격자로 정돈) — 목표 자리를 읽는 순서로 조금씩 늦게 떠나고(물결, 전체 1초 안팎), 먼 것일수록 조금 길게(380–760ms),
 *   끝에서 살짝 넘쳤다가 자리 잡는다(`backOut`).
 * * **무대 연출**(`span` — AI 로 배치) — 이동 시간 T 를 1.5~2.5초 안에서 단위 수 · 거리로 정하고 셋으로 나눈다.
 *   ① 자리 만들기(0 ~ 0.4T): 커지는 영역이 늘어나고 이웃이 비켜난다. ② 날아가기(0.15T ~ T): 다시 놓은 단위가 읽는 순서로
 *   물결처럼 떠나 천천히 출발해 끝에서 살짝 넘쳤다 내려앉는다(`glide`). ③ 꼭 맞게 줄어드는 영역은 카드가 내려앉는 동안
 *   (0.6T ~ T) 줄어든다.
 * * 선은 노드 좌표로 그리므로 매 프레임 카드를 따라간다.
 *
 * 화면(`Board.tsx`)은 `frameAt` 의 문서를 그리기만 하고(저장 · 되돌리기 없이) 끝에서 목표 문서를 한 번에 적용한다.
 */
import type { CanvasDoc } from "./board";

export interface Tween {
  /** 함께 움직이는 노드 id. */
  ids: string[];
  dx: number;
  dy: number;
  /** 크기 변화(영역). */
  dw: number;
  dh: number;
  /** 시작까지 기다리는 시간 · 움직이는 시간(ms). */
  delay: number;
  dur: number;
  /** 날아가는 단위(`fly`) · 자리를 만드는 것 — 밀리는 이웃 · 크기가 바뀌는 영역(`room`). */
  kind: "fly" | "room";
  /** 곡선 — 넘쳤다 내려앉기(`back`) · 천천히 떠서 넘쳤다 내려앉기(`glide`) · 부드럽게(`smooth`). */
  ease: "back" | "glide" | "smooth";
}

export interface MotionPlan {
  /** 목표 문서(선 · 다른 바뀐 것 포함). */
  to: CanvasDoc;
  /** 노드 id → 출발 자리 · 크기. */
  start: Map<string, { x: number; y: number; w: number; h: number }>;
  tweens: Tween[];
  /** 마지막 노드가 내려앉는 시각(ms). */
  total: number;
  /** 유령 틀이 사라지기 시작하는 시각(ms). */
  ghostsOutAt: number;
}

export interface MotionOptions {
  /** 무대 연출 — 이동 시간의 [최소, 최대](ms). 없으면 기본(격자로 정돈) 타이밍. */
  span?: [number, number];
  /** 날아가는 노드(다시 놓은 단위). 없으면 움직이는 것 모두. 나머지는 자리를 만드는 것(`room`). */
  fly?: Set<string>;
}

export const DUR_MIN = 380;
export const DUR_MAX = 760;
/** 단위 사이 출발 간격의 상한 · 물결 전체의 상한(ms). */
const STAGGER = 45;
const WAVE_MAX = 520;
/** AI 로 배치의 이동 시간(ms). */
export const ARRANGE_SPAN: [number, number] = [1500, 2500];

/** 끝에서 살짝 넘쳤다 돌아오는 곡선. `s` 가 클수록 더 넘친다(1.0 ≈ 4% 남짓). */
export function backOut(t: number, s = 1.1): number {
  const k = t - 1;
  return k * k * ((s + 1) * k + s) + 1;
}

/** 천천히 들어 올려 가속하고, 끝에서 살짝 넘쳤다 내려앉는 곡선 — 긴 이동을 눈으로 따라가기 좋게. */
export function glide(t: number): number {
  const u = 0.5 - Math.cos(Math.PI * Math.max(0, Math.min(1, t))) / 2;
  return backOut(u, 1.2);
}

/** 부드럽게 출발 · 도착(영역이 늘어나고 이웃이 비켜나는 데). */
export function smooth(t: number): number {
  const k = Math.max(0, Math.min(1, t));
  return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
}

const EASE = { back: (t: number) => backOut(t), glide, smooth };

interface Bunch {
  ids: string[];
  dx: number;
  dy: number;
  dw: number;
  dh: number;
  tx: number;
  ty: number;
  fly: boolean;
}

/** `from` → `to` 로 가는 계획. 자리 · 크기가 같은 노드는 움직이지 않는다. 같은 만큼 옮기는 노드는 한 몸. */
export function motionPlan(from: CanvasDoc, to: CanvasDoc, opts: MotionOptions = {}): MotionPlan {
  const before = new Map(from.nodes.map((n) => [n.id, n]));
  const start = new Map<string, { x: number; y: number; w: number; h: number }>();
  const by = new Map<string, Bunch>();
  for (const n of to.nodes) {
    const b = before.get(n.id);
    if (!b || (b.x === n.x && b.y === n.y && b.width === n.width && b.height === n.height)) continue;
    start.set(n.id, { x: b.x, y: b.y, w: b.width, h: b.height });
    const dx = n.x - b.x;
    const dy = n.y - b.y;
    const dw = n.width - b.width;
    const dh = n.height - b.height;
    const fly = opts.fly ? opts.fly.has(n.id) : true;
    // 크기가 바뀌는 것은 따로 — 함께 옮기는 것과 같은 몸이 아니다.
    const key = dw || dh ? `size:${n.id}` : `${fly ? "f" : "r"}:${dx},${dy}`;
    const g = by.get(key);
    if (g) {
      g.ids.push(n.id);
      g.tx = Math.min(g.tx, n.x);
      g.ty = Math.min(g.ty, n.y);
    } else by.set(key, { ids: [n.id], dx, dy, dw, dh, tx: n.x, ty: n.y, fly: fly && !dw && !dh });
  }
  const bunches = [...by.values()].sort((a, b) => a.ty - b.ty || a.tx - b.tx);
  const tweens = opts.span ? staged(bunches, opts.span) : legacy(bunches);
  const total = tweens.reduce((n, t) => Math.max(n, t.delay + t.dur), 0);
  return { to, start, tweens, total, ghostsOutAt: opts.span ? total * 0.7 : total * 0.6 };
}

/** 기본 — 읽는 순서로 물결, 거리 비례 시간, 넘쳤다 내려앉기. */
function legacy(bunches: Bunch[]): Tween[] {
  const gap = bunches.length > 1 ? Math.min(STAGGER, WAVE_MAX / (bunches.length - 1)) : 0;
  return bunches.map((g, k) => {
    const dist = Math.hypot(g.dx, g.dy) + Math.hypot(g.dw, g.dh);
    return {
      ids: g.ids,
      dx: g.dx,
      dy: g.dy,
      dw: g.dw,
      dh: g.dh,
      delay: Math.round(k * gap),
      dur: Math.round(Math.max(DUR_MIN, Math.min(DUR_MAX, DUR_MIN + dist * 0.35))),
      kind: g.fly ? "fly" : "room",
      ease: "back",
    };
  });
}

/** 무대 연출 — 자리 만들기 → 날아가기(물결) → 꼭 맞게 줄어들기. 이동 시간 T 는 `span` 안. */
function staged(bunches: Bunch[], [lo, hi]: [number, number]): Tween[] {
  const fly = bunches.filter((b) => b.fly);
  const room = bunches.filter((b) => !b.fly);
  const far = Math.max(0, ...bunches.map((b) => Math.hypot(b.dx, b.dy) + Math.hypot(b.dw, b.dh)));
  const T = Math.round(Math.max(lo, Math.min(hi, 1400 + 80 * fly.length + far * 0.25)));
  const out: Tween[] = [];
  for (const g of room) {
    // 넓어지거나 비켜나는 것은 먼저, 줄어들기만 하는 영역은 카드가 내려앉는 동안.
    const shrink = !g.dx && !g.dy && g.dw <= 0 && g.dh <= 0;
    out.push({
      ids: g.ids,
      dx: g.dx,
      dy: g.dy,
      dw: g.dw,
      dh: g.dh,
      delay: Math.round(shrink ? T * 0.6 : 0),
      dur: Math.round(T * 0.4),
      kind: "room",
      ease: "smooth",
    });
  }
  const n = fly.length;
  const first = room.some((g) => g.dx || g.dy || g.dw > 0 || g.dh > 0) ? T * 0.15 : 0;
  const gap = n > 1 ? Math.min(110, (T * 0.3) / (n - 1)) : 0;
  fly.forEach((g, k) => {
    const delay = first + k * gap;
    // 일찍 떠난 것은 조금 일찍 내려앉는다(물결이 도착에도 보이게) — 마지막은 T 에.
    const end = T - (n - 1 - k) * gap * 0.5;
    out.push({
      ids: g.ids,
      dx: g.dx,
      dy: g.dy,
      dw: 0,
      dh: 0,
      delay: Math.round(delay),
      dur: Math.round(end - delay),
      kind: "fly",
      ease: "glide",
    });
  });
  return out;
}

/** 한 단위의 진행(0 → 1, 곡선 적용 전). */
export const progressOf = (t: Tween, ms: number) => Math.max(0, Math.min(1, (ms - t.delay) / t.dur));

/** `ms` 시각의 문서 — 움직이는 노드만 출발 자리 · 크기에서 목표 쪽으로. 목표 문서의 선(지운 변 포함)을 쓴다. */
export function frameAt(plan: MotionPlan, ms: number): CanvasDoc {
  if (ms >= plan.total) return plan.to;
  const at = new Map<string, number>();
  for (const t of plan.tweens) {
    const k = EASE[t.ease](progressOf(t, ms));
    for (const id of t.ids) at.set(id, k);
  }
  return {
    ...plan.to,
    nodes: plan.to.nodes.map((n) => {
      const s = plan.start.get(n.id);
      const k = at.get(n.id);
      if (!s || k === undefined) return n;
      const out = { ...n, x: s.x + (n.x - s.x) * k, y: s.y + (n.y - s.y) * k };
      if (s.w !== n.width || s.h !== n.height) {
        // 크기는 넘치지 않게(영역이 출렁이면 안의 카드보다 작아 보인다).
        const kk = Math.min(1, k);
        out.width = s.w + (n.width - s.w) * kk;
        out.height = s.h + (n.height - s.h) * kk;
      }
      return out;
    }),
  };
}

/** `ms` 시각에 떠 있는 노드 · 막 내려앉은 노드(내려앉은 뒤 `landMs` 동안) · 크기가 바뀌는 중인 영역. */
export function phaseAt(plan: MotionPlan, ms: number, landMs = 420): { flying: Set<string>; landed: Set<string>; growing: Set<string> } {
  const flying = new Set<string>();
  const landed = new Set<string>();
  const growing = new Set<string>();
  for (const t of plan.tweens) {
    const end = t.delay + t.dur;
    if (t.kind === "room") {
      if ((t.dw || t.dh) && ms >= t.delay && ms < end) t.ids.forEach((id) => growing.add(id));
      continue;
    }
    if (ms >= t.delay && ms < end) t.ids.forEach((id) => flying.add(id));
    else if (ms >= end && ms < end + landMs) t.ids.forEach((id) => landed.add(id));
  }
  return { flying, landed, growing };
}

/** 보드 캔버스가 그리는 배치 연출 — 노드의 단계 · 갈 자리의 유령 틀 · 잠깐 빛나는 선. */
export type ArrangePhase = "think" | "lift" | "land" | "grow";
/** 유령 틀 — 단위가 갈 자리, 또는 영역의 새 크기(`box`). */
export interface Ghost {
  x: number;
  y: number;
  w: number;
  h: number;
  box?: boolean;
}
export interface ArrangeFx {
  nodes: Map<string, ArrangePhase>;
  /** 갈 자리(캔버스 좌표). */
  ghosts: Ghost[];
  /** 유령 틀이 사라지는 중. */
  ghostsOut: boolean;
  glow: Set<string>;
}

/** 선이 빛나는 시간(ms) — 끝에 내려앉은 노드가 생긴 때부터. 애니메이션은 `plan.total + GLOW_MS` 까지 그린다. */
export const GLOW_MS = 700;

/** 애니메이션의 한 순간에 그릴 연출 — 날아가는 것은 들리고, 막 내려앉은 것은 튀고, 그것에 이어진 선이 빛나고, 영역은 테두리가 밝다. */
export function fxAt(plan: MotionPlan, ms: number, ghosts: Ghost[]): ArrangeFx {
  const { flying, landed, growing } = phaseAt(plan, ms);
  const nodes = new Map<string, ArrangePhase>();
  for (const id of growing) nodes.set(id, "grow");
  for (const id of flying) nodes.set(id, "lift");
  for (const id of landed) nodes.set(id, "land");
  const shining = new Set<string>();
  for (const t of plan.tweens) {
    if (t.kind !== "fly") continue;
    const end = t.delay + t.dur;
    if (ms >= end && ms < end + GLOW_MS) t.ids.forEach((id) => shining.add(id));
  }
  const glow = new Set<string>();
  if (shining.size) for (const e of plan.to.edges) if (shining.has(e.fromNode) || shining.has(e.toNode)) glow.add(e.id);
  return { nodes, ghosts, ghostsOut: ms > plan.ghostsOutAt, glow };
}
