/**
 * 업무 보드의 [요청 검토] — 메일(.eml)이나 글로 받은 요청을 LLM 위키에 비추어 검토하고(`lib/wiki/review.ts`), 결과를
 * 신규 업무 · 서브업무 · 메모로 옮긴다. 그냥 닫아도 된다(위키에는 아무것도 쓰지 않는다).
 *
 * 1. 입력 — [메일] .eml 을 고르거나 보드에 끌어 놓는다(머리 줄 · 본문 · 그림 · 첨부 이름). 본문의 그림은 체크해 둔 것만
 *    분석한다(4KB 이상 본문 그림은 처음부터 켜짐, 최대 8장). [글] 요청을 붙여넣는다 — 그림도 붙여넣을 수 있다.
 * 2. 진행 — 그림 분석(FabriX I2T) → 요청 분석 → 근거 찾기 → 검토 쓰기. 답은 흘러나오는 대로 보인다.
 * 3. 결과 — 검토(인용 페이지는 창 안에서 미리 본다) · 그림 분석 · 업무 제안, 그리고
 *    * [신규 업무로 등록] 새 업무 창을 제안으로 채워 연다. 만들면 `요청 검토.md` · 그림 · 원본 메일이 업무 폴더에 들어간다.
 *    * [서브업무로 등록] 진행 중 업무를 골라 그 폴더에 노트를 만들고 보드에 서브업무 카드로 놓는다.
 *    * [메모로 붙이기] 150 · 300 · 600자 중 골라 AI 가 줄이고, 고친 뒤 보드 가운데에 메모로 붙인다.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import * as api from "../lib/api";
import type { TaskMeta } from "../lib/api";
import { knownCategories, label as catLabel } from "../lib/category";
import { AI, TEXT } from "../lib/design";
import { nowStamp } from "../lib/format";
import { clipboardImage } from "../lib/images";
import { mdParse } from "../lib/markdown";
import { CANCELED } from "../lib/runOnce";
import { AiSignal, AiStep, Box, Input, TextArea } from "../lib/ui";
import { resolveLink } from "../lib/wiki/links";
import {
  IMAGE_MAX,
  MEMO_LIMITS,
  analyzeImages,
  condenseForMemo,
  reviewNote,
  reviewRequest,
  type ImageNote,
  type ReviewInput,
  type ReviewOutcome,
} from "../lib/wiki/review";
import MarkdownView, { WikiLinkContext } from "../components/MarkdownView";
import { routeInfo, routeRun, useAi } from "../store/aiStore";
import { useReview } from "../store/reviewStore";
import { useStore, type NewTaskAttach } from "../store/useStore";
import { useWiki } from "../store/wikiStore";
import { Notice, RouteLabel, chipStyle } from "./AssistParts";
import { GhostButton, Modal, ModalFooter, PrimaryButton, inputFocus, inputStyle, labelStyle } from "./Modal";

export interface ReviewBoardActions {
  /** 보드에 오른 업무(진행 중 · 보류) — 서브업무를 붙일 곳. */
  tasks: TaskMeta[];
  /** 보드에서 고른 업무 카드 — 서브업무의 기본 대상. */
  defaultTaskId: string | null;
  /** 임시 폴더의 그림 → `asset:` 주소. */
  imageSrc: (path: string) => string;
  /** 보드 가운데에 메모를 붙인다. */
  addMemo: (text: string, limit: number) => void;
  /** 업무 폴더에 노트를 만들고 보드에 서브업무 카드로 놓는다. 성공하면 `true`. */
  addSub: (task: TaskMeta, attach: NewTaskAttach) => Promise<boolean>;
  /** 새 업무 창을 제안으로 채워 연다. */
  newTask: (draft: { title: string; summary: string; tags: string[]; category: string; attach: NewTaskAttach }) => void;
}

type Phase = "input" | "running" | "result";
type StepKey = "image" | "find" | "search" | "write";
type StepState = "wait" | "run" | "done" | "skip" | "fail";

const STEP_LABEL: Record<StepKey, string> = { image: "그림 분석", find: "요청 분석", search: "근거 찾기", write: "검토 쓰기" };
const STEP_ORDER: StepKey[] = ["image", "find", "search", "write"];
/** 처음부터 켜 두는 본문 그림의 최소 크기 — 서명 · 로고 같은 작은 그림은 끈다. */
const AUTO_PICK_MIN = 4 * 1024;

const human = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const firstLine = (t: string) => t.trim().split("\n")[0]?.slice(0, 80) ?? "";

export default function ReviewModal(props: ReviewBoardActions & { onClose: () => void }) {
  const s = useStore();
  const ai = useAi();
  const info = routeInfo(ai, "board.review");
  const vault = s.settings.vault;
  const categories = useMemo(() => knownCategories(s.tasks).map((c) => c.path), [s.tasks]);

  const [phase, setPhase] = useState<Phase>("input");
  const [mode, setMode] = useState<"eml" | "text">("eml");
  const [mail, setMail] = useState<api.ParsedMail | null>(null);
  const [mailBusy, setMailBusy] = useState(false);
  const [text, setText] = useState("");
  const [pasted, setPasted] = useState<api.ReviewImageFile[]>([]);
  /** 붙여넣은 그림의 임시 회차 폴더. */
  const [pasteDir, setPasteDir] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  const [steps, setSteps] = useState<Record<StepKey, StepState>>({ image: "wait", find: "wait", search: "wait", write: "wait" });
  const [stepNote, setStepNote] = useState<Partial<Record<StepKey, string>>>({});
  const [now, setNow] = useState("");
  const [partial, setPartial] = useState("");
  const ctrl = useRef<AbortController | null>(null);

  const [notes, setNotes] = useState<ImageNote[]>([]);
  const [outcome, setOutcome] = useState<ReviewOutcome | null>(null);
  const [usedInput, setUsedInput] = useState<ReviewInput | null>(null);
  const [usedImages, setUsedImages] = useState<string[]>([]);
  const [action, setAction] = useState<null | "sub" | "memo">(null);
  const [subQuery, setSubQuery] = useState("");
  const [subTask, setSubTask] = useState<string | null>(props.defaultTaskId);
  const [subName, setSubName] = useState("");
  const [subBusy, setSubBusy] = useState(false);
  const [limit, setLimit] = useState<number>(300);
  const [memo, setMemo] = useState("");
  const [memoBusy, setMemoBusy] = useState(false);
  const [memoErr, setMemoErr] = useState<string | null>(null);
  const memoCtrl = useRef<AbortController | null>(null);
  const [peek, setPeek] = useState<{ path: string; title: string; content: string } | null>(null);
  /** 새 업무 창으로 넘겼다 — 그림은 업무를 만들 때 복사되므로 임시 폴더를 지우지 않는다. */
  const handedOff = useRef(false);
  const dirs = useRef<Set<string>>(new Set());
  if (mail?.dir) dirs.current.add(mail.dir);
  if (pasteDir) dirs.current.add(pasteDir);

  const close = () => {
    ctrl.current?.abort();
    memoCtrl.current?.abort();
    if (!handedOff.current) for (const d of dirs.current) void api.reviewCleanup(d).catch(() => {});
    props.onClose();
  };

  const loadMail = async (path: string) => {
    setMailBusy(true);
    setError(null);
    try {
      const m = await api.reviewParseEml(path);
      if (mail?.dir && mail.dir !== m.dir) void api.reviewCleanup(mail.dir).catch(() => {});
      setMail(m);
      setMode("eml");
      setPicked(new Set(m.images.filter((i) => i.inline && i.size >= AUTO_PICK_MIN).slice(0, IMAGE_MAX).map((i) => i.path)));
    } catch (e) {
      setError(`메일을 읽지 못했습니다 — ${api.errMessage(e)}`);
    } finally {
      setMailBusy(false);
    }
  };

  // 인용 링크를 풀 위키 목록 — 위키 화면에 아직 가지 않았으면 비어 있다.
  useEffect(() => {
    if (!useWiki.getState().status) void useWiki.getState().refresh();
  }, []);

  // 보드에 끌어 놓은 .eml.
  const drop = useReview((x) => x.drop);
  useEffect(() => {
    if (drop && phase === "input") void loadMail(drop.path);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drop?.n]);

  const pickFile = async () => {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const got = await open({ multiple: false, directory: false, title: "검토할 메일 파일", filters: [{ name: "메일", extensions: ["eml"] }] });
    if (typeof got === "string") void loadMail(got);
  };

  const onPaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const img = clipboardImage(e.clipboardData);
    if (!img) return;
    e.preventDefault();
    try {
      const bytes = new Uint8Array(await img.file.arrayBuffer());
      const r = await api.reviewSaveImage(bytes, img.ext, pasteDir);
      setPasteDir(r.dir);
      const n = pasted.length + 1;
      setPasted((p) => [...p, { name: `붙여넣은 그림 ${n}.${img.ext}`, mime: img.file.type, path: r.path, size: bytes.length, inline: true }]);
      setPicked((p) => new Set([...p, r.path]));
    } catch (err) {
      setError(`그림을 붙이지 못했습니다 — ${api.errMessage(err)}`);
    }
  };

  const images = mode === "eml" ? (mail?.images ?? []) : pasted;
  const chosen = images.filter((i) => picked.has(i.path));
  const input = (): ReviewInput | null =>
    mode === "eml"
      ? mail && {
          kind: "eml",
          subject: mail.subject,
          from: mail.from,
          to: mail.to,
          cc: mail.cc,
          date: mail.date,
          body: mail.text,
          attachments: mail.attachments,
          emlPath: mail.path,
        }
      : text.trim()
        ? { kind: "text", subject: firstLine(text), body: text }
        : null;
  const canStart = !!info.run && !!input() && !mailBusy;

  const enter = (k: StepKey) =>
    setSteps((cur) => {
      const next = { ...cur };
      const at = STEP_ORDER.indexOf(k);
      STEP_ORDER.forEach((x, i) => {
        if (i < at && next[x] === "run") next[x] = "done";
        if (i < at && next[x] === "wait") next[x] = "skip";
      });
      next[k] = "run";
      return next;
    });

  const start = async () => {
    const inp = input();
    const route = routeRun(useAi.getState(), "board.review");
    if (!inp) return;
    if (!route) {
      setError("요청 검토에 쓸 AI 연결이 없습니다 — 설정 → AI 에서 FabriX 연결을 저장하세요");
      return;
    }
    const c = new AbortController();
    ctrl.current = c;
    setPhase("running");
    setError(null);
    setPartial("");
    setNow("");
    setSteps({ image: chosen.length ? "wait" : "skip", find: "wait", search: "wait", write: "wait" });
    setStepNote({});
    try {
      let ns: ImageNote[] = [];
      if (chosen.length) {
        enter("image");
        ns = await analyzeImages({
          images: chosen,
          input: inp,
          dir: mail?.dir ?? pasteDir,
          src: props.imageSrc,
          signal: c.signal,
          onStep: (st) => setNow(st),
        });
        const ok = ns.filter((n) => n.text.trim()).length;
        setSteps((cur) => ({ ...cur, image: ok ? "done" : "fail" }));
        setStepNote((cur) => ({ ...cur, image: `${ok}/${ns.length}장` }));
      }
      setNotes(ns);
      const a = useAi.getState();
      const out = await reviewRequest({
        root: vault,
        input: inp,
        notes: ns,
        route,
        ai: { packs: a.packs, settings: a.settings },
        categories,
        signal: c.signal,
        onStep: (st) => {
          setNow(st);
          if (st.startsWith("요청 분석")) enter("find");
          else if (st.startsWith("위키에서")) enter("search");
          else if (st.startsWith("검토")) enter("write");
        },
        onPartial: setPartial,
      });
      setSteps((cur) => ({ ...cur, write: "done" }));
      setOutcome(out);
      setUsedInput(inp);
      setUsedImages(chosen.map((i) => i.path));
      setSubName(out.suggestion?.title || inp.subject || "요청 검토");
      setPhase("result");
    } catch (e) {
      const msg = api.errMessage(e);
      if (msg !== CANCELED && !c.signal.aborted) setError(msg);
      setPhase("input");
    } finally {
      ctrl.current = null;
    }
  };

  /** 업무 폴더에 적을 노트 — 그림 · 원본 메일은 복사한 뒤의 경로로. */
  const attachFor = (name: string, title: string): NewTaskAttach => ({
    name: `${name.replace(/[\\/:*?"<>|#^]/g, "-").trim() || "요청 검토"}.md`,
    images: usedImages,
    eml: usedInput?.emlPath ?? null,
    build: (files) =>
      reviewNote({ title, input: usedInput!, notes, outcome: outcome!, images: files.images, eml: files.eml, at: nowStamp() }),
  });

  const toNewTask = () => {
    if (!outcome || !usedInput) return;
    const sg = outcome.suggestion;
    const title = sg?.title || usedInput.subject || "요청";
    props.newTask({
      title,
      summary: sg?.summary || outcome.summary,
      tags: sg?.tags ?? [],
      category: sg?.category ?? "",
      attach: attachFor("요청 검토", `요청 검토 — ${title}`),
    });
    handedOff.current = true;
    close();
  };

  const toSub = async () => {
    const t = props.tasks.find((x) => x.id === subTask);
    if (!t || !outcome || !subName.trim()) return;
    setSubBusy(true);
    try {
      if (await props.addSub(t, attachFor(subName.trim(), subName.trim()))) close();
    } finally {
      setSubBusy(false);
    }
  };

  const condense = async (n: number) => {
    if (!outcome) return;
    const route = routeRun(useAi.getState(), "board.memo") ?? routeRun(useAi.getState(), "board.review");
    if (!route) {
      setMemoErr("메모 요약에 쓸 AI 연결이 없습니다");
      return;
    }
    memoCtrl.current?.abort();
    const c = new AbortController();
    memoCtrl.current = c;
    setLimit(n);
    setMemoBusy(true);
    setMemoErr(null);
    try {
      const title = outcome.suggestion?.title || usedInput?.subject || "요청";
      setMemo(await condenseForMemo({ answer: outcome.answer, title, limit: n, route, signal: c.signal }));
    } catch (e) {
      const msg = api.errMessage(e);
      if (msg !== CANCELED && !c.signal.aborted) setMemoErr(msg);
    } finally {
      if (memoCtrl.current === c) memoCtrl.current = null;
      setMemoBusy(false);
    }
  };

  const toMemo = () => {
    if (!memo.trim()) return;
    props.addMemo(memo.trim(), limit);
    close();
  };

  // 인용 링크 — 창 안에서 미리 본다(위키로 가면 검토가 사라진다). [위키에서 열기] 는 따로.
  const pages = useWiki((w) => w.status?.pages ?? NO_PAGES);
  const links = useMemo(
    () => ({
      open: (target: string) => {
        const p = resolveLink(target, pages);
        if (!p) return;
        void api
          .wikiReadPages(vault, [p.path])
          .then(([pg]) => pg && setPeek({ path: p.path, title: p.title, content: pg.content.replace(/^---[\s\S]*?\n---\s*\n?/, "") }))
          .catch(() => {});
      },
      label: (target: string) => resolveLink(target, pages)?.title ?? null,
    }),
    [pages, vault],
  );

  const shownText = phase === "result" ? (outcome?.answer ?? "") : partial;
  const blocks = useMemo(() => mdParse(shownText), [shownText]);
  const peekBlocks = useMemo(() => mdParse(peek?.content ?? ""), [peek?.content]);
  const memoLen = [...memo].length;
  const subList = props.tasks
    .filter((t) => !subQuery.trim() || `${t.title} ${t.category ?? ""}`.toLowerCase().includes(subQuery.trim().toLowerCase()))
    .slice(0, 8);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    if (peek) setPeek(null);
    else if (action) setAction(null);
    else if (phase === "running") ctrl.current?.abort();
    else close();
  };

  const stepRow = (k: StepKey) => {
    const st = steps[k];
    if (k === "image" && st === "skip" && !chosen.length) return null;
    const color = st === "done" ? "#2e8a57" : st === "fail" ? "#c04a4a" : st === "run" ? AI.fg : TEXT.hint;
    return (
      <div key={k} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color }}>
        <span style={{ width: 14, display: "flex", justifyContent: "center" }}>
          {st === "run" ? <AiSignal size={6} /> : st === "done" ? "✓" : st === "fail" ? "!" : st === "skip" ? "–" : "·"}
        </span>
        <span style={{ fontWeight: st === "run" ? 600 : 400 }}>{STEP_LABEL[k]}</span>
        {stepNote[k] && <span style={{ color: TEXT.sub }}>{stepNote[k]}</span>}
        {st === "skip" && <span style={{ color: TEXT.hint }}>건너뜀{k !== "image" ? " — 위키가 비어 있습니다" : ""}</span>}
      </div>
    );
  };

  return (
    <Modal width={860} onClose={close} label="요청 검토">
      <div onKeyDown={onKey} style={{ display: "flex", flexDirection: "column", maxHeight: "min(86vh, 820px)", minHeight: 0 }}>
        {/* ── 머리띠 ───────────────────────────────────────────── */}
        <div style={{ flex: "0 0 40px", display: "flex", alignItems: "center", gap: 9, padding: "0 14px", borderBottom: "1px solid #e6e2da", background: "#faf9f6" }}>
          <span style={{ fontSize: 14, fontWeight: 600 }}>요청 검토</span>
          <span style={{ fontSize: 12, color: TEXT.hint }}>메일 · 글로 받은 요청을 위키에 비추어 검토합니다</span>
          <div style={{ flex: 1 }} />
          <RouteLabel info={info} />
        </div>

        <div style={{ flex: 1, minHeight: 0, overflow: "auto", display: "flex" }}>
          <div style={{ flex: 1, minWidth: 0, padding: "12px 16px 16px", display: "flex", flexDirection: "column", gap: 12 }}>
            {/* ── 입력 ─────────────────────────────────────────── */}
            {phase === "input" && (
              <>
                <div role="tablist" style={{ display: "flex", gap: 6 }}>
                  {(["eml", "text"] as const).map((m) => (
                    <Box key={m} role="tab" aria-selected={mode === m} onClick={() => setMode(m)} style={chipStyle(mode === m)}>
                      {m === "eml" ? "메일(.eml)" : "글로 입력"}
                    </Box>
                  ))}
                </div>
                {mode === "eml" ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <GhostButton onClick={() => void pickFile()}>{mail ? "다른 메일 고르기" : "메일 파일 고르기"}</GhostButton>
                      <span style={{ fontSize: 11.5, color: TEXT.hint }}>
                        {mailBusy ? "메일 읽는 중…" : "보드에 .eml 파일을 끌어 놓아도 됩니다"}
                      </span>
                    </div>
                    {mail && (
                      <div style={{ border: "1px solid #ece8e0", borderRadius: 7, padding: "10px 12px", display: "flex", flexDirection: "column", gap: 6 }}>
                        <div style={{ fontSize: 13.5, fontWeight: 600, color: TEXT.ink }}>{mail.subject || "(제목 없음)"}</div>
                        <div style={{ fontSize: 11.5, color: TEXT.sub }}>
                          {[mail.from && `보낸 사람 ${mail.from}`, mail.date, mail.to.length ? `받는 사람 ${mail.to.length}명` : "", mail.attachments.length ? `첨부 ${mail.attachments.length}` : ""]
                            .filter(Boolean)
                            .join(" · ")}
                        </div>
                        <div
                          style={{
                            fontSize: 12,
                            lineHeight: 1.6,
                            color: TEXT.body,
                            whiteSpace: "pre-wrap",
                            maxHeight: 180,
                            overflow: "auto",
                            background: "#faf9f6",
                            borderRadius: 5,
                            padding: "7px 9px",
                          }}
                        >
                          {mail.text || "(본문 없음)"}
                        </div>
                        {mail.attachments.length > 0 && (
                          <div style={{ fontSize: 11, color: TEXT.hint }}>첨부(이름만): {mail.attachments.map((a) => a.name).join(", ")}</div>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  <div>
                    <div style={labelStyle}>요청 내용</div>
                    <TextArea
                      value={text}
                      onChange={(e) => setText(e.target.value)}
                      onPaste={(e) => void onPaste(e)}
                      placeholder="받은 요청을 붙여넣으세요. 스크린샷도 붙여넣을 수 있습니다(Ctrl+V)."
                      style={{ ...inputStyle, height: 180, padding: "8px 9px", lineHeight: 1.6, resize: "vertical" }}
                      focusStyle={inputFocus}
                    />
                  </div>
                )}
                {images.length > 0 && (
                  <div>
                    <div style={{ ...labelStyle, display: "flex", gap: 8 }}>
                      <span>그림 — 체크한 것만 분석합니다</span>
                      <span style={{ fontWeight: 400 }}>
                        {chosen.length}/{images.length} · 최대 {IMAGE_MAX}장
                      </span>
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                      {images.map((img) => {
                        const on = picked.has(img.path);
                        const full = !on && chosen.length >= IMAGE_MAX;
                        return (
                          <Box
                            key={img.path}
                            role="checkbox"
                            aria-checked={on}
                            title={`${img.name} · ${human(img.size)}${img.inline ? " · 본문" : " · 첨부"}`}
                            onClick={() => {
                              if (full) return;
                              setPicked((p) => {
                                const n = new Set(p);
                                if (n.has(img.path)) n.delete(img.path);
                                else n.add(img.path);
                                return n;
                              });
                            }}
                            style={{
                              width: 112,
                              borderRadius: 6,
                              border: `2px solid ${on ? "#3a6fd8" : "#ece8e0"}`,
                              overflow: "hidden",
                              cursor: full ? "not-allowed" : "pointer",
                              opacity: full ? 0.5 : 1,
                              background: "#f6f4f0",
                            }}
                          >
                            <img src={props.imageSrc(img.path)} alt="" style={{ display: "block", width: "100%", height: 72, objectFit: "cover" }} />
                            <div style={{ fontSize: 10.5, padding: "3px 5px", color: on ? "#2f5cbb" : TEXT.sub, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                              {on ? "✓ " : ""}
                              {img.name}
                            </div>
                          </Box>
                        );
                      })}
                    </div>
                  </div>
                )}
                {!info.run && <Notice tone="warn">요청 검토에 쓸 AI 연결이 없습니다 — 설정 → AI 에서 FabriX 연결을 저장하세요.</Notice>}
              </>
            )}

            {/* ── 진행 · 결과 ─────────────────────────────────────── */}
            {phase !== "input" && (
              <>
                <div style={{ display: "flex", gap: 18, flexWrap: "wrap", alignItems: "center" }}>
                  {STEP_ORDER.map(stepRow)}
                </div>
                {phase === "running" && now && (
                  <div style={{ fontSize: 11.5 }}>
                    <AiStep>{now}</AiStep>
                  </div>
                )}
                {outcome?.empty && (
                  <Notice tone="warn">위키가 비어 있어 근거 없이 검토했습니다 — 위키 → [파일 학습] 으로 관련 문서를 학습시키면 근거가 붙습니다.</Notice>
                )}
                {outcome?.suggestion && (
                  <div style={{ border: `1px solid ${AI.softBd}`, background: AI.soft, borderRadius: 7, padding: "9px 12px", display: "flex", flexDirection: "column", gap: 4 }}>
                    <div style={{ fontSize: 11, fontWeight: 600, color: AI.fg }}>업무로 등록한다면</div>
                    <div style={{ fontSize: 13, fontWeight: 600, color: TEXT.ink }}>{outcome.suggestion.title}</div>
                    {outcome.suggestion.summary && <div style={{ fontSize: 12, color: TEXT.body }}>{outcome.suggestion.summary}</div>}
                    <div style={{ fontSize: 11, color: TEXT.sub }}>
                      {[outcome.suggestion.category && `카테고리 ${catLabel(outcome.suggestion.category)}`, outcome.suggestion.tags.length && outcome.suggestion.tags.map((t) => `#${t}`).join(" ")]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                  </div>
                )}
                <WikiLinkContext.Provider value={links}>
                  <div style={{ fontSize: 13, lineHeight: 1.7, color: TEXT.ink, minHeight: 80 }}>
                    {shownText ? <MarkdownView blocks={blocks} inline /> : <span style={{ color: TEXT.hint }}>답을 기다리는 중…</span>}
                  </div>
                </WikiLinkContext.Provider>
                {outcome && outcome.cited.length > 0 && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                    <span style={{ fontSize: 11, color: TEXT.sub }}>근거 페이지</span>
                    {outcome.cited.map((p) => (
                      <Box key={p.path} role="button" onClick={() => links.open(p.stem)} style={chipStyle(peek?.path === p.path)} title="창 안에서 미리 보기">
                        {p.title}
                      </Box>
                    ))}
                  </div>
                )}
                {notes.length > 0 && (
                  <details>
                    <summary style={{ fontSize: 11.5, color: TEXT.sub, cursor: "pointer" }}>
                      그림 분석 {notes.filter((n) => n.text).length}/{notes.length}장
                    </summary>
                    <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}>
                      {notes.map((n) => (
                        <div key={n.path} style={{ display: "flex", gap: 10 }}>
                          <img src={props.imageSrc(n.path)} alt="" style={{ width: 96, height: 64, objectFit: "cover", borderRadius: 4, flex: "0 0 auto", background: "#f6f4f0" }} />
                          <div style={{ fontSize: 11.5, lineHeight: 1.6, color: n.error ? "#c04a4a" : TEXT.body, whiteSpace: "pre-wrap", minWidth: 0 }}>
                            <b>{n.name}</b>
                            {"\n"}
                            {n.error ? `분석하지 못했습니다 — ${n.error}` : n.text}
                          </div>
                        </div>
                      ))}
                    </div>
                  </details>
                )}

                {/* ── 서브업무로 ─────────────────────────────── */}
                {phase === "result" && action === "sub" && (
                  <div style={{ border: "1px solid #ece8e0", borderRadius: 7, padding: "10px 12px", display: "flex", flexDirection: "column", gap: 8 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 600 }}>서브업무로 등록 — 어느 업무에?</div>
                    <Input value={subQuery} onChange={(e) => setSubQuery(e.target.value)} placeholder="업무 찾기" style={inputStyle} focusStyle={inputFocus} />
                    <div style={{ display: "flex", flexDirection: "column", gap: 2, maxHeight: 200, overflow: "auto" }}>
                      {subList.map((t) => (
                        <Box
                          key={t.id}
                          role="radio"
                          aria-checked={subTask === t.id}
                          onClick={() => setSubTask(t.id)}
                          style={{
                            padding: "5px 8px",
                            borderRadius: 5,
                            fontSize: 12.5,
                            cursor: "pointer",
                            background: subTask === t.id ? "#eef3fd" : undefined,
                            color: subTask === t.id ? "#2f5cbb" : TEXT.ink,
                          }}
                          hover={subTask === t.id ? undefined : { background: "#f4f1ec" }}
                        >
                          {t.title}
                          {t.category && <span style={{ color: TEXT.hint, fontSize: 11 }}> · {catLabel(t.category)}</span>}
                        </Box>
                      ))}
                      {!subList.length && <div style={{ fontSize: 12, color: TEXT.hint, padding: 6 }}>맞는 업무가 없습니다</div>}
                    </div>
                    <div>
                      <div style={labelStyle}>노트 이름</div>
                      <Input value={subName} onChange={(e) => setSubName(e.target.value)} style={inputStyle} focusStyle={inputFocus} />
                    </div>
                    <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                      <GhostButton onClick={() => setAction(null)}>취소</GhostButton>
                      <PrimaryButton onClick={() => void toSub()} disabled={!subTask || !subName.trim()} busy={subBusy}>
                        서브업무 만들기
                      </PrimaryButton>
                    </div>
                  </div>
                )}

                {/* ── 메모로 ─────────────────────────────────── */}
                {phase === "result" && action === "memo" && (
                  <div style={{ border: "1px solid #ece8e0", borderRadius: 7, padding: "10px 12px", display: "flex", flexDirection: "column", gap: 8 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span style={{ fontSize: 12.5, fontWeight: 600 }}>메모로 붙이기 — 길이</span>
                      {MEMO_LIMITS.map((n) => (
                        <Box key={n} role="radio" aria-checked={limit === n && !!memo} onClick={() => void condense(n)} style={chipStyle(limit === n && (!!memo || memoBusy))}>
                          {n === 150 ? "짧게" : n === 300 ? "보통" : "길게"} {n}자
                        </Box>
                      ))}
                      {memoBusy && (
                        <span style={{ fontSize: 11.5, display: "flex", gap: 6, alignItems: "center" }}>
                          <AiSignal size={6} />
                          <AiStep>줄이는 중</AiStep>
                        </span>
                      )}
                    </div>
                    {memoErr && <div style={{ fontSize: 11.5, color: "#c04a4a" }}>{memoErr}</div>}
                    <TextArea
                      value={memo}
                      onChange={(e) => setMemo(e.target.value)}
                      placeholder="길이를 고르면 AI 가 줄입니다. 붙이기 전에 고칠 수 있습니다(**굵게** 가능)."
                      style={{ ...inputStyle, height: 150, padding: "8px 9px", lineHeight: 1.6, resize: "vertical" }}
                      focusStyle={inputFocus}
                    />
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span style={{ fontSize: 11.5, fontFamily: "'Roboto Mono',monospace", color: memoLen > limit ? "#c04a4a" : TEXT.sub }}>
                        {memoLen}/{limit}자{memoLen > limit ? " — 넘었습니다" : ""}
                      </span>
                      <div style={{ flex: 1 }} />
                      <GhostButton onClick={() => setAction(null)}>취소</GhostButton>
                      <PrimaryButton onClick={toMemo} disabled={!memo.trim() || memoBusy}>
                        보드에 붙이기
                      </PrimaryButton>
                    </div>
                  </div>
                )}
              </>
            )}
            {error && <Notice tone="error">{error}</Notice>}
          </div>

          {/* ── 인용 페이지 미리 보기 ─────────────────────────────── */}
          {peek && (
            <div style={{ flex: "0 0 320px", borderLeft: "1px solid #ece8e0", display: "flex", flexDirection: "column", minHeight: 0, background: "#fcfbf9" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "8px 10px", borderBottom: "1px solid #f0ede7" }}>
                <span style={{ fontSize: 12.5, fontWeight: 600, flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{peek.title}</span>
                <Box
                  role="button"
                  title="위키 화면에서 연다 — 검토 창은 닫힌다"
                  onClick={() => {
                    useWiki.getState().navigate(peek.path);
                    s.setScreen("wiki");
                    close();
                  }}
                  style={{ fontSize: 11, color: "#2f5cbb", cursor: "pointer" }}
                >
                  위키에서 열기
                </Box>
                <Box role="button" onClick={() => setPeek(null)} style={{ fontSize: 12, color: TEXT.sub, cursor: "pointer", padding: "0 4px" }}>
                  ×
                </Box>
              </div>
              <div style={{ flex: 1, overflow: "auto", padding: "8px 12px", fontSize: 12.5, lineHeight: 1.65 }}>
                <WikiLinkContext.Provider value={links}>
                  <MarkdownView blocks={peekBlocks} inline />
                </WikiLinkContext.Provider>
              </div>
            </div>
          )}
        </div>

        <ModalFooter>
          {phase === "input" && (
            <>
              <span style={{ flex: 1, fontSize: 11.5, color: TEXT.hint }}>
                {chosen.length ? `그림 ${chosen.length}장을 먼저 분석합니다 · ` : ""}위키에는 쓰지 않습니다 — 결과를 보고 등록할지 고릅니다
              </span>
              <GhostButton onClick={close}>닫기</GhostButton>
              <PrimaryButton onClick={() => void start()} disabled={!canStart}>
                검토 시작
              </PrimaryButton>
            </>
          )}
          {phase === "running" && (
            <>
              <span style={{ flex: 1, fontSize: 11.5, color: TEXT.hint }}>Esc 로 멈춥니다</span>
              <GhostButton onClick={() => ctrl.current?.abort()}>멈추기</GhostButton>
            </>
          )}
          {phase === "result" && (
            <>
              <GhostButton onClick={() => setPhase("input")} title="입력으로 돌아가 다시 검토">
                다시 검토
              </GhostButton>
              <div style={{ flex: 1 }} />
              <GhostButton onClick={close}>닫기</GhostButton>
              <GhostButton onClick={() => setAction(action === "memo" ? null : "memo")}>메모로 붙이기</GhostButton>
              <GhostButton onClick={() => setAction(action === "sub" ? null : "sub")} disabled={!props.tasks.length}>
                서브업무로 등록
              </GhostButton>
              <PrimaryButton onClick={toNewTask}>신규 업무로 등록</PrimaryButton>
            </>
          )}
        </ModalFooter>
      </div>
    </Modal>
  );
}

const NO_PAGES: api.WikiPageMeta[] = [];
