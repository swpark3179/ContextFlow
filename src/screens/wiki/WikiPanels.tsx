import { useEffect, useMemo, useRef, useState } from "react";
import { Box, BusyLabel, Span, Spinner } from "../../lib/ui";
import { AI, VIOLET } from "../../lib/design";
import { joinPath } from "../../lib/format";
import { mdParse, splitFrontmatter } from "../../lib/markdown";
import * as api from "../../lib/api";
import { label } from "../../lib/category";
import { pageChips, type WikiCategoryView } from "../../lib/wiki/categories";
import { backlinks, closestPage, relatedPages, resolveLink } from "../../lib/wiki/links";
import { aiLint } from "../../lib/wiki/pipeline";
import { findTextRange, paintRange } from "../../lib/textHighlight";
import { EditPane, HistoryPane, RenameDelete, toolBtn } from "./PageTools";
import type { CorrectInit } from "./CorrectPanel";
import type { AiLintIssue } from "../../lib/wiki/prompts";
import MarkdownView, { WikiLinkContext, type WikiLinks } from "../../components/MarkdownView";
import { CategoryChip } from "../../components/CategoryPicker";
import { isArchived, reportObsidianOpen, useStore } from "../../store/useStore";
import { routeInfo, useAi } from "../../store/aiStore";
import { useWiki } from "../../store/wikiStore";

export const KIND_LABEL: Record<api.WikiKind, string> = {
  procedure: "절차",
  topic: "주제",
  entity: "시스템·도구",
  source: "업무 소스",
  answer: "질의 답변",
  ledger: "인라인 기록",
};

export const KIND_COLOR: Record<api.WikiKind, { fg: string; bg: string }> = {
  procedure: { fg: "#256b47", bg: "#e9f4ee" },
  topic: { fg: "#2f5cbb", bg: "#eef3fd" },
  entity: { fg: "#8f5d17", bg: "#fbf3e4" },
  source: { fg: "#6a665e", bg: "#f0ede7" },
  answer: { fg: "#5a44b4", bg: "#f4f0fd" },
  ledger: { fg: "#2f6f80", bg: "#e8f3f5" },
};

export function KindChip({ kind }: { kind: api.WikiKind }) {
  const c = KIND_COLOR[kind] ?? KIND_COLOR.topic;
  return (
    <span
      style={{
        flex: "0 0 auto",
        fontSize: 11,
        color: c.fg,
        background: c.bg,
        borderRadius: 3,
        padding: "1px 5px",
        whiteSpace: "nowrap",
      }}
    >
      {KIND_LABEL[kind] ?? kind}
    </span>
  );
}

export const smallBtn: React.CSSProperties = {
  height: 24,
  padding: "0 10px",
  display: "flex",
  alignItems: "center",
  borderRadius: 4,
  border: "1px solid #e0dcd4",
  background: "#fff",
  color: "#4e4a43",
  fontSize: 11.5,
  cursor: "pointer",
  whiteSpace: "nowrap",
};

const hint: React.CSSProperties = { fontSize: 11.5, color: "#6a665e", lineHeight: 1.6 };
const TEXT_WARN = "#8f5d17";

/** 안정된 빈 목록 — 스토어 셀렉터의 기본값으로 쓴다. */
export const NO_PAGES: api.WikiPageMeta[] = [];

/**
 * 위키 화면의 카테고리 계산(`wikiCategoryView`). 화면이 전체 업무 · 페이지로 한 번 만들어 패널에
 * 넘긴다 — 패널마다 다시 세지 않게.
 */
export type WikiCats = WikiCategoryView<api.WikiPageMeta>;

/**
 * 카테고리 키 `key`(기본은 거르는 카테고리)의 표시 이름(`a › b`, 미분류는 `미분류`). `null` 이면
 * (거르지 않으면) `null`. 철자는 전체 업무 기준 노드의 것이다 — 허브 노트의 이름과 같다.
 */
export function catLabel(cats: WikiCats, key: string | null = cats.effCat): string | null {
  if (key === null) return null;
  return label(key === "" ? null : (cats.byKey.get(key)?.path ?? key));
}

/** 업무 id → 지금 경로의 업무. 보관 'move' 로 옮겨졌어도 id 로 찾는다. */
export function useTaskById() {
  const tasks = useStore((s) => s.tasks);
  return useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);
}

/** 위키링크의 이동과 표시 — 업무 소스 링크는 업무 id 대신 그 업무의 제목을 보인다. */
export function wikiLinks(pages: api.WikiPageMeta[], open: (target: string) => void): WikiLinks {
  return {
    open,
    label: (t) => {
      const p = resolveLink(t, pages);
      return p?.kind === "source" ? p.title : null;
    },
  };
}

/**
 * 원본 업무를 연다. 보관된 업무는 보관함 안에서(`peekArchived`), 그 뒤 재개된 업무는
 * 워크스페이스에서 연다 — 살아 있는 업무를 보관함 상세로 열면 [재개] 버튼이 뜨는 엉뚱한
 * 화면이 된다.
 */
export function openTask(task: api.TaskMeta) {
  const s = useStore.getState();
  if (isArchived(task, s.settings.archDays)) void s.peekArchived(task.folder);
  else void s.selectTask(task.folder);
}

/**
 * 페이지 보기. 위키링크를 누르면 그 페이지로 간다(`WikiLinkContext`). 소스 페이지는 원본
 * 업무로 가는 [원본 업무 열기] 를, 다른 페이지는 근거가 된 업무 목록을 함께 보여 준다 —
 * "위키에서 필요한 과거 업무를 찾는다" 는 이 두 길이다.
 *
 * `cats` 는 첫 화면의 목록과 카테고리 칩에만 쓴다. 링크 풀이 · 근거 업무는 카테고리로 거르지
 * 않은 전체 페이지로 한다 — 거른 채로 풀면 다른 카테고리 페이지로 가는 링크가 깨져 보인다.
 */
export function PagePanel({
  path,
  onOpen,
  cats,
  quote,
  onCorrect,
  onGone,
}: {
  path: string | null;
  onOpen: (path: string) => void;
  cats: WikiCats;
  /** AI 답의 근거 문장 — 이 페이지에서 찾아 칠하고 그 자리로 굴린다. */
  quote?: { text: string; n: number } | null;
  /** 잘못 적힌 내용을 정정한다(문장을 고른 채로). */
  onCorrect?: (init: CorrectInit) => void;
  /** 페이지를 지웠다 — 첫 화면으로. */
  onGone?: () => void;
}) {
  const s = useStore();
  const status = useWiki((w) => w.status);
  const pages = status?.pages ?? [];
  const meta = pages.find((p) => p.path === path) ?? null;
  const byId = useTaskById();
  /**
   * 그리고 있는 본문과 그 페이지. 다른 페이지를 열면 새 글이 올 때까지 앞 페이지를 흐리게 남겨 둔다 —
   * 예전에는 비웠다가 채워서 그 사이 "빈 문서입니다" 가 한 번 번쩍였다.
   */
  const [content, setContent] = useState<{ path: string; text: string; hash: string } | null>(null);
  /** 보기 · 고치기 · 이전 판. 다른 페이지를 열면 보기로 돌아간다. */
  const [mode, setMode] = useState<"view" | "edit" | "history">("view");
  const [more, setMore] = useState(false);
  /** 고른 문장 — 그 아래 [이 내용 정정] 이 뜬다. */
  const [sel, setSel] = useState<{ text: string; x: number; y: number } | null>(null);
  useEffect(() => {
    setMode("view");
    setMore(false);
    setSel(null);
  }, [path]);
  const [error, setError] = useState<{ path: string; msg: string } | null>(null);

  useEffect(() => {
    let alive = true;
    setError(null);
    // 처음 화면으로 돌아갔다 — 다음에 여는 페이지 앞에 이 글을 흐리게 깔 이유가 없다.
    if (!path) {
      setContent(null);
      return;
    }
    void api
      .wikiReadPages(s.settings.vault, [path])
      .then((r) => alive && setContent({ path, text: r[0]?.content ?? "", hash: r[0]?.hash ?? "" }))
      .catch((e) => alive && setError({ path, msg: api.errMessage(e) }));
    return () => {
      alive = false;
    };
    // 페이지를 다시 반영하면 해시가 바뀐다 — 그때도 다시 읽는다.
  }, [path, meta?.hash, s.settings.vault]);

  const blocks = useMemo(
    () => (content === null ? [] : mdParse(splitFrontmatter(content.text).body)),
    [content],
  );
  /** 본문을 그린 상자 — 근거 문장을 찾는다. */
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [quoteMiss, setQuoteMiss] = useState(false);
  useEffect(() => {
    setQuoteMiss(false);
    if (!quote || !content || content.path !== path) {
      paintRange("cf-quote", null);
      return;
    }
    // 그린 다음 프레임에 찾는다(마크다운 뷰어가 막 붙었다).
    const raf = requestAnimationFrame(() => {
      const root = bodyRef.current;
      const range = root ? findTextRange(root, quote.text) : null;
      paintRange("cf-quote", range);
      if (!range) {
        setQuoteMiss(true);
        return;
      }
      const el = range.startContainer.parentElement;
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
      // 칠한 줄이 한 번 빛난다 — 어디가 근거인지 눈이 따라가게.
      const line = el?.closest("p, li, td, h1, h2, h3, h4, blockquote") as HTMLElement | null;
      if (line) {
        line.classList.remove("cf-flash");
        void line.offsetWidth;
        line.classList.add("cf-flash");
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [quote?.n, quote?.text, content, path]);
  // 페이지를 떠나면 칠한 것을 지운다.
  useEffect(() => () => void paintRange("cf-quote", null), []);
  /** 새 페이지의 글을 기다리는 중(앞 페이지가 흐리게 남아 있다). */
  const waiting = !!path && content?.path !== path && error?.path !== path;

  const follow = (target: string) => {
    const hit = resolveLink(target, pages);
    if (hit) onOpen(hit.path);
    else s.toast("위키에 없는 페이지입니다", target, "#a8a29a");
  };

  if (!path) return <Welcome onOpen={onOpen} cats={cats} />;

  const task = meta?.taskId ? byId.get(meta.taskId) : undefined;
  const backing = (meta?.sources ?? [])
    .filter((id) => id !== meta?.taskId)
    .map((id) => ({ id, page: pages.find((p) => p.kind === "source" && p.taskId === id) }));
  // 카테고리를 쓰지 않는 Vault 에는 칩을 달지 않는다 — 모든 페이지에 `미분류` 하나씩 붙을 뿐이다.
  const cat = meta && cats.hasCats ? pageChips(meta, cats.idx, cats.byKey) : null;
  // 이 페이지를 가리키는 문서(역링크)와 같은 근거 업무 · 태그를 나눈 관련 페이지 — 링크를 따라 위키를 넓혀 읽는 길.
  const inbound = meta ? backlinks(meta, pages) : [];
  const related = meta ? relatedPages(meta, pages) : [];

  return (
    <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
      <div
        style={{
          flex: "0 0 auto",
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "8px 14px",
          borderBottom: "1px solid #e6e2da",
          background: "#faf9f6",
        }}
      >
        {meta && <KindChip kind={meta.kind} />}
        {cat && cat.chips.length > 0 && (
          // 칩을 누르면 왼쪽 목록을 그 카테고리로 거른다. 칩의 키는 늘 이 페이지를 포함하므로
          // 열린 페이지는 그대로 둔다.
          <span style={{ display: "flex", gap: 4, minWidth: 0, flex: "0 1 auto" }}>
            {cat.chips.map((c) => (
              <CategoryChip
                key={c.key}
                category={c.path}
                onClick={() => s.set({ wikiCat: c.key })}
                title="이 카테고리로 거르기"
                caret={false}
              />
            ))}
            {cat.rest.length > 0 && (
              <span
                title={[...cat.chips, ...cat.rest].map((c) => label(c.path)).join("\n")}
                style={{
                  flex: "0 0 auto",
                  fontSize: 11,
                  lineHeight: "16px",
                  color: "#6a665e",
                  whiteSpace: "nowrap",
                }}
              >
                외 {cat.rest.length}
              </span>
            )}
          </span>
        )}
        <span style={{ fontSize: 12.5, fontWeight: 600, minWidth: 0, flex: 1 }}>
          {meta?.title ?? path}
          {meta?.updated && (
            <span style={{ fontWeight: 400, color: "#6a665e", marginLeft: 8, fontSize: 11 }}>
              갱신 {meta.updated}
            </span>
          )}
        </span>
        {meta?.kind === "source" && (
          <Box
            style={{
              ...smallBtn,
              border: `1px solid ${task ? "#e0d6f8" : "#e0dcd4"}`,
              color: task ? "#5a44b4" : "#b5afa2",
              cursor: task ? "pointer" : "default",
            }}
            title={task ? task.relFolder : "원본 업무를 찾지 못했습니다(삭제되었거나 id 가 바뀜)"}
            hover={task ? { background: "#f4f0fd" } : undefined}
            onClick={() => task && openTask(task)}
          >
            원본 업무 열기
          </Box>
        )}
        {meta && content?.path === path && (
          <span style={{ display: "inline-flex", gap: 4 }}>
            <Box
              role="button"
              tabIndex={0}
              aria-pressed={mode === "edit"}
              style={{ ...toolBtn, ...(mode === "edit" ? { background: "#eef3fd", borderColor: "#cddcf8", color: "#2f5cbb" } : {}) }}
              hover={mode === "edit" ? undefined : { background: "#f2efe9" }}
              title="이 페이지를 앱 안에서 고칩니다(지금 판은 이전 판으로 남습니다)"
              onClick={() => setMode(mode === "edit" ? "view" : "edit")}
            >
              고치기
            </Box>
            <Box
              role="button"
              tabIndex={0}
              aria-pressed={mode === "history"}
              style={{ ...toolBtn, ...(mode === "history" ? { background: "#eef3fd", borderColor: "#cddcf8", color: "#2f5cbb" } : {}) }}
              hover={mode === "history" ? undefined : { background: "#f2efe9" }}
              title="이전 판 — 바뀐 줄을 보고 되돌립니다"
              onClick={() => setMode(mode === "history" ? "view" : "history")}
            >
              기록
            </Box>
            {onCorrect && (
              <Box
                role="button"
                tabIndex={0}
                style={{ ...toolBtn, color: "#8f5d17", borderColor: "#eeddc0" }}
                hover={{ background: "#fbf3e6" }}
                title="잘못 적힌 내용을 바로잡습니다 — 같은 내용을 담은 다른 페이지도 함께(본문에서 문장을 골라도 됩니다)"
                onClick={() => onCorrect({ wrong: window.getSelection()?.toString().trim() ?? "", paths: [path], from: "page" })}
              >
                정정
              </Box>
            )}
            <Box
              role="button"
              tabIndex={0}
              aria-expanded={more}
              aria-label="이름 바꾸기 · 지우기"
              style={toolBtn}
              hover={{ background: "#f2efe9" }}
              onClick={() => setMore((v) => !v)}
            >
              ⋯
            </Box>
          </span>
        )}
        <Box
          style={smallBtn}
          hover={{ background: "#f2efe9" }}
          onClick={() =>
            void api
              .openInObsidian(s.settings.vault, joinPath(s.settings.vault, `Wiki/${path}`))
              .then(reportObsidianOpen)
              .catch((e) => s.fail(e, "Obsidian 에서 열지 못했습니다"))
          }
        >
          Obsidian
        </Box>
      </div>
      {more && meta && content?.path === path && (
        <RenameDelete
          meta={meta}
          content={content}
          onRenamed={(p) => {
            setMore(false);
            onOpen(p);
          }}
          onDeleted={() => {
            setMore(false);
            onGone?.();
          }}
          onClose={() => setMore(false)}
        />
      )}
      {meta?.edited && (
        <div style={{ ...hint, padding: "4px 14px", borderBottom: "1px solid #f4f1ec", color: TEXT_WARN }}>
          사람이 고친 업무 소스입니다 — 다시 반영해도 고친 내용을 유지하며 합칩니다.
        </div>
      )}
      {meta?.summary && (
        <div style={{ ...hint, padding: "6px 14px", borderBottom: "1px solid #f4f1ec" }}>
          {meta.summary}
        </div>
      )}
      {backing.length > 0 && (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 4,
            alignItems: "center",
            padding: "6px 14px",
            borderBottom: "1px solid #f4f1ec",
          }}
        >
          <span style={{ ...hint, marginRight: 4 }}>근거 업무 {backing.length}건</span>
          {backing.map(({ id, page }) => (
            <Box
              key={id}
              title={id}
              style={{
                fontSize: 11.5,
                border: "1px solid #e6e2da",
                borderRadius: 4,
                padding: "1px 7px",
                background: "#fdfcfa",
                color: page ? "#2f5cbb" : "#a09a8f",
                cursor: page ? "pointer" : "default",
              }}
              hover={page ? { borderColor: "#cddcf8" } : undefined}
              onClick={() => page && onOpen(page.path)}
            >
              {page?.title ?? byId.get(id)?.title ?? id}
            </Box>
          ))}
        </div>
      )}
      {(inbound.length > 0 || related.length > 0) && (
        <div
          className="cf-fade"
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 4,
            alignItems: "center",
            padding: "6px 14px",
            borderBottom: "1px solid #f4f1ec",
          }}
        >
          {inbound.length > 0 && (
            <span style={{ ...hint, marginRight: 2 }} title="이 페이지를 링크하는 문서">
              ← 가리키는 문서 {inbound.length}
            </span>
          )}
          {inbound.map((p) => (
            <LinkChip key={p.path} page={p} onOpen={onOpen} />
          ))}
          {related.length > 0 && (
            <span style={{ ...hint, margin: inbound.length ? "0 2px 0 8px" : "0 2px 0 0" }} title="같은 근거 업무 · 태그를 나눈 페이지">
              관련 {related.length}
            </span>
          )}
          {related.map((p) => (
            <LinkChip key={p.path} page={p} onOpen={onOpen} dashed />
          ))}
        </div>
      )}
      {error?.path === path && <div style={{ ...hint, color: "#c04a4a", padding: 14 }}>{error.msg}</div>}
      {mode === "edit" && meta && content?.path === path ? (
        <EditPane key={content.hash} meta={meta} content={content} onDone={() => setMode("view")} />
      ) : mode === "history" && meta && content?.path === path ? (
        <HistoryPane key={content.hash} meta={meta} content={content} onDone={() => setMode("view")} />
      ) : content ? (
        <div
          // 새 글이 오면 다시 마운트해 들어오게 한다. 같은 페이지를 다시 읽은 것(해시 변경)이면 그대로 —
          // 읽던 스크롤 자리를 지킨다.
          key={content.path}
          className="cf-fade"
          style={{
            flex: 1,
            minHeight: 0,
            display: "flex",
            flexDirection: "column",
            opacity: waiting ? 0.45 : 1,
            transition: "opacity 140ms linear",
            pointerEvents: waiting ? "none" : undefined,
          }}
        >
          {quote && quoteMiss && (
            <div className="cf-fade" style={{ ...hint, padding: "6px 14px", background: "#fffbea", borderBottom: "1px solid #f3e7b5" }}>
              근거 문장을 이 페이지에서 그대로 찾지 못했습니다 — “{quote.text}”
            </div>
          )}
          <div
            ref={bodyRef}
            onMouseUp={() => {
              if (!onCorrect) return;
              const sl = window.getSelection();
              const text = sl?.toString().trim() ?? "";
              if (!sl || sl.rangeCount === 0 || text.length < 2 || text.length > 400 || !bodyRef.current?.contains(sl.anchorNode)) {
                setSel(null);
                return;
              }
              const r = sl.getRangeAt(0).getBoundingClientRect();
              setSel({ text, x: r.left + r.width / 2, y: r.bottom + 6 });
            }}
            onScroll={() => setSel(null)}
            onMouseDown={() => setSel(null)}
            style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}
          >
            <WikiLinkContext.Provider value={wikiLinks(pages, follow)}>
              <MarkdownView blocks={blocks} />
            </WikiLinkContext.Provider>
          </div>
          {sel && onCorrect && (
            <Box
              role="button"
              tabIndex={0}
              className="cf-pop"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onCorrect({ wrong: sel.text, paths: [path], from: "page" });
                setSel(null);
              }}
              style={{
                position: "fixed",
                left: sel.x,
                top: sel.y,
                transform: "translateX(-50%)",
                zIndex: 40,
                height: 26,
                padding: "0 10px",
                display: "flex",
                alignItems: "center",
                gap: 5,
                borderRadius: 13,
                background: "#23211e",
                color: "#fff",
                fontSize: 11.5,
                fontWeight: 600,
                boxShadow: "0 4px 14px rgba(35,33,30,.25)",
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
              hover={{ background: "#3a3630" }}
            >
              ✎ 이 내용 정정
            </Box>
          )}
        </div>
      ) : (
        waiting && (
          <div style={{ ...hint, padding: "14px 20px", display: "flex", alignItems: "center", gap: 7 }}>
            <Spinner />
            페이지를 읽는 중
          </div>
        )
      )}
    </div>
  );
}

/** 다른 페이지로 가는 칩 — 역링크(실선) · 관련 페이지(점선). */
function LinkChip({ page, onOpen, dashed }: { page: api.WikiPageMeta; onOpen: (path: string) => void; dashed?: boolean }) {
  const c = KIND_COLOR[page.kind] ?? KIND_COLOR.topic;
  return (
    <Box
      role="link"
      tabIndex={0}
      title={page.summary || page.title}
      onClick={() => onOpen(page.path)}
      onKeyDown={(e) => {
        if (e.key === "Enter") onOpen(page.path);
      }}
      className="cf-focus"
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        fontSize: 11.5,
        border: `1px ${dashed ? "dashed" : "solid"} #e2ddd3`,
        borderRadius: 4,
        padding: "1px 7px",
        background: "#fdfcfa",
        color: "#2f5cbb",
        cursor: "pointer",
        maxWidth: 220,
      }}
      hover={{ borderColor: "#cddcf8", background: "#f7f9fe" }}
    >
      <span aria-hidden style={{ width: 6, height: 6, borderRadius: 2, background: c.fg, opacity: 0.6, flex: "0 0 6px" }} />
      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{page.title}</span>
    </Box>
  );
}

/**
 * 페이지를 고르지 않았을 때 — 위키가 무엇이고 지금 얼마나 쌓였는지. 카테고리로 거르는 중이면
 * 절차 · 최근 갱신도 그 카테고리의 페이지에서 고르고, 첫 줄에 그 사실과 푸는 길을 둔다.
 */
function Welcome({ onOpen, cats }: { onOpen: (path: string) => void; cats: WikiCats }) {
  const set = useStore((s) => s.set);
  const pages = cats.shown;
  const catName = catLabel(cats);
  const procedures = pages.filter((p) => p.kind === "procedure").slice(0, 12);
  const recent = [...pages].sort((a, b) => b.updated.localeCompare(a.updated)).slice(0, 8);
  return (
    <div style={{ flex: 1, minHeight: 0, overflow: "auto", padding: "18px 22px" }}>
      {catName !== null && (
        <div style={{ ...hint, marginBottom: 8 }}>
          ‘{catName}’ 카테고리의 페이지만 봅니다 ·{" "}
          <Span
            onClick={() => set({ wikiCat: null })}
            style={{ color: "#3a6fd8", cursor: "pointer", whiteSpace: "nowrap" }}
            hover={{ textDecoration: "underline" }}
          >
            전체 보기
          </Span>
        </div>
      )}
      <div style={{ fontSize: 15, fontWeight: 600 }}>LLM 위키</div>
      <div style={{ ...hint, marginTop: 6, maxWidth: 640 }}>
        완료한 업무를 AI 가 읽어 위키 페이지로 정리합니다 — 업무마다 소스 페이지 한 장, 여러
        업무에서 배운 것은 절차 · 주제 · 시스템 페이지로 합쳐집니다. 원본 업무 폴더는 건드리지
        않고, 모든 페이지는 Vault 의 <code>Wiki/</code> 폴더에 마크다운으로 있어 Obsidian
        그래프로도 볼 수 있습니다. 왼쪽에서 검색하거나 [AI에게 묻기] 로 과거 업무를 찾으세요.
      </div>
      {pages.length === 0 ? (
        <div style={{ ...hint, marginTop: 16 }}>
          아직 페이지가 없습니다. 업무를 [완료] 하면 자동으로 반영되고(설정에서 끌 수 있습니다),
          이미 보관된 업무는 왼쪽의 [모두 반영] 으로 한 번에 반영할 수 있습니다.
        </div>
      ) : (
        <div style={{ display: "flex", gap: 24, marginTop: 18, flexWrap: "wrap" }}>
          <PageList title="절차" pages={procedures} onOpen={onOpen} />
          <PageList title="최근 갱신" pages={recent} onOpen={onOpen} />
        </div>
      )}
    </div>
  );
}

function PageList({
  title,
  pages,
  onOpen,
}: {
  title: string;
  pages: api.WikiPageMeta[];
  onOpen: (path: string) => void;
}) {
  if (!pages.length) return null;
  return (
    <div style={{ minWidth: 260, flex: 1, maxWidth: 420 }}>
      <div style={{ fontSize: 12, fontWeight: 600, color: "#6a665e", marginBottom: 6 }}>{title}</div>
      {pages.map((p) => (
        <Box
          key={p.path}
          onClick={() => onOpen(p.path)}
          style={{ padding: "5px 6px", borderRadius: 4, cursor: "pointer" }}
          hover={{ background: "#f2efe9" }}
        >
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <KindChip kind={p.kind} />
            <span style={{ fontSize: 12.5, fontWeight: 500 }}>{p.title}</span>
          </div>
          {p.summary && <div style={{ ...hint, fontSize: 11, marginTop: 1 }}>{p.summary}</div>}
        </Box>
      ))}
    </div>
  );
}

const LOCAL_LABEL: Record<string, string> = {
  "broken-link": "깨진 링크",
  orphan: "들어오는 링크 없음",
  "bare-index": "모호한 [[index]]",
  "no-summary": "요약 없음",
  "orphan-source": "원본 없는 소스",
  "moved-source": "옮겨진 업무",
  "stale-source": "반영 뒤 바뀐 업무",
  "stale-page": "근거보다 오래된 페이지",
};

const AI_LABEL: Record<AiLintIssue["kind"], string> = {
  contradiction: "모순",
  stale: "낡은 내용",
  "missing-page": "빠진 페이지",
  "missing-link": "빠진 링크",
  gap: "채울 빈칸",
};

/** 점검 — 기계적 문제(로컬)는 바로, 내용의 문제(모순 · 누락)는 AI 에게. 고치지는 않는다. */
export function LintPanel({ onOpen, onCorrect }: { onOpen: (path: string) => void; onCorrect?: (init: CorrectInit) => void }) {
  const s = useStore();
  const ai = useAi();
  const info = routeInfo(ai, "wiki.lint");
  const status = useWiki((w) => w.status);
  const refresh = useWiki((w) => w.refresh);
  const enqueue = useWiki((w) => w.enqueue);
  const [local, setLocal] = useState<api.WikiLintIssue[] | null>(null);
  /** 기계적 점검이 도는 중 — 결과는 지우지 않고 단추에 돌기를 띄운다. */
  const [checking, setChecking] = useState(false);
  const [aiIssues, setAiIssues] = useState<AiLintIssue[] | null>(null);
  const [busy, setBusy] = useState(false);
  /** AI 검토를 시작한 시각 — 단추가 경과를 보여 준다. */
  const [busyAt, setBusyAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { vault, archDays } = s.settings;

  const runLocal = () => {
    let alive = true;
    setChecking(true);
    void api
      .wikiLintLocal(vault, archDays)
      .then((r) => alive && setLocal(r))
      .catch((e) => alive && setError(api.errMessage(e)))
      .finally(() => alive && setChecking(false));
    return () => {
      alive = false;
    };
  };

  // 패널은 탭을 옮겨도 남으므로(`Wiki.tsx`) 탭마다 다시 돌지 않는다 — 위키가 바뀌었을 때만.
  useEffect(runLocal, [vault, archDays, status]);

  const runAi = () => {
    if (!info.run || busy) return;
    setBusy(true);
    setBusyAt(Date.now());
    setError(null);
    void aiLint({
      root: vault,
      route: info.run,
      ai: { packs: ai.packs, settings: ai.settings },
      localIssues: local ?? [],
    })
      .then(setAiIssues)
      .catch((e) => setError(api.errMessage(e)))
      .finally(() => setBusy(false));
  };

  const relink = () =>
    void api
      .wikiRelink(vault, archDays)
      .then(async (n) => {
        s.toast("소스 페이지 경로를 고쳤습니다", `${n}건`, "#5fbf8d");
        await refresh();
      })
      .catch((e) => s.fail(e, "경로를 고치지 못했습니다"));

  const byStem = (name: string) =>
    (status?.pages ?? NO_PAGES).find((p) => p.stem === name || p.title === name);

  /** 깨진 링크를 가장 가까운 페이지로 고친다 — 그 페이지 본문의 `[[대상` 만 바꾼다(편집과 같은 백업 · 기록). */
  const fixLink = async (issue: api.WikiLintIssue, target: string, to: api.WikiPageMeta) => {
    try {
      const [page] = await api.wikiReadPages(vault, [issue.path]);
      if (!page) return;
      const body = page.content.replace(/^---[\s\S]*?\n---\s*\n?/, "");
      const esc = target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const next = body.replace(new RegExp(`\\[\\[${esc}(?=[\\]|#^])`, "g"), `[[${to.stem}`);
      if (next === body) return;
      await api.wikiEdit(vault, issue.path, next, page.hash, undefined, `깨진 링크 [[${target}]] → [[${to.stem}]]`);
      s.toast("링크를 고쳤습니다", `[[${target}]] → [[${to.title}]]`, "#5fbf8d");
      await refresh();
    } catch (e) {
      s.fail(e, "링크를 고치지 못했습니다");
    }
  };

  return (
    <div
      style={{
        flex: 1,
        minHeight: 0,
        overflow: "auto",
        padding: "12px 14px",
        display: "flex",
        flexDirection: "column",
        gap: 12,
      }}
    >
      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
        <Box
          role="button"
          aria-disabled={checking}
          style={{ ...smallBtn, gap: 6, minWidth: 74, justifyContent: "center", cursor: checking ? "default" : "pointer" }}
          hover={checking ? undefined : { background: "#f2efe9" }}
          onClick={() => {
            if (!checking) runLocal();
          }}
        >
          {checking && <Spinner />}
          {checking ? "점검 중" : "다시 점검"}
        </Box>
        {(status?.moved.length ?? 0) > 0 && (
          <Box style={smallBtn} hover={{ background: "#f2efe9" }} onClick={relink}>
            옮겨진 업무 {status!.moved.length}건 경로 고치기
          </Box>
        )}
        <Box
          role={busy ? "status" : undefined}
          style={{
            ...smallBtn,
            minWidth: busy ? 130 : undefined,
            color: busy ? AI.fg : info.run ? VIOLET : "#b5afa2",
            border: `1px solid ${busy ? AI.bd : info.run ? "#d8cdf6" : "#e0dcd4"}`,
            background: busy ? AI.bg : smallBtn.background,
            fontWeight: busy ? 600 : undefined,
            cursor: info.run && !busy ? "pointer" : "default",
          }}
          onClick={runAi}
        >
          <BusyLabel busy={busy} since={busyAt} ai idle="AI 검토 (모순 · 빠진 페이지)">
            AI 검토 중
          </BusyLabel>
        </Box>
        {!info.run && <span style={hint}>AI 검토에는 위키 질의 연결이 필요합니다</span>}
      </div>
      {error && <div style={{ ...hint, color: "#c04a4a" }}>{error}</div>}

      <section>
        <div style={{ fontSize: 12, fontWeight: 600, color: "#6a665e", marginBottom: 6 }}>
          기계적 점검 {local ? `· ${local.length}건` : ""}
        </div>
        {!local && checking && (
          <div style={{ ...hint, display: "flex", alignItems: "center", gap: 7 }}>
            <Spinner />
            점검하는 중
          </div>
        )}
        {local && local.length === 0 && <div style={hint}>문제가 없습니다.</div>}
        {local?.map((i, n) => {
          const stale = i.kind === "stale-source";
          const task = stale ? status?.tasks.find((t) => t.page === i.path) : undefined;
          return (
            <div
              key={n}
              style={{
                display: "flex",
                gap: 8,
                alignItems: "baseline",
                padding: "4px 0",
                borderBottom: "1px solid #f4f1ec",
              }}
            >
              <span style={{ flex: "0 0 120px", fontSize: 11.5, color: "#8f5d17" }}>
                {LOCAL_LABEL[i.kind] ?? i.kind}
              </span>
              <Box
                style={{
                  flex: "0 0 auto",
                  fontSize: 11.5,
                  color: "#2f5cbb",
                  cursor: i.path ? "pointer" : "default",
                }}
                onClick={() => i.path && onOpen(i.path)}
              >
                {i.path.replace(/\.md$/, "")}
              </Box>
              <span style={{ ...hint, flex: 1 }}>{i.detail}</span>
              {i.kind === "broken-link" &&
                (() => {
                  const target = /\[\[(.+?)\]\]/.exec(i.detail)?.[1];
                  const to = target ? closestPage(target, status?.pages ?? NO_PAGES) : null;
                  return target && to ? (
                    <Box style={smallBtn} hover={{ background: "#f2efe9" }} title={`[[${target}]] 를 [[${to.stem}]] 로`} onClick={() => void fixLink(i, target, to)}>
                      → {to.title} 로 고치기
                    </Box>
                  ) : null;
                })()}
              {task && (
                <Box
                  style={smallBtn}
                  hover={{ background: "#f2efe9" }}
                  onClick={() => enqueue(task.taskId, task.title)}
                >
                  다시 반영
                </Box>
              )}
            </div>
          );
        })}
      </section>

      {aiIssues && (
        <section>
          <div style={{ fontSize: 12, fontWeight: 600, color: "#6a665e", marginBottom: 6 }}>
            AI 검토 · {aiIssues.length}건
          </div>
          {aiIssues.length === 0 && <div style={hint}>AI 가 찾은 문제가 없습니다.</div>}
          {aiIssues.map((i, n) => (
            <div key={n} style={{ padding: "6px 0", borderBottom: "1px solid #f4f1ec" }}>
              <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                <span style={{ fontSize: 11.5, color: VIOLET, fontWeight: 600 }}>
                  {AI_LABEL[i.kind]}
                </span>
                {i.pages.map((name) => {
                  const p = byStem(name);
                  return (
                    <Box
                      key={name}
                      onClick={() => p && onOpen(p.path)}
                      style={{
                        fontSize: 11.5,
                        color: p ? "#2f5cbb" : "#6a665e",
                        cursor: p ? "pointer" : "default",
                      }}
                    >
                      [[{p?.title ?? name}]]
                    </Box>
                  );
                })}
              </div>
              <div style={{ fontSize: 12.5, marginTop: 2 }}>{i.detail}</div>
              {i.suggestion && <div style={{ ...hint, marginTop: 1 }}>→ {i.suggestion}</div>}
              {onCorrect && (i.kind === "contradiction" || i.kind === "stale" || i.kind === "missing-link") && (
                <Box
                  style={{ ...smallBtn, display: "inline-flex", marginTop: 4, color: "#8f5d17", border: "1px solid #eeddc0" }}
                  hover={{ background: "#fbf3e6" }}
                  title="이 지적대로 해당 페이지들을 바로잡는 정정안을 만듭니다(쓰기 전에 고릅니다)"
                  onClick={() =>
                    onCorrect({
                      wrong: i.detail,
                      right: i.suggestion,
                      paths: i.pages.map((n) => byStem(n)?.path).filter((x): x is string => !!x),
                      context: `AI 점검 지적(${AI_LABEL[i.kind]}): ${i.detail}${i.suggestion ? `\n제안: ${i.suggestion}` : ""}`,
                      from: "lint",
                    })
                  }
                >
                  고치기
                </Box>
              )}
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
