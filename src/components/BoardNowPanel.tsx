/**
 * 업무 보드의 **지금 하는 업무** 패널 — 캔버스 왼쪽에 붙는 접이식 열(`cfNow`, `lib/board.ts`).
 *
 * 진행 중인 업무가 많을 때 지금 손대는 2~3장만 따로 모아 본다. 캔버스에서는 그 카드 둘레를 고리가 돈다(`NowRing`).
 *
 * * 행을 누르면 그 카드를 고르고 화면 가운데로 옮긴다. 더블클릭은 업무(서브업무면 그 노트)를 연다. 캔버스에서 고른 카드는
 *   여기서도 칠해진다.
 * * 넣기 — 카드 우클릭 → [지금 하는 업무로], 또는 여기의 [+ 고르기](보드에 오른 진행 중 업무). `NOW_MAX` 장까지.
 * * 접으면 좁은 띠 — 순번 점만 남고 눌러도 고른다. 펼침 상태는 이 PC 에 남는다(`localStorage`).
 */
import { useMemo, useState } from "react";
import type { TaskMeta } from "../lib/api";
import { NOW_MAX } from "../lib/board";
import { label as catLabel } from "../lib/category";
import { NOW, TEXT, statusOf } from "../lib/design";
import { Box, Input, Popover } from "../lib/ui";

export interface NowItem {
  /** 노드 id. */
  id: string;
  task: TaskMeta;
  /** 서브업무 카드면 그 노트 제목. */
  sub?: string;
}

const OPEN_KEY = "cf.board.nowOpen";

/** 펼침 상태 — 처음에는 펼친다. */
export function useNowOpen(): [boolean, (v: boolean) => void] {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(OPEN_KEY) !== "0";
    } catch {
      return true;
    }
  });
  const set = (v: boolean) => {
    setOpen(v);
    try {
      localStorage.setItem(OPEN_KEY, v ? "1" : "0");
    } catch {
      // 저장하지 못해도 이번 세션에서는 그대로 쓴다.
    }
  };
  return [open, set];
}

export const NOW_PANEL_W = 248;
export const NOW_STRIP_W = 30;

export default function BoardNowPanel({
  items,
  selected,
  open,
  setOpen,
  candidates,
  broken,
  onPick,
  onOpen,
  onRemove,
  onAdd,
}: {
  items: NowItem[];
  selected: Set<string>;
  open: boolean;
  setOpen: (v: boolean) => void;
  /** [+ 고르기] 에 보일 업무 — 보드에 오른 진행 중 업무 중 아직 고르지 않은 것. */
  candidates: TaskMeta[];
  broken: boolean;
  onPick: (id: string) => void;
  onOpen: (id: string) => void;
  onRemove: (id: string) => void;
  onAdd: (t: TaskMeta) => void;
}) {
  const [adding, setAdding] = useState<{ x: number; y: number } | null>(null);
  const [q, setQ] = useState("");
  const full = items.length >= NOW_MAX;
  const list = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return candidates
      .filter((t) => {
        const hay = `${t.title} ${t.category ?? ""} ${t.tags.join(" ")}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      })
      .slice(0, 30);
  }, [candidates, q]);

  if (!open) {
    return (
      <div
        role="complementary"
        aria-label="지금 하는 업무 (접힘)"
        onMouseDown={(e) => e.stopPropagation()}
        style={{
          flex: `0 0 ${NOW_STRIP_W}px`,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 8,
          padding: "8px 0",
          borderRight: "1px solid #e6e2da",
          background: "#faf9f6",
        }}
      >
        <Box
          role="button"
          tabIndex={0}
          className="cf-focus"
          title="지금 하는 업무 패널 펼치기"
          aria-label="지금 하는 업무 패널 펼치기"
          onClick={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setOpen(true);
            }
          }}
          style={{ width: 22, height: 22, display: "flex", alignItems: "center", justifyContent: "center", borderRadius: 4, fontSize: 13, color: TEXT.sub, cursor: "pointer" }}
          hover={{ background: "#f0ede7" }}
        >
          »
        </Box>
        <div
          onClick={() => setOpen(true)}
          style={{
            writingMode: "vertical-rl",
            fontSize: 11.5,
            fontWeight: 600,
            color: items.length ? NOW.ink : TEXT.hint,
            letterSpacing: 1,
            cursor: "pointer",
            userSelect: "none",
          }}
        >
          지금 하는 업무 {items.length}
        </div>
        {items.map((it, i) => (
          <Box
            key={it.id}
            role="button"
            tabIndex={0}
            className="cf-focus"
            title={`${i + 1}. ${it.sub ? `${it.task.title} › ${it.sub}` : it.task.title} — 눌러서 보드에서 고르기`}
            aria-label={`지금 하는 업무 ${i + 1}: ${it.sub ?? it.task.title}`}
            onClick={() => onPick(it.id)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onPick(it.id);
              }
            }}
            style={{
              width: 20,
              height: 20,
              borderRadius: "50%",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 10.5,
              fontWeight: 700,
              color: "#fff",
              background: NOW.dot,
              boxShadow: selected.has(it.id) ? `0 0 0 2px #fff, 0 0 0 3.5px #3a6fd8` : undefined,
              cursor: "pointer",
            }}
          >
            {i + 1}
          </Box>
        ))}
      </div>
    );
  }

  return (
    <div
      role="complementary"
      aria-label="지금 하는 업무"
      onMouseDown={(e) => e.stopPropagation()}
      style={{
        flex: `0 0 ${NOW_PANEL_W}px`,
        minHeight: 0,
        display: "flex",
        flexDirection: "column",
        borderRight: "1px solid #e6e2da",
        background: "#faf9f6",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 7, padding: "9px 8px 8px 12px", borderBottom: "1px solid #eeebe4" }}>
        <span className="cf-now-beat" style={{ width: 7, height: 7, borderRadius: "50%", background: items.length ? NOW.dot : "#cfcabf" }} />
        <span style={{ fontSize: 13, fontWeight: 600, color: TEXT.ink }}>지금 하는 업무</span>
        <span style={{ fontSize: 11.5, color: TEXT.sub, fontFamily: "'Roboto Mono',monospace" }}>
          {items.length}/{NOW_MAX}
        </span>
        <div style={{ flex: 1 }} />
        <Box
          role="button"
          tabIndex={0}
          className="cf-focus"
          title="패널 접기"
          aria-label="지금 하는 업무 패널 접기"
          onClick={() => setOpen(false)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setOpen(false);
            }
          }}
          style={{ width: 22, height: 22, display: "flex", alignItems: "center", justifyContent: "center", borderRadius: 4, fontSize: 13, color: TEXT.sub, cursor: "pointer" }}
          hover={{ background: "#f0ede7" }}
        >
          «
        </Box>
      </div>

      <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: 8, display: "flex", flexDirection: "column", gap: 7 }}>
        {!items.length && (
          <div style={{ padding: "8px 4px", fontSize: 12, lineHeight: 1.65, color: TEXT.hint }}>
            진행 중인 업무 중 <b style={{ color: TEXT.body, fontWeight: 600 }}>지금 손대는 2~3개</b>를 골라 두면 여기에 모이고, 보드에서는 카드 둘레에 빛이
            돕니다.
            <br />
            카드를 우클릭 → <b style={{ color: TEXT.body, fontWeight: 600 }}>[지금 하는 업무로]</b>, 또는 아래 [+ 고르기].
          </div>
        )}
        {items.map((it, i) => {
          const on = selected.has(it.id);
          const st = statusOf(it.task.status);
          return (
            <Box
              key={it.id}
              role="button"
              tabIndex={0}
              aria-pressed={on}
              className="cf-focus cf-reveal-host"
              title="누르면 보드에서 고르고 화면을 옮깁니다 · 더블클릭 = 열기"
              onClick={() => onPick(it.id)}
              onDoubleClick={() => onOpen(it.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  onPick(it.id);
                }
              }}
              style={{
                position: "relative",
                display: "flex",
                gap: 8,
                padding: "8px 9px 8px 8px",
                borderRadius: 7,
                background: "#fff",
                border: `1px solid ${on ? "#3a6fd8" : NOW.bd}`,
                boxShadow: on ? "0 0 0 2px rgba(58,111,216,.18)" : "0 1px 2px rgba(35,33,30,.05)",
                cursor: "pointer",
              }}
              hover={on ? undefined : { borderColor: NOW.ring }}
            >
              <span
                style={{
                  flex: "0 0 18px",
                  height: 18,
                  marginTop: 1,
                  borderRadius: "50%",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: 10.5,
                  fontWeight: 700,
                  color: "#fff",
                  background: NOW.dot,
                }}
              >
                {i + 1}
              </span>
              <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 3 }}>
                {it.sub && (
                  <div style={{ fontSize: 11, color: TEXT.sub, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={it.task.title}>
                    {it.task.title} ›
                  </div>
                )}
                <div
                  style={{
                    fontSize: 12.5,
                    fontWeight: 600,
                    color: TEXT.ink,
                    lineHeight: 1.35,
                    display: "-webkit-box",
                    WebkitLineClamp: 2,
                    WebkitBoxOrient: "vertical",
                    overflow: "hidden",
                  }}
                >
                  {it.sub ?? it.task.title}
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 11, color: TEXT.sub, minWidth: 0 }}>
                  <span style={{ width: 6, height: 6, borderRadius: "50%", background: st.dot, flex: "0 0 auto" }} />
                  <span style={{ flex: "0 0 auto" }}>{st.label}</span>
                  <span style={{ color: "#cfcabf" }}>·</span>
                  <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{catLabel(it.task.category)}</span>
                </div>
                {!it.sub && it.task.tagline && (
                  <div style={{ fontSize: 11, color: TEXT.hint, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={it.task.tagline}>
                    {it.task.tagline}
                  </div>
                )}
              </div>
              <Box
                role="button"
                tabIndex={0}
                className="cf-reveal cf-focus"
                title="지금 하는 업무에서 빼기 — 업무는 그대로"
                aria-label="지금 하는 업무에서 빼기"
                onClick={(e) => {
                  e.stopPropagation();
                  if (!broken) onRemove(it.id);
                }}
                onDoubleClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!broken) onRemove(it.id);
                  }
                }}
                style={{
                  position: "absolute",
                  top: 4,
                  right: 4,
                  width: 18,
                  height: 18,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: 4,
                  fontSize: 12,
                  color: TEXT.sub,
                  cursor: "pointer",
                }}
                hover={{ background: "#f0ede7" }}
              >
                ×
              </Box>
            </Box>
          );
        })}
      </div>

      <div style={{ padding: "6px 8px 9px", borderTop: "1px solid #eeebe4", display: "flex", alignItems: "center", gap: 6 }}>
        <Box
          role="button"
          tabIndex={full || broken ? -1 : 0}
          aria-disabled={full || broken || undefined}
          className="cf-focus"
          title={full ? `${NOW_MAX}개까지입니다 — 하나를 빼고 고르세요` : "보드에 오른 진행 중 업무에서 고르기"}
          onClick={(e) => {
            if (full || broken) return;
            const r = e.currentTarget.getBoundingClientRect();
            setQ("");
            setAdding({ x: r.left, y: r.top });
          }}
          onKeyDown={(e) => {
            if ((e.key === "Enter" || e.key === " ") && !full && !broken) {
              e.preventDefault();
              const r = e.currentTarget.getBoundingClientRect();
              setQ("");
              setAdding({ x: r.left, y: r.top });
            }
          }}
          style={{
            height: 26,
            padding: "0 9px",
            display: "flex",
            alignItems: "center",
            border: "1px solid #ddd8cf",
            borderRadius: 5,
            background: "#fff",
            fontSize: 12,
            color: full || broken ? TEXT.off : NOW.ink,
            cursor: full || broken ? "default" : "pointer",
          }}
          hover={full || broken ? undefined : { background: NOW.soft }}
        >
          + 고르기
        </Box>
        <span style={{ fontSize: 11, color: TEXT.hint }}>{full ? `${NOW_MAX}개까지` : "카드 우클릭으로도"}</span>
      </div>

      {adding && (
        <Popover
          onClose={() => setAdding(null)}
          role="dialog"
          origin="bottom left"
          style={{
            position: "fixed",
            left: adding.x,
            top: Math.max(8, adding.y - 330),
            width: 280,
            maxHeight: 320,
            padding: 6,
            display: "flex",
            flexDirection: "column",
            gap: 4,
          }}
        >
          <Input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="진행 중 업무 찾기"
            aria-label="진행 중 업무 찾기"
            onKeyDown={(e) => {
              if (e.key === "Enter" && list[0]) {
                e.preventDefault();
                onAdd(list[0]);
                setAdding(null);
              }
            }}
            style={{ height: 27, border: "1px solid #ddd8cf", borderRadius: 5, padding: "0 8px", fontSize: 12, outline: "none" }}
            focusStyle={{ borderColor: "#3a6fd8", boxShadow: "0 0 0 2px #e6eefc" }}
          />
          <div style={{ overflowY: "auto", display: "flex", flexDirection: "column", gap: 1 }}>
            {!list.length && <div style={{ padding: "8px 6px", fontSize: 12, color: TEXT.hint }}>고를 진행 중 업무가 없습니다</div>}
            {list.map((t) => (
              <Box
                key={t.id}
                role="menuitem"
                onClick={() => {
                  onAdd(t);
                  setAdding(null);
                }}
                style={{ padding: "6px 8px", borderRadius: 4, cursor: "pointer", display: "flex", flexDirection: "column", gap: 1 }}
                hover={{ background: NOW.soft }}
              >
                <span style={{ fontSize: 12.5, color: TEXT.ink, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{t.title}</span>
                <span style={{ fontSize: 11, color: TEXT.hint }}>{catLabel(t.category)}</span>
              </Box>
            ))}
          </div>
        </Popover>
      )}
    </div>
  );
}
