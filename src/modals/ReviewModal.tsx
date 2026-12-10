/**
 * 업무 보드의 [요청 분석] — 받은 요청(글)과 첨부(메일 · 파일 · 폴더 여러 개)를 읽어 LLM 위키에 비추어 분석하고(`lib/wiki/review.ts`),
 * 종합 리포트를 신규 업무 · 기존 업무 · 위키 · 메모로 옮긴다. 그냥 닫아도 된다(아무 데도 쓰지 않는다).
 *
 * 1. 입력(`ReviewCompose`) — 글 칸이 기본이고, 메일 · 파일 · 폴더를 끌어 놓거나 골라 첨부 경로를 여러 개 올리고 뺀다.
 *    첨부가 있으면 글은 비워도 된다.
 * 2. 분석 — 글 → 첨부 순서대로 읽는다(`collectMaterials`): 메일은 머리 줄 · 본문 · 체크한 그림, 폴더는 하위 파일 전부를 이름순으로,
 *    파일은 내용(텍스트 · Office · 그림). DRM 으로 보이는 파일 · 읽지 못하는 형식 · 실패는 사유를 붙여 건너뛰고 다음으로 간다.
 *    이어 요청 분석 → 근거 찾기 → 리포트 쓰기. 기다리는 동안 자료가 리포트로 모이는 애니메이션(`FlowAnim` analyze).
 * 3. 결과 — 자료 띠(읽음 · 건너뜀 · 실패와 사유) · 리포트(인용 페이지는 창 안에서 미리 본다) · 업무 제안, 그리고
 *    * [신규 업무로 등록] 새 업무 창을 제안으로 채워 연다. 만들면 `요청 분석.md` · 그림 · 원본 메일이 업무 폴더에 들어간다.
 *    * [기존 업무에 넣기] 업무를 다시 읽고 알맞은 자리 · 진행 기록에 덧붙이는 안을 미리 보고 적용하거나, 새 서브업무 노트로(`ReviewPlace`).
 *    * [위키로 등록] 리포트를 `<Vault>/Reports/<날짜> <제목>.md` 로 저장하고 파일 학습과 같은 길로 위키에 학습시킨다.
 *    * [메모로 붙이기] 150 · 300 · 600자 중 골라 AI 가 줄이고, 고친 뒤 보드 가운데에 메모로 붙인다.
 *    고른 방향마다 그에 맞는 애니메이션을 보인다.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import * as api from "../lib/api";
import type { TaskMeta } from "../lib/api";
import { knownCategories, label as catLabel } from "../lib/category";
import { AI, DANGER, GREEN, TEXT, TOAST } from "../lib/design";
import { joinPath, nowStamp, today } from "../lib/format";
import { mdParse } from "../lib/markdown";
import { CANCELED } from "../lib/runOnce";
import { collectMaterials, type Collected, type CollectDeps, type Progress } from "../lib/review/collect";
import { AiSignal, AiStep, Box, TextArea, reducedMotion } from "../lib/ui";
import { learnFile } from "../lib/wiki/learn";
import { resolveLink } from "../lib/wiki/links";
import {
  MEMO_LIMITS,
  analyzeImages,
  condenseForMemo,
  digestMaterial,
  noteName,
  reviewNote,
  reviewRequest,
  type Material,
  type ReviewOutcome,
} from "../lib/wiki/review";
import FlowAnim, { atLeast, type AnalyzeStage } from "../components/FlowAnim";
import MarkdownView, { WikiLinkContext } from "../components/MarkdownView";
import { routeInfo, routeRun, useAi } from "../store/aiStore";
import { useReview } from "../store/reviewStore";
import { useStore, type NewTaskAttach } from "../store/useStore";
import { useWiki } from "../store/wikiStore";
import { Notice, RouteLabel, chipStyle } from "./AssistParts";
import { GhostButton, Modal, ModalFooter, PrimaryButton, inputFocus, inputStyle } from "./Modal";
import ReviewCompose, { KindIcon, useAttachments } from "./ReviewCompose";
import ReviewPlace from "./ReviewPlace";

export interface ReviewBoardActions {
  /** 보드에 오른 업무(진행 중 · 보류) — 기존 업무에 넣을 곳. */
  tasks: TaskMeta[];
  /** 보드에서 고른 업무 카드 — 기존 업무에 넣기의 기본 대상. */
  defaultTaskId: string | null;
  /** 임시 폴더의 그림 → `asset:` 주소. */
  imageSrc: (path: string) => string;
  /** 보드 가운데에 메모를 붙인다. */
  addMemo: (text: string, limit: number) => void;
  /** 업무 폴더에 노트를 만들고 보드에 서브업무 카드로 놓는다. 성공하면 `true`. */
  addSub: (task: TaskMeta, attach: NewTaskAttach) => Promise<boolean>;
  /** 기존 업무에 넣었다 — 카드를 빛내고 알린다. */
  onPlaced: (task: TaskMeta, paths: string[]) => void;
  /** 새 업무 창을 제안으로 채워 연다. */
  newTask: (draft: { title: string; summary: string; tags: string[]; category: string; attach: NewTaskAttach }) => void;
}

type Phase = "input" | "running" | "result";
type Action = null | "place" | "memo" | "wiki";
type StepKey = "read" | "find" | "search" | "write";
const STEP_ORDER: StepKey[] = ["read", "find", "search", "write"];
const STEP_LABEL: Record<StepKey, string> = { read: "자료 읽기", find: "요청 분석", search: "근거 찾기", write: "리포트 쓰기" };
const stepOf = (s: AnalyzeStage): StepKey => (s === "digest" ? "read" : s);

/** 자료 하나의 모양 · 색. */
const matKind = (m: Material) => (m.kind === "text" ? "text" : m.kind === "eml" ? "eml" : m.kind === "image" ? "image" : "file");
const matTone = (m: Material) =>
  m.status === "ok"
    ? { fg: "#256b47", bg: "#e9f4ee", bd: "#c9e4d5", icon: GREEN }
    : m.status === "skip"
      ? { fg: TEXT.sub, bg: "#f4f2ee", bd: "#e6e2da", icon: TEXT.off }
      : { fg: DANGER.fg, bg: DANGER.bg, bd: DANGER.bd, icon: DANGER.solid };

export default function ReviewModal(props: ReviewBoardActions & { onClose: () => void }) {
  const s = useStore();
  const ai = useAi();
  const info = routeInfo(ai, "board.review");
  const vault = s.settings.vault;
  const categories = useMemo(() => knownCategories(s.tasks).map((c) => c.path), [s.tasks]);

  const [phase, setPhase] = useState<Phase>("input");
  const [text, setText] = useState("");
  const [pasted, setPasted] = useState<api.ReviewImageFile[]>([]);
  /** 붙여넣은 그림의 임시 회차 폴더. */
  const [pasteDir, setPasteDir] = useState<string | null>(null);
  const [pastePicked, setPastePicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [dropNote, setDropNote] = useState<string | null>(null);
  /** 검토 임시 회차 — 창을 닫으면 지운다(새 업무로 넘겼으면 그림이 복사될 때까지 둔다). */
  const dirs = useRef<Set<string>>(new Set());
  const att = useAttachments({ onDir: (d) => dirs.current.add(d), onError: setError });

  const [progress, setProgress] = useState<Progress | null>(null);
  const [stage, setStage] = useState<AnalyzeStage>("read");
  const [seen, setSeen] = useState<StepKey[]>([]);
  const [now, setNow] = useState("");
  const [partial, setPartial] = useState("");
  const ctrl = useRef<AbortController | null>(null);

  const [outcome, setOutcome] = useState<ReviewOutcome | null>(null);
  const [used, setUsed] = useState<{ collected: Collected; direct: string[] } | null>(null);
  const [action, setAction] = useState<Action>(null);
  /** 신규 업무로 넘기기 전 잠깐의 애니메이션. */
  const [going, setGoing] = useState(false);
  /** 기존 업무에 쓰는 중 — Esc 로 닫지 않는다. */
  const [locked, setLocked] = useState(false);

  const [limit, setLimit] = useState<number>(300);
  const [memo, setMemo] = useState("");
  const [memoBusy, setMemoBusy] = useState(false);
  const [memoErr, setMemoErr] = useState<string | null>(null);
  const memoCtrl = useRef<AbortController | null>(null);

  const [wikiBusy, setWikiBusy] = useState(false);
  const [wikiStep, setWikiStep] = useState("");
  const [wikiErr, setWikiErr] = useState<string | null>(null);
  const wikiCtrl = useRef<AbortController | null>(null);

  const [peek, setPeek] = useState<{ path: string; title: string; content: string } | null>(null);
  const actRef = useRef<HTMLDivElement | null>(null);
  /** 새 업무 창으로 넘겼다 — 그림은 업무를 만들 때 복사되므로 임시 폴더를 지우지 않는다. */
  const handedOff = useRef(false);
  if (pasteDir) dirs.current.add(pasteDir);

  const close = () => {
    ctrl.current?.abort();
    memoCtrl.current?.abort();
    wikiCtrl.current?.abort();
    if (!handedOff.current) for (const d of dirs.current) void api.reviewCleanup(d).catch(() => {});
    props.onClose();
  };

  // 옮길 곳을 열면(또는 애니메이션이 뜨면) 리포트 아래의 그 자리까지 내린다.
  useEffect(() => {
    if (!action && !going) return;
    const raf = requestAnimationFrame(() => actRef.current?.scrollIntoView({ block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" }));
    return () => cancelAnimationFrame(raf);
  }, [action, going]);

  // 인용 링크를 풀 위키 목록 — 위키 화면에 아직 가지 않았으면 비어 있다.
  useEffect(() => {
    if (!useWiki.getState().status) void useWiki.getState().refresh();
  }, []);

  // 끌어 놓은 경로(창이 열려 있으면 무엇이든) → 첨부.
  const drop = useReview((x) => x.drop);
  useEffect(() => {
    if (!drop) return;
    void att.add(drop.paths);
    if (phase !== "input") setDropNote(`첨부 ${drop.paths.length}개를 보탰습니다 — [다시 분석] 에서 함께 분석합니다`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drop?.n]);

  const onPasteImage = async (img: { bytes: Uint8Array; ext: string; mime: string }) => {
    try {
      const r = await api.reviewSaveImage(img.bytes, img.ext, pasteDir);
      setPasteDir(r.dir);
      const n = pasted.length + 1;
      setPasted((p) => [...p, { name: `붙여넣은 그림 ${n}.${img.ext}`, mime: img.mime, path: r.path, size: img.bytes.length, inline: true }]);
      setPastePicked((p) => new Set([...p, r.path]));
    } catch (err) {
      setError(`그림을 붙이지 못했습니다 — ${api.errMessage(err)}`);
    }
  };
  const togglePaste = (path: string) =>
    setPastePicked((p) => {
      const n = new Set(p);
      if (n.has(path)) n.delete(path);
      else n.add(path);
      return n;
    });

  const chosenPasted = pasted.filter((i) => pastePicked.has(i.path));
  const hasInput = !!text.trim() || att.list.length > 0 || chosenPasted.length > 0;
  const canStart = !!info.run && hasInput && !att.busy;

  const enter = (st: AnalyzeStage) => {
    setStage(st);
    const k = stepOf(st);
    setSeen((cur) => (cur.includes(k) ? cur : [...cur, k]));
  };

  const start = async () => {
    const route = routeRun(useAi.getState(), "board.review");
    if (!hasInput) return;
    if (!route) {
      setError("요청 분석에 쓸 AI 연결이 없습니다 — 설정 → AI 에서 FabriX 연결을 저장하세요");
      return;
    }
    const c = new AbortController();
    ctrl.current = c;
    setPhase("running");
    setAction(null);
    setError(null);
    setDropNote(null);
    setPartial("");
    setNow("");
    setProgress(null);
    setSeen([]);
    enter("read");
    const attachments = att.list;
    try {
      const deps: CollectDeps = {
        scan: api.reviewScan,
        readFile: api.reviewReadFile,
        parseEml: api.reviewParseEml,
        analyze: (o) => analyzeImages({ ...o, src: props.imageSrc, onStep: (st) => setNow(st) }),
        digest: (m, subject, signal) => digestMaterial({ subject, material: m, route, signal }),
      };
      const got = await collectMaterials({
        text,
        pasted: chosenPasted,
        pasteDir,
        attachments,
        deps,
        signal: c.signal,
        onProgress: (p) => {
          setProgress(p);
          enter(p.stage);
          setNow(p.note);
        },
        onDir: (d) => dirs.current.add(d),
      });
      const ok = got.input.materials.filter((m) => m.status === "ok");
      if (!ok.length) {
        const why = got.input.materials.map((m) => `${m.name} — ${m.reason || "읽지 못했습니다"}`);
        throw new Error(`읽을 수 있는 자료가 없습니다 — ${why.slice(0, 3).join(" / ")}${why.length > 3 ? ` 외 ${why.length - 3}건` : ""}`);
      }
      const a = useAi.getState();
      const out = await reviewRequest({
        root: vault,
        input: got.input,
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
      setOutcome(out);
      setUsed({ collected: got, direct: attachments.filter((x) => x.kind === "eml" && !x.error).map((x) => x.path) });
      setPhase("result");
    } catch (e) {
      const msg = api.errMessage(e);
      if (msg !== CANCELED && !c.signal.aborted) setError(msg);
      setPhase("input");
    } finally {
      ctrl.current = null;
    }
  };

  const title = outcome?.suggestion?.title || used?.collected.input.subject || "요청";
  /** 업무 폴더에 적을 노트 — 그림 · 직접 올린 원본 메일은 복사한 뒤의 경로로. */
  const attachFor = (name: string, heading: string): NewTaskAttach => ({
    name: `${noteName(name)}.md`,
    images: used?.collected.images ?? [],
    emls: used?.direct ?? [],
    build: (files) => reviewNote({ title: heading, input: used!.collected.input, outcome: outcome!, images: files.images, emls: files.emls, at: nowStamp() }),
  });
  /** 기존 업무에 넣을 리포트 — 분석 결과에 건너뛴 자료 목록을 붙인다(LLM 이 아니라 앱이 적는다). */
  const placeReport = () => {
    const skipped = (used?.collected.input.materials ?? []).filter((m) => m.status !== "ok");
    return [
      outcome?.answer.trim() ?? "",
      ...(skipped.length ? ["", "## 읽지 못한 자료", ...skipped.map((m) => `- ${m.name} — ${m.reason || "읽지 못했습니다"}`)] : []),
    ].join("\n");
  };

  const toNewTask = async () => {
    if (!outcome || !used || going) return;
    const sg = outcome.suggestion;
    setGoing(true);
    // 카드가 보드로 내려앉는 모습을 한 번 보이고 넘긴다.
    await new Promise((r) => setTimeout(r, 1000));
    props.newTask({
      title,
      summary: sg?.summary || outcome.summary,
      tags: sg?.tags ?? [],
      category: sg?.category ?? "",
      attach: attachFor("요청 분석", `요청 분석 — ${title}`),
    });
    handedOff.current = true;
    close();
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
      setMemo(await atLeast(condenseForMemo({ answer: outcome.answer, title, limit: n, route, signal: c.signal })));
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

  const wikiRel = `Reports/${today()} ${noteName(title)}.md`;
  const toWiki = async () => {
    if (!outcome || !used || wikiBusy) return;
    const route = routeRun(useAi.getState(), "wiki.learn");
    if (!route) {
      setWikiErr("파일 학습에 쓸 AI 연결이 없습니다 — 설정 → AI 에서 FabriX 연결을 저장하세요");
      return;
    }
    const c = new AbortController();
    wikiCtrl.current = c;
    setWikiBusy(true);
    setWikiErr(null);
    setWikiStep("리포트 저장 중");
    try {
      const path = joinPath(vault, wikiRel);
      await api.writeTextFile(path, reviewNote({ title: `요청 분석 — ${title}`, input: used.collected.input, outcome, at: nowStamp() }));
      const st = useStore.getState().settings;
      const a = useAi.getState();
      const out = await atLeast(
        learnFile({
          root: vault,
          path,
          route,
          depth: st.wikiDepth,
          maxPages: st.wikiMaxPages,
          ai: { packs: a.packs, settings: a.settings },
          signal: c.signal,
          onStep: setWikiStep,
        }),
        1200,
      );
      await useWiki.getState().refresh();
      const first = out.result.written[0];
      useStore
        .getState()
        .toast("위키로 등록했습니다", `페이지 ${out.result.written.length}장 · ${wikiRel}${out.truncated ? " · 앞부분만 학습" : ""}`, TOAST.violet, {
          action: first
            ? {
                label: "위키에서 보기",
                run: () => {
                  useWiki.getState().navigate(first.path);
                  useStore.getState().setScreen("wiki");
                },
              }
            : undefined,
        });
      close();
    } catch (e) {
      const msg = api.errMessage(e);
      if (msg !== CANCELED && !c.signal.aborted) setWikiErr(msg);
    } finally {
      if (wikiCtrl.current === c) wikiCtrl.current = null;
      setWikiBusy(false);
    }
  };

  // 인용 링크 — 창 안에서 미리 본다(위키로 가면 결과가 사라진다). [위키에서 열기] 는 따로.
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
  const materials = used?.collected.input.materials ?? [];
  const skipped = materials.filter((m) => m.status !== "ok");
  const notes = materials.flatMap((m) => m.images ?? []);
  const busy = going || locked || wikiBusy;

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    if (peek) setPeek(null);
    else if (locked || going) return;
    else if (wikiBusy) wikiCtrl.current?.abort();
    else if (action) setAction(null);
    else if (phase === "running") ctrl.current?.abort();
    else close();
  };

  const stepRow = (k: StepKey) => {
    const at = STEP_ORDER.indexOf(stepOf(stage));
    const i = STEP_ORDER.indexOf(k);
    const st = i === at ? "run" : i < at ? (seen.includes(k) ? "done" : "skip") : "wait";
    const color = st === "done" ? "#2e8a57" : st === "run" ? AI.fg : TEXT.hint;
    const slots = progress?.slots ?? [];
    const doneN = slots.filter((x) => x.state !== "wait" && x.state !== "run").length;
    return (
      <div key={k} style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12, color }}>
        <span style={{ width: 12, display: "flex", justifyContent: "center" }}>
          {st === "run" ? <AiSignal size={6} /> : st === "done" ? "✓" : st === "skip" ? "–" : "·"}
        </span>
        <span style={{ fontWeight: st === "run" ? 600 : 400 }}>{STEP_LABEL[k]}</span>
        {k === "read" && slots.length > 0 && (
          <span style={{ color: TEXT.sub, fontFamily: "'Roboto Mono',monospace", fontSize: 11 }}>
            {doneN}/{slots.length}
          </span>
        )}
        {st === "skip" && <span style={{ color: TEXT.hint }}>건너뜀 — 위키가 비어 있습니다</span>}
      </div>
    );
  };

  return (
    <Modal width={880} onClose={busy ? () => {} : close} label="요청 분석">
      <div onKeyDown={onKey} style={{ display: "flex", flexDirection: "column", maxHeight: "min(88vh, 860px)", minHeight: 0 }}>
        {/* ── 머리띠 ───────────────────────────────────────────── */}
        <div style={{ flex: "0 0 40px", display: "flex", alignItems: "center", gap: 9, padding: "0 14px", borderBottom: "1px solid #e6e2da", background: "#faf9f6" }}>
          <span style={{ fontSize: 14, fontWeight: 600 }}>요청 분석</span>
          <span style={{ fontSize: 12, color: TEXT.hint }}>글 · 메일 · 파일 · 폴더로 받은 요청을 위키에 비추어 분석합니다</span>
          <div style={{ flex: 1 }} />
          <RouteLabel info={info} />
        </div>

        <div style={{ flex: 1, minHeight: 0, overflow: "auto", display: "flex" }}>
          <div style={{ flex: 1, minWidth: 0, padding: "12px 16px 16px", display: "flex", flexDirection: "column", gap: 12 }}>
            {/* ── 입력 ─────────────────────────────────────────── */}
            {phase === "input" && (
              <>
                <ReviewCompose
                  text={text}
                  setText={setText}
                  pasted={pasted}
                  pastePicked={pastePicked}
                  onPasteImage={(img) => void onPasteImage(img)}
                  togglePaste={togglePaste}
                  att={att}
                  imageSrc={props.imageSrc}
                  onError={setError}
                />
                {!info.run && <Notice tone="warn">요청 분석에 쓸 AI 연결이 없습니다 — 설정 → AI 에서 FabriX 연결을 저장하세요.</Notice>}
              </>
            )}

            {/* ── 분석 중 ─────────────────────────────────────── */}
            {phase === "running" && (
              <>
                <FlowAnim
                  kind="analyze"
                  slots={progress?.slots ?? []}
                  at={progress?.at ?? -1}
                  stage={stage}
                  caption={now ? <AiStep>{now}</AiStep> : "준비 중"}
                />
                <div style={{ display: "flex", gap: 18, flexWrap: "wrap", alignItems: "center", justifyContent: "center" }}>{STEP_ORDER.map(stepRow)}</div>
                {progress && progress.slots.some((x) => x.state === "skip" || x.state === "fail") && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                    {progress.slots
                      .filter((x) => x.state === "skip" || x.state === "fail")
                      .slice(-4)
                      .map((x) => (
                        <div key={x.key} style={{ fontSize: 11.5, color: x.state === "fail" ? DANGER.fg : TEXT.sub }}>
                          {x.state === "fail" ? "! " : "– "}
                          {x.name} — {x.reason || "건너뜀"}
                        </div>
                      ))}
                  </div>
                )}
                {partial && (
                  <WikiLinkContext.Provider value={links}>
                    <div style={{ fontSize: 13, lineHeight: 1.7, color: TEXT.ink, borderTop: "1px solid #f0ede7", paddingTop: 10 }}>
                      <MarkdownView blocks={blocks} inline />
                    </div>
                  </WikiLinkContext.Provider>
                )}
              </>
            )}

            {/* ── 결과 ─────────────────────────────────────────── */}
            {phase === "result" && outcome && (
              <>
                {/* 자료 띠 */}
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 5, alignItems: "center" }}>
                    <span style={{ fontSize: 11, color: TEXT.sub, marginRight: 2 }}>
                      자료 {materials.length}건{skipped.length ? ` · 읽지 못함 ${skipped.length}` : ""}
                    </span>
                    {materials.slice(0, 24).map((m) => {
                      const t = matTone(m);
                      return (
                        <span
                          key={m.id}
                          title={`${m.name}${m.type ? ` · ${m.type}` : ""}${m.reason ? `\n${m.reason}` : ""}${m.digest ? "\n(길어서 요약해 실었습니다)" : m.truncated ? "\n(앞부분만 읽었습니다)" : ""}`}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 4,
                            maxWidth: 200,
                            fontSize: 11,
                            color: t.fg,
                            background: t.bg,
                            border: `1px solid ${t.bd}`,
                            borderRadius: 10,
                            padding: "1px 7px 1px 4px",
                          }}
                        >
                          <KindIcon kind={matKind(m)} color={t.icon} />
                          <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{m.name}</span>
                        </span>
                      );
                    })}
                    {materials.length > 24 && <span style={{ fontSize: 11, color: TEXT.sub }}>외 {materials.length - 24}건</span>}
                  </div>
                  {skipped.length > 0 && (
                    <details open={skipped.length <= 3}>
                      <summary style={{ fontSize: 11.5, color: TEXT.sub, cursor: "pointer" }}>읽지 못한 자료 {skipped.length}건 — 사유</summary>
                      <div style={{ display: "flex", flexDirection: "column", gap: 2, marginTop: 4, maxHeight: 140, overflow: "auto" }}>
                        {skipped.map((m) => (
                          <div key={m.id} style={{ fontSize: 11.5, color: m.status === "fail" ? DANGER.fg : TEXT.body }} title={m.path}>
                            {m.code === "drm" ? "🔒 " : m.status === "fail" ? "! " : "– "}
                            <b style={{ fontWeight: 600 }}>{m.name}</b> — {m.reason || "읽지 못했습니다"}
                          </div>
                        ))}
                      </div>
                    </details>
                  )}
                </div>
                {dropNote && <Notice tone="muted">{dropNote}</Notice>}
                {outcome.empty && (
                  <Notice tone="warn">위키가 비어 있어 근거 없이 분석했습니다 — 위키 → [파일 학습] 으로 관련 문서를 학습시키면 근거가 붙습니다.</Notice>
                )}
                {outcome.suggestion && (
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
                  <div style={{ fontSize: 13, lineHeight: 1.7, color: TEXT.ink, minHeight: 80, flexShrink: 0 }}>
                    <MarkdownView blocks={blocks} inline />
                  </div>
                </WikiLinkContext.Provider>
                {outcome.cited.length > 0 && (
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
                          <div style={{ fontSize: 11.5, lineHeight: 1.6, color: n.error ? DANGER.solid : TEXT.body, whiteSpace: "pre-wrap", minWidth: 0 }}>
                            <b>{n.name}</b>
                            {"\n"}
                            {n.error ? `분석하지 못했습니다 — ${n.error}` : n.text}
                          </div>
                        </div>
                      ))}
                    </div>
                  </details>
                )}

                {/* 옮기는 중 / 옮길 곳 — 리포트 아래, 열면 보이는 곳까지 스크롤 */}
                <div ref={actRef} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {going && (
                    <FlowAnim
                      kind="task"
                      title={title}
                      zone={outcome.suggestion?.category ? catLabel(outcome.suggestion.category) : ""}
                      caption="업무 카드를 만들어 보드로 — 새 업무 창에서 확인합니다"
                    />
                  )}
                  {action === "place" && !going && (
                    <ReviewPlace
                      tasks={props.tasks}
                      defaultTaskId={props.defaultTaskId}
                      title={title}
                      report={placeReport()}
                      attach={(name) => attachFor(name, name)}
                      addSub={props.addSub}
                      onPlaced={props.onPlaced}
                      onDone={close}
                      onCancel={() => setAction(null)}
                      onBusy={setLocked}
                    />
                  )}
                  {action === "wiki" && !going && (
                    <div style={panel}>
                      {wikiBusy ? (
                        <>
                          <FlowAnim kind="wiki" caption={<AiStep>{wikiStep || "준비 중"}</AiStep>} />
                          <div style={{ display: "flex", justifyContent: "flex-end" }}>
                            <GhostButton onClick={() => wikiCtrl.current?.abort()}>멈추기</GhostButton>
                          </div>
                        </>
                      ) : (
                        <>
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <span style={{ fontSize: 12.5, fontWeight: 600 }}>위키로 등록</span>
                            <div style={{ flex: 1 }} />
                            <RouteLabel info={routeInfo(ai, "wiki.learn")} />
                          </div>
                          <div style={{ fontSize: 12, color: TEXT.body, lineHeight: 1.6 }}>
                            리포트를 <code style={codeStyle}>{wikiRel}</code> 로 저장하고 파일 학습과 같은 방식으로 위키에 학습시킵니다(소스 페이지 ·
                            관련 페이지). 같은 제목으로 다시 등록하면 같은 소스가 갱신됩니다.
                          </div>
                          {wikiErr && <div style={{ fontSize: 11.5, color: DANGER.fg }}>{wikiErr}</div>}
                          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                            <GhostButton onClick={() => setAction(null)}>취소</GhostButton>
                            <PrimaryButton onClick={() => void toWiki()} disabled={!routeInfo(ai, "wiki.learn").run}>
                              위키로 등록
                            </PrimaryButton>
                          </div>
                        </>
                      )}
                    </div>
                  )}
                  {action === "memo" && !going && (
                    <div style={panel}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span style={{ fontSize: 12.5, fontWeight: 600 }}>메모로 붙이기 — 길이</span>
                        {MEMO_LIMITS.map((n) => (
                          <Box key={n} role="radio" aria-checked={limit === n && !!memo} onClick={() => void condense(n)} style={chipStyle(limit === n && (!!memo || memoBusy))}>
                            {n === 150 ? "짧게" : n === 300 ? "보통" : "길게"} {n}자
                          </Box>
                        ))}
                      </div>
                      {memoBusy && <FlowAnim kind="memo" caption={<AiStep>{`${limit}자로 줄이는 중`}</AiStep>} />}
                      {memoErr && <div style={{ fontSize: 11.5, color: DANGER.solid }}>{memoErr}</div>}
                      {!memoBusy && (
                        <TextArea
                          value={memo}
                          onChange={(e) => setMemo(e.target.value)}
                          placeholder="길이를 고르면 AI 가 줄입니다. 붙이기 전에 고칠 수 있습니다(**굵게** 가능)."
                          style={{ ...inputStyle, height: 150, padding: "8px 9px", lineHeight: 1.6, resize: "vertical" }}
                          focusStyle={inputFocus}
                        />
                      )}
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span style={{ fontSize: 11.5, fontFamily: "'Roboto Mono',monospace", color: memoLen > limit ? DANGER.solid : TEXT.sub }}>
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
                </div>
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
                  title="위키 화면에서 연다 — 분석 창은 닫힌다"
                  onClick={() => {
                    if (busy) return;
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
                {att.list.length ? `글${text.trim() ? "" : "(없음)"} → 첨부 ${att.list.length}개 순서로 읽습니다 · ` : ""}위키에는 쓰지 않습니다 — 결과를 보고 옮길 곳을 고릅니다
              </span>
              <GhostButton onClick={close}>닫기</GhostButton>
              <PrimaryButton onClick={() => void start()} disabled={!canStart}>
                분석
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
              <GhostButton onClick={() => setPhase("input")} disabled={busy} title="입력으로 돌아가 글 · 첨부를 고쳐 다시 분석">
                다시 분석
              </GhostButton>
              <div style={{ flex: 1 }} />
              <GhostButton onClick={close} disabled={busy}>
                닫기
              </GhostButton>
              <GhostButton onClick={() => setAction(action === "memo" ? null : "memo")} disabled={busy}>
                메모로 붙이기
              </GhostButton>
              <GhostButton onClick={() => setAction(action === "wiki" ? null : "wiki")} disabled={busy}>
                위키로 등록
              </GhostButton>
              <GhostButton onClick={() => setAction(action === "place" ? null : "place")} disabled={busy || !props.tasks.length}>
                기존 업무에 넣기
              </GhostButton>
              <PrimaryButton onClick={() => void toNewTask()} disabled={busy}>
                신규 업무로 등록
              </PrimaryButton>
            </>
          )}
        </ModalFooter>
      </div>
    </Modal>
  );
}

const NO_PAGES: api.WikiPageMeta[] = [];
const panel: React.CSSProperties = {
  border: "1px solid #ece8e0",
  borderRadius: 7,
  padding: "10px 12px",
  display: "flex",
  flexDirection: "column",
  gap: 8,
};
const codeStyle: React.CSSProperties = { fontFamily: "'Roboto Mono',monospace", fontSize: 11.5, background: "#f4f1ec", borderRadius: 3, padding: "0 4px" };
