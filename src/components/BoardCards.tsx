/**
 * 업무 보드 카드의 내용 — 업무 카드 · 메모 · 체크리스트 · 그림 · 서브업무 · 인라인 템플릿 카드 · 그 밖의 노드 · 선 이름
 * 칸, 그리고 카드 위 테두리에 걸치는 작은 표(오늘의 한일 등록 · 예정일)와 완료 표시의 사선. 껍데기(자리 · 선택 ·
 * 크기 손잡이)와 조작은 `BoardCanvas.tsx` 가 든다.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as RME } from "react";
import type { TaskMeta } from "../lib/api";
import { TEXT_COLORS, textPx, textStyleOf, type CanvasNode, type CheckData, type CheckMode, type InlineData } from "../lib/board";
import { label as catLabel } from "../lib/category";
import { NOW, normalizeStatus, statusOf } from "../lib/design";
import { parsePattern } from "../lib/inline";
import { applyEdit, boldSegments, toggleBold } from "../lib/memoText";
import type { DayWork } from "../lib/worklog";

type Pt = { x: number; y: number };


export function TaskCard({
  t,
  onStatus,
  onCategory,
}: {
  t: TaskMeta;
  onStatus: (t: TaskMeta, at: DOMRect) => void;
  onCategory: (t: TaskMeta, at: DOMRect) => void;
}) {
  const st = statusOf(t.status);
  const live = normalizeStatus(t.status) === "in-progress";
  const marked = t.highlight && live;
  const chip = (e: RME, fn: (t: TaskMeta, at: DOMRect) => void) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    fn(t, e.currentTarget.getBoundingClientRect());
  };
  return (
    <div style={{ display: "flex", height: "100%" }}>
      <div style={{ flex: "0 0 4px", background: st.dot }} />
      <div style={{ flex: 1, minWidth: 0, padding: "8px 10px 7px", display: "flex", flexDirection: "column", gap: 5 }}>
        <div
          style={{
            fontSize: 13,
            fontWeight: 600,
            color: "#23211e",
            lineHeight: 1.35,
            display: "-webkit-box",
            WebkitLineClamp: 2,
            WebkitBoxOrient: "vertical",
            overflow: "hidden",
          }}
          title={t.title}
        >
          <span className={marked ? "cf-mark on" : undefined}>{t.title}</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 5, minWidth: 0 }}>
          <span
            role="button"
            title="진행 중 ↔ 보류"
            onMouseDown={(e) => chip(e, onStatus)}
            onDoubleClick={(e) => e.stopPropagation()}
            style={{
              flex: "0 0 auto",
              fontSize: 11,
              fontWeight: 600,
              borderRadius: 3,
              padding: "1px 6px",
              color: st.fg,
              background: st.bg,
              border: `1px solid ${st.bd}`,
              cursor: "pointer",
            }}
          >
            {st.label} ▾
          </span>
          <span
            role="button"
            title="카테고리 바꾸기"
            onMouseDown={(e) => chip(e, onCategory)}
            onDoubleClick={(e) => e.stopPropagation()}
            style={{
              minWidth: 0,
              fontSize: 11,
              color: t.category ? "#4e4a43" : "#8a857c",
              borderRadius: 3,
              padding: "1px 6px",
              background: "#f4f1ec",
              border: "1px solid #e6e2da",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
              cursor: "pointer",
            }}
          >
            {catLabel(t.category)}
          </span>
          <span
            style={{
              marginLeft: "auto",
              flex: "0 0 auto",
              fontFamily: "'Roboto Mono',monospace",
              fontSize: 10.5,
              color: "#a8a29a",
            }}
            title="최근 수정"
          >
            {t.updated.slice(5, 10)}
          </span>
        </div>
        {t.tagline && (
          <div
            style={{
              fontSize: 11.5,
              color: "#6a665e",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
            title={t.tagline}
          >
            {t.tagline}
          </div>
        )}
      </div>
    </div>
  );
}

/** 메모 전체의 글자 크기 · 색 · 굵게(`cfTextSize` · `cfTextColor` · `cfTextBold`) — 보기와 고치기가 같은 모양이다. */
export function noteFont(n: CanvasNode): CSSProperties {
  const st = textStyleOf(n);
  const px = textPx(st.size);
  return {
    fontSize: px,
    lineHeight: px >= 15 ? 1.45 : 1.6,
    color: st.color ? TEXT_COLORS[st.color].fg : "#3a3630",
    ...(st.bold ? { fontWeight: 600 } : {}),
  };
}

/**
 * 고치는 중인 메모 textarea 의 고른 부분을 굵게 감싸거나 푼다(`toggleBold`). `execCommand("insertText")` 로 바꿔
 * 웹뷰의 되돌리기(Ctrl+Z)가 그대로 듣게 하고, 그것이 안 먹으면 값을 바로 바꾼다.
 */
export function boldInTextarea(el: HTMLTextAreaElement) {
  const before = el.value;
  const ed = toggleBold(before, el.selectionStart, el.selectionEnd);
  const expected = applyEdit(before, ed);
  if (expected === before) {
    el.setSelectionRange(ed.start, ed.end);
    return;
  }
  el.focus();
  el.setSelectionRange(ed.from, ed.to);
  let ok = false;
  try {
    ok = document.execCommand("insertText", false, ed.insert);
  } catch {
    ok = false;
  }
  if (!ok || el.value !== expected) el.value = expected;
  el.setSelectionRange(ed.start, ed.end);
}

/** 고치는 중인 메모의 textarea(`NoteEditor`) — 글자 막대의 [B] 가 고른 부분에 적용할 곳을 찾는다. */
export function activeMemoEditor(): HTMLTextAreaElement | null {
  const el = document.activeElement;
  return el instanceof HTMLTextAreaElement && el.dataset.cfMemo === "1" ? el : null;
}

export function NoteBody({ n }: { n: CanvasNode }) {
  const font = noteFont(n);
  return (
    <div
      style={{
        padding: "9px 11px",
        ...font,
        color: n.text ? font.color : "#a8a29a",
        whiteSpace: "pre-wrap",
        wordBreak: "break-word",
        height: "100%",
        boxSizing: "border-box",
      }}
    >
      {n.text
        ? boldSegments(n.text).map(([s, b], i) =>
            b ? (
              <strong key={i} style={{ fontWeight: 700 }}>
                {s}
              </strong>
            ) : (
              s
            ),
          )
        : "더블클릭해서 적기"}
    </div>
  );
}

export function NoteEditor({ value, font, onDone }: { value: string; font?: CSSProperties; onDone: (v: string) => void }) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  return (
    <textarea
      ref={ref}
      data-cf-memo="1"
      defaultValue={value}
      placeholder="메모 · 주석 — Ctrl+B 굵게 · Esc 로 마침"
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onBlur={(e) => onDone(e.currentTarget.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") e.currentTarget.blur();
        // 키 자리(code)로 본다 — 한글 자판이면 e.key 가 "ㅠ" 일 수 있다.
        else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.code === "KeyB" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          boldInTextarea(e.currentTarget);
        }
      }}
      style={{
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        border: 0,
        outline: "none",
        resize: "none",
        background: "transparent",
        padding: "9px 11px",
        fontSize: 12.5,
        lineHeight: 1.6,
        color: "#3a3630",
        ...font,
        fontFamily: "inherit",
      }}
    />
  );
}

/** 앱이 만들지 않은 노드(Obsidian 에서 넣은 노트 · 링크 · 그림) — 무엇인지만 보인다. 자리는 그대로 지킨다. */
export function OtherBody({ n }: { n: CanvasNode }) {
  const what = n.type === "file" ? (n.file ?? "") : n.type === "link" ? (n.url ?? "") : n.type;
  const icon = n.type === "file" ? "📄" : n.type === "link" ? "🔗" : "◻";
  return (
    <div style={{ padding: "9px 11px", fontSize: 12, color: "#4e4a43", lineHeight: 1.5, wordBreak: "break-all" }}>
      <span aria-hidden style={{ marginRight: 5 }}>
        {icon}
      </span>
      {what.split("/").pop() || what}
      <div style={{ fontSize: 11, color: "#8a857c", marginTop: 3 }}>{what}</div>
    </div>
  );
}

export function InlineInput({ at, value, onDone }: { at: Pt; value: string; onDone: (v: string) => void }) {
  return (
    <input
      autoFocus
      defaultValue={value}
      placeholder="선 이름"
      onMouseDown={(e) => e.stopPropagation()}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => onDone(e.currentTarget.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        // 한글 조합 중 Enter 는 조합을 끝내는 키다 — 확정 전 글자로 마치지 않는다.
        if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur();
        if (e.key === "Escape") {
          e.currentTarget.value = value;
          e.currentTarget.blur();
        }
      }}
      style={{
        position: "absolute",
        left: at.x,
        top: at.y,
        transform: "translate(-50%,-50%)",
        width: 140,
        fontSize: 12,
        padding: "2px 6px",
        border: "1px solid #3a6fd8",
        borderRadius: 4,
        outline: "none",
        background: "#fff",
        zIndex: 5,
      }}
    />
  );
}

/** 서브업무 카드의 내용 — 업무 폴더 안의 md 파일 하나. `info` 가 없으면 아직 읽는 중이다. */
export function SubCard({
  title,
  parent,
  info,
}: {
  title: string;
  parent: string | undefined;
  info: { ok: boolean; preview: string } | undefined;
}) {
  const missing = info && !info.ok;
  return (
    <div style={{ display: "flex", height: "100%", opacity: missing ? 0.55 : 1 }}>
      <div style={{ flex: "0 0 3px", background: "#b9c7e6" }} />
      <div style={{ flex: 1, minWidth: 0, padding: "6px 9px", display: "flex", flexDirection: "column", gap: 3 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 5, minWidth: 0 }}>
          <span
            aria-hidden
            style={{
              flex: "0 0 auto",
              fontFamily: "'Roboto Mono',monospace",
              fontSize: 8.5,
              fontWeight: 600,
              borderRadius: 2,
              padding: "1px 3px",
              color: "#2f5cbb",
              background: "#eef3fd",
            }}
          >
            MD
          </span>
          <span
            title={title}
            style={{
              fontSize: 12.5,
              fontWeight: 600,
              color: "#23211e",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
              textDecoration: missing ? "line-through" : undefined,
            }}
          >
            {title}
          </span>
        </div>
        <div
          style={{
            fontSize: 11.5,
            lineHeight: 1.45,
            color: missing ? "#a83c3c" : "#6a665e",
            display: "-webkit-box",
            WebkitLineClamp: 2,
            WebkitBoxOrient: "vertical",
            overflow: "hidden",
            wordBreak: "break-word",
          }}
        >
          {missing ? "파일이 없습니다 — 우클릭으로 숨기기" : info ? info.preview || "(비어 있음)" : "읽는 중…"}
        </div>
        {parent && (
          <div
            title={`서브업무 — ${parent}`}
            style={{ marginTop: "auto", fontSize: 10.5, color: "#8a857c", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}
          >
            ↳ {parent}
          </div>
        )}
      </div>
    </div>
  );
}

/** `2026-12-07` → `12/07`. */
export const shortDay = (day: string | null) => (day ? day.slice(5).replace("-", "/") : "");

// ---- 오늘의 한일 등록 표시 · 예정일 -----------------------------------------------------

/**
 * 카드의 오늘의 한일 등록 상태 — 오늘 등록했다(`entry` = 그 줄) · 지난 날에 남긴 줄이 있다(가장 최근 날) · 남긴 적이
 * 없다 · 아직 확인 중. 보드는 저절로 기록하지 않는다 — 등록 · 제거는 우클릭으로.
 */
export type RegState =
  | { kind: "today"; entry: number; at: string; past: string | null; work: DayWork | null }
  | { kind: "past"; day: string }
  | { kind: "none" }
  | { kind: "loading" };

/** 표가 그려지는 상태 — 남긴 적이 없거나 확인 중이면 표를 두지 않는다. */
type ShownReg = Extract<RegState, { kind: "today" | "past" }>;

const REG_LOOK: Record<ShownReg["kind"], CSSProperties> = {
  today: { color: "#22764b", background: "#e3f4ea", border: "1px solid #b7e0c8", fontWeight: 600 },
  past: { color: "#56657a", background: "#eef1f5", border: "1px solid #d3dae4", fontWeight: 600 },
};

export function regText(r: ShownReg): string {
  return r.kind === "today" ? "✓ 오늘 한일" : `지난 한일 ${shortDay(r.day)}`;
}

export function regTitle(r: ShownReg): string {
  if (r.kind === "today")
    return `오늘의 한일에 등록됨 · ${r.at}${r.past ? ` — 지난 기록 ${shortDay(r.past)} 도 있다` : ""} · 우클릭 → 제거`;
  return `오늘은 등록하지 않았다 — 지난 기록 ${shortDay(r.day)} · 우클릭 → 오늘의 한일로 등록`;
}

/**
 * 카드 위 테두리 왼쪽에 걸치는 작은 표 — 오늘 한일 · 지난 한일만. 등록한 적이 없는 카드(대부분)에는 아무것도 두지
 * 않는다(카드마다 "미등록" 이 붙으면 시끄럽다). 확인 중에도 그리지 않는다.
 */
export function RegTab({ reg }: { reg: RegState }) {
  if (reg.kind !== "today" && reg.kind !== "past") return null;
  return (
    <span
      title={regTitle(reg)}
      style={{
        ...REG_LOOK[reg.kind],
        position: "absolute",
        left: 10,
        top: -8,
        height: 15,
        lineHeight: "13px",
        padding: "0 5px",
        borderRadius: 4,
        fontSize: 9.5,
        whiteSpace: "nowrap",
        boxSizing: "border-box",
        pointerEvents: "auto",
        userSelect: "none",
      }}
    >
      {regText(reg)}
    </span>
  );
}

/**
 * 카드 위 테두리 오른쪽에 걸치는 빨간 예정일 상자 — 고른 카드의 모서리 손잡이와 겹치지 않게 조금 안쪽. 완료 표시한
 * 카드(`done`)에서는 급해 보이지 않게 회색으로 가라앉힌다.
 */
export function DueBox({ due, done = false }: { due: string; done?: boolean }) {
  return (
    <span
      title={`예정일 — ${due}${done ? " · 완료 표시함" : ""} · 우클릭 → 예정일 고치기 · 지우기`}
      style={{
        position: "absolute",
        right: 14,
        top: -9,
        maxWidth: "62%",
        height: 17,
        lineHeight: "17px",
        padding: "0 6px",
        borderRadius: 4,
        background: done ? "#b5afa2" : "#d9452f",
        color: "#fff",
        fontSize: 10.5,
        fontWeight: 600,
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis",
        boxShadow: done ? undefined : "0 1px 3px rgba(150,40,20,.3)",
        boxSizing: "border-box",
        userSelect: "none",
      }}
    >
      {due}
    </span>
  );
}

/**
 * 지금 하는 업무의 고리 — 카드 바로 바깥을 청록 · 파랑 빛이 돈다(`global.css` `.cf-now-ring`). 카드 **앞에** 형제로 그려
 * 카드의 바탕이 가운데를 덮고 테두리 바깥 `w` 만 보인다(영역 위 · 앞선 카드 위에 그려진다 — z-index 를 쓰지 않는다).
 * 고리 굵기는 축소해도 보이게 `inv`(1/zoom)로 늘린다. 돌아가는 판은 카드 대각선 길이의 정사각이라 어느 각도에서도 모서리가
 * 비지 않는다. 눌리지 않는다.
 */
export function NowRing({ n, inv, dim }: { n: CanvasNode; inv: number; dim?: boolean }) {
  const w = Math.max(3, 3 * Math.min(inv, 3));
  const side = Math.ceil(Math.hypot(n.width + 2 * w, n.height + 2 * w)) + 4;
  return (
    <div
      aria-hidden
      className="cf-now-ring"
      style={
        {
          position: "absolute",
          left: n.x - w,
          top: n.y - w,
          width: n.width + 2 * w,
          height: n.height + 2 * w,
          borderRadius: 7 + w,
          pointerEvents: "none",
          opacity: dim ? 0.35 : 1,
          "--now-side": `${side}px`,
          "--now-glow": `${Math.round(6 * Math.min(inv, 2.5))}px`,
        } as CSSProperties
      }
    />
  );
}

/** 지금 하는 업무 카드의 아래 테두리 왼쪽 표 — 패널의 순번과 같다. */
export function NowTab({ order }: { order: number }) {
  return (
    <span
      title="지금 하는 업무 — 왼쪽 패널에 모여 있다 · 우클릭 → 지금 하는 업무에서 빼기"
      style={{
        position: "absolute",
        left: 10,
        bottom: -8,
        height: 15,
        lineHeight: "15px",
        padding: "0 6px 0 5px",
        display: "flex",
        alignItems: "center",
        gap: 3,
        borderRadius: 4,
        background: NOW.dot,
        color: "#fff",
        fontSize: 9.5,
        fontWeight: 600,
        whiteSpace: "nowrap",
        boxSizing: "border-box",
        boxShadow: "0 1px 3px rgba(18,107,122,.3)",
        userSelect: "none",
      }}
    >
      <span className="cf-now-beat" style={{ width: 5, height: 5, borderRadius: "50%", background: "#fff" }} />
      지금 {order}
    </span>
  );
}

/**
 * 완료 표시의 사선 — 카드 왼쪽 위 모서리에서 오른쪽 아래 모서리로 한 줄. 카드 크기를 따라 늘어나도 굵기는 그대로다.
 * 눌리지 않는다(아래의 배지 · 체크 단추가 그대로 눌린다).
 */
export function DoneSlash() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none", borderRadius: 6 }}
    >
      <line x1="0" y1="0" x2="100" y2="100" stroke="#9a948a" strokeWidth={1.6} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

// ---- 체크리스트 --------------------------------------------------------------------------

const ROW = 24;

/** 체크 단추 — 누르면 완료가 뒤집힌다. 누름이 카드 끌기 · 고르기로 번지지 않게 막는다. */
function CheckBox({ done, onToggle, label }: { done: boolean; onToggle?: () => void; label: string }) {
  return (
    <span
      role="checkbox"
      aria-checked={done}
      aria-label={label}
      title={onToggle ? (done ? "완료 취소" : "완료") : undefined}
      onMouseDown={(e) => {
        if (!onToggle || e.button !== 0) return;
        e.stopPropagation();
        e.preventDefault();
      }}
      onClick={(e) => {
        if (!onToggle) return;
        e.stopPropagation();
        onToggle();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      style={{
        flex: "0 0 auto",
        width: 15,
        height: 15,
        borderRadius: 3,
        boxSizing: "border-box",
        border: `1.5px solid ${done ? "#2f8a5b" : "#b5afa2"}`,
        background: done ? "#2f8a5b" : "#fff",
        color: "#fff",
        fontSize: 11,
        lineHeight: "12px",
        textAlign: "center",
        cursor: onToggle ? "pointer" : "default",
      }}
    >
      {done ? "✓" : ""}
    </span>
  );
}

/** 체크리스트 카드 — 항목마다 체크 단추. 여러 건이면 머리에 제목과 진행(2/5), 다 들어가지 않으면 +N. */
export function ChecklistBody({ n, data, onToggle }: { n: CanvasNode; data: CheckData; onToggle: (i: number) => void }) {
  const many = data.mode === "many";
  const done = data.items.filter((i) => i.done).length;
  // `checkHeight` 와 같은 셈 — 머리(제목 · 진행)와 여백을 뺀 자리에 든 줄 수(반올림 몇 px 은 봐준다).
  const room = Math.max(1, Math.floor((n.height - (many ? 46 : 14) + 4) / ROW));
  const shown = data.items.length > room ? data.items.slice(0, room - 1) : data.items;
  const rest = data.items.length - shown.length;
  return (
    <div style={{ display: "flex", height: "100%" }}>
      <div style={{ flex: "0 0 4px", background: done && done === data.items.length && data.items.length ? "#5fbf8d" : "#9fc9b0" }} />
      <div style={{ flex: 1, minWidth: 0, padding: many ? "6px 10px" : "0 10px", display: "flex", flexDirection: "column", justifyContent: many ? "flex-start" : "center" }}>
        {many && (
          <div style={{ display: "flex", alignItems: "center", gap: 6, minHeight: 24, marginBottom: 2 }}>
            <span
              title={data.title || "체크리스트"}
              style={{
                flex: 1,
                minWidth: 0,
                fontSize: 12.5,
                fontWeight: 600,
                color: data.title ? "#23211e" : "#8a857c",
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              ☑ {data.title || "체크리스트"}
            </span>
            <span style={{ flex: "0 0 auto", fontFamily: "'Roboto Mono',monospace", fontSize: 10.5, color: "#6a665e" }}>
              {done}/{data.items.length}
            </span>
          </div>
        )}
        {!data.items.length && <div style={{ fontSize: 12, color: "#a8a29a" }}>더블클릭해서 항목 적기</div>}
        {shown.map((it, i) => (
          <div key={i} style={{ display: "flex", alignItems: "center", gap: 7, minHeight: ROW }}>
            <CheckBox done={it.done} onToggle={() => onToggle(i)} label={it.text} />
            <span
              title={it.text}
              style={{
                flex: 1,
                minWidth: 0,
                fontSize: 12.5,
                color: it.done ? "#a8a29a" : "#3a3630",
                textDecoration: it.done ? "line-through" : undefined,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {it.text}
            </span>
          </div>
        ))}
        {rest > 0 && <div style={{ fontSize: 11, color: "#8a857c", paddingLeft: 22 }}>+{rest}</div>}
      </div>
    </div>
  );
}

/**
 * 체크리스트 고치기 — 항목마다 입력 칸. 여러 건은 Enter 로 아래에 새 칸(곧바로 이어 적는다), 빈 칸에서 Backspace 는 그
 * 칸을 지우고 위로, ↑↓ 는 칸 사이. 한 건은 Enter 로 마친다. Esc 나 바깥을 누르면 마친다(빈 항목은 걷는다).
 */
export function ChecklistEditor({ data, onDone }: { data: CheckData; onDone: (d: CheckData) => void }) {
  const many = data.mode === "many";
  const [title, setTitle] = useState(data.title);
  const [items, setItems] = useState(() => (data.items.length ? data.items : [{ text: "", done: false }]).map((i) => ({ ...i })));
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const focusAt = useRef<number | null>(data.items.length ? null : 0);
  const finished = useRef(false);
  const box = useRef<HTMLDivElement | null>(null);
  const latest = useRef({ title, items });
  latest.current = { title, items };

  useEffect(() => {
    if (focusAt.current === null) {
      // 처음 열 때 — 빈 칸이 있으면 그것, 아니면 마지막 항목 끝.
      const last = refs.current[items.length - 1];
      last?.focus();
      last?.setSelectionRange(last.value.length, last.value.length);
      return;
    }
    const el = refs.current[focusAt.current];
    focusAt.current = null;
    el?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items.length]);

  const finish = () => {
    if (finished.current) return;
    finished.current = true;
    const cur = latest.current;
    onDone({ mode: data.mode, title: many ? cur.title.trim() : "", items: cur.items.filter((i) => i.text.trim()) });
  };
  const setText = (i: number, text: string) => setItems((list) => list.map((it, k) => (k === i ? { ...it, text } : it)));
  const go = (i: number) => {
    const el = refs.current[Math.max(0, Math.min(items.length - 1, i))];
    el?.focus();
  };

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>, i: number) => {
    e.stopPropagation();
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      finish();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (!many) {
        finish();
        return;
      }
      focusAt.current = i + 1;
      setItems((list) => [...list.slice(0, i + 1), { text: "", done: false }, ...list.slice(i + 1)]);
      return;
    }
    if (!many) return;
    if (e.key === "Backspace" && !e.currentTarget.value && items.length > 1) {
      e.preventDefault();
      focusAt.current = Math.max(0, i - 1);
      setItems((list) => list.filter((_, k) => k !== i));
      return;
    }
    if (e.key === "ArrowUp" && i > 0) {
      e.preventDefault();
      go(i - 1);
    }
    if (e.key === "ArrowDown" && i < items.length - 1) {
      e.preventDefault();
      go(i + 1);
    }
  };

  const field: CSSProperties = {
    flex: 1,
    minWidth: 0,
    border: 0,
    borderBottom: "1px solid #e6e2da",
    outline: "none",
    background: "transparent",
    fontSize: 12.5,
    padding: "2px 0",
    color: "#3a3630",
    fontFamily: "inherit",
  };
  return (
    <div
      ref={box}
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onBlur={(e) => {
        // 칸 사이로 옮기는 것은 마치는 것이 아니다.
        if (!box.current?.contains(e.relatedTarget as Node | null)) finish();
      }}
      style={{ height: "100%", overflowY: "auto", padding: "6px 10px", boxSizing: "border-box", background: "#fff" }}
    >
      {many && (
        <input
          value={title}
          placeholder="제목(선택)"
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape") finish();
            if (e.key === "Enter" || e.key === "ArrowDown") {
              e.preventDefault();
              go(0);
            }
          }}
          style={{ ...field, width: "100%", fontWeight: 600, marginBottom: 4 }}
        />
      )}
      {items.map((it, i) => (
        <div key={i} style={{ display: "flex", alignItems: "center", gap: 7, minHeight: ROW }}>
          <CheckBox done={it.done} label={it.text || "새 항목"} />
          <input
            ref={(el) => {
              refs.current[i] = el;
            }}
            value={it.text}
            placeholder={many ? (i === items.length - 1 ? "항목 — Enter 로 다음 항목" : "항목") : "할 일 — Enter 로 마침"}
            onChange={(e) => setText(i, e.target.value)}
            onKeyDown={(e) => onKey(e, i)}
            style={field}
          />
        </div>
      ))}
      <div style={{ fontSize: 10.5, color: "#a8a29a", marginTop: 4 }}>
        {many ? "Enter = 다음 항목 · Esc = 마침" : "Enter · Esc = 마침"}
      </div>
    </div>
  );
}

/** 체크리스트 모드 이름. */
export const CHECK_NAME: Record<CheckMode, string> = { one: "한 건", many: "여러 건" };

// ---- 그림 ----------------------------------------------------------------------------

/** 그림 카드 — 비율과 상관없이 카드 크기대로 늘어난다(`object-fit: fill`). 파일이 없으면 "그림 없음". */
export function ImageBody({ src, file }: { src: string; file: string }) {
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [src]);
  if (bad)
    return (
      <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", flexDirection: "column", gap: 3, background: "#f6f4f0", color: "#8a857c", fontSize: 11.5, padding: 8, boxSizing: "border-box", textAlign: "center" }}>
        <span>그림 없음</span>
        <span style={{ fontSize: 10.5, wordBreak: "break-all" }}>{file}</span>
      </div>
    );
  return (
    <img
      src={src}
      alt={file.split("/").pop() ?? file}
      draggable={false}
      onError={() => setBad(true)}
      style={{ display: "block", width: "100%", height: "100%", objectFit: "fill", pointerEvents: "none", userSelect: "none" }}
    />
  );
}

/**
 * 인라인 템플릿 카드 — ⚡ 템플릿 이름 · 기록 상태, 칸 값을 채운 문장(빈 칸은 흐린 `{칸}`), 상세 내용 한 줄. 템플릿이
 * 없어졌으면 "없는 템플릿" 으로 흐리게.
 */
export function InlineCard({
  tpl,
  data,
}: {
  tpl: { name: string; pattern: string } | undefined;
  data: InlineData;
}) {
  const parts = useMemo(() => (tpl ? parsePattern(tpl.pattern).parts : []), [tpl]);
  const filled = !!tpl && parsePattern(tpl.pattern).fields.every((f) => (data.vals[f.name] ?? "").trim());
  return (
    <div style={{ display: "flex", height: "100%", opacity: tpl ? 1 : 0.55 }}>
      <div style={{ flex: "0 0 4px", background: "#7d9ee0" }} />
      <div style={{ flex: 1, minWidth: 0, padding: "7px 10px", display: "flex", flexDirection: "column", gap: 4 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 5, minWidth: 0 }}>
          <span aria-hidden style={{ flex: "0 0 auto", fontSize: 11, color: "#2f5cbb" }}>
            ⚡
          </span>
          <span
            title={tpl?.name}
            style={{
              flex: 1,
              minWidth: 0,
              fontSize: 12,
              fontWeight: 600,
              color: "#2f5cbb",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {tpl?.name ?? "없는 템플릿"}
          </span>
        </div>
        <div
          style={{
            fontSize: 12.5,
            lineHeight: 1.5,
            color: "#3a3630",
            display: "-webkit-box",
            WebkitLineClamp: 2,
            WebkitBoxOrient: "vertical",
            overflow: "hidden",
            wordBreak: "break-word",
          }}
        >
          {tpl
            ? parts.map((part, i) => {
                if (part.kind === "text") return <span key={i}>{part.text}</span>;
                const v = (data.vals[part.field.name] ?? "").trim();
                return v ? (
                  <b key={i} style={{ fontWeight: 600, color: "#23211e" }}>
                    {v}
                  </b>
                ) : (
                  <span key={i} style={{ color: "#b5afa2" }}>{`{${part.field.name}}`}</span>
                );
              })
            : "템플릿이 지워져 상세 입력을 할 수 없습니다"}
        </div>
        <div
          style={{
            marginTop: "auto",
            fontSize: 11,
            color: data.note.trim() ? "#6a665e" : "#a8a29a",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {data.note.trim() ? data.note.trim().split(/\r?\n/)[0] : filled ? "" : "우클릭 → 상세 입력"}
        </div>
      </div>
    </div>
  );
}
