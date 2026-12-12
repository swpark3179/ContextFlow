/**
 * 요청 분석 창의 도형 애니메이션 — 기다리는 동안 "지금 무엇이 어디로 가는지" 를 그린다. 고른 방향마다 모양이 다르다.
 *
 * * `analyze` — **상태로 그린다**. 왼쪽 자료 도형(글=원 · 메일=봉투 · 폴더=탭 사각 · 파일=접힌 모서리 · 그림=산)이 차례로
 *   맥박치며 가운데 리포트 육각 시트로 날아가고, 시트 줄이 한 줄씩 찬다. DRM 으로 건너뛴 자료는 회색에 자물쇠, 실패는 빨간 "!".
 *   파일별 리포트는 가운데가 겹친 종이 묶음으로 바뀌어 자료가 하나씩 날아들 때마다 맨 위 장의 줄이 새로 그려진다.
 *   요청 분석은 시트 둘레를 도는 점선, 근거 찾기는 오른쪽 위키 점들이 시트로 끌려오는 것, 검토 쓰기는 시트 줄이 그려지는 것.
 * * `task` — 리포트 줄이 접혀 파란 띠 카드가 되고 카테고리 영역의 빈 칸에 내려앉아 한 번 빛난다(서브는 부모 아래 점선 카드).
 * * `place` — 대상 업무 카드(실제 제목)의 섹션 줄을 보라 띠가 훑고(자리 찾는 중), 적용하면 들어갈 자리가 벌어지며 블록이
 *   끼워지고 아래 진행 막대가 초록으로 늘어난다.
 * * `wiki` — 리포트 시트에서 노드가 갈라져 퍼지고 기존 노드와 선으로 이어진다.
 * * `memo` — 노란 메모의 줄이 줄어들며 접힌다.
 *
 * 움직임은 `global.css` 의 `cf-flow-*` 클래스가 맡는다. 원칙 하나 — **바탕 자리가 끝 상태**이고 애니메이션은 시작 상태에서
 * 그리로 온다. 그래서 동작 줄이기(애니메이션 없음)에서는 끝 그림이 그대로 보이고, 계속 도는 신호만 느린 깜빡임으로 남는다.
 * CSS 로 움직이는 요소에는 `transform` 속성을 주지 않는다(속성을 덮어쓴다) — 자리는 바깥 `<g>` 가 잡는다.
 */
import type { CSSProperties, ReactNode } from "react";
import type { Slot } from "../lib/review/collect";
import { AI, DANGER, GREEN, STATUS, TEXT } from "../lib/design";

/** 짧은 대기도 번쩍이지 않게 애니메이션을 보여 주는 최소 시간. */
export const FLOW_MIN_MS = 600;

/** `p` 가 끝나도 `ms` 가 지나기 전에는 돌려주지 않는다 — 애니메이션이 한 번은 읽히게. */
export async function atLeast<T>(p: Promise<T>, ms = FLOW_MIN_MS): Promise<T> {
  const [v] = await Promise.all([p, new Promise((r) => setTimeout(r, ms))]);
  return v;
}

/** 요청 분석의 단계 — 자료 읽기 · 파일별 리포트 · 긴 자료 줄이기 · **1차 상세 분석**(자료만) · 위키 질의 준비 · 근거 찾기 · **2차 위키 검토**. */
export type AnalyzeStage = "read" | "report" | "digest" | "detail" | "find" | "search" | "write";

export type FlowAnimProps = (
  | { kind: "analyze"; slots: Slot[]; at: number; stage: AnalyzeStage }
  | { kind: "task"; sub?: boolean; title?: string; zone?: string }
  | { kind: "place"; title: string; phase: "plan" | "apply" }
  | { kind: "wiki" }
  | { kind: "memo" }
) & { caption?: ReactNode };

const W = 320;
const H = 132;
const LINE = "#d9d4ca";
const EDGE = "#c9c3b8";
const PAPER = "#fff";
const YELLOW = { bd: "#d4b83c", bg: "#fcf8e1", line: "#e6d68a" };
const BLUE = STATUS["in-progress"];

const LABEL: Record<FlowAnimProps["kind"], string> = {
  analyze: "자료를 읽어 리포트로 모으는 중",
  task: "업무 카드를 만드는 중",
  place: "기존 업무에 넣을 자리를 찾는 중",
  wiki: "위키에 학습하는 중",
  memo: "메모로 줄이는 중",
};

/** 움직임 변수(`--dx` · `--dy` · 지연)를 붙인 style. */
const mv = (o: { dx?: number; dy?: number; delay?: number; dur?: number; origin?: string; box?: "fill-box" | "view-box" }): CSSProperties =>
  ({
    ...(o.dx !== undefined ? { "--dx": `${o.dx}px` } : {}),
    ...(o.dy !== undefined ? { "--dy": `${o.dy}px` } : {}),
    ...(o.delay ? { animationDelay: `${o.delay}s` } : {}),
    ...(o.dur ? { animationDuration: `${o.dur}s` } : {}),
    ...(o.origin ? { transformOrigin: o.origin } : {}),
    ...(o.box ? { transformBox: o.box } : {}),
  }) as CSSProperties;

export default function FlowAnim(props: FlowAnimProps) {
  return (
    <div
      role="img"
      aria-label={LABEL[props.kind]}
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 6,
        padding: "10px 12px 8px",
        border: "1px solid #f0ede7",
        borderRadius: 8,
        background: "#fcfbf9",
      }}
    >
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ maxWidth: 380, display: "block", overflow: "visible" }} aria-hidden>
        {props.kind === "analyze" && <Analyze slots={props.slots} at={props.at} stage={props.stage} />}
        {props.kind === "task" && <Task sub={!!props.sub} title={props.title ?? ""} zone={props.zone ?? ""} />}
        {props.kind === "place" && <Place title={props.title} phase={props.phase} />}
        {props.kind === "wiki" && <Wiki />}
        {props.kind === "memo" && <Memo />}
      </svg>
      {props.caption && <div style={{ fontSize: 11.5, color: TEXT.sub, textAlign: "center", minHeight: 16 }}>{props.caption}</div>}
    </div>
  );
}

// ── 공통 도형 ─────────────────────────────────────────────────────────

/** 자료 모양 — (0,0) 가운데, 약 16px. */
function Shape({ kind, stroke, fill }: { kind: Slot["kind"]; stroke: string; fill: string }) {
  const p = { stroke, fill, strokeWidth: 1.4, strokeLinejoin: "round" as const };
  switch (kind) {
    case "text":
      return (
        <g>
          <circle r={7.5} {...p} />
          <path d="M-3.5 -1.5h7M-3.5 1.8h4.5" stroke={stroke} strokeWidth={1.2} strokeLinecap="round" fill="none" />
        </g>
      );
    case "eml":
      return (
        <g>
          <rect x={-8.5} y={-6} width={17} height={12} rx={1.6} {...p} />
          <path d="M-8 -5.2 0 1 8 -5.2" fill="none" stroke={stroke} strokeWidth={1.3} strokeLinejoin="round" />
        </g>
      );
    case "folder":
      return <path d="M-8.5 -6.5h6l2 2.2h9v10.8h-17z" {...p} />;
    case "image":
      return (
        <g>
          <rect x={-8.5} y={-6.5} width={17} height={13} rx={1.6} {...p} />
          <path d="M-8 5.5 -2.5 -0.5 1 3 3.5 0.8 8 5.5" fill="none" stroke={stroke} strokeWidth={1.2} strokeLinejoin="round" />
          <circle cx={3.6} cy={-2.8} r={1.4} fill={stroke} />
        </g>
      );
    default:
      return (
        <g>
          <path d="M-6.5 -8.5h8.5l4.5 4.5v12.5h-13z" {...p} />
          <path d="M2 -8.5v4.5h4.5" fill="none" stroke={stroke} strokeWidth={1.2} strokeLinejoin="round" />
        </g>
      );
  }
}

function Lock({ color }: { color: string }) {
  return (
    <g>
      <path d="M-2.3 -1.5v-1.6a2.3 2.3 0 0 1 4.6 0v1.6" fill="none" stroke={color} strokeWidth={1.2} />
      <rect x={-3.6} y={-1.6} width={7.2} height={5.4} rx={1} fill={color} />
    </g>
  );
}

function Bang() {
  return (
    <g>
      <circle r={4.2} fill={DANGER.solid} />
      <path d="M0 -2.2v2.4" stroke="#fff" strokeWidth={1.3} strokeLinecap="round" />
      <circle cy={2} r={0.75} fill="#fff" />
    </g>
  );
}

const hexPoints = (cx: number, cy: number, r: number) =>
  Array.from({ length: 6 }, (_, i) => {
    const a = (Math.PI / 3) * i;
    return `${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`;
  }).join(" ");

/** 가운데 리포트 시트 — 육각형 안에 줄 다섯. */
const SHEET_LINES = [40, 44, 38, 42, 28];

function Sheet({ cx, cy, r, filled, mode }: { cx: number; cy: number; r: number; filled: number; mode: "idle" | "fill" | "write" }) {
  const gap = r * 0.21;
  return (
    <g>
      <polygon points={hexPoints(cx, cy, r)} fill={PAPER} stroke={mode === "write" ? AI.dot : EDGE} strokeWidth={1.5} strokeLinejoin="round" />
      {SHEET_LINES.map((w0, i) => {
        const w = (w0 / 44) * r * 1.05;
        const y = cy + (i - 2) * gap;
        const x1 = cx - (r * 1.05) / 2;
        const on = mode === "write" || i < filled;
        return (
          <g key={i}>
            <line x1={x1} y1={y} x2={x1 + w} y2={y} stroke={LINE} strokeWidth={2.2} strokeLinecap="round" />
            {on && (
              <line
                key={`${mode}-${i}`}
                className={mode === "write" ? "cf-flow-draw" : "cf-flow-fill"}
                pathLength={1}
                x1={x1}
                y1={y}
                x2={x1 + w}
                y2={y}
                stroke={AI.dot}
                strokeWidth={2.2}
                strokeLinecap="round"
                style={mv({ delay: mode === "write" ? i * 0.28 : 0, origin: `${x1}px ${y}px`, box: "view-box" })}
              />
            )}
          </g>
        );
      })}
    </g>
  );
}

function Caption({ x, y, children }: { x: number; y: number; children: string }) {
  return (
    <text x={x} y={y} textAnchor="middle" fontSize={9} fill={TEXT.hint} style={{ fontFamily: "inherit" }}>
      {children}
    </text>
  );
}

/** 긴 제목 줄이기 — SVG 글자는 넘쳐도 줄바꿈되지 않는다. */
const clip = (t: string, n: number) => ([...t].length > n ? [...t].slice(0, n - 1).join("") + "…" : t);

// ── analyze ──────────────────────────────────────────────────────────

const GRID = { cols: 3, rows: 4, x: 22, y: 20, dx: 27, dy: 25 };
const VISIBLE = GRID.cols * GRID.rows;
const HEX = { cx: 166, cy: 62, r: 36 };
const WIKI_NODES: [number, number][] = [
  [260, 34],
  [294, 26],
  [304, 62],
  [282, 92],
  [252, 72],
];
const WIKI_EDGES: [number, number][] = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 4],
  [4, 0],
  [0, 2],
];

const tone = (st: Slot["state"]) =>
  st === "ok"
    ? { stroke: GREEN, fill: "#e9f4ee" }
    : st === "skip"
      ? { stroke: TEXT.off, fill: "#f1efeb" }
      : st === "fail"
        ? { stroke: DANGER.solid, fill: DANGER.bg }
        : st === "run"
          ? { stroke: AI.dot, fill: AI.bg }
          : { stroke: EDGE, fill: PAPER };

function Analyze({ slots, at, stage }: { slots: Slot[]; at: number; stage: AnalyzeStage }) {
  // 칸이 12개를 넘으면 지금 칸이 보이도록 창을 민다.
  const start = slots.length <= VISIBLE ? 0 : Math.max(0, Math.min(slots.length - VISIBLE, (at < 0 ? slots.length : at) - VISIBLE + 3));
  const shown = slots.slice(start, start + VISIBLE);
  const hidden = slots.length - shown.length;
  const finished = slots.filter((s) => s.state !== "wait" && s.state !== "run").length;
  const reading = stage === "read" || stage === "digest" || stage === "report";
  const filled = reading ? Math.round((SHEET_LINES.length * finished) / Math.max(1, slots.length)) : SHEET_LINES.length;
  const pos = (i: number) => ({ x: GRID.x + (i % GRID.cols) * GRID.dx, y: GRID.y + Math.floor(i / GRID.cols) * GRID.dy });
  const cur = at >= start && at < start + VISIBLE ? pos(at - start) : null;
  const wikiOn = stage === "find" || stage === "search" || stage === "write";

  return (
    <g>
      {/* 자료 → 시트 안내선 */}
      <path d={`M100 ${HEX.cy} H${HEX.cx - HEX.r - 6}`} stroke={stage === "detail" ? AI.hi : LINE} strokeWidth={1.2} strokeDasharray="2 4" fill="none" />
      <path d={`M${HEX.cx + HEX.r + 6} ${HEX.cy} H244`} stroke={wikiOn ? AI.hi : LINE} strokeWidth={1.2} strokeDasharray="2 4" fill="none" />

      {/* 위키 — 오른쪽 작은 그래프 */}
      <g>
        {WIKI_EDGES.map(([a, b]) => (
          <line key={`${a}-${b}`} x1={WIKI_NODES[a][0]} y1={WIKI_NODES[a][1]} x2={WIKI_NODES[b][0]} y2={WIKI_NODES[b][1]} stroke={LINE} strokeWidth={1.1} />
        ))}
        {WIKI_NODES.map(([x, y], i) => (
          <g key={i} transform={`translate(${x} ${y})`}>
            <circle
              className={wikiOn ? "cf-flow-pulse" : undefined}
              r={i === 2 ? 6 : 4.5}
              fill={wikiOn ? AI.bg : PAPER}
              stroke={wikiOn ? AI.dot : EDGE}
              strokeWidth={1.3}
              style={mv({ delay: i * 0.18 })}
            />
          </g>
        ))}
      </g>

      {/* 근거 찾기 — 위키 점이 시트로 끌려온다 */}
      {stage === "search" &&
        WIKI_NODES.map(([x, y], i) => (
          <g key={`fly-${i}`} transform={`translate(${x} ${y})`}>
            <circle className="cf-flow-fly" r={3} fill={AI.dot} style={mv({ dx: HEX.cx - x, dy: HEX.cy - y, delay: i * 0.22, dur: 1.3 })} />
          </g>
        ))}

      {/* 요청 분석 — 시트 둘레를 도는 점선 */}
      {stage === "find" && (
        <circle
          className="cf-flow-orbit"
          cx={HEX.cx}
          cy={HEX.cy}
          r={HEX.r + 8}
          fill="none"
          stroke={AI.dot}
          strokeWidth={1.4}
          strokeDasharray="5 7"
          style={mv({ origin: `${HEX.cx}px ${HEX.cy}px`, box: "view-box" })}
        />
      )}

      {stage === "report" ? (
        <ReportStack cx={HEX.cx} cy={HEX.cy} at={at} />
      ) : (
        <Sheet key={stage === "write" ? "second" : "first"} cx={HEX.cx} cy={HEX.cy} r={HEX.r} filled={filled} mode={stage === "write" || stage === "detail" ? "write" : "fill"} />
      )}

      {/* 자료 칸 */}
      {shown.map((s, i) => {
        const { x, y } = pos(i);
        const t = tone(s.state);
        return (
          <g key={s.key} transform={`translate(${x} ${y})`}>
            <g key={s.state} className={s.state === "run" ? "cf-flow-pulse" : s.state === "wait" ? undefined : "cf-flow-pop"}>
              <Shape kind={s.kind} stroke={t.stroke} fill={t.fill} />
            </g>
            {s.state === "skip" && (
              <g transform="translate(7 6)">
                <g className="cf-flow-drop">
                  <Lock color={TEXT.sub} />
                </g>
              </g>
            )}
            {s.state === "fail" && (
              <g transform="translate(7 6)">
                <g className="cf-flow-drop">
                  <Bang />
                </g>
              </g>
            )}
            {s.state === "ok" && (
              <path d="M5 5.5l1.8 1.8 3.4-3.6" fill="none" stroke={GREEN} strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" />
            )}
          </g>
        );
      })}

      {/* 지금 칸 → 시트로 날아가는 사본 */}
      {reading && cur && shown[at - start] && (
        <g transform={`translate(${cur.x} ${cur.y})`}>
          <g key={`${at}-${stage}`} className="cf-flow-fly" style={mv({ dx: HEX.cx - cur.x, dy: HEX.cy - cur.y, dur: stage === "read" ? 1.1 : 1.6 })}>
            <Shape kind={shown[at - start].kind} stroke={AI.dot} fill={AI.bg} />
          </g>
        </g>
      )}

      {hidden > 0 && (
        <text x={GRID.x - 9} y={GRID.y + (GRID.rows - 1) * GRID.dy + 20} fontSize={8.5} fill={TEXT.sub}>
          {start > 0 ? `앞 ${start} · ` : ""}
          {slots.length - start - shown.length > 0 ? `뒤 +${slots.length - start - shown.length}` : ""}
        </text>
      )}

      <Caption x={GRID.x + GRID.dx} y={H - 2}>자료</Caption>
      <Caption x={HEX.cx} y={H - 2}>
        {stage === "write"
          ? "2차 위키 검토 쓰는 중"
          : stage === "detail"
            ? "1차 상세 분석 쓰는 중"
            : stage === "report"
              ? "파일별 리포트 쓰는 중"
              : "리포트"}
      </Caption>
      <Caption x={278} y={H - 2}>
        위키
      </Caption>
    </g>
  );
}

/** 파일별 리포트 — 겹친 종이 묶음. 맨 위 장의 줄은 지금 자료(`at`)가 바뀔 때마다 처음부터 다시 그려진다. */
const PAGE_LINES = [26, 30, 22, 28, 30, 18];
function ReportStack({ cx, cy, at }: { cx: number; cy: number; at: number }) {
  const w = 46;
  const h = 58;
  const x = cx - w / 2;
  const y = cy - h / 2;
  const fold = 9;
  const page = (dx: number, dy: number, fill: string, stroke: string) => (
    <path
      d={`M${x + dx} ${y + dy}h${w - fold}l${fold} ${fold}v${h - fold}h${-w}z`}
      fill={fill}
      stroke={stroke}
      strokeWidth={1.4}
      strokeLinejoin="round"
    />
  );
  return (
    <g>
      {page(8, 7, "#f6f4f0", EDGE)}
      {page(4, 3.5, "#fbfaf7", EDGE)}
      {page(0, 0, PAPER, AI.dot)}
      <path d={`M${x + w - fold} ${y}v${fold}h${fold}`} fill="none" stroke={AI.dot} strokeWidth={1.2} strokeLinejoin="round" />
      {PAGE_LINES.map((lw, i) => {
        const ly = y + 15 + i * 7;
        const lx = x + 7;
        return (
          <g key={i}>
            <line x1={lx} y1={ly} x2={lx + lw} y2={ly} stroke={LINE} strokeWidth={2} strokeLinecap="round" />
            <line
              key={`${at}-${i}`}
              className="cf-flow-draw"
              pathLength={1}
              x1={lx}
              y1={ly}
              x2={lx + lw}
              y2={ly}
              stroke={AI.dot}
              strokeWidth={2}
              strokeLinecap="round"
              style={mv({ delay: 0.5 + i * 0.22, origin: `${lx}px ${ly}px`, box: "view-box" })}
            />
          </g>
        );
      })}
    </g>
  );
}

// ── task ─────────────────────────────────────────────────────────────

function MiniCard({ x, y, w, sub, on }: { x: number; y: number; w: number; sub?: boolean; on?: boolean }) {
  return (
    <g>
      <rect
        x={x}
        y={y}
        width={w}
        height={22}
        rx={4}
        fill={PAPER}
        stroke={on ? BLUE.dot : EDGE}
        strokeWidth={on ? 1.4 : 1.1}
        strokeDasharray={sub ? "3 2.5" : undefined}
      />
      <rect x={x + 1} y={y + 1} width={3} height={20} rx={1.5} fill={BLUE.bd} />
      <line x1={x + 9} y1={y + 8} x2={x + w * 0.7} y2={y + 8} stroke={LINE} strokeWidth={2} strokeLinecap="round" />
      <line x1={x + 9} y1={y + 15} x2={x + w * 0.5} y2={y + 15} stroke={LINE} strokeWidth={1.6} strokeLinecap="round" />
    </g>
  );
}

function Task({ sub, title, zone }: { sub: boolean; title: string; zone: string }) {
  const sheet = { x: 22, y: 24, w: 62, h: 84 };
  const W1 = 62;
  // 빈 칸(새 카드가 앉을 곳)과 이미 있는 카드들.
  const slot = sub ? { x: 168, y: 56, w: W1 } : { x: 236, y: 88, w: W1 };
  const cards = sub
    ? [
        { x: 156, y: 30, on: true },
        { x: 236, y: 30 },
        { x: 236, y: 60 },
        { x: 156, y: 88 },
        { x: 236, y: 90 },
      ]
    : [
        { x: 156, y: 30 },
        { x: 236, y: 30 },
        { x: 156, y: 59 },
        { x: 236, y: 59 },
        { x: 156, y: 88 },
      ];
  const from = { x: sheet.x + sheet.w / 2 - slot.w / 2, y: sheet.y + sheet.h / 2 - 11 };
  return (
    <g>
      {/* 리포트 — 줄이 접힌다 */}
      <rect x={sheet.x} y={sheet.y} width={sheet.w} height={sheet.h} rx={5} fill={PAPER} stroke={EDGE} strokeWidth={1.3} />
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <line
          key={i}
          className="cf-flow-fold"
          x1={sheet.x + 9}
          y1={sheet.y + 14 + i * 11}
          x2={sheet.x + sheet.w - (i % 3 === 2 ? 22 : 10)}
          y2={sheet.y + 14 + i * 11}
          stroke={AI.hi}
          strokeWidth={2.2}
          strokeLinecap="round"
          style={mv({ origin: `${sheet.x + sheet.w / 2}px ${sheet.y + sheet.h / 2}px`, box: "view-box" })}
        />
      ))}
      <path
        className="cf-flow-draw"
        pathLength={1}
        d={`M${sheet.x + sheet.w + 6} ${sheet.y + sheet.h / 2} C 120 ${sheet.y + sheet.h / 2}, 130 ${slot.y + 11}, ${slot.x - 6} ${slot.y + 11}`}
        fill="none"
        stroke={BLUE.bd}
        strokeWidth={1.4}
        strokeDasharray="1"
        style={mv({ dur: 2.2 })}
      />

      {/* 카테고리 영역 */}
      <rect x={146} y={12} width={162} height={110} rx={7} fill="#f8f7f4" stroke="#ebe7df" strokeWidth={1.1} />
      <text x={154} y={23} fontSize={8.5} fill={TEXT.sub} fontWeight={600}>
        {clip(zone || "업무 보드", 18)}
      </text>
      {cards.map((c, i) => (
        <MiniCard key={i} x={c.x} y={c.y} w={W1} on={c.on} />
      ))}
      {sub && <path d={`M${162} ${52} v${15} h${5}`} fill="none" stroke={BLUE.bd} strokeWidth={1.2} />}
      <rect x={slot.x} y={slot.y} width={slot.w} height={22} rx={4} fill="none" stroke={EDGE} strokeWidth={1} strokeDasharray="3 3" />

      {/* 빛 */}
      <rect className="cf-flow-glow" x={slot.x - 3} y={slot.y - 3} width={slot.w + 6} height={28} rx={6} fill="none" stroke={BLUE.dot} strokeWidth={2} />

      {/* 새 카드 — 리포트에서 빈 칸으로 */}
      <g className="cf-flow-settle" style={mv({ dx: from.x - slot.x, dy: from.y - slot.y })}>
        <rect x={slot.x} y={slot.y} width={slot.w} height={22} rx={4} fill={PAPER} stroke={BLUE.dot} strokeWidth={1.4} strokeDasharray={sub ? "3 2.5" : undefined} />
        <rect x={slot.x + 1} y={slot.y + 1} width={3} height={20} rx={1.5} fill={BLUE.dot} />
        <text x={slot.x + 8} y={slot.y + 10} fontSize={7.5} fill={TEXT.ink} fontWeight={600}>
          {clip(title || "새 업무", 7)}
        </text>
        <line x1={slot.x + 8} y1={slot.y + 16} x2={slot.x + slot.w * 0.62} y2={slot.y + 16} stroke={BLUE.bd} strokeWidth={1.6} strokeLinecap="round" />
      </g>

      <Caption x={sheet.x + sheet.w / 2} y={H - 2}>
        리포트
      </Caption>
      <Caption x={227} y={H - 2}>
        {sub ? "서브업무 카드" : "업무 카드"}
      </Caption>
    </g>
  );
}

// ── place ────────────────────────────────────────────────────────────

/** 업무 카드 안의 줄 — 제목 줄(h)과 본문 줄. 세 번째 섹션 앞에 블록이 들어간다. */
const PLACE_ROWS: { y: number; w: number; h?: boolean }[] = [
  { y: 38, w: 70, h: true },
  { y: 46, w: 168 },
  { y: 53, w: 140 },
  { y: 63, w: 82, h: true },
  { y: 71, w: 172 },
  { y: 78, w: 120 },
  { y: 88, w: 64, h: true },
  { y: 96, w: 150 },
];
const INSERT_AT = 6;
const INSERT_H = 13;

function Place({ title, phase }: { title: string; phase: "plan" | "apply" }) {
  const card = { x: 86, y: 8, w: 222, h: 116 };
  const apply = phase === "apply";
  const insY = PLACE_ROWS[INSERT_AT].y - 6;
  return (
    <g>
      {/* 리포트 */}
      <rect x={12} y={36} width={50} height={62} rx={5} fill={PAPER} stroke={EDGE} strokeWidth={1.3} />
      {[0, 1, 2, 3].map((i) => (
        <line key={i} x1={20} y1={48 + i * 11} x2={i === 3 ? 42 : 54} y2={48 + i * 11} stroke={AI.hi} strokeWidth={2.2} strokeLinecap="round" />
      ))}
      <path d={`M66 67 C 74 67, 76 ${insY + 6}, ${card.x - 4} ${insY + 6}`} fill="none" stroke={apply ? GREEN : AI.hi} strokeWidth={1.3} strokeDasharray="2 3" />
      {apply && (
        <g transform="translate(37 67)">
          <circle className="cf-flow-fly" r={3} fill={AI.dot} style={mv({ dx: card.x + 14 - 37, dy: insY + 6 - 67, dur: 1.2 })} />
        </g>
      )}

      {/* 대상 업무 카드 */}
      <rect x={card.x} y={card.y} width={card.w} height={card.h} rx={7} fill={PAPER} stroke={BLUE.bd} strokeWidth={1.3} />
      <rect x={card.x + 1} y={card.y + 1} width={4} height={card.h - 2} rx={2} fill={BLUE.dot} />
      <text x={card.x + 14} y={card.y + 15} fontSize={10} fontWeight={600} fill={TEXT.ink}>
        {clip(title || "업무", 24)}
      </text>

      {/* 자리 찾는 중 — 보라 띠가 줄을 훑는다 */}
      {!apply && (
        <rect
          className="cf-flow-sweep"
          x={card.x + 10}
          y={PLACE_ROWS[0].y - 5}
          width={card.w - 18}
          height={10}
          rx={3}
          fill={AI.bg}
          stroke={AI.bd}
          strokeWidth={0.8}
          style={mv({ dy: PLACE_ROWS[PLACE_ROWS.length - 1].y - PLACE_ROWS[0].y })}
        />
      )}

      {PLACE_ROWS.map((r, i) => {
        const shift = apply && i >= INSERT_AT ? INSERT_H : 0;
        const line = (
          <line
            x1={card.x + 14}
            y1={r.y + shift}
            x2={card.x + 14 + r.w * (r.h ? 1 : 0.95)}
            y2={r.y + shift}
            stroke={r.h ? "#bdb6aa" : LINE}
            strokeWidth={r.h ? 2.6 : 2}
            strokeLinecap="round"
          />
        );
        return shift ? (
          <g key={i} className="cf-flow-part" style={mv({ dy: -shift })}>
            {line}
          </g>
        ) : (
          <g key={i}>{line}</g>
        );
      })}

      {/* 적용 — 벌어진 자리에 블록이 끼워진다 */}
      {apply && (
        <g className="cf-flow-grow-y" style={mv({ origin: `0px ${insY}px`, box: "view-box" })}>
          <rect x={card.x + 10} y={insY} width={card.w - 22} height={INSERT_H - 2} rx={3} fill="#e9f4ee" stroke="#c9e4d5" strokeWidth={1} />
          <line x1={card.x + 16} y1={insY + 5.5} x2={card.x + 150} y2={insY + 5.5} stroke={GREEN} strokeWidth={2} strokeLinecap="round" />
        </g>
      )}

      {/* 진행 막대 — 진행 기록 */}
      <rect x={card.x + 14} y={card.y + card.h - 9} width={card.w - 28} height={3.5} rx={1.75} fill="#efece6" />
      <rect
        className={apply ? "cf-flow-grow" : undefined}
        x={card.x + 14}
        y={card.y + card.h - 9}
        width={(card.w - 28) * (apply ? 0.72 : 0.42)}
        height={3.5}
        rx={1.75}
        fill={apply ? GREEN : BLUE.bd}
        style={mv({ origin: `${card.x + 14}px 0px`, box: "view-box" })}
      />

      <Caption x={37} y={H - 2}>
        리포트
      </Caption>
    </g>
  );
}

// ── wiki ─────────────────────────────────────────────────────────────

const OLD_NODES: [number, number][] = [
  [268, 20],
  [302, 50],
  [286, 86],
  [304, 114],
  [250, 108],
];
const NEW_NODES: [number, number][] = [
  [176, 28],
  [206, 62],
  [178, 100],
  [234, 40],
  [230, 84],
];
const LINKS: [number, number][] = [
  [3, 0],
  [3, 1],
  [4, 2],
  [4, 4],
  [1, 1],
  [2, 4],
  [0, 0],
];

function Wiki() {
  const c = { x: 92, y: 64, r: 30 };
  return (
    <g>
      {/* 기존 노드 */}
      {[
        [0, 1],
        [1, 2],
        [2, 3],
        [2, 4],
      ].map(([a, b]) => (
        <line key={`o${a}${b}`} x1={OLD_NODES[a][0]} y1={OLD_NODES[a][1]} x2={OLD_NODES[b][0]} y2={OLD_NODES[b][1]} stroke={LINE} strokeWidth={1.1} />
      ))}
      {OLD_NODES.map(([x, y], i) => (
        <circle key={`on${i}`} cx={x} cy={y} r={4.5} fill={PAPER} stroke={EDGE} strokeWidth={1.2} />
      ))}

      {/* 새 노드 ↔ 기존 노드 선 */}
      {LINKS.map(([n, o], i) => (
        <line
          key={`l${i}`}
          className="cf-flow-link"
          pathLength={1}
          x1={NEW_NODES[n][0]}
          y1={NEW_NODES[n][1]}
          x2={OLD_NODES[o][0]}
          y2={OLD_NODES[o][1]}
          stroke={AI.hi}
          strokeWidth={1.3}
          style={mv({ delay: 0.15 * i })}
        />
      ))}
      {[
        [0, 1],
        [1, 2],
        [1, 3],
        [1, 4],
      ].map(([a, b], i) => (
        <line
          key={`n${i}`}
          className="cf-flow-link"
          pathLength={1}
          x1={NEW_NODES[a][0]}
          y1={NEW_NODES[a][1]}
          x2={NEW_NODES[b][0]}
          y2={NEW_NODES[b][1]}
          stroke={AI.hi}
          strokeWidth={1.3}
          style={mv({ delay: 0.1 * i })}
        />
      ))}

      <Sheet cx={c.x} cy={c.y} r={c.r} filled={SHEET_LINES.length} mode="idle" />

      {/* 시트에서 갈라져 나온 새 노드 */}
      {NEW_NODES.map(([x, y], i) => (
        <g key={`nn${i}`} transform={`translate(${x} ${y})`}>
          <g className="cf-flow-burst" style={mv({ dx: c.x - x, dy: c.y - y, delay: i * 0.06 })}>
            <circle className="cf-flow-pulse" r={i === 1 ? 7 : 5.5} fill={AI.bg} stroke={AI.dot} strokeWidth={1.5} style={mv({ delay: 0.9 + i * 0.15 })} />
          </g>
        </g>
      ))}

      <Caption x={c.x} y={H - 2}>
        리포트
      </Caption>
      <Caption x={240} y={H - 2}>
        위키 페이지
      </Caption>
    </g>
  );
}

// ── memo ─────────────────────────────────────────────────────────────

function Memo() {
  const note = { x: 168, y: 18, w: 112, h: 96 };
  return (
    <g>
      {/* 리포트 — 긴 글 */}
      <rect x={22} y={14} width={78} height={104} rx={5} fill={PAPER} stroke={EDGE} strokeWidth={1.3} />
      {Array.from({ length: 8 }, (_, i) => (
        <line key={i} x1={30} y1={26 + i * 11} x2={i % 4 === 3 ? 66 : 92} y2={26 + i * 11} stroke={LINE} strokeWidth={2} strokeLinecap="round" />
      ))}
      <path className="cf-flow-draw" pathLength={1} d="M108 66 H158" stroke={YELLOW.bd} strokeWidth={1.4} strokeDasharray="1" fill="none" />

      {/* 메모 — 줄이 줄어든다 */}
      <rect x={note.x} y={note.y} width={note.w} height={note.h} rx={4} fill={YELLOW.bg} stroke={YELLOW.bd} strokeWidth={1.3} />
      <circle cx={note.x + note.w / 2} cy={note.y + 1} r={3.2} fill={YELLOW.bd} />
      {Array.from({ length: 6 }, (_, i) => {
        const y = note.y + 18 + i * 12;
        return (
          <line
            key={i}
            className={i < 3 ? "cf-flow-shrink" : "cf-flow-fade-out"}
            x1={note.x + 12}
            y1={y}
            x2={note.x + note.w - 12}
            y2={y}
            stroke={i < 3 ? YELLOW.bd : YELLOW.line}
            strokeWidth={2.2}
            strokeLinecap="round"
            style={mv({ delay: i * 0.12, origin: `${note.x + 12}px ${y}px`, box: "view-box" })}
          />
        );
      })}

      <Caption x={61} y={H - 2}>
        리포트
      </Caption>
      <Caption x={note.x + note.w / 2} y={H - 2}>
        메모
      </Caption>
    </g>
  );
}
