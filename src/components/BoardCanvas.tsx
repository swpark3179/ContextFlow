/**
 * 업무 보드의 캔버스 — 그리기와 손 조작(`screens/Board.tsx` 가 문서 · 저장 · 되돌리기를 든다).
 *
 * 조작은 Obsidian 캔버스 · 브레인스토밍(`BrainstormPane.tsx`)과 같은 손버릇을 따른다.
 * * 빈 곳 끌기 = 팬, 휠 = 팬(Shift 면 가로), Ctrl+휠 = 포인터 자리를 붙박고 줌, Shift+끌기 = 범위 선택
 * * 카드 클릭 · Shift+클릭 = 선택, 끌기 = 옮기기(영역은 안에 든 것과 함께), 오른쪽 아래 손잡이 = 크기
 * * 카드에 올리면 네 변의 점 — 끌어서 다른 카드에 놓으면 선
 * * 빈 곳 더블클릭 = 메모, 메모 · 영역 이름 더블클릭 = 고치기, 업무 카드 더블클릭 = 그 업무 열기
 * * Delete = 지우기(업무 카드는 지우지 않는다 — 완료하면 빠진다), Ctrl+Z · Ctrl+Shift+Z, Ctrl+A, Esc
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as RME, type ReactNode } from "react";
import type { TaskMeta } from "../lib/api";
import {
  NOTE_H,
  NOTE_W,
  arrowHead,
  autoSides,
  colorOf,
  contained,
  edgePath,
  isTaskNode,
  nearestSide,
  newId,
  rectOf,
  sidePoint,
  zoomAt,
  type Camera,
  type CanvasDoc,
  type CanvasEdge,
  type CanvasNode,
  type Rect,
  type Side,
} from "../lib/board";
import { label as catLabel } from "../lib/category";
import { normalizeStatus, statusOf } from "../lib/design";

export type Tool = "select" | "note" | "area" | "line";

type Pt = { x: number; y: number };

type Drag =
  | { kind: "marquee"; a: Pt; b: Pt }
  | { kind: "area"; a: Pt; b: Pt }
  | { kind: "edge"; from: string; side?: Side; at: Pt };

type Edit = { id: string; kind: "text" | "label" } | { id: string; kind: "edge" };

const MIN: Record<string, [number, number]> = { file: [180, 72], text: [80, 40], group: [120, 80] };
const SIDES: Side[] = ["top", "right", "bottom", "left"];
const r2 = (n: number) => Math.round(n * 100) / 100;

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
  /** 새로 만드는 메모 · 영역 · 선의 색(없으면 기본). */
  color: string | undefined;
  sel: string[];
  setSel: (ids: string[]) => void;
  selEdge: string | null;
  setSelEdge: (id: string | null) => void;
  cam: Camera;
  setCam: (c: Camera) => void;
  /** 검색 · 상태 거르기에 맞지 않는 업무 카드 — 자리는 그대로 두고 흐리게. */
  dimmed: (t: TaskMeta) => boolean;
  /** 방금 놓인 업무 카드 — 한 번 빛난다. */
  fresh: Set<string>;
  boxRef: React.RefObject<HTMLDivElement | null>;
  onOpenTask: (t: TaskMeta) => void;
  onTaskMenu: (e: RME, t: TaskMeta) => void;
  onStatus: (t: TaskMeta, at: DOMRect) => void;
  onCategory: (t: TaskMeta, at: DOMRect) => void;
  /** 업무 카드를 지우려 했다 — 까닭을 알린다. */
  onTaskDelete: () => void;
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
   * 카드를 떠난 뒤 잠깐 남겨 둔다 — 변의 점은 반쯤 카드 밖에 있어서, 곧바로 지우면 점으로 가는 사이에 사라진다.
   */
  const hoverTimer = useRef(0);
  const setHover = (v: string | null | ((h: string | null) => string | null)) => {
    window.clearTimeout(hoverTimer.current);
    if (typeof v === "function" || v !== null) {
      setHoverNow(v);
      return;
    }
    hoverTimer.current = window.setTimeout(() => setHoverNow(null), 180);
  };
  useEffect(() => () => window.clearTimeout(hoverTimer.current), []);
  const [edit, setEdit] = useState<Edit | null>(null);

  const byId = useMemo(() => new Map(doc.nodes.map((n) => [n.id, n])), [doc.nodes]);
  const selSet = useMemo(() => new Set(sel), [sel]);

  /** 화면(client) 좌표 → 캔버스 좌표. */
  const toCanvas = (cx: number, cy: number): Pt => {
    const r = boxRef.current?.getBoundingClientRect();
    const c = camRef.current;
    return { x: (cx - (r?.left ?? 0) - c.panX) / c.zoom, y: (cy - (r?.top ?? 0) - c.panY) / c.zoom };
  };

  const patchNode = (id: string, patch: Partial<CanvasNode>) =>
    p.update({ ...docRef.current, nodes: docRef.current.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) });

  // -- 휠: 팬 · Ctrl+휠 줌(React 의 onWheel 은 passive 라 기본 동작을 막지 못해 직접 붙인다) ----------------
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const c = camRef.current;
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1;
      const dx = e.deltaX * unit;
      const dy = e.deltaY * unit;
      if (e.ctrlKey || e.metaKey) {
        const r = el.getBoundingClientRect();
        const rate = Math.abs(dy) < 40 ? 0.01 : 0.0015;
        p.setCam(zoomAt(c, c.zoom * Math.exp(-dy * rate), e.clientX - r.left, e.clientY - r.top));
      } else if (e.shiftKey && !dx) {
        p.setCam({ ...c, panX: c.panX - dy });
      } else {
        p.setCam({ ...c, panX: c.panX - dx, panY: c.panY - dy });
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boxRef]);

  /** 문서 단위 끌기 — 움직임 · 놓기를 받아 정리까지. 3px 안쪽은 클릭으로 본다. */
  const track = (e: RME, move: (ev: MouseEvent, first: boolean) => void, up: (moved: boolean, ev: MouseEvent) => void) => {
    const sx = e.clientX;
    const sy = e.clientY;
    let moved = false;
    const onMove = (ev: MouseEvent) => {
      if (!moved && Math.abs(ev.clientX - sx) < 3 && Math.abs(ev.clientY - sy) < 3) return;
      const first = !moved;
      moved = true;
      move(ev, first);
    };
    const onUp = (ev: MouseEvent) => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
      up(moved, ev);
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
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
    if (e.shiftKey) {
      const base = sel;
      track(
        e,
        (ev) => {
          const b = toCanvas(ev.clientX, ev.clientY);
          setDrag({ kind: "marquee", a: at, b });
          const r = { x: Math.min(at.x, b.x), y: Math.min(at.y, b.y), w: Math.abs(b.x - at.x), h: Math.abs(b.y - at.y) };
          const hit = docRef.current.nodes.filter((n) => hits(rectOf(n), r)).map((n) => n.id);
          p.setSel([...new Set([...base, ...hit])]);
        },
        () => setDrag(null),
      );
      return;
    }
    const start = camRef.current;
    track(
      e,
      (ev, first) => {
        if (first) setPanning(true);
        p.setCam({ ...start, panX: start.panX + ev.clientX - e.clientX, panY: start.panY + ev.clientY - e.clientY });
      },
      (moved) => {
        setPanning(false);
        if (!moved) {
          p.setSel([]);
          p.setSelEdge(null);
          if (tool !== "select") p.setTool("select");
        }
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
    p.update({ ...docRef.current, nodes: [...docRef.current.nodes, n] });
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
    p.update({ ...docRef.current, nodes: [n, ...docRef.current.nodes] });
    p.setSel([n.id]);
    p.setSelEdge(null);
    p.setTool("select");
    setEdit({ id: n.id, kind: "label" });
  };

  // -- 노드 ----------------------------------------------------------------------
  const onNodeDown = (e: RME, n: CanvasNode) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    boxRef.current?.focus({ preventScroll: true });
    if (edit?.id === n.id) return;
    setEdit(null);
    p.setSelEdge(null);
    if (tool === "line") {
      startEdge(e, n.id);
      return;
    }
    if (tool !== "select") p.setTool("select");
    if (e.shiftKey) {
      p.setSel(selSet.has(n.id) ? sel.filter((x) => x !== n.id) : [...sel, n.id]);
      return;
    }
    const ids = selSet.has(n.id) ? sel : [n.id];
    if (!selSet.has(n.id)) p.setSel(ids);
    // 영역을 옮기면 안에 든 것도 함께.
    const d0 = docRef.current;
    const moving = new Set(ids);
    for (const id of ids) {
      const g = d0.nodes.find((x) => x.id === id);
      if (g?.type === "group") for (const c of contained(d0, g)) moving.add(c.id);
    }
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
        p.update({
          ...docRef.current,
          nodes: docRef.current.nodes.map((x) => {
            const s = start.get(x.id);
            return s ? { ...x, x: Math.round(s.x + dx), y: Math.round(s.y + dy) } : x;
          }),
        });
      },
      () => {},
    );
  };

  const onResizeDown = (e: RME, n: CanvasNode) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const [mw, mh] = MIN[n.type] ?? MIN.text;
    track(
      e,
      (ev, first) => {
        if (first) {
          p.begin();
          document.body.style.cursor = "nwse-resize";
        }
        const z = camRef.current.zoom;
        patchNode(n.id, {
          width: Math.round(Math.max(mw, n.width + (ev.clientX - e.clientX) / z)),
          height: Math.round(Math.max(mh, n.height + (ev.clientY - e.clientY) / z)),
        });
      },
      () => {},
    );
  };

  /** 선 끌기 — 다른 노드에 놓으면 잇는다. 놓은 자리에서 가장 가까운 변이 도착 변. */
  const startEdge = (e: RME, from: string, side?: Side) => {
    e.stopPropagation();
    const at = toCanvas(e.clientX, e.clientY);
    setDrag({ kind: "edge", from, side, at });
    track(
      e,
      (ev) => setDrag({ kind: "edge", from, side, at: toCanvas(ev.clientX, ev.clientY) }),
      (_moved, ev) => {
        setDrag(null);
        const el = document.elementFromPoint(ev.clientX, ev.clientY)?.closest("[data-node]");
        const to = el?.getAttribute("data-node");
        const a = docRef.current.nodes.find((x) => x.id === from);
        const b = to ? docRef.current.nodes.find((x) => x.id === to) : undefined;
        if (!a || !b || a.id === b.id) return;
        const [fs, ts0] = autoSides(rectOf(a), rectOf(b));
        const ts = nearestSide(rectOf(b), toCanvas(ev.clientX, ev.clientY)) ?? ts0;
        const edgeNew: CanvasEdge = {
          id: newId(),
          fromNode: a.id,
          fromSide: side ?? fs,
          toNode: b.id,
          toSide: ts,
          toEnd: "arrow",
          ...(p.color ? { color: p.color } : {}),
        };
        p.begin();
        p.update({ ...docRef.current, edges: [...docRef.current.edges, edgeNew] });
        p.setSel([]);
        p.setSelEdge(edgeNew.id);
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
    if (n.type === "text") setEdit({ id: n.id, kind: "text" });
    else if (n.type === "group") setEdit({ id: n.id, kind: "label" });
  };

  // -- 키보드 ----------------------------------------------------------------------
  const onKey = (e: React.KeyboardEvent) => {
    if (edit) return;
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
    if (!mod && !e.altKey) {
      const k = e.key.toLowerCase();
      const hot: Record<string, Tool> = { v: "select", n: "note", a: "area", l: "line" };
      if (hot[k]) {
        e.preventDefault();
        p.setTool(hot[k]);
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

  const removeSelected = () => {
    const d0 = docRef.current;
    if (p.selEdge) {
      p.begin();
      p.update({ ...d0, edges: d0.edges.filter((x) => x.id !== p.selEdge) });
      p.setSelEdge(null);
      return;
    }
    if (!sel.length) return;
    const doomed = new Set(sel.filter((id) => !isTaskNode({ id })));
    if (doomed.size < sel.length) p.onTaskDelete();
    if (!doomed.size) return;
    p.begin();
    p.update({
      ...d0,
      nodes: d0.nodes.filter((n) => !doomed.has(n.id)),
      edges: d0.edges.filter((x) => !doomed.has(x.fromNode) && !doomed.has(x.toNode)),
    });
    p.setSel(sel.filter((id) => !doomed.has(id)));
  };

  // 지워진 것을 고치던 중이면 그만둔다(되돌리기 등).
  useLayoutEffect(() => {
    if (edit && edit.kind !== "edge" && !byId.has(edit.id)) setEdit(null);
  }, [edit, byId]);

  // -- 그리기 ----------------------------------------------------------------------
  const groups = doc.nodes.filter((n) => n.type === "group");
  const cards = doc.nodes.filter((n) => n.type !== "group");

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

  const tempEdge = (() => {
    if (drag?.kind !== "edge") return null;
    const a = byId.get(drag.from);
    if (!a) return null;
    const r = rectOf(a);
    const s = drag.side ?? autoSides(r, { x: drag.at.x, y: drag.at.y, w: 0, h: 0 })[0];
    const o = sidePoint(r, s);
    return `M${r2(o.x)},${r2(o.y)} L${r2(drag.at.x)},${r2(drag.at.y)}`;
  })();

  const dragRect = drag && drag.kind !== "edge" ? normRect(drag.a, drag.b) : null;
  const inv = 1 / cam.zoom;

  return (
    <div
      ref={boxRef}
      tabIndex={0}
      role="application"
      aria-label="업무 보드 캔버스"
      onMouseDown={onBackDown}
      onDoubleClick={(e) => {
        if (tool === "select") addNote(toCanvas(e.clientX, e.clientY));
      }}
      onKeyDown={onKey}
      style={{
        position: "relative",
        flex: 1,
        minHeight: 0,
        overflow: "hidden",
        outline: "none",
        cursor: panning ? "grabbing" : tool === "note" ? "copy" : tool === "area" || tool === "line" ? "crosshair" : "default",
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
        {groups.map((n) => (
          <GroupNode
            key={n.id}
            n={n}
            selected={selSet.has(n.id)}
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
            onResize={(e) => onResizeDown(e, n)}
            inv={inv}
          />
        ))}

        <svg
          width={box.w}
          height={box.h}
          style={{ position: "absolute", left: box.x, top: box.y, overflow: "visible", pointerEvents: "none" }}
        >
          <g transform={`translate(${-box.x},${-box.y})`}>
            {edgeShapes.map(({ ed, d, from, to, c1, c2 }) => {
              const on = p.selEdge === ed.id;
              const col = on ? "#3a6fd8" : (colorOf(ed.color)?.bd ?? "#9a958b");
              return (
                <g key={ed.id}>
                  <path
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
                  <path d={d} stroke={col} strokeWidth={on ? 2.5 : 1.8} fill="none" />
                  {(ed.toEnd ?? "arrow") === "arrow" && <polygon points={arrowHead(to, c2)} fill={col} />}
                  {ed.fromEnd === "arrow" && <polygon points={arrowHead(from, c1)} fill={col} />}
                </g>
              );
            })}
            {tempEdge && <path d={tempEdge} stroke="#3a6fd8" strokeWidth={2} strokeDasharray="6 4" fill="none" />}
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
                p.update({
                  ...docRef.current,
                  edges: docRef.current.edges.map((x) => (x.id === ed.id ? withLabel(x, v) : x)),
                });
              }}
            />
          ) : ed.label ? (
            <div
              key={`l${ed.id}`}
              onMouseDown={(e) => {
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
              }}
            >
              {ed.label}
            </div>
          ) : null,
        )}

        {cards.map((n) => {
          const t = p.tasks.get(n.id);
          const selected = selSet.has(n.id);
          return (
            <NodeShell
              key={n.id}
              n={n}
              selected={selected}
              fresh={p.fresh.has(n.id)}
              dim={!!t && p.dimmed(t)}
              onDown={(e) => onNodeDown(e, n)}
              onDouble={(e) => onNodeDouble(e, n)}
              onContext={(e) => {
                if (!t) return;
                e.preventDefault();
                e.stopPropagation();
                p.onTaskMenu(e, t);
              }}
              onEnter={() => setHover(n.id)}
              onLeave={() => setHover(null)}
              onResize={(e) => onResizeDown(e, n)}
              inv={inv}
            >
              {t ? (
                <TaskCard t={t} onStatus={p.onStatus} onCategory={p.onCategory} />
              ) : n.type === "text" ? (
                edit?.id === n.id && edit.kind === "text" ? (
                  <NoteEditor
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
          );
        })}

        {/* 선 잇기 점 — 올린 카드의 네 변. 선 도구면 카드 어디서든 끌 수 있다. */}
        {hover &&
          !drag &&
          (tool === "select" || tool === "line") &&
          (() => {
            const n = byId.get(hover);
            if (!n || edit?.id === n.id) return null;
            return SIDES.map((side) => {
              const pt = sidePoint(rectOf(n), side);
              const s = 11 * Math.min(2.2, Math.max(1, inv));
              return (
                <div
                  key={side}
                  title="끌어서 다른 카드에 놓으면 선"
                  onMouseEnter={() => setHover(n.id)}
                  onMouseDown={(e) => {
                    if (e.button !== 0) return;
                    startEdge(e, n.id, side);
                  }}
                  style={{
                    position: "absolute",
                    left: pt.x - s / 2,
                    top: pt.y - s / 2,
                    width: s,
                    height: s,
                    borderRadius: "50%",
                    background: "#fff",
                    border: `${Math.max(1.5, 1.5 * inv)}px solid #3a6fd8`,
                    cursor: "crosshair",
                    zIndex: 4,
                  }}
                />
              );
            });
          })()}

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

function hits(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function withLabel(e: CanvasEdge, v: string): CanvasEdge {
  const next = { ...e };
  if (v.trim()) next.label = v.trim();
  else delete next.label;
  return next;
}

// ---- 노드 껍데기 ------------------------------------------------------------------

function Handle({ onDown, inv }: { onDown: (e: RME) => void; inv: number }) {
  const s = 12 * Math.min(2, Math.max(1, inv));
  return (
    <div
      title="끌어서 크기 바꾸기"
      onMouseDown={onDown}
      style={{
        position: "absolute",
        right: -s / 2,
        bottom: -s / 2,
        width: s,
        height: s,
        borderRadius: 3,
        background: "#fff",
        border: `${Math.max(1.5, 1.5 * inv)}px solid #3a6fd8`,
        cursor: "nwse-resize",
        zIndex: 3,
      }}
    />
  );
}

function NodeShell({
  n,
  selected,
  fresh,
  dim,
  onDown,
  onDouble,
  onContext,
  onEnter,
  onLeave,
  onResize,
  inv,
  children,
}: {
  n: CanvasNode;
  selected: boolean;
  fresh: boolean;
  dim: boolean;
  onDown: (e: RME) => void;
  onDouble: (e: RME) => void;
  onContext: (e: RME) => void;
  onEnter: () => void;
  onLeave: () => void;
  onResize: (e: RME) => void;
  inv: number;
  children: ReactNode;
}) {
  const c = colorOf(n.color);
  const note = n.type === "text";
  return (
    <div
      data-node={n.id}
      className={fresh ? "cf-enter" : undefined}
      onMouseDown={onDown}
      onDoubleClick={onDouble}
      onContextMenu={onContext}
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
        background: note ? (c?.bg ?? "#fffdf5") : "#fff",
        border: `${selected ? 2 : 1}px solid ${selected ? "#3a6fd8" : (c?.bd ?? (note ? "#e8dfb8" : "#ddd8cf"))}`,
        boxShadow: fresh
          ? "0 0 0 4px rgba(58,111,216,.25), 0 4px 14px rgba(35,33,30,.12)"
          : selected
            ? "0 6px 18px rgba(35,33,30,.14)"
            : "0 1px 3px rgba(35,33,30,.08)",
        opacity: dim ? 0.28 : 1,
        transition: "opacity 160ms linear, box-shadow 600ms ease-out",
        cursor: "grab",
        zIndex: selected ? 2 : 1,
      }}
    >
      <div style={{ position: "absolute", inset: 0, overflow: "hidden", borderRadius: 6 }}>{children}</div>
      {selected && <Handle onDown={onResize} inv={inv} />}
    </div>
  );
}

function GroupNode({
  n,
  selected,
  editing,
  onDown,
  onDouble,
  onLabel,
  onResize,
  inv,
}: {
  n: CanvasNode;
  selected: boolean;
  editing: boolean;
  onDown: (e: RME) => void;
  onDouble: (e: RME) => void;
  onLabel: (v: string) => void;
  onResize: (e: RME) => void;
  inv: number;
}) {
  const c = colorOf(n.color) ?? { bd: "#d5d0c6", bg: "rgba(240,237,231,.45)" };
  return (
    <div
      style={{
        position: "absolute",
        left: n.x,
        top: n.y,
        width: n.width,
        height: n.height,
        boxSizing: "border-box",
        borderRadius: 10,
        border: `${selected ? 2 : 1.5}px solid ${selected ? "#3a6fd8" : c.bd}`,
        background: c.bg,
        // 몸통은 눌리지 않는다 — 큰 영역 위에서도 빈 곳처럼 팬 · 범위 선택이 된다. 이름표로 잡는다.
        pointerEvents: "none",
      }}
    >
      <div
        data-node={n.id}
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
              if (e.key === "Enter") e.currentTarget.blur();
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
      {selected && (
        <div style={{ pointerEvents: "auto" }}>
          <Handle onDown={onResize} inv={inv} />
        </div>
      )}
    </div>
  );
}

// ---- 카드 내용 ---------------------------------------------------------------------

function TaskCard({
  t,
  onStatus,
  onCategory,
}: {
  t: TaskMeta;
  onStatus: (t: TaskMeta, at: DOMRect) => void;
  onCategory: (t: TaskMeta, at: DOMRect) => void;
}) {
  const st = statusOf(t.status);
  const live = normalizeStatus(t.status) === "in-progress";
  const marked = t.highlight && live;
  const chip = (e: RME, fn: (t: TaskMeta, at: DOMRect) => void) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    fn(t, e.currentTarget.getBoundingClientRect());
  };
  return (
    <div style={{ display: "flex", height: "100%" }}>
      <div style={{ flex: "0 0 4px", background: st.dot }} />
      <div style={{ flex: 1, minWidth: 0, padding: "8px 10px 7px", display: "flex", flexDirection: "column", gap: 5 }}>
        <div
          style={{
            fontSize: 13,
            fontWeight: 600,
            color: "#23211e",
            lineHeight: 1.35,
            display: "-webkit-box",
            WebkitLineClamp: 2,
            WebkitBoxOrient: "vertical",
            overflow: "hidden",
          }}
          title={t.title}
        >
          <span className={marked ? "cf-mark on" : undefined}>{t.title}</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 5, minWidth: 0 }}>
          <span
            role="button"
            title="진행 중 ↔ 보류"
            onMouseDown={(e) => chip(e, onStatus)}
            onDoubleClick={(e) => e.stopPropagation()}
            style={{
              flex: "0 0 auto",
              fontSize: 11,
              fontWeight: 600,
              borderRadius: 3,
              padding: "1px 6px",
              color: st.fg,
              background: st.bg,
              border: `1px solid ${st.bd}`,
              cursor: "pointer",
            }}
          >
            {st.label} ▾
          </span>
          <span
            role="button"
            title="카테고리 바꾸기"
            onMouseDown={(e) => chip(e, onCategory)}
            onDoubleClick={(e) => e.stopPropagation()}
            style={{
              minWidth: 0,
              fontSize: 11,
              color: t.category ? "#4e4a43" : "#8a857c",
              borderRadius: 3,
              padding: "1px 6px",
              background: "#f4f1ec",
              border: "1px solid #e6e2da",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
              cursor: "pointer",
            }}
          >
            {catLabel(t.category)}
          </span>
          <span
            style={{
              marginLeft: "auto",
              flex: "0 0 auto",
              fontFamily: "'Roboto Mono',monospace",
              fontSize: 10.5,
              color: "#a8a29a",
            }}
            title="최근 수정"
          >
            {t.updated.slice(5, 10)}
          </span>
        </div>
        {t.tagline && (
          <div
            style={{
              fontSize: 11.5,
              color: "#6a665e",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
            title={t.tagline}
          >
            {t.tagline}
          </div>
        )}
      </div>
    </div>
  );
}

function NoteBody({ n }: { n: CanvasNode }) {
  return (
    <div
      style={{
        padding: "9px 11px",
        fontSize: 12.5,
        lineHeight: 1.6,
        color: n.text ? "#3a3630" : "#a8a29a",
        whiteSpace: "pre-wrap",
        wordBreak: "break-word",
        height: "100%",
        boxSizing: "border-box",
      }}
    >
      {n.text || "더블클릭해서 적기"}
    </div>
  );
}

function NoteEditor({ value, onDone }: { value: string; onDone: (v: string) => void }) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  return (
    <textarea
      ref={ref}
      defaultValue={value}
      placeholder="메모 · 주석 — Esc 로 마침"
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onBlur={(e) => onDone(e.currentTarget.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") e.currentTarget.blur();
      }}
      style={{
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        border: 0,
        outline: "none",
        resize: "none",
        background: "transparent",
        padding: "9px 11px",
        fontSize: 12.5,
        lineHeight: 1.6,
        color: "#3a3630",
        fontFamily: "inherit",
      }}
    />
  );
}

/** 앱이 만들지 않은 노드(Obsidian 에서 넣은 노트 · 링크 · 그림) — 무엇인지만 보인다. 자리는 그대로 지킨다. */
function OtherBody({ n }: { n: CanvasNode }) {
  const what = n.type === "file" ? (n.file ?? "") : n.type === "link" ? (n.url ?? "") : n.type;
  const icon = n.type === "file" ? "📄" : n.type === "link" ? "🔗" : "◻";
  return (
    <div style={{ padding: "9px 11px", fontSize: 12, color: "#4e4a43", lineHeight: 1.5, wordBreak: "break-all" }}>
      <span aria-hidden style={{ marginRight: 5 }}>
        {icon}
      </span>
      {what.split("/").pop() || what}
      <div style={{ fontSize: 11, color: "#8a857c", marginTop: 3 }}>{what}</div>
    </div>
  );
}

function InlineInput({ at, value, onDone }: { at: Pt; value: string; onDone: (v: string) => void }) {
  return (
    <input
      autoFocus
      defaultValue={value}
      placeholder="선 이름"
      onMouseDown={(e) => e.stopPropagation()}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => onDone(e.currentTarget.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          e.currentTarget.value = value;
          e.currentTarget.blur();
        }
      }}
      style={{
        position: "absolute",
        left: at.x,
        top: at.y,
        transform: "translate(-50%,-50%)",
        width: 140,
        fontSize: 12,
        padding: "2px 6px",
        border: "1px solid #3a6fd8",
        borderRadius: 4,
        outline: "none",
        background: "#fff",
        zIndex: 5,
      }}
    />
  );
}

