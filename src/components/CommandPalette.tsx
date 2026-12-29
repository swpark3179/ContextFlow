import { useEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import { Box, Input } from "../lib/ui";
import { BLUE, TEXT } from "../lib/design";
import * as api from "../lib/api";
import { label as catLabel } from "../lib/category";
import { emptyNewTask, isArchived, useStore, type Screen } from "../store/useStore";
import { useInline } from "../store/inlineStore";
import { useWiki } from "../store/wikiStore";
import { KindChip } from "../screens/wiki/WikiPanels";
import { revealBackupCard } from "../screens/settings/BackupCard";

/** 팔레트를 여닫는 작은 스토어 — App 의 Ctrl+K 와 메뉴가 같은 것을 부른다. */
export const usePalette = create<{ open: boolean; setOpen: (open: boolean) => void }>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

type Item = {
  key: string;
  group: "동작" | "업무" | "보관한 업무" | "위키" | "인라인 기록";
  title: string;
  sub?: string;
  kind?: api.WikiKind;
  run: () => void;
};

const GROUP_ORDER: Item["group"][] = ["동작", "인라인 기록", "업무", "위키", "보관한 업무"];

/** 찾기 점수 — 앞에서 맞으면 높게, 안에 있으면 낮게, 없으면 0. 낱말마다 모두 있어야 한다. */
function score(text: string, q: string): number {
  if (!q) return 1;
  const t = text.toLowerCase();
  let total = 0;
  for (const w of q.toLowerCase().split(/\s+/).filter(Boolean)) {
    const at = t.indexOf(w);
    if (at < 0) return 0;
    total += at === 0 ? 3 : t[at - 1] === " " || t[at - 1] === "/" ? 2 : 1;
  }
  return total;
}

/**
 * 명령 팔레트(Ctrl+K) — 업무 · 위키 페이지 · 인라인 템플릿 · 자주 쓰는 동작을 한 칸에서 찾아 바로 간다. AI 없이
 * 찾는 가장 빠른 길이다. 업무는 제목 · 태그 · 카테고리, 위키는 로컬 BM25 검색(`wiki_search`, 질의 문법 그대로)으로 찾는다.
 * ↑↓ 로 고르고 Enter, Esc 로 닫는다.
 */
export default function CommandPalette() {
  const open = usePalette((p) => p.open);
  if (!open) return null;
  return <PaletteBody />;
}

function PaletteBody() {
  const setOpen = usePalette((p) => p.setOpen);
  const s = useStore();
  const templates = useInline((st) => st.templates);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const [wiki, setWiki] = useState<api.WikiHit[]>([]);
  const list = useRef<HTMLDivElement | null>(null);
  const close = () => setOpen(false);
  const go = (screen: Screen) => {
    close();
    s.setScreen(screen);
  };

  // 위키는 로컬 검색 — 글자마다 훑지 않게 잠깐 모은다.
  useEffect(() => {
    const query = q.trim();
    if (!query || !s.settings.vault) {
      setWiki([]);
      return;
    }
    let alive = true;
    const t = window.setTimeout(() => {
      api
        .wikiSearch(s.settings.vault, query, 6, true)
        .then((r) => alive && setWiki(r))
        .catch(() => alive && setWiki([]));
    }, 120);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
  }, [q, s.settings.vault]);

  const items = useMemo<Item[]>(() => {
    const query = q.trim();
    const out: (Item & { score: number })[] = [];
    const actions: [string, string, () => void][] = [
      ["새 업무 추가", "Ctrl+N", () => {
        close();
        s.set({ newOpen: true, nt: emptyNewTask(), ntRecs: [], recTag: {}, ntRefs: [] });
      }],
      ["오늘의 한일 — 날짜별 기록", "팝업", () => {
        close();
        void s.openDayLog();
      }],
      ["업무 리포트 — 주 · 월 · 연 통계와 보고서", "화면", () => go("report")],
      ["워크스페이스로", "화면", () => go("workspace")],
      ["업무 보드 — 전체 현황을 한 화면에", "화면", () => {
        close();
        s.openBoard();
      }],
      ["위키로", "화면", () => go("wiki")],
      ["템플릿 · 인라인 템플릿", "화면", () => go("templates")],
      ["보관함", "화면", () => go("archive")],
      ["설정 — FabriX 연결 · 모델", "화면", () => go("settings")],
      ["백업 · 복원 — 다른 PC 로 옮기기", "설정", () => {
        go("settings");
        revealBackupCard();
      }],
    ];
    for (const [title, sub, run] of actions) {
      const sc = score(title, query);
      if (sc) out.push({ key: `a:${title}`, group: "동작", title, sub, run, score: sc + (query ? 0 : 0) });
    }
    for (const t of templates.filter((x) => !x.archived)) {
      const sc = score(`${t.name} ${t.pattern}`, query);
      if (sc)
        out.push({
          key: `i:${t.id}`,
          group: "인라인 기록",
          title: `기록: ${t.name}`,
          sub: t.pattern,
          score: sc,
          run: () => {
            close();
            useInline.getState().requestRecord(t.id);
          },
        });
    }
    if (query) {
      for (const t of s.tasks) {
        const text = `${t.title} ${t.tags.join(" ")} ${t.category ?? ""}`;
        const sc = score(text, query);
        if (!sc) continue;
        const archived = isArchived(t, s.settings.archDays);
        out.push({
          key: `t:${t.folder}`,
          group: archived ? "보관한 업무" : "업무",
          title: t.title,
          sub: [t.category ? catLabel(t.category) : "", t.tags.slice(0, 3).map((x) => `#${x}`).join(" ")].filter(Boolean).join(" · "),
          score: sc,
          run: () => {
            close();
            if (archived) void s.peekArchived(t.folder);
            else {
              s.setScreen("workspace");
              void s.selectTask(t.folder);
            }
          },
        });
      }
      for (const h of wiki) {
        out.push({
          key: `w:${h.path}`,
          group: "위키",
          title: h.title,
          sub: h.snippet,
          kind: h.kind,
          score: 2,
          run: () => {
            close();
            s.setScreen("wiki");
            useWiki.getState().navigate(h.path);
          },
        });
      }
    }
    // 묶음 순서 → 점수 → 이름. 묶음마다 상한.
    const caps: Record<Item["group"], number> = { 동작: query ? 4 : 8, "인라인 기록": 4, 업무: 6, 위키: 6, "보관한 업무": 3 };
    const byGroup = GROUP_ORDER.flatMap((g) =>
      out
        .filter((x) => x.group === g)
        .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, "ko"))
        .slice(0, caps[g]),
    );
    return byGroup;
    // `close` · `go` 는 렌더마다 새 함수지만 같은 일을 한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, s.tasks, s.settings.archDays, templates, wiki]);

  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  let lastGroup = "";
  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 90,
        background: "rgba(35,33,30,.22)",
        display: "flex",
        justifyContent: "center",
        alignItems: "flex-start",
        paddingTop: "12vh",
        animation: "cfFadeIn var(--m-quick) linear",
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="명령 팔레트"
        className="cf-menu"
        style={{
          width: 560,
          maxWidth: "calc(100vw - 32px)",
          background: "#fff",
          border: "1px solid #d9d4ca",
          borderRadius: 10,
          boxShadow: "0 24px 60px rgba(35,33,30,.28)",
          overflow: "hidden",
          display: "flex",
          flexDirection: "column",
          maxHeight: "70vh",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "10px 14px", borderBottom: "1px solid #ece8e0" }}>
          <svg aria-hidden width="14" height="14" viewBox="0 0 16 16">
            <circle cx="7" cy="7" r="5" fill="none" stroke="#8a857c" strokeWidth="1.6" />
            <path d="M11 11l3.5 3.5" stroke="#8a857c" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
          <Input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="업무 · 위키 · 동작 찾기"
            placeholder="업무 · 위키 · 인라인 기록 · 동작 찾기"
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((i) => Math.min(items.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                items[active]?.run();
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                close();
              }
            }}
            style={{ flex: 1, border: "none", outline: "none", fontSize: 14, background: "transparent", color: TEXT.ink }}
          />
          <kbd style={{ fontSize: 10.5, color: TEXT.hint, border: "1px solid #e2ddd3", borderRadius: 3, padding: "0 5px" }}>Esc</kbd>
        </div>
        <div ref={list} role="listbox" aria-label="찾은 항목" style={{ overflow: "auto", padding: "4px 0 6px" }}>
          {!items.length && <div style={{ padding: "16px 14px", fontSize: 12.5, color: TEXT.sub }}>맞는 항목이 없습니다.</div>}
          {items.map((it, i) => {
            const head = it.group !== lastGroup;
            lastGroup = it.group;
            const on = i === active;
            return (
              <div key={it.key}>
                {head && (
                  <div style={{ padding: "8px 14px 3px", fontSize: 10.5, fontWeight: 600, letterSpacing: ".4px", color: TEXT.hint }}>{it.group}</div>
                )}
                <Box
                  data-i={i}
                  role="option"
                  aria-selected={on}
                  className="cf-enter"
                  onMouseEnter={() => setActive(i)}
                  onClick={() => it.run()}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    margin: "0 6px",
                    padding: "6px 9px",
                    borderRadius: 6,
                    cursor: "pointer",
                    background: on ? "#eef3fd" : "transparent",
                    animationDelay: `${Math.min(i, 12) * 14}ms`,
                  }}
                >
                  {it.kind && <KindChip kind={it.kind} />}
                  <span style={{ fontSize: 13, color: on ? "#2f5cbb" : TEXT.ink, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", flex: "0 1 auto" }}>
                    {it.title}
                  </span>
                  {it.sub && (
                    <span style={{ fontSize: 11.5, color: TEXT.hint, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", flex: 1, minWidth: 0 }}>
                      {it.sub}
                    </span>
                  )}
                  {on && <span aria-hidden style={{ marginLeft: "auto", fontSize: 11, color: BLUE, flex: "0 0 auto" }}>↵</span>}
                </Box>
              </div>
            );
          })}
        </div>
        <div style={{ display: "flex", gap: 12, padding: "6px 14px", borderTop: "1px solid #f0ede7", fontSize: 10.5, color: TEXT.hint }}>
          <span>↑↓ 고르기 · Enter 열기</span>
          <span>위키 검색 문법: "정확한 구" · -제외 · kind:절차</span>
        </div>
      </div>
    </div>
  );
}
