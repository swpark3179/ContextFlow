/**
 * 업무 보드 [AI 로 배치] 의 **선 꼬임 평가** — 후보 배치마다 화살표가 얼마나 엇갈리고 카드를 관통하는지 센다(순수 함수,
 * 테스트 `boardScore.test.ts`).
 *
 * 화면의 선은 두 노드의 변을 잇는 베지에(`edgePath`)지만, 평가는 같은 두 끝(`autoSides` · `sidePoint`)을 잇는 **선분**으로
 * 근사한다. 곡선은 끝에서 변 방향으로 조금 휠 뿐이라 교차 · 관통 여부는 거의 같고, 계산이 가볍다(후보 수십 개 × 선 수백 개).
 */
import { autoSides, sidePoint, type Rect, type Side } from "./board";

export interface Pt {
  x: number;
  y: number;
}

/** 선 하나 — 두 끝 점과 끝 노드 id(같은 노드를 공유하는 선끼리는 엇갈림으로 세지 않는다). */
export interface Seg {
  a: Pt;
  b: Pt;
  from: string;
  to: string;
}

/** 두 사각형을 잇는 선분 — 변이 정해져 있으면 그 변, 아니면 가운데를 잇는 방향의 변. */
export function segOf(from: string, a: Rect, to: string, b: Rect, fromSide?: Side, toSide?: Side): Seg {
  const [fs, ts] = autoSides(a, b);
  return { a: sidePoint(a, fromSide ?? fs), b: sidePoint(b, toSide ?? ts), from, to };
}

const orient = (p: Pt, q: Pt, r: Pt) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);

/** 두 선분이 서로 가로지르는가 — 끝이 닿기만 하거나 한 줄 위에 겹친 것은 아니다. */
export function segsCross(s: Seg, t: Seg): boolean {
  const o1 = orient(s.a, s.b, t.a);
  const o2 = orient(s.a, s.b, t.b);
  const o3 = orient(t.a, t.b, s.a);
  const o4 = orient(t.a, t.b, s.b);
  return o1 * o2 < 0 && o3 * o4 < 0;
}

const shares = (s: Seg, t: Seg) => s.from === t.from || s.from === t.to || s.to === t.from || s.to === t.to;

/** 엇갈림 수 — 움직이는 선끼리, 움직이는 선과 정지한 선 사이(정지한 선끼리는 배치와 무관해 세지 않는다). */
export function crossings(moving: Seg[], fixed: Seg[] = []): number {
  let n = 0;
  for (let i = 0; i < moving.length; i++) {
    const s = moving[i]!;
    for (let j = i + 1; j < moving.length; j++) if (!shares(s, moving[j]!) && segsCross(s, moving[j]!)) n++;
    for (const t of fixed) if (!shares(s, t) && segsCross(s, t)) n++;
  }
  return n;
}

/** 선분이 사각형 안쪽을 지나는가(Liang–Barsky) — 테두리를 스치는 것은 빼려고 `inset` 만큼 줄여 본다. */
export function segHitsRect(s: Seg, r: Rect, inset = 3): boolean {
  const x0 = r.x + inset;
  const y0 = r.y + inset;
  const x1 = r.x + r.w - inset;
  const y1 = r.y + r.h - inset;
  if (x1 <= x0 || y1 <= y0) return false;
  const dx = s.b.x - s.a.x;
  const dy = s.b.y - s.a.y;
  let t0 = 0;
  let t1 = 1;
  const clip = (p: number, q: number) => {
    if (p === 0) return q >= 0;
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };
  return clip(-dx, s.a.x - x0) && clip(dx, x1 - s.a.x) && clip(-dy, s.a.y - y0) && clip(dy, y1 - s.a.y) && t0 < t1;
}

/** 선이 끝 노드가 아닌 카드를 관통하는 수. */
export function edgeHits(segs: Seg[], rects: { id: string; r: Rect }[]): number {
  let n = 0;
  for (const s of segs) for (const { id, r } of rects) if (id !== s.from && id !== s.to && segHitsRect(s, r)) n++;
  return n;
}

export const segLength = (s: Seg) => Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);

/** 선분의 바깥 사각형. */
export function segBox(s: Seg): Rect {
  const x = Math.min(s.a.x, s.b.x);
  const y = Math.min(s.a.y, s.b.y);
  return { x, y, w: Math.abs(s.b.x - s.a.x), h: Math.abs(s.b.y - s.a.y) };
}

/**
 * 후보 배치의 점수 재료 — 작을수록 좋다. 우선순위는 **꼬임 없음 > 영역 안에 담김 > 고르지 않은 것을 덜 밂 > 짧은 선**.
 *
 * * `cross` 엇갈림 수 · `hit` 카드 관통 수
 * * `overflow` 영역(보드 바닥이면 고른 범위) 밖으로 넘친 넓이 ÷ 카드 한 장 넓이
 * * `displaced` 밀려날 같은 영역의 고르지 않은 것 수 · `outer` 영역이 커지며 밀려날 바깥 이웃 수
 * * `turn` AI 가 고른 흐름 방향과 다르면 1 · `length` 선 길이 합 ÷ 카드 대각선
 */
export interface ScoreParts {
  cross: number;
  hit: number;
  overflow: number;
  displaced: number;
  outer: number;
  turn: number;
  length: number;
}

export const WEIGHTS: ScoreParts = { cross: 10, hit: 6, overflow: 1, displaced: 2, outer: 2, turn: 3, length: 0.1 };

export function totalScore(p: ScoreParts): number {
  return (Object.keys(WEIGHTS) as (keyof ScoreParts)[]).reduce((n, k) => n + WEIGHTS[k] * p[k], 0);
}
