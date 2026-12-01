import { useEffect, useState } from "react";
import { Box, CheckMark, Collapse, EASE_OUT } from "../lib/ui";
import { GREEN } from "../lib/design";
import CategoryPicker, { CategoryChip } from "../components/CategoryPicker";
import { useStore } from "../store/useStore";
import { useInline } from "../store/inlineStore";
import InlineTemplates from "./InlineTemplates";

const GRID = "1fr 92px 128px 108px";

function TaskTemplates() {
  const s = useStore();
  const { templates } = s;
  /** 기본 카테고리를 고르는 중인 템플릿과 입력칸 그대로의 값. */
  const [catEdit, setCatEdit] = useState<{ id: string; text: string } | null>(null);
  /** 방금 기본 카테고리를 저장한 템플릿 — "저장됨" 이 잠깐 떴다 사라진다. */
  const [savedCat, setSavedCat] = useState<{ id: string; n: number } | null>(null);
  useEffect(() => {
    if (!savedCat) return;
    const t = window.setTimeout(() => setSavedCat((x) => (x === savedCat ? null : x)), 3100);
    return () => window.clearTimeout(t);
  }, [savedCat]);
  const saveCategory = async (id: string, before: string | null, v: string | null) => {
    await s.setTemplateCategory(id, v);
    // 저장은 실패를 토스트로 알리고 삼킨다 — 값이 실제로 바뀌었을 때만 저장됨을 띄운다.
    const after = useStore.getState().templates.find((t) => t.id === id)?.category ?? null;
    if (after !== before) setSavedCat((x) => ({ id, n: (x?.n ?? 0) + 1 }));
  };

  const stats = [
    {
      key: "a",
      value: templates.reduce((n, t) => n + t.uses, 0),
      label: "총 실행 회차",
      color: "#3a3630",
    },
    { key: "b", value: templates.length, label: "등록된 표준 패턴", color: "#2f6f80" },
    {
      key: "c",
      value: templates.reduce((n, t) => n + t.saved, 0),
      label: "생성하지 않은 중복 노트",
      color: GREEN,
    },
  ];

  return (
    <div style={{ flex: 1, minHeight: 0, overflow: "auto", padding: "18px 22px", background: "#fdfcfa" }}>
      <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 16, fontWeight: 600, letterSpacing: "-.2px" }}>
            표준 패턴 · 실행 이력
          </div>
          <div
            style={{
              fontSize: 12.5,
              color: "#8a857c",
              marginTop: 3,
              lineHeight: 1.6,
              maxWidth: 680,
            }}
          >
            반복 업무는 새 노드를 양산하는 대신 대표 템플릿 하위에 회차별 Run Log로 누적됩니다.
            아래 숫자가 곧 “만들지 않은 중복 노트 수”입니다.
          </div>
        </div>
        <Box
          onClick={() =>
            s.set({
              tplNew: {
                name: "",
                desc: "",
                sections: "배경\n체크리스트\n실행 이력 (Run Log)",
                fromTask: false,
                mode: "sections",
                src: "",
                category: "",
              },
            })
          }
          style={{
            flex: "0 0 auto",
            height: 29,
            padding: "0 13px",
            display: "flex",
            alignItems: "center",
            gap: 5,
            borderRadius: 5,
            background: "#3a6fd8",
            color: "#fff",
            fontSize: 12.5,
            fontWeight: 600,
            cursor: "pointer",
          }}
          hover={{ background: "#2f5cbb" }}
        >
          <span style={{ fontSize: 14, lineHeight: 1 }}>+</span> 템플릿 추가
        </Box>
      </div>

      <div style={{ display: "flex", gap: 8, margin: "14px 0 12px 0" }}>
        {stats.map((st) => (
          <div
            key={st.key}
            style={{
              flex: "0 0 auto",
              minWidth: 132,
              border: "1px solid #e6e2da",
              borderRadius: 6,
              padding: "9px 12px",
              background: "#fff",
            }}
          >
            <div
              style={{
                fontFamily: "'Roboto Mono',monospace",
                fontSize: 20,
                fontWeight: 600,
                color: st.color,
                lineHeight: 1.1,
              }}
            >
              {st.value}
            </div>
            <div style={{ fontSize: 11.5, color: "#6a665e", marginTop: 3 }}>{st.label}</div>
          </div>
        ))}
      </div>

      <div
        style={{ border: "1px solid #e6e2da", borderRadius: 7, overflow: "hidden", background: "#fff" }}
      >
        <div
          style={{
            display: "grid",
            gridTemplateColumns: GRID,
            background: "#f7f5f1",
            borderBottom: "1px solid #e6e2da",
            fontSize: 11.5,
            fontWeight: 600,
            color: "#6a665e",
          }}
        >
          <div style={{ padding: "7px 12px" }}>템플릿 / 대표 노드</div>
          <div style={{ padding: "7px 12px", textAlign: "right" }}>실행 횟수</div>
          <div style={{ padding: "7px 12px", textAlign: "right" }}>최근 실행</div>
          <div style={{ padding: "7px 12px", textAlign: "right" }}>절감 노트</div>
        </div>

        {templates.length === 0 && (
          <div
            style={{
              padding: "36px 16px",
              textAlign: "center",
              fontSize: 12.5,
              color: "#8a857c",
              lineHeight: 1.8,
            }}
          >
            아직 등록된 표준 패턴이 없습니다.
            <br />
            반복되는 업무의 골격을 템플릿으로 등록하면 회차 로그로 누적됩니다.
          </div>
        )}

        {templates.map((tp) => {
          const open = !!s.openTpl[tp.id];
          return (
            <div key={tp.id} style={{ borderBottom: "1px solid #f0ede7" }}>
              <Box
                onClick={() => s.set({ openTpl: { ...s.openTpl, [tp.id]: !open } })}
                style={{
                  display: "grid",
                  gridTemplateColumns: GRID,
                  cursor: "pointer",
                  background: open ? "#faf9f6" : "#fff",
                }}
                hover={{ background: "#faf9f6" }}
              >
                <div
                  style={{
                    padding: "9px 12px",
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    minWidth: 0,
                  }}
                >
                  {/* 펼침 표시는 바꿔 끼우지 않고 돌린다 — 줄이 높이째 열리는 것과 같은 움직임이다. */}
                  <span
                    aria-hidden
                    className="cf-mv"
                    style={{
                      display: "inline-block",
                      fontSize: 9,
                      color: "#6a665e",
                      transform: `rotate(${open ? 90 : 0}deg)`,
                      transition: `transform 200ms ${EASE_OUT}`,
                    }}
                  >
                    ▶
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        fontSize: 13,
                        fontWeight: 500,
                        minWidth: 0,
                      }}
                    >
                      <span
                        style={{
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {tp.name}
                      </span>
                      {tp.kind === "folder" && (
                        <span
                          style={{
                            flex: "0 0 auto",
                            fontSize: 11,
                            fontWeight: 600,
                            color: "#2f6f80",
                            background: "#e8f3f5",
                            border: "1px solid #c7e2e7",
                            borderRadius: 3,
                            padding: "0 4px",
                          }}
                        >
                          폴더
                        </span>
                      )}
                    </div>
                    <div
                      style={{
                        fontFamily: "'Roboto Mono',monospace",
                        fontSize: 11.5,
                        color: "#6a665e",
                        marginTop: 2,
                      }}
                    >
                      {tp.relPath}
                    </div>
                  </div>
                </div>
                <div
                  style={{
                    padding: "9px 12px",
                    textAlign: "right",
                    fontFamily: "'Roboto Mono',monospace",
                    fontSize: 12.5,
                    color: "#3a3630",
                  }}
                >
                  {tp.uses}
                </div>
                <div
                  style={{
                    padding: "9px 12px",
                    textAlign: "right",
                    fontFamily: "'Roboto Mono',monospace",
                    fontSize: 12,
                    color: "#8a857c",
                  }}
                >
                  {tp.last}
                </div>
                <div
                  style={{
                    padding: "9px 12px",
                    textAlign: "right",
                    fontFamily: "'Roboto Mono',monospace",
                    fontSize: 12.5,
                    color: GREEN,
                  }}
                >
                  −{tp.saved}
                </div>
              </Box>
              <Collapse open={open}>
                <div
                  style={{
                    background: "#faf9f6",
                    borderTop: "1px solid #f0ede7",
                    padding: "8px 12px 10px 32px",
                  }}
                >
                  {/* 새 업무 대화상자에서 이 템플릿을 고르면 카테고리 칸이 이 값으로 채워진다(`setNtTemplate`). */}
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 9, minWidth: 0 }}>
                    <span
                      style={{
                        flex: "0 0 auto",
                        fontSize: 11,
                        fontWeight: 600,
                        color: "#6a665e",
                        letterSpacing: ".4px",
                      }}
                    >
                      기본 카테고리
                    </span>
                    <CategoryChip
                      category={tp.category}
                      onClick={() => setCatEdit({ id: tp.id, text: tp.category ?? "" })}
                    />
                    <span
                      style={{
                        fontSize: 11,
                        color: "#6a665e",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      이 템플릿으로 새 업무를 만들면 미리 채워집니다
                    </span>
                    {savedCat?.id === tp.id && (
                      <span
                        key={savedCat.n}
                        role="status"
                        className="cf-chip"
                        style={{
                          flex: "0 0 auto",
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                          fontSize: 11,
                          color: "#256b47",
                          background: "#e9f4ee",
                          border: "1px solid #c9e4d5",
                          borderRadius: 3,
                          padding: "0 6px",
                          lineHeight: "16px",
                        }}
                      >
                        <CheckMark size={9} color={GREEN} />
                        저장됨
                      </span>
                    )}
                  </div>
                  {catEdit?.id === tp.id && (
                    <>
                      <div onClick={() => setCatEdit(null)} style={{ position: "fixed", inset: 0, zIndex: 25 }} />
                      {/* 목록 틀이 `overflow: hidden` 이라 띄워 그리면 마지막 행에서 잘린다 — 자리를 차지해 그린다. */}
                      <div
                        style={{
                          position: "relative",
                          zIndex: 30,
                          width: 300,
                          marginBottom: 10,
                          background: "#fff",
                          border: "1px solid #d9d4ca",
                          borderRadius: 6,
                          boxShadow: "0 10px 26px rgba(35,33,30,.16)",
                          padding: 8,
                          animation: "cfMenuIn var(--m-quick) var(--e-out)",
                        }}
                      >
                        <CategoryPicker
                          popover
                          autoFocus
                          value={catEdit.text}
                          onChange={(text) => setCatEdit({ id: tp.id, text })}
                          onCommit={(v) => {
                            setCatEdit(null);
                            if (v !== tp.category) void saveCategory(tp.id, tp.category ?? null, v);
                          }}
                          onCancel={() => setCatEdit(null)}
                        />
                      </div>
                    </>
                  )}
                  <div
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      color: "#6a665e",
                      letterSpacing: ".4px",
                      marginBottom: 5,
                    }}
                  >
                    RUN LOG
                  </div>
                  {tp.runs.length === 0 && (
                    <div style={{ fontSize: 12, color: "#8a857c" }}>
                      아직 이 템플릿을 사용한 업무가 없습니다.
                    </div>
                  )}
                  {tp.runs.map((run, i) => (
                    <div
                      key={`${tp.id}${i}`}
                      style={{
                        display: "flex",
                        gap: 10,
                        padding: "3px 0",
                        borderBottom: "1px dotted #eae6de",
                      }}
                    >
                      <span
                        style={{
                          fontFamily: "'Roboto Mono',monospace",
                          fontSize: 11,
                          color: "#6a665e",
                          flex: "0 0 108px",
                        }}
                      >
                        {run.date}
                      </span>
                      <span style={{ fontSize: 12, color: "#4e4a43", flex: 1 }}>{run.text}</span>
                    </div>
                  ))}
                </div>
              </Collapse>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * 템플릿 화면 — 업무 템플릿(새 업무의 골격 · Run Log 누적)과 인라인 템플릿(업무 없이 한 줄 기록 · 건수)을
 * 탭으로 나눈다. 선택 표시는 탭 사이를 미끄러진다.
 */
export default function Templates() {
  const tab = useInline((s) => s.tab);
  const setTab = useInline((s) => s.setTab);
  const tabs: ["task" | "inline", string][] = [
    ["task", "업무 템플릿"],
    ["inline", "인라인 템플릿"],
  ];
  return (
    <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", background: "#fdfcfa" }}>
      <div style={{ padding: "12px 22px 0 22px" }}>
        <div
          role="tablist"
          aria-label="템플릿 종류"
          style={{ position: "relative", display: "inline-grid", gridTemplateColumns: "1fr 1fr", gap: 2, padding: 2, borderRadius: 7, background: "#ebe7df" }}
        >
          <div
            aria-hidden
            className="cf-mv"
            style={{
              position: "absolute",
              top: 2,
              bottom: 2,
              left: 2,
              width: "calc(50% - 3px)",
              borderRadius: 5,
              background: "#fff",
              boxShadow: "0 1px 2px rgba(35,33,30,.10), 0 0 0 1px #ddd8ce",
              transform: tab === "inline" ? "translateX(calc(100% + 2px))" : "none",
              transition: `transform var(--m-base) ${EASE_OUT}`,
            }}
          />
          {tabs.map(([k, text]) => (
            <Box
              key={k}
              role="tab"
              aria-selected={tab === k}
              tabIndex={0}
              className="cf-focus"
              onClick={() => setTab(k)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setTab(k);
                }
              }}
              style={{
                position: "relative",
                zIndex: 1,
                height: 28,
                minWidth: 120,
                padding: "0 14px",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: 12.5,
                fontWeight: tab === k ? 600 : 500,
                color: tab === k ? "#23211e" : "#6a665e",
                cursor: "pointer",
                transition: `color var(--m-quick) ${EASE_OUT}`,
              }}
            >
              {text}
            </Box>
          ))}
        </div>
      </div>
      <div key={tab} className="cf-fade" style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
        {tab === "task" ? <TaskTemplates /> : <InlineTemplates />}
      </div>
    </div>
  );
}
