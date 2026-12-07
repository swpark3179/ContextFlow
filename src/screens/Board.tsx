/**
 * 업무 보드 — 업무 전체를 한 화면에 늘어놓고 메모 · 영역 · 선으로 정리하는 캔버스(`lib/board.ts`).
 *
 * 왼쪽 업무 리스트가 "골라서 들어가는" 자리라면 보드는 "전체를 내려다보는" 자리다. 그래서 보드에서 업무에
 * 하는 일은 좁다 — 진행 중 ↔ 보류, 카테고리 바꾸기, 강조, 열기(더블클릭), 서브업무(업무 폴더의 md)를 카드로
 * 꺼내 놓기 · 새로 만들기. 완료는 보관 · 위키 반영까지 이어지므로 업무를 열어서 한다. 완료 · 보관된 업무는
 * 목록에서처럼 보드에서도 빠진다(파일에서도 걷는다) — 그 업무에 선으로 이어 둔 메모는 완료할 때 업무 폴더의
 * `업무 보드 메모.md` 로 옮겨 적힌다(`useStore` `snapshotBoardMemos`).
 *
 * 오른쪽 클릭은 그 자리의 메뉴(`BoardMenu`) — 업무 · 서브업무 · 메모 · 선 · 영역 · 인라인 카드 · 자유선 · 빈 곳 ·
 * 여럿을 고른 채마다 다르다. 카테고리 영역 안에서 [새 업무] 를 고르면 만든 카드가 그 자리에 놓인다(`boardPlace`).
 * 보드에서 만든 업무는 보드에 남는다. 노드마다 겹침 순서(맨 앞 · 앞 · 뒤 · 맨 뒤)가 있다.
 *
 * 왼쪽 버튼은 선택 — 누르면 고르고, 빈 곳을 끌면 범위 선택, Ctrl+클릭은 넣기 · 빼기, 고른 것은 끌기 · 화살표로
 * 함께 움직인다. [선] 은 자유선 도구(켜 둔 동안 한 번 끌 때마다 획 하나).
 *
 * 인라인 템플릿 카드는 빈 곳 · 카테고리 영역의 우클릭으로 놓는다. [상세 입력] 을 저장하면 오늘의 한일 인라인 기록이
 * 되고(카드가 그 줄 id 를 든다), 다시 고치면 같은 줄을 고친다. 메모는 우클릭 → [오늘의 한일에 한 줄로].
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
  PRESETS,
  TASK_PREFIX,
  arrangeGrid,
  bounds,
  catKeyOf,
  dockSub,
  dropCard,
  fitView,
  initialBoard,
  inkWidthOf,
  inlineNode,
  inlineOf,
  isInk,
  isLive,
  isSubNode,
  isTaskNode,
  memoLine,
  parseCanvas,
  parseSubId,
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
  topCategory,
  withInline,
  zoomAt,
  type Camera,
  type CanvasDoc,
  type CanvasNode,
  type End,
  type InlineData,
  type StackOp,
} from "../lib/board";
import { label as catLabel } from "../lib/category";
import type { DayEntry } from "../lib/daylog";
import { normalizeStatus, statusOf, TOAST } from "../lib/design";
import { joinPath, today } from "../lib/format";
import { Box, Input, Popover } from "../lib/ui";
import BoardCanvas, { type BoardCanvasHandle, type MenuTarget, type Tool } from "../components/BoardCanvas";
import { InlineCard, type InlineState } from "../components/BoardCards";
import { InlineDetailModal, InlineTip } from "../components/BoardInline";
import BoardMenu, { type BoardMenuActions, type BoardMenuAt } from "../components/BoardMenu";
import CategoryPicker from "../components/CategoryPicker";
import { useInline } from "../store/inlineStore";
import { emptyNewTask, isArchived, registerBoardFlush, reportObsidianOpen, useStore } from "../store/useStore";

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
  const setCam = useCallback(
    (c: Camera) => {
      camMemo.set(vault, c);
      setCamState(c);
    },
    [vault],
  );
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<StatusFilter>("all");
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
  /** 상세 입력 대화상자를 연 인라인 카드. */
  const [detail, setDetail] = useState<string | null>(null);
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
    for (const n of doc.nodes) {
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
    const r = syncTasks(doc, live, prune, { place });
    if (place && r.doc.nodes.some((n) => n.id === `${TASK_PREFIX}${place.taskId}`)) useStore.getState().set({ boardPlace: null });
    if (!r.changed) return;
    setDoc(r.doc);
    if (exists.current) markDirty();
    if (r.added.length) flash(r.added);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, live, trusted, broken, known, gone, place]);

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

  // -- 인라인 템플릿 카드 — 템플릿 · 기록 상태 ------------------------------------------
  const templates = useInline((x) => x.templates);
  useEffect(() => {
    void useInline.getState().load();
  }, [vault]);
  const tplById = useMemo(() => new Map(templates.map((t) => [t.id, t])), [templates]);
  const inlineCards = useMemo(() => {
    const out: [string, InlineData][] = [];
    for (const n of doc?.nodes ?? []) {
      const d = inlineOf(n);
      if (d) out.push([n.id, d]);
    }
    return out;
  }, [doc?.nodes]);
  const dayLog = s.dayLog;
  /** 오늘이 아닌 날짜에 남긴 카드의 그날 기록 — 날짜마다 한 번 읽는다(못 읽으면 `null`: 있다고 믿는다). */
  const pastDays = useMemo(
    () =>
      [...new Set(inlineCards.map(([, d]) => (d.entry !== null ? d.day : null)).filter((d): d is string => !!d && d !== dayLog.day))]
        .sort()
        .join(","),
    [inlineCards, dayLog.day],
  );
  const [pastRows, setPastRows] = useState<Map<string, DayEntry[] | null>>(() => new Map());
  useEffect(() => {
    if (!pastDays) return;
    let alive = true;
    void Promise.all(
      pastDays.split(",").map(async (day): Promise<[string, DayEntry[] | null]> => {
        try {
          return [day, await api.dayEntries(vault, day)];
        } catch {
          return [day, null];
        }
      }),
    ).then((list) => {
      if (alive) setPastRows((m) => new Map([...m, ...list]));
    });
    return () => {
      alive = false;
    };
  }, [pastDays, vault, infoTick]);
  /**
   * 카드 → 기록 상태와 그 시각. 오늘 기록은 `dayLog` 를 곧바로 본다 — 도크의 ✕ · 토스트의 되돌리기로 지워지면 바로
   * "기록 없음" 이 된다.
   */
  const inlineInfo = useMemo(() => {
    const m = new Map<string, { state: InlineState; at: string | null }>();
    for (const [id, d] of inlineCards) {
      if (d.entry === null || !d.day) {
        m.set(id, { state: "draft", at: null });
        continue;
      }
      const rows = d.day === dayLog.day ? (s.ready ? dayLog.entries : undefined) : pastRows.get(d.day);
      if (rows === undefined) m.set(id, { state: "loading", at: null });
      else if (rows === null) m.set(id, { state: "ok", at: null });
      else {
        const row = rows.find((r) => r.id === d.entry);
        m.set(id, row ? { state: "ok", at: row.at } : { state: "gone", at: null });
      }
    }
    return m;
  }, [inlineCards, dayLog, pastRows, s.ready]);
  const inlineStates = useMemo(() => new Map([...inlineInfo].map(([k, v]) => [k, v.state])), [inlineInfo]);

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

  const tasksById = useMemo(() => new Map(live.map((t) => [taskNodeId(t), t])), [live]);
  const counts = useMemo(() => {
    let run = 0;
    let hold = 0;
    for (const t of live) {
      if (normalizeStatus(t.status) === "on-hold") hold++;
      else run++;
    }
    return { run, hold };
  }, [live]);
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
    update(relayout(d, live));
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
    const made = await useStore.getState().createTaskNote(t.folder, rel);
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

  /** [격자로 정돈] — 고른 것만. 고르지 않은 것은 그대로. */
  const arrange = (sel: string[]) => {
    const d = docRef.current;
    if (!d || broken) return;
    const next = arrangeGrid(d, sel);
    if (next === d) {
      s.toast("정돈할 것이 없습니다", "따로 놓을 것이 둘 이상이어야 합니다 — 영역에 든 것은 영역을 따라갑니다", TOAST.muted);
      return;
    }
    begin();
    update(next);
    s.toast("고른 것을 격자로 정돈했습니다", "고르지 않은 것은 그대로 — Ctrl+Z 로 되돌립니다", TOAST.info, {
      action: { label: "되돌리기", run: undo },
    });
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

  const openDetail = (id: string) => {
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
    setDetail(id);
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

  /** 상세 입력 저장 — 기록이 있으면 그 줄을 고치고, 없거나 지워졌으면 오늘 날짜로 새로 남긴다. */
  const saveInline = async (id: string, vals: Record<string, string>, note: string): Promise<boolean> => {
    const node = docRef.current?.nodes.find((n) => n.id === id);
    const data = node && inlineOf(node);
    const tpl = data && useInline.getState().templates.find((t) => t.id === data.tpl);
    if (!data || !tpl || broken) return false;
    const inl = useInline.getState();
    let row: DayEntry | null = null;
    if (data.entry !== null && inlineInfo.get(id)?.state !== "gone") {
      const r = await inl.edit(data.entry, tpl.id, vals, note);
      if (r === null) return false;
      if (r === "gone") s.toast("남긴 기록이 지워져 있었습니다", "오늘 날짜로 새로 남깁니다", TOAST.warn);
      else row = r;
    }
    if (!row) row = await inl.record(tpl.id, vals, { body: note });
    if (!row) return false;
    const done = row;
    patchEverywhere(id, (n) => withInline(n, { tpl: tpl.id, vals, note, entry: done.id, day: done.day }, tpl));
    return true;
  };

  /** 메모 → 오늘의 한일 한 줄(첫 줄 = 제목, 나머지 = 내용). 같은 제목이 이미 오늘 있으면 먼저 묻는다. */
  const memoToToday = async (id: string, force = false) => {
    const n = docRef.current?.nodes.find((x) => x.id === id);
    const line = memoLine(n?.text);
    if (!line.title) return;
    const st = useStore.getState();
    const dup =
      st.dayLog.day === today() && st.dayLog.entries.some((e) => !e.folder && !e.tplId && e.title.trim() === line.title);
    if (dup && !force) {
      st.toast("이미 오늘의 한일에 있습니다", line.title, TOAST.muted, {
        action: { label: "그래도 남기기", run: () => void memoToToday(id, true) },
      });
      return;
    }
    const row = await st.recordTodayLine(line.title, line.body);
    if (!row) return;
    st.toast("오늘의 한일에 남겼습니다", line.body ? `${line.title} — 나머지 줄은 내용으로` : line.title, TOAST.ok, {
      action: { label: "되돌리기", run: () => useStore.getState().dropEntry(row.id) },
    });
  };

  const onMenu = (target: MenuTarget, client: { x: number; y: number }, at: { x: number; y: number }) => {
    setPop(null);
    window.clearTimeout(tipTimer.current);
    setTip(null);
    setMenu({ target, x: client.x, y: client.y, at, cam });
  };

  const act: BoardMenuActions = {
    openTask,
    setHighlight: (t, on) => void s.setHighlight(t.folder, on),
    setStatus: (t, k) => void s.setStatusOf(t.folder, k),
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
    arrange,
    addInline,
    openInlineTemplates: () => {
      useInline.getState().setTab("inline");
      s.setScreen("templates");
    },
    inlineDetail: openDetail,
    memoToToday: (id) => void memoToToday(id),
    setInkWidth,
    paintNodes: (sel, c) => tintNodes(sel, null, c),
    removeMany,
    clearSel: () => setSel([]),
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
  const detailNode = detail ? doc.nodes.find((n) => n.id === detail) : undefined;
  const detailData = detailNode ? inlineOf(detailNode) : null;
  const detailTpl = detailData ? tplById.get(detailData.tpl) : undefined;
  const tipNode = tip && !menuNow && !detail ? doc.nodes.find((n) => n.id === tip.id) : undefined;
  const tipData = tipNode ? inlineOf(tipNode) : null;
  const curColor = edgeLive
    ? doc.edges.find((e) => e.id === edgeLive)?.color
    : one
      ? one.color
      : color;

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
        <Bar onClick={() => void openInObsidian()} title={`${BOARD_FILE} 을 Obsidian 캔버스로 연다`}>
          Obsidian
        </Bar>
      </div>

      {broken && (
        <div role="alert" style={{ padding: "7px 14px", fontSize: 12, color: "#8f5d17", background: "#fbf3e6", borderBottom: "1px solid #eeddc0" }}>
          {broken}
        </div>
      )}

      <div style={{ position: "relative", flex: 1, minHeight: 0, display: "flex" }}>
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
            return d ? <InlineCard tpl={tplById.get(d.tpl)} data={d} state={inlineStates.get(n.id) ?? "draft"} /> : null;
          }}
          onInlineDetail={openDetail}
          onHover={onHover}
        />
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

      {menuNow && (
        <BoardMenu
          key={`${menuNow.x},${menuNow.y},${JSON.stringify(menuNow.target)}`}
          menu={menuNow}
          doc={doc}
          tasks={tasksById}
          templates={templates}
          inlineInfo={inlineStates}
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
          state={inlineStates.get(tip.id) ?? "draft"}
          at={inlineInfo.get(tip.id)?.at ?? null}
        />
      )}
      {detail && detailData && detailTpl && (
        <InlineDetailModal
          key={detail}
          tpl={detailTpl}
          data={detailData}
          state={inlineStates.get(detail) ?? "draft"}
          onSave={(vals, note) => saveInline(detail, vals, note)}
          onClose={() => {
            setDetail(null);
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
                  if (!on) void s.setStatusOf(pop.t.folder, k);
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

function Bar({ onClick, title, off, children }: { onClick: () => void; title?: string; off?: boolean; children: React.ReactNode }) {
  return (
    <Box
      role="button"
      tabIndex={off ? -1 : 0}
      aria-disabled={off || undefined}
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
        border: "1px solid #ddd8cf",
        borderRadius: 5,
        background: "#fff",
        fontSize: 12,
        color: off ? "#b5afa2" : "#4e4a43",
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
