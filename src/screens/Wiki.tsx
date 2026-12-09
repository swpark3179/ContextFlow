import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AiRail, AiSignal, AiStep, Box, EASE_OUT, Input, Select } from "../lib/ui";
import { AI, TEXT, VIOLET } from "../lib/design";
import { joinPath } from "../lib/format";
import * as api from "../lib/api";
import { narrowHits, wikiCategoryView } from "../lib/wiki/categories";
import { openCategoryHub, reportObsidianOpen, useStore } from "../store/useStore";
import { routeInfo, useAi } from "../store/aiStore";
import { useWiki, type QueueItem } from "../store/wikiStore";
import { AskPanel } from "./wiki/AskPanel";
import { LearnPanel } from "./wiki/LearnPanel";
import { useLearn } from "../store/learnStore";
import { CorrectPanel, type CorrectInit } from "./wiki/CorrectPanel";
import {
  catLabel,
  KIND_LABEL,
  KindChip,
  LintPanel,
  NO_PAGES,
  PagePanel,
  smallBtn,
} from "./wiki/WikiPanels";

type Tab = "page" | "ask" | "lint" | "learn";

const TABS: [Tab, string][] = [
  ["page", "페이지"],
  ["ask", "AI에게 묻기"],
  ["lint", "점검"],
  ["learn", "파일 학습"],
];

/** 분류 트리의 순서 — 색인(index.md)과 같다. 절차가 맨 앞이다. */
const ORDER: api.WikiKind[] = ["procedure", "topic", "entity", "source", "answer", "ledger"];

/** 최근 본 페이지 수. */
const RECENT_MAX = 6;

function loadRecent(vault: string): string[] {
  try {
    const raw = localStorage.getItem(`cf.wiki.recent:${vault}`);
    const v = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

function saveRecent(vault: string, list: string[]) {
  try {
    localStorage.setItem(`cf.wiki.recent:${vault}`, JSON.stringify(list));
  } catch {
    /* 저장소를 못 쓰는 환경 — 이번 실행 동안만 기억한다 */
  }
}

/** 검색 결과의 일치 줄 — 일치 조각을 형광펜으로. */
function HitLine({ parts }: { parts: [string, boolean][] }) {
  return (
    <div style={{ fontSize: 11, color: "#6a665e", lineHeight: 1.55, marginTop: 2, wordBreak: "break-word" }}>
      {parts.map(([text, on], i) =>
        on ? (
          <mark key={i} style={{ background: "rgba(255,205,64,.45)", color: "#3a3630", borderRadius: 2, padding: "0 1px" }}>
            {text}
          </mark>
        ) : (
          <span key={i}>{text}</span>
        ),
      )}
    </div>
  );
}

/** 검색 결과를 보이는 최대 건수. */
const HIT_MAX = 30;

const hint: React.CSSProperties = { fontSize: 11.5, color: "#6a665e", lineHeight: 1.6 };
const head: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  letterSpacing: ".4px",
  color: "#6a665e",
  padding: "10px 12px 4px",
};

const STATE_LABEL: Record<QueueItem["state"], string> = {
  queued: "대기",
  running: "진행",
  done: "완료",
  failed: "실패",
  canceled: "취소",
};

const STATE_COLOR: Record<QueueItem["state"], string> = {
  queued: TEXT.sub,
  running: VIOLET,
  done: "#2f7f57",
  failed: "#c04a4a",
  canceled: TEXT.sub,
};

/**
 * 값이 바뀐 횟수. 처음 그릴 때는 0 이라 움직이지 않고, 바뀔 때마다 1씩 오른다 — 그 수를 `key` 로
 * 써서 한 번 재생하는 모션 클래스를 다시 돌린다.
 */
function useChanges(value: unknown): number {
  const r = useRef({ v: value, n: 0 });
  if (!Object.is(r.current.v, value)) r.current = { v: value, n: r.current.n + 1 };
  return r.current.n;
}

/** 바뀐 값만 굴러 들어온다(`cf-enter`) · 튄다(`cf-bump`). */
function Roll({ value, cls = "cf-enter", style }: { value: string | number; cls?: string; style?: React.CSSProperties }) {
  const n = useChanges(value);
  return (
    <span key={n} className={n ? cls : undefined} style={{ display: "inline-block", ...style }}>
      {value}
    </span>
  );
}

/**
 * LLM 위키 화면.
 *
 * 왼쪽은 찾는 곳(검색 · 분류 트리)과 반영을 다스리는 곳(대기 · 진행 · 기록), 오른쪽은 읽는
 * 곳(페이지 · AI 질의 · 점검)이다. 페이지는 마크다운 뷰어로 그리고 위키링크는 이 화면
 * 안에서 따라간다. 위키 자체는 Vault 의 `Wiki/` 폴더라 Obsidian 에서도 그대로 열린다.
 */
export default function Wiki() {
  const s = useStore();
  const w = useWiki();
  const ai = useAi();
  const { vault } = s.settings;
  const [tab, setTab] = useState<Tab>("page");
  const [open, setOpen] = useState<string | null>(null);
  /** 정정 패널 — 페이지의 고른 문장 · 답 · 점검 지적에서 연다. */
  const [correct, setCorrect] = useState<CorrectInit | null>(null);
  /** AI 답의 근거 문장 — 열린 페이지에서 칠한다. `n` 은 같은 문장을 다시 눌러도 다시 굴리게. */
  const [quote, setQuote] = useState<{ path: string; text: string; n: number } | null>(null);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<api.WikiHit[] | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({
    source: true,
    answer: true,
    ledger: true,
  });
  /** 검색의 유형 거르기(칩). 질의에 `kind:` 로 붙여 보낸다. */
  const [kindFilter, setKindFilter] = useState<api.WikiKind | null>(null);
  /** 키보드로 고른 결과(↑↓ · Enter). */
  const [activeHit, setActiveHit] = useState(0);
  const hitList = useRef<HTMLDivElement | null>(null);
  const [recent, setRecent] = useState<string[]>(() => loadRecent(vault));
  useEffect(() => setRecent(loadRecent(vault)), [vault]);
  /** 점검 패널은 처음 열 때 올린다 — 위키 화면에 들어올 때마다 점검부터 돌릴 이유가 없다. */
  const [lintSeen, setLintSeen] = useState(false);
  const pick = (k: Tab) => {
    setTab(k);
    if (k === "lint") setLintSeen(true);
  };

  /** 탭 밑줄 하나가 고른 탭으로 미끄러진다. 글꼴이 늦게 들어와 폭이 바뀌어도 따라간다. */
  const tabEls = useRef<Partial<Record<Tab, HTMLDivElement | null>>>({});
  const [bar, setBar] = useState<{ x: number; w: number } | null>(null);
  useLayoutEffect(() => {
    const el = tabEls.current[tab];
    if (!el) return;
    const place = () => setBar({ x: el.offsetLeft, w: el.offsetWidth });
    place();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(place);
    ro.observe(el);
    return () => ro.disconnect();
  }, [tab]);

  // 화면에 들어왔다 — 도크의 `+N 반영` 은 여기서 지운다.
  useEffect(() => useWiki.getState().seenFresh(), []);

  // 화면에 들어올 때 위키 폴더를 마련하고(씨앗은 없을 때만) 상태를 다시 읽는다.
  useEffect(() => {
    if (!vault) return;
    void api
      .wikiInit(vault)
      .then(() => useWiki.getState().refresh())
      .catch((e) => useStore.getState().fail(e, "위키 폴더를 만들지 못했습니다"));
  }, [vault]);

  // 안정된 빈 목록 — 상태를 읽기 전에도 아래 메모가 렌더마다 다시 돌지 않게.
  const pages = w.status?.pages ?? NO_PAGES;
  /**
   * 카테고리 거르기. 업무 카테고리를 그때그때 보므로, 업무 카테고리를 바꾸면 위키 상태를 다시
   * 읽지 않아도 목록 · 개수 · 칩이 바로 따라간다.
   */
  const cats = useMemo(
    () => wikiCategoryView(s.tasks, pages, s.wikiCat),
    [s.tasks, pages, s.wikiCat],
  );
  const filtering = cats.effCat !== null;
  /** 카테고리 고르기가 보이는가 — 카테고리를 쓰지 않는 Vault 는 지금 화면 그대로다. */
  const pickable = cats.hasCats || filtering;
  // 고른 카테고리에 페이지가 없어지면(업무 카테고리 변경 · 페이지 삭제) 고른 값도 지운다 — 쥐고
  // 있으면 그 카테고리에 페이지가 다시 생길 때 아무것도 하지 않았는데 거르기가 되살아난다(보관함과
  // 같다). 상태를 읽기 전에는 모든 키가 0페이지라 지우지 않는다.
  useEffect(() => {
    if (s.wikiCat !== null && cats.effCat === null && w.status) s.set({ wikiCat: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.wikiCat, cats.effCat, w.status]);

  // 검색은 로컬이라 즉시지만, 글자마다 파일을 훑지 않게 잠깐 모은다. 카테고리를 고를 수 있는
  // Vault 에서는 늘 모두 받아 렌더에서 거른다 — 30건만 받아 거르면 그 카테고리의 결과가 앞의 다른
  // 결과에 밀려 사라지고, 거르기를 켤 때 다시 받는다면 받기 전까지 낡은 30건을 걸러 "찾지 못했습니다"
  // 가 잠깐 잘못 뜬다. 거르지 않을 때는 `narrowHits` 가 30건으로 자른다. 그래서 거르기를 켜고 끄거나
  // 다른 카테고리로 바꿔도 다시 받지 않는다.
  useEffect(() => {
    const q = [query.trim(), kindFilter ? `kind:${kindFilter}` : ""].filter(Boolean).join(" ");
    setActiveHit(0);
    if (!q) {
      setHits(null);
      return;
    }
    let alive = true;
    const limit = pickable ? Math.max(HIT_MAX, pages.length) : HIT_MAX;
    const t = window.setTimeout(() => {
      void api
        .wikiSearch(vault, q, limit, true)
        .then((r) => alive && setHits(r))
        .catch(() => alive && setHits([]));
    }, 180);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
    // pages 는 w.status 에서 나온다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, kindFilter, vault, w.status, pickable]);
  /** 거르는 중이면 그 카테고리의 결과만, 거른 뒤에 자른다. `검색 결과 n` 도 이 수다. */
  const shownHits = useMemo(
    () => hits && narrowHits(hits, filtering ? cats.shown.map((p) => p.path) : null, HIT_MAX),
    [hits, filtering, cats.shown],
  );

  const grouped = useMemo(() => {
    const g: Record<string, api.WikiPageMeta[]> = {};
    for (const p of cats.shown) (g[p.kind] ??= []).push(p);
    for (const k of Object.keys(g)) g[k]!.sort((a, b) => a.title.localeCompare(b.title, "ko"));
    return g;
  }, [cats.shown]);

  const pending = (w.status?.tasks ?? []).filter((t) => t.state !== "fresh");
  const ingest = routeInfo(ai, "wiki.ingest");
  const active = w.queue.filter((q) => q.state === "queued" || q.state === "running");
  const finished = w.queue.filter((q) => q.state !== "queued" && q.state !== "running");
  // 이미 줄 선 업무는 다시 넣어도 무시된다 — 남은 것이 없으면 단추도 쉰다.
  const lined = new Set(active.map((q) => q.taskId));
  const waiting = pending.filter((t) => !lined.has(t.taskId));
  const canIngest = !!ingest.run && waiting.length > 0;
  const progress = w.progress;
  const depthText =
    s.settings.wikiDepth === "full"
      ? `관련 페이지 최대 ${s.settings.wikiMaxPages}장`
      : "소스 페이지만";

  const openPage = (path: string) => {
    setOpen(path);
    setTab("page");
    setRecent((cur) => {
      const next = [path, ...cur.filter((p) => p !== path)].slice(0, RECENT_MAX);
      saveRecent(vault, next);
      return next;
    });
  };
  // 사이드바 · 토스트에서 고른 탭(파일 학습 진행 보기 등).
  const tabReq = useWiki((x) => x.tabReq);
  useEffect(() => {
    if (!tabReq) return;
    pick(tabReq.tab);
    useWiki.setState({ tabReq: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabReq?.n]);
  const learnItems = useLearn((x) => x.items);
  const learnRunning = useLearn((x) => x.running);
  const learnPaused = useLearn((x) => x.paused);
  const learnOpen = learnItems.filter((i) => i.state === "queued" || i.state === "running").length;
  const learnDone = learnItems.filter((i) => i.state === "done" || i.state === "failed" || i.state === "canceled").length;
  const learnWork = learnItems.filter((i) => i.state !== "skipped").length;
  // 명령 팔레트에서 연 페이지.
  const nav = useWiki((x) => x.nav);
  useEffect(() => {
    if (!nav) return;
    openPage(nav.path);
    // 받았으면 지운다 — 다음에 위키 화면에 들어올 때 같은 페이지를 다시 열지 않게.
    useWiki.setState({ nav: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nav?.n]);
  const openQuote = (path: string, text: string) => {
    openPage(path);
    setQuote((q) => ({ path, text, n: (q?.n ?? 0) + 1 }));
  };
  // 키보드로 고른 결과가 보이게 굴린다.
  useEffect(() => {
    hitList.current?.querySelector<HTMLElement>(`[data-hit="${activeHit}"]`)?.scrollIntoView({ block: "nearest" });
  }, [activeHit]);
  /** 결과가 있는 유형만 칩으로 — 전체 페이지 기준. */
  const kindsPresent = ORDER.filter((k) => pages.some((p) => p.kind === k));

  /**
   * 패널 셋은 늘 그려 두고 고른 것만 보인다 — 대화 · 점검 결과(AI 검토 포함) · 페이지 스크롤이 탭을
   * 오가도 남는다. `display: none` 이 아니라 `visibility` 로 숨기는 것은 숨기는 동안에도 스크롤 자리와
   * 한 번 재생한 모션이 그대로 있어야 하기 때문이다(다시 보일 때 처음부터 재생되지 않게).
   */
  const ti = TABS.findIndex(([k]) => k === tab);
  const panel = (k: Tab): React.CSSProperties => {
    const on = k === tab;
    const i = TABS.findIndex(([x]) => x === k);
    return {
      position: "absolute",
      inset: 0,
      display: "flex",
      flexDirection: "column",
      opacity: on ? 1 : 0,
      visibility: on ? "visible" : "hidden",
      pointerEvents: on ? "auto" : "none",
      transform: on ? "none" : `translateX(${i < ti ? -16 : 16}px)`,
      transition: `opacity 160ms linear, transform 200ms ${EASE_OUT}, visibility 0s linear ${on ? "0s" : "160ms"}`,
    };
  };

  const openInObsidian = (rel: string) =>
    void api
      .openInObsidian(vault, joinPath(vault, rel))
      .then(reportObsidianOpen)
      .catch((e) => s.fail(e, "Obsidian 에서 열지 못했습니다"));
  const catName = catLabel(cats);

  return (
    <div style={{ flex: 1, minHeight: 0, display: "flex", background: "#fff" }}>
      {/* ── 왼쪽: 찾기 · 반영 ─────────────────────────────────────────── */}
      <div
        style={{
          flex: "0 0 300px",
          minWidth: 0,
          display: "flex",
          flexDirection: "column",
          borderRight: "1px solid #e6e2da",
          background: "#fbfaf7",
        }}
      >
        <div style={{ padding: "12px 12px 8px", borderBottom: "1px solid #ece8e0" }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
            <span style={{ fontSize: 14, fontWeight: 600 }}>LLM 위키</span>
            <span style={{ ...hint, fontSize: 11 }}>
              {cats.shown.length}페이지 · 업무 {grouped.source?.length ?? 0}건
            </span>
            <span style={{ marginLeft: "auto", display: "flex", gap: 4 }}>
              {/*
                거르는 중이면 그 카테고리의 허브를 연다. 미분류도 안전하다 — 미분류 페이지가 있으면
                미분류 업무가 있고, 그러면 미분류 허브도 있다.
              */}
              <Box
                title={
                  cats.effCat === null
                    ? "Wiki/index.md 를 Obsidian 에서 엽니다"
                    : `‘${catName}’ 허브를 Obsidian 에서 엽니다`
                }
                style={{ ...smallBtn, height: 22, padding: "0 7px" }}
                hover={{ background: "#f2efe9" }}
                onClick={() =>
                  cats.effCat === null
                    ? openInObsidian("Wiki/index.md")
                    : void openCategoryHub(cats.effCat)
                }
              >
                Obsidian
              </Box>
              <Box
                title="탐색기에서 Wiki 폴더를 엽니다"
                style={{ ...smallBtn, height: 22, padding: "0 7px" }}
                hover={{ background: "#f2efe9" }}
                onClick={() => void api.revealPath(joinPath(vault, "Wiki")).catch(() => {})}
              >
                폴더
              </Box>
            </span>
          </div>
          {/*
            제목 줄은 이미 폭이 찼으므로 한 줄을 따로 둔다. 카테고리를 쓰지 않는 Vault 에는 거를
            것이 없다 — 지금 화면 그대로. 미분류만 남았는데 미분류를 고른 채라면(카테고리 관리에서
            모두 미분류로) 전체로 돌아갈 길이 있어야 하므로 그때도 그린다.
          */}
          {pickable && (
            <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 8 }}>
              <span style={{ fontSize: 11, color: "#6a665e" }}>카테고리</span>
              <Select
                // `*` 는 카테고리에 쓸 수 없는 글자라 어떤 키와도 겹치지 않는다.
                value={cats.effCat ?? "*"}
                onChange={(e) => s.set({ wikiCat: e.target.value === "*" ? null : e.target.value })}
                title="카테고리로 거르기 — 괄호는 위키 페이지 수(하위 포함)"
                style={{
                  flex: 1,
                  minWidth: 0,
                  height: 24,
                  padding: "0 4px",
                  border: "1px solid #ddd8cf",
                  borderRadius: 4,
                  background: "#fff",
                  color: "#4e4a43",
                  fontSize: 11.5,
                  outline: "none",
                  cursor: "pointer",
                }}
              >
                <option value="*">전체 ({pages.length})</option>
                {cats.opts.map((o) => (
                  // option 은 앞의 ASCII 공백을 지우므로 들여쓰기는 NBSP 로. 미분류는 맨 끝이다.
                  <option key={o.key} value={o.key}>
                    {`${"\u00a0\u00a0".repeat(o.depth - 1)}${o.name} (${o.count})`}
                  </option>
                ))}
              </Select>
            </div>
          )}
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              const n = shownHits?.length ?? 0;
              if (e.key === "ArrowDown" && n) {
                e.preventDefault();
                setActiveHit((i) => Math.min(n - 1, i + 1));
              } else if (e.key === "ArrowUp" && n) {
                e.preventDefault();
                setActiveHit((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter" && n) {
                e.preventDefault();
                openPage(shownHits![Math.min(activeHit, n - 1)]!.path);
              } else if (e.key === "Escape" && (query || kindFilter)) {
                e.preventDefault();
                e.stopPropagation();
                setQuery("");
                setKindFilter(null);
              }
            }}
            title={'질의 문법: "정확한 구" · -제외어 · kind:절차 · tag:이름 · since:2026-11  —  ↑↓ 로 고르고 Enter 로 열기'}
            placeholder={'위키 검색 — "정확한 구" · -제외 · tag:이름'}
            style={{
              marginTop: 8,
              width: "100%",
              boxSizing: "border-box",
              height: 28,
              border: "1px solid #ddd8cf",
              borderRadius: 5,
              padding: "0 9px",
              fontSize: 12.5,
              outline: "none",
              background: "#fff",
            }}
            focusStyle={{ borderColor: "#3a6fd8", boxShadow: "0 0 0 2px #e6eefc" }}
          />
          {(query.trim() || kindFilter) && kindsPresent.length > 1 && (
            <div className="cf-fade" role="radiogroup" aria-label="유형으로 거르기" style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 7 }}>
              {([null, ...kindsPresent] as (api.WikiKind | null)[]).map((k) => {
                const on = kindFilter === k;
                return (
                  <Box
                    key={k ?? "all"}
                    role="radio"
                    aria-checked={on}
                    tabIndex={0}
                    onClick={() => setKindFilter(k)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setKindFilter(k);
                      }
                    }}
                    className="cf-focus"
                    style={{
                      height: 20,
                      padding: "0 7px",
                      display: "flex",
                      alignItems: "center",
                      borderRadius: 10,
                      fontSize: 11,
                      cursor: "pointer",
                      border: `1px solid ${on ? "#cddcf8" : "#e2ddd3"}`,
                      background: on ? "#eef3fd" : "#fff",
                      color: on ? "#2f5cbb" : "#6a665e",
                      fontWeight: on ? 600 : 400,
                      transition: "background var(--m-quick) linear, border-color var(--m-quick) linear",
                    }}
                  >
                    {k ? KIND_LABEL[k] : "전체"}
                  </Box>
                );
              })}
            </div>
          )}
        </div>

        <div ref={hitList} style={{ flex: 1, minHeight: 0, overflow: "auto" }}>
          {shownHits ? (
            <>
              <div style={head}>검색 결과 {shownHits.length}</div>
              {shownHits.length === 0 &&
                // 전체에서도 없으면 [전체에서 찾기] 는 거르기만 풀고 같은 빈 결과를 보인다.
                (filtering && hits!.length > 0 ? (
                  <div style={{ ...hint, padding: "0 12px" }}>
                    <div>이 카테고리에서 찾지 못했습니다.</div>
                    <Box
                      onClick={() => s.set({ wikiCat: null })}
                      style={{ ...smallBtn, display: "inline-flex", marginTop: 6 }}
                      hover={{ background: "#f2efe9" }}
                    >
                      전체에서 찾기
                    </Box>
                  </div>
                ) : (
                  <div style={{ ...hint, padding: "0 12px" }}>찾지 못했습니다.</div>
                ))}
              {shownHits.map((h, i) => {
                const on = open === h.path;
                const kb = i === activeHit;
                return (
                  <Box
                    key={h.path}
                    data-hit={i}
                    onClick={() => openPage(h.path)}
                    onMouseEnter={() => setActiveHit(i)}
                    className="cf-enter"
                    style={{
                      padding: "6px 12px",
                      cursor: "pointer",
                      background: on ? "#eef3fd" : kb ? "#f4f1ec" : "transparent",
                      borderLeft: `2px solid ${kb ? "#3a6fd8" : "transparent"}`,
                      animationDelay: `${Math.min(i, 10) * 18}ms`,
                    }}
                    hover={{ background: on ? "#eef3fd" : "#f2efe9" }}
                  >
                    <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <KindChip kind={h.kind} />
                      <span style={{ fontSize: 12.5, fontWeight: 500, minWidth: 0 }}>{h.title}</span>
                      {h.updated && (
                        <span style={{ marginLeft: "auto", fontSize: 10.5, color: "#a09a8f", flex: "0 0 auto" }}>
                          {h.updated.slice(0, 10)}
                        </span>
                      )}
                    </div>
                    {h.lines?.length ? (
                      h.lines.map((parts, j) => <HitLine key={j} parts={parts} />)
                    ) : (
                      <div style={{ ...hint, fontSize: 11, marginTop: 2 }}>{h.snippet}</div>
                    )}
                  </Box>
                );
              })}
            </>
          ) : (
            <>
            {recent.some((r) => pages.some((p) => p.path === r)) && (
              <div>
                <div style={head}>최근 본 페이지</div>
                {recent
                  .map((r) => pages.find((p) => p.path === r))
                  .filter((p): p is api.WikiPageMeta => !!p)
                  .map((p) => (
                    <Box
                      key={p.path}
                      title={p.summary}
                      onClick={() => openPage(p.path)}
                      style={{
                        padding: "3px 12px 3px 14px",
                        fontSize: 12.5,
                        cursor: "pointer",
                        display: "flex",
                        gap: 6,
                        alignItems: "center",
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        background: open === p.path ? "#eef3fd" : "transparent",
                        color: open === p.path ? "#2f5cbb" : "#23211e",
                      }}
                      hover={{ background: open === p.path ? "#eef3fd" : "#f2efe9" }}
                    >
                      <KindChip kind={p.kind} />
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{p.title}</span>
                    </Box>
                  ))}
              </div>
            )}
            {ORDER.filter((k) => grouped[k]?.length).map((k) => (
              <div key={k}>
                <Box
                  onClick={() => setCollapsed((c) => ({ ...c, [k]: !c[k] }))}
                  style={{ ...head, display: "flex", gap: 6, cursor: "pointer" }}
                >
                  <span style={{ width: 8 }}>{collapsed[k] ? "▸" : "▾"}</span>
                  <span>{KIND_LABEL[k]}</span>
                  <span style={{ fontWeight: 400 }}>{grouped[k]!.length}</span>
                </Box>
                {!collapsed[k] &&
                  grouped[k]!.map((p) => (
                    <Box
                      key={p.path}
                      title={p.summary}
                      onClick={() => openPage(p.path)}
                      style={{
                        padding: "3px 12px 3px 26px",
                        fontSize: 12.5,
                        cursor: "pointer",
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        background: open === p.path ? "#eef3fd" : "transparent",
                        color: open === p.path ? "#2f5cbb" : "#23211e",
                      }}
                      hover={{ background: open === p.path ? "#eef3fd" : "#f2efe9" }}
                    >
                      {p.title}
                    </Box>
                  ))}
              </div>
            ))}
            </>
          )}
          {!shownHits && pages.length === 0 && (
            <div style={{ ...hint, padding: "10px 12px" }}>아직 위키 페이지가 없습니다.</div>
          )}
        </div>

        {/* ── 반영 ─────────────────────────────────────────────────────── */}
        <div
          style={{
            borderTop: "1px solid #ece8e0",
            maxHeight: "42%",
            overflow: "auto",
            flex: "0 0 auto",
          }}
        >
          <div style={{ ...head, display: "flex", alignItems: "center", gap: 6 }}>
            {w.running && <AiSignal size={6} />}
            <span>반영</span>
            <span style={{ fontWeight: 400 }}>
              대기 <Roll value={pending.length} cls="cf-bump" style={{ fontFamily: "'Roboto Mono',monospace" }} />
            </span>
            {progress && progress.total > 0 && (
              <span style={{ fontFamily: "'Roboto Mono',monospace", fontWeight: 500, color: AI.fg }}>
                {Math.min(progress.done + 1, progress.total)}/{progress.total}
              </span>
            )}
          </div>
          {progress && progress.total > 0 && (
            <div style={{ padding: "2px 12px 6px" }}>
              <AiRail pct={progress.done / progress.total} />
            </div>
          )}
          <div style={{ padding: "0 12px 8px", display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
              <Box
                role="button"
                aria-disabled={!canIngest}
                title={waiting.map((t) => t.title).join("\n")}
                style={{
                  ...smallBtn,
                  color: canIngest ? AI.fg : TEXT.off,
                  border: `1px solid ${canIngest ? AI.bd : "#e6e2da"}`,
                  background: canIngest ? "#fff" : "#f7f5f1",
                  cursor: canIngest ? "pointer" : "default",
                  fontWeight: 600,
                }}
                hover={canIngest ? { background: AI.bg } : undefined}
                onClick={() => {
                  if (canIngest) w.enqueuePending();
                }}
              >
                {w.running && !waiting.length ? "반영 중" : `모두 반영 (${waiting.length})`}
              </Box>
              {w.running && (
                <Box style={smallBtn} hover={{ background: "#f2efe9" }} onClick={() => w.cancel()}>
                  취소
                </Box>
              )}
              {finished.length > 0 && !w.running && (
                <Box
                  style={smallBtn}
                  hover={{ background: "#f2efe9" }}
                  onClick={() => w.clearFinished()}
                >
                  결과 지우기
                </Box>
              )}
            </div>
            {learnItems.length > 0 && (
              // 파일 학습은 따로 도는 큐다 — 여기서는 한 줄로만 보이고, 누르면 [파일 학습] 탭으로 간다.
              <Box
                role="button"
                onClick={() => pick("learn")}
                title="파일 학습 진행 보기 — 업무 반영과 따로 돈다"
                style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, color: AI.fg, cursor: "pointer", padding: "2px 0" }}
                hover={{ color: TEXT.ink }}
              >
                {learnRunning && <AiSignal size={5} />}
                <span>파일 학습</span>
                <span style={{ fontFamily: "'Roboto Mono',monospace", fontWeight: 600 }}>
                  {learnDone}/{learnWork}
                </span>
                {learnPaused && learnOpen > 0 && <span style={{ color: TEXT.sub }}>· 일시정지</span>}
                <span style={{ marginLeft: "auto" }}>▸</span>
              </Box>
            )}
            <div style={{ ...hint, fontSize: 11 }}>
              {ingest.run
                ? `${ingest.name} · ${ingest.modelLabel} · ${depthText}`
                : ingest.via === "route"
                  ? `지정한 반영 연결(${ingest.name})을 지금 쓸 수 없습니다`
                  : "반영에 쓸 AI 연결이 없습니다 — 설정 → 기능별 AI 연결"}
            </div>
            {[...active, ...finished].map((q) => (
              <div key={q.taskId} className="cf-enter" style={{ fontSize: 11.5, lineHeight: 1.5 }}>
                <Roll
                  value={STATE_LABEL[q.state]}
                  style={{ color: STATE_COLOR[q.state], marginRight: 6, fontWeight: 600 }}
                />
                <span>{q.title}</span>
                {q.state === "running" && q.step && (
                  <span>
                    {" · "}
                    <AiStep>{q.step}</AiStep>
                  </span>
                )}
                {q.state === "done" && (
                  <span style={{ color: "#6a665e" }}> · 페이지 {q.written ?? 0}장</span>
                )}
                {q.state === "failed" && (
                  <div style={{ color: "#c04a4a", fontSize: 11, display: "flex", gap: 6 }}>
                    <span style={{ flex: 1, minWidth: 0, wordBreak: "break-word" }}>{q.error}</span>
                    <Box
                      style={{ color: "#2f5cbb", cursor: "pointer", flex: "0 0 auto" }}
                      onClick={() => w.enqueue(q.taskId, q.title)}
                    >
                      다시
                    </Box>
                  </div>
                )}
              </div>
            ))}
            {(w.status?.logTail.length ?? 0) > 0 && (
              <div style={{ marginTop: 4 }}>
                <div style={{ ...hint, fontSize: 11, fontWeight: 600 }}>최근 기록</div>
                {w.status!.logTail.slice(0, 5).map((l, i) => (
                  <div
                    key={i}
                    title={l}
                    style={{
                      ...hint,
                      fontSize: 11,
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    }}
                  >
                    {l}
                  </div>
                ))}
              </div>
            )}
            {w.error && <div style={{ ...hint, color: "#c04a4a" }}>{w.error}</div>}
          </div>
        </div>
      </div>

      {/* ── 오른쪽: 읽기 ───────────────────────────────────────────────── */}
      <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
        <div
          role="tablist"
          style={{
            position: "relative",
            flex: "0 0 auto",
            display: "flex",
            gap: 2,
            padding: "6px 10px 0",
            borderBottom: "1px solid #e6e2da",
            background: "#fff",
          }}
        >
          {TABS.map(([k, label]) => (
            <Box
              key={k}
              ref={(el) => {
                tabEls.current[k] = el;
              }}
              role="tab"
              aria-selected={tab === k}
              onClick={() => pick(k)}
              style={{
                padding: "5px 12px 7px",
                fontSize: 12.5,
                cursor: "pointer",
                color: tab === k ? TEXT.ink : TEXT.sub,
                fontWeight: tab === k ? 600 : 400,
              }}
              hover={tab === k ? undefined : { color: TEXT.ink }}
            >
              {label}
              {k === "learn" && learnOpen > 0 && (
                <span style={{ marginLeft: 5, fontFamily: "'Roboto Mono',monospace", fontSize: 11, color: AI.fg, fontWeight: 600 }}>
                  {learnOpen}
                </span>
              )}
            </Box>
          ))}
          {bar && (
            <span
              aria-hidden
              className="cf-mv"
              style={{
                position: "absolute",
                left: 0,
                bottom: -1,
                height: 2,
                width: bar.w,
                background: "#3a6fd8",
                transform: `translateX(${bar.x}px)`,
                transition: `transform 200ms ${EASE_OUT}, width 200ms ${EASE_OUT}`,
              }}
            />
          )}
          {tab === "page" && open && (
            <Box
              onClick={() => setOpen(null)}
              className="cf-fade"
              style={{
                marginLeft: "auto",
                alignSelf: "center",
                marginBottom: 2,
                fontSize: 11.5,
                color: TEXT.sub,
                cursor: "pointer",
                padding: "2px 7px",
                borderRadius: 4,
              }}
              hover={{ background: "#f2efe9", color: TEXT.ink }}
            >
              처음으로
            </Box>
          )}
        </div>
        {/*
          묻기 패널은 다른 탭에서도 내리지 않는다 — 대화가 이 패널의 상태라서, 인용 칩을 눌러
          페이지를 읽으러 가는 순간 대화가 사라지면 이어서 물을 수 없다. 받는 중인 답도 그대로
          흘러 들어온다. 위키 화면을 떠나면(다른 화면) 이 화면째 내려가며 대화도 끝난다. 페이지 ·
          점검 패널도 같은 이유로 남겨 둔다(`panel`).
        */}
        <div style={{ position: "relative", flex: 1, minHeight: 0, overflow: "hidden" }}>
          <div className="cf-mv" style={panel("page")} aria-hidden={tab !== "page"}>
            <PagePanel
              path={open}
              onOpen={openPage}
              cats={cats}
              quote={quote && quote.path === open ? quote : null}
              onCorrect={setCorrect}
              onGone={() => setOpen(null)}
            />
          </div>
          <div className="cf-mv" style={panel("ask")} aria-hidden={tab !== "ask"}>
            <AskPanel
              onOpen={openPage}
              cats={cats}
              onQuote={openQuote}
              onCorrect={(c) =>
                setCorrect({ wrong: "", paths: c.paths, context: `질문: ${c.question}\n\n답: ${c.answer}`, from: "answer" })
              }
            />
          </div>
          {lintSeen && (
            <div className="cf-mv" style={panel("lint")} aria-hidden={tab !== "lint"}>
              <LintPanel onOpen={openPage} onCorrect={setCorrect} />
            </div>
          )}
          <div className="cf-mv" style={panel("learn")} aria-hidden={tab !== "learn"}>
            <LearnPanel onOpen={openPage} />
          </div>
          {/* 정정 — 오른쪽에서 미끄러져 들어와 지금 패널 위에 덮인다. 닫으면 보던 패널 그대로. */}
          {correct && (
            <CorrectPanel
              key={JSON.stringify(correct)}
              init={correct}
              onClose={() => setCorrect(null)}
              onOpen={(p) => {
                openPage(p);
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
