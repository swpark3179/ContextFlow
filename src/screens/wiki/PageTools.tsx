import { useEffect, useMemo, useState } from "react";
import { Box, Input, Spinner, TextArea } from "../../lib/ui";
import { TEXT } from "../../lib/design";
import * as api from "../../lib/api";
import { splitFrontmatter } from "../../lib/markdown";
import { diffStats, foldDiff, lineDiff } from "../../lib/wiki/diff";
import { useStore } from "../../store/useStore";
import { useWiki } from "../../store/wikiStore";

const hint = { fontSize: 11.5, color: TEXT.sub, lineHeight: 1.6 } as const;
export const toolBtn: React.CSSProperties = {
  height: 24,
  padding: "0 10px",
  display: "flex",
  alignItems: "center",
  gap: 5,
  borderRadius: 4,
  border: "1px solid #e0dcd4",
  background: "#fff",
  color: "#4e4a43",
  fontSize: 11.5,
  cursor: "pointer",
  whiteSpace: "nowrap",
};
const primaryBtn: React.CSSProperties = { ...toolBtn, background: "#3a6fd8", color: "#fff", border: "1px solid #3a6fd8", fontWeight: 600 };

/** 머리말을 뗀 본문. */
export function bodyOf(text: string): string {
  return splitFrontmatter(text).body.trim();
}

/**
 * 줄 단위 비교 — 바뀐 줄 둘레만 보이고 나머지 같은 줄은 "n줄 같음" 으로 접는다. 더한 줄은 초록, 지운 줄은 빨강.
 */
export function DiffView({ before, after, context = 2, maxHeight = 360 }: { before: string; after: string; context?: number; maxHeight?: number }) {
  const ops = useMemo(() => lineDiff(before, after), [before, after]);
  const rows = useMemo(() => foldDiff(ops, context), [ops, context]);
  const stats = diffStats(ops);
  if (!stats.added && !stats.removed) return <div style={hint}>바뀐 줄이 없습니다.</div>;
  return (
    <div
      role="table"
      aria-label={`바뀐 줄 — 더함 ${stats.added} · 지움 ${stats.removed}`}
      style={{
        border: "1px solid #ece8e0",
        borderRadius: 5,
        overflow: "auto",
        maxHeight,
        fontFamily: "'Roboto Mono',monospace",
        fontSize: 11.5,
        lineHeight: 1.6,
        background: "#fff",
      }}
    >
      {rows.map((r, i) =>
        r.kind === "gap" ? (
          <div key={i} style={{ padding: "1px 10px", color: TEXT.hint, background: "#faf9f6", fontSize: 11 }}>
            ⋯ {r.hidden}줄 같음
          </div>
        ) : (
          <div
            key={i}
            style={{
              display: "flex",
              gap: 8,
              padding: "0 10px",
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              background: r.kind === "add" ? "#eaf6ef" : r.kind === "del" ? "#fbeeec" : "transparent",
              color: r.kind === "add" ? "#1f5b3c" : r.kind === "del" ? "#8d3b33" : "#4e4a43",
              textDecoration: r.kind === "del" ? "line-through" : undefined,
              textDecorationColor: "rgba(141,59,51,.45)",
            }}
          >
            <span aria-hidden style={{ flex: "0 0 10px", opacity: 0.7 }}>
              {r.kind === "add" ? "+" : r.kind === "del" ? "−" : " "}
            </span>
            <span style={{ minWidth: 0 }}>{r.text || " "}</span>
          </div>
        ),
      )}
    </div>
  );
}

export function DiffStats({ before, after }: { before: string; after: string }) {
  const s = diffStats(lineDiff(before, after));
  return (
    <span style={{ fontFamily: "'Roboto Mono',monospace", fontSize: 11 }}>
      <span style={{ color: "#2f7f57" }}>+{s.added}</span> <span style={{ color: "#a83c3c" }}>−{s.removed}</span>
    </span>
  );
}

/**
 * 앱 안에서 고치기 — 본문(머리말 제외)과 요약을 고친다. 읽은 판의 해시로만 쓰고(그사이 반영 · Obsidian 이 바꾸면
 * 충돌로 알린다), 저장 전에 바뀐 줄을 미리 보인다. Ctrl+S 로 저장, Esc 로 취소.
 */
export function EditPane({
  meta,
  content,
  onDone,
}: {
  meta: api.WikiPageMeta;
  content: { text: string; hash: string };
  onDone: (saved: boolean) => void;
}) {
  const vault = useStore((s) => s.settings.vault);
  const fail = useStore((s) => s.fail);
  const toast = useStore((s) => s.toast);
  const original = bodyOf(content.text);
  const [body, setBody] = useState(original);
  const [summary, setSummary] = useState(meta.summary);
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const dirty = body.trim() !== original || summary.trim() !== meta.summary.trim();

  const save = async () => {
    if (!dirty || busy) return;
    setBusy(true);
    try {
      await api.wikiEdit(vault, meta.path, body, content.hash, summary.trim() !== meta.summary.trim() ? summary : undefined, reason);
      await useWiki.getState().refresh();
      toast("위키 페이지를 고쳤습니다", meta.title, "#5fbf8d");
      onDone(true);
    } catch (e) {
      if (api.errMessage(e).includes("다른 곳에서 바뀌었습니다")) setConflict(true);
      else fail(e, "페이지를 고치지 못했습니다");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="cf-fade"
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          e.stopPropagation();
          void save();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onDone(false);
        }
      }}
      style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", gap: 8, padding: "10px 14px" }}
    >
      {conflict && (
        <div role="alert" style={{ ...hint, color: "#8d3b33", background: "#fbeeec", border: "1px solid #f2d6d2", borderRadius: 5, padding: "6px 9px" }}>
          연 뒤에 다른 곳(반영 · Obsidian)에서 이 페이지가 바뀌었습니다. 고친 글을 복사해 두고 페이지를 다시 연 뒤 고쳐 주세요.
        </div>
      )}
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <span style={{ fontSize: 11.5, color: TEXT.sub, flex: "0 0 auto" }}>요약</span>
        <Input
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
          maxLength={160}
          style={{ flex: 1, height: 26, border: "1px solid #ddd8cf", borderRadius: 4, padding: "0 8px", fontSize: 12, outline: "none" }}
          focusStyle={{ borderColor: "#3a6fd8", boxShadow: "0 0 0 2px #e6eefc" }}
        />
      </div>
      {preview ? (
        <div style={{ flex: 1, minHeight: 0, overflow: "auto" }}>
          <DiffView before={original} after={body.trim()} maxHeight={10_000} />
        </div>
      ) : (
        <TextArea
          autoFocus
          value={body}
          onChange={(e) => setBody(e.target.value)}
          spellCheck={false}
          aria-label="페이지 본문(마크다운)"
          style={{
            flex: 1,
            minHeight: 0,
            resize: "none",
            border: "1px solid #ddd8cf",
            borderRadius: 5,
            padding: "10px 12px",
            fontFamily: "'Roboto Mono',monospace",
            fontSize: 12.5,
            lineHeight: 1.65,
            outline: "none",
            color: TEXT.ink,
          }}
          focusStyle={{ borderColor: "#3a6fd8", boxShadow: "0 0 0 2px #e6eefc" }}
        />
      )}
      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <Input
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="고친 이유(선택) — 작업 기록(log.md)에 남습니다"
          style={{ flex: 1, height: 26, border: "1px solid #ddd8cf", borderRadius: 4, padding: "0 8px", fontSize: 12, outline: "none" }}
          focusStyle={{ borderColor: "#3a6fd8", boxShadow: "0 0 0 2px #e6eefc" }}
        />
        <Box role="button" tabIndex={0} style={toolBtn} hover={{ background: "#f2efe9" }} onClick={() => setPreview((v) => !v)}>
          {preview ? "다시 고치기" : "바뀐 줄 보기"}
          {dirty && <DiffStats before={original} after={body.trim()} />}
        </Box>
        <Box role="button" tabIndex={0} style={toolBtn} hover={{ background: "#f2efe9" }} onClick={() => onDone(false)}>
          취소
        </Box>
        <Box
          role="button"
          tabIndex={0}
          aria-disabled={!dirty || busy}
          style={{ ...primaryBtn, opacity: dirty ? 1 : 0.5, cursor: dirty ? "pointer" : "default" }}
          hover={dirty ? { background: "#2f5cbb" } : undefined}
          onClick={() => void save()}
          title="Ctrl+S"
        >
          {busy && <Spinner color="#fff" />}
          저장
        </Box>
      </div>
      <div style={{ ...hint, fontSize: 11 }}>
        저장하면 지금 판은 이전 판으로 남아 [기록] 에서 되돌릴 수 있습니다.
        {meta.kind === "source" && " 업무 소스를 고치면 다음 반영 때 고친 내용을 유지하며 합칩니다."}
      </div>
    </div>
  );
}

/**
 * 이전 판 — 반영 · 정정 · 편집 · 되돌리기 · 지우기가 남긴 백업. 고른 판과 지금 판의 바뀐 줄을 보이고, 그 판으로
 * 되돌린다(지금 판도 백업되므로 되돌리기를 다시 되돌릴 수 있다).
 */
export function HistoryPane({
  meta,
  content,
  onDone,
}: {
  meta: api.WikiPageMeta;
  content: { text: string; hash: string };
  onDone: () => void;
}) {
  const vault = useStore((s) => s.settings.vault);
  const fail = useStore((s) => s.fail);
  const toast = useStore((s) => s.toast);
  const [list, setList] = useState<api.WikiHistoryEntry[] | null>(null);
  const [pick, setPick] = useState<string | null>(null);
  const [old, setOld] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    api.wikiHistory(vault, meta.path).then(
      (l) => {
        if (!alive) return;
        setList(l);
        setPick(l[0]?.stamp ?? null);
      },
      (e) => alive && fail(e, "이전 판을 읽지 못했습니다"),
    );
    return () => {
      alive = false;
    };
  }, [vault, meta.path, fail]);

  useEffect(() => {
    if (!pick) return;
    let alive = true;
    setOld(null);
    api.wikiHistoryRead(vault, pick, meta.path).then(
      (t) => alive && setOld(t),
      (e) => alive && fail(e, "그 판을 읽지 못했습니다"),
    );
    return () => {
      alive = false;
    };
  }, [vault, pick, meta.path, fail]);

  const restore = async () => {
    if (!pick || busy) return;
    setBusy(true);
    try {
      await api.wikiRestore(vault, pick, meta.path, content.hash);
      await useWiki.getState().refresh();
      toast("이전 판으로 되돌렸습니다", `${meta.title} · ${list?.find((l) => l.stamp === pick)?.at ?? pick}`, "#5fbf8d");
      onDone();
    } catch (e) {
      fail(e, "되돌리지 못했습니다");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="cf-fade" style={{ flex: 1, minHeight: 0, display: "flex", gap: 10, padding: "10px 14px" }}>
      <div style={{ flex: "0 0 170px", overflow: "auto", borderRight: "1px solid #f0ede7", paddingRight: 8 }}>
        <div style={{ fontSize: 11.5, fontWeight: 600, color: TEXT.sub, marginBottom: 6 }}>이전 판 {list ? list.length : ""}</div>
        {!list && <Spinner />}
        {list && !list.length && <div style={hint}>이전 판이 없습니다 — 반영 · 고치기를 하면 그 전 판이 여기 남습니다.</div>}
        {list?.map((h, i) => (
          <Box
            key={h.stamp}
            role="button"
            tabIndex={0}
            aria-pressed={pick === h.stamp}
            onClick={() => setPick(h.stamp)}
            className="cf-enter"
            style={{
              padding: "4px 7px",
              borderRadius: 4,
              cursor: "pointer",
              fontSize: 11.5,
              fontFamily: "'Roboto Mono',monospace",
              background: pick === h.stamp ? "#eef3fd" : "transparent",
              color: pick === h.stamp ? "#2f5cbb" : TEXT.body,
              animationDelay: `${Math.min(i, 10) * 25}ms`,
            }}
            hover={pick === h.stamp ? undefined : { background: "#f4f1ec" }}
          >
            {h.at}
            {h.stamp.endsWith("-deleted") && <span style={{ color: "#a83c3c", marginLeft: 4 }}>지움</span>}
          </Box>
        ))}
      </div>
      <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <span style={{ ...hint, flex: 1 }}>
            {pick ? "고른 판 → 지금 판 (지금 판에서 더한 줄 +, 고른 판에만 있던 줄 −)" : ""}
            {old !== null && (
              <>
                {" "}
                <DiffStats before={bodyOf(old)} after={bodyOf(content.text)} />
              </>
            )}
          </span>
          <Box role="button" tabIndex={0} style={toolBtn} hover={{ background: "#f2efe9" }} onClick={onDone}>
            닫기
          </Box>
          <Box
            role="button"
            tabIndex={0}
            aria-disabled={!pick || busy}
            style={{ ...primaryBtn, opacity: pick ? 1 : 0.5 }}
            hover={pick ? { background: "#2f5cbb" } : undefined}
            onClick={() => void restore()}
          >
            {busy && <Spinner color="#fff" />}이 판으로 되돌리기
          </Box>
        </div>
        <div style={{ flex: 1, minHeight: 0, overflow: "auto" }}>
          {old === null ? pick && <Spinner /> : <DiffView before={bodyOf(old)} after={bodyOf(content.text)} maxHeight={10_000} />}
        </div>
      </div>
    </div>
  );
}

/** 이름 바꾸기 · 지우기 — 머리 줄 아래에 펼치는 작은 띠. */
export function RenameDelete({
  meta,
  content,
  onRenamed,
  onDeleted,
  onClose,
}: {
  meta: api.WikiPageMeta;
  content: { text: string; hash: string };
  onRenamed: (path: string) => void;
  onDeleted: () => void;
  onClose: () => void;
}) {
  const vault = useStore((s) => s.settings.vault);
  const fail = useStore((s) => s.fail);
  const toast = useStore((s) => s.toast);
  const [title, setTitle] = useState(meta.title);
  const [sure, setSure] = useState(false);
  const fixedName = meta.kind === "source" || meta.kind === "ledger";
  const rename = async () => {
    if (!title.trim() || title.trim() === meta.title) return;
    try {
      const r = await api.wikiRename(vault, meta.path, content.hash, title);
      await useWiki.getState().refresh();
      toast("이름을 바꿨습니다", `${meta.title} → ${title.trim()} · 다른 페이지의 링크도 고쳤습니다`, "#5fbf8d");
      onRenamed(r.path);
    } catch (e) {
      fail(e, "이름을 바꾸지 못했습니다");
    }
  };
  const del = async () => {
    if (!sure) return setSure(true);
    try {
      await api.wikiDelete(vault, meta.path, content.hash);
      await useWiki.getState().refresh();
      toast("위키 페이지를 지웠습니다", `${meta.title} · [기록] 에서 되살릴 수 있습니다`, "#a8a29a");
      onDeleted();
    } catch (e) {
      fail(e, "지우지 못했습니다");
    }
  };
  return (
    <div className="cf-enter-down" style={{ display: "flex", gap: 6, alignItems: "center", padding: "6px 14px", borderBottom: "1px solid #f4f1ec", background: "#fdfcfa" }}>
      {!fixedName && (
        <>
          <span style={{ fontSize: 11.5, color: TEXT.sub }}>새 이름</span>
          <Input
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void rename();
              else if (e.key === "Escape") {
                e.stopPropagation();
                onClose();
              }
            }}
            style={{ width: 240, height: 24, border: "1px solid #ddd8cf", borderRadius: 4, padding: "0 7px", fontSize: 12, outline: "none" }}
            focusStyle={{ borderColor: "#3a6fd8", boxShadow: "0 0 0 2px #e6eefc" }}
          />
          <Box role="button" tabIndex={0} style={toolBtn} hover={{ background: "#f2efe9" }} onClick={() => void rename()}>
            이름 바꾸기
          </Box>
          <span style={{ ...hint, fontSize: 11 }}>다른 페이지의 [[링크]] 도 함께 고칩니다</span>
        </>
      )}
      {fixedName && <span style={hint}>업무 소스 · 인라인 기록 페이지는 이름을 바꿀 수 없습니다.</span>}
      <span style={{ flex: 1 }} />
      <Box
        role="button"
        tabIndex={0}
        style={{ ...toolBtn, color: sure ? "#fff" : "#a83c3c", background: sure ? "#c04a4a" : "#fff", border: `1px solid ${sure ? "#c04a4a" : "#eccfca"}` }}
        hover={sure ? undefined : { background: "#fbeeec" }}
        onClick={() => void del()}
        onBlur={() => setSure(false)}
      >
        {sure ? "정말 지우기" : "지우기"}
      </Box>
      <Box role="button" tabIndex={0} style={toolBtn} hover={{ background: "#f2efe9" }} onClick={onClose}>
        닫기
      </Box>
    </div>
  );
}
