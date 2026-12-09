/**
 * 업무 보드의 [카테고리] 패널 — 보드에 영역이 없는 카테고리를 보드로 끌어온다(`pullCategory`).
 *
 * 영역은 첫 배치와 [다시 배치] 만 만들어서, 나중에 생긴 카테고리 · 칩으로 바꾼 카테고리 · 지운 영역은 카드만 오른쪽
 * 빈자리에 흩어진다. 여기서 그 카테고리를 골라
 *
 * * [가져오기] — 내용 오른쪽에 영역을 만들고 그 카테고리 카드를 모은다.
 * * 행을 캔버스로 **끌어 놓기** — 놓은 자리에 영역을 만든다(HTML 끌어놓기를 쓰지 않는다 — 웹뷰의 OS 끌어놓기와
 *   섞이지 않게 마우스로 직접 따라간다).
 *
 * 숨긴 카테고리는 [가져오기] 가 숨길 때의 자리로 되돌린다(숨긴 목록과 같다). 업무가 모두 끝난 카테고리는 접어 두고,
 * 가져오면 빈 영역이 된다.
 */
import { useState } from "react";
import type { AbsentCategory } from "../lib/board";
import { Box } from "../lib/ui";

const btn: React.CSSProperties = {
  height: 24,
  padding: "0 9px",
  display: "flex",
  alignItems: "center",
  borderRadius: 5,
  border: "1px solid #ddd8cf",
  background: "#fff",
  fontSize: 12,
  color: "#3a3630",
  cursor: "pointer",
  whiteSpace: "nowrap",
  userSelect: "none",
};

export default function BoardCategoryPanel({
  rows,
  broken,
  onPull,
  onClose,
}: {
  rows: AbsentCategory[];
  broken: boolean;
  /** 가져오기 — `client` 가 있으면 끌어 놓은 화면 좌표. */
  onPull: (row: AbsentCategory, client?: { x: number; y: number }) => void;
  onClose: () => void;
}) {
  const [ghost, setGhost] = useState<{ row: AbsentCategory; x: number; y: number } | null>(null);
  const [showDone, setShowDone] = useState(false);
  const active = rows.filter((r) => r.run + r.hold > 0 || r.hidden);
  const ended = rows.filter((r) => r.run + r.hold === 0 && !r.hidden);

  const startDrag = (e: React.MouseEvent, row: AbsentCategory) => {
    if (e.button !== 0 || broken) return;
    e.preventDefault(); // 글자 선택이 끌려 나가지 않게
    const sx = e.clientX;
    const sy = e.clientY;
    let dragging = false;
    const move = (m: MouseEvent) => {
      if (!dragging && Math.hypot(m.clientX - sx, m.clientY - sy) < 5) return;
      dragging = true;
      setGhost({ row, x: m.clientX, y: m.clientY });
    };
    const up = (m: MouseEvent) => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      setGhost(null);
      if (dragging) onPull(row, { x: m.clientX, y: m.clientY });
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  const name = (r: AbsentCategory) => r.label || "미분류";

  const row = (r: AbsentCategory) => (
    <div
      key={r.key || "_"}
      onMouseDown={(e) => startDrag(e, r)}
      title={broken ? undefined : "캔버스로 끌어 놓으면 그 자리에 영역을 만든다"}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: "7px 8px",
        borderRadius: 5,
        cursor: broken ? "default" : "grab",
        background: ghost?.row.key === r.key ? "#eef3fd" : undefined,
      }}
    >
      <span aria-hidden style={{ flex: "0 0 auto", color: "#b5afa4", fontSize: 11, letterSpacing: -1 }}>
        ⋮⋮
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          style={{
            fontSize: 12.5,
            color: "#23211e",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
            display: "flex",
            alignItems: "center",
            gap: 6,
          }}
        >
          <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{name(r)}</span>
          {r.hidden && (
            <span
              style={{
                flex: "0 0 auto",
                fontSize: 10,
                fontWeight: 600,
                padding: "0 5px",
                lineHeight: "16px",
                borderRadius: 3,
                color: "#6a665e",
                background: "#f0ede7",
              }}
            >
              숨김
            </span>
          )}
        </div>
        <div style={{ fontSize: 11, color: "#8a857c" }}>
          {r.run + r.hold > 0
            ? `진행 ${r.run}${r.hold ? ` · 보류 ${r.hold}` : ""}`
            : r.hidden
              ? "숨긴 자리로 되돌린다"
              : "진행 중인 업무 없음 — 빈 영역"}
        </div>
      </div>
      <Box
        role="button"
        aria-disabled={broken || undefined}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={() => {
          if (!broken) onPull(r);
        }}
        title={r.hidden ? "보드로 가져오기 — 숨길 때의 자리로" : "보드로 가져오기 — 내용 오른쪽에 영역을 만들고 카드를 모은다"}
        style={{ ...btn, color: broken ? "#b5afa4" : "#2f5cbb", cursor: broken ? "default" : "pointer" }}
        hover={broken ? undefined : { background: "#eef3fd" }}
      >
        가져오기
      </Box>
    </div>
  );

  return (
    <>
      <div
        role="dialog"
        aria-label="보드에 없는 카테고리"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          }
        }}
        style={{
          position: "absolute",
          top: 10,
          right: 12,
          width: 300,
          maxHeight: "calc(100% - 70px)",
          display: "flex",
          flexDirection: "column",
          background: "#fff",
          border: "1px solid #ddd8cf",
          borderRadius: 8,
          boxShadow: "0 10px 28px rgba(35,33,30,.16)",
          zIndex: 20,
          animation: "cfFadeIn 120ms linear",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "9px 10px 8px 12px", borderBottom: "1px solid #f0ede7" }}>
          <span style={{ fontSize: 13, fontWeight: 600, color: "#23211e" }}>보드에 없는 카테고리</span>
          <span style={{ fontSize: 11.5, color: "#8a857c" }}>{active.length}</span>
          <div style={{ flex: 1 }} />
          <Box role="button" onClick={onClose} title="닫기 (Esc)" style={btn} hover={{ background: "#f4f1ec" }}>
            ×
          </Box>
        </div>
        <div style={{ overflowY: "auto", padding: 4 }}>
          {!active.length && (
            <div style={{ padding: "14px 10px", fontSize: 12, lineHeight: 1.6, color: "#8a857c" }}>
              진행 중인 업무의 카테고리는 모두 보드에 영역이 있습니다.
            </div>
          )}
          {active.map(row)}
          {ended.length > 0 && (
            <>
              <Box
                role="button"
                aria-expanded={showDone}
                onClick={() => setShowDone((v) => !v)}
                style={{ padding: "8px 8px 6px", fontSize: 11.5, color: "#6a665e", cursor: "pointer", userSelect: "none" }}
                hover={{ color: "#23211e" }}
              >
                {showDone ? "▾" : "▸"} 업무가 모두 끝난 카테고리 {ended.length}
              </Box>
              {showDone && ended.map(row)}
            </>
          )}
        </div>
        <div style={{ padding: "7px 12px 9px", borderTop: "1px solid #f0ede7", fontSize: 11, lineHeight: 1.55, color: "#8a857c" }}>
          행을 캔버스로 끌어 놓으면 그 자리에 영역이 생깁니다. 흩어진 카드와 다른 영역에 남은 카드를 모으고, 직접 그린 영역 안의
          카드는 그대로 둡니다.
        </div>
      </div>
      {ghost && (
        <div
          aria-hidden
          style={{
            position: "fixed",
            left: ghost.x + 10,
            top: ghost.y + 8,
            zIndex: 1000,
            pointerEvents: "none",
            padding: "5px 10px",
            borderRadius: 6,
            border: "1.5px dashed #3a6fd8",
            background: "rgba(238,243,253,.95)",
            fontSize: 12,
            fontWeight: 600,
            color: "#2f5cbb",
            boxShadow: "0 6px 16px rgba(35,33,30,.14)",
            whiteSpace: "nowrap",
          }}
        >
          {name(ghost.row)} 영역
        </div>
      )}
    </>
  );
}
