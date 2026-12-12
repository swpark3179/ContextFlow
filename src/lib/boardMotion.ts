/**
 * 업무 보드의 배치 애니메이션 — [AI 로 배치] · [격자로 정돈] 이 카드를 새 자리로 **날려 보낸다**(순수 함수, 테스트 `boardMotion.test.ts`).
 *
 * * 같은 만큼 옮기는 노드(한 단위 — 영역과 안의 것, 업무 카드와 서브카드)는 한 몸으로 함께 간다.
 * * 차례 — 목표 자리를 읽는 순서(위 → 아래, 왼 → 오)로 조금씩 늦게 떠난다(물결). 많으면 간격을 줄여 전체가 1초 안팎.
 * * 시간 — 먼 것일수록 조금 길게(380–760ms). 곡선은 끝에서 살짝 넘쳤다가 자리 잡는다(`backOut`).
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
  /** 시작까지 기다리는 시간 · 움직이는 시간(ms). */
  delay: number;
  dur: number;
}

export interface MotionPlan {
  /** 목표 문서(선 · 다른 바뀐 것 포함). */
  to: CanvasDoc;
  /** 노드 id → 출발 좌표. */
  start: Map<string, { x: number; y: number }>;
  tweens: Tween[];
  /** 마지막 노드가 내려앉는 시각(ms). */
  total: number;
}

export const DUR_MIN = 380;
export const DUR_MAX = 760;
/** 단위 사이 출발 간격의 상한 · 물결 전체의 상한(ms). */
const STAGGER = 45;
const WAVE_MAX = 520;

/** 끝에서 살짝 넘쳤다 돌아오는 곡선. `s` 가 클수록 더 넘친다(1.0 ≈ 4% 남짓). */
export function backOut(t: number, s = 1.1): number {
  const k = t - 1;
  return k * k * ((s + 1) * k + s) + 1;
}

/** `from` → `to` 로 가는 계획. 자리가 같은 노드는 움직이지 않는다. 같은 만큼 옮기는 노드는 한 몸. */
export function motionPlan(from: CanvasDoc, to: CanvasDoc): MotionPlan {
  const before = new Map(from.nodes.map((n) => [n.id, n]));
  const start = new Map<string, { x: number; y: number }>();
  const by = new Map<string, { ids: string[]; dx: number; dy: number; tx: number; ty: number }>();
  for (const n of to.nodes) {
    const b = before.get(n.id);
    if (!b || (b.x === n.x && b.y === n.y)) continue;
    start.set(n.id, { x: b.x, y: b.y });
    const dx = n.x - b.x;
    const dy = n.y - b.y;
    const key = `${dx},${dy}`;
    const g = by.get(key);
    if (g) {
      g.ids.push(n.id);
      g.tx = Math.min(g.tx, n.x);
      g.ty = Math.min(g.ty, n.y);
    } else by.set(key, { ids: [n.id], dx, dy, tx: n.x, ty: n.y });
  }
  const groups = [...by.values()].sort((a, b) => a.ty - b.ty || a.tx - b.tx);
  const gap = groups.length > 1 ? Math.min(STAGGER, WAVE_MAX / (groups.length - 1)) : 0;
  const tweens: Tween[] = groups.map((g, k) => {
    const dist = Math.hypot(g.dx, g.dy);
    return {
      ids: g.ids,
      dx: g.dx,
      dy: g.dy,
      delay: Math.round(k * gap),
      dur: Math.round(Math.max(DUR_MIN, Math.min(DUR_MAX, DUR_MIN + dist * 0.35))),
    };
  });
  const total = tweens.reduce((n, t) => Math.max(n, t.delay + t.dur), 0);
  return { to, start, tweens, total };
}

/** 한 단위의 진행(0 → 1, 곡선 적용 전). */
export const progressOf = (t: Tween, ms: number) => Math.max(0, Math.min(1, (ms - t.delay) / t.dur));

/** `ms` 시각의 문서 — 움직이는 노드만 출발 자리에서 목표 쪽으로. 목표 문서의 선(지운 변 포함)을 쓴다. */
export function frameAt(plan: MotionPlan, ms: number): CanvasDoc {
  if (ms >= plan.total) return plan.to;
  const at = new Map<string, number>();
  for (const t of plan.tweens) {
    const k = backOut(progressOf(t, ms));
    for (const id of t.ids) at.set(id, k);
  }
  return {
    ...plan.to,
    nodes: plan.to.nodes.map((n) => {
      const s = plan.start.get(n.id);
      const k = at.get(n.id);
      if (!s || k === undefined) return n;
      return { ...n, x: s.x + (n.x - s.x) * k, y: s.y + (n.y - s.y) * k };
    }),
  };
}

/** `ms` 시각에 떠 있는 노드 · 막 내려앉은 노드(내려앉은 뒤 `landMs` 동안). */
export function phaseAt(plan: MotionPlan, ms: number, landMs = 420): { flying: Set<string>; landed: Set<string> } {
  const flying = new Set<string>();
  const landed = new Set<string>();
  for (const t of plan.tweens) {
    const end = t.delay + t.dur;
    if (ms >= t.delay && ms < end) t.ids.forEach((id) => flying.add(id));
    else if (ms >= end && ms < end + landMs) t.ids.forEach((id) => landed.add(id));
  }
  return { flying, landed };
}

/** 보드 캔버스가 그리는 배치 연출 — 노드의 단계 · 갈 자리의 유령 틀 · 잠깐 빛나는 선. */
export type ArrangePhase = "think" | "lift" | "land";
export interface ArrangeFx {
  nodes: Map<string, ArrangePhase>;
  /** 갈 자리(캔버스 좌표). */
  ghosts: { x: number; y: number; w: number; h: number }[];
  /** 유령 틀이 사라지는 중. */
  ghostsOut: boolean;
  glow: Set<string>;
}

/** 선이 빛나는 시간(ms) — 끝에 내려앉은 노드가 생긴 때부터. 애니메이션은 `plan.total + GLOW_MS` 까지 그린다. */
export const GLOW_MS = 700;

/** 애니메이션의 한 순간에 그릴 연출 — 날아가는 것은 들리고, 막 내려앉은 것은 튀고, 그것에 이어진 선이 빛난다. */
export function fxAt(plan: MotionPlan, ms: number, ghosts: ArrangeFx["ghosts"]): ArrangeFx {
  const { flying, landed } = phaseAt(plan, ms);
  const nodes = new Map<string, ArrangePhase>();
  for (const id of flying) nodes.set(id, "lift");
  for (const id of landed) nodes.set(id, "land");
  const shining = new Set<string>();
  for (const t of plan.tweens) {
    const end = t.delay + t.dur;
    if (ms >= end && ms < end + GLOW_MS) t.ids.forEach((id) => shining.add(id));
  }
  const glow = new Set<string>();
  if (shining.size) for (const e of plan.to.edges) if (shining.has(e.fromNode) || shining.has(e.toNode)) glow.add(e.id);
  return { nodes, ghosts, ghostsOut: ms > plan.total * 0.6, glow };
}
