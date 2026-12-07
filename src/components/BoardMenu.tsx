/**
 * 업무 보드의 우클릭 메뉴 — 오른쪽 클릭한 것(`MenuTarget`)에 맞는 일만.
 *
 * * 업무 카드: 열기 · 강조 · 진행 ↔ 보류 · 카테고리 · **서브업무 만들기**(새 md) · **서브업무 보이기 · 숨기기**(폴더의 md 목록)
 * * 서브업무 카드: 열기(업무와 그 파일) · 보드에서 숨기기(파일은 그대로)
 * * 메모: 고치기 · 지우기. 선: 이름 · 끝 모양 · 방향 바꾸기 · 지우기. 사용자 영역 이름표: 이름 고치기 · 지우기
 * * 카테고리 영역 안 · 빈 곳: **이 카테고리로 새 업무**(그 자리에 놓인다) · 여기에 메모 · 여기에 영역 · 전체 보기
 *
 * 껍데기는 `CategoryMenu` 와 같은 모양이다(연 자리에서 자라나고 화면 안으로 되접힌다). 다만 덮개를 깔지 않는다 —
 * 메뉴 밖을 누르면 닫히고(왼쪽 버튼은 그 누름을 먹는다), 오른쪽 버튼은 그대로 지나가 그 자리의 새 메뉴를 연다.
 * Esc 는 `Popover` 처럼 capture 에서 먼저 받는다. 휠 · 창 크기 · 포커스를 잃으면 닫는다.
 *
 * 보드 파일이 깨져 있으면(`broken`) 문서를 바꾸는 항목은 끈다 — 저장하지 않으니 눌러도 사라진다.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import * as api from "../lib/api";
import type { TaskMeta } from "../lib/api";
import {
  catKeyOf,
  parseSubId,
  subCandidates,
  subFileName,
  subTitle,
  subsOf,
  type CanvasDoc,
  type CanvasNode,
} from "../lib/board";
import { label as catLabel } from "../lib/category";
import { MARK, normalizeStatus, statusOf, TEXT } from "../lib/design";
import type { FileEntry } from "../lib/tree";
import { Box, useExitSnapshot } from "../lib/ui";
import type { MenuTarget } from "./BoardCanvas";
import { highlightAction } from "./TaskMenu";

type Pt = { x: number; y: number };

export interface BoardMenuAt {
  target: MenuTarget;
  /** 메뉴를 띄울 화면 좌표. */
  x: number;
  y: number;
  /** 오른쪽 클릭한 캔버스 좌표 — 새 업무 · 메모 · 영역이 놓일 자리. */
  at: Pt;
}

export interface BoardMenuActions {
  openTask: (t: TaskMeta) => void;
  setHighlight: (t: TaskMeta, on: boolean) => void;
  setStatus: (t: TaskMeta, status: "in-progress" | "on-hold") => void;
  changeCategory: (t: TaskMeta, at: Pt) => void;
  /** 업무 폴더 최상위에 md 를 만들고 보드에 놓는다 — 만들었으면 `true`. */
  createSub: (t: TaskMeta, rel: string) => Promise<boolean>;
  showSub: (t: TaskMeta, rel: string, show: boolean) => void;
  openSub: (nodeId: string) => void;
  hideSub: (nodeId: string) => void;
  edit: (nodeId: string) => void;
  removeNode: (nodeId: string) => void;
  editEdge: (edgeId: string) => void;
  cycleEnds: (edgeId: string) => void;
  flipEdge: (edgeId: string) => void;
  removeEdge: (edgeId: string) => void;
  /** 새 업무 창 — `group` 은 그 자리를 품은 카테고리 영역의 id(없으면 빈 곳). */
  newTask: (at: Pt, group: string | null) => void;
  addNote: (at: Pt) => void;
  addArea: (at: Pt) => void;
  fitAll: () => void;
}

export default function BoardMenu({
  menu,
  doc,
  tasks,
  broken,
  onClose,
  act,
}: {
  menu: BoardMenuAt;
  doc: CanvasDoc;
  /** 노드 id → 살아 있는 업무. */
  tasks: Map<string, TaskMeta>;
  broken: boolean;
  onClose: () => void;
  act: BoardMenuActions;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  useExitSnapshot(ref, "menu");
  const [pos, setPos] = useState<{ x: number; y: number; origin: string } | null>(null);
  const close = useRef(onClose);
  close.current = onClose;

  // 크기를 알게 된 뒤 화면 안으로 되접는다. 서브업무 목록을 읽어 오면 커지므로 그릴 때마다 다시 잰다(같으면 그대로).
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const M = 8;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let x = menu.x;
    let ox = "left";
    if (x + w > window.innerWidth - M) {
      x = Math.max(M, window.innerWidth - M - w);
      ox = "right";
    }
    const flip = menu.y + h > window.innerHeight - M;
    const y = flip ? Math.max(M, Math.min(menu.y - h, window.innerHeight - M - h)) : menu.y;
    const origin = `${flip ? "bottom" : "top"} ${ox}`;
    if (!pos || pos.x !== x || pos.y !== y || pos.origin !== origin) setPos({ x, y, origin });
  });

  // 닫기 — 메뉴 밖 누름 · Esc · 휠 · 창 크기 · 포커스 잃음.
  useEffect(() => {
    const inside = (t: EventTarget | null) => t instanceof Node && !!ref.current?.contains(t);
    const down = (e: MouseEvent) => {
      if (inside(e.target)) return;
      close.current();
      if (e.button !== 0) return;
      // 메뉴를 닫는 누름은 아래로 내려보내지 않는다 — 카드가 골라지거나 끌리지 않게(덮개가 있던 메뉴들과 같다).
      e.preventDefault();
      e.stopPropagation();
      const eat = (c: MouseEvent) => {
        c.preventDefault();
        c.stopPropagation();
      };
      const up = () => {
        window.removeEventListener("mouseup", up, true);
        window.setTimeout(() => window.removeEventListener("click", eat, true), 0);
      };
      window.addEventListener("click", eat, true);
      window.addEventListener("mouseup", up, true);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
      // 이름 칸은 제 Esc 로 칸만 닫는다.
      if (inside(e.target) && e.target instanceof HTMLInputElement) return;
      e.preventDefault();
      close.current();
    };
    const wheel = (e: WheelEvent) => {
      if (!inside(e.target)) close.current();
    };
    const gone = () => close.current();
    document.addEventListener("mousedown", down, true);
    window.addEventListener("keydown", key, true);
    window.addEventListener("wheel", wheel, { capture: true, passive: true });
    window.addEventListener("resize", gone);
    window.addEventListener("blur", gone);
    return () => {
      document.removeEventListener("mousedown", down, true);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("wheel", wheel, true);
      window.removeEventListener("resize", gone);
      window.removeEventListener("blur", gone);
    };
  }, []);

  const t = menu.target;
  const node = t.kind !== "edge" && t.kind !== "space" ? doc.nodes.find((n) => n.id === t.id) : undefined;
  const run = (f: () => void) => () => {
    close.current();
    f();
  };

  let head: ReactNode = null;
  let body: ReactNode = null;

  if (t.kind === "task") {
    const task = tasks.get(t.id);
    if (!task) return null;
    head = <Head badge={<StatusBadge status={task.status} />} title={task.title} />;
    body = <TaskItems task={task} doc={doc} broken={broken} act={act} run={run} at={{ x: menu.x, y: menu.y }} />;
  } else if (t.kind === "sub") {
    const sub = parseSubId(t.id);
    const parent = sub ? tasks.get(`cf-task-${sub.taskId}`) : undefined;
    if (!sub || !node) return null;
    head = <Head badge={<Tag text="MD" fg="#2f5cbb" bg="#eef3fd" />} title={subTitle(sub.rel)} sub={parent ? `↳ ${parent.title}` : undefined} />;
    body = (
      <>
        <Item badge="↗" tone="blue" label="열기" hint="업무와 이 파일" off={!parent} onClick={run(() => act.openSub(t.id))} />
        <Item badge="−" label="보드에서 숨기기" hint="파일은 그대로" off={broken} onClick={run(() => act.hideSub(t.id))} />
      </>
    );
  } else if (t.kind === "note") {
    if (!node) return null;
    head = <Head badge={<Tag text="메모" fg="#8f6d12" bg="#fbf3d6" />} title={firstLine(node.text) || "빈 메모"} />;
    body = (
      <>
        <Item badge="✎" label="고치기" off={broken} onClick={run(() => act.edit(t.id))} />
        <Item badge="×" tone="red" label="지우기" hint="이은 선도 함께" off={broken} onClick={run(() => act.removeNode(t.id))} />
      </>
    );
  } else if (t.kind === "group") {
    if (!node) return null;
    const key = catKeyOf(node);
    if (key !== null) {
      head = <Head badge={<Tag text="CAT" />} title={key ? (node.label ?? key) : catLabel(null)} />;
      body = <SpaceItems at={menu.at} group={node} broken={broken} act={act} run={run} />;
    } else {
      head = <Head badge={<Tag text="영역" />} title={node.label || "영역"} />;
      body = (
        <>
          <Item badge="✎" label="이름 고치기" off={broken} onClick={run(() => act.edit(t.id))} />
          <Item badge="+" tone="blue" label="여기에 메모" off={broken} onClick={run(() => act.addNote(menu.at))} />
          <Sep />
          <Item badge="×" tone="red" label="영역 지우기" hint="안에 든 것은 그대로" off={broken} onClick={run(() => act.removeNode(t.id))} />
        </>
      );
    }
  } else if (t.kind === "other") {
    if (!node) return null;
    head = <Head badge={<Tag text={node.type === "link" ? "링크" : "노드"} />} title={nodeName(node)} />;
    body = <Item badge="×" tone="red" label="보드에서 지우기" hint="파일은 그대로" off={broken} onClick={run(() => act.removeNode(t.id))} />;
  } else if (t.kind === "edge") {
    const ed = doc.edges.find((x) => x.id === t.id);
    if (!ed) return null;
    const a = doc.nodes.find((n) => n.id === ed.fromNode);
    const b = doc.nodes.find((n) => n.id === ed.toNode);
    const name = (n: CanvasNode | undefined) => (n ? (tasks.get(n.id)?.title ?? nodeName(n)) : "?");
    const to = ed.toEnd ?? "arrow";
    const from = ed.fromEnd ?? "none";
    const ends = to === "none" ? "없음" : from === "none" ? "화살표" : "양쪽";
    head = <Head badge={<Tag text="선" />} title={ed.label || `${name(a)} → ${name(b)}`} sub={ed.label ? `${name(a)} → ${name(b)}` : undefined} />;
    body = (
      <>
        <Item badge="✎" label={ed.label ? "이름 고치기" : "이름 붙이기"} off={broken} onClick={run(() => act.editEdge(ed.id))} />
        <Item badge="→" label="끝 모양" hint={`지금 ${ends} · 눌러서 바꾸기`} off={broken} onClick={() => act.cycleEnds(ed.id)} />
        <Item badge="⇄" label="방향 바꾸기" off={broken} onClick={() => act.flipEdge(ed.id)} />
        <Sep />
        <Item badge="×" tone="red" label="선 지우기" off={broken} onClick={run(() => act.removeEdge(ed.id))} />
      </>
    );
  } else if (t.kind === "space") {
    const g = t.cat ? doc.nodes.find((n) => n.id === t.cat) : undefined;
    const key = g ? catKeyOf(g) : null;
    head = g && key !== null ? <Head badge={<Tag text="CAT" />} title={key ? (g.label ?? key) : catLabel(null)} /> : null;
    body = <SpaceItems at={menu.at} group={g} broken={broken} act={act} run={run} area={!g} />;
  }

  return (
    <div
      ref={ref}
      role="menu"
      aria-label="업무 보드 메뉴"
      className={pos ? "cf-menu" : undefined}
      onContextMenu={(e) => e.preventDefault()}
      style={{
        position: "fixed",
        zIndex: 81,
        // 자리를 재기 전 한 프레임은 감춘다 — 되접히기 전 자리에서 자라나기 시작하지 않게.
        visibility: pos ? "visible" : "hidden",
        transformOrigin: pos?.origin,
        minWidth: 210,
        maxWidth: 300,
        background: "#fff",
        border: "1px solid #d9d4ca",
        borderRadius: 6,
        boxShadow: "0 12px 30px rgba(35,33,30,.20)",
        padding: 4,
        left: pos?.x ?? menu.x,
        top: pos?.y ?? menu.y,
      }}
    >
      {head}
      {body}
    </div>
  );
}

// ---- 업무 카드 ------------------------------------------------------------------

type Files = { state: "loading" } | { state: "error" } | { state: "ok"; files: FileEntry[] };

function TaskItems({
  task,
  doc,
  broken,
  act,
  run,
  at,
}: {
  task: TaskMeta;
  doc: CanvasDoc;
  broken: boolean;
  act: BoardMenuActions;
  run: (f: () => void) => () => void;
  at: Pt;
}) {
  const [files, setFiles] = useState<Files>({ state: "loading" });
  const [naming, setNaming] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .listTaskFiles(task.folder)
      .then((f) => alive && setFiles({ state: "ok", files: f }))
      .catch(() => alive && setFiles({ state: "error" }));
    return () => {
      alive = false;
    };
  }, [task.folder]);

  const hi = highlightAction(task);
  const running = normalizeStatus(task.status) === "in-progress";
  const shown = new Set(subsOf(doc.nodes, task.id).map((n) => parseSubId(n.id)!.rel));
  const cands = files.state === "ok" ? subCandidates(files.files) : [];
  // 보드에는 있는데 폴더에 없는 것도 적는다 — 숨기는 길이 있어야 한다.
  const missing = files.state === "ok" ? [...shown].filter((r) => !cands.includes(r)) : [];

  return (
    <>
      <Item badge="↗" tone="blue" label="업무 열기" onClick={run(() => act.openTask(task))} />
      {hi ? (
        <Item badge="!" tone={hi.on ? "mark" : undefined} label={hi.label} hint={hi.hint} onClick={run(() => act.setHighlight(task, hi.on))} />
      ) : (
        <Note>진행 중인 업무만 강조할 수 있습니다</Note>
      )}
      <Item
        badge="●"
        label={running ? "보류로 바꾸기" : "진행 중으로 바꾸기"}
        onClick={run(() => act.setStatus(task, running ? "on-hold" : "in-progress"))}
      />
      <Item badge="#" label="카테고리 바꾸기…" hint={catLabel(task.category)} onClick={run(() => act.changeCategory(task, at))} />
      <Sep />
      {naming ? (
        <NameRow
          files={files.state === "ok" ? files.files : []}
          onCancel={() => setNaming(false)}
          onSubmit={async (rel) => {
            const ok = await act.createSub(task, rel);
            if (ok) run(() => {})();
            return ok;
          }}
        />
      ) : (
        <Item badge="+" tone="blue" label="서브업무 만들기…" hint="새 md 파일" off={broken} onClick={() => setNaming(true)} />
      )}
      <div style={{ padding: "6px 8px 3px", fontSize: 10.5, fontWeight: 600, color: TEXT.sub, letterSpacing: 0.2 }}>
        보드에 보일 서브업무
      </div>
      <div style={{ maxHeight: 220, overflowY: "auto" }}>
        {files.state === "loading" && <Note>읽는 중…</Note>}
        {files.state === "error" && <Note>파일 목록을 읽지 못했습니다</Note>}
        {files.state === "ok" && !cands.length && !missing.length && <Note>업무 폴더에 md 파일이 없습니다 — 위에서 만드세요</Note>}
        {cands.map((rel) => {
          const on = shown.has(rel);
          return (
            <Item
              key={rel}
              role="menuitemcheckbox"
              checked={on}
              label={subTitle(rel)}
              title={rel}
              hint={rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : undefined}
              off={broken}
              onClick={() => act.showSub(task, rel, !on)}
            />
          );
        })}
        {missing.map((rel) => (
          <Item
            key={rel}
            role="menuitemcheckbox"
            checked
            label={subTitle(rel)}
            title={rel}
            hint="파일 없음"
            off={broken}
            onClick={() => act.showSub(task, rel, false)}
          />
        ))}
      </div>
    </>
  );
}

/** 서브업무 이름 칸 — Enter 로 만든다(한글 조합 중 Enter 는 조합 확정일 뿐). Esc · 빈 이름은 칸만 닫는다. */
function NameRow({ files, onCancel, onSubmit }: { files: FileEntry[]; onCancel: () => void; onSubmit: (rel: string) => Promise<boolean> }) {
  const [v, setV] = useState("");
  const [busy, setBusy] = useState(false);
  const check = subFileName(v, files);
  const err = v.trim() ? check.error : null;
  const submit = async () => {
    if (busy) return;
    if (!check.rel) {
      onCancel();
      return;
    }
    if (check.error) return;
    setBusy(true);
    // 만들었으면 메뉴가 닫힌다 — 못 만들었으면(같은 이름 등) 칸에 남아 고친다.
    await onSubmit(check.rel);
    setBusy(false);
  };
  return (
    <div style={{ padding: "4px 6px 6px" }}>
      <input
        autoFocus
        value={v}
        disabled={busy}
        placeholder="서브업무 이름 — Enter"
        aria-label="서브업무 이름"
        aria-invalid={!!err}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void submit();
          } else if (e.key === "Escape" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          }
        }}
        style={{
          width: "100%",
          boxSizing: "border-box",
          height: 26,
          border: `1px solid ${err ? "#d9a7a0" : "#3a6fd8"}`,
          borderRadius: 4,
          padding: "0 7px",
          fontSize: 12,
          outline: "none",
          boxShadow: err ? undefined : "0 0 0 3px rgba(58,111,216,.12)",
        }}
      />
      <div style={{ marginTop: 4, fontSize: 11, lineHeight: 1.5, color: err ? "#b0473a" : TEXT.sub }}>
        {err ?? (check.rel ? `${check.rel} — 업무 폴더에 만들고 보드에 놓습니다` : "업무 폴더 최상위에 md 파일로 만듭니다")}
      </div>
    </div>
  );
}

// ---- 빈 곳 · 카테고리 영역 ---------------------------------------------------------

function SpaceItems({
  at,
  group,
  broken,
  act,
  run,
  area,
}: {
  at: Pt;
  group: CanvasNode | undefined;
  broken: boolean;
  act: BoardMenuActions;
  run: (f: () => void) => () => void;
  /** 여기에 영역 — 카테고리 영역 안에는 두지 않는다(그 열과 함께 끌려다닌다). */
  area?: boolean;
}) {
  const key = group ? catKeyOf(group) : null;
  return (
    <>
      <Item
        badge="+"
        tone="blue"
        label={key ? "이 카테고리로 새 업무" : "새 업무"}
        hint={key === "" ? "미분류" : "이 자리에 놓입니다"}
        onClick={run(() => act.newTask(at, group?.id ?? null))}
      />
      <Item badge="✎" label="여기에 메모" off={broken} onClick={run(() => act.addNote(at))} />
      {area && <Item badge="▭" label="여기에 영역" off={broken} onClick={run(() => act.addArea(at))} />}
      <Sep />
      <Item badge="⤢" label="전체 보기" onClick={run(act.fitAll)} />
    </>
  );
}

// ---- 부품 -------------------------------------------------------------------------

function firstLine(text: string | undefined): string {
  const line = (text ?? "").split(/\r?\n/).find((l) => l.trim()) ?? "";
  return line.replace(/^\s*#{1,6}\s+/, "").trim();
}

function nodeName(n: CanvasNode): string {
  if (n.type === "text") return firstLine(n.text) || "메모";
  if (n.type === "group") return n.label || "영역";
  if (n.type === "link") return n.url ?? "링크";
  const sub = parseSubId(n.id);
  if (sub) return subTitle(sub.rel);
  return (n.file ?? "").split("/").pop() || "노드";
}

function Head({ badge, title, sub }: { badge: ReactNode; title: string; sub?: string }) {
  return (
    <div style={{ padding: "5px 8px 6px 8px", borderBottom: "1px solid #f0ede7", marginBottom: 3 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        {badge}
        <span
          title={title}
          style={{ fontSize: 11.5, fontWeight: 600, color: "#3a3630", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
        >
          {title}
        </span>
      </div>
      {sub && (
        <div
          title={sub}
          style={{ marginTop: 2, fontSize: 11, color: TEXT.sub, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
        >
          {sub}
        </div>
      )}
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const st = statusOf(status);
  return <Tag text={st.label} fg={st.fg} bg={st.bg} plain />;
}

function Tag({ text, fg = "#6a665e", bg = "#f0ede7", plain }: { text: string; fg?: string; bg?: string; plain?: boolean }) {
  return (
    <span
      style={{
        flex: "0 0 auto",
        fontFamily: plain ? undefined : "'Roboto Mono',monospace",
        fontSize: plain ? 10 : 8.5,
        fontWeight: 600,
        borderRadius: 2,
        padding: plain ? "0 4px" : "1px 3px",
        lineHeight: plain ? "15px" : undefined,
        color: fg,
        background: bg,
      }}
    >
      {text}
    </span>
  );
}

const TONES: Record<string, { fg: string; bg: string }> = {
  blue: { fg: "#2f5cbb", bg: "#eef3fd" },
  red: { fg: "#b0473a", bg: "#fbeeec" },
  mark: { fg: MARK.ink, bg: MARK.soft },
};

function Item({
  badge,
  tone,
  label,
  hint,
  title,
  off,
  checked,
  role = "menuitem",
  onClick,
}: {
  badge?: string;
  tone?: keyof typeof TONES;
  label: string;
  hint?: string;
  title?: string;
  off?: boolean;
  checked?: boolean;
  role?: string;
  onClick: () => void;
}) {
  const c = (tone && TONES[tone]) || { fg: "#6a665e", bg: "#f0ede7" };
  const check = checked !== undefined;
  return (
    <Box
      role={role}
      aria-disabled={off || undefined}
      aria-checked={check ? checked : undefined}
      title={off ? "보드 파일이 깨져 있어 바꾸지 않습니다" : title}
      onClick={() => {
        if (!off) onClick();
      }}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: "6px 8px",
        borderRadius: 4,
        cursor: off ? "default" : "pointer",
        opacity: off ? 0.45 : 1,
      }}
      hover={off ? undefined : { background: "#f2efe9" }}
    >
      {check ? (
        <span
          aria-hidden
          style={{
            width: 13,
            height: 13,
            flex: "0 0 auto",
            boxSizing: "border-box",
            borderRadius: 3,
            border: `1.5px solid ${checked ? "#3a6fd8" : "#b5afa2"}`,
            background: checked ? "#3a6fd8" : "#fff",
            color: "#fff",
            fontSize: 9,
            lineHeight: "10px",
            textAlign: "center",
          }}
        >
          {checked ? "✓" : ""}
        </span>
      ) : (
        badge && (
          <span
            style={{
              flex: "0 0 auto",
              minWidth: 10,
              textAlign: "center",
              fontFamily: "'Roboto Mono',monospace",
              fontSize: 9,
              fontWeight: 600,
              borderRadius: 2,
              padding: "1px 4px",
              color: c.fg,
              background: c.bg,
            }}
          >
            {badge}
          </span>
        )
      )}
      <span
        style={{
          fontSize: 12,
          color: tone === "red" ? "#a13f33" : "#3a3630",
          flex: 1,
          minWidth: 0,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {label}
      </span>
      {hint && (
        <span style={{ flex: "0 1 auto", fontSize: 11, color: TEXT.sub, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 140 }}>
          {hint}
        </span>
      )}
    </Box>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <div style={{ padding: "6px 8px", fontSize: 11.5, color: TEXT.sub, lineHeight: 1.5 }}>{children}</div>;
}

function Sep() {
  return <div style={{ height: 1, background: "#f0ede7", margin: "3px 0" }} />;
}
