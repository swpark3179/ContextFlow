/**
 * 업무 보드의 캔버스 — 그리기와 손 조작(`screens/Board.tsx` 가 문서 · 저장 · 되돌리기 · 우클릭 메뉴를 든다).
 *
 * 왼쪽 버튼은 **선택**, 화면 이동은 오른쪽 · 가운데 버튼과 휠이 맡는다.
 * * 왼쪽 클릭 = 고르기, Ctrl(⌘) · Shift+클릭 = 지금 고른 것은 두고 그것만 넣기 · 빼기. 빈 곳(영역 몸통 포함) 끌기 =
 *   범위 선택 박스(Ctrl · Shift 를 누르고 있으면 더하기), 끌지 않고 누르면 선택 해제
 * * 고른 것 끌기 · 화살표(Shift = 크게) = 고른 것만 함께 옮기기(영역은 안에 든 것과, 업무 카드는 서브업무 카드와 함께)
 * * **오른쪽(가운데) 버튼 끌기는 어디서든** = 팬, 휠 = 팬(Shift 면 가로), Ctrl+휠 = 포인터 자리를 붙박고 줌
 * * 오른쪽 클릭(끌지 않으면) = 그 자리의 메뉴 — 업무 · 서브업무 · 메모 · 인라인 카드 · 자유선 · 선 · 영역 · 빈 곳, 여럿을
 *   골랐으면 그 여럿(`onMenu`). 키보드의 메뉴 키 · Shift+F10 도 고른 것의 메뉴를 연다
 * * 겹침 순서 — Ctrl+] 앞으로 · Ctrl+[ 뒤로 · Ctrl+Shift+] 맨 앞으로 · Ctrl+Shift+[ 맨 뒤로(`restack`)
 * * 고른 노드의 네 변 · 네 모서리 = 크기(변은 한 방향, 모서리는 둘 다). 끄는 동안 Shift = 처음 비율 고정(`resizeRect`)
 * * Ctrl+V = 클립보드의 그림을 포인터 자리에(글자가 함께 있으면 글자가 이긴다 — `onPasteImage`)
 * * 체크리스트 카드의 체크 단추 = 완료 뒤집기(되돌릴 수 있다 — 오늘의 한일에는 남지 않는다), 더블클릭 = 항목 고치기
 * * 카드 위 테두리의 작은 표 — 왼쪽은 오늘의 한일 등록 상태(`reg` — 오늘 한일 · 지난 한일만, 등록한 적이 없으면 없다),
 *   오른쪽 빨간 상자는 예정일
 * * 완료 표시(`cfDone`)한 카드 — 사선 한 줄 · 내용을 흐리게(고치는 동안은 그대로). 업무의 진행 상태와는 따로다
 * * 카드에 올리면 테두리 바깥의 네 점 — 끌어서 다른 카드 가까이 놓으면 선(자석처럼 가까운 변에 붙는다).
 *   고른 선의 양 끝 손잡이를 끌면 그 끝을 다른 카드에 다시 잇는다
 * * 선 도구(L) = 자유선 — 켜 둔 동안 한 번 끌 때마다 획 하나(노드 하나), 점만 찍으면 없다. 자유선은 옮기기 · 색 · 굵기 ·
 *   순서 · 지우기만(크기 손잡이 · 잇기 점 · 고치기가 없다)
 * * 서브업무 카드(업무 폴더의 md 파일)는 선을 갖지 않는다 — 부모 업무와는 점선 끈으로만 보인다
 * * 빈 곳 더블클릭 = 메모, 메모 · 영역 이름 더블클릭 = 고치기, 업무 카드 더블클릭 = 그 업무 열기, 서브업무 카드
 *   더블클릭 = 그 업무와 그 파일 열기, 인라인 카드 더블클릭 = 상세 입력
 * * Delete = 지우기(업무 카드는 지우지 않는다 — 완료하면 빠진다. 서브업무 카드는 보드에서 숨길 뿐 파일은 그대로),
 *   Ctrl+Z · Ctrl+Shift+Z, Ctrl+A, Esc
 */
import {
  Fragment,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as RME,
  type ReactNode,
  type RefObject,
} from "react";
import type { TaskMeta } from "../lib/api";
import type { ArrangeFx, ArrangePhase } from "../lib/boardMotion";
import {
  INK_COLOR,
  checkNode,
  checkOf,
  dropCard,
  doneOf,
  dueOf,
  isImageNode,
  markable,
  toggleCheck,
  withCheck,
  type CheckMode,
  NOTE_H,
  NOTE_W,
  TASK_PREFIX,
  arrowHead,
  autoSides,
  bounds,
  canLink,
  categoryAt,
  colorOf,
  edgePath,
  inkNode,
  inkPath,
  inkPoints,
  inkWidthOf,
  isInk,
  isInlineNode,
  isSubNode,
  isTaskNode,
  marqueeHits,
  movingSet,
  nearestSide,
  newId,
  parseSubId,
  rectOf,
  resizeRect,
  restack,
  sidePoint,
  simplifyStroke,
  snapTarget,
  subTitle,
  translate,
  zoomAt,
  type Camera,
  type CanvasDoc,
  type CanvasEdge,
  type CanvasNode,
  type Dir,
  type Rect,
  type Side,
  type StackOp,
} from "../lib/board";
import { MARK, normalizeStatus } from "../lib/design";
import { clipboardImage, type ClipImage } from "../lib/images";
import {
  ChecklistBody,
  ChecklistEditor,
  DoneSlash,
  DueBox,
  ImageBody,
  InlineInput,
  NoteBody,
  NoteEditor,
  NowRing,
  NowTab,
  OtherBody,
  RegTab,
  SubCard,
  TaskCard,
  noteFont,
  type RegState,
} from "./BoardCards";

/** 배치 연출의 단계를 노드 종류에 맞게 — 영역은 숨쉬기 · 크기 바뀜만, 카드는 크기 바뀜이 없다. */
const groupFx = (f: ArrangePhase | undefined) => (f === "think" || f === "grow" ? f : undefined);
const cardFx = (f: ArrangePhase | undefined) => (f === "grow" ? undefined : f);

/** `pen` = 선 도구 — 자유선(획마다 노드 하나). 카드끼리 잇는 선은 선택 도구에서 카드 변의 점을 끈다. */
export type Tool = "select" | "note" | "area" | "pen";

type Pt = { x: number; y: number };

/**
 * 오른쪽 클릭한 것 — `Board` 가 그에 맞는 메뉴를 연다. 빈 곳이면 그 점을 품은 카테고리 영역(`cat`)도 함께. 여럿을
 * 고른 채 그중 하나를 오른쪽 클릭하면 그 여럿(`multi`).
 */
export type MenuTarget =
  | { kind: "task" | "sub" | "note" | "check" | "image" | "inline" | "ink" | "group" | "other"; id: string }
  | { kind: "edge"; id: string }
  | { kind: "multi"; ids: string[] }
  | { kind: "space"; cat: string | null };

/** `Board` 의 메뉴가 캔버스 안의 일을 시킬 때 — 메모 · 영역 만들기와 이름 고치기는 캔버스가 든 상태다. */
export interface BoardCanvasHandle {
  addNoteAt: (at: Pt) => void;
  addAreaAt: (at: Pt) => void;
  /** 체크리스트 카드를 놓고(카테고리 영역 안이면 그 열에) 곧바로 적는다. */
  addCheckAt: (at: Pt, mode: CheckMode) => void;
  /** 메모면 본문, 체크리스트면 항목, 영역이면 이름 고치기. */
  edit: (id: string) => void;
  editEdge: (id: string) => void;
}

type Snap = { id: string; side: Side };

type Drag =
  | { kind: "marquee"; a: Pt; b: Pt }
  | { kind: "area"; a: Pt; b: Pt }
  | { kind: "edge"; from: string; side?: Side; at: Pt; snap: Snap | null }
  | { kind: "reattach"; edge: string; end: "from" | "to"; at: Pt; snap: Snap | null }
  | { kind: "ink"; pts: Pt[] };

type Edit = { id: string; kind: "text" | "label" | "check" } | { id: string; kind: "edge" };

const MIN: Record<string, [number, number]> = { file: [180, 72], text: [80, 40], group: [120, 80] };
/** 그림은 작게까지 줄인다. */
const MIN_IMAGE: [number, number] = [24, 24];
const SIDES: Side[] = ["top", "right", "bottom", "left"];
const OUT: Record<Side, [number, number]> = { top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0] };
const CURSOR: Record<Dir, string> = {
  n: "ns-resize",
  s: "ns-resize",
  e: "ew-resize",
  w: "ew-resize",
  ne: "nesw-resize",
  sw: "nesw-resize",
  nw: "nwse-resize",
  se: "nwse-resize",
};
/** 자석 반경(화면 px) — 줌에 맞춰 캔버스 단위로 바꿔 쓴다. */
const SNAP_PX = 24;
/** 화살표로 옮기는 거리(캔버스 단위) — Shift 면 크게. 연달아 누르는 동안은 되돌리기 한 번으로 묶는다. */
const NUDGE = 10;
const NUDGE_BIG = 50;
const NUDGE_MS = 600;
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
/** 자유선 — 이보다 가까운 점은 버리고(화면 px), 이만큼 안쪽으로 휜 점은 걷는다. */
const INK_STEP_PX = 1.5;
const INK_EPS_PX = 0.8;
const r2 = (n: number) => Math.round(n * 100) / 100;
const IS_MAC = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform ?? "");
/** 글을 고치는 칸 — 그 안의 오른쪽 클릭은 브라우저의 잘라내기 · 붙여넣기 메뉴가 그대로 뜬다. */
const isField = (t: EventTarget | null) => t instanceof Element && !!t.closest("input, textarea, [contenteditable='true']");

export interface BoardCanvasProps {
  doc: CanvasDoc;
  /** 되돌리기 지점을 하나 찍는다 — 바꾸기 직전에 부른다(끌기는 처음 움직일 때 한 번). */
  begin: () => void;
  update: (doc: CanvasDoc) => void;
  undo: () => void;
  redo: () => void;
  /** 노드 id → 살아 있는 업무. */
  tasks: Map<string, TaskMeta>;
  tool: Tool;
  setTool: (t: Tool) => void;
  /** 새로 만드는 메모 · 영역 · 선 · 자유선의 색(없으면 기본). */
  color: string | undefined;
  /** 새로 긋는 자유선의 굵기. */
  inkWidth: number;
  sel: string[];
  setSel: (ids: string[]) => void;
  selEdge: string | null;
  setSelEdge: (id: string | null) => void;
  cam: Camera;
  setCam: (c: Camera) => void;
  /** 검색 · 상태 거르기에 맞지 않는 업무 카드 — 자리는 그대로 두고 흐리게. */
  dimmed: (t: TaskMeta) => boolean;
  /** 방금 놓인 카드 — 한 번 빛난다. */
  fresh: Set<string>;
  /** 지금 하는 업무 카드 → 순번(1부터) — 도는 고리와 아래 테두리의 표(`cfNow`). */
  now: Map<string, number>;
  /** 서브업무 카드의 파일 — 있는가 · 미리보기. 없으면 아직 읽는 중. */
  subInfo: Map<string, { ok: boolean; preview: string }>;
  boxRef: RefObject<HTMLDivElement | null>;
  handle: RefObject<BoardCanvasHandle | null>;
  onOpenTask: (t: TaskMeta) => void;
  /** 서브업무 카드 더블클릭 — 그 업무와 그 파일을 연다. */
  onOpenSub: (nodeId: string) => void;
  /** 인라인 템플릿 카드의 내용 — 템플릿 · 기록 상태는 `Board` 가 안다. */
  renderInline: (n: CanvasNode) => ReactNode;
  /** 인라인 카드 더블클릭 — 상세 입력. */
  onInlineDetail: (nodeId: string) => void;
  /** 인라인 카드에 올렸다 · 떠났다(툴팁). 누르기 · 휠에서도 `null`. */
  onHover: (nodeId: string | null) => void;
  /** 카드 → 오늘의 한일 등록 상태 — 없는 카드는 표를 그리지 않는다. */
  reg: Map<string, RegState>;
  /** 그림 카드의 파일(Vault 기준) → 그릴 주소. */
  imageSrc: (file: string) => string;
  /** 클립보드의 그림을 붙였다 — `at` 은 놓을 캔버스 좌표(그림의 가운데). */
  onPasteImage: (img: ClipImage, at: Pt) => void;
  /** Ctrl+B(고치는 중이 아닐 때) — 고른 메모 전체의 굵게를 켜고 끈다. 메모만 골랐을 때만 부르는 쪽이 칠한다. */
  onBold?: () => void;
  /** 오른쪽 클릭(끌지 않음) · 메뉴 키 — `client` 는 메뉴를 띄울 화면 좌표, `at` 은 그 캔버스 좌표. */
  onMenu: (target: MenuTarget, client: Pt, at: Pt) => void;
  onStatus: (t: TaskMeta, at: DOMRect) => void;
  onCategory: (t: TaskMeta, at: DOMRect) => void;
  /** 업무 카드를 지우려 했다 — 까닭을 알린다. */
  onTaskDelete: () => void;
  /** 서브업무 카드를 Delete 로 숨겼다 — 몇 개인지(파일은 그대로라는 것을 알린다). */
  onSubsHidden: (n: number) => void;
  /** 서브업무 카드에서 선을 이으려 했다. */
  onNoLink: () => void;
  /** 배치 애니메이션의 연출(`AI 로 배치` · `격자로 정돈`) — 없으면 그리지 않는다. */
  arrange?: ArrangeFx | null;
}

export default function BoardCanvas(p: BoardCanvasProps) {
  const { doc, cam, tool, sel, boxRef } = p;
  const camRef = useRef(cam);
  camRef.current = cam;
  const docRef = useRef(doc);
  docRef.current = doc;
  const [drag, setDrag] = useState<Drag | null>(null);
  const [panning, setPanning] = useState(false);
  const [hover, setHoverNow] = useState<string | null>(null);
  /**
   * 카드를 떠난 뒤 잠깐 남겨 둔다 — 변의 점은 카드 바깥에 있어서, 곧바로 지우면 점으로 가는 사이에 사라진다.
   */
  const hoverTimer = useRef(0);
  const setHover = (v: string | null) => {
    window.clearTimeout(hoverTimer.current);
    if (v !== null) {
      setHoverNow(v);
      return;
    }
    hoverTimer.current = window.setTimeout(() => setHoverNow(null), 220);
  };
  useEffect(() => () => window.clearTimeout(hoverTimer.current), []);
  const [edit, setEdit] = useState<Edit | null>(null);

  const byId = useMemo(() => new Map(doc.nodes.map((n) => [n.id, n])), [doc.nodes]);
  const byIdRef = useRef(byId);
  byIdRef.current = byId;
  const selSet = useMemo(() => new Set(sel), [sel]);

  /**
   * 카메라 · 문서는 ref 를 곧바로 고친다 — 끌기 중 다음 mousemove 가 렌더보다 먼저 올 수 있다(옛 값 위에 얹으면
   * 움직임을 잃는다. 끌며 휠을 굴릴 때도).
   */
  const setCam = (c: Camera) => {
    camRef.current = c;
    p.setCam(c);
  };
  const commit = (d: CanvasDoc) => {
    docRef.current = d;
    p.update(d);
  };

  /** 화면(client) 좌표 → 캔버스 좌표. */
  const toCanvas = (cx: number, cy: number): Pt => {
    const r = boxRef.current?.getBoundingClientRect();
    const c = camRef.current;
    return { x: (cx - (r?.left ?? 0) - c.panX) / c.zoom, y: (cy - (r?.top ?? 0) - c.panY) / c.zoom };
  };
  const toClient = (pt: Pt): Pt => {
    const r = boxRef.current?.getBoundingClientRect();
    const c = camRef.current;
    return { x: (r?.left ?? 0) + c.panX + pt.x * c.zoom, y: (r?.top ?? 0) + c.panY + pt.y * c.zoom };
  };

  const patchNode = (id: string, patch: Partial<CanvasNode>) =>
    commit({ ...docRef.current, nodes: docRef.current.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) });

  // -- 휠: 팬 · Ctrl+휠 줌(React 의 onWheel 은 passive 라 기본 동작을 막지 못해 직접 붙인다) ----------------
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      hoverOut.current();
      const c = camRef.current;
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1;
      const dx = e.deltaX * unit;
      const dy = e.deltaY * unit;
      if (e.ctrlKey || e.metaKey) {
        const r = el.getBoundingClientRect();
        const rate = Math.abs(dy) < 40 ? 0.01 : 0.0015;
        setCam(zoomAt(c, c.zoom * Math.exp(-dy * rate), e.clientX - r.left, e.clientY - r.top));
      } else if (e.shiftKey && !dx) {
        setCam({ ...c, panX: c.panX - dy });
      } else {
        setCam({ ...c, panX: c.panX - dx, panY: c.panY - dy });
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boxRef]);

  /** 툴팁을 거둔다 — 휠 리스너는 처음 한 번 붙으므로 ref 로 지금의 콜백을 부른다. */
  const hoverOut = useRef(() => {});
  hoverOut.current = () => p.onHover(null);

  /** 지금 끌고 있는 버튼 — 끌기는 한 번에 하나. 다른 버튼을 눌렀다 떼도 끝나지 않는다. */
  const gesture = useRef<number | null>(null);

  /**
   * 문서 단위 끌기 — 움직임 · 놓기를 받아 정리까지. 3px 안쪽은 클릭으로 본다. 누른 버튼을 뗄 때 끝난다(떼는 것을
   * 놓쳤으면 — 창 밖에서 뗐다 — 다음 움직임에서 버튼이 풀린 것을 보고 끝낸다).
   */
  const track = (e: RME, move: (ev: MouseEvent, first: boolean) => void, up: (moved: boolean, ev: MouseEvent) => void) => {
    if (gesture.current !== null) return;
    const btn = e.button;
    const mask = btn === 0 ? 1 : btn === 1 ? 4 : btn === 2 ? 2 : 0;
    gesture.current = btn;
    const sx = e.clientX;
    const sy = e.clientY;
    let moved = false;
    let done = false;
    const finish = (ev: MouseEvent) => {
      if (done) return;
      done = true;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      gesture.current = null;
      document.body.style.cursor = "";
      up(moved, ev);
    };
    const onMove = (ev: MouseEvent) => {
      if (mask && (ev.buttons & mask) === 0) {
        finish(ev);
        return;
      }
      if (!moved && Math.abs(ev.clientX - sx) < 3 && Math.abs(ev.clientY - sy) < 3) return;
      const first = !moved;
      moved = true;
      move(ev, first);
    };
    const onUp = (ev: MouseEvent) => {
      if (ev.button === btn) finish(ev);
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  };

  /** 화면을 끌어 옮긴다 — 지난 움직임에서 더한 만큼(시작점 기준이면 끄는 사이의 휠을 잃는다). */
  const panWith = (e: RME, up: (moved: boolean) => void) => {
    let lx = e.clientX;
    let ly = e.clientY;
    track(
      e,
      (ev, first) => {
        if (first) setPanning(true);
        const c = camRef.current;
        setCam({ ...c, panX: c.panX + ev.clientX - lx, panY: c.panY + ev.clientY - ly });
        lx = ev.clientX;
        ly = ev.clientY;
      },
      (moved) => {
        setPanning(false);
        up(moved);
      },
    );
  };

  // -- 오른쪽 버튼: 끌면 팬, 아니면 메뉴 ---------------------------------------------------
  /**
   * `contextmenu` 가 오는 때는 플랫폼마다 다르다 — Windows(WebView2)는 버튼을 뗀 **뒤**, Linux · macOS 는 누를 때.
   * 그래서 메뉴는 "끌지 않았다" 가 정해진 뒤에 연다: 누른 채로 왔으면 기억해 두었다가 뗄 때, 뗀 뒤에 왔으면 그때.
   * 누른 것도 뗀 것도 없이 오면 키보드(메뉴 키 · Shift+F10)다.
   */
  const right = useRef({ down: false, moved: false, at: 0, pending: false, target: null as MenuTarget | null, client: { x: 0, y: 0 } });

  const targetOf = (el: EventTarget | null, cx: number, cy: number): MenuTarget => {
    const h = el instanceof Element ? el : null;
    const edge = h?.closest("[data-edge]")?.getAttribute("data-edge");
    if (edge && docRef.current.edges.some((x) => x.id === edge)) return { kind: "edge", id: edge };
    const id = h?.closest("[data-node]")?.getAttribute("data-node");
    const n = id ? byIdRef.current.get(id) : undefined;
    if (n) {
      if (isTaskNode(n) && p.tasks.has(n.id)) return { kind: "task", id: n.id };
      if (isSubNode(n)) return { kind: "sub", id: n.id };
      if (isInk(n)) return { kind: "ink", id: n.id };
      if (isInlineNode(n)) return { kind: "inline", id: n.id };
      if (checkOf(n)) return { kind: "check", id: n.id };
      if (n.type === "group") return { kind: "group", id: n.id };
      if (n.type === "text") return { kind: "note", id: n.id };
      if (isImageNode(n)) return { kind: "image", id: n.id };
      return { kind: "other", id: n.id };
    }
    return { kind: "space", cat: categoryAt(docRef.current.nodes, toCanvas(cx, cy))?.id ?? null };
  };

  const openMenu = (target: MenuTarget, client: Pt) => {
    // 오른쪽 클릭한 것을 고른다 — 메뉴가 무엇에 대한 것인지 보이게. 고른 여럿 중 하나면 그 여럿의 메뉴.
    let t = target;
    if (t.kind === "edge") {
      p.setSelEdge(t.id);
    } else if (t.kind !== "space" && t.kind !== "multi") {
      if (selSet.has(t.id) && sel.length > 1) t = { kind: "multi", ids: sel };
      else if (!selSet.has(t.id)) p.setSel([t.id]);
    }
    p.onMenu(t, client, toCanvas(client.x, client.y));
  };

  /** 메뉴 키 · Shift+F10 — 고른 노드(하나 · 여럿) · 선의 메뉴를 그 가운데에, 없으면 화면 가운데의 빈 곳 메뉴. */
  const openKeyboardMenu = () => {
    const d = docRef.current;
    if (sel.length > 1) {
      const set = new Set(sel);
      const r = bounds(d.nodes.filter((n) => set.has(n.id)));
      if (r) {
        openMenu({ kind: "multi", ids: sel }, toClient({ x: r.x + r.w / 2, y: r.y + Math.min(r.h / 2, 40) }));
        return;
      }
    }
    const one = sel.length === 1 ? byIdRef.current.get(sel[0]) : undefined;
    if (one) {
      const c = toClient({ x: one.x + one.width / 2, y: one.y + Math.min(one.height / 2, 40) });
      openMenu(targetOf(boxRef.current?.querySelector(`[data-node="${CSS.escape(one.id)}"]`) ?? null, c.x, c.y), c);
      return;
    }
    const ed = p.selEdge ? d.edges.find((x) => x.id === p.selEdge) : undefined;
    const a = ed && byIdRef.current.get(ed.fromNode);
    const b = ed && byIdRef.current.get(ed.toNode);
    if (ed && a && b) {
      const c = toClient(edgePath(rectOf(a), rectOf(b), ed.fromSide, ed.toSide).mid);
      openMenu({ kind: "edge", id: ed.id }, c);
      return;
    }
    const r = boxRef.current?.getBoundingClientRect();
    const c = { x: (r?.left ?? 0) + (r?.width ?? 0) / 2, y: (r?.top ?? 0) + (r?.height ?? 0) / 2 };
    openMenu({ kind: "space", cat: categoryAt(d.nodes, toCanvas(c.x, c.y))?.id ?? null }, c);
  };

  /**
   * 오른쪽 · 가운데 버튼은 capture 에서 먼저 받는다 — 카드 · 선 · 이름표 위에서도 팬이 되게(자식은 이 버튼을 보지
   * 않는다). 다른 버튼으로 끄는 중에 누른 것은 무시한다.
   */
  const onDownCapture = (e: RME) => {
    p.onHover(null);
    const isRight = e.button === 2 || (e.button === 0 && e.ctrlKey && IS_MAC);
    // 선 도구 — 카드 · 영역 · 선 위에서도 획을 시작한다(자식은 이 누름을 보지 않는다).
    if (!isRight && e.button === 0 && tool === "pen" && !isField(e.target)) {
      e.preventDefault();
      e.stopPropagation();
      if (gesture.current !== null) return;
      boxRef.current?.focus({ preventScroll: true });
      setEdit(null);
      startInk(e);
      return;
    }
    if (!isRight && e.button !== 1) {
      if (gesture.current !== null) {
        e.preventDefault();
        e.stopPropagation();
      }
      return;
    }
    if (isField(e.target)) return;
    // 가운데 버튼의 자동 스크롤(WebView2)과, 자식의 선택 · 끌기를 막는다.
    e.preventDefault();
    e.stopPropagation();
    if (gesture.current !== null) return;
    // 포커스를 옮겨 고치던 메모 · 이름을 끝낸다(blur 가 저장한다).
    boxRef.current?.focus({ preventScroll: true });
    setEdit(null);
    const r = right.current;
    if (isRight) {
      r.down = true;
      r.moved = false;
      r.pending = false;
      r.target = targetOf(e.target, e.clientX, e.clientY);
      r.client = { x: e.clientX, y: e.clientY };
    }
    panWith(e, (moved) => {
      if (!isRight) return;
      r.down = false;
      r.moved = moved;
      if (r.pending) {
        r.pending = false;
        r.at = 0;
        if (!moved && r.target) openMenu(r.target, r.client);
      } else {
        r.at = performance.now();
      }
    });
  };

  const onContext = (e: RME) => {
    if (isField(e.target)) return;
    e.preventDefault();
    const r = right.current;
    if (r.down) {
      r.pending = true;
      return;
    }
    if (r.at && performance.now() - r.at < 800) {
      r.at = 0;
      if (!r.moved && r.target) openMenu(r.target, r.client);
      return;
    }
    openKeyboardMenu();
  };

  // -- 빈 곳 ---------------------------------------------------------------------
  const onBackDown = (e: RME) => {
    if (e.button !== 0) return;
    boxRef.current?.focus({ preventScroll: true });
    setEdit(null);
    const at = toCanvas(e.clientX, e.clientY);
    if (tool === "note") {
      addNote(at);
      return;
    }
    if (tool === "area") {
      track(
        e,
        (ev) => setDrag({ kind: "area", a: at, b: toCanvas(ev.clientX, ev.clientY) }),
        (moved, ev) => {
          setDrag(null);
          const b = toCanvas(ev.clientX, ev.clientY);
          const r = moved
            ? { x: Math.min(at.x, b.x), y: Math.min(at.y, b.y), w: Math.abs(b.x - at.x), h: Math.abs(b.y - at.y) }
            : { x: at.x - 200, y: at.y - 140, w: 400, h: 280 };
          addArea(r);
        },
      );
      return;
    }
    // 왼쪽 끌기 = 범위 선택. Ctrl(⌘) · Shift 를 누르고 있으면 지금 고른 것에 더한다. 끌지 않고 떼면 선택 해제.
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    const base = additive ? sel : [];
    track(
      e,
      (ev) => {
        const b = toCanvas(ev.clientX, ev.clientY);
        setDrag({ kind: "marquee", a: at, b });
        const hit = marqueeHits(docRef.current.nodes, normRect(at, b));
        p.setSel([...new Set([...base, ...hit])]);
      },
      (moved) => {
        setDrag(null);
        if (!moved && !additive) {
          p.setSel([]);
          p.setSelEdge(null);
        }
      },
    );
  };

  /** 자유선 한 획 — 끌었을 때만 노드 하나(점만 찍으면 없다). 도구는 선으로 남는다. */
  const startInk = (e: RME) => {
    const pts: Pt[] = [toCanvas(e.clientX, e.clientY)];
    const add = (ev: { clientX: number; clientY: number }) => {
      const q = toCanvas(ev.clientX, ev.clientY);
      const last = pts[pts.length - 1];
      if (Math.hypot(q.x - last.x, q.y - last.y) < INK_STEP_PX / camRef.current.zoom) return false;
      pts.push(q);
      return true;
    };
    track(
      e,
      (ev) => {
        if (add(ev)) setDrag({ kind: "ink", pts: pts.slice() });
      },
      (moved, ev) => {
        setDrag(null);
        if (!moved) return;
        add(ev);
        const line = simplifyStroke(pts, INK_EPS_PX / camRef.current.zoom);
        if (line.length < 2) return;
        const n = inkNode(line, p.inkWidth, p.color);
        p.begin();
        commit({ ...docRef.current, nodes: [...docRef.current.nodes, n] });
      },
    );
  };

  const addNote = (at: Pt) => {
    const n: CanvasNode = {
      id: newId(),
      type: "text",
      text: "",
      x: Math.round(at.x - NOTE_W / 2),
      y: Math.round(at.y - NOTE_H / 2),
      width: NOTE_W,
      height: NOTE_H,
      ...(p.color ? { color: p.color } : {}),
    };
    p.begin();
    commit({ ...docRef.current, nodes: [...docRef.current.nodes, n] });
    p.setSel([n.id]);
    p.setSelEdge(null);
    p.setTool("select");
    setEdit({ id: n.id, kind: "text" });
  };

  const addArea = (r: Rect) => {
    const n: CanvasNode = {
      id: newId(),
      type: "group",
      label: "영역",
      x: Math.round(r.x),
      y: Math.round(r.y),
      width: Math.round(Math.max(MIN.group[0], r.w)),
      height: Math.round(Math.max(MIN.group[1], r.h)),
      ...(p.color ? { color: p.color } : {}),
    };
    p.begin();
    // 영역은 맨 앞 — 그리는 순서가 곧 쌓는 순서라 카드 밑에 깔린다.
    commit({ ...docRef.current, nodes: [n, ...docRef.current.nodes] });
    p.setSel([n.id]);
    p.setSelEdge(null);
    p.setTool("select");
    setEdit({ id: n.id, kind: "label" });
  };

  /** 체크리스트 카드 — 카테고리 영역 안이면 그 열에 들어간다. 곧바로 첫 항목을 적는다. */
  const addCheck = (at: Pt, mode: CheckMode) => {
    const n = checkNode(mode, at);
    p.begin();
    commit(dropCard(docRef.current, n, at));
    p.setSel([n.id]);
    p.setSelEdge(null);
    p.setTool("select");
    setEdit({ id: n.id, kind: "check" });
  };

  /** 체크리스트 고치기를 마쳤다 — 빈 항목은 걷고, 항목도 제목도 없으면 카드를 걷는다. */
  const doneCheck = (n: CanvasNode, d: { mode: CheckMode; title: string; items: { text: string; done: boolean }[] }) => {
    setEdit(null);
    const cur = docRef.current.nodes.find((x) => x.id === n.id);
    if (!cur) return;
    if (!d.items.length && !d.title.trim()) {
      p.begin();
      commit({
        ...docRef.current,
        nodes: docRef.current.nodes.filter((x) => x.id !== n.id),
        edges: docRef.current.edges.filter((x) => x.fromNode !== n.id && x.toNode !== n.id),
      });
      p.setSel(sel.filter((x) => x !== n.id));
      return;
    }
    const next = withCheck(cur, d);
    if (next.text === cur.text && next.height === cur.height) return;
    p.begin();
    patchNode(n.id, { text: next.text, height: next.height });
  };

  useImperativeHandle(p.handle, () => ({
    addNoteAt: addNote,
    addAreaAt: (at) => addArea({ x: at.x - 200, y: at.y - 140, w: 400, h: 280 }),
    addCheckAt: addCheck,
    edit: (id) => {
      const n = byIdRef.current.get(id);
      if (n && checkOf(n)) setEdit({ id, kind: "check" });
      else if (n?.type === "text") setEdit({ id, kind: "text" });
      else if (n?.type === "group") setEdit({ id, kind: "label" });
    },
    editEdge: (id) => setEdit({ id, kind: "edge" }),
  }));

  // -- 노드 ----------------------------------------------------------------------
  const onNodeDown = (e: RME, n: CanvasNode) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    boxRef.current?.focus({ preventScroll: true });
    if (edit?.id === n.id) return;
    setEdit(null);
    p.setSelEdge(null);
    if (tool !== "select") p.setTool("select");
    // Ctrl(⌘) · Shift+클릭 = 지금 고른 것은 그대로 두고 이것만 넣기 · 빼기(끌지 않는다).
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      p.setSel(selSet.has(n.id) ? sel.filter((x) => x !== n.id) : [...sel, n.id]);
      return;
    }
    const already = selSet.has(n.id);
    const ids = already ? sel : [n.id];
    if (!already) p.setSel(ids);
    // 영역을 옮기면 안에 든 것도, 업무 카드를 옮기면 그 서브업무 카드도 함께.
    const d0 = docRef.current;
    const moving = movingSet(d0, ids);
    const start = new Map(d0.nodes.filter((x) => moving.has(x.id)).map((x) => [x.id, { x: x.x, y: x.y }]));
    track(
      e,
      (ev, first) => {
        if (first) {
          p.begin();
          document.body.style.cursor = "grabbing";
        }
        const z = camRef.current.zoom;
        const dx = (ev.clientX - e.clientX) / z;
        const dy = (ev.clientY - e.clientY) / z;
        commit({
          ...docRef.current,
          nodes: docRef.current.nodes.map((x) => {
            const s = start.get(x.id);
            return s ? { ...x, x: Math.round(s.x + dx), y: Math.round(s.y + dy) } : x;
          }),
        });
      },
      (moved) => {
        // 고른 여럿 중 하나를 끌지 않고 눌렀다 — 그것 하나만 남긴다.
        if (!moved && already && sel.length > 1) p.setSel([n.id]);
      },
    );
  };

  /** 크기 — 변은 한 방향, 모서리는 둘 다. 왼쪽 · 위쪽은 반대 변을 붙박는다(`resizeRect`). */
  const onResizeDown = (e: RME, n: CanvasNode, dir: Dir) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const min = isImageNode(n) ? MIN_IMAGE : (MIN[n.type] ?? MIN.text);
    const start = rectOf(n);
    const sx = e.clientX;
    const sy = e.clientY;
    track(
      e,
      (ev, first) => {
        if (first) {
          p.begin();
          document.body.style.cursor = CURSOR[dir];
        }
        const z = camRef.current.zoom;
        // Shift 를 누르고 있는 동안은 처음 비율을 지킨다 — 끄는 중에 누르고 떼도 그때부터 따른다.
        const r = resizeRect(start, dir, (ev.clientX - sx) / z, (ev.clientY - sy) / z, min, ev.shiftKey);
        patchNode(n.id, { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.w), height: Math.round(r.h) });
      },
      () => {},
    );
  };

  /**
   * 선 끝이 붙을 곳 — 자석(가까운 카드의 가까운 변). 서브업무 카드 · `except`(반대쪽 끝 노드)는 빼고, 카드가 없으면
   * 포인터 밑의 영역 이름표.
   */
  const magnet = (ev: { clientX: number; clientY: number }, except: string): Snap | null => {
    const pt = toCanvas(ev.clientX, ev.clientY);
    const nodes = docRef.current.nodes;
    const hit = snapTarget(nodes, pt, SNAP_PX / camRef.current.zoom, (n) => canLink(n) && n.id !== except);
    if (hit) return hit;
    const gid = document.elementFromPoint(ev.clientX, ev.clientY)?.closest("[data-group-label]")?.getAttribute("data-node");
    const g = gid && gid !== except ? byIdRef.current.get(gid) : undefined;
    return g ? { id: g.id, side: nearestSide(rectOf(g), pt) } : null;
  };

  /** 선 끌기 — 다른 노드 가까이 놓으면 잇는다(자석). 놓은 자리에서 가장 가까운 변이 도착 변. */
  const startEdge = (e: RME, from: string, side?: Side) => {
    e.stopPropagation();
    const a0 = docRef.current.nodes.find((x) => x.id === from);
    if (!a0) return;
    if (!canLink(a0)) {
      p.onNoLink();
      return;
    }
    const at = toCanvas(e.clientX, e.clientY);
    setDrag({ kind: "edge", from, side, at, snap: null });
    track(
      e,
      (ev) => setDrag({ kind: "edge", from, side, at: toCanvas(ev.clientX, ev.clientY), snap: magnet(ev, from) }),
      (_moved, ev) => {
        setDrag(null);
        const snap = magnet(ev, from);
        const a = docRef.current.nodes.find((x) => x.id === from);
        const b = snap ? docRef.current.nodes.find((x) => x.id === snap.id) : undefined;
        if (!a || !b || !snap || a.id === b.id) return;
        const [fs] = autoSides(rectOf(a), rectOf(b));
        const edgeNew: CanvasEdge = {
          id: newId(),
          fromNode: a.id,
          fromSide: side ?? fs,
          toNode: b.id,
          toSide: snap.side,
          toEnd: "arrow",
          ...(p.color ? { color: p.color } : {}),
        };
        p.begin();
        commit({ ...docRef.current, edges: [...docRef.current.edges, edgeNew] });
        p.setSel([]);
        p.setSelEdge(edgeNew.id);
      },
    );
  };

  /** 고른 선의 한쪽 끝을 끌어 다른 노드에 다시 잇는다. 붙을 곳 없이 놓거나 Esc 면 그대로. */
  const startReattach = (e: RME, ed: CanvasEdge, end: "from" | "to") => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const fixed = end === "from" ? ed.toNode : ed.fromNode;
    let cancelled = false;
    const onKey = (k: KeyboardEvent) => {
      if (k.key !== "Escape") return;
      k.preventDefault();
      k.stopPropagation();
      cancelled = true;
      setDrag(null);
    };
    window.addEventListener("keydown", onKey, true);
    track(
      e,
      (ev, first) => {
        if (cancelled) return;
        if (first) document.body.style.cursor = "grabbing";
        setDrag({ kind: "reattach", edge: ed.id, end, at: toCanvas(ev.clientX, ev.clientY), snap: magnet(ev, fixed) });
      },
      (moved, ev) => {
        window.removeEventListener("keydown", onKey, true);
        setDrag(null);
        if (cancelled || !moved) return;
        const snap = magnet(ev, fixed);
        const cur = docRef.current.edges.find((x) => x.id === ed.id);
        if (!snap || !cur) return;
        const next: CanvasEdge =
          end === "from" ? { ...cur, fromNode: snap.id, fromSide: snap.side } : { ...cur, toNode: snap.id, toSide: snap.side };
        if (next.fromNode === next.toNode) return;
        if (next.fromNode === cur.fromNode && next.toNode === cur.toNode && next.fromSide === cur.fromSide && next.toSide === cur.toSide)
          return;
        p.begin();
        commit({ ...docRef.current, edges: docRef.current.edges.map((x) => (x.id === cur.id ? next : x)) });
        p.setSelEdge(cur.id);
      },
    );
  };

  const onNodeDouble = (e: RME, n: CanvasNode) => {
    e.stopPropagation();
    const t = p.tasks.get(n.id);
    if (t) {
      p.onOpenTask(t);
      return;
    }
    if (isSubNode(n)) {
      p.onOpenSub(n.id);
      return;
    }
    if (isInlineNode(n)) {
      p.onInlineDetail(n.id);
      return;
    }
    if (checkOf(n)) {
      setEdit({ id: n.id, kind: "check" });
      return;
    }
    if (n.type === "text") setEdit({ id: n.id, kind: "text" });
    else if (n.type === "group") setEdit({ id: n.id, kind: "label" });
  };

  // -- 키보드 ----------------------------------------------------------------------
  const onKey = (e: React.KeyboardEvent) => {
    // 메뉴 · 팝오버가 먼저 받은 Esc 등은 두 번 쓰지 않는다.
    if (edit || e.defaultPrevented) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey) p.redo();
      else p.undo();
      return;
    }
    if (mod && e.key.toLowerCase() === "y") {
      e.preventDefault();
      p.redo();
      return;
    }
    if (mod && e.key.toLowerCase() === "a") {
      e.preventDefault();
      p.setSel(doc.nodes.map((n) => n.id));
      return;
    }
    // 메모 전체 굵게 — 한글 자판이어도 듣게 키 자리(`code`)로. 글 일부의 굵게는 고치는 창이 받는다(`NoteEditor`).
    if (mod && !e.shiftKey && !e.altKey && e.code === "KeyB") {
      e.preventDefault();
      p.onBold?.();
      return;
    }
    // 겹침 순서 — 자판 배열과 무관하게 키 자리(`code`)로.
    if (mod && (e.code === "BracketRight" || e.code === "BracketLeft")) {
      e.preventDefault();
      if (!sel.length) return;
      const op: StackOp = e.code === "BracketRight" ? (e.shiftKey ? "front" : "forward") : e.shiftKey ? "back" : "backward";
      const next = restack(docRef.current, sel, op);
      if (next === docRef.current) return;
      p.begin();
      commit(next);
      return;
    }
    if (!mod && !e.altKey && ARROWS[e.key] && sel.length) {
      e.preventDefault();
      const [ux, uy] = ARROWS[e.key];
      const step = e.shiftKey ? NUDGE_BIG : NUDGE;
      const now = performance.now();
      if (now - nudgeAt.current > NUDGE_MS) p.begin();
      nudgeAt.current = now;
      commit(translate(docRef.current, movingSet(docRef.current, sel), ux * step, uy * step));
      return;
    }
    if (!mod && !e.altKey) {
      const k = e.key.toLowerCase();
      const hot: Record<string, Tool> = { v: "select", n: "note", a: "area", l: "pen" };
      if (hot[k]) {
        e.preventDefault();
        // 켜 둔 도구를 다시 누르면 끈다(선택으로).
        p.setTool(tool === hot[k] ? "select" : hot[k]);
        return;
      }
    }
    if (e.key === "Escape") {
      if (tool !== "select" || sel.length || p.selEdge) {
        e.preventDefault();
        p.setTool("select");
        p.setSel([]);
        p.setSelEdge(null);
      }
      return;
    }
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      removeSelected();
    }
  };

  /** 마지막으로 화살표로 옮긴 때 — 연달아 누르면 되돌리기 지점을 다시 찍지 않는다. */
  const nudgeAt = useRef(0);

  const removeSelected = () => {
    const d0 = docRef.current;
    if (p.selEdge) {
      p.begin();
      commit({ ...d0, edges: d0.edges.filter((x) => x.id !== p.selEdge) });
      p.setSelEdge(null);
      return;
    }
    if (!sel.length) return;
    const doomed = new Set(sel.filter((id) => !isTaskNode({ id })));
    if (doomed.size < sel.length) p.onTaskDelete();
    if (!doomed.size) return;
    p.begin();
    commit({
      ...d0,
      nodes: d0.nodes.filter((n) => !doomed.has(n.id)),
      edges: d0.edges.filter((x) => !doomed.has(x.fromNode) && !doomed.has(x.toNode)),
    });
    p.setSel(sel.filter((id) => !doomed.has(id)));
    const subs = [...doomed].filter((id) => isSubNode({ id })).length;
    if (subs) p.onSubsHidden(subs);
  };

  /** 마지막 포인터 자리(화면 좌표) — 붙인 그림을 놓을 곳. 캔버스를 떠나면 비운다(그때는 화면 가운데). */
  const pointer = useRef<Pt | null>(null);
  const onPaste = (e: React.ClipboardEvent) => {
    if (isField(e.target) || edit) return;
    const img = clipboardImage(e.clipboardData);
    if (!img) return;
    e.preventDefault();
    const r = boxRef.current?.getBoundingClientRect();
    const c = pointer.current ?? { x: (r?.left ?? 0) + (r?.width ?? 0) / 2, y: (r?.top ?? 0) + (r?.height ?? 0) / 2 };
    p.onPasteImage(img, toCanvas(c.x, c.y));
  };

  // 지워진 것을 고치던 중이면 그만둔다(되돌리기 등).
  useLayoutEffect(() => {
    if (edit && edit.kind !== "edge" && !byId.has(edit.id)) setEdit(null);
  }, [edit, byId]);

  // -- 그리기 ----------------------------------------------------------------------
  const groups = doc.nodes.filter((n) => n.type === "group");
  const cards = doc.nodes.filter((n) => n.type !== "group");
  const inv = 1 / cam.zoom;

  // 선을 그릴 SVG 의 자리 — 내용 전체를 덮는다(밖으로 넘친 선은 눌리지 않는다).
  const box = useMemo(() => {
    const all = doc.nodes;
    if (!all.length) return { x: 0, y: 0, w: 1, h: 1 };
    const xs = all.flatMap((n) => [n.x, n.x + n.width]);
    const ys = all.flatMap((n) => [n.y, n.y + n.height]);
    const x = Math.min(...xs) - 400;
    const y = Math.min(...ys) - 400;
    return { x, y, w: Math.max(...xs) + 400 - x, h: Math.max(...ys) + 400 - y };
  }, [doc.nodes]);

  const edgeShapes = doc.edges
    .map((ed) => {
      const a = byId.get(ed.fromNode);
      const b = byId.get(ed.toNode);
      if (!a || !b) return null;
      return { ed, ...edgePath(rectOf(a), rectOf(b), ed.fromSide, ed.toSide) };
    })
    .filter((x): x is NonNullable<typeof x> => !!x);

  /** 서브업무 카드 ↔ 부모 업무 카드의 점선 끈 — 그리기만 한다(파일의 선이 아니다). */
  const tethers = cards
    .map((n) => {
      const sub = parseSubId(n.id);
      const parent = sub && byId.get(`${TASK_PREFIX}${sub.taskId}`);
      if (!parent) return null;
      return { id: n.id, d: edgePath(rectOf(parent), rectOf(n)).d };
    })
    .filter((x): x is NonNullable<typeof x> => !!x);

  /** 끄는 중인 선(새 선 · 다시 잇기)의 미리보기 — 자석에 붙었으면 그 변까지 곡선, 아니면 포인터까지 직선. */
  const preview = (() => {
    if (drag?.kind !== "edge" && drag?.kind !== "reattach") return null;
    if (drag.kind === "edge") {
      const a = byId.get(drag.from);
      if (!a) return null;
      const t = drag.snap && byId.get(drag.snap.id);
      if (t) return edgePath(rectOf(a), rectOf(t), drag.side, drag.snap!.side).d;
      const r = rectOf(a);
      const o = sidePoint(r, drag.side ?? autoSides(r, { x: drag.at.x, y: drag.at.y, w: 0, h: 0 })[0]);
      return `M${r2(o.x)},${r2(o.y)} L${r2(drag.at.x)},${r2(drag.at.y)}`;
    }
    const ed = doc.edges.find((x) => x.id === drag.edge);
    if (!ed) return null;
    const fixed = byId.get(drag.end === "from" ? ed.toNode : ed.fromNode);
    if (!fixed) return null;
    const fixedSide = drag.end === "from" ? ed.toSide : ed.fromSide;
    const t = drag.snap && byId.get(drag.snap.id);
    if (t) {
      return drag.end === "from"
        ? edgePath(rectOf(t), rectOf(fixed), drag.snap!.side, fixedSide).d
        : edgePath(rectOf(fixed), rectOf(t), fixedSide, drag.snap!.side).d;
    }
    const r = rectOf(fixed);
    const o = sidePoint(r, fixedSide ?? autoSides(r, { x: drag.at.x, y: drag.at.y, w: 0, h: 0 })[0]);
    return `M${r2(o.x)},${r2(o.y)} L${r2(drag.at.x)},${r2(drag.at.y)}`;
  })();
  const snapNow = drag && (drag.kind === "edge" || drag.kind === "reattach") ? drag.snap : null;
  const snapPoint = (() => {
    const n = snapNow && byId.get(snapNow.id);
    return n && snapNow ? sidePoint(rectOf(n), snapNow.side) : null;
  })();
  const reattaching = drag?.kind === "reattach" ? drag.edge : null;

  const dragRect = drag && (drag.kind === "marquee" || drag.kind === "area") ? normRect(drag.a, drag.b) : null;
  const handleSize = 12 * Math.min(2, Math.max(1, inv));

  return (
    <div
      ref={boxRef}
      tabIndex={0}
      role="application"
      aria-label="업무 보드 캔버스"
      onMouseDownCapture={onDownCapture}
      onMouseDown={onBackDown}
      onContextMenu={onContext}
      onDoubleClick={(e) => {
        if (tool === "select" && e.button === 0) addNote(toCanvas(e.clientX, e.clientY));
      }}
      onKeyDown={onKey}
      onPaste={onPaste}
      onMouseMove={(e) => {
        pointer.current = { x: e.clientX, y: e.clientY };
      }}
      onMouseLeave={() => {
        pointer.current = null;
      }}
      style={{
        position: "relative",
        flex: 1,
        minHeight: 0,
        overflow: "hidden",
        outline: "none",
        cursor: panning ? "grabbing" : tool === "note" ? "copy" : tool === "area" || tool === "pen" ? "crosshair" : "default",
        background: "#fbfaf7",
        backgroundImage: "radial-gradient(#e2ded6 1px,transparent 1px)",
        // 점 격자도 카메라를 따라간다 — 서 있으면 팬이 "카드가 움직인다" 로 읽힌다.
        backgroundSize: `${r2(22 * cam.zoom)}px ${r2(22 * cam.zoom)}px`,
        backgroundPosition: `${r2(cam.panX)}px ${r2(cam.panY)}px`,
        userSelect: "none",
      }}
    >
      <div
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          transformOrigin: "0 0",
          transform: `translate(${r2(cam.panX)}px, ${r2(cam.panY)}px) scale(${cam.zoom})`,
        }}
      >
        {p.arrange?.ghosts.map((g, k) => (
          <div
            key={`ghost${k}`}
            className={g.box ? "cf-arrange-ghost box" : "cf-arrange-ghost"}
            style={{ left: g.x, top: g.y, width: g.w, height: g.h, opacity: p.arrange?.ghostsOut ? 0 : 1 }}
          />
        ))}
        {groups.map((n) => (
          <GroupNode
            key={n.id}
            fx={groupFx(p.arrange?.nodes.get(n.id))}
            n={n}
            selected={selSet.has(n.id)}
            snap={snapNow?.id === n.id}
            editing={edit?.id === n.id && edit.kind === "label"}
            onDown={(e) => onNodeDown(e, n)}
            onDouble={(e) => onNodeDouble(e, n)}
            onLabel={(label) => {
              setEdit(null);
              if (label !== (n.label ?? "")) {
                p.begin();
                patchNode(n.id, { label });
              }
            }}
            onResize={(e, dir) => onResizeDown(e, n, dir)}
            inv={inv}
          />
        ))}

        <svg
          width={box.w}
          height={box.h}
          style={{ position: "absolute", left: box.x, top: box.y, overflow: "visible", pointerEvents: "none" }}
        >
          <g transform={`translate(${-box.x},${-box.y})`}>
            {tethers.map((t) => (
              <path key={`t${t.id}`} d={t.d} stroke="#b5afa2" strokeWidth={1.4} strokeDasharray="3 4" fill="none" />
            ))}
            {edgeShapes.map(({ ed, d, from, to, c1, c2 }) => {
              const on = p.selEdge === ed.id;
              const col = on ? "#3a6fd8" : (colorOf(ed.color)?.bd ?? "#9a958b");
              return (
                <g key={ed.id} style={{ opacity: reattaching === ed.id ? 0.3 : 1 }}>
                  <path
                    data-edge={ed.id}
                    d={d}
                    stroke="transparent"
                    strokeWidth={14 * Math.max(1, inv * 0.8)}
                    fill="none"
                    style={{ pointerEvents: "stroke", cursor: "pointer" }}
                    onMouseDown={(e) => {
                      if (e.button !== 0) return;
                      e.stopPropagation();
                      boxRef.current?.focus({ preventScroll: true });
                      p.setSel([]);
                      p.setSelEdge(ed.id);
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      setEdit({ id: ed.id, kind: "edge" });
                    }}
                  />
                  {p.arrange?.glow.has(ed.id) && (
                    <path className="cf-arrange-glow" d={d} stroke="#3a6fd8" strokeWidth={7} strokeLinecap="round" strokeOpacity={0} fill="none" />
                  )}
                  <path d={d} stroke={col} strokeWidth={on ? 2.5 : 1.8} fill="none" />
                  {(ed.toEnd ?? "arrow") === "arrow" && <polygon points={arrowHead(to, c2)} fill={col} />}
                  {ed.fromEnd === "arrow" && <polygon points={arrowHead(from, c1)} fill={col} />}
                </g>
              );
            })}
            {preview && <path d={preview} stroke="#3a6fd8" strokeWidth={2} strokeDasharray="6 4" fill="none" />}
            {snapPoint && (
              <circle cx={snapPoint.x} cy={snapPoint.y} r={6 * Math.min(2, Math.max(1, inv))} fill="#3a6fd8" fillOpacity={0.25} stroke="#3a6fd8" strokeWidth={1.5} />
            )}
          </g>
        </svg>

        {edgeShapes.map(({ ed, mid }) =>
          edit?.kind === "edge" && edit.id === ed.id ? (
            <InlineInput
              key={`l${ed.id}`}
              at={mid}
              value={ed.label ?? ""}
              onDone={(v) => {
                setEdit(null);
                if (v === (ed.label ?? "")) return;
                p.begin();
                commit({
                  ...docRef.current,
                  edges: docRef.current.edges.map((x) => (x.id === ed.id ? withLabel(x, v) : x)),
                });
              }}
            />
          ) : ed.label ? (
            <div
              key={`l${ed.id}`}
              data-edge={ed.id}
              onMouseDown={(e) => {
                if (e.button !== 0) return;
                e.stopPropagation();
                p.setSel([]);
                p.setSelEdge(ed.id);
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                setEdit({ id: ed.id, kind: "edge" });
              }}
              style={{
                position: "absolute",
                left: mid.x,
                top: mid.y,
                transform: "translate(-50%,-50%)",
                background: "#fbfaf7",
                padding: "1px 6px",
                borderRadius: 4,
                fontSize: 12,
                color: p.selEdge === ed.id ? "#2f5cbb" : "#4e4a43",
                whiteSpace: "nowrap",
                cursor: "pointer",
                opacity: reattaching === ed.id ? 0.3 : 1,
              }}
            >
              {ed.label}
            </div>
          ) : null,
        )}

        {cards.map((n) => {
          const selected = selSet.has(n.id);
          if (isInk(n)) return <InkShape key={n.id} n={n} selected={selected} inv={inv} onDown={(e) => onNodeDown(e, n)} />;
          const t = p.tasks.get(n.id);
          const sub = parseSubId(n.id);
          const parent = sub ? p.tasks.get(`${TASK_PREFIX}${sub.taskId}`) : undefined;
          const inline = isInlineNode(n);
          const chk = !t && !sub && !inline ? checkOf(n) : null;
          const img = !t && !sub && isImageNode(n);
          const nowAt = p.now.get(n.id);
          const dim = t ? p.dimmed(t) : parent ? p.dimmed(parent) : false;
          return (
            <Fragment key={n.id}>
            {nowAt !== undefined && <NowRing n={n} inv={inv} dim={dim} />}
            <NodeShell
              now={nowAt}
              n={n}
              sub={!!sub}
              inline={inline}
              check={!!chk}
              image={img}
              reg={p.reg.get(n.id)}
              due={dueOf(n)}
              done={doneOf(n) && markable(n) && edit?.id !== n.id}
              marked={!!t && t.highlight && normalizeStatus(t.status) === "in-progress"}
              selected={selected}
              snap={snapNow?.id === n.id}
              fresh={p.fresh.has(n.id)}
              fx={cardFx(p.arrange?.nodes.get(n.id))}
              dim={dim}
              onDown={(e) => onNodeDown(e, n)}
              onDouble={(e) => onNodeDouble(e, n)}
              onEnter={() => {
                setHover(n.id);
                if (inline && !drag && !panning) p.onHover(n.id);
              }}
              onLeave={() => {
                setHover(null);
                if (inline) p.onHover(null);
              }}
              onResize={(e, dir) => onResizeDown(e, n, dir)}
              inv={inv}
            >
              {t ? (
                <TaskCard t={t} onStatus={p.onStatus} onCategory={p.onCategory} />
              ) : inline ? (
                p.renderInline(n)
              ) : sub ? (
                <SubCard title={subTitle(sub.rel)} parent={parent?.title} info={p.subInfo.get(n.id)} />
              ) : chk ? (
                edit?.id === n.id && edit.kind === "check" ? (
                  <ChecklistEditor data={chk} onDone={(d) => doneCheck(n, d)} />
                ) : (
                  <ChecklistBody
                    n={n}
                    data={chk}
                    onToggle={(i) => {
                      const cur = docRef.current.nodes.find((x) => x.id === n.id);
                      if (!cur) return;
                      p.begin();
                      patchNode(n.id, { text: toggleCheck(cur, i).text });
                    }}
                  />
                )
              ) : img ? (
                <ImageBody src={p.imageSrc(n.file ?? "")} file={n.file ?? ""} />
              ) : n.type === "text" ? (
                edit?.id === n.id && edit.kind === "text" ? (
                  <NoteEditor
                    font={noteFont(n)}
                    value={n.text ?? ""}
                    onDone={(v) => {
                      setEdit(null);
                      if (v !== (n.text ?? "")) {
                        p.begin();
                        patchNode(n.id, { text: v });
                      }
                    }}
                  />
                ) : (
                  <NoteBody n={n} />
                )
              ) : (
                <OtherBody n={n} />
              )}
            </NodeShell>
            </Fragment>
          );
        })}

        {/* 선 잇기 점 — 올린 카드의 네 변, 테두리 바로 바깥(변의 크기 손잡이와 겹치지 않게). 선 도구면 카드 어디서든. */}
        {hover &&
          !drag &&
          !panning &&
          tool === "select" &&
          (() => {
            const n = byId.get(hover);
            if (!n || edit?.id === n.id || !canLink(n)) return null;
            const s = 11 * Math.min(2.2, Math.max(1, inv));
            const off = 4 * inv + s / 2 + 3 * inv;
            return SIDES.map((side) => {
              const pt = sidePoint(rectOf(n), side);
              const [ox, oy] = OUT[side];
              return (
                <div
                  key={side}
                  title="끌어서 다른 카드 가까이 놓으면 선"
                  onMouseEnter={() => setHover(n.id)}
                  onMouseLeave={() => setHover(null)}
                  onMouseDown={(e) => {
                    if (e.button !== 0) return;
                    startEdge(e, n.id, side);
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                  style={{
                    position: "absolute",
                    left: pt.x + ox * off - s / 2,
                    top: pt.y + oy * off - s / 2,
                    width: s,
                    height: s,
                    borderRadius: "50%",
                    boxSizing: "border-box",
                    background: "#fff",
                    border: `${Math.max(1.5, 1.5 * inv)}px solid #3a6fd8`,
                    cursor: "crosshair",
                    zIndex: 4,
                  }}
                />
              );
            });
          })()}

        {/* 고른 선의 양 끝 — 끌어서 다른 카드에 다시 잇는다. */}
        {!drag &&
          edgeShapes
            .filter(({ ed }) => ed.id === p.selEdge)
            .flatMap(({ ed, from, to }) =>
              (["from", "to"] as const).map((end) => {
                const pt = end === "from" ? from : to;
                return (
                  <div
                    key={`${ed.id}-${end}`}
                    data-edge={ed.id}
                    title="끌어서 다른 카드에 다시 잇기"
                    onMouseDown={(e) => startReattach(e, ed, end)}
                    onDoubleClick={(e) => e.stopPropagation()}
                    style={{
                      position: "absolute",
                      left: pt.x - handleSize / 2,
                      top: pt.y - handleSize / 2,
                      width: handleSize,
                      height: handleSize,
                      borderRadius: "50%",
                      boxSizing: "border-box",
                      background: "#3a6fd8",
                      border: `${Math.max(2, 2 * inv)}px solid #fff`,
                      boxShadow: "0 0 0 1px #3a6fd8",
                      cursor: "grab",
                      zIndex: 5,
                    }}
                  />
                );
              }),
            )}

        {drag?.kind === "ink" && (
          <svg width={1} height={1} style={{ position: "absolute", left: 0, top: 0, overflow: "visible", pointerEvents: "none", zIndex: 6 }}>
            <path
              d={inkPath(drag.pts)}
              stroke={colorOf(p.color)?.bd ?? INK_COLOR}
              strokeWidth={p.inkWidth}
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="none"
            />
          </svg>
        )}

        {dragRect && (
          <div
            style={{
              position: "absolute",
              left: dragRect.x,
              top: dragRect.y,
              width: dragRect.w,
              height: dragRect.h,
              border: `${1.5 * inv}px dashed #3a6fd8`,
              background: drag?.kind === "area" ? "rgba(58,111,216,.06)" : "rgba(58,111,216,.04)",
              borderRadius: drag?.kind === "area" ? 8 : 2,
              pointerEvents: "none",
            }}
          />
        )}
      </div>
    </div>
  );
}

function normRect(a: Pt, b: Pt): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
}

function withLabel(e: CanvasEdge, v: string): CanvasEdge {
  const next = { ...e };
  if (v.trim()) next.label = v.trim();
  else delete next.label;
  return next;
}

// ---- 노드 껍데기 ------------------------------------------------------------------

/**
 * 크기 손잡이 — 네 변의 투명 띠와 네 모서리의 사각. 띠는 작은 카드를 다 덮지 않게 한 변의 1/4 까지만 두껍고,
 * 모서리 앞에서 멈춘다(모서리가 위). 영역은 몸통이 눌리지 않으므로(`pointerEvents: none`) 손잡이마다 켠다.
 */
function Handles({ onDown, inv, w, h }: { onDown: (e: RME, dir: Dir) => void; inv: number; w: number; h: number }) {
  const s = 12 * Math.min(2, Math.max(1, inv));
  const t = Math.max(2, Math.min(8 * inv, w / 4, h / 4));
  const part = (dir: Dir, style: CSSProperties, visible: boolean) => (
    <div
      key={dir}
      title={visible ? "끌어서 크기 바꾸기" : undefined}
      onMouseDown={(e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        onDown(e, dir);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      style={{
        position: "absolute",
        cursor: CURSOR[dir],
        pointerEvents: "auto",
        zIndex: visible ? 4 : 3,
        ...(visible
          ? {
              width: s,
              height: s,
              boxSizing: "border-box",
              borderRadius: 3,
              background: "#fff",
              border: `${Math.max(1.5, 1.5 * inv)}px solid #3a6fd8`,
            }
          : {}),
        ...style,
      }}
    />
  );
  return (
    <>
      {part("n", { left: s / 2, right: s / 2, top: -t / 2, height: t }, false)}
      {part("s", { left: s / 2, right: s / 2, bottom: -t / 2, height: t }, false)}
      {part("w", { top: s / 2, bottom: s / 2, left: -t / 2, width: t }, false)}
      {part("e", { top: s / 2, bottom: s / 2, right: -t / 2, width: t }, false)}
      {part("nw", { left: -s / 2, top: -s / 2 }, true)}
      {part("ne", { right: -s / 2, top: -s / 2 }, true)}
      {part("sw", { left: -s / 2, bottom: -s / 2 }, true)}
      {part("se", { right: -s / 2, bottom: -s / 2 }, true)}
    </>
  );
}

function NodeShell({
  n,
  sub,
  inline,
  check,
  image,
  reg,
  due,
  done,
  marked,
  now,
  selected,
  snap,
  fresh,
  fx,
  dim,
  onDown,
  onDouble,
  onEnter,
  onLeave,
  onResize,
  inv,
  children,
}: {
  n: CanvasNode;
  sub: boolean;
  /** 인라인 템플릿 카드 — 텍스트 노드지만 메모처럼 칠하지 않는다. */
  inline: boolean;
  /** 체크리스트 카드 — 텍스트 노드지만 메모처럼 칠하지 않는다. */
  check: boolean;
  image: boolean;
  /** 오늘의 한일 등록 상태 — 위 테두리 왼쪽의 작은 표. */
  reg: RegState | undefined;
  /** 예정일 — 위 테두리 오른쪽의 빨간 상자. */
  due: string | null;
  /** 완료 표시 — 사선 한 줄 · 내용을 흐리게. 위 테두리의 표는 흐리지 않는다. */
  done: boolean;
  /** 강조한 진행 중 업무 — 금색 테두리 + 바깥 고리 한 겹(제목 형광펜과 같은 규칙: `TaskCard` 의 `marked`). */
  marked: boolean;
  /** 지금 하는 업무의 순번(1부터) — 아래 테두리의 표. 고리는 카드 앞의 형제(`NowRing`)가 그린다. */
  now?: number;
  selected: boolean;
  /** 끄는 선의 끝이 여기에 붙는다. */
  snap: boolean;
  fresh: boolean;
  /** 배치 애니메이션의 단계 — CSS 가 `data-arrange` 로 그림자 · 튐을 그린다. */
  fx?: "think" | "lift" | "land";
  dim: boolean;
  onDown: (e: RME) => void;
  onDouble: (e: RME) => void;
  onEnter: () => void;
  onLeave: () => void;
  onResize: (e: RME, dir: Dir) => void;
  inv: number;
  children: ReactNode;
}) {
  const c = colorOf(n.color);
  const note = n.type === "text" && !inline && !check;
  const bd =
    selected || snap
      ? "#3a6fd8"
      : marked
        ? MARK.ring
        : (c?.bd ?? (note ? "#e8dfb8" : sub ? "#d3dcef" : inline ? "#c9d7f2" : check ? "#cfe5d7" : image ? "#e2ddd3" : "#ddd8cf"));
  const shadow = snap
    ? "0 0 0 4px rgba(58,111,216,.28)"
    : fresh
      ? "0 0 0 4px rgba(58,111,216,.25), 0 4px 14px rgba(35,33,30,.12)"
      : selected
        ? "0 6px 18px rgba(35,33,30,.14)"
        : "0 1px 3px rgba(35,33,30,.08)";
  return (
    <div
      data-node={n.id}
      data-arrange={fx}
      className={fresh ? "cf-enter" : undefined}
      onMouseDown={onDown}
      onDoubleClick={onDouble}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      style={{
        position: "absolute",
        left: n.x,
        top: n.y,
        width: n.width,
        height: n.height,
        boxSizing: "border-box",
        borderRadius: 7,
        background: note
          ? (c?.bg ?? "#fffdf5")
          : sub
            ? "#fbfcff"
            : inline
              ? (c?.bg ?? "#fbfdff")
              : check
                ? (c?.bg ?? "#fff")
                : image
                  ? "#f6f4f0"
                  : "#fff",
        border: `${selected || marked ? 2 : 1}px ${sub && !selected ? "dashed" : "solid"} ${bd}`,
        // 강조 카드는 테두리 바깥에 금색 고리를 한 겹 더 — 맨 앞에 두어 고름 · 새 카드의 파란 빛 위에서도 보인다.
        boxShadow: marked ? `0 0 0 3px ${MARK.halo}, ${shadow}` : shadow,
        opacity: dim ? 0.28 : 1,
        transition: "opacity 160ms linear, box-shadow 600ms ease-out",
        cursor: "grab",
        // 겹침 순서는 그리는 순서(노드 배열)가 정한다 — 고른 카드도 끌어올리지 않는다. z-index 를 두지 않아 고른 카드의
        // 크기 손잡이는 쌓임 맥락에 갇히지 않고 위에 뜬다.
      }}
    >
      <div style={{ position: "absolute", inset: 0, overflow: "hidden", borderRadius: 6, opacity: done ? 0.45 : undefined }}>
        {children}
      </div>
      {done && <DoneSlash />}
      {/* 자르는 틀 바깥 — 위 테두리에 걸친다. */}
      {reg && <RegTab reg={reg} />}
      {due && <DueBox due={due} done={done} />}
      {now !== undefined && <NowTab order={now} />}
      {selected && <Handles onDown={onResize} inv={inv} w={n.width} h={n.height} />}
    </div>
  );
}

/**
 * 자유선 — 획 위만 눌린다(상자의 빈 곳은 아래가 그대로 눌린다). 고르면 점선 테두리, 크기 손잡이는 없다.
 */
function InkShape({ n, selected, inv, onDown }: { n: CanvasNode; selected: boolean; inv: number; onDown: (e: RME) => void }) {
  const d = inkPath(inkPoints(n));
  const w = inkWidthOf(n);
  const col = colorOf(n.color)?.bd ?? INK_COLOR;
  return (
    <div
      style={{ position: "absolute", left: n.x, top: n.y, width: n.width, height: n.height, pointerEvents: "none" }}
    >
      {selected && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            boxSizing: "border-box",
            border: `${Math.max(1, 1.5 * inv)}px dashed #3a6fd8`,
            borderRadius: 4,
            background: "rgba(58,111,216,.04)",
          }}
        />
      )}
      <svg width={n.width} height={n.height} style={{ position: "absolute", left: 0, top: 0, overflow: "visible", pointerEvents: "none" }}>
        <path d={d} stroke={col} strokeWidth={w} strokeLinecap="round" strokeLinejoin="round" fill="none" />
        <path
          data-node={n.id}
          d={d}
          stroke="transparent"
          strokeWidth={Math.max(w + 10, 14 * inv)}
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
          onMouseDown={onDown}
          onDoubleClick={(e) => e.stopPropagation()}
          style={{ pointerEvents: "stroke", cursor: "grab" }}
        />
      </svg>
    </div>
  );
}

function GroupNode({
  n,
  fx,
  selected,
  snap,
  editing,
  onDown,
  onDouble,
  onLabel,
  onResize,
  inv,
}: {
  n: CanvasNode;
  /** AI 가 배치를 검토하는 동안 숨쉬기(`think`), 배치로 크기가 바뀌는 동안 테두리가 밝다(`grow`) — 영역은 크므로 튀지 않는다. */
  fx?: "think" | "grow";
  selected: boolean;
  snap: boolean;
  editing: boolean;
  onDown: (e: RME) => void;
  onDouble: (e: RME) => void;
  onLabel: (v: string) => void;
  onResize: (e: RME, dir: Dir) => void;
  inv: number;
}) {
  const c = colorOf(n.color) ?? { bd: "#d5d0c6", bg: "rgba(240,237,231,.45)" };
  return (
    <div
      data-arrange={fx}
      style={{
        position: "absolute",
        left: n.x,
        top: n.y,
        width: n.width,
        height: n.height,
        boxSizing: "border-box",
        borderRadius: 10,
        border: `${selected ? 2 : 1.5}px solid ${selected || snap ? "#3a6fd8" : c.bd}`,
        background: c.bg,
        boxShadow: snap ? "0 0 0 4px rgba(58,111,216,.2)" : undefined,
        // 몸통은 눌리지 않는다 — 큰 영역 위에서도 빈 곳처럼 팬 · 범위 선택이 된다. 이름표로 잡는다.
        pointerEvents: "none",
      }}
    >
      <div
        data-node={n.id}
        data-group-label=""
        onMouseDown={onDown}
        onDoubleClick={onDouble}
        title="끌어서 옮기기 — 안에 든 것과 함께 · 더블클릭으로 이름 고치기"
        style={{
          position: "absolute",
          left: 8,
          top: 6,
          maxWidth: "calc(100% - 16px)",
          pointerEvents: "auto",
          cursor: "grab",
          fontSize: 13,
          fontWeight: 600,
          color: "#4e4a43",
          padding: "2px 8px",
          borderRadius: 5,
          background: "rgba(255,255,255,.75)",
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        {editing ? (
          <input
            autoFocus
            defaultValue={n.label ?? ""}
            onMouseDown={(e) => e.stopPropagation()}
            onFocus={(e) => e.currentTarget.select()}
            onBlur={(e) => onLabel(e.currentTarget.value.trim())}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur();
              if (e.key === "Escape") {
                e.currentTarget.value = n.label ?? "";
                e.currentTarget.blur();
              }
            }}
            style={{ font: "inherit", border: 0, outline: "none", background: "transparent", width: 180 }}
          />
        ) : (
          n.label || "영역"
        )}
      </div>
      {selected && <Handles onDown={onResize} inv={inv} w={n.width} h={n.height} />}
    </div>
  );
}
