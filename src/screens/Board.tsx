/**
 * 업무 보드 — 업무 전체를 한 화면에 늘어놓고 메모 · 영역 · 선으로 정리하는 캔버스(`lib/board.ts`).
 *
 * 왼쪽 업무 리스트가 "골라서 들어가는" 자리라면 보드는 "전체를 내려다보는" 자리다. 그래서 보드에서 업무에
 * 하는 일은 좁다 — 진행 중 ↔ 보류, 카테고리 바꾸기, 강조, 열기(더블클릭), 서브업무(업무 폴더의 md)를 카드로
 * 꺼내 놓기 · 새로 만들기. 완료는 보관 · 위키 반영까지 이어지므로 업무를 열어서 한다. 완료 · 보관된 업무는
 * 목록에서처럼 보드에서도 빠진다(파일에서도 걷는다) — 그 업무에 선으로 (사슬로) 이어 둔 메모 · 체크리스트 · 인라인 카드 ·
 * 그림은 완료할 때 업무 폴더로 옮겨진다(`업무 보드 메모.md` · `업무 보드 이미지/` — `useStore` `snapshotBoardObjects`).
 *
 * **보드는 오늘의 한일에 저절로 기록하지 않는다** — 업무는 여러 날 · 단계마다 다른 날에 진행된다. 상태 바꾸기 · 서브업무
 * 만들기 · 새 업무 · 인라인 상세 저장 모두 그렇다. 업무 · 서브업무 · 메모 · 체크리스트 · 인라인 카드는 우클릭 →
 * [오늘의 한일로 등록] · [오늘의 한일에서 제거](오늘 줄만 — 지난 날의 줄은 지우지 않는다). 카드 위 테두리 왼쪽의 작은 표가
 * 오늘 등록 · 지난 한일을 가른다(`regInfo` — 등록한 적이 없는 카드에는 표가 없다). 오른쪽 위 빨간 상자는 예정일(자유 글).
 *
 * 같은 카드들은 우클릭 → [완료 표시] 로 사선을 긋고 흐리게 한다(`cfDone`). 업무를 완료하는 것과 다르다 — 완료하면 보드에서
 * 빠지지만, 완료 표시는 아직 이어지는 흐름에서 끝난 단계를 보려는 것이라 진행 상태 · 오늘의 한일은 그대로다.
 *
 * 업무 · 카테고리는 숨길 수 있다(`cfHidden` — 머리띠의 [숨김] 패널에서 다시 가져온다). 숨긴 업무가 완료되면 목록에서 빠진다.
 * 보드에 영역이 없는 카테고리(나중에 생긴 것 · 칩으로 바꾼 것 · 지운 영역)는 머리띠의 [카테고리] 패널에서 가져온다 —
 * [가져오기] 또는 행을 캔버스로 끌어 놓기(`pullCategory`, `BoardCategoryPanel`).
 * 머리띠의 [요청 분석] 은 글과 첨부(메일 · 파일 · 폴더 여러 개 — 보드에 .eml 을 끌어 놓아도 연다)로 받은 요청을 위키에 비추어
 * 분석하고, 종합 리포트를 새 업무 · 기존 업무(알맞은 자리 · 새 서브업무 노트) · 위키 · 메모로 옮긴다(`ReviewModal`).
 * 클립보드의 그림은 Ctrl+V 로 붙는다(`업무 보드 이미지/`).
 *
 * 오른쪽 클릭은 그 자리의 메뉴(`BoardMenu`) — 업무 · 서브업무 · 메모 · 선 · 영역 · 인라인 카드 · 자유선 · 빈 곳 ·
 * 여럿을 고른 채마다 다르다. 카테고리 영역 안에서 [새 업무] 를 고르면 만든 카드가 그 자리에 놓인다(`boardPlace`).
 * 보드에서 만든 업무는 보드에 남는다. 노드마다 겹침 순서(맨 앞 · 앞 · 뒤 · 맨 뒤)가 있다.
 *
 * 왼쪽 버튼은 선택 — 누르면 고르고, 빈 곳을 끌면 범위 선택, Ctrl+클릭은 넣기 · 빼기, 고른 것은 끌기 · 화살표로
 * 함께 움직인다. [선] 은 자유선 도구(켜 둔 동안 한 번 끌 때마다 획 하나).
 *
 * 인라인 템플릿 카드는 빈 곳 · 카테고리 영역의 우클릭으로 놓는다 — 미래의 할 일로 예정해 둘 수 있다. [상세 입력] 의
 * [저장] 은 카드에만 적고, [저장 · 오늘의 한일로 등록] 이나 우클릭 → [오늘의 한일로 등록] 이 인라인 기록을 남긴다(카드가
 * 그 줄 id 를 든다). 오늘 등록한 카드를 고치면 오늘의 같은 줄을 고친다.
 *
 * 문서는 Vault 루트의 `업무 보드.canvas` 다. 손대기 전에는 쓰지 않는다 — 처음 열면 카테고리 열로 늘어놓은
 * 보드를 보여 줄 뿐이고, 무엇이든 옮기거나 그리면 그때 파일이 생긴다. 바뀌면 600ms 뒤, 화면을 떠날 때와 업무를
 * 완료하기 전(`registerBoardFlush`)에는 곧바로 쓴다. 창에 돌아왔을 때 파일이 바뀌어 있으면(Obsidian 에서 고쳤다)
 * 미저장이 없을 때만 다시 읽는다.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as api from "../lib/api";
import type { TaskMeta } from "../lib/api";
import {
  BOARD_FILE,
  INK_WIDTHS,
  NOTE_H,
  PRESETS,
  TASK_PREFIX,
  absentCategories,
  arrangeGrid,
  bounds,
  layoutUnits,
  catKeyOf,
  checkLine,
  checkOf,
  dockSub,
  dropCard,
  fitView,
  hiddenOf,
  hiddenTaskIds,
  hideCategory,
  hideTask,
  imageNode,
  imageSize,
  initialBoard,
  inkWidthOf,
  inlineNode,
  inlineOf,
  isCheckNode,
  isImageNode,
  isInk,
  isInlineNode,
  isLive,
  isSubNode,
  isTaskNode,
  newId,
  NOW_MAX,
  nowOf,
  logOf,
  loggable,
  markable,
  memoLine,
  parseCanvas,
  parseSubId,
  pullCategory,
  reconcileHidden,
  relayout,
  restack,
  restrokeInk,
  serializeCanvas,
  subFile,
  subNodeId,
  subPreview,
  subTitle,
  syncTasks,
  taskIdOf,
  taskNodeId,
  TEXT_COLORS,
  TEXT_SIZES,
  textStyleOf,
  toggleNow,
  topCategory,
  unhide,
  withDone,
  withDue,
  withInline,
  withLog,
  withTextStyle,
  zoomAt,
  type AbsentCategory,
  type Camera,
  type CanvasDoc,
  type CanvasNode,
  type End,
  type HiddenEntry,
  type HiddenKind,
  type StackOp,
  type Rect,
  type TextStyle,
} from "../lib/board";
import { convertFileSrc } from "@tauri-apps/api/core";
import { label as catLabel } from "../lib/category";
import { subLineTitle, type DayEntry } from "../lib/daylog";
import { AI, TEXT, normalizeStatus, statusOf, TOAST } from "../lib/design";
import { joinPath, nowStamp, today } from "../lib/format";
import type { ClipImage } from "../lib/images";
import { parsePattern, render } from "../lib/inline";
import { AiSignal, Box, Input, Popover, reducedMotion } from "../lib/ui";
import { applyPlan, arrangeInput, arrangeRound, arrangeSummary, fixPlan, unitTargets } from "../lib/boardLayout";
import { ARRANGE_SPAN, GLOW_MS, frameAt, fxAt, motionPlan, type ArrangeFx, type Ghost, type MotionOptions } from "../lib/boardMotion";
import { routeRun, useAi } from "../store/aiStore";
import BoardCanvas, { type BoardCanvasHandle, type MenuTarget, type Tool } from "../components/BoardCanvas";
import BoardCategoryPanel from "../components/BoardCategoryPanel";
import BoardNowPanel, { useNowOpen, type NowItem } from "../components/BoardNowPanel";
import { reviewBoard, useReview, type ReviewBoardBridge } from "../store/reviewStore";
import { openLearn, useLearn } from "../store/learnStore";
import { InlineCard, activeMemoEditor, boldInTextarea, type RegState } from "../components/BoardCards";
import { InlineDetailModal, InlineTip } from "../components/BoardInline";
import { NO_WORK, draftOf, mappedCategory, templateDraft, workLabel, workOf, type DayWork, type WorkDraft } from "../lib/worklog";
import RegisterTodayModal from "../modals/RegisterTodayModal";
import BoardMenu, { type BoardMenuActions, type BoardMenuAt } from "../components/BoardMenu";
import CategoryPicker from "../components/CategoryPicker";
import { useInline } from "../store/inlineStore";
import { useWorklog } from "../store/worklogStore";
import {
  emptyNewTask,
  isArchived,
  registerBoardFlush,
  reportObsidianOpen,
  useStore,
  writeAttach,
  type NewTaskAttach,
} from "../store/useStore";

const SAVE_MS = 600;
const UNDO_CAP = 40;
const FRESH_MS = 1400;
/** 인라인 카드에 이만큼 머물면 툴팁. */
const TIP_MS = 400;

/** 세션 동안 기억하는 카메라 — Vault 마다. 처음 열 때는 전체 보기. */
const camMemo = new Map<string, Camera>();

type StatusFilter = "all" | "in-progress" | "on-hold";
type Pop = { kind: "status" | "category"; t: TaskMeta; x: number; y: number };

const TOOLS: { key: Tool; label: string; hint: string }[] = [
  { key: "select", label: "선택", hint: "V — 누르기 = 고르기 · 빈 곳 끌기 = 범위 선택 · Ctrl+클릭 = 넣기/빼기" },
  { key: "note", label: "메모", hint: "N — 눌러서 메모 · 주석" },
  { key: "area", label: "영역", hint: "A — 끌어서 사각 영역(안에 든 것과 함께 움직인다)" },
  { key: "pen", label: "선", hint: "L — 끌어서 자유선(한 번 끌기 = 한 획) · 다시 누르면 끄기" },
];

const INK_NAMES: Record<number, string> = { 2: "가늘게", 4: "보통", 8: "굵게" };

function matches(t: TaskMeta, q: string): boolean {
  if (!q) return true;
  const hay = `${t.title} ${t.tags.join(" ")} ${t.category ?? ""} ${t.tagline}`.toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
}

export default function Board() {
  const s = useStore();
  const { vault, archDays } = s.settings;
  const path = joinPath(vault, BOARD_FILE);
  const live = useMemo(() => s.tasks.filter((t) => isLive(t, isArchived(t, archDays))), [s.tasks, archDays]);
  const liveRef = useRef(live);
  liveRef.current = live;
  const tasksById = useMemo(() => new Map(live.map((t) => [taskNodeId(t), t])), [live]);
  const tasksByIdRef = useRef(tasksById);
  tasksByIdRef.current = tasksById;
  /** 목록을 믿고 걷어도 되는가 — 아직 못 읽었거나 읽다 실패했으면 빈 목록으로 보드를 비우지 않는다. */
  const trusted = s.ready && !s.bootError;

  const [doc, setDocState] = useState<CanvasDoc | null>(null);
  const docRef = useRef<CanvasDoc | null>(null);
  const setDoc = (d: CanvasDoc) => {
    docRef.current = d;
    setDocState(d);
  };
  /** 파일이 디스크에 있는가. 없으면 손대기 전까지 쓰지 않는다. */
  const exists = useRef(false);
  /** 마지막으로 읽었거나 쓴 내용 — 창에 돌아왔을 때 바깥에서 바뀌었는지 견준다. */
  const lastText = useRef("");
  const [broken, setBroken] = useState("");
  const dirty = useRef(false);
  const saveTimer = useRef(0);
  const undoStack = useRef<CanvasDoc[]>([]);
  const redoStack = useRef<CanvasDoc[]>([]);
  const [, setHist] = useState(0);

  const [tool, setTool] = useState<Tool>("select");
  const [color, setColor] = useState<string | undefined>(undefined);
  /** 자유선의 굵기 — 새로 긋는 획의 굵기이자, 고른 자유선에 곧바로 칠하는 값. */
  const [inkWidth, setInkWidthState] = useState(4);
  const [sel, setSelState] = useState<string[]>([]);
  const [selEdge, setSelEdge] = useState<string | null>(null);
  const [cam, setCamState] = useState<Camera>(() => camMemo.get(vault) ?? { zoom: 1, panX: 40, panY: 40 });
  /** 지금 카메라 — 미끄러지는 이동(`panTo`)이 프레임마다 읽는다. */
  const camRef = useRef(cam);
  camRef.current = cam;
  const setCam = useCallback(
    (c: Camera) => {
      camMemo.set(vault, c);
      camRef.current = c;
      setCamState(c);
    },
    [vault],
  );
  const [query, setQuery] = useState("");
  /** 상태 거르기 — 보드에 들어올 때마다 진행 중 보기로 시작한다(보드는 들어올 때마다 새로 그린다). */
  const [filter, setFilter] = useState<StatusFilter>("in-progress");
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const [pop, setPop] = useState<Pop | null>(null);
  const [catText, setCatText] = useState("");
  const boxRef = useRef<HTMLDivElement | null>(null);
  const handle = useRef<BoardCanvasHandle | null>(null);
  const fitted = useRef(camMemo.has(vault));
  /** 우클릭 메뉴 — 연 때의 카메라를 함께 둔다(화면이 움직이면 닫는다). */
  const [menu, setMenu] = useState<(BoardMenuAt & { cam: Camera }) | null>(null);
  /** 서브업무 카드 정보를 다시 읽으라는 신호 — 창에 돌아올 때. */
  const [infoTick, setInfoTick] = useState(0);
  /** 상세 입력 대화상자를 연 인라인 카드 — 등록하려고 열었으면 `register`. */
  const [detail, setDetail] = useState<{ id: string; register: boolean } | null>(null);
  /** 오늘의 한일 등록 팝업 — `save` 가 정한 값으로 실제 등록(또는 고치기)을 한다. */
  const [regAsk, setRegAsk] = useState<{
    title: string;
    body?: string;
    initial: WorkDraft;
    prev?: DayWork | null;
    edit?: boolean;
    save: (work: WorkDraft) => Promise<boolean>;
  } | null>(null);
  /** 숨긴 목록 패널. */
  const [hiddenOpen, setHiddenOpen] = useState(false);
  /** 보드에 없는 카테고리 패널 — 숨긴 목록과 같은 자리라 하나만 연다. */
  const [catsOpen, setCatsOpen] = useState(false);
  /** 머문 인라인 카드의 툴팁. */
  const [tip, setTip] = useState<{ id: string; rect: DOMRect } | null>(null);
  const tipTimer = useRef(0);

  const freshTimer = useRef(0);
  /** 방금 놓인 카드를 한 번 빛낸다. */
  const flash = (ids: string[]) => {
    window.clearTimeout(freshTimer.current);
    setFresh(new Set(ids));
    freshTimer.current = window.setTimeout(() => setFresh(new Set()), FRESH_MS);
  };
  useEffect(() => () => window.clearTimeout(freshTimer.current), []);

  // -- 저장 ----------------------------------------------------------------------
  const save = useCallback(async () => {
    window.clearTimeout(saveTimer.current);
    const d = docRef.current;
    if (!d || !dirty.current || broken) return;
    dirty.current = false;
    const text = serializeCanvas(d);
    try {
      await api.writeTextFile(path, text);
      exists.current = true;
      lastText.current = text;
    } catch (e) {
      dirty.current = true;
      useStore.getState().fail(e, "업무 보드를 저장하지 못했습니다");
    }
  }, [path, broken]);
  const saveRef = useRef(save);
  saveRef.current = save;

  const markDirty = () => {
    dirty.current = true;
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => void saveRef.current(), SAVE_MS);
  };

  // 화면을 떠나거나 창을 닫으면 곧바로.
  useEffect(() => {
    const flush = () => void saveRef.current();
    window.addEventListener("beforeunload", flush);
    return () => {
      window.removeEventListener("beforeunload", flush);
      flush();
    };
  }, []);

  // 업무를 완료하기 전에 스토어가 부른다 — 이은 메모를 옮겨 적기 전에 보드의 미저장을 내려쓴다(`saveAll`).
  useEffect(() => {
    registerBoardFlush(() => saveRef.current());
    return () => registerBoardFlush(null);
  }, []);

  // -- 읽기 ----------------------------------------------------------------------
  const load = useCallback(
    async (initial: boolean) => {
      let text: string | null = null;
      try {
        if (await api.pathExists(path)) text = await api.readTextFile(path);
      } catch (e) {
        setBroken(`업무 보드 파일을 읽지 못했습니다 — ${api.errMessage(e)}`);
        if (initial) setDoc(initialBoard(liveRef.current));
        return;
      }
      if (text === null) {
        exists.current = false;
        lastText.current = "";
        if (initial) setDoc(initialBoard(liveRef.current));
        setBroken("");
        return;
      }
      if (!initial && text === lastText.current) return;
      const parsed = parseCanvas(text);
      if (!parsed) {
        setBroken(`${BOARD_FILE} 이 올바른 캔버스 파일이 아니라 덮어쓰지 않습니다 — Obsidian 에서 고치거나 파일을 지우면 새로 만듭니다.`);
        if (initial) setDoc(initialBoard(liveRef.current));
        return;
      }
      setBroken("");
      exists.current = true;
      lastText.current = text;
      setDoc(parsed);
      if (!initial) {
        setMenu(null);
        undoStack.current = [];
        redoStack.current = [];
        setHist((n) => n + 1);
      }
    },
    [path],
  );

  useEffect(() => {
    void load(true);
  }, [load]);

  // 창에 돌아오면 바깥(Obsidian)에서 고친 것을 — 미저장이 없을 때만.
  useEffect(() => {
    const onFocus = () => {
      if (!dirty.current) void load(false);
      setInfoTick((n) => n + 1);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [load]);

  // -- 업무 목록에 맞추기 ------------------------------------------------------------
  /** 목록에 있는 업무(살았든 끝났든). 여기 없는 업무의 카드는 디스크를 보고서야 걷는다. */
  const known = useMemo(() => new Set(s.tasks.map((t) => t.id)), [s.tasks]);
  /** 목록에 없고 디스크에도 없다고 확인한 업무. */
  const [gone, setGone] = useState<Set<string>>(() => new Set());
  /** 디스크를 보는 중 · 있다고 본 업무 — 목록이 바뀌면 "있다" 는 다시 본다. */
  const probing = useRef(new Map<string, "busy" | "here">());
  useEffect(() => {
    for (const [k, v] of probing.current) if (v === "here") probing.current.delete(k);
  }, [known]);
  useEffect(() => {
    if (!doc || broken || !trusted) return;
    // 숨긴 목록의 카드도 — 지워진 업무를 숨긴 채 두지 않게.
    for (const n of [...doc.nodes, ...hiddenOf(doc).flatMap((h) => h.nodes)]) {
      const sub = parseSubId(n.id);
      const tid = taskIdOf(n) ?? sub?.taskId;
      if (!tid || known.has(tid) || gone.has(tid) || probing.current.has(tid)) continue;
      // 업무 폴더의 index.md — 서브업무 카드면 그 파일 경로에서 폴더를 되짚는다.
      const file = isTaskNode(n)
        ? n.file
        : sub && n.file?.endsWith(`/${sub.rel}`)
          ? `${n.file.slice(0, n.file.length - sub.rel.length)}index.md`
          : undefined;
      probing.current.set(tid, "busy");
      const mark = (here: boolean) => {
        if (here) probing.current.set(tid, "here");
        else setGone((g) => new Set(g).add(tid));
      };
      if (!file) mark(false);
      else
        api
          .pathExists(joinPath(vault, file))
          .then(mark)
          // 못 보면 걷지 않는다.
          .catch(() => mark(true));
    }
  }, [doc, known, gone, broken, trusted, vault]);

  /** 보드에서 만든 새 업무를 놓을 자리 — 그 카드가 놓이면 비운다. */
  const place = s.boardPlace;
  useEffect(() => {
    if (!doc || broken) return;
    const prune = (tid: string) => trusted && (known.has(tid) || gone.has(tid));
    // 숨긴 목록을 먼저 맞추고(완료된 업무는 빼고 · 카테고리가 바뀐 업무는 옮기고), 숨긴 업무에는 카드를 새로 놓지 않는다.
    const rec = trusted ? reconcileHidden(doc, live, prune) : { doc, changed: false };
    const r = syncTasks(rec.doc, live, prune, { place, skip: hiddenTaskIds(rec.doc, live) });
    if (place && r.doc.nodes.some((n) => n.id === `${TASK_PREFIX}${place.taskId}`)) useStore.getState().set({ boardPlace: null });
    if (!r.changed && !rec.changed) return;
    setDoc(r.doc);
    if (exists.current) markDirty();
    if (r.added.length) flash(r.added);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, live, trusted, broken, known, gone, place]);

  /** 숨긴 업무 — 보이는 업무(`liveShown`)만 개수 · [다시 배치] 에 쓴다. */
  const hiddenIds = useMemo(() => (doc ? hiddenTaskIds(doc, live) : new Set<string>()), [doc, live]);
  const liveShown = useMemo(() => live.filter((t) => !hiddenIds.has(t.id)), [live, hiddenIds]);

  // -- 서브업무 카드의 파일 — 있는가 · 미리보기 ------------------------------------------
  /** 보드의 서브업무 카드(id · 경로) — 이것이 바뀔 때만 다시 읽는다(옮기기 · 크기로는 읽지 않는다). */
  const subKey = useMemo(
    () =>
      (doc?.nodes ?? [])
        .filter(isSubNode)
        .map((n) => `${n.id}\u0001${n.file ?? ""}`)
        .join("\n"),
    [doc?.nodes],
  );
  const [subInfo, setSubInfo] = useState<Map<string, { ok: boolean; preview: string }>>(() => new Map());
  const subInfoRef = useRef(subInfo);
  subInfoRef.current = subInfo;
  useEffect(() => {
    if (!subKey) {
      setSubInfo(new Map());
      return;
    }
    let alive = true;
    const rows = subKey.split("\n").map((l) => l.split("\u0001") as [string, string]);
    void Promise.all(
      rows.map(async ([id, file]): Promise<[string, { ok: boolean; preview: string }]> => {
        const full = joinPath(vault, file);
        try {
          if (!file || !(await api.pathExists(full))) return [id, { ok: false, preview: "" }];
          const text = await api.readTextFile(full);
          return [id, { ok: true, preview: subPreview(text, subTitle(parseSubId(id)?.rel ?? "")) }];
        } catch {
          return [id, { ok: false, preview: "" }];
        }
      }),
    ).then((list) => {
      if (alive) setSubInfo(new Map(list));
    });
    return () => {
      alive = false;
    };
  }, [subKey, vault, infoTick]);

  // -- 인라인 템플릿 카드 — 템플릿 ---------------------------------------------------------
  const templates = useInline((x) => x.templates);
  useEffect(() => {
    void useInline.getState().load();
  }, [vault]);
  const tplById = useMemo(() => new Map(templates.map((t) => [t.id, t])), [templates]);
  const dayLog = s.dayLog;

  // -- 오늘의 한일 등록 상태 ------------------------------------------------------------
  /**
   * 업무 · 서브업무 줄의 지난 날 — `(folder, sub)` 마다 오늘 이전의 가장 최근 날. 보드를 열 때 · 창에 돌아올 때 · 날이
   * 바뀔 때 읽는다(오늘의 등록 · 제거로는 바뀌지 않는다). 못 읽으면 지난 기록이 없는 것으로 본다.
   */
  const [lastDays, setLastDays] = useState<Map<string, string> | null>(null);
  useEffect(() => {
    let alive = true;
    api
      .lastEntryDays(vault, dayLog.day)
      .then((rows) => {
        if (alive) setLastDays(new Map(rows.map((r) => [`${r.folder}\u0001${r.sub ?? ""}`, r.day])));
      })
      .catch(() => {
        if (alive) setLastDays(new Map());
      });
    return () => {
      alive = false;
    };
  }, [vault, dayLog.day, infoTick]);
  /** 메모 · 체크리스트 · 인라인 카드가 든 지난 날의 기록 링크 — 아직 남아 있는 줄만 "지난 한일" 이다. */
  const pastLinkIds = useMemo(
    () =>
      [...new Set((doc?.nodes ?? []).flatMap((n) => logOf(n).filter((l) => l.day < dayLog.day).map((l) => l.entry)))]
        .sort((a, b) => a - b)
        .join(","),
    [doc?.nodes, dayLog.day],
  );
  const [liveLinks, setLiveLinks] = useState<{ key: string; ids: Set<number> } | null>(null);
  useEffect(() => {
    if (!pastLinkIds) return;
    let alive = true;
    api
      .liveEntryIds(pastLinkIds.split(",").map(Number))
      .then((ids) => {
        if (alive) setLiveLinks({ key: pastLinkIds, ids: new Set(ids) });
      })
      .catch(() => {
        // 못 읽으면 있다고 믿는다 — 지난 기록 표가 잠깐 틀릴 뿐 지우는 일은 없다.
        if (alive) setLiveLinks({ key: pastLinkIds, ids: new Set(pastLinkIds.split(",").map(Number)) });
      });
    return () => {
      alive = false;
    };
  }, [pastLinkIds, infoTick]);
  /**
   * 카드 → 등록 상태. 오늘 줄은 `dayLog` 를 곧바로 본다 — 도크의 ✕ · 토스트의 되돌리기가 바로 비친다. 빈 메모 · 빈
   * 체크리스트 · 자유선 · 영역 · 그림에는 표를 두지 않는다.
   */
  const regInfo = useMemo(() => {
    const m = new Map<string, RegState>();
    const mk = (row: DayEntry | undefined, past: string | null | undefined): RegState => {
      if (!s.ready) return { kind: "loading" };
      if (row) return { kind: "today", entry: row.id, at: row.at, past: past ?? null, work: row.work ?? null };
      if (past === undefined) return { kind: "loading" };
      return past ? { kind: "past", day: past } : { kind: "none" };
    };
    const entries = dayLog.entries;
    const linksReady = !pastLinkIds || liveLinks?.key === pastLinkIds;
    for (const n of doc?.nodes ?? []) {
      const kind = loggable(n);
      if (!kind) continue;
      if (kind === "task" || kind === "sub") {
        const sub = kind === "sub" ? parseSubId(n.id) : null;
        const t = tasksByIdRef.current.get(sub ? `${TASK_PREFIX}${sub.taskId}` : n.id);
        if (!t) continue;
        const rel = sub?.rel ?? "";
        const row = entries.find((e) => e.folder === t.folder && (e.sub ?? "") === rel);
        m.set(n.id, mk(row, lastDays ? (lastDays.get(`${t.folder}\u0001${rel}`) ?? null) : undefined));
        continue;
      }
      if (kind === "memo" && !memoLine(n.text).title) continue;
      if (kind === "check" && !checkOf(n)?.items.length) continue;
      const links = logOf(n);
      const row = links
        .filter((l) => l.day === dayLog.day)
        .map((l) => entries.find((e) => e.id === l.entry))
        .find((e): e is DayEntry => !!e);
      const pastDays = links.filter((l) => l.day < dayLog.day);
      const past = !pastDays.length
        ? null
        : !linksReady
          ? undefined
          : ([...pastDays].reverse().find((l) => liveLinks?.ids.has(l.entry))?.day ?? null);
      m.set(n.id, mk(row, past));
    }
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc?.nodes, dayLog, lastDays, liveLinks, pastLinkIds, s.ready, live]);

  const onHover = (id: string | null) => {
    window.clearTimeout(tipTimer.current);
    if (!id) {
      setTip(null);
      return;
    }
    tipTimer.current = window.setTimeout(() => {
      const el = boxRef.current?.querySelector(`[data-node="${CSS.escape(id)}"]`);
      if (el) setTip({ id, rect: el.getBoundingClientRect() });
    }, TIP_MS);
  };
  useEffect(() => () => window.clearTimeout(tipTimer.current), []);

  // 화면이 움직이면(휠 · 줌 단추 · 전체 보기) 메뉴 · 툴팁은 가리키던 자리를 잃는다.
  useEffect(() => {
    if (menu && menu.cam !== cam) setMenu(null);
  }, [cam, menu]);
  useEffect(() => {
    window.clearTimeout(tipTimer.current);
    setTip(null);
  }, [cam]);

  // 처음 그릴 때 한 번 전체 보기.
  useLayoutEffect(() => {
    if (!doc || fitted.current || !boxRef.current) return;
    fitted.current = true;
    const el = boxRef.current;
    setCam(fitView(bounds(doc.nodes), el.clientWidth, el.clientHeight));
  }, [doc, setCam]);

  // -- 되돌리기 ----------------------------------------------------------------------
  const begin = () => {
    if (!docRef.current) return;
    undoStack.current.push(docRef.current);
    if (undoStack.current.length > UNDO_CAP) undoStack.current.shift();
    redoStack.current = [];
    setHist((n) => n + 1);
  };
  const update = (d: CanvasDoc) => {
    if (broken) return;
    setDoc(d);
    markDirty();
  };
  const undo = () => {
    const prev = undoStack.current.pop();
    if (!prev || !docRef.current) return;
    redoStack.current.push(docRef.current);
    setDoc(prev);
    markDirty();
    setHist((n) => n + 1);
  };
  const redo = () => {
    const next = redoStack.current.pop();
    if (!next || !docRef.current) return;
    undoStack.current.push(docRef.current);
    setDoc(next);
    markDirty();
    setHist((n) => n + 1);
  };

  // -- 선택 ----------------------------------------------------------------------
  const ids = useMemo(() => new Set(doc?.nodes.map((n) => n.id) ?? []), [doc]);
  const selLive = sel.filter((id) => ids.has(id));
  const edgeLive = selEdge && doc?.edges.some((e) => e.id === selEdge) ? selEdge : null;
  const setSel = (v: string[]) => {
    setSelState(v);
    if (v.length) setSelEdge(null);
  };

  /** 색을 칠한다 — 노드 `ids` 와 선 `edge`. */
  const tintNodes = (ids: string[], edge: string | null, c: string | undefined) => {
    const d = docRef.current;
    if (!d || broken || (!ids.length && !edge)) return;
    begin();
    const set = new Set(ids);
    const tint = <T extends { color?: string }>(x: T): T => {
      const next = { ...x };
      if (c) next.color = c;
      else delete next.color;
      return next;
    };
    update({
      ...d,
      nodes: d.nodes.map((n) => (set.has(n.id) ? tint(n) : n)),
      edges: d.edges.map((e) => (e.id === edge ? tint(e) : e)),
    });
  };
  /** 색 — 고른 것에 칠하고, 이후 새로 만드는 것의 색으로도. */
  const paint = (c: string | undefined) => {
    setColor(c);
    tintNodes(selLive, edgeLive, c);
  };

  /** 자유선 굵기 — 이후 긋는 획의 굵기이고, `ids` 중 자유선에 곧바로. */
  const setInkWidth = (ids: string[], w: number) => {
    setInkWidthState(w);
    const d = docRef.current;
    const set = new Set(ids);
    if (!d || broken || !d.nodes.some((n) => set.has(n.id) && isInk(n) && inkWidthOf(n) !== w)) return;
    begin();
    update({ ...d, nodes: d.nodes.map((n) => (set.has(n.id) && isInk(n) ? restrokeInk(n, w) : n)) });
  };

  /** 선 끝 모양 — 없음 → 화살표 → 양쪽 → 없음. */
  const cycleEnds = (id = edgeLive) => {
    const d = docRef.current;
    const e = d?.edges.find((x) => x.id === id);
    if (!d || !e || broken) return;
    const to: End = e.toEnd ?? "arrow";
    const from: End = e.fromEnd ?? "none";
    const [nf, nt]: [End, End] = to === "none" ? ["none", "arrow"] : from === "none" ? ["arrow", "arrow"] : ["none", "none"];
    begin();
    update({ ...d, edges: d.edges.map((x) => (x.id === e.id ? { ...x, fromEnd: nf, toEnd: nt } : x)) });
  };

  const counts = useMemo(() => {
    let run = 0;
    let hold = 0;
    for (const t of liveShown) {
      if (normalizeStatus(t.status) === "on-hold") hold++;
      else run++;
    }
    return { run, hold };
  }, [liveShown]);
  const dimmed = (t: TaskMeta) =>
    !matches(t, query.trim()) || (filter !== "all" && normalizeStatus(t.status) !== filter);

  const vp = () => ({ w: boxRef.current?.clientWidth ?? 800, h: boxRef.current?.clientHeight ?? 600 });
  const fitAll = () => {
    const d = docRef.current;
    if (!d) return;
    const { w, h } = vp();
    setCam(fitView(bounds(d.nodes), w, h));
  };
  const zoomStep = (k: number) => {
    const { w, h } = vp();
    setCam(zoomAt(cam, cam.zoom * k, w / 2, h / 2));
  };

  const rearrange = () => {
    const d = docRef.current;
    if (!d) return;
    begin();
    update(relayout(d, liveShown));
    s.toast("카테고리별로 다시 배치했습니다", "메모 · 영역 · 선은 그대로 — Ctrl+Z 로 되돌립니다", TOAST.info, {
      action: { label: "되돌리기", run: undo },
    });
    window.setTimeout(fitAll, 0);
  };

  const openInObsidian = async () => {
    try {
      if (!exists.current && docRef.current && !broken) {
        dirty.current = true;
        await save();
      }
      reportObsidianOpen(await api.openInObsidian(vault, path));
    } catch (e) {
      s.fail(e, "Obsidian에서 열지 못했습니다");
    }
  };

  const back = () => s.setScreen(s.boardBack === "board" ? "workspace" : s.boardBack);

  const openTask = (t: TaskMeta) => {
    void saveRef.current();
    void s.selectTask(t.folder);
  };

  // -- 우클릭 메뉴의 일 ---------------------------------------------------------------
  /** 노드를 지운다(이은 선도). 지웠으면 `true`. */
  const dropNodes = (doomed: string[]) => {
    const d = docRef.current;
    const set = new Set(doomed);
    if (!d || broken || !d.nodes.some((n) => set.has(n.id))) return false;
    begin();
    update({
      ...d,
      nodes: d.nodes.filter((n) => !set.has(n.id)),
      edges: d.edges.filter((e) => !set.has(e.fromNode) && !set.has(e.toNode)),
    });
    setSelState((v) => v.filter((x) => !set.has(x)));
    return true;
  };

  const subsHidden = (n: number) =>
    s.toast(
      n > 1 ? `서브업무 ${n}개를 보드에서 숨겼습니다` : "서브업무를 보드에서 숨겼습니다",
      "파일은 그대로입니다 — 업무 카드를 우클릭해 다시 꺼낼 수 있습니다",
      TOAST.info,
      { action: { label: "되돌리기", run: undo } },
    );

  /** 서브업무 카드 보이기(부모 곁에 놓고 빛낸다) · 숨기기. */
  const showSub = (t: TaskMeta, rel: string, show: boolean) => {
    const d = docRef.current;
    if (!d || broken) return;
    const id = subNodeId(t, rel);
    if (!show) {
      dropNodes([id]);
      return;
    }
    const next = dockSub(d, taskNodeId(t), { id, file: subFile(t, rel) });
    if (next === d) return;
    begin();
    update(next);
    flash([id]);
  };

  /** 서브업무 만들기 — 업무 폴더에 md 를 만들고 보드에 놓는다. 보드에 남는다. */
  const createSub = async (t: TaskMeta, rel: string) => {
    // 보드에서 만든 서브업무는 오늘의 한일에 남기지 않는다 — 등록은 우클릭으로.
    const made = await useStore.getState().createTaskNote(t.folder, rel, { log: false });
    if (!made) return false;
    showSub(t, made, true);
    s.toast("서브업무를 만들었습니다", made, TOAST.ok, {
      action: { label: "열기", run: () => void openSub(subNodeId(t, made)) },
    });
    return true;
  };

  /** 서브업무 카드 → 그 업무와 그 파일을 연다. 파일이 없으면 업무만 연다. */
  const openSub = async (id: string) => {
    const sub = parseSubId(id);
    const t = sub ? tasksById.get(`${TASK_PREFIX}${sub.taskId}`) : undefined;
    if (!sub || !t) return;
    void saveRef.current();
    const missing = subInfoRef.current.get(id)?.ok === false;
    await useStore.getState().selectTask(t.folder);
    const st = useStore.getState();
    if (st.activeFolder !== t.folder) return;
    if (missing) {
      st.toast("파일이 없습니다 — 업무만 열었습니다", sub.rel, TOAST.warn);
      return;
    }
    await st.defaultOpen(sub.rel, false);
  };

  const patchEdge = (id: string, f: (e: CanvasDoc["edges"][number]) => CanvasDoc["edges"][number]) => {
    const d = docRef.current;
    if (!d || broken || !d.edges.some((e) => e.id === id)) return;
    begin();
    update({ ...d, edges: d.edges.map((e) => (e.id === id ? f(e) : e)) });
  };

  /** 방향 바꾸기 — 양 끝의 노드 · 변을 맞바꾼다. 끝 모양은 그 자리에 두어 화살표가 반대쪽을 가리키게 된다. */
  const flipEdge = (id: string) =>
    patchEdge(id, (e) => {
      const next = { ...e, fromNode: e.toNode, toNode: e.fromNode };
      if (e.toSide) next.fromSide = e.toSide;
      else delete next.fromSide;
      if (e.fromSide) next.toSide = e.fromSide;
      else delete next.toSide;
      return next;
    });

  const removeEdge = (id: string) => {
    const d = docRef.current;
    if (!d || broken || !d.edges.some((e) => e.id === id)) return;
    begin();
    update({ ...d, edges: d.edges.filter((e) => e.id !== id) });
    if (selEdge === id) setSelEdge(null);
  };

  /**
   * 새 업무 창 — 카테고리 영역 안이면 그 카테고리로. 만든 카드는 우클릭한 자리에 놓인다(카테고리를 바꿨으면 그
   * 카테고리 열로). 표시 철자는 목록의 업무에서 — 없으면 영역 이름표.
   */
  const newTask = (at: { x: number; y: number }, groupId: string | null) => {
    const g = groupId ? docRef.current?.nodes.find((n) => n.id === groupId) : undefined;
    const key = g ? catKeyOf(g) : null;
    let path = "";
    if (key) {
      const same = (t: TaskMeta) => topCategory(t.category).toLowerCase() === key;
      const hit = live.find(same) ?? s.tasks.find(same);
      path = hit ? topCategory(hit.category) : (g?.label ?? key);
    }
    s.set({
      newOpen: true,
      nt: { ...emptyNewTask(path), place: { x: Math.round(at.x), y: Math.round(at.y), cat: key } },
      ntRecs: [],
      recTag: {},
      ntRefs: [],
    });
  };

  /** 겹침 순서 — 바뀐 것이 없으면(이미 맨 앞 등) 되돌리기 지점도 찍지 않는다. */
  const restackNodes = (sel: string[], op: StackOp) => {
    const d = docRef.current;
    if (!d || broken) return;
    const next = restack(d, sel, op);
    if (next === d) return;
    begin();
    update(next);
  };

  // -- 배치 애니메이션 ---------------------------------------------------------------
  /** 배치 연출(숨쉬기 · 들림 · 튐 · 유령 틀 · 선 빛) — `BoardCanvas` 가 그린다. */
  const [arrangeFx, setArrangeFx] = useState<ArrangeFx | null>(null);
  /** 카드가 날아가는 중 — 화면을 덮어 누르면 곧바로 끝자리로. */
  const [moving, setMoving] = useState(false);
  /** AI 가 배치를 검토하는 중 — 아래 알약 · 취소. */
  const [arranging, setArranging] = useState<{ n: number; abort: AbortController } | null>(null);
  const arrangingRef = useRef(arranging);
  arrangingRef.current = arranging;
  const motion = useRef<{ raf: number; finish: () => void } | null>(null);
  const fxTail = useRef(0);
  useEffect(
    () => () => {
      motion.current?.finish();
      cancelAnimationFrame(fxTail.current);
      arrangingRef.current?.abort.abort();
    },
    [],
  );

  // 검토하는 동안 Esc 로 끊는다.
  useEffect(() => {
    if (!arranging) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") arranging.abort.abort();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [arranging]);

  /** 카메라를 부드럽게 옮긴다(동작 줄이기면 곧바로). */
  const glideCam = (to: Camera, ms = 320): Promise<void> => {
    const from = camRef.current;
    cancelAnimationFrame(panAnim.current);
    if (reducedMotion()) {
      setCam(to);
      return Promise.resolve();
    }
    const t0 = performance.now();
    return new Promise((done) => {
      const step = (t: number) => {
        const k = Math.min(1, (t - t0) / ms);
        const e = 1 - Math.pow(1 - k, 3);
        setCam({
          zoom: from.zoom + (to.zoom - from.zoom) * e,
          panX: from.panX + (to.panX - from.panX) * e,
          panY: from.panY + (to.panY - from.panY) * e,
        });
        if (k < 1) panAnim.current = requestAnimationFrame(step);
        else done();
      };
      panAnim.current = requestAnimationFrame(step);
    });
  };

  /** 범위가 화면에 다 보이지 않으면 담도록 — 확대는 하지 않는다(지금 배율이 넉넉하면 가운데로만). */
  const reveal = (r: Rect | null): Promise<void> => {
    if (!r) return Promise.resolve();
    const { w, h } = vp();
    const c = camRef.current;
    const m = 24;
    const sx = r.x * c.zoom + c.panX;
    const sy = r.y * c.zoom + c.panY;
    if (sx >= m && sy >= m && sx + r.w * c.zoom <= w - m && sy + r.h * c.zoom <= h - m) return Promise.resolve();
    const fit = fitView(r, w, h);
    const to =
      fit.zoom >= c.zoom
        ? { zoom: c.zoom, panX: w / 2 - (r.x + r.w / 2) * c.zoom, panY: h / 2 - (r.y + r.h / 2) * c.zoom }
        : fit;
    return glideCam(to);
  };

  /**
   * 카드를 새 자리로 날려 보낸다 — 갈 자리의 유령 틀을 먼저 띄우고, 단위마다 조금씩 늦게 떠나 살짝 넘쳤다 내려앉는다.
   * 프레임은 화면에만 그리고(저장 · 되돌리기 없이) 다 내려앉으면 한 번 적용한다 — Ctrl+Z 한 번에 되돌린다. 날아가는 동안
   * 누르거나 키를 치면 곧바로 끝자리로. 동작 줄이기면 곧바로. 그 사이 보드가 바뀌었으면 적용하지 않고 `false`.
   */
  const animateTo = (next: CanvasDoc, ghosts: Ghost[], opts: MotionOptions = {}): Promise<boolean> => {
    motion.current?.finish();
    cancelAnimationFrame(fxTail.current);
    const from = docRef.current;
    if (!from) return Promise.resolve(false);
    const plan = motionPlan(from, next, opts);
    // 갈 자리를 먼저 보인다 — 무대 연출(AI 로 배치)은 영역의 새 크기까지 읽을 수 있게 조금 더.
    const lead = ghosts.length ? (opts.span ? 320 : 240) : 0;
    return new Promise((done) => {
      const m = { raf: 0, finish: () => {} };
      let over = false;
      const tail = (t0: number) => {
        // 내려앉은 뒤의 튐 · 선 빛 — 화면을 막지 않는다.
        const step = (t: number) => {
          const ms = t - t0;
          if (ms >= plan.total + GLOW_MS) {
            setArrangeFx(null);
            return;
          }
          setArrangeFx(fxAt(plan, ms, ghosts));
          fxTail.current = requestAnimationFrame(step);
        };
        fxTail.current = requestAnimationFrame(step);
      };
      m.finish = () => {
        if (over) return;
        over = true;
        cancelAnimationFrame(m.raf);
        window.removeEventListener("keydown", m.finish, true);
        if (motion.current === m) motion.current = null;
        setMoving(false);
        if (docRef.current !== from) {
          setArrangeFx(null);
          if (docRef.current) setDocState(docRef.current);
          done(false);
          return;
        }
        begin();
        update(next);
        done(true);
      };
      if (reducedMotion() || !plan.tweens.length) {
        setArrangeFx(null);
        m.finish();
        return;
      }
      motion.current = m;
      setMoving(true);
      window.addEventListener("keydown", m.finish, true);
      const t0 = performance.now();
      const step = (t: number) => {
        const ms = t - t0 - lead;
        if (ms >= plan.total) {
          m.finish();
          tail(t0 + lead);
          return;
        }
        setDocState(frameAt(plan, Math.max(0, ms)));
        setArrangeFx(ms < 0 ? { nodes: new Map(), ghosts, ghostsOut: false, glow: new Set() } : fxAt(plan, ms, ghosts));
        m.raf = requestAnimationFrame(step);
      };
      m.raf = requestAnimationFrame(step);
    });
  };

  /** 고른 범위와 갈 자리를 화면에 담고 날려 보낸다. */
  const flyTo = async (from: CanvasDoc, next: CanvasDoc, ghosts: Ghost[], ids: string[], opts: MotionOptions = {}): Promise<boolean> => {
    const moved = new Set(ids);
    const r = bounds([
      ...from.nodes.filter((n) => moved.has(n.id)),
      ...ghosts.map((g) => ({ x: g.x, y: g.y, width: g.w, height: g.h })),
    ]);
    await reveal(r);
    if (docRef.current !== from) return false;
    return animateTo(next, ghosts, opts);
  };

  const nothingToArrange = () =>
    s.toast("정돈할 것이 없습니다", "따로 놓을 것이 둘 이상이어야 합니다 — 영역에 든 것은 영역을 따라갑니다", TOAST.muted);

  /** [격자로 정돈] — 고른 것만. 고르지 않은 것은 그대로. 곧바로 계산해 날려 보낸다. */
  const arrange = async (sel: string[]) => {
    const d = docRef.current;
    if (!d || broken || arrangingRef.current) return;
    const next = arrangeGrid(d, sel);
    if (next === d) return nothingToArrange();
    const units = layoutUnits(d, sel);
    if (!(await flyTo(d, next, unitTargets(d, next, units), units.flatMap((u) => u.members)))) return;
    s.toast("고른 것을 격자로 정돈했습니다", "고르지 않은 것은 그대로 — Ctrl+Z 로 되돌립니다", TOAST.info, {
      action: { label: "되돌리기", run: undo },
    });
  };

  /**
   * [AI 로 배치] — AI 가 고른 것의 묶음 · 흐름 방향 · 순서를 고르고 앱이 좌표를 계산한다. 카드는 자기가 든 영역(카테고리 박스)
   * 안에 놓이고, 모자라면 영역을 넓히고 이웃을 밀어낸다. 선으로 이어진 것은 늘 한 묶음에 화살표 방향으로, 엇갈림이 가장 적게.
   * AI 연결이 없거나 답이 깨지면 규칙으로 놓고 알린다. 기다리는 동안 고른 카드와 상위 영역이 숨 쉬고, 아래 알약에서 끊는다.
   */
  const arrangeAI = async (ids: string[]) => {
    const d = docRef.current;
    if (!d || broken || arrangingRef.current) return;
    const input = arrangeInput(d, ids);
    if (!input) return nothingToArrange();
    motion.current?.finish();
    const abort = new AbortController();
    const members = input.units.flatMap((u) => u.members);
    const parents = input.scopes.flatMap((sc) => (sc.parent ? [sc.parent] : []));
    setArranging({ n: input.units.length, abort });
    setArrangeFx({
      nodes: new Map([...members, ...parents].map((id) => [id, "think" as const])),
      ghosts: [],
      ghostsOut: false,
      glow: new Set(),
    });
    let r: Awaited<ReturnType<typeof arrangeRound>> = null;
    try {
      r = await arrangeRound(
        { route: routeRun(useAi.getState(), "board.arrange"), doc: d, ...input, tasks: tasksByIdRef.current },
        { signal: abort.signal },
      );
    } finally {
      setArranging(null);
      setArrangeFx(null);
    }
    if (!r) {
      s.toast("배치를 그만뒀습니다", "보드는 그대로입니다", TOAST.muted);
      return;
    }
    // 검토하는 사이 보드가 바뀌었으면 지금 보드에 같은 계획을 맞춰 쓴다(사라진 것은 빼고, 새로 이어진 것은 합친다).
    const cur = docRef.current;
    const again = cur && !broken ? arrangeInput(cur, ids) : null;
    if (!cur || !again) return nothingToArrange();
    const plan = cur === d ? r.plan : fixPlan(r.plan, again.units.map((u) => u.id), again.comps, again.scopeOf);
    const out = applyPlan(cur, again, plan);
    if (!out.moved.length && !out.pushed.length && !out.boxes.length) {
      s.toast("이미 그 구성으로 놓여 있습니다", plan.reason || "옮길 것이 없습니다", TOAST.muted);
      return;
    }
    const ghosts: Ghost[] = [
      ...out.boxes.map((b) => ({ ...b.to, box: true })),
      ...again.units.filter((u) => out.moved.includes(u.id)).flatMap((u) => (out.targets.has(u.id) ? [out.targets.get(u.id)!] : [])),
    ];
    const touched = [...out.moved, ...out.pushed, ...out.boxes.map((b) => b.id)];
    if (!(await flyTo(cur, out.doc, ghosts, touched, { span: ARRANGE_SPAN, fly: new Set(out.fly) }))) return;
    const summary = arrangeSummary(out);
    const undoAction = { action: { label: "되돌리기", run: undo } };
    if (r.ai)
      s.toast("AI 로 배치했습니다", `${plan.reason || "의미별로 묶고 선의 흐름을 살렸습니다"}${summary} — Ctrl+Z 로 되돌립니다`, TOAST.violet, undoAction);
    else s.toast("규칙으로 배치했습니다", `${r.fallback} — 선으로 이어진 것은 흐름대로${summary}`, TOAST.info, undoAction);
  };

  /** 여럿 지우기 — 업무 카드는 빼고(완료하면 빠진다), 서브업무 카드는 보드에서만 숨긴다. */
  const removeMany = (sel: string[]) => {
    const doomed = sel.filter((id) => !isTaskNode({ id }));
    if (doomed.length < sel.length)
      s.toast("업무 카드는 지우지 않습니다", "업무를 완료하면 보드와 목록에서 함께 빠집니다", TOAST.muted);
    if (!dropNodes(doomed)) return;
    const subs = doomed.filter((id) => isSubNode({ id })).length;
    if (subs) subsHidden(subs);
  };

  /** 인라인 템플릿 카드를 놓는다 — 카테고리 영역 안이면 그 열에 들어가 함께 움직인다. 칸은 비고 기록 전. */
  const addInline = (at: { x: number; y: number }, tplId: string) => {
    const d = docRef.current;
    const tpl = tplById.get(tplId);
    if (!d || !tpl || broken) return;
    const card = inlineNode(tpl, at);
    begin();
    update(dropCard(d, card, at));
    setSel([card.id]);
    flash([card.id]);
  };

  const openDetail = (id: string, register = false) => {
    const n = docRef.current?.nodes.find((x) => x.id === id);
    const d = n && inlineOf(n);
    if (!d || broken) return;
    if (!tplById.has(d.tpl)) {
      s.toast("템플릿이 지워져 상세 입력을 할 수 없습니다", "카드는 보드에서 지울 수 있습니다 — 남긴 기록은 그대로입니다", TOAST.muted);
      return;
    }
    window.clearTimeout(tipTimer.current);
    setTip(null);
    setMenu(null);
    setDetail({ id, register });
  };

  /**
   * 카드의 값을 문서 · 되돌리기 · 다시 하기의 모든 판에 고쳐 넣는다(되돌리기 지점은 찍지 않는다). 카드는 오늘의 한일
   * 기록을 비추는 것이라, Ctrl+Z 가 카드와 기록의 연결을 끊으면 다음 저장이 같은 일을 두 번 남긴다.
   */
  const patchEverywhere = (id: string, f: (n: CanvasNode) => CanvasNode) => {
    const fix = (d: CanvasDoc): CanvasDoc =>
      d.nodes.some((n) => n.id === id) ? { ...d, nodes: d.nodes.map((n) => (n.id === id ? f(n) : n)) } : d;
    undoStack.current = undoStack.current.map(fix);
    redoStack.current = redoStack.current.map(fix);
    const cur = docRef.current;
    if (cur) update(fix(cur));
  };

  /**
   * 상세 입력 저장 — 카드에 적는다. 오늘 등록한 카드면 오늘의 같은 줄도 고치고, `log` 면(그리고 오늘 줄이 없으면) 오늘
   * 날짜로 새로 남긴다. 지난 날의 줄은 건드리지 않는다.
   */
  const saveInline = async (id: string, vals: Record<string, string>, note: string, log: boolean, work: WorkDraft): Promise<boolean> => {
    const node = docRef.current?.nodes.find((n) => n.id === id);
    const data = node && inlineOf(node);
    const tpl = data && useInline.getState().templates.find((t) => t.id === data.tpl);
    if (!data || !tpl || broken) return false;
    const inl = useInline.getState();
    const r = regInfo.get(id);
    let row: DayEntry | null = null;
    if (r?.kind === "today") {
      const res = await inl.edit(r.entry, tpl.id, vals, note);
      if (res === null) return false;
      if (res !== "gone") row = await applyWork(res, work);
      else if (!log) s.toast("오늘의 기록이 지워져 있었습니다", "카드에만 적었습니다 — 우클릭으로 다시 등록합니다", TOAST.warn);
    }
    if (!row && log) {
      row = await inl.record(tpl.id, vals, { body: note, work });
      if (!row) return false;
    }
    const done = row;
    patchEverywhere(id, (n) => {
      const next = withInline(n, { ...data, tpl: tpl.id, vals, note }, tpl);
      return done ? withLog(next, { day: done.day, entry: done.id }) : next;
    });
    return true;
  };

  /** 카드에 오늘의 한일 링크를 단다 — 되돌리기 판 전체에(되돌리기가 링크를 끊으면 다시 등록이 두 줄이 된다). */
  const linkLog = (id: string, row: DayEntry) => patchEverywhere(id, (n) => withLog(n, { day: row.day, entry: row.id }));

  /** 줄에 카테고리 · 수행시간을 적는다. 못 적어도 등록은 그대로다 — `setWork` 가 알리고, 나중에 다시 정한다. */
  const applyWork = async (row: DayEntry, draft: WorkDraft): Promise<DayEntry> => {
    const w = useWorklog.getState();
    const next = workOf(draft, w.categories, row.work);
    const same = (next?.categoryId ?? null) === (row.work?.categoryId ?? null) && (next?.minutes ?? null) === (row.work?.minutes ?? null);
    return same ? row : ((await w.setWork(row.id, next)) ?? row);
  };

  const registered = (title: string, row: DayEntry) =>
    s.toast("오늘의 한일에 등록했습니다", `${title} · ${workLabel(row.work, useWorklog.getState().categories)}`, TOAST.ok, {
      action: { label: "되돌리기", run: () => useStore.getState().dropEntry(row.id) },
    });

  /**
   * [오늘의 한일로 등록] — 업무 · 서브업무는 그 업무 폴더에 이어진 줄(서브업무는 `업무 › 서브` 줄 따로), 메모 · 체크리스트는
   * 자유 줄(첫 줄 · 제목이 제목, 나머지가 내용), 인라인 카드는 인라인 기록(빈 칸이 있으면 상세 입력을 등록으로 연다).
   * 메모 · 체크리스트 · 인라인 카드는 그 줄을 링크로 든다.
   *
   * 어느 카드든 팝업에서 카테고리 · 수행시간을 정한 뒤에(또는 미룬 뒤에) 남긴다 — [취소] 면 아무것도 남지 않는다.
   * 업무는 업무 카테고리의 매핑, 인라인 카드는 템플릿의 기본값을 먼저 골라 둔다.
   */
  const regToday = async (id: string, force = false) => {
    const n = docRef.current?.nodes.find((x) => x.id === id);
    const kind = n && loggable(n);
    if (!n || !kind) return;
    const st = useStore.getState();
    // 기본값은 카테고리를 읽은 뒤에야 고를 수 있다. 못 읽어도 등록은 된다.
    await useWorklog.getState().load();
    const cats = useWorklog.getState().categories;
    if (kind === "task" || kind === "sub") {
      const sub = kind === "sub" ? parseSubId(id) : null;
      const t = tasksById.get(sub ? `${TASK_PREFIX}${sub.taskId}` : id);
      if (!t) return;
      const title = sub ? subLineTitle(t.title, subTitle(sub.rel)) : t.title;
      setRegAsk({
        title,
        initial: { categoryId: mappedCategory(t.category, cats)?.id ?? null, minutes: null },
        save: async (work) => {
          const row = await useStore.getState().registerToday(t.folder, title, sub?.rel ?? null);
          if (row) registered(title, await applyWork(row, work));
          return !!row;
        },
      });
      return;
    }
    if (kind === "inline") {
      const data = inlineOf(n);
      const tpl = data && tplById.get(data.tpl);
      if (!data || !tpl) return;
      const full = parsePattern(tpl.pattern).fields.every((f) => (data.vals[f.name] ?? "").trim());
      if (!full) {
        openDetail(id, true);
        return;
      }
      setRegAsk({
        title: render(tpl.pattern, data.vals),
        body: data.note,
        initial: templateDraft(tpl, cats),
        save: async (work) => {
          const row = await useInline.getState().record(tpl.id, data.vals, { body: data.note, work });
          if (row) linkLog(id, row);
          return !!row;
        },
      });
      return;
    }
    const chk = kind === "check" ? checkOf(n) : null;
    const line = chk ? checkLine(chk) : memoLine(n.text);
    if (!line.title) return;
    const dup =
      kind === "memo" &&
      st.dayLog.day === today() &&
      st.dayLog.entries.some((e) => !e.folder && !e.tplId && e.title.trim() === line.title);
    if (dup && !force) {
      st.toast("같은 제목이 이미 오늘의 한일에 있습니다", line.title, TOAST.muted, {
        action: { label: "그래도 등록", run: () => void regToday(id, true) },
      });
      return;
    }
    setRegAsk({
      title: line.title,
      body: line.body,
      initial: NO_WORK,
      save: async (work) => {
        const row = await useStore.getState().recordTodayLine(line.title, line.body);
        if (!row) return false;
        linkLog(id, row);
        registered(line.title, await applyWork(row, work));
        return true;
      },
    });
  };

  /** [카테고리 · 수행시간…] — 오늘 등록한 줄의 것을 고친다. 등록할 때 미룬 줄 · 업무를 손대 저절로 쌓인 줄이 여기로 온다. */
  const workToday = (id: string) => {
    const r = regInfo.get(id);
    const row = r?.kind === "today" ? useStore.getState().dayLog.entries.find((e) => e.id === r.entry) : undefined;
    if (!row) return;
    const n = docRef.current?.nodes.find((x) => x.id === id);
    const sub = n && loggable(n) === "sub" ? parseSubId(id) : null;
    const t = tasksById.get(sub ? `${TASK_PREFIX}${sub.taskId}` : id);
    const cats = useWorklog.getState().categories;
    setRegAsk({
      title: row.title,
      // 아직 아무것도 정하지 않은 업무 줄이면 등록할 때와 같은 기본값에서 시작한다.
      initial: row.work ? draftOf(row.work) : { categoryId: t ? (mappedCategory(t.category, cats)?.id ?? null) : null, minutes: null },
      prev: row.work,
      edit: true,
      save: async (work) => {
        const next = workOf(work, useWorklog.getState().categories, row.work);
        return !!(await useWorklog.getState().setWork(row.id, next));
      },
    });
  };

  /** [오늘의 한일에서 제거] — 오늘 줄만(6초 되돌리기). 지난 날의 줄은 지우지 않는다. 카드의 링크는 남긴다. */
  const unregToday = (id: string) => {
    const r = regInfo.get(id);
    if (r?.kind === "today") useStore.getState().dropEntry(r.entry, { undo: true });
  };

  /** 노드 하나를 고친다(되돌리기 지점 하나). 바뀐 것이 없으면 아무것도 하지 않는다. */
  const patchNodes = (ids: string[], f: (n: CanvasNode) => CanvasNode) => {
    const d = docRef.current;
    if (!d || broken) return;
    const set = new Set(ids);
    let changed = false;
    const nodes = d.nodes.map((n) => {
      if (!set.has(n.id)) return n;
      const next = f(n);
      if (JSON.stringify(next) !== JSON.stringify(n)) changed = true;
      return next;
    });
    if (!changed) return;
    begin();
    update({ ...d, nodes });
  };

  const setDue = (id: string, due: string | null) => patchNodes([id], (n) => withDue(n, due));

  /** 완료 표시(사선) — 표시할 수 있는 카드에만. 되돌리기 한 번으로 묶인다. 업무의 진행 상태는 건드리지 않는다. */
  const setDone = (ids: string[], on: boolean) =>
    patchNodes(
      ids.filter((id) => {
        const n = docRef.current?.nodes.find((x) => x.id === id);
        return !!n && markable(n);
      }),
      (n) => withDone(n, on),
    );

  /** 메모 글자 — 고른 것 중 메모에만. */
  const setTextStyle = (ids: string[], patch: Partial<TextStyle>) =>
    patchNodes(
      ids.filter((id) => {
        const n = docRef.current?.nodes.find((x) => x.id === id);
        return !!n && isMemo(n);
      }),
      (n) => withTextStyle(n, patch),
    );

  /** 그림 카드의 주소 — Vault 전체가 asset 스코프다. Tauri 밖(브라우저 미리보기)에서는 그리지 못한다. */
  const imageSrc = useCallback(
    (file: string) => {
      try {
        return convertFileSrc(joinPath(vault, file));
      } catch {
        return "";
      }
    },
    [vault],
  );

  /** [원래 비율로] — 그림의 원래 비율로 높이를 맞춘다(넓이는 그대로). */
  const imageNatural = (id: string) => {
    const n = docRef.current?.nodes.find((x) => x.id === id);
    if (!n?.file || broken) return;
    const file = n.file;
    const im = new Image();
    im.onload = () => {
      if (!im.naturalWidth || !im.naturalHeight) return;
      patchNodes([id], (cur) => ({ ...cur, height: Math.max(24, Math.round((cur.width * im.naturalHeight) / im.naturalWidth)) }));
    };
    im.onerror = () => s.toast("그림을 읽지 못했습니다", file, TOAST.warn);
    im.src = imageSrc(file);
  };

  /** 클립보드의 그림 — `업무 보드 이미지/` 에 저장하고 그 자리에 놓는다(긴 변 480 까지 줄여서). */
  const onPasteImage = async (img: ClipImage, at: { x: number; y: number }) => {
    if (broken) {
      s.toast("보드 파일이 깨져 있어 그림을 붙이지 않습니다", broken, TOAST.warn);
      return;
    }
    try {
      const bytes = new Uint8Array(await img.file.arrayBuffer());
      const file = await api.saveBoardImage(vault, img.ext, bytes);
      const size = await naturalSize(img.file);
      const n = imageNode(file, at, imageSize(size.w, size.h));
      const d = docRef.current;
      if (!d) return;
      begin();
      update({ ...d, nodes: [...d.nodes, n] });
      setSel([n.id]);
      flash([n.id]);
    } catch (e) {
      s.fail(e, "그림을 붙이지 못했습니다");
    }
  };

  // -- 지금 하는 업무(`cfNow`) ------------------------------------------------------------
  const [nowOpen, setNowOpen] = useNowOpen();
  const panAnim = useRef(0);
  useEffect(() => () => cancelAnimationFrame(panAnim.current), []);

  /**
   * 카드가 화면 가운데에 오도록 카메라를 옮긴다(줌은 그대로). 짧게 미끄러지고, 동작 줄이기면 곧바로. 이미 화면 안에 넉넉히
   * 들어와 있으면 `ifHidden` 일 때 옮기지 않는다. 다 옮긴 뒤에 돌아온다.
   */
  const panTo = (id: string, opts?: { ifHidden?: boolean }): Promise<void> => {
    const n = docRef.current?.nodes.find((x) => x.id === id);
    if (!n) return Promise.resolve();
    const { w, h } = vp();
    const from = camRef.current;
    const sx = n.x * from.zoom + from.panX;
    const sy = n.y * from.zoom + from.panY;
    const m = 24;
    const inside = sx >= m && sy >= m && sx + n.width * from.zoom <= w - m && sy + n.height * from.zoom <= h - m;
    if (opts?.ifHidden && inside) return Promise.resolve();
    const to: Camera = { zoom: from.zoom, panX: w / 2 - (n.x + n.width / 2) * from.zoom, panY: h / 2 - (n.y + n.height / 2) * from.zoom };
    cancelAnimationFrame(panAnim.current);
    if (reducedMotion() || (Math.abs(to.panX - from.panX) < 2 && Math.abs(to.panY - from.panY) < 2)) {
      setCam(to);
      return Promise.resolve();
    }
    const ms = 300;
    const t0 = performance.now();
    return new Promise((done) => {
      const step = (t: number) => {
        const k = Math.min(1, (t - t0) / ms);
        // 끝에서 느려지는 곡선(EASE_OUT 과 비슷한 3차).
        const e = 1 - Math.pow(1 - k, 3);
        setCam({ zoom: from.zoom, panX: from.panX + (to.panX - from.panX) * e, panY: from.panY + (to.panY - from.panY) * e });
        if (k < 1) panAnim.current = requestAnimationFrame(step);
        else done();
      };
      panAnim.current = requestAnimationFrame(step);
    });
  };

  /** 지금 하는 업무에 넣거나 뺀다(되돌리기 한 번). 가득 찼으면 알리고 그대로. */
  const setNow = (id: string, on: boolean) => {
    const d = docRef.current;
    if (!d || broken) return false;
    const r = toggleNow(d, id, on);
    if (r.full) {
      s.toast(`지금 하는 업무는 ${NOW_MAX}개까지입니다`, "왼쪽 패널에서 하나를 빼고 넣으세요", TOAST.muted);
      if (!nowOpen) setNowOpen(true);
      return false;
    }
    if (r.doc === d) return false;
    begin();
    update(r.doc);
    if (on) {
      if (!nowOpen) setNowOpen(true);
      flash([id]);
    }
    return true;
  };

  /** 패널의 행 — 그 카드를 고르고 화면 가운데로. */
  const pickNow = (id: string) => {
    setSel([id]);
    void panTo(id);
    boxRef.current?.focus({ preventScroll: true });
  };

  // -- 숨기기 ----------------------------------------------------------------------
  const hideTaskNow = (t: TaskMeta) => {
    const d = docRef.current;
    if (!d || broken) return;
    const next = hideTask(d, t.id, t.title, nowStamp());
    if (next === d) return;
    begin();
    update(next);
    setSelState([]);
    s.toast("업무를 보드에서 숨겼습니다", `${t.title} — 머리띠의 [숨김] 에서 다시 가져옵니다`, TOAST.info, {
      action: { label: "되돌리기", run: undo },
    });
  };

  const hideCategoryNow = (groupId: string) => {
    const d = docRef.current;
    const g = d?.nodes.find((n) => n.id === groupId);
    const key = g ? catKeyOf(g) : null;
    if (!d || !g || key === null || broken) return;
    const name = key ? (g.label ?? key) : catLabel(null);
    const next = hideCategory(d, key, name, live, nowStamp());
    if (next === d) return;
    begin();
    update(next);
    setSelState([]);
    s.toast("카테고리를 보드에서 숨겼습니다", `${name} — 머리띠의 [숨김] 에서 다시 가져옵니다`, TOAST.info, {
      action: { label: "되돌리기", run: undo },
    });
  };

  /** 숨긴 것을 보드로 — 하나 또는 전부. 가져온 것은 한 번 빛난다. */
  const unhideNow = (items: { kind: HiddenKind; key: string }[]) => {
    const d = docRef.current;
    if (!d || broken || !items.length) return;
    const back = new Set(
      hiddenOf(d)
        .filter((h) => items.some((x) => x.kind === h.kind && x.key === h.key))
        .flatMap((h) => h.nodes.map((n) => n.id)),
    );
    let next = d;
    for (const x of items) next = unhide(next, x.kind, x.key);
    if (next === d) return;
    begin();
    update(next);
    flash([...back].filter((id) => next.nodes.some((n) => n.id === id)));
  };

  /**
   * [카테고리] 패널의 가져오기 — 영역을 만들고 그 카테고리 카드를 모은다(`pullCategory`). `client` 는 끌어 놓은 화면
   * 좌표(캔버스 밖이면 놓지 않는다). 숨긴 카테고리는 숨길 때의 자리로 되돌린다. 끌어 놓지 않았으면 새 영역이 보이게
   * 화면을 옮긴다.
   */
  const pullNow = (row: AbsentCategory, client?: { x: number; y: number }) => {
    const d = docRef.current;
    if (!d || broken) return;
    if (row.hidden) {
      unhideNow([{ kind: "cat", key: row.key }]);
      return;
    }
    const name = row.label || "미분류";
    let at: { x: number; y: number } | undefined;
    if (client) {
      const r = boxRef.current?.getBoundingClientRect();
      const inside = r && client.x >= r.left && client.x <= r.right && client.y >= r.top && client.y <= r.bottom;
      if (!r || !inside) {
        s.toast("캔버스 위에 놓으세요", `‘${name}’ 영역은 놓은 자리에 생깁니다 — [가져오기] 는 내용 오른쪽에 둡니다`, TOAST.muted);
        return;
      }
      at = { x: (client.x - r.left - cam.panX) / cam.zoom, y: (client.y - r.top - cam.panY) / cam.zoom };
    }
    const out = pullCategory(d, row.key, row.label, live, at);
    if (out.doc === d) return;
    begin();
    update(out.doc);
    flash([out.groupId, ...out.moved]);
    if (!at) {
      const g = out.doc.nodes.find((n) => n.id === out.groupId);
      if (g) {
        const { w, h } = vp();
        const sx = g.x * cam.zoom + cam.panX;
        const sy = g.y * cam.zoom + cam.panY;
        const off = sx < 0 || sy < 0 || sx + g.width * cam.zoom > w || sy + 40 > h;
        if (off) setCam({ ...cam, panX: w / 2 - (g.x + g.width / 2) * cam.zoom, panY: 48 - g.y * cam.zoom });
      }
    }
    const cards = out.moved.filter((id) => isTaskNode({ id })).length;
    s.toast(
      `‘${name}’ 카테고리를 보드로 가져왔습니다`,
      cards ? `업무 카드 ${cards}장을 영역에 모았습니다` : "빈 영역입니다 — 영역 안을 우클릭해 새 업무를 만들 수 있습니다",
      TOAST.info,
      { action: { label: "되돌리기", run: undo } },
    );
  };

  // -- 요청 분석(`ReviewModal`, 앱 수준) 에 빌려주는 손 — 결과를 메모 · 서브업무 · 기존 업무 · 새 업무로 ------------------
  /** 지금 화면 가운데의 캔버스 좌표. */
  const viewCenter = () => {
    const { w, h } = vp();
    const c = camRef.current;
    return { x: (w / 2 - c.panX) / c.zoom, y: (h / 2 - c.panY) / c.zoom };
  };
  /** 분석 결과 메모 — 화면 가운데에, 길이에 맞춘 크기로. 되돌릴 수 있다. 빛내기는 잔상이 내려앉을 때(`land`). */
  const addReviewMemo = (text: string, limit: number): string | null => {
    const d = docRef.current;
    if (!d || broken) return null;
    const width = limit <= 150 ? 260 : limit <= 300 ? 300 : 380;
    // 한 줄에 들어가는 글자 수를 어림해(보통 글자 12.5px) 줄 수로 높이를 잡는다 — 넘치면 사용자가 늘린다.
    const perLine = Math.max(8, Math.floor((width - 22) / 12.5));
    const lines = text.split("\n").reduce((n, l) => n + Math.max(1, Math.ceil([...l].length / perLine)), 0);
    const height = Math.min(640, Math.max(NOTE_H, 22 + lines * 20));
    const c = viewCenter();
    const node: CanvasNode = {
      id: newId(),
      type: "text",
      text,
      x: Math.round(c.x - width / 2),
      y: Math.round(c.y - height / 2),
      width,
      height,
    };
    begin();
    update({ ...d, nodes: [...d.nodes, node] });
    s.toast("분석 결과를 메모로 붙였습니다", "화면 가운데 — Ctrl+Z 로 되돌립니다", TOAST.violet, { action: { label: "되돌리기", run: undo } });
    return node.id;
  };
  /** 분석 결과 서브업무 — 업무 폴더에 노트(그림 · 원본 메일 포함)를 만들고 보드에 카드로 놓는다. 카드 id. */
  const addReviewSub = async (t: TaskMeta, attach: NewTaskAttach): Promise<string | null> => {
    try {
      const made = await writeAttach(t.folder, attach);
      if (useStore.getState().activeFolder === t.folder) await useStore.getState().refreshFiles({ quiet: true });
      showSub(t, made, true);
      s.toast("서브업무로 등록했습니다", `${t.title} · ${made}`, TOAST.violet, {
        action: { label: "열기", run: () => void openSub(subNodeId(t, made)) },
      });
      return subNodeId(t, made);
    } catch (e) {
      s.fail(e, "서브업무를 만들지 못했습니다");
      return null;
    }
  };
  /**
   * 분석 결과를 기존 업무에 넣었다 — 서브업무 카드 미리보기를 다시 읽히고(`infoTick`) 알린다. [열기] 는 그 업무와 처음 쓴
   * 파일을 연다. 내려앉을 카드(업무 · 그 서브) id 들.
   */
  const reviewPlaced = (t: TaskMeta, paths: string[]): string[] => {
    setInfoTick((n) => n + 1);
    const ids = [taskNodeId(t), ...paths.map((p) => subNodeId(t, p))];
    s.toast("기존 업무에 넣었습니다", `${t.title} · ${paths.join(", ")}`, TOAST.violet, {
      action: {
        label: "열기",
        run: () => {
          void saveRef.current();
          void (async () => {
            await useStore.getState().selectTask(t.folder);
            const st = useStore.getState();
            if (st.activeFolder === t.folder && paths[0]) await st.defaultOpen(paths[0], false);
          })();
        },
      },
    });
    return ids.filter((id) => docRef.current?.nodes.some((n) => n.id === id));
  };
  const nodeEl = (id: string) => boxRef.current?.querySelector<HTMLElement>(`[data-node="${CSS.escape(id)}"]`) ?? null;
  const bridge: ReviewBoardBridge = {
    selectedTaskId: () => selLive.map((id) => tasksById.get(id)?.id).find((x): x is string => !!x) ?? null,
    addMemo: addReviewMemo,
    addSub: addReviewSub,
    onPlaced: reviewPlaced,
    // 그 카테고리 영역이 보드에 있으면 영역에 들어가고(`syncTasks`), 없으면 화면 가운데에 놓는다.
    placeFor: (category) => {
      const key = topCategory(category).toLowerCase();
      const hasArea = !!docRef.current?.nodes.some((n) => catKeyOf(n) === key);
      const c = viewCenter();
      return hasArea ? undefined : { x: Math.round(c.x), y: Math.round(c.y), cat: null };
    },
    awaitNode: async (id, ms = 3000) => {
      const t0 = performance.now();
      while (!nodeEl(id)) {
        if (performance.now() - t0 > ms) return false;
        await new Promise((r) => setTimeout(r, 50));
      }
      return true;
    },
    reveal: async (id) => {
      await panTo(id, { ifHidden: true });
      // 카메라가 바뀐 그림이 DOM 에 올라온 뒤에 잰다.
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
      return nodeEl(id)?.getBoundingClientRect() ?? null;
    },
    land: (ids) => {
      const on = ids.filter((id) => docRef.current?.nodes.some((n) => n.id === id));
      if (!on.length) return;
      setSel([on[0]!]);
      flash(on);
    },
    canvasRect: () => boxRef.current?.getBoundingClientRect() ?? null,
  };
  useEffect(() => {
    reviewBoard.current = bridge;
  });
  useEffect(
    () => () => {
      reviewBoard.current = null;
    },
    [],
  );
  /** 위키 학습 큐 — 도는 동안 머리띠에 칩(요청 분석의 [위키로 등록] 이 그리로 날아간다). */
  const learnProgress = useLearn((x) => x.progress);
  const learnPaused = useLearn((x) => x.paused);

  const onMenu = (target: MenuTarget, client: { x: number; y: number }, at: { x: number; y: number }) => {
    setPop(null);
    window.clearTimeout(tipTimer.current);
    setTip(null);
    setMenu({ target, x: client.x, y: client.y, at, cam });
  };

  const act: BoardMenuActions = {
    openTask,
    setHighlight: (t, on) => void s.setHighlight(t.folder, on),
    // 보드에서 바꾼 상태는 오늘의 한일에 남기지 않는다 — 등록은 우클릭으로.
    setStatus: (t, k) => void s.setStatusOf(t.folder, k, { log: false }),
    changeCategory: (t, at) => popAt("category", t, new DOMRect(at.x, at.y, 0, 0)),
    createSub,
    showSub,
    openSub: (id) => void openSub(id),
    hideSub: (id) => {
      if (dropNodes([id])) subsHidden(1);
    },
    edit: (id) => handle.current?.edit(id),
    removeNode: (id) => void dropNodes([id]),
    editEdge: (id) => handle.current?.editEdge(id),
    cycleEnds: (id) => cycleEnds(id),
    flipEdge,
    removeEdge,
    newTask,
    addNote: (at) => handle.current?.addNoteAt(at),
    addArea: (at) => handle.current?.addAreaAt(at),
    fitAll,
    restack: restackNodes,
    arrange: (ids) => void arrange(ids),
    arrangeAI: (ids) => void arrangeAI(ids),
    addInline,
    openInlineTemplates: () => {
      useInline.getState().setTab("inline");
      s.setScreen("templates");
    },
    inlineDetail: (id) => openDetail(id),
    regToday: (id) => void regToday(id),
    unregToday,
    workToday,
    setDue,
    setDone,
    setTextStyle,
    addCheck: (at, mode) => handle.current?.addCheckAt(at, mode),
    hideTask: hideTaskNow,
    hideCategory: hideCategoryNow,
    imageNatural,
    setInkWidth,
    paintNodes: (sel, c) => tintNodes(sel, null, c),
    removeMany,
    clearSel: () => setSel([]),
    setNow: (id, on) => void setNow(id, on),
  };

  const popAt = (kind: Pop["kind"], t: TaskMeta, at: DOMRect) => {
    // 화면 밖으로 나가지 않게 — 오른쪽 끝 카드의 팝오버는 왼쪽으로, 아래 끝이면 위로 붙인다.
    const w = kind === "category" ? 300 : 250;
    const h = kind === "category" ? 300 : 170;
    const x = Math.max(8, Math.min(at.left, window.innerWidth - w - 8));
    const y = at.bottom + 4 + h > window.innerHeight - 8 ? Math.max(8, at.top - 4 - h) : at.bottom + 4;
    setPop({ kind, t, x, y });
    if (kind === "category") setCatText(t.category ?? "");
  };

  if (!doc) return <div style={{ flex: 1, background: "#fbfaf7" }} />;

  const menuNow = menu && targetAlive(menu.target, doc, tasksById) ? menu : null;

  const one = selLive.length === 1 ? doc.nodes.find((n) => n.id === selLive[0]) : undefined;
  const selInks = doc.nodes.filter((n) => isInk(n) && selLive.includes(n.id));
  const showInk = tool === "pen" || selInks.length > 0;
  const inkNow = selInks.length && selInks.every((n) => inkWidthOf(n) === inkWidthOf(selInks[0])) ? inkWidthOf(selInks[0]) : selInks.length ? -1 : inkWidth;
  const detailNode = detail ? doc.nodes.find((n) => n.id === detail.id) : undefined;
  const detailData = detailNode ? inlineOf(detailNode) : null;
  const detailTpl = detailData ? tplById.get(detailData.tpl) : undefined;
  const tipNode = tip && !menuNow && !detail && !regAsk ? doc.nodes.find((n) => n.id === tip.id) : undefined;
  const tipData = tipNode ? inlineOf(tipNode) : null;
  const selMemos = doc.nodes.filter((n) => selLive.includes(n.id) && isMemo(n));
  const showText = selMemos.length > 0 && selMemos.length === selLive.length;
  const textNow: TextStyle | null = showText ? textStyleOf(selMemos[0]) : null;
  const sameSize = showText && selMemos.every((n) => textStyleOf(n).size === textNow!.size);
  const sameColor = showText && selMemos.every((n) => textStyleOf(n).color === textNow!.color);
  const sameBold = showText && selMemos.every((n) => textStyleOf(n).bold === textNow!.bold);
  const hiddenList = visibleHidden(hiddenOf(doc), s.tasks, live);
  const absent = absentCategories(doc, s.tasks, live);
  const absentLive = absent.filter((r) => r.run + r.hold > 0 || r.hidden).length;
  const curColor = edgeLive
    ? doc.edges.find((e) => e.id === edgeLive)?.color
    : one
      ? one.color
      : color;
  const nowIds = nowOf(doc);
  const nowMap = new Map(nowIds.map((id, i) => [id, i + 1]));
  const nowItems: NowItem[] = nowIds.flatMap((id): NowItem[] => {
    const sub = parseSubId(id);
    const t = tasksById.get(sub ? `${TASK_PREFIX}${sub.taskId}` : id);
    return t ? [{ id, task: t, sub: sub ? subTitle(sub.rel) : undefined }] : [];
  });
  const onBoardIds = new Set(doc.nodes.map((n) => n.id));
  const nowCandidates = liveShown.filter(
    (t) => normalizeStatus(t.status) === "in-progress" && onBoardIds.has(taskNodeId(t)) && !nowMap.has(taskNodeId(t)),
  );

  return (
    <div
      // 보드 안에서는 브라우저 메뉴를 띄우지 않는다 — 캔버스가 제 메뉴를 연다. 글 칸은 잘라내기 · 붙여넣기를 위해 그대로.
      onContextMenu={(e) => {
        if (!(e.target instanceof Element && e.target.closest("input, textarea"))) e.preventDefault();
      }}
      style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", background: "#fff" }}
    >
      {/* 머리띠 ---------------------------------------------------------------- */}
      <div
        style={{
          flex: "0 0 auto",
          display: "flex",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 8,
          padding: "7px 12px",
          borderBottom: "1px solid #e6e2da",
          background: "#faf9f6",
        }}
      >
        <Bar onClick={back} title="보드를 열기 전 화면으로">
          ‹ 돌아가기
        </Bar>
        <div style={{ fontSize: 14, fontWeight: 600, color: "#23211e", marginLeft: 2 }}>업무 보드</div>
        <div style={{ fontSize: 12, color: "#6a665e", whiteSpace: "nowrap" }}>
          <span style={{ color: statusOf("in-progress").fg }}>진행 {counts.run}</span>
          {" · "}
          <span style={{ color: statusOf("on-hold").fg }}>보류 {counts.hold}</span>
        </div>
        <Sep />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="업무 찾기"
          title="안 맞는 카드는 흐리게 — 자리는 그대로"
          aria-label="업무 찾기"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              setQuery("");
            }
          }}
          style={{
            width: 170,
            height: 26,
            border: "1px solid #ddd8cf",
            borderRadius: 5,
            padding: "0 8px",
            fontSize: 12,
            outline: "none",
            background: "#fff",
          }}
          focusStyle={{ borderColor: "#3a6fd8", boxShadow: "0 0 0 3px rgba(58,111,216,.12)" }}
        />
        <Seg
          items={[
            ["all", "전체"],
            ["in-progress", "진행 중"],
            ["on-hold", "보류"],
          ]}
          value={filter}
          onChange={(v) => setFilter(v as StatusFilter)}
          label="상태로 거르기 — 자리는 그대로 두고 흐리게"
        />
        <Sep />
        <Seg
          items={TOOLS.map((t) => [t.key, t.label])}
          titles={Object.fromEntries(TOOLS.map((t) => [t.key, t.hint]))}
          value={tool}
          onChange={(v) => {
            // 켠 도구를 다시 누르면 끈다(선택으로).
            setTool(v === tool && v !== "select" ? "select" : (v as Tool));
            boxRef.current?.focus({ preventScroll: true });
          }}
          label="도구"
        />
        {showInk && (
          <Seg
            items={INK_WIDTHS.map((w) => [String(w), INK_NAMES[w] ?? `${w}px`])}
            titles={Object.fromEntries(
              INK_WIDTHS.map((w) => [String(w), `자유선 굵기 ${w}px — ${selInks.length ? "고른 자유선에 칠하고, " : ""}새로 긋는 획의 굵기`]),
            )}
            value={String(inkNow)}
            onChange={(v) => setInkWidth(selInks.map((n) => n.id), Number(v))}
            label="자유선 굵기"
          />
        )}

        <div role="radiogroup" aria-label="색" style={{ display: "flex", alignItems: "center", gap: 3 }}>
          <Swatch on={!curColor} onClick={() => paint(undefined)} title="기본 색" />
          {Object.entries(PRESETS).map(([k, c]) => (
            <Swatch key={k} on={curColor === k} color={c.bd} onClick={() => paint(k)} title={c.name} />
          ))}
        </div>
        {edgeLive && (
          <Bar onClick={() => cycleEnds()} title="선 끝 — 없음 → 화살표 → 양쪽">
            화살표 ⇄
          </Bar>
        )}

        <div style={{ flex: 1 }} />
        <Bar onClick={undo} off={!undoStack.current.length} title="되돌리기 (Ctrl+Z)">
          ↶
        </Bar>
        <Bar onClick={redo} off={!redoStack.current.length} title="다시 하기 (Ctrl+Shift+Z)">
          ↷
        </Bar>
        <Bar onClick={rearrange} off={!!broken} title="업무 카드를 카테고리별 열로 다시 놓는다 — 메모 · 영역 · 선은 그대로">
          다시 배치
        </Bar>
        <Bar
          onClick={() => useReview.getState().openReview()}
          off={!!broken}
          title="글 · 메일 · 파일 · 폴더로 받은 요청을 위키에 비추어 분석 — 리포트를 새 업무 · 기존 업무 · 위키 · 메모로. 보드에 .eml 을 끌어 놓아도 연다"
        >
          요청 분석
        </Bar>
        {learnProgress && (
          <Box
            role="button"
            data-wiki-chip=""
            onClick={() => openLearn()}
            title="위키 파일 학습 큐 — 누르면 위키 → 파일 학습"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              height: 24,
              padding: "0 9px",
              borderRadius: 12,
              fontSize: 11.5,
              color: AI.fg,
              background: AI.bg,
              border: `1px solid ${AI.bd}`,
              cursor: "pointer",
              whiteSpace: "nowrap",
            }}
            hover={{ background: AI.soft }}
          >
            {learnPaused ? <span style={{ width: 6, height: 6, borderRadius: 3, background: TEXT.off }} /> : <AiSignal size={6} />}
            위키 학습 {Math.min(learnProgress.done + (learnPaused ? 0 : 1), learnProgress.total)}/{learnProgress.total}
            {learnPaused ? " · 멈춤" : ""}
          </Box>
        )}
        <Bar
          onClick={() => {
            setCatsOpen((v) => !v);
            setHiddenOpen(false);
          }}
          on={catsOpen}
          title="보드에 영역이 없는 카테고리 — 가져오거나 캔버스로 끌어 놓는다"
        >
          카테고리 {absentLive}
        </Bar>
        <Bar
          onClick={() => {
            setHiddenOpen((v) => !v);
            setCatsOpen(false);
          }}
          on={hiddenOpen}
          title="숨긴 업무 · 카테고리 — 보드로 다시 가져온다"
        >
          숨김 {hiddenList.length}
        </Bar>
        <Bar onClick={() => void openInObsidian()} title={`${BOARD_FILE} 을 Obsidian 캔버스로 연다`}>
          Obsidian
        </Bar>
      </div>

      {broken && (
        <div role="alert" style={{ padding: "7px 14px", fontSize: 12, color: "#8f5d17", background: "#fbf3e6", borderBottom: "1px solid #eeddc0" }}>
          {broken}
        </div>
      )}

      <div style={{ flex: 1, minHeight: 0, display: "flex" }}>
        <BoardNowPanel
          items={nowItems}
          selected={new Set(selLive)}
          open={nowOpen}
          setOpen={setNowOpen}
          candidates={nowCandidates}
          broken={!!broken}
          onPick={pickNow}
          onOpen={(id) => {
            const t = tasksById.get(id);
            if (t) openTask(t);
            else void openSub(id);
          }}
          onRemove={(id) => void setNow(id, false)}
          onAdd={(t) => {
            const id = taskNodeId(t);
            if (setNow(id, true)) pickNow(id);
          }}
        />
      <div style={{ position: "relative", flex: 1, minWidth: 0, minHeight: 0, display: "flex" }}>
        <BoardCanvas
          doc={doc}
          begin={begin}
          update={update}
          undo={undo}
          redo={redo}
          tasks={tasksById}
          tool={tool}
          setTool={setTool}
          color={color}
          inkWidth={inkWidth}
          sel={selLive}
          setSel={setSel}
          selEdge={edgeLive}
          setSelEdge={(id) => {
            setSelEdge(id);
            if (id) setSelState([]);
          }}
          cam={cam}
          setCam={setCam}
          dimmed={dimmed}
          fresh={fresh}
          now={nowMap}
          subInfo={subInfo}
          boxRef={boxRef}
          handle={handle}
          onOpenTask={openTask}
          onOpenSub={(id) => void openSub(id)}
          onMenu={onMenu}
          onStatus={(t, at) => popAt("status", t, at)}
          onCategory={(t, at) => popAt("category", t, at)}
          onTaskDelete={() =>
            s.toast("업무 카드는 지우지 않습니다", "업무를 완료하면 보드와 목록에서 함께 빠집니다", TOAST.muted)
          }
          onSubsHidden={subsHidden}
          onNoLink={() =>
            s.toast("서브업무에는 선을 잇지 않습니다", "부모 업무와는 점선으로만 이어 보입니다 — 업무 카드에 이으세요", TOAST.muted)
          }
          renderInline={(n) => {
            const d = inlineOf(n);
            return d ? <InlineCard tpl={tplById.get(d.tpl)} data={d} /> : null;
          }}
          onInlineDetail={(id) => openDetail(id)}
          onHover={onHover}
          reg={regInfo}
          imageSrc={imageSrc}
          onPasteImage={(img, at) => void onPasteImage(img, at)}
          onBold={() => {
            if (showText && textNow) setTextStyle(selMemos.map((n) => n.id), { bold: !(sameBold && textNow.bold) });
          }}
          arrange={arrangeFx}
        />
        {moving && (
          // 날아가는 동안 — 누르거나 휠을 돌리면 곧바로 끝자리로(키는 창 전체에서 받는다).
          <div
            aria-hidden
            onMouseDown={() => motion.current?.finish()}
            onWheel={() => motion.current?.finish()}
            onContextMenu={(e) => {
              e.preventDefault();
              motion.current?.finish();
            }}
            style={{ position: "absolute", inset: 0, zIndex: 6, cursor: "progress" }}
          />
        )}
        {arranging && <ArrangePill n={arranging.n} onStop={() => arranging.abort.abort()} />}
        {showText && textNow && (
          // 메모만 고른 채 — 글자 크기 · 색. 머리띠에 두면 줄이 넘어 캔버스가 밀리므로 캔버스 위에 띄운다.
          <TextBar
            style={textNow}
            sameSize={sameSize}
            sameColor={sameColor}
            sameBold={sameBold}
            onStyle={(patch) => setTextStyle(selMemos.map((n) => n.id), patch)}
          />
        )}
        {catsOpen && (
          <BoardCategoryPanel rows={absent} broken={!!broken} onPull={pullNow} onClose={() => setCatsOpen(false)} />
        )}
        {hiddenOpen && (
          <HiddenPanel
            list={hiddenList}
            broken={!!broken}
            onUnhide={unhideNow}
            onClose={() => setHiddenOpen(false)}
          />
        )}
        {!live.length && !doc.nodes.length && (
          <div
            style={{
              position: "absolute",
              inset: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              pointerEvents: "none",
              fontSize: 13,
              color: "#8a857c",
            }}
          >
            진행 중 · 보류 중인 업무가 없습니다 — 빈 곳을 더블클릭하면 메모를 남길 수 있습니다.
          </div>
        )}
        {/* 오른쪽 아래 — 줌 · 전체 보기(브레인스토밍의 도구 막대와 같은 자리). */}
        <div
          style={{
            position: "absolute",
            right: 12,
            bottom: 10,
            display: "flex",
            alignItems: "center",
            gap: 3,
            padding: 3,
            background: "#fff",
            border: "1px solid #e2ddd3",
            borderRadius: 7,
            boxShadow: "0 2px 8px rgba(35,33,30,.08)",
          }}
        >
          <Bar onClick={() => zoomStep(1 / 1.2)} title="축소">
            −
          </Bar>
          <span
            style={{ minWidth: 40, textAlign: "center", fontFamily: "'Roboto Mono',monospace", fontSize: 11.5, color: "#6a665e" }}
          >
            {Math.round(cam.zoom * 100)}%
          </span>
          <Bar onClick={() => zoomStep(1.2)} title="확대">
            +
          </Bar>
          <Bar onClick={fitAll} title="전체 보기 — 모든 카드가 들어오게">
            전체 보기
          </Bar>
        </div>
        <div
          style={{
            position: "absolute",
            left: 12,
            bottom: 10,
            fontSize: 11,
            color: "#8a857c",
            background: "rgba(251,250,247,.9)",
            padding: "3px 8px",
            borderRadius: 4,
            pointerEvents: "none",
            // 오른쪽 아래 줌 막대와 겹치지 않게.
            maxWidth: "calc(100% - 260px)",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {edgeLive ? (
            // 고른 선 — 무엇과 무엇을 이었는지와 그 선에 할 수 있는 일.
            <>
              <span style={{ color: "#2f5cbb", fontWeight: 600 }}>{edgeDesc(doc, edgeLive, tasksById)}</span> · 양 끝을 끌어
              다시 잇기 · 더블클릭 = 이름 · 우클릭 = 끝 모양 · 방향 · 지우기
            </>
          ) : (
            tool === "pen" ? (
              "끌어서 자유선 — 한 번 끌기 = 한 획 · 점만 찍으면 그리지 않는다 · L 또는 [선] 을 다시 누르면 끄기 · Esc = 선택으로"
            ) : selLive.length > 1 ? (
              <>
                <span style={{ color: "#2f5cbb", fontWeight: 600 }}>{selLive.length}개 선택</span> · 끌기 · 화살표 = 함께 이동(Shift
                = 크게) · 우클릭 = 겹침 순서 · 격자로 정돈 · Ctrl+클릭 = 넣기/빼기 · Del = 지우기
              </>
            ) : (
              "왼쪽 끌기 = 범위 선택 · Ctrl+클릭 = 넣기/빼기 · 화살표 = 이동 · 우클릭 끌기 · 휠 = 화면 이동 · Ctrl+휠 = 확대 · 우클릭 = 메뉴 · Ctrl+] [ = 겹침 순서 · 더블클릭 = 메모 · 카드 변의 점을 끌어 선"
            )
          )}
        </div>
      </div>
      </div>

      {menuNow && (
        <BoardMenu
          key={`${menuNow.x},${menuNow.y},${JSON.stringify(menuNow.target)}`}
          menu={menuNow}
          doc={doc}
          tasks={tasksById}
          templates={templates}
          reg={regInfo}
          broken={!!broken}
          onClose={() => setMenu(null)}
          act={act}
        />
      )}
      {tip && tipData && (
        <InlineTip
          rect={tip.rect}
          tpl={tplById.get(tipData.tpl)}
          data={tipData}
          reg={regInfo.get(tip.id) ?? { kind: "loading" }}
        />
      )}
      {detail && detailData && detailTpl && (
        <InlineDetailModal
          key={detail.id}
          tpl={detailTpl}
          data={detailData}
          reg={regInfo.get(detail.id) ?? { kind: "none" }}
          register={detail.register}
          onSave={(vals, note, log, work) => saveInline(detail.id, vals, note, log, work)}
          onClose={() => {
            setDetail(null);
            boxRef.current?.focus({ preventScroll: true });
          }}
        />
      )}
      {regAsk && (
        <RegisterTodayModal
          title={regAsk.title}
          body={regAsk.body}
          initial={regAsk.initial}
          prev={regAsk.prev}
          edit={regAsk.edit}
          onSave={regAsk.save}
          onClose={() => {
            setRegAsk(null);
            boxRef.current?.focus({ preventScroll: true });
          }}
        />
      )}
      {pop?.kind === "status" && (
        <Popover onClose={() => setPop(null)} style={{ position: "fixed", left: pop.x, top: pop.y, minWidth: 210 }}>
          {(["in-progress", "on-hold"] as const).map((k) => {
            const on = normalizeStatus(pop.t.status) === k;
            const st = statusOf(k);
            return (
              <Box
                key={k}
                role="menuitemradio"
                aria-checked={on}
                onClick={() => {
                  setPop(null);
                  if (!on) void s.setStatusOf(pop.t.folder, k, { log: false });
                }}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  padding: "6px 9px",
                  borderRadius: 4,
                  fontSize: 12.5,
                  color: "#3a3630",
                  cursor: "pointer",
                }}
                hover={{ background: "#f4f1ec" }}
              >
                <span style={{ width: 8, height: 8, borderRadius: "50%", background: st.dot }} />
                {st.label}
                {on && <span style={{ marginLeft: "auto", color: "#3a6fd8" }}>✓</span>}
              </Box>
            );
          })}
          <div style={{ borderTop: "1px solid #f0ede7", margin: "4px 0 2px" }} />
          <div style={{ padding: "4px 9px 2px", fontSize: 11.5, color: "#8a857c", lineHeight: 1.6, maxWidth: 240 }}>
            완료는 업무를 열어서 합니다 — 보관 · 위키 반영까지 이어집니다.
          </div>
          <Box
            role="menuitem"
            onClick={() => {
              const t = pop.t;
              setPop(null);
              openTask(t);
            }}
            style={{ padding: "5px 9px", borderRadius: 4, fontSize: 12, color: "#2f5cbb", cursor: "pointer" }}
            hover={{ background: "#eef3fd" }}
          >
            업무 열기 →
          </Box>
        </Popover>
      )}
      {pop?.kind === "category" && (
        <Popover
          onClose={() => setPop(null)}
          esc={false}
          role="dialog"
          style={{ position: "fixed", left: pop.x, top: pop.y, width: 300, padding: 8 }}
        >
          <div style={{ fontSize: 11.5, color: "#6a665e", margin: "0 2px 6px" }}>
            {pop.t.title} — 지금 {catLabel(pop.t.category)}
          </div>
          <CategoryPicker
            popover
            autoFocus
            exclude={(t) => t.folder === pop.t.folder}
            value={catText}
            onChange={setCatText}
            onCommit={(v) => {
              const t = pop.t;
              setPop(null);
              if (v !== t.category) void s.setCategory([t.folder], v);
            }}
            onCancel={() => setPop(null)}
          />
        </Popover>
      )}
    </div>
  );
}

/** 메뉴를 연 것이 아직 보드에 있는가 — 되돌리기 · 다시 읽기 · 완료로 사라졌으면 메뉴도 닫는다. */
function targetAlive(t: MenuTarget, doc: CanvasDoc, tasks: Map<string, TaskMeta>): boolean {
  if (t.kind === "space") return !t.cat || doc.nodes.some((n) => n.id === t.cat);
  if (t.kind === "multi") return doc.nodes.filter((n) => t.ids.includes(n.id)).length > 1;
  if (t.kind === "edge") return doc.edges.some((e) => e.id === t.id);
  if (t.kind === "task") return tasks.has(t.id);
  return doc.nodes.some((n) => n.id === t.id);
}

/** 고른 선이 무엇과 무엇을 잇는가 — 머리띠의 한 줄. */
function edgeDesc(doc: CanvasDoc, id: string, tasks: Map<string, TaskMeta>): string {
  const e = doc.edges.find((x) => x.id === id);
  if (!e) return "";
  const name = (n: CanvasNode | undefined) => {
    if (!n) return "?";
    const t = tasks.get(n.id);
    if (t) return t.title;
    if (isInk(n)) return "자유선";
    const chk = checkOf(n);
    if (chk) return `체크리스트 “${chk.title || chk.items[0]?.text || ""}”`;
    if (n.type === "text") {
      const line = (n.text ?? "").split(/\r?\n/).find((l) => l.trim())?.trim() ?? "";
      return line ? `메모 “${line.length > 16 ? `${line.slice(0, 16)}…` : line}”` : "빈 메모";
    }
    if (n.type === "group") return `영역 “${n.label || "영역"}”`;
    return (n.file ?? n.url ?? "노드").split("/").pop() || "노드";
  };
  const a = doc.nodes.find((n) => n.id === e.fromNode);
  const b = doc.nodes.find((n) => n.id === e.toNode);
  return `${name(a)} → ${name(b)}`;
}

// ---- 머리띠 부품 ------------------------------------------------------------------

function Bar({
  onClick,
  title,
  off,
  on,
  children,
}: {
  onClick: () => void;
  title?: string;
  off?: boolean;
  /** 켜 둔 단추(패널이 열려 있다). */
  on?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Box
      role="button"
      tabIndex={off ? -1 : 0}
      aria-disabled={off || undefined}
      aria-pressed={on}
      title={title}
      onClick={() => {
        if (!off) onClick();
      }}
      onKeyDown={(e) => {
        if ((e.key === "Enter" || e.key === " ") && !off) {
          e.preventDefault();
          onClick();
        }
      }}
      className="cf-focus"
      style={{
        height: 26,
        padding: "0 9px",
        display: "flex",
        alignItems: "center",
        border: `1px solid ${on ? "#9db4e6" : "#ddd8cf"}`,
        borderRadius: 5,
        background: on ? "#eef3fd" : "#fff",
        fontSize: 12,
        color: off ? "#b5afa2" : on ? "#2f5cbb" : "#4e4a43",
        cursor: off ? "default" : "pointer",
        whiteSpace: "nowrap",
        userSelect: "none",
      }}
      hover={off ? undefined : { background: "#f4f1ec" }}
    >
      {children}
    </Box>
  );
}

function Sep() {
  return <span aria-hidden style={{ width: 1, height: 18, background: "#e2ddd3" }} />;
}

function Seg({
  items,
  titles,
  value,
  onChange,
  label,
}: {
  items: [string, string][];
  titles?: Record<string, string>;
  value: string;
  onChange: (v: string) => void;
  label: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      title={titles ? undefined : label}
      style={{ display: "flex", border: "1px solid #ddd8cf", borderRadius: 5, overflow: "hidden", background: "#fff" }}
    >
      {items.map(([k, text], i) => {
        const on = k === value;
        return (
          <Box
            key={k}
            role="radio"
            aria-checked={on}
            tabIndex={0}
            title={titles?.[k]}
            onClick={() => onChange(k)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onChange(k);
              }
            }}
            className="cf-focus"
            style={{
              height: 24,
              padding: "0 9px",
              display: "flex",
              alignItems: "center",
              fontSize: 12,
              borderLeft: i ? "1px solid #ece8e0" : undefined,
              background: on ? "#eef3fd" : "transparent",
              color: on ? "#2f5cbb" : "#4e4a43",
              fontWeight: on ? 600 : 400,
              cursor: "pointer",
              userSelect: "none",
            }}
            hover={on ? undefined : { background: "#f4f1ec" }}
          >
            {text}
          </Box>
        );
      })}
    </div>
  );
}

function Swatch({ on, color, onClick, title }: { on: boolean; color?: string; onClick: () => void; title: string }) {
  return (
    <Box
      role="radio"
      aria-checked={on}
      aria-label={title}
      title={`${title} — 고른 것에 칠하고, 새로 만드는 것의 색`}
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick();
        }
      }}
      className="cf-focus"
      style={{
        width: 16,
        height: 16,
        borderRadius: "50%",
        boxSizing: "border-box",
        background: color ?? "#fff",
        border: color ? "none" : "1.5px solid #b5afa2",
        boxShadow: on ? "0 0 0 2px #fff, 0 0 0 3.5px #3a6fd8" : undefined,
        cursor: "pointer",
      }}
      hover={{ transform: "scale(1.12)" }}
    />
  );
}

/**
 * 메모 글자 막대 — 크기 네 단계 · 글자 색 · 굵게. 고른 메모 전체에 칠한다(되돌릴 수 있다).
 *
 * [B] 는 메모를 고치는 중이면 **고른 부분**을 `**` 로 감싸거나 풀고(Ctrl+B 와 같다), 아니면 메모 전체의 굵게를 켜고
 * 끈다. 누를 때 포커스를 빼앗지 않아(`mousedown` 기본 동작을 막는다) 고치던 선택이 그대로 남는다.
 */
function TextBar({
  style,
  sameSize,
  sameColor,
  sameBold,
  onStyle,
}: {
  style: TextStyle;
  sameSize: boolean;
  sameColor: boolean;
  sameBold: boolean;
  onStyle: (patch: Partial<TextStyle>) => void;
}) {
  const boldOn = sameBold && style.bold;
  const pressBold = () => {
    const ed = activeMemoEditor();
    if (ed) boldInTextarea(ed);
    else onStyle({ bold: !boldOn });
  };
  const chip = (key: string, on: boolean, title: string, onClick: () => void, body: React.ReactNode, extra?: React.CSSProperties) => (
    <Box
      key={key}
      role="radio"
      aria-checked={on}
      aria-label={title}
      title={title}
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick();
        }
      }}
      className="cf-focus"
      style={{
        height: 22,
        minWidth: 22,
        padding: "0 3px",
        boxSizing: "border-box",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 4,
        border: `1px solid ${on ? "#3a6fd8" : "#ece8e0"}`,
        background: on ? "#eef3fd" : "#fff",
        fontWeight: 700,
        cursor: "pointer",
        userSelect: "none",
        ...extra,
      }}
      hover={on ? undefined : { background: "#f4f1ec" }}
    >
      {body}
    </Box>
  );
  return (
    <div
      onMouseDown={(e) => e.stopPropagation()}
      style={{
        position: "absolute",
        left: "50%",
        top: 10,
        transform: "translateX(-50%)",
        zIndex: 15,
        display: "flex",
        alignItems: "center",
        gap: 4,
        padding: "4px 8px",
        background: "#fff",
        border: "1px solid #e2ddd3",
        borderRadius: 7,
        boxShadow: "0 2px 8px rgba(35,33,30,.10)",
        animation: "cfFadeIn 120ms linear",
      }}
    >
      <span style={{ fontSize: 11.5, color: "#6a665e", marginRight: 2 }}>메모 글자</span>
      <div role="radiogroup" aria-label="메모 글자 크기" style={{ display: "flex", gap: 3 }}>
        {TEXT_SIZES.map((t) =>
          chip(
            t.key,
            sameSize && style.size === t.key,
            `${t.label} (${t.px}px)`,
            () => onStyle({ size: t.key }),
            "가",
            { fontSize: Math.min(15, t.px), color: "#4e4a43" },
          ),
        )}
      </div>
      <span aria-hidden style={{ width: 1, height: 16, background: "#e2ddd3", margin: "0 3px" }} />
      <div role="radiogroup" aria-label="메모 글자 색" style={{ display: "flex", gap: 3 }}>
        {[null, ...Object.keys(TEXT_COLORS)].map((k) =>
          chip(
            k ?? "base",
            sameColor && style.color === k,
            k ? `글자 ${TEXT_COLORS[k].name}` : "기본 글자색",
            () => onStyle({ color: k }),
            "가",
            { fontSize: 12, color: k ? TEXT_COLORS[k].fg : "#3a3630" },
          ),
        )}
      </div>
      <span aria-hidden style={{ width: 1, height: 16, background: "#e2ddd3", margin: "0 3px" }} />
      <Box
        role="button"
        aria-pressed={boldOn}
        aria-label="굵게"
        title="굵게 (Ctrl+B) — 고치는 중이면 고른 부분, 아니면 메모 전체"
        tabIndex={0}
        onMouseDown={(e) => e.preventDefault()}
        onClick={pressBold}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            pressBold();
          }
        }}
        className="cf-focus"
        style={{
          height: 22,
          minWidth: 22,
          padding: "0 3px",
          boxSizing: "border-box",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          borderRadius: 4,
          border: `1px solid ${boldOn ? "#3a6fd8" : "#ece8e0"}`,
          background: boldOn ? "#eef3fd" : "#fff",
          fontWeight: 800,
          fontSize: 12.5,
          color: "#3a3630",
          cursor: "pointer",
          userSelect: "none",
        }}
        hover={boldOn ? undefined : { background: "#f4f1ec" }}
      >
        B
      </Box>
    </div>
  );
}

/** 글자 서식을 받는 메모 — 텍스트 노드 중 인라인 · 체크리스트 카드가 아닌 것. */
function isMemo(n: CanvasNode): boolean {
  return n.type === "text" && !isInlineNode(n) && !isCheckNode(n) && !isImageNode(n);
}

/** 그림의 원래 크기 — 못 읽으면 0(그러면 기본 크기로 놓는다). */
function naturalSize(f: Blob): Promise<{ w: number; h: number }> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(f);
    const im = new Image();
    const done = (w: number, h: number) => {
      URL.revokeObjectURL(url);
      resolve({ w, h });
    };
    im.onload = () => done(im.naturalWidth, im.naturalHeight);
    im.onerror = () => done(0, 0);
    im.src = url;
  });
}

// ---- 숨긴 목록 ------------------------------------------------------------------

interface HiddenRow {
  kind: HiddenKind;
  key: string;
  label: string;
  /** 업무: 카테고리 · 상태. 카테고리: 업무 몇 개. */
  sub: string;
  at: string;
}

/**
 * 패널에 보일 숨긴 항목 — 완료 · 보관된 업무는 빼고(목록이 걷기 전이라도), 카테고리는 지금 그 카테고리 업무 개수와 함께.
 */
function visibleHidden(list: HiddenEntry[], tasks: TaskMeta[], live: TaskMeta[]): HiddenRow[] {
  const liveIds = new Set(live.map((t) => t.id));
  const known = new Map(tasks.map((t) => [t.id, t]));
  const out: HiddenRow[] = [];
  for (const h of list) {
    if (h.kind === "task") {
      const t = known.get(h.key);
      if (t && !liveIds.has(t.id)) continue;
      out.push({
        kind: "task",
        key: h.key,
        label: t?.title ?? h.label,
        sub: t ? `${catLabel(t.category)} · ${statusOf(t.status).label}` : "목록에 없는 업무",
        at: h.at,
      });
    } else {
      const n = live.filter((t) => topCategory(t.category).toLowerCase() === h.key).length;
      out.push({ kind: "cat", key: h.key, label: h.label || catLabel(null), sub: n ? `업무 ${n}개` : "업무 없음", at: h.at });
    }
  }
  return out;
}

/** 숨긴 목록 — 캔버스 오른쪽 위에 붙는 패널. 항목마다 [보드로 가져오기], 맨 위에 [모두 가져오기]. */
function HiddenPanel({
  list,
  broken,
  onUnhide,
  onClose,
}: {
  list: HiddenRow[];
  broken: boolean;
  onUnhide: (items: { kind: HiddenKind; key: string }[]) => void;
  onClose: () => void;
}) {
  return (
    <div
      role="dialog"
      aria-label="숨긴 업무 · 카테고리"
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
        width: 290,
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
        <span style={{ fontSize: 13, fontWeight: 600, color: "#23211e" }}>숨긴 목록</span>
        <span style={{ fontSize: 11.5, color: "#8a857c" }}>{list.length}</span>
        <div style={{ flex: 1 }} />
        {list.length > 1 && (
          <Bar onClick={() => onUnhide(list.map((r) => ({ kind: r.kind, key: r.key })))} off={broken} title="숨긴 것을 모두 보드로 가져온다">
            모두 가져오기
          </Bar>
        )}
        <Bar onClick={onClose} title="닫기 (Esc)">
          ×
        </Bar>
      </div>
      <div style={{ overflowY: "auto", padding: 4 }}>
        {!list.length && (
          <div style={{ padding: "14px 10px", fontSize: 12, lineHeight: 1.6, color: "#8a857c" }}>
            숨긴 업무가 없습니다 — 업무 카드나 카테고리 영역을 우클릭해 보드에서 숨길 수 있습니다. 숨긴 업무를 완료하면 목록에서
            빠집니다.
          </div>
        )}
        {list.map((r) => (
          <div
            key={`${r.kind}:${r.key}`}
            style={{ display: "flex", alignItems: "center", gap: 8, padding: "7px 8px", borderRadius: 5 }}
          >
            <span
              style={{
                flex: "0 0 auto",
                fontSize: 10,
                fontWeight: 600,
                padding: "0 5px",
                lineHeight: "16px",
                borderRadius: 3,
                color: r.kind === "cat" ? "#6a665e" : "#2f5cbb",
                background: r.kind === "cat" ? "#f0ede7" : "#eef3fd",
              }}
            >
              {r.kind === "cat" ? "카테고리" : "업무"}
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div
                title={r.label}
                style={{ fontSize: 12.5, color: "#23211e", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}
              >
                {r.label}
              </div>
              <div style={{ fontSize: 11, color: "#8a857c", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {r.sub}
                {r.at ? ` · ${r.at.slice(5, 16).replace("T", " ")} 숨김` : ""}
              </div>
            </div>
            <Bar onClick={() => onUnhide([{ kind: r.kind, key: r.key }])} off={broken} title="보드로 가져오기 — 숨길 때의 자리로">
              가져오기
            </Bar>
          </div>
        ))}
      </div>
    </div>
  );
}

/** [AI 로 배치] 를 기다리는 동안 — 캔버스 아래 가운데의 작은 알약. */
function ArrangePill({ n, onStop }: { n: number; onStop: () => void }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="cf-pill-in"
      style={{
        position: "absolute",
        left: "50%",
        bottom: 18,
        transform: "translateX(-50%)",
        zIndex: 7,
        display: "flex",
        alignItems: "center",
        gap: 10,
        padding: "6px 6px 6px 14px",
        background: "#fff",
        border: `1px solid ${AI.bd}`,
        borderRadius: 20,
        boxShadow: "0 10px 30px rgba(35,33,30,.18)",
        fontSize: 12.5,
        whiteSpace: "nowrap",
      }}
    >
      <AiSignal size={7} />
      <span style={{ fontWeight: 600, color: TEXT.ink }}>AI 가 배치를 검토하는 중</span>
      <span style={{ fontSize: 11.5, color: AI.fg }}>카드 {n}개 · 선은 이어진 채로</span>
      <Box
        role="button"
        tabIndex={0}
        onClick={onStop}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onStop();
          }
        }}
        className="cf-focus"
        style={{ height: 24, padding: "0 10px", display: "flex", alignItems: "center", borderRadius: 12, fontSize: 11.5, color: TEXT.sub, cursor: "pointer", border: "1px solid #e6e2da" }}
        hover={{ background: "#f7f5f1" }}
      >
        취소
      </Box>
    </div>
  );
}
