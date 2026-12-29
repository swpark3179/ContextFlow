/**
 * 업무 보드의 [요청 분석] — 받은 요청(글)과 첨부(메일 · 파일 · 폴더 여러 개)를 두 단계로 분석하고(`lib/wiki/review.ts`),
 * 원본 리포트를 신규 업무 · 기존 업무 · 위키 · 메모로 옮긴다. 그냥 닫아도 된다(아무 데도 쓰지 않는다). 분석은 늘 복잡한 분석 모델.
 *
 * 창은 앱 수준(`App.tsx`)에 있다 — 접어도(진행 알약), 보드를 떠나도 입력 · 진행 · 결과와 도는 분석이 그대로 남는다.
 *
 * 1. 입력(`ReviewCompose`) — 글 칸이 기본이고, 메일 · 파일 · 폴더를 끌어 놓거나 골라 첨부 경로를 여러 개 올리고 뺀다.
 *    첨부가 있으면 글은 비워도 된다. [파일별 상세 리포트](기본 켬) — 파일마다 끝까지 읽고 따로 리포트를 쓴다.
 * 2. 분석 — 글 → 첨부 순서대로 읽는다(`collectMaterials`): 메일은 머리 줄 · 본문 · 체크한 그림, 폴더는 하위 파일 전부를 이름순으로,
 *    파일은 내용(텍스트 · Office · 그림). DRM 으로 보이는 파일 · 읽지 못하는 형식 · 실패는 사유를 붙여 건너뛰고 다음으로 간다.
 *    이어 파일별 리포트 → **① 1차 상세 분석**(자료만으로 무슨 내용인지) → 위키 질의 준비 → 근거 찾기 → **② 2차 위키 검토**(1차
 *    리포트로 위키에 다시 물은 결과). 쓰는 글은 단계 머리와 함께 흘러나온다(`FlowAnim` analyze). 1차 · 2차의 응답이 비면 답만 쓰라고
 *    다시 묻고, 또 비면 기본 슬롯 모델이 대신 쓰고, 그래도 비면 멈추지 않고 대체 내용으로 이어 가 결과에 경고를 띄운다(설정 오류 ·
 *    [멈추기] 만 멈춘다).
 *    **바깥을 누르거나 Esc 를 눌러도 멈추지 않는다** — 창이 화면 아래 진행 알약으로 접히고 분석은 뒤에서 이어진다. 멈추는 것은
 *    [멈추기] 뿐이다. 접힌 채 끝나면 알약과 토스트가 알린다.
 * 3. 결과 — 자료 띠(읽음 · 건너뜀 · 실패와 사유) · 탭 **[① 상세 분석] [② 위키 검토] [파일별 리포트 N]**(기본 ②, 인용 페이지는 창 안에서
 *    미리 본다), 그리고 옮길 곳. ② 위의 **관련 위키 페이지** 목록에서 사용자가 관련된 것만 체크한다(처음에는 2차가 인용한 것) — 체크하지
 *    않은 것은 관련 없는 것이라 저장 · 등록 · 메모의 근거에서 빠지고(`applyRelevance`), [체크한 페이지로 ② 다시 쓰기] 로 2차만 다시
 *    쓴다(`rewriteReview`). 어디로 옮기든 **원본 리포트는 파일로** 남기고(`요청 분석/<날짜 제목>/` — 1차 · 2차 · 파일별 ·
 *    원본 메일 · 그림) 알맞은 자리에서 링크한다.
 *    * [신규 업무로 등록] 창 안에서 제목 · 요약 · 태그 · 카테고리 · 템플릿을 고쳐 곧바로 만든다. index.md 에 요청 분석(링크) ·
 *      할 일 · 확인 필요 · 진행 기록을 앱이 덧붙인다.
 *    * [기존 업무에 넣기] 업무를 다시 읽고 알맞은 자리 · 진행 기록에 덧붙이는 안(줄 끝에 근거 리포트 링크)을 미리 보고 적용하거나,
 *      2차 전문을 새 서브업무 노트로(`ReviewPlace`).
 *    * [위키로 등록] `<Vault>/Reports/<날짜> <제목>.md`(2차 + 링크) 와 같은 이름 폴더의 1차 · 파일별 리포트를 파일 학습 큐에 넣는다
 *      — 뒤에서 학습되고 보드 머리띠의 [위키 학습] 칩이 진행을 보인다.
 *    * [메모로 붙이기] 150 · 300 · 600자 중 골라 AI 가 2차 + 1차 요약을 줄이고, 고친 뒤 보드 가운데에 메모로 붙인다.
 *    옮길 때는 **창이 닫히며 리포트가 잔상으로 날아가 그 카드(또는 위키 학습 칩)에 내려앉는다**(`lib/flight.ts`). 실패하면 창이 다시
 *    펴지며 오류를 보인다.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import * as api from "../lib/api";
import { REVIEW_DIR, TASK_PREFIX, isLive } from "../lib/board";
import type { PlaceLink } from "../lib/assist/place";
import { knownCategories, label as catLabel } from "../lib/category";
import { AI, DANGER, GREEN, TEXT, TOAST } from "../lib/design";
import { bump, fly, growFrom, shrinkInto, type FlightKind } from "../lib/flight";
import { joinPath, nowStamp, today } from "../lib/format";
import { mdParse } from "../lib/markdown";
import { CANCELED } from "../lib/runOnce";
import { collectMaterials, type Collected, type CollectDeps, type Progress } from "../lib/review/collect";
import { AiSignal, AiStep, Box, Input, TextArea } from "../lib/ui";
import { resolveLink } from "../lib/wiki/links";
import {
  MEMO_LIMITS,
  REPORT_FILES_MAX,
  analysisDirName,
  analysisFiles,
  analysisIndexPlan,
  analysisLinks,
  analyzeImages,
  applyRelevance,
  blankReviewAnswer,
  citedPaths,
  condenseForMemo,
  digestMaterial,
  fileReport,
  hubNote,
  noteName,
  outcomeText,
  reviewRequest,
  rewriteReview,
  withReport,
  type Material,
  type ReviewDetail,
  type ReviewOutcome,
  type ReviewStage,
} from "../lib/wiki/review";
import { KIND_LABEL } from "../lib/wiki/prompts";
import FlowAnim, { atLeast, type AnalyzeStage } from "../components/FlowAnim";
import CategoryPicker from "../components/CategoryPicker";
import MarkdownView, { WikiLinkContext } from "../components/MarkdownView";
import { routeInfo, routeRun, useAi } from "../store/aiStore";
import { useLearn } from "../store/learnStore";
import { boardBridge, reviewBoard, useReview } from "../store/reviewStore";
import { emptyNewTask, isArchived, useStore, type NewTaskAttach } from "../store/useStore";
import { useWiki } from "../store/wikiStore";
import { Notice, RouteLabel, chipStyle } from "./AssistParts";
import { GhostButton, Modal, ModalFooter, PrimaryButton, inputFocus, inputStyle, labelStyle, pressKeys } from "./Modal";
import ReviewCompose, { KindIcon, useAttachments } from "./ReviewCompose";
import ReviewPlace from "./ReviewPlace";

type Phase = "input" | "running" | "result";
type Action = null | "task" | "place" | "memo" | "wiki";
type StepKey = "read" | "report" | "detail" | "find" | "search" | "write";
const STEP_LABEL: Record<StepKey, string> = {
  read: "자료 읽기",
  report: "파일별 리포트",
  detail: "① 1차 상세 분석",
  find: "위키 질의 준비",
  search: "근거 찾기",
  write: "② 2차 위키 검토",
};
const stepOf = (s: AnalyzeStage): StepKey => (s === "digest" ? "read" : s);
/** 단계마다 진행 줄(접힌 알약에도). */
const STAGE_NOTE: Record<ReviewStage, string> = {
  detail: "① 1차 상세 분석 — 자료를 읽고 무슨 내용인지 쓰는 중",
  find: "위키 질의 준비 — 1차 리포트로 찾을 페이지를 고르는 중",
  search: "위키에서 근거 찾는 중 — 1차의 질문 · 검색어로",
  write: "② 2차 위키 검토 — 위키 근거로 처리 방법을 쓰는 중",
};
type Tab = "detail" | "wiki" | "files";

/** 자료 하나의 모양 · 색. */
const matKind = (m: Material) => (m.kind === "text" ? "text" : m.kind === "eml" ? "eml" : m.kind === "image" ? "image" : "file");
const matTone = (m: Material) =>
  m.status === "ok"
    ? { fg: "#256b47", bg: "#e9f4ee", bd: "#c9e4d5", icon: GREEN }
    : m.status === "skip"
      ? { fg: TEXT.sub, bg: "#f4f2ee", bd: "#e6e2da", icon: TEXT.off }
      : { fg: DANGER.fg, bg: DANGER.bg, bd: DANGER.bd, icon: DANGER.solid };

const imageSrc = (p: string) => convertFileSrc(p);
const frames = (n = 2) => new Promise<void>((r) => {
  const step = (k: number) => (k ? requestAnimationFrame(() => step(k - 1)) : r());
  step(n);
});
const wikiChip = () => document.querySelector<HTMLElement>("[data-wiki-chip]");

/** 신규 업무 등록 칸. */
interface TaskForm {
  title: string;
  summary: string;
  tags: string;
  category: string;
  template: string;
}

export default function ReviewModal({ onClose }: { onClose: () => void }) {
  const s = useStore();
  const ai = useAi();
  const info = routeInfo(ai, "board.review");
  const vault = s.settings.vault;
  const archDays = s.settings.archDays;
  const categories = useMemo(() => knownCategories(s.tasks).map((c) => c.path), [s.tasks]);
  /** 보드에 오르는 업무(진행 중 · 보류) — 기존 업무에 넣을 곳. */
  const tasks = useMemo(() => s.tasks.filter((t) => isLive(t, isArchived(t, archDays))), [s.tasks, archDays]);
  const minimized = useReview((x) => x.minimized);

  const [phase, setPhase] = useState<Phase>("input");
  const [text, setText] = useState("");
  const [pasted, setPasted] = useState<api.ReviewImageFile[]>([]);
  /** 붙여넣은 그림의 임시 회차 폴더. */
  const [pasteDir, setPasteDir] = useState<string | null>(null);
  const [pastePicked, setPastePicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [dropNote, setDropNote] = useState<string | null>(null);
  /** 검토 임시 회차 — 창을 닫으면 지운다(옮긴 뒤에는 그림이 이미 복사돼 있다). */
  const dirs = useRef<Set<string>>(new Set());
  const att = useAttachments({ onDir: (d) => dirs.current.add(d), onError: setError });
  /** 파일별 상세 리포트를 쓸까(입력) · 이번 분석에서 썼나. */
  const [reports, setReports] = useState(true);
  const [runReports, setRunReports] = useState(false);

  const [progress, setProgress] = useState<Progress | null>(null);
  const [stage, setStage] = useState<AnalyzeStage>("read");
  const [seen, setSeen] = useState<StepKey[]>([]);
  const [now, setNow] = useState("");
  const [partial, setPartial] = useState("");
  /** 쓰는 중인 글이 어느 단계의 것인가. */
  const [partialOf, setPartialOf] = useState<"detail" | "write">("detail");
  /** 1차가 끝났다 — 2차를 쓰는 동안 1차를 펼쳐 볼 수 있다. */
  const [detail, setDetail] = useState<ReviewDetail | null>(null);
  const ctrl = useRef<AbortController | null>(null);

  /** 분석이 낸 그대로. 옮길 때 쓰는 것은 `outcome`(체크한 페이지만 근거로 남긴 것)이다. */
  const [raw, setRaw] = useState<ReviewOutcome | null>(null);
  /** 사용자가 관련 있다고 체크한 위키 페이지(경로). */
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const outcome = useMemo(() => (raw ? applyRelevance(raw, checked) : null), [raw, checked]);
  const [used, setUsed] = useState<{ collected: Collected; direct: string[] } | null>(null);
  const [action, setAction] = useState<Action>(null);
  const [tab, setTab] = useState<Tab>("wiki");
  const [openRep, setOpenRep] = useState<Set<string>>(new Set());
  /** 리포트가 카드로 날아가는 중 — 창은 숨긴다(상태는 그대로). */
  const [flying, setFlying] = useState(false);

  const [form, setForm] = useState<TaskForm>({ title: "", summary: "", tags: "", category: "", template: "(없음)" });
  /** 앱이 채운 등록 칸 — 이것과 같으면 손대지 않은 것이라 다시 쓴 2차의 제안으로 바꿔도 된다. */
  const autoForm = useRef("");
  const fillForm = (out: ReviewOutcome, subject: string) => {
    const sg = out.suggestion;
    const next: TaskForm = {
      title: sg?.title || subject || "",
      summary: sg?.summary || out.summary,
      tags: (sg?.tags ?? []).join(", "),
      category: sg?.category ?? "",
      template: "(없음)",
    };
    autoForm.current = JSON.stringify(next);
    setForm(next);
  };

  const [limit, setLimit] = useState<number>(300);
  const [memo, setMemo] = useState("");
  const [memoBusy, setMemoBusy] = useState(false);
  const [memoErr, setMemoErr] = useState<string | null>(null);
  const memoCtrl = useRef<AbortController | null>(null);
  const [wikiErr, setWikiErr] = useState<string | null>(null);

  const [peek, setPeek] = useState<{ path: string; title: string; content: string } | null>(null);
  const actRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const reportRef = useRef<HTMLDivElement | null>(null);
  const memoRef = useRef<HTMLDivElement | null>(null);
  const pillRef = useRef<HTMLDivElement | null>(null);
  /** 알약을 눌러 펼 때 — 판이 그 자리에서 자란다. */
  const pillAt = useRef<DOMRect | null>(null);
  if (pasteDir) dirs.current.add(pasteDir);

  const cleanup = () => {
    for (const d of dirs.current) void api.reviewCleanup(d).catch(() => {});
  };
  /** 버리고 닫는다. */
  const close = () => {
    ctrl.current?.abort();
    memoCtrl.current?.abort();
    cleanup();
    onClose();
  };

  const chosenPasted = pasted.filter((i) => pastePicked.has(i.path));
  const hasInput = !!text.trim() || att.list.length > 0 || chosenPasted.length > 0;
  const canStart = !!info.run && hasInput && !att.busy;

  // ── 접기 · 펴기 ─────────────────────────────────────────────────────────
  const minimize = () => {
    shrinkInto(panelRef.current, () => pillRef.current?.getBoundingClientRect() ?? null);
    useReview.getState().minimize();
  };
  /** 바깥 누르기 · Esc — 빈 입력이면 닫고, 아니면 접는다(분석은 이어진다). */
  const softClose = () => {
    if (flying) return;
    if (phase === "input" && !hasInput) close();
    else minimize();
  };
  const expand = () => {
    pillAt.current = pillRef.current?.getBoundingClientRect() ?? null;
    useReview.getState().expand();
  };
  // 펼치면 판이 알약 자리에서 자라고 초점이 판 안으로 간다(처음 열 때는 `Modal` 이 첫 칸에 초점을 둔다).
  const wasMin = useRef(minimized);
  useLayoutEffect(() => {
    const was = wasMin.current;
    wasMin.current = minimized;
    if (minimized || !was) return;
    const from = pillAt.current;
    pillAt.current = null;
    if (from) growFrom(panelRef.current, from);
    if (!panelRef.current?.contains(document.activeElement)) panelRef.current?.focus({ preventScroll: true });
  }, [minimized]);
  // 보드를 떠나면 접는다 — 펴면 보드로 돌아온다(옮길 곳이 보드다).
  const screen = s.screen;
  useEffect(() => {
    if (screen !== "board" && !useReview.getState().minimized) useReview.getState().minimize();
  }, [screen]);
  useEffect(() => {
    if (!minimized && useStore.getState().screen !== "board") useStore.getState().openBoard();
  }, [minimized]);

  // 옮길 곳을 열면 리포트 아래의 그 자리까지 내린다.
  useEffect(() => {
    if (!action) return;
    const raf = requestAnimationFrame(() => actRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
    return () => cancelAnimationFrame(raf);
  }, [action]);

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

  /** 리포트를 쓸 파일 수 — 그림 파일은 호출 없이 그림 분석 글이 리포트다. */
  const reportFiles = att.list.reduce((n, a) => {
    if (a.error) return n;
    if (a.kind === "folder") return n + (a.scan?.files.filter((f) => f.kind !== "image").length ?? 0);
    return n + (a.kind === "file" && a.scan?.files[0]?.kind === "image" ? 0 : 1);
  }, 0);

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
    const withReports = reports && reportFiles > 0;
    setRunReports(withReports);
    setPhase("running");
    setAction(null);
    setError(null);
    setDropNote(null);
    setPartial("");
    setPartialOf("detail");
    setDetail(null);
    setNow("");
    setProgress(null);
    setSeen([]);
    setTab("wiki");
    setOpenRep(new Set());
    enter("read");
    const attachments = att.list;
    try {
      const deps: CollectDeps = {
        scan: api.reviewScan,
        readFile: api.reviewReadFile,
        parseEml: api.reviewParseEml,
        analyze: (o) => analyzeImages({ ...o, src: imageSrc, onStep: (st) => setNow(st) }),
        digest: (m, subject, signal) => digestMaterial({ subject, material: m, route, signal }),
        report: (m, o) =>
          fileReport({ material: m, subject: o.subject, request: o.request, route, settings: useAi.getState().settings, signal: o.signal, onPart: o.onPart }),
      };
      const got = await collectMaterials({
        text,
        pasted: chosenPasted,
        pasteDir,
        attachments,
        deps,
        reports: withReports,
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
        onStage: (st) => {
          setNow(STAGE_NOTE[st]);
          enter(st);
          if (st === "write") setPartial("");
        },
        onPartial: (st, t) => {
          setPartialOf(st);
          setPartial(t);
        },
        onDetail: setDetail,
        onNote: setNow,
      });
      setRaw(out);
      setChecked(citedPaths(out));
      setUsed({ collected: got, direct: attachments.filter((x) => x.kind === "eml" && !x.error).map((x) => x.path) });
      fillForm(out, got.input.subject);
      // 2차만 비었으면 1차부터 보인다.
      if (out.error && !out.detail.error) setTab("detail");
      setPhase("result");
      if (useReview.getState().minimized) {
        const blank = out.error || out.detail.error ? " (일부 단계의 응답이 비어 있음)" : "";
        useStore.getState().toast("요청 분석이 끝났습니다", `${out.suggestion?.title || got.input.subject}${blank}`, TOAST.violet, {
          action: { label: "결과 보기", run: () => useReview.getState().expand() },
        });
      }
    } catch (e) {
      const msg = api.errMessage(e);
      if (msg !== CANCELED && !c.signal.aborted) {
        setError(msg);
        if (useReview.getState().minimized) useStore.getState().toast("요청 분석이 멈췄습니다", msg, TOAST.warn, { action: { label: "보기", run: () => useReview.getState().expand() } });
      }
      setPhase("input");
    } finally {
      ctrl.current = null;
    }
  };

  /**
   * 체크한 페이지만 근거로 ② 를 다시 쓴다 — 분석 중 화면의 마지막 단계만 다시 돈다(접기 · 멈추기 그대로). 멈추거나 실패하거나 또
   * 비면 지난 ② 를 그대로 둔다. 체크는 바꾸지 않는다.
   */
  const rewrite = async () => {
    const route = routeRun(useAi.getState(), "board.review");
    if (!raw || !used || !route || flying) return;
    const c = new AbortController();
    ctrl.current = c;
    setAction(null);
    setError(null);
    setPartial("");
    setPartialOf("write");
    setNow(checked.size ? `② 2차 위키 검토 — 체크한 페이지 ${checked.size}장으로 다시 쓰는 중` : "② 2차 위키 검토 — 위키 근거 없이 다시 쓰는 중");
    enter("write");
    setPhase("running");
    const away = () => useReview.getState().minimized;
    const see = { label: "결과 보기", run: () => useReview.getState().expand() };
    try {
      const a = useAi.getState();
      const out = await rewriteReview({
        root: vault,
        input: used.collected.input,
        outcome: raw,
        checked,
        route,
        ai: { packs: a.packs, settings: a.settings },
        categories,
        signal: c.signal,
        onPartial: (_, t) => setPartial(t),
        onNote: setNow,
      });
      if (out.error && !raw.error) throw new Error(`응답이 비어 지난 결과를 그대로 둡니다 — ${out.error}`);
      setRaw(out);
      if (JSON.stringify(form) === autoForm.current) fillForm(out, used.collected.input.subject);
      if (away()) useStore.getState().toast("② 위키 검토를 다시 썼습니다", title, TOAST.violet, { action: see });
    } catch (e) {
      const msg = api.errMessage(e);
      if (msg !== CANCELED && !c.signal.aborted) {
        setError(`② 를 다시 쓰지 못했습니다 — ${msg}`);
        if (away()) useStore.getState().toast("② 를 다시 쓰지 못했습니다", msg, TOAST.warn, { action: see });
      }
    } finally {
      ctrl.current = null;
      setTab("wiki");
      setPhase("result");
    }
  };

  const materials = used?.collected.input.materials ?? [];
  const reportMats = materials.filter((m) => m.report);
  const title = form.title.trim() || outcome?.suggestion?.title || used?.collected.input.subject || "요청";
  /** 업무 폴더 안의 분석 폴더(같은 이름이 있으면 쓸 때 ` (2)` 가 붙는다). */
  const analysisBase = `${REVIEW_DIR}/${analysisDirName(today(), title)}`;
  /**
   * 원본 리포트를 업무 폴더에 — 분석 폴더(1차 · 2차 · 파일별 · 원본 메일 · 그림), `note` 면 2차 전문을 최상위 서브업무 노트로(분석
   * 폴더에 2차를 따로 두지 않는다), `index` 면 index.md 에 링크 · 할 일 · 확인 필요 · 진행 기록을 덧붙인다.
   */
  const attachFor = (o: { label: string; note?: string; index?: boolean }): NewTaskAttach => {
    const input = used!.collected.input;
    const out = outcome!;
    const stamp = nowStamp();
    const hubAt = (note: string | null) => (note ? note.replace(/\.md$/i, "") : null);
    return {
      label: o.label,
      dir: analysisBase,
      images: used?.collected.images ?? [],
      emls: used?.direct ?? [],
      files: (ctx) =>
        analysisFiles({ title, input, outcome: out, dir: ctx.dir, at: stamp, images: ctx.images, emls: ctx.emls, wikiAt: hubAt(ctx.note) }),
      note: o.note
        ? {
            name: `${noteName(o.note)}.md`,
            build: (ctx) =>
              hubNote({
                title: o.note!,
                input,
                outcome: out,
                links: analysisLinks(ctx.dir, input.materials, hubAt(ctx.note)),
                dir: ctx.dir,
                at: stamp,
                copied: { images: Object.keys(ctx.images).length, emls: Object.keys(ctx.emls).length },
              }),
          }
        : undefined,
      index: o.index ? (ctx) => analysisIndexPlan({ outcome: out, materials: input.materials, dir: ctx.dir, date: today() }) : undefined,
    };
  };
  const reportMatsAll = withReport(materials);
  /** 함께 넣는 것 — 안내 한 줄. */
  const attachLine = [
    "1차 상세 분석 · 2차 위키 검토",
    reportMatsAll.length ? `파일별 리포트 ${reportMatsAll.length}건` : "",
    used?.collected.images.length ? `그림 ${used.collected.images.length}장` : "",
    used?.direct.length ? `원본 메일 ${used.direct.length}통` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  /** 기존 업무에 넣을 때의 링크 토큰 — `{R1}` 1차, `{R2}` 2차, `{F1}` … 파일별. */
  const placeTokens: PlaceLink[] = [
    { token: "R1", label: "1차 상세 분석 — 자료만 읽고 무슨 내용인지 쓴 리포트" },
    { token: "R2", label: "2차 위키 검토 — 위 분석 결과(1차 리포트로 위키에 물어 처리 방법을 쓴 것)" },
    ...reportMatsAll.map((m, k) => ({ token: `F${k + 1}`, label: `파일별 리포트 — ${m.name}` })),
  ];
  const placeLinks = (dir: string): Record<string, string> => {
    const l = analysisLinks(dir, materials);
    const out: Record<string, string> = { R1: l.detail, R2: l.wiki };
    reportMatsAll.forEach((m, k) => {
      if (l.files[m.id]) out[`F${k + 1}`] = l.files[m.id]!;
    });
    return out;
  };
  /** 기존 업무에 넣을 리포트 — 2차 + 1차 요약 + 파일별 핵심 요약(토큰과 함께) + 건너뛴 자료(LLM 이 아니라 앱이 적는다). */
  const placeReport = () => {
    const skipped = materials.filter((m) => m.status !== "ok");
    const reps = reportMatsAll.map((m, k) => ({ m, k })).filter(({ m }) => m.report!.summary.trim());
    return [
      outcome ? outcomeText(outcome) : "",
      ...(reps.length ? ["", "## 파일별 핵심 요약", ...reps.map(({ m, k }) => `- **${m.name}** {F${k + 1}}: ${m.report!.summary.replace(/\s*\n\s*/g, " ")}`)] : []),
      ...(skipped.length ? ["", "## 읽지 못한 자료", ...skipped.map((m) => `- ${m.name} — ${m.reason || "읽지 못했습니다"}`)] : []),
    ].join("\n");
  };
  /** 분석 폴더에 새로 만들 파일(미리보기 안내). */
  const newFiles = () =>
    outcome && used
      ? analysisFiles({ title, input: used.collected.input, outcome, dir: analysisBase, at: "" }).map((f) => f.rel)
      : [];

  // ── 옮기기 — 창을 숨기고 리포트를 카드로 날린다 ───────────────────────────────────
  /** 비행이 떠날 자리 — 리포트 영역 중 판 안에 보이는 부분(없으면 판). */
  const fromRect = (el?: HTMLElement | null): DOMRect => {
    const panel = panelRef.current?.getBoundingClientRect();
    const r = (el ?? reportRef.current)?.getBoundingClientRect();
    if (!panel) return r ?? new DOMRect(window.innerWidth / 2 - 160, window.innerHeight / 2 - 110, 320, 220);
    if (!r) return panel;
    const left = Math.max(r.left, panel.left);
    const top = Math.max(r.top, panel.top);
    const right = Math.min(r.right, panel.right);
    const bottom = Math.min(r.bottom, panel.bottom);
    return right - left > 60 && bottom - top > 40 ? new DOMRect(left, top, right - left, bottom - top) : panel;
  };
  /**
   * 창을 숨기고 `work`(보드에 쓰기)를 하는 동안 잔상을 띄운 뒤, 돌려받은 카드로 날려 내려앉힌다. 성공하면 세션을 버리고,
   * 실패하면 창을 다시 펴고 오류 글을 돌려준다.
   */
  const launch = async (o: {
    kind: FlightKind;
    label: string;
    note: string;
    from?: DOMRect;
    work: () => Promise<string[]>;
    to?: () => Promise<DOMRect | null>;
    onLand?: () => void;
  }): Promise<string | null> => {
    if (flying) return "이미 옮기는 중입니다";
    const from = o.from ?? fromRect();
    const b = await boardBridge(0);
    if (!b) {
      useStore.getState().openBoard();
      if (!(await boardBridge(2500))) return "업무 보드를 열지 못했습니다";
    }
    setFlying(true);
    let ids: string[] = [];
    try {
      await fly({
        from,
        kind: o.kind,
        label: o.label,
        note: o.note,
        work: async () => {
          ids = await o.work();
        },
        to:
          o.to ??
          (async () => {
            const nb = reviewBoard.current;
            const id = ids[0];
            if (!nb || !id) return null;
            await nb.awaitNode(id);
            return nb.reveal(id);
          }),
        onLand: o.onLand ?? (() => reviewBoard.current?.land(ids)),
      });
      ctrl.current?.abort();
      memoCtrl.current?.abort();
      cleanup();
      onClose();
      return null;
    } catch (e) {
      setFlying(false);
      return api.errMessage(e);
    }
  };

  const toNewTask = async () => {
    if (!outcome || !used || !form.title.trim()) return;
    const f = { ...form, title: form.title.trim() };
    setError(null);
    const err = await launch({
      kind: "task",
      label: f.title,
      note: "업무를 만드는 중",
      work: async () => {
        const st = useStore.getState();
        const place = reviewBoard.current?.placeFor(f.category);
        st.set({
          nt: {
            ...emptyNewTask(f.category),
            title: f.title,
            summary: f.summary.trim(),
            tags: f.tags,
            template: f.template,
            attach: attachFor({ label: `원본 리포트(${attachLine})를 ‘${analysisBase}/’ 에 넣고 index.md 에서 링크합니다`, index: true }),
            ...(place ? { place } : {}),
          },
          ntRecs: [],
          recTag: {},
          ntRefs: [],
        });
        const id = await st.createTask();
        if (!id) throw new Error("업무를 만들지 못했습니다 — 위 알림의 사유를 확인하세요");
        return [`${TASK_PREFIX}${id}`];
      },
    });
    if (err) setError(err);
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
      setMemo(await atLeast(condenseForMemo({ answer: outcomeText(outcome), title, limit: n, route, signal: c.signal })));
    } catch (e) {
      const msg = api.errMessage(e);
      if (msg !== CANCELED && !c.signal.aborted) setMemoErr(msg);
    } finally {
      if (memoCtrl.current === c) memoCtrl.current = null;
      setMemoBusy(false);
    }
  };

  const toMemo = async () => {
    const body = memo.trim();
    if (!body) return;
    setMemoErr(null);
    const err = await launch({
      kind: "memo",
      label: body.split("\n")[0]!.replace(/\*\*/g, "").slice(0, 40),
      note: "",
      from: fromRect(memoRef.current),
      work: async () => {
        const id = reviewBoard.current?.addMemo(body, limit);
        if (!id) throw new Error("보드 파일이 깨져 있어 메모를 붙이지 못했습니다");
        return [id];
      },
    });
    if (err) setMemoErr(err);
  };

  const wikiBase = `Reports/${today()} ${noteName(title)}`;
  /**
   * 위키에 학습시킬 파일을 쓴다 — `Reports/<날짜 제목>.md`(2차 전문 + 링크, 허브) 와 같은 이름 폴더의 1차 상세 분석 · 파일별 리포트.
   * 그림 · 원본 메일은 옮기지 않는다(원래 경로로 잇는다). 쓴 절대 경로들.
   */
  const writeWiki = async (): Promise<string[]> => {
    const input = used!.collected.input;
    const stamp = nowStamp();
    const files: string[] = [];
    for (const f of analysisFiles({ title, input, outcome: outcome!, dir: wikiBase, at: stamp, wikiAt: wikiBase })) {
      const path = joinPath(vault, `${wikiBase}/${f.rel}`);
      await api.writeTextFile(path, f.text);
      files.push(path);
    }
    const main = joinPath(vault, `${wikiBase}.md`);
    await api.writeTextFile(
      main,
      hubNote({ title: `요청 분석 — ${title}`, input, outcome: outcome!, links: analysisLinks(wikiBase, input.materials, wikiBase), dir: wikiBase, at: stamp }),
    );
    return [main, ...files];
  };
  const toWiki = async () => {
    if (!outcome || !used) return;
    if (!routeRun(useAi.getState(), "wiki.learn")) {
      setWikiErr("파일 학습에 쓸 AI 연결이 없습니다 — 설정 → AI 에서 FabriX 연결을 저장하세요");
      return;
    }
    setWikiErr(null);
    const err = await launch({
      kind: "wiki",
      label: title,
      note: "리포트를 저장하고 학습 큐에 넣는 중",
      work: async () => {
        const files = await writeWiki();
        const r = await useLearn.getState().addPaths(files);
        if (!r) throw new Error("위키 학습 큐에 넣지 못했습니다");
        return [];
      },
      to: async () => {
        await frames(3);
        return wikiChip()?.getBoundingClientRect() ?? null;
      },
      onLand: () => bump(wikiChip()),
    });
    if (err) setWikiErr(err);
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

  // 2차가 비었으면 본문의 페이지 목록은 뺀다 — 바로 위의 체크 목록이 그것이다(저장하는 글에는 있다).
  const answerText = outcome?.error
    ? blankReviewAnswer({ reason: outcome.error, pages: null, questions: outcome.detail.questions, empty: outcome.empty })
    : (outcome?.answer ?? "");
  const shownText = phase === "result" ? (tab === "detail" ? (outcome?.detail.body ?? "") : answerText) : partial;
  const blocks = useMemo(() => mdParse(shownText), [shownText]);
  const peekBlocks = useMemo(() => mdParse(peek?.content ?? ""), [peek?.content]);
  const memoLen = [...memo].length;
  const skipped = materials.filter((m) => m.status !== "ok");
  const notes = materials.flatMap((m) => m.images ?? []);
  const steps: StepKey[] = runReports ? ["read", "report", "detail", "find", "search", "write"] : ["read", "detail", "find", "search", "write"];
  /** 근거 찾기를 건너뛰고 2차로 갔다 — 위키가 비어 있다. */
  const wikiSkipped = seen.includes("write") && !seen.includes("search");
  const detailBlocks = useMemo(() => mdParse(detail?.body ?? ""), [detail?.body]);

  const showReport = (id: string) => {
    setTab("files");
    setOpenRep((cur) => new Set(cur).add(id));
    requestAnimationFrame(() => document.getElementById(`cf-rep-${id}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    if (peek) setPeek(null);
    else if (action && phase === "result") setAction(null);
    else softClose();
  };

  const stepRow = (k: StepKey) => {
    const at = steps.indexOf(stepOf(stage));
    const i = steps.indexOf(k);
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
            {stage === "read" ? doneN : slots.length}/{slots.length}
          </span>
        )}
        {st === "skip" && (k === "search" || (k === "find" && wikiSkipped)) && <span style={{ color: TEXT.hint }}>건너뜀 — 위키가 비어 있습니다</span>}
        {st === "skip" && k === "find" && !wikiSkipped && <span style={{ color: TEXT.hint }}>1차의 질문으로 바로 찾습니다</span>}
      </div>
    );
  };

  const hidden = minimized || flying;

  return (
    <>
      {minimized && !flying && (
        <ReviewPill
          pillRef={pillRef}
          phase={phase}
          now={now}
          progress={progress}
          stage={stage}
          title={title}
          inputs={att.list.length + (text.trim() ? 1 : 0)}
          onExpand={expand}
          onStop={() => ctrl.current?.abort()}
        />
      )}
      <div style={{ display: hidden ? "none" : "contents" }}>
        <Modal width={900} onClose={softClose} label="요청 분석" panelRef={panelRef}>
          <div onKeyDown={onKey} style={{ display: "flex", flexDirection: "column", maxHeight: "min(88vh, 900px)", minHeight: 0 }}>
            {/* ── 머리띠 ───────────────────────────────────────────── */}
            <div style={{ flex: "0 0 40px", display: "flex", alignItems: "center", gap: 9, padding: "0 14px", borderBottom: "1px solid #e6e2da", background: "#faf9f6" }}>
              <span style={{ fontSize: 14, fontWeight: 600 }}>요청 분석</span>
              <span style={{ fontSize: 12, color: TEXT.hint }}>글 · 메일 · 파일 · 폴더로 받은 요청을 위키에 비추어 분석합니다</span>
              <div style={{ flex: 1 }} />
              <RouteLabel info={info} />
              {phase !== "input" || hasInput ? (
                <Box
                  role="button"
                  title="접기 — 분석은 뒤에서 이어지고 화면 아래 알약으로 보입니다(Esc · 바깥 누르기와 같다)"
                  onClick={minimize}
                  style={{ fontSize: 14, color: TEXT.sub, cursor: "pointer", padding: "0 4px", lineHeight: 1 }}
                  hover={{ color: TEXT.ink }}
                >
                  ▁
                </Box>
              ) : null}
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
                      imageSrc={imageSrc}
                      onError={setError}
                    />
                    {att.list.length > 0 && (
                      <Box
                        role="checkbox"
                        aria-checked={reports}
                        onClick={() => setReports((v) => !v)}
                        style={{ display: "flex", gap: 9, alignItems: "flex-start", cursor: "pointer", border: `1px solid ${reports ? AI.softBd : "#ece8e0"}`, background: reports ? AI.soft : "#fff", borderRadius: 7, padding: "8px 11px" }}
                      >
                        <Check on={reports} />
                        <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
                          <span style={{ fontSize: 12.5, fontWeight: 600, color: reports ? AI.fg : TEXT.ink }}>파일별 상세 리포트</span>
                          <span style={{ fontSize: 11.5, color: TEXT.sub, lineHeight: 1.55 }}>
                            파일 · 메일마다 끝까지 읽고 개요 · 주요 내용 · 요청과의 관계 · 확인할 점을 따로 씁니다. 긴 파일은 나눠 읽어 합칩니다.
                            {reportFiles > 0 && (
                              <>
                                {" "}
                                — 파일 {reportFiles}개{reportFiles > REPORT_FILES_MAX ? `(앞 ${REPORT_FILES_MAX}개까지)` : ""} · AI 호출 약{" "}
                                {Math.min(reportFiles, REPORT_FILES_MAX)}회 더(긴 파일은 더)
                              </>
                            )}
                          </span>
                        </div>
                      </Box>
                    )}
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
                    <div style={{ display: "flex", gap: 18, flexWrap: "wrap", alignItems: "center", justifyContent: "center" }}>{steps.map(stepRow)}</div>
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
                    {detail && stage !== "detail" && (
                      <details style={{ borderTop: "1px solid #f0ede7", paddingTop: 8 }}>
                        <summary style={{ fontSize: 12, color: AI.fg, cursor: "pointer", fontWeight: 600 }}>
                          {detail.error ? "① 1차 상세 분석 — 응답이 비어 원본 자료로 이어 감" : "① 1차 상세 분석 — 끝남"}
                          {detail.summary ? <span style={{ fontWeight: 400, color: TEXT.sub }}> · {detail.summary}</span> : null}
                        </summary>
                        <div style={{ fontSize: 12.5, lineHeight: 1.7, color: TEXT.ink, marginTop: 6, maxHeight: 260, overflow: "auto" }}>
                          <MarkdownView blocks={detailBlocks} inline />
                        </div>
                      </details>
                    )}
                    {partial && (
                      <WikiLinkContext.Provider value={links}>
                        <div style={{ display: "flex", flexDirection: "column", gap: 6, borderTop: "1px solid #f0ede7", paddingTop: 10 }}>
                          <span style={{ fontSize: 11.5, fontWeight: 600, color: AI.fg }}>
                            {partialOf === "detail" ? "① 1차 상세 분석 — 자료만 읽고 쓰는 중" : "② 2차 위키 검토 — 1차 리포트로 위키에 물어 쓰는 중"}
                          </span>
                          <div style={{ fontSize: 13, lineHeight: 1.7, color: TEXT.ink }}>
                            <MarkdownView blocks={blocks} inline />
                          </div>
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
                          const rep = !!m.report?.body.trim();
                          return (
                            <Box
                              key={m.id}
                              role={rep ? "button" : undefined}
                              onClick={rep ? () => showReport(m.id) : undefined}
                              title={`${m.name}${m.type ? ` · ${m.type}` : ""}${m.reason ? `\n${m.reason}` : ""}${m.digest ? "\n(길어서 요약해 실었습니다)" : m.truncated ? "\n(앞부분만 읽었습니다)" : ""}${rep ? "\n누르면 파일별 리포트" : ""}`}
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
                                cursor: rep ? "pointer" : "default",
                              }}
                            >
                              <KindIcon kind={matKind(m)} color={t.icon} />
                              <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{m.name}</span>
                              {rep && <span style={{ color: AI.fg, fontSize: 10 }}>▤</span>}
                            </Box>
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
                    {(outcome.detail.by || outcome.by) && (
                      <Notice tone="muted">
                        기본 모델 {(outcome.detail.by ?? outcome.by)!.model} 이{" "}
                        {[outcome.detail.by && "① 1차 상세 분석", outcome.by && "② 2차 위키 검토"].filter(Boolean).join(" · ")}
                        {outcome.by ? "를" : "을"} 대신 썼습니다 — {info.modelLabel ?? "정한 모델"}: {(outcome.detail.by ?? outcome.by)!.why}
                      </Notice>
                    )}
                    {outcome.detail.error && (
                      <Notice tone="warn">
                        ① 1차 상세 분석의 응답이 비어 있{outcome.error ? "습니다" : "어 원본 자료(파일별 리포트)로 ② 를 썼습니다"} — {outcome.detail.error}
                      </Notice>
                    )}
                    {outcome.error && (
                      <Notice tone="warn">② 2차 위키 검토의 응답이 비어 있어 {outcome.detail.error ? "" : "① 과 "}찾은 위키 페이지만 보입니다 — {outcome.error} · ② 탭에서 관련 페이지를 체크하고 다시 쓸 수 있습니다</Notice>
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

                    <div role="tablist" style={{ display: "flex", gap: 2, borderBottom: "1px solid #ece8e0" }}>
                      <TabButton on={tab === "detail"} onClick={() => setTab("detail")} title="자료만 읽고 무슨 내용인지 자세히 쓴 리포트">
                        ① 상세 분석
                      </TabButton>
                      <TabButton on={tab === "wiki"} onClick={() => setTab("wiki")} title="1차 리포트로 위키에 다시 물어 처리 방법을 쓴 결과">
                        ② 위키 검토
                      </TabButton>
                      {reportMats.length > 0 && (
                        <TabButton on={tab === "files"} onClick={() => setTab("files")}>
                          파일별 리포트 {reportMats.length}
                        </TabButton>
                      )}
                    </div>

                    <div ref={reportRef} style={{ display: "flex", flexDirection: "column", gap: 10, flexShrink: 0 }}>
                      {tab === "files" && reportMats.length > 0 ? (
                        <FileReports
                          list={reportMats}
                          open={openRep}
                          toggle={(id) =>
                            setOpenRep((cur) => {
                              const n = new Set(cur);
                              if (n.has(id)) n.delete(id);
                              else n.add(id);
                              return n;
                            })
                          }
                        />
                      ) : (
                        <>
                          {tab === "wiki" && outcome.detail.summary && (
                            <div style={{ display: "flex", alignItems: "flex-start", gap: 8, fontSize: 12, lineHeight: 1.6, color: TEXT.body, background: "#faf9f6", border: "1px solid #f0ede7", borderRadius: 6, padding: "7px 10px" }}>
                              <span style={{ flex: 1, minWidth: 0 }}>
                                <b style={{ color: AI.fg, fontWeight: 600 }}>① 1차 상세 분석</b> — {outcome.detail.summary}
                              </span>
                              <Box role="button" onClick={() => setTab("detail")} style={{ fontSize: 11.5, color: "#2f5cbb", cursor: "pointer", whiteSpace: "nowrap" }}>
                                ① 보기
                              </Box>
                            </div>
                          )}
                          {tab === "detail" && (
                            <div style={{ fontSize: 11.5, color: TEXT.hint }}>
                              자료만 읽고 쓴 1차 리포트입니다 — 위키에 물은 결과는 [② 위키 검토]
                              {outcome.detail.questions.length ? ` · 위키에 물은 것 ${outcome.detail.questions.length}가지` : ""}
                            </div>
                          )}
                          {tab === "wiki" && raw && raw.candidates.length > 0 && (
                            <RelatedPages
                              list={raw.candidates}
                              cited={citedPaths(raw)}
                              checked={checked}
                              peek={peek?.path ?? null}
                              onChange={setChecked}
                              onPeek={(p) => links.open(p.path)}
                              onRewrite={() => void rewrite()}
                              canRewrite={!!info.run && !flying && (!!raw.error || !samePaths(checked, raw.used))}
                            />
                          )}
                          <WikiLinkContext.Provider value={links}>
                            <div style={{ fontSize: 13, lineHeight: 1.7, color: TEXT.ink, minHeight: 80 }}>
                              <MarkdownView blocks={blocks} inline />
                            </div>
                          </WikiLinkContext.Provider>
                          {notes.length > 0 && (
                            <details>
                              <summary style={{ fontSize: 11.5, color: TEXT.sub, cursor: "pointer" }}>
                                그림 분석 {notes.filter((n) => n.text).length}/{notes.length}장
                              </summary>
                              <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}>
                                {notes.map((n) => (
                                  <div key={n.path} style={{ display: "flex", gap: 10 }}>
                                    <img src={imageSrc(n.path)} alt="" style={{ width: 96, height: 64, objectFit: "cover", borderRadius: 4, flex: "0 0 auto", background: "#f6f4f0" }} />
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
                        </>
                      )}
                    </div>

                    <div style={{ fontSize: 11.5, color: TEXT.hint, borderTop: "1px solid #f0ede7", paddingTop: 10, lineHeight: 1.55 }}>
                      업무로 옮기면 원본 리포트({attachLine})를 업무 폴더의 <code style={codeStyle}>{analysisBase}/</code> 에 파일로 남기고 알맞은 자리에서
                      링크합니다 · 메모는 ② 와 ① 요약에서 줄입니다
                    </div>

                    {/* 옮길 곳 — 리포트 아래, 열면 보이는 곳까지 스크롤 */}
                    <div ref={actRef} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                      {action === "task" && (
                        <div style={panel}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <span style={{ fontSize: 12.5, fontWeight: 600 }}>신규 업무로 등록</span>
                            <span style={{ fontSize: 11.5, color: TEXT.hint }}>창이 닫히며 리포트가 보드의 새 카드로 옮겨 갑니다</span>
                          </div>
                          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                            <div>
                              <div style={labelStyle}>제목</div>
                              <Input
                                value={form.title}
                                onChange={(e) => setForm({ ...form, title: e.target.value })}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter" && !e.nativeEvent.isComposing) void toNewTask();
                                }}
                                style={inputStyle}
                                focusStyle={inputFocus}
                                autoFocus
                              />
                            </div>
                            <div>
                              <div style={labelStyle}>한 줄 요약</div>
                              <Input value={form.summary} onChange={(e) => setForm({ ...form, summary: e.target.value })} style={inputStyle} focusStyle={inputFocus} />
                            </div>
                            <div style={{ display: "flex", gap: 10 }}>
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={labelStyle}>태그</div>
                                <Input value={form.tags} onChange={(e) => setForm({ ...form, tags: e.target.value })} placeholder="쉼표로 구분" style={inputStyle} focusStyle={inputFocus} />
                              </div>
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={labelStyle}>표준 템플릿</div>
                                <select
                                  value={form.template}
                                  onChange={(e) => {
                                    const id = e.target.value;
                                    const def = (tid: string) => s.templates.find((t) => t.id === tid)?.category ?? null;
                                    const prev = def(form.template);
                                    const next = def(id);
                                    // 템플릿의 기본 카테고리로 맞춘다 — 손으로 고친 값은 그대로 둔다.
                                    const untouched = !form.category.trim() || (!!prev && form.category.trim().toLowerCase() === prev.toLowerCase());
                                    setForm({ ...form, template: id, category: untouched ? (next ?? form.category) : form.category });
                                  }}
                                  style={{ ...inputStyle, padding: "0 6px", background: "#fff" }}
                                >
                                  {["(없음)", ...s.templates.map((t) => t.id)].map((o) => (
                                    <option key={o} value={o}>
                                      {o}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            </div>
                            <div>
                              <div style={labelStyle}>카테고리</div>
                              <CategoryPicker
                                value={form.category}
                                onChange={(v) => setForm((f) => ({ ...f, category: v }))}
                                onCommit={(v) => setForm((f) => ({ ...f, category: v ?? "" }))}
                              />
                            </div>
                          </div>
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <span style={{ flex: 1, fontSize: 11.5, color: TEXT.hint, lineHeight: 1.5 }}>
                              <code style={codeStyle}>{analysisBase}/</code> 에 {attachLine} 을 넣고, index.md 의 요청 분석 · 할 일 · 확인 필요 · 진행 기록에서
                              링크합니다
                            </span>
                            <GhostButton onClick={() => setAction(null)}>취소</GhostButton>
                            <PrimaryButton onClick={() => void toNewTask()} disabled={!form.title.trim() || flying}>
                              업무 만들기
                            </PrimaryButton>
                          </div>
                        </div>
                      )}
                      {action === "place" && (
                        <ReviewPlace
                          tasks={tasks}
                          defaultTaskId={reviewBoard.current?.selectedTaskId() ?? null}
                          title={title}
                          report={placeReport()}
                          dir={analysisBase}
                          newFiles={newFiles()}
                          extras={attachLine}
                          tokens={placeTokens}
                          linksFor={placeLinks}
                          folderAttach={() => attachFor({ label: attachLine })}
                          noteAttach={(name) => attachFor({ label: attachLine, note: name })}
                          addSub={async (t, a) => (await boardBridge(2500))?.addSub(t, a) ?? null}
                          onPlaced={(t, paths) => reviewBoard.current?.onPlaced(t, paths) ?? []}
                          launch={(o) => launch(o)}
                          onCancel={() => setAction(null)}
                        />
                      )}
                      {action === "wiki" && (
                        <div style={panel}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <span style={{ fontSize: 12.5, fontWeight: 600 }}>위키로 등록</span>
                            <div style={{ flex: 1 }} />
                            <RouteLabel info={routeInfo(ai, "wiki.learn")} />
                          </div>
                          <div style={{ fontSize: 12, color: TEXT.body, lineHeight: 1.6 }}>
                            ② 2차 위키 검토를 <code style={codeStyle}>{wikiBase}.md</code> 로, ① 1차 상세 분석
                            {reportMatsAll.length ? ` · 파일별 리포트 ${reportMatsAll.length}개` : ""} 는 <code style={codeStyle}>{wikiBase}/</code> 에 따로 저장하고(서로 링크)
                            파일 학습 큐에 넣습니다 — 학습은 뒤에서 돌고 보드 머리띠의 [위키 학습] 칩이 진행을 보입니다. 같은 제목으로 다시 등록하면 같은
                            소스가 갱신됩니다.
                          </div>
                          {wikiErr && <div style={{ fontSize: 11.5, color: DANGER.fg }}>{wikiErr}</div>}
                          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                            <GhostButton onClick={() => setAction(null)}>취소</GhostButton>
                            <PrimaryButton onClick={() => void toWiki()} disabled={!routeInfo(ai, "wiki.learn").run || flying}>
                              위키로 등록
                            </PrimaryButton>
                          </div>
                        </div>
                      )}
                      {action === "memo" && (
                        <div style={panel} ref={memoRef}>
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
                            <PrimaryButton onClick={() => void toMemo()} disabled={!memo.trim() || memoBusy || flying}>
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
                      title="위키 화면에서 연다 — 분석 창은 알약으로 접힌다"
                      onClick={() => {
                        if (flying) return;
                        useWiki.getState().navigate(peek.path);
                        minimize();
                        s.setScreen("wiki");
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
                  <span style={{ flex: 1, fontSize: 11.5, color: TEXT.hint }}>Esc · 바깥 누르기 = 접기 — 분석은 뒤에서 이어집니다 · 멈추려면 [멈추기]</span>
                  <GhostButton onClick={minimize}>접기</GhostButton>
                  <GhostButton onClick={() => ctrl.current?.abort()}>멈추기</GhostButton>
                </>
              )}
              {phase === "result" && (
                <>
                  <GhostButton onClick={() => setPhase("input")} disabled={flying} title="입력으로 돌아가 글 · 첨부를 고쳐 다시 분석">
                    다시 분석
                  </GhostButton>
                  <div style={{ flex: 1 }} />
                  <GhostButton onClick={close} disabled={flying} title="결과를 버리고 닫는다 — 접으려면 Esc">
                    닫기
                  </GhostButton>
                  <GhostButton onClick={() => setAction(action === "memo" ? null : "memo")} disabled={flying}>
                    메모로 붙이기
                  </GhostButton>
                  <GhostButton onClick={() => setAction(action === "wiki" ? null : "wiki")} disabled={flying}>
                    위키로 등록
                  </GhostButton>
                  <GhostButton onClick={() => setAction(action === "place" ? null : "place")} disabled={flying || !tasks.length}>
                    기존 업무에 넣기
                  </GhostButton>
                  <PrimaryButton onClick={() => setAction(action === "task" ? null : "task")} disabled={flying}>
                    신규 업무로 등록
                  </PrimaryButton>
                </>
              )}
            </ModalFooter>
          </div>
        </Modal>
      </div>
    </>
  );
}

// ── 진행 알약 ─────────────────────────────────────────────────────────────

/** 접힌 창 — 화면 아래 가운데. 분석 중이면 단계 · 진행선 · [펼치기] [멈추기], 끝났으면 [결과 보기]. */
export function ReviewPill(p: {
  pillRef: React.RefObject<HTMLDivElement | null>;
  phase: Phase;
  now: string;
  progress: Progress | null;
  stage: AnalyzeStage;
  title: string;
  inputs: number;
  onExpand: () => void;
  onStop: () => void;
}) {
  const slots = p.progress?.slots ?? [];
  const reading = p.stage === "read" || p.stage === "report" || p.stage === "digest";
  const doneN = slots.filter((x) => x.state !== "wait" && x.state !== "run").length;
  // 파일별 리포트는 안내 줄의 `n/N` 을 진행으로 쓴다.
  const m = p.stage === "report" ? /(\d+)\/(\d+)/.exec(p.now) : null;
  const frac = m ? (Number(m[1]) - 1) / Math.max(1, Number(m[2])) : reading && slots.length ? doneN / slots.length : null;
  const done = p.phase === "result";
  return (
    <div
      ref={p.pillRef}
      role="status"
      aria-live="polite"
      className="cf-pill-in"
      onClick={done ? p.onExpand : undefined}
      style={{
        position: "fixed",
        left: "50%",
        bottom: 18,
        transform: "translateX(-50%)",
        zIndex: 77,
        display: "flex",
        alignItems: "center",
        gap: 10,
        maxWidth: "min(640px, 90vw)",
        padding: "7px 8px 7px 14px",
        background: "#fff",
        border: `1px solid ${done ? GREEN : AI.bd}`,
        borderRadius: 22,
        boxShadow: "0 10px 30px rgba(35,33,30,.2)",
        cursor: done ? "pointer" : "default",
      }}
    >
      {p.phase === "running" ? <AiSignal size={7} /> : <span style={{ width: 8, height: 8, borderRadius: 4, background: done ? GREEN : TEXT.off, flex: "0 0 auto" }} />}
      <div style={{ display: "flex", flexDirection: "column", gap: 3, minWidth: 0, flex: 1 }}>
        <span style={{ fontSize: 12.5, fontWeight: 600, color: TEXT.ink, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          {done
            ? `분석이 끝났습니다 · ${p.title}`
            : p.phase === "running"
              ? `요청 분석 중${p.stage === "detail" ? " · ① 상세 분석" : p.stage === "write" ? " · ② 위키 검토" : p.stage === "find" || p.stage === "search" ? " · 위키 질의" : ""}`
              : `요청 분석 — 입력 중${p.inputs ? ` · 자료 ${p.inputs}` : ""}`}
        </span>
        {p.phase === "running" && (
          <>
            <span style={{ fontSize: 11, color: AI.fg, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: 380 }}>{p.now || "준비 중"}</span>
            <div style={{ height: 3, borderRadius: 2, background: AI.track, overflow: "hidden", width: 260, maxWidth: "100%" }}>
              {frac === null ? (
                <div className="cf-shim" style={{ height: "100%", width: "100%", background: `linear-gradient(90deg, ${AI.track}, ${AI.hi}, ${AI.track})` }} />
              ) : (
                <div style={{ height: "100%", width: `${Math.round(Math.max(0.04, Math.min(1, frac)) * 100)}%`, background: AI.dot, transition: "width 300ms" }} />
              )}
            </div>
          </>
        )}
      </div>
      <Box
        role="button"
        className={done ? "cf-pulse-ring" : undefined}
        onClick={(e) => {
          e.stopPropagation();
          p.onExpand();
        }}
        style={{ fontSize: 12, fontWeight: 600, color: done ? "#fff" : AI.fg, background: done ? GREEN : AI.bg, borderRadius: 14, padding: "5px 12px", cursor: "pointer", whiteSpace: "nowrap" }}
      >
        {done ? "결과 보기" : "펼치기"}
      </Box>
      {p.phase === "running" && (
        <Box
          role="button"
          onClick={p.onStop}
          title="분석을 멈춘다 — 입력은 그대로 남는다"
          style={{ fontSize: 12, color: TEXT.sub, borderRadius: 14, padding: "5px 10px", cursor: "pointer", whiteSpace: "nowrap" }}
          hover={{ background: "#f2efe9", color: DANGER.fg }}
        >
          멈추기
        </Box>
      )}
    </div>
  );
}

// ── 파일별 리포트 ──────────────────────────────────────────────────────────

function FileReports({ list, open, toggle }: { list: Material[]; open: Set<string>; toggle: (id: string) => void }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {list.map((m) => {
        const r = m.report!;
        const on = open.has(m.id);
        const meta = [m.type, m.chars ? `원본 ${m.chars.toLocaleString()}자` : "", r.parts > 1 ? `${r.parts}부분으로 나눠 읽음` : "", m.truncated || r.cut ? "앞부분만 읽음" : "", r.by ? `기본 모델 ${r.by.model} 이 씀` : ""].filter(Boolean);
        return (
          <div key={m.id} id={`cf-rep-${m.id}`} style={{ border: `1px solid ${on ? AI.softBd : "#ece8e0"}`, borderRadius: 7, overflow: "hidden" }}>
            <Box
              role="button"
              aria-expanded={on}
              onClick={() => r.body.trim() && toggle(m.id)}
              style={{ display: "flex", alignItems: "center", gap: 8, padding: "7px 10px", background: on ? AI.soft : "#faf9f6", cursor: r.body.trim() ? "pointer" : "default" }}
              hover={r.body.trim() ? { background: on ? AI.soft : "#f4f1ec" } : undefined}
            >
              <span style={{ width: 10, fontSize: 10, color: TEXT.sub }}>{r.body.trim() ? (on ? "▾" : "▸") : ""}</span>
              <KindIcon kind={matKind(m)} color={r.error && !r.body.trim() ? TEXT.off : AI.dot} />
              <span style={{ fontSize: 12.5, fontWeight: 600, color: TEXT.ink, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{m.name}</span>
              <span style={{ fontSize: 11, color: TEXT.hint, whiteSpace: "nowrap" }}>{meta.join(" · ")}</span>
              {r.error && <span style={{ fontSize: 11, color: r.body.trim() ? TEXT.warn : DANGER.fg, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={r.error}>{r.body.trim() ? "일부 빠짐" : r.error}</span>}
            </Box>
            {!on && r.summary.trim() && (
              <div
                style={{
                  fontSize: 12,
                  lineHeight: 1.6,
                  color: TEXT.body,
                  padding: "6px 12px 8px 36px",
                  display: "-webkit-box",
                  WebkitLineClamp: 3,
                  WebkitBoxOrient: "vertical",
                  overflow: "hidden",
                }}
              >
                {r.summary}
              </div>
            )}
            {on && (
              <div style={{ padding: "10px 16px 14px", display: "flex", flexDirection: "column", gap: 10 }}>
                {r.summary.trim() && (
                  <div style={{ fontSize: 12, lineHeight: 1.65, color: TEXT.body, background: "#faf9f6", border: "1px solid #f0ede7", borderRadius: 6, padding: "7px 10px" }}>
                    <b style={{ color: AI.fg, fontWeight: 600 }}>핵심 요약</b> — {r.summary}
                  </div>
                )}
                <RepBody body={r.body} />
                {r.error && <div style={{ fontSize: 11.5, color: TEXT.warn }}>{r.error}</div>}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ── 관련 위키 페이지 ────────────────────────────────────────────────────────

const samePaths = (a: ReadonlySet<string>, list: api.WikiPageMeta[]) => a.size === list.length && list.every((p) => a.has(p.path));

/** 찾은 위키 페이지 — 사용자가 관련된 것만 체크한다. 체크하지 않은 것은 관련 없는 것이라 근거에서 빠진다. */
function RelatedPages(p: {
  list: api.WikiPageMeta[];
  /** 지금 2차가 인용한 페이지(경로). */
  cited: Set<string>;
  checked: Set<string>;
  /** 미리 보는 페이지(경로). */
  peek: string | null;
  onChange: (next: Set<string>) => void;
  onPeek: (page: api.WikiPageMeta) => void;
  onRewrite: () => void;
  canRewrite: boolean;
}) {
  const n = p.list.filter((x) => p.checked.has(x.path)).length;
  const toggle = (path: string) => {
    const next = new Set(p.checked);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    p.onChange(next);
  };
  const all = n === p.list.length;
  return (
    <div role="group" aria-label="관련 위키 페이지" style={{ border: "1px solid #ece8e0", borderRadius: 7, overflow: "hidden", scrollbarGutter: "auto" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", padding: "7px 10px", background: "#faf9f6", borderBottom: "1px solid #f0ede7" }}>
        <span style={{ fontSize: 12.5, fontWeight: 600, color: TEXT.ink }}>
          관련 위키 페이지 {n}/{p.list.length}
        </span>
        <span style={{ flex: 1, minWidth: 160, fontSize: 11.5, color: TEXT.sub }}>관련된 것만 체크하세요 — 체크하지 않은 것은 근거에서 빠집니다</span>
        <Box
          role="button"
          tabIndex={0}
          className="cf-focus"
          onClick={() => p.onChange(all ? new Set() : new Set(p.list.map((x) => x.path)))}
          onKeyDown={pressKeys(() => p.onChange(all ? new Set() : new Set(p.list.map((x) => x.path))))}
          style={{ fontSize: 11.5, color: "#2f5cbb", cursor: "pointer", whiteSpace: "nowrap" }}
        >
          {all ? "모두 해제" : "모두 체크"}
        </Box>
      </div>
      {p.list.map((x) => {
        const on = p.checked.has(x.path);
        return (
          <div key={x.path} style={{ display: "flex", alignItems: "flex-start", gap: 9, padding: "6px 10px", borderBottom: "1px solid #f5f2ec", background: on ? AI.soft : "#fff" }}>
            <Box
              role="checkbox"
              aria-checked={on}
              aria-label={`${x.title} — 관련 있음`}
              tabIndex={0}
              className="cf-focus"
              onClick={() => toggle(x.path)}
              onKeyDown={pressKeys(() => toggle(x.path))}
              style={{ cursor: "pointer", padding: "2px 2px 2px 0", display: "flex" }}
            >
              <Check on={on} />
            </Box>
            <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 1 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                <Box
                  role="button"
                  tabIndex={0}
                  className="cf-focus"
                  title="창 안에서 미리 보기"
                  onClick={() => p.onPeek(x)}
                  onKeyDown={pressKeys(() => p.onPeek(x))}
                  style={{ fontSize: 12.5, fontWeight: 600, color: p.peek === x.path ? AI.fg : "#2f5cbb", cursor: "pointer", minWidth: 0, overflow: "hidden", scrollbarGutter: "auto", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                  hover={{ textDecoration: "underline" }}
                >
                  {x.title}
                </Box>
                <span style={{ fontSize: 11, color: TEXT.hint, whiteSpace: "nowrap" }}>{KIND_LABEL[x.kind] ?? x.kind}</span>
                {p.cited.has(x.path) && (
                  <span title="지금 ② 본문이 근거로 인용한 페이지" style={{ fontSize: 10.5, color: AI.fg, background: AI.bg, border: `1px solid ${AI.bd}`, borderRadius: 8, padding: "0 6px", whiteSpace: "nowrap" }}>
                    ② 가 인용
                  </span>
                )}
              </div>
              {x.summary?.trim() && (
                <div onClick={() => toggle(x.path)} style={{ fontSize: 11.5, lineHeight: 1.5, color: TEXT.body, cursor: "pointer" }}>
                  {x.summary}
                </div>
              )}
            </div>
          </div>
        );
      })}
      <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "7px 10px" }}>
        <span style={{ flex: 1, minWidth: 0, fontSize: 11.5, color: TEXT.hint, lineHeight: 1.5 }}>
          체크는 저장 · 등록 · 메모에 바로 반영됩니다. ② 본문까지 바꾸려면 다시 쓰세요
        </span>
        <GhostButton onClick={p.onRewrite} disabled={!p.canRewrite} title="체크한 페이지만 근거로 2차 위키 검토를 다시 쓴다 — 1차와 자료는 그대로">
          {n ? "체크한 페이지로 ② 다시 쓰기" : "위키 근거 없이 ② 다시 쓰기"}
        </GhostButton>
      </div>
    </div>
  );
}

function RepBody({ body }: { body: string }) {
  const blocks = useMemo(() => mdParse(body), [body]);
  return (
    <div style={{ fontSize: 12.5, lineHeight: 1.7, color: TEXT.ink }}>
      <MarkdownView blocks={blocks} inline />
    </div>
  );
}

function TabButton({ on, onClick, title, children }: { on: boolean; onClick: () => void; title?: string; children: React.ReactNode }) {
  return (
    <Box
      role="tab"
      aria-selected={on}
      title={title}
      onClick={onClick}
      style={{
        fontSize: 12.5,
        fontWeight: on ? 600 : 400,
        color: on ? AI.fg : TEXT.sub,
        padding: "6px 12px",
        marginBottom: -1,
        borderBottom: `2px solid ${on ? AI.dot : "transparent"}`,
        cursor: "pointer",
      }}
      hover={on ? undefined : { color: TEXT.ink }}
    >
      {children}
    </Box>
  );
}

function Check({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden
      style={{
        width: 14,
        height: 14,
        marginTop: 1,
        flex: "0 0 auto",
        boxSizing: "border-box",
        borderRadius: 3,
        border: `1.5px solid ${on ? AI.dot : "#b5afa2"}`,
        background: on ? AI.dot : "#fff",
        color: "#fff",
        fontSize: 10,
        lineHeight: "11px",
        textAlign: "center",
      }}
    >
      {on ? "✓" : ""}
    </span>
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
