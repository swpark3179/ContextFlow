/**
 * 업무 보드 카드의 내용 — 업무 카드 · 메모 · 서브업무 · 인라인 템플릿 카드 · 그 밖의 노드 · 선 이름 칸. 껍데기(자리 ·
 * 선택 · 크기 손잡이)와 조작은 `BoardCanvas.tsx` 가 든다.
 */
import { useEffect, useMemo, useRef, type MouseEvent as RME } from "react";
import type { TaskMeta } from "../lib/api";
import type { CanvasNode, InlineData } from "../lib/board";
import { label as catLabel } from "../lib/category";
import { normalizeStatus, statusOf } from "../lib/design";
import { parsePattern } from "../lib/inline";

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

export function NoteBody({ n }: { n: CanvasNode }) {
  return (
    <div
      style={{
        padding: "9px 11px",
        fontSize: 12.5,
        lineHeight: 1.6,
        color: n.text ? "#3a3630" : "#a8a29a",
        whiteSpace: "pre-wrap",
        wordBreak: "break-word",
        height: "100%",
        boxSizing: "border-box",
      }}
    >
      {n.text || "더블클릭해서 적기"}
    </div>
  );
}

export function NoteEditor({ value, onDone }: { value: string; onDone: (v: string) => void }) {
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
      defaultValue={value}
      placeholder="메모 · 주석 — Esc 로 마침"
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onBlur={(e) => onDone(e.currentTarget.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") e.currentTarget.blur();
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

/**
 * 인라인 카드의 기록 상태 — 아직 남기지 않았다(`draft`) · 확인 중 · 오늘의 한일에 있다 · 남겼는데 그 줄이 지워졌다(`gone`,
 * 다음 상세 입력이 새로 남긴다).
 */
export type InlineState = "draft" | "loading" | "ok" | "gone";

export const INLINE_CHIP: Record<InlineState, { text: string; fg: string; bg: string }> = {
  draft: { text: "기록 전", fg: "#6a665e", bg: "#f0ede7" },
  loading: { text: "확인 중…", fg: "#8a857c", bg: "#f4f1ec" },
  ok: { text: "기록됨", fg: "#2f7d55", bg: "#e6f4ec" },
  gone: { text: "기록 없음", fg: "#8f5d17", bg: "#fbf3e6" },
};

/** `2026-12-07` → `12/07`. */
export const shortDay = (day: string | null) => (day ? day.slice(5).replace("-", "/") : "");

/**
 * 인라인 템플릿 카드 — ⚡ 템플릿 이름 · 기록 상태, 칸 값을 채운 문장(빈 칸은 흐린 `{칸}`), 상세 내용 한 줄. 템플릿이
 * 없어졌으면 "없는 템플릿" 으로 흐리게.
 */
export function InlineCard({
  tpl,
  data,
  state,
}: {
  tpl: { name: string; pattern: string } | undefined;
  data: InlineData;
  state: InlineState;
}) {
  const parts = useMemo(() => (tpl ? parsePattern(tpl.pattern).parts : []), [tpl]);
  const chip = INLINE_CHIP[state];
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
          <span
            style={{
              flex: "0 0 auto",
              fontSize: 10.5,
              fontWeight: 600,
              borderRadius: 3,
              padding: "1px 5px",
              color: chip.fg,
              background: chip.bg,
            }}
          >
            {chip.text}
            {state === "ok" && data.day ? ` ${shortDay(data.day)}` : ""}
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
          {data.note.trim() ? data.note.trim().split(/\r?\n/)[0] : state === "draft" ? "우클릭 → 상세 입력" : ""}
        </div>
      </div>
    </div>
  );
}
