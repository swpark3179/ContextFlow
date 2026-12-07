/**
 * 업무 보드 — 업무 전체를 한 화면에 늘어놓고 메모 · 영역 · 선으로 정리하는 캔버스(`lib/board.ts`).
 *
 * 왼쪽 업무 리스트가 "골라서 들어가는" 자리라면 보드는 "전체를 내려다보는" 자리다. 그래서 보드에서 업무에
 * 하는 일은 좁다 — 진행 중 ↔ 보류, 카테고리 바꾸기, 강조(우클릭), 열기(더블클릭). 완료는 보관 · 위키 반영까지
 * 이어지므로 업무를 열어서 한다. 완료 · 보관된 업무는 목록에서처럼 보드에서도 빠진다(파일에서도 걷는다).
 *
 * 문서는 Vault 루트의 `업무 보드.canvas` 다. 손대기 전에는 쓰지 않는다 — 처음 열면 카테고리 열로 늘어놓은
 * 보드를 보여 줄 뿐이고, 무엇이든 옮기거나 그리면 그때 파일이 생긴다. 바뀌면 600ms 뒤, 화면을 떠날 때는 곧바로
 * 쓴다. 창에 돌아왔을 때 파일이 바뀌어 있으면(Obsidian 에서 고쳤다) 미저장이 없을 때만 다시 읽는다.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as RME } from "react";
import * as api from "../lib/api";
import type { TaskMeta } from "../lib/api";
import {
  BOARD_FILE,
  PRESETS,
  bounds,
  fitView,
  initialBoard,
  isLive,
  parseCanvas,
  relayout,
  serializeCanvas,
  syncTasks,
  taskNodeId,
  zoomAt,
  type Camera,
  type CanvasDoc,
  type End,
} from "../lib/board";
import { label as catLabel } from "../lib/category";
import { normalizeStatus, statusOf, TOAST } from "../lib/design";
import { joinPath } from "../lib/format";
import { Box, Input, Popover } from "../lib/ui";
import BoardCanvas, { type Tool } from "../components/BoardCanvas";
import CategoryPicker from "../components/CategoryPicker";
import { isArchived, reportObsidianOpen, useStore } from "../store/useStore";

const SAVE_MS = 600;
const UNDO_CAP = 40;
const FRESH_MS = 1400;

/** 세션 동안 기억하는 카메라 — Vault 마다. 처음 열 때는 전체 보기. */
const camMemo = new Map<string, Camera>();

type StatusFilter = "all" | "in-progress" | "on-hold";
type Pop = { kind: "status" | "category"; t: TaskMeta; x: number; y: number };

const TOOLS: { key: Tool; label: string; hint: string }[] = [
  { key: "select", label: "선택", hint: "V — 고르기 · 옮기기 · 크기" },
  { key: "note", label: "메모", hint: "N — 눌러서 메모 · 주석" },
  { key: "area", label: "영역", hint: "A — 끌어서 사각 영역(안에 든 것과 함께 움직인다)" },
  { key: "line", label: "선", hint: "L — 카드에서 카드로 끌어 잇기" },
];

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
  const fitted = useRef(camMemo.has(vault));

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
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [load]);

  // -- 업무 목록에 맞추기 ------------------------------------------------------------
  useEffect(() => {
    if (!doc || broken) return;
    const r = syncTasks(doc, live, trusted);
    if (!r.changed) return;
    setDoc(r.doc);
    if (exists.current) markDirty();
    if (r.added.length) {
      setFresh(new Set(r.added));
      window.setTimeout(() => setFresh(new Set()), FRESH_MS);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, live, trusted, broken]);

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

  /** 색 — 고른 것에 칠하고, 이후 새로 만드는 것의 색으로도. */
  const paint = (c: string | undefined) => {
    setColor(c);
    const d = docRef.current;
    if (!d || (!selLive.length && !edgeLive)) return;
    begin();
    const set = new Set(selLive);
    const tint = <T extends { color?: string }>(x: T): T => {
      const next = { ...x };
      if (c) next.color = c;
      else delete next.color;
      return next;
    };
    update({
      ...d,
      nodes: d.nodes.map((n) => (set.has(n.id) ? tint(n) : n)),
      edges: d.edges.map((e) => (e.id === edgeLive ? tint(e) : e)),
    });
  };

  /** 선 끝 모양 — 없음 → 화살표 → 양쪽 → 없음. */
  const cycleEnds = () => {
    const d = docRef.current;
    const e = d?.edges.find((x) => x.id === edgeLive);
    if (!d || !e) return;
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

  const onTaskMenu = (e: RME, t: TaskMeta) => s.set({ taskCtx: { x: e.clientX, y: e.clientY, folder: t.folder } });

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

  const one = selLive.length === 1 ? doc.nodes.find((n) => n.id === selLive[0]) : undefined;
  const curColor = edgeLive
    ? doc.edges.find((e) => e.id === edgeLive)?.color
    : one
      ? one.color
      : color;

  return (
    <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", background: "#fff" }}>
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
            setTool(v as Tool);
            boxRef.current?.focus({ preventScroll: true });
          }}
          label="도구"
        />
        <div role="radiogroup" aria-label="색" style={{ display: "flex", alignItems: "center", gap: 3 }}>
          <Swatch on={!curColor} onClick={() => paint(undefined)} title="기본 색" />
          {Object.entries(PRESETS).map(([k, c]) => (
            <Swatch key={k} on={curColor === k} color={c.bd} onClick={() => paint(k)} title={c.name} />
          ))}
        </div>
        {edgeLive && (
          <Bar onClick={cycleEnds} title="선 끝 — 없음 → 화살표 → 양쪽">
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
          boxRef={boxRef}
          onOpenTask={openTask}
          onTaskMenu={onTaskMenu}
          onStatus={(t, at) => popAt("status", t, at)}
          onCategory={(t, at) => popAt("category", t, at)}
          onTaskDelete={() =>
            s.toast("업무 카드는 지우지 않습니다", "업무를 완료하면 보드와 목록에서 함께 빠집니다", TOAST.muted)
          }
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
          }}
        >
          빈 곳 끌기 · 휠 = 이동 · Ctrl+휠 = 확대 · 더블클릭 = 메모 · Shift+끌기 = 범위 선택 · 카드 변의 점을 끌어 선 · 카드
          더블클릭 = 업무 열기
        </div>
      </div>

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
