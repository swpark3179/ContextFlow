/**
 * 업무 보드의 우클릭 메뉴 — 오른쪽 클릭한 것(`MenuTarget`)에 맞는 일만.
 *
 * * 업무 카드: 열기 · 강조 · 진행 ↔ 보류 · 카테고리 · **서브업무 만들기**(새 md) · **서브업무 보이기 · 숨기기**(폴더의 md 목록)
 *   · **보드에서 숨기기**(숨긴 목록으로 — 서브업무 · 이은 것과 함께)
 * * 서브업무 카드: 열기(업무와 그 파일) · 보드에서 숨기기(파일은 그대로)
 * * 메모: 고치기 · **글자 크기 · 색** · 지우기. 체크리스트: 고치기 · 지우기. 그림: 원래 비율로 · 보드에서 지우기(파일은 그대로)
 * * 업무 · 서브업무 · 메모 · 체크리스트 · 인라인 카드: **완료 표시**(사선 — 업무의 진행 상태는 그대로) · **오늘의 한일로
 *   등록 · 오늘의 한일에서 제거**(오늘 줄만 — 지난 날의 줄은 그대로). 보드는 저절로 기록하지 않는다. 그림까지 더해
 *   **예정일**(자유 글 — 카드 오른쪽 위 빨간 상자)
 * * 선: 이름 · 끝 모양 · 방향 바꾸기 · 지우기. 사용자 영역 이름표: 이름 고치기 · 지우기
 * * 인라인 템플릿 카드: **상세 입력 · 상세 수정**(카드에 적는다 — 오늘 등록한 카드면 그 줄도) · 보드에서 지우기(기록은 그대로)
 * * 자유선: 굵기 · 색 · 지우기
 * * 카테고리 영역 안 · 빈 곳: **이 카테고리로 새 업무**(그 자리에 놓인다) · **인라인 템플릿 업무** · **체크리스트**(한 건 ·
 *   여러 건) · 여기에 메모 · 여기에 영역 · 전체 보기. 카테고리 영역은 **이 카테고리 숨기기** 도
 * * 여럿을 고른 채: 겹침 순서(일괄) · **격자로 정돈**(고른 것만) · **완료 표시**(고른 카드 모두) · 지우기 · 선택 해제
 * * 노드마다 **겹침 순서** — 맨 앞으로 · 앞으로 · 뒤로 · 맨 뒤로(메뉴는 닫지 않는다 — 몇 번이고 누른다)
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
  DUE_MAX,
  INK_COLOR,
  INK_WIDTHS,
  NOW_MAX,
  PRESETS,
  TEXT_COLORS,
  TEXT_SIZES,
  catKeyOf,
  checkOf,
  doneOf,
  dueOf,
  inkWidthOf,
  inlineOf,
  isCheckNode,
  isImageNode,
  isInk,
  isInlineNode,
  isSubNode,
  isTaskNode,
  markable,
  memoLine,
  movingSet,
  nowOf,
  parseSubId,
  restackable,
  subCandidates,
  subFileName,
  subTitle,
  subsOf,
  textStyleOf,
  type CanvasDoc,
  type CanvasNode,
  type CheckMode,
  type StackOp,
  type TextStyle,
} from "../lib/board";
import { label as catLabel } from "../lib/category";
import { MARK, NOW, normalizeStatus, statusOf, TEXT } from "../lib/design";
import { render, type InlineTemplate } from "../lib/inline";
import type { FileEntry } from "../lib/tree";
import { workLabel, type WorkCategory } from "../lib/worklog";
import { Box, useExitSnapshot } from "../lib/ui";
import type { MenuTarget } from "./BoardCanvas";
import { CHECK_NAME, shortDay, type RegState } from "./BoardCards";
import { useWorklog } from "../store/worklogStore";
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
  /** 겹침 순서 — 여럿이면 함께(고른 것끼리의 순서는 그대로). */
  restack: (ids: string[], op: StackOp) => void;
  /** [격자로 정돈] — 고른 것만. */
  arrange: (ids: string[]) => void;
  /** [AI 로 배치] — 고른 것만. AI 가 묶음 · 흐름 방향을 고르고, 선으로 이어진 것은 함께 화살표 방향으로 — 카드가 든 영역 안에서. */
  arrangeAI: (ids: string[]) => void;
  /** 그 자리에 인라인 템플릿 카드를 놓는다(칸은 비고 기록 전). */
  addInline: (at: Pt, tplId: string) => void;
  /** 템플릿 화면의 인라인 탭으로. */
  openInlineTemplates: () => void;
  /** 인라인 카드의 상세 입력 · 수정 대화상자. */
  inlineDetail: (nodeId: string) => void;
  /** 오늘의 한일로 등록 — 업무 · 서브업무 · 메모 · 체크리스트 · 인라인 카드. 카테고리 · 수행시간을 묻는 팝업을 연다. */
  regToday: (nodeId: string) => void;
  /** 오늘의 한일에서 제거 — 오늘 줄만(지난 날의 줄은 그대로). */
  unregToday: (nodeId: string) => void;
  /** 오늘 등록한 줄의 카테고리 · 수행시간을 고친다. */
  workToday: (nodeId: string) => void;
  /** 예정일 — `null` 이면 뗀다. */
  setDue: (nodeId: string, due: string | null) => void;
  /** '지금 하는 업무'(보드 왼쪽 패널 · 도는 고리)에 넣거나 뺀다 — 업무 · 서브업무 카드만, 최대 `NOW_MAX` 개. */
  setNow: (nodeId: string, on: boolean) => void;
  /** 완료 표시(사선)를 붙이거나 뗀다 — 표시할 수 있는 카드만. 업무의 진행 상태는 그대로다. */
  setDone: (nodeIds: string[], on: boolean) => void;
  /** 메모 전체의 글자 크기 · 색. */
  setTextStyle: (ids: string[], patch: Partial<TextStyle>) => void;
  /** 그 자리에 체크리스트 카드를 놓고 곧바로 적는다. */
  addCheck: (at: Pt, mode: CheckMode) => void;
  /** 업무를 보드에서 숨긴다(숨긴 목록으로). */
  hideTask: (t: TaskMeta) => void;
  /** 카테고리 영역과 그 카테고리 업무를 모두 숨긴다. */
  hideCategory: (groupId: string) => void;
  /** 그림 카드를 그림의 원래 비율로(넓이는 그대로). */
  imageNatural: (nodeId: string) => void;
  setInkWidth: (ids: string[], width: number) => void;
  paintNodes: (ids: string[], color: string | undefined) => void;
  /** 여럿을 지운다 — 업무 카드는 빼고(완료하면 빠진다), 서브업무는 보드에서만. */
  removeMany: (ids: string[]) => void;
  clearSel: () => void;
}

export default function BoardMenu({
  menu,
  doc,
  tasks,
  templates,
  reg,
  broken,
  onClose,
  act,
}: {
  menu: BoardMenuAt;
  doc: CanvasDoc;
  /** 노드 id → 살아 있는 업무. */
  tasks: Map<string, TaskMeta>;
  /** 인라인 템플릿(보관한 것까지 — 카드가 가리킬 수 있다). 새로 놓는 목록에는 보관하지 않은 것만. */
  templates: InlineTemplate[];
  /** 카드 → 오늘의 한일 등록 상태. */
  reg: Map<string, RegState>;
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
  // 안쪽에서만 바뀌어 커져도(인라인 템플릿 목록으로 바뀜) 다시 재도록 — 그때는 이 컴포넌트가 다시 그려지지 않는다.
  const [, setResized] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setResized((n) => n + 1));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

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
  const node = t.kind !== "edge" && t.kind !== "space" && t.kind !== "multi" ? doc.nodes.find((n) => n.id === t.id) : undefined;
  const order = (ids: string[]) => <OrderGrid ids={ids} doc={doc} broken={broken} act={act} />;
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
    body = (
      <TaskItems task={task} taskId={t.id} doc={doc} reg={reg} broken={broken} act={act} run={run} at={{ x: menu.x, y: menu.y }} />
    );
  } else if (t.kind === "sub") {
    const sub = parseSubId(t.id);
    const parent = sub ? tasks.get(`cf-task-${sub.taskId}`) : undefined;
    if (!sub || !node) return null;
    head = <Head badge={<Tag text="MD" fg="#2f5cbb" bg="#eef3fd" />} title={subTitle(sub.rel)} sub={parent ? `↳ ${parent.title}` : undefined} />;
    body = (
      <>
        <Item badge="↗" tone="blue" label="열기" hint="업무와 이 파일" off={!parent} onClick={run(() => act.openSub(t.id))} />
        <NowItem id={t.id} doc={doc} broken={broken} act={act} run={run} />
        <Sep />
        <DoneItem ids={[t.id]} on={doneOf(node)} broken={broken} act={act} run={run} />
        <RegItems id={t.id} reg={reg} off={!parent} why="부모 업무가 목록에 없습니다" act={act} run={run} />
        <DueItems node={node} broken={broken} act={act} run={run} />
        <Sep />
        {order([t.id])}
        <Sep />
        <Item badge="−" label="보드에서 숨기기" hint="파일은 그대로" off={broken} onClick={run(() => act.hideSub(t.id))} />
      </>
    );
  } else if (t.kind === "note") {
    if (!node) return null;
    head = <Head badge={<Tag text="메모" fg="#8f6d12" bg="#fbf3d6" />} title={firstLine(node.text) || "빈 메모"} />;
    const line = memoLine(node.text);
    body = (
      <>
        <Item badge="✎" label="고치기" off={broken} onClick={run(() => act.edit(t.id))} />
        <Sep />
        <DoneItem ids={[t.id]} on={doneOf(node)} broken={broken} act={act} run={run} />
        <RegItems
          id={t.id}
          reg={reg}
          title={line.title ? `「${line.title}」${line.body ? " — 나머지 줄은 내용으로" : ""}` : undefined}
          off={broken || !line.title}
          why={line.title ? undefined : "빈 메모입니다"}
          act={act}
          run={run}
        />
        <DueItems node={node} broken={broken} act={act} run={run} />
        <Sep />
        <TextStyleRows ids={[t.id]} style={textStyleOf(node)} broken={broken} act={act} />
        <Sep />
        {order([t.id])}
        <Sep />
        <Item badge="×" tone="red" label="지우기" hint="이은 선도 함께" off={broken} onClick={run(() => act.removeNode(t.id))} />
      </>
    );
  } else if (t.kind === "check") {
    const data = node && checkOf(node);
    if (!node || !data) return null;
    const done = data.items.filter((i) => i.done).length;
    head = (
      <Head
        badge={<Tag text="☑" fg="#22764b" bg="#e3f4ea" />}
        title={data.title || data.items[0]?.text || "빈 체크리스트"}
        sub={`체크리스트 ${CHECK_NAME[data.mode]} · ${done}/${data.items.length} 완료`}
      />
    );
    body = (
      <>
        <Item badge="✎" label="고치기" hint={data.mode === "many" ? "Enter 로 다음 항목" : undefined} off={broken} onClick={run(() => act.edit(t.id))} />
        <Sep />
        <DoneItem ids={[t.id]} on={doneOf(node)} broken={broken} act={act} run={run} />
        <RegItems
          id={t.id}
          reg={reg}
          off={broken || !data.items.length}
          why={data.items.length ? undefined : "빈 체크리스트입니다"}
          act={act}
          run={run}
        />
        <DueItems node={node} broken={broken} act={act} run={run} />
        <Sep />
        {order([t.id])}
        <Sep />
        <Item badge="×" tone="red" label="지우기" hint="이은 선도 함께" off={broken} onClick={run(() => act.removeNode(t.id))} />
      </>
    );
  } else if (t.kind === "image") {
    if (!node) return null;
    const name = (node.file ?? "").split("/").pop() || "그림";
    head = <Head badge={<Tag text="IMG" />} title={name} sub={node.file} />;
    body = (
      <>
        <Item badge="⤡" label="원래 비율로" hint="넓이는 그대로" off={broken} onClick={run(() => act.imageNatural(t.id))} />
        <DueItems node={node} broken={broken} act={act} run={run} />
        <Sep />
        {order([t.id])}
        <Sep />
        <Item badge="×" tone="red" label="보드에서 지우기" hint="파일은 그대로" off={broken} onClick={run(() => act.removeNode(t.id))} />
      </>
    );
  } else if (t.kind === "inline") {
    const data = node && inlineOf(node);
    if (!node || !data) return null;
    const tpl = templates.find((x) => x.id === data.tpl);
    const r = reg.get(t.id);
    const today = r?.kind === "today";
    head = (
      <Head
        badge={<Tag text="⚡" fg="#2f5cbb" bg="#eef3fd" />}
        title={tpl?.name ?? "없는 템플릿"}
        sub={tpl ? render(tpl.pattern, data.vals) : "템플릿이 지워졌습니다"}
      />
    );
    body = (
      <>
        <Item
          badge="✎"
          tone="blue"
          label={today ? "상세 수정…" : "상세 입력…"}
          hint={today ? "오늘 줄도 고친다" : "카드에 적는다"}
          off={broken || !tpl}
          why={!tpl ? "템플릿이 지워져 상세 입력을 할 수 없습니다" : undefined}
          onClick={run(() => act.inlineDetail(t.id))}
        />
        <Sep />
        <DoneItem ids={[t.id]} on={doneOf(node)} broken={broken} act={act} run={run} />
        <RegItems
          id={t.id}
          reg={reg}
          off={broken || !tpl}
          why={!tpl ? "템플릿이 지워졌습니다" : undefined}
          act={act}
          run={run}
        />
        <DueItems node={node} broken={broken} act={act} run={run} />
        <Sep />
        {order([t.id])}
        <Sep />
        <Item badge="×" tone="red" label="보드에서 지우기" hint="오늘의 한일 기록은 그대로" off={broken} onClick={run(() => act.removeNode(t.id))} />
      </>
    );
  } else if (t.kind === "ink") {
    if (!node) return null;
    head = <Head badge={<Tag text="선" />} title="자유선" />;
    body = (
      <>
        <InkRows ids={[t.id]} width={inkWidthOf(node)} color={node.color} broken={broken} act={act} />
        <Sep />
        {order([t.id])}
        <Sep />
        <Item badge="×" tone="red" label="지우기" off={broken} onClick={run(() => act.removeNode(t.id))} />
      </>
    );
  } else if (t.kind === "multi") {
    const have = new Set(doc.nodes.map((n) => n.id));
    const ids = t.ids.filter((id) => have.has(id));
    if (ids.length < 2) return null;
    const picked = doc.nodes.filter((n) => ids.includes(n.id));
    const removable = picked.filter((n) => !isTaskNode(n)).length;
    const inks = picked.filter(isInk);
    // 정돈할 단위 — 고른 영역에 든 것 · 고른 업무의 서브카드는 따로 놓이지 않는다.
    const followers = new Set(picked.flatMap((n) => [...movingSet(doc, [n.id])].filter((x) => x !== n.id)));
    const units = picked.filter((n) => !followers.has(n.id)).length;
    const marks = picked.filter(markable);
    head = <Head badge={<Tag text={String(ids.length)} fg="#2f5cbb" bg="#eef3fd" />} title={`${ids.length}개 선택`} sub={kinds(picked, tasks)} />;
    body = (
      <>
        {order(ids)}
        <Item
          badge="✦"
          tone="violet"
          label="AI 로 배치"
          hint="영역 안에서 · 선 유지"
          title="AI 가 고른 것의 묶음 · 흐름 방향을 검토하고 날려 보냅니다 — 카드는 자기가 든 영역 안에서, 화살표는 엇갈리지 않게 이어진 채 화살표 방향으로. 모자라면 영역을 넓히고 이웃을 비켜 놓습니다"
          off={broken || units < 2}
          why={units < 2 ? "따로 놓을 것이 하나뿐입니다 — 영역에 든 것은 영역을 따라갑니다" : undefined}
          onClick={run(() => act.arrangeAI(ids))}
        />
        <Item
          badge="▦"
          label="격자로 정돈"
          hint="선택한 것만"
          off={broken || units < 2}
          why={units < 2 ? "따로 놓을 것이 하나뿐입니다 — 영역에 든 것은 영역을 따라갑니다" : undefined}
          onClick={run(() => act.arrange(ids))}
        />
        {marks.length > 0 && (
          <DoneItem
            ids={marks.map((n) => n.id)}
            on={marks.every(doneOf)}
            hint={`${marks.length}개${marks.length < ids.length ? " — 카드만" : ""}`}
            broken={broken}
            act={act}
            run={run}
          />
        )}
        {inks.length > 0 && inks.length === picked.length && (
          <InkRows ids={ids} width={inkWidthOf(inks[0])} color={inks[0].color} broken={broken} act={act} />
        )}
        <Sep />
        <Item
          badge="×"
          tone="red"
          label="선택한 것 지우기"
          hint={removable < ids.length ? "업무 카드는 빼고" : undefined}
          off={broken || !removable}
          why={!removable ? "업무 카드는 지우지 않습니다 — 완료하면 빠집니다" : undefined}
          onClick={run(() => act.removeMany(ids))}
        />
        <Item badge="∅" label="선택 해제" onClick={run(act.clearSel)} />
      </>
    );
  } else if (t.kind === "group") {
    if (!node) return null;
    const key = catKeyOf(node);
    if (key !== null) {
      head = <Head badge={<Tag text="CAT" />} title={key ? (node.label ?? key) : catLabel(null)} />;
      body = (
        <>
          <SpaceItems at={menu.at} group={node} templates={templates} broken={broken} act={act} run={run} />
          <Sep />
          {order([t.id])}
          <Sep />
          <Item
            badge="−"
            label="이 카테고리 숨기기"
            hint="업무 · 메모와 함께"
            title="이 영역과 그 카테고리 업무를 모두 보드에서 숨깁니다 — 머리띠의 [숨김] 에서 다시 가져옵니다"
            off={broken}
            onClick={run(() => act.hideCategory(t.id))}
          />
        </>
      );
    } else {
      head = <Head badge={<Tag text="영역" />} title={node.label || "영역"} />;
      body = (
        <>
          <Item badge="✎" label="이름 고치기" off={broken} onClick={run(() => act.edit(t.id))} />
          <Item badge="+" tone="blue" label="여기에 메모" off={broken} onClick={run(() => act.addNote(menu.at))} />
          <CheckAdd at={menu.at} broken={broken} act={act} run={run} />
          <Sep />
          {order([t.id])}
          <Sep />
          <Item badge="×" tone="red" label="영역 지우기" hint="안에 든 것은 그대로" off={broken} onClick={run(() => act.removeNode(t.id))} />
        </>
      );
    }
  } else if (t.kind === "other") {
    if (!node) return null;
    head = <Head badge={<Tag text={node.type === "link" ? "링크" : "노드"} />} title={nodeName(node)} />;
    body = (
      <>
        {order([t.id])}
        <Sep />
        <Item badge="×" tone="red" label="보드에서 지우기" hint="파일은 그대로" off={broken} onClick={run(() => act.removeNode(t.id))} />
      </>
    );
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
    body = <SpaceItems at={menu.at} group={g} templates={templates} broken={broken} act={act} run={run} area={!g} />;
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
  taskId,
  doc,
  reg,
  broken,
  act,
  run,
  at,
}: {
  task: TaskMeta;
  /** 업무 카드의 노드 id. */
  taskId: string;
  doc: CanvasDoc;
  reg: Map<string, RegState>;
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
  const node = doc.nodes.find((n) => n.id === taskId);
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
      {node && <NowItem id={taskId} doc={doc} broken={broken} act={act} run={run} />}
      <Item
        badge="●"
        label={running ? "보류로 바꾸기" : "진행 중으로 바꾸기"}
        onClick={run(() => act.setStatus(task, running ? "on-hold" : "in-progress"))}
      />
      <Item badge="#" label="카테고리 바꾸기…" hint={catLabel(task.category)} onClick={run(() => act.changeCategory(task, at))} />
      <Sep />
      {node && <DoneItem ids={[taskId]} on={doneOf(node)} broken={broken} act={act} run={run} task />}
      <RegItems id={taskId} reg={reg} act={act} run={run} />
      {node && <DueItems node={node} broken={broken} act={act} run={run} />}
      <Sep />
      <OrderGrid ids={[taskId]} doc={doc} broken={broken} act={act} />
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
      <Sep />
      <Item
        badge="−"
        label="보드에서 숨기기"
        hint="숨긴 목록으로"
        title="업무 카드와 서브업무 카드, 선으로 이어 둔 메모 · 체크리스트 · 그림을 함께 숨깁니다(다른 업무에도 이어진 것은 남깁니다). 머리띠의 [숨김] 에서 다시 가져옵니다."
        off={broken}
        onClick={run(() => act.hideTask(task))}
      />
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
  templates,
  broken,
  act,
  run,
  area,
}: {
  at: Pt;
  group: CanvasNode | undefined;
  templates: InlineTemplate[];
  broken: boolean;
  act: BoardMenuActions;
  run: (f: () => void) => () => void;
  /** 여기에 영역 — 카테고리 영역 안에는 두지 않는다(그 열과 함께 끌려다닌다). */
  area?: boolean;
}) {
  const key = group ? catKeyOf(group) : null;
  const [picking, setPicking] = useState(false);
  const live = templates.filter((x) => !x.archived);
  if (picking) {
    return (
      <>
        <Item badge="‹" label="인라인 템플릿 업무" hint="칸은 비워 둬도 된다" onClick={() => setPicking(false)} />
        <div style={{ maxHeight: 240, overflowY: "auto" }}>
          {live.length ? (
            live.map((x) => (
              <Item
                key={x.id}
                badge="⚡"
                tone="blue"
                label={x.name}
                hint={render(x.pattern, {})}
                title={x.pattern}
                off={broken}
                onClick={run(() => act.addInline(at, x.id))}
              />
            ))
          ) : (
            <>
              <Note>인라인 템플릿이 없습니다 — 값만 바뀌는 짧은 일을 문장 패턴으로 만들어 두면 여기서 카드로 놓습니다.</Note>
              <Item badge="+" tone="blue" label="인라인 템플릿 만들기 →" onClick={run(act.openInlineTemplates)} />
            </>
          )}
        </div>
      </>
    );
  }
  return (
    <>
      <Item
        badge="+"
        tone="blue"
        label={key ? "이 카테고리로 새 업무" : "새 업무"}
        hint={key === "" ? "미분류" : "이 자리에 놓입니다"}
        onClick={run(() => act.newTask(at, group?.id ?? null))}
      />
      <Item
        badge="⚡"
        tone="blue"
        label="인라인 템플릿 업무"
        hint={live.length ? `${live.length}개 ›` : "›"}
        off={broken}
        onClick={() => setPicking(true)}
      />
      <CheckAdd at={at} broken={broken} act={act} run={run} />
      <Item badge="✎" label="여기에 메모" off={broken} onClick={run(() => act.addNote(at))} />
      {area && <Item badge="▭" label="여기에 영역" off={broken} onClick={run(() => act.addArea(at))} />}
      <Sep />
      <Item badge="⤢" label="전체 보기" onClick={run(act.fitAll)} />
    </>
  );
}

/** [체크리스트] — 한 건 · 여러 건을 한 줄에서 고른다. 놓이면 곧바로 적는 상태가 된다. */
function CheckAdd({ at, broken, act, run }: { at: Pt; broken: boolean; act: BoardMenuActions; run: (f: () => void) => () => void }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 4, padding: "2px 4px 2px 8px" }}>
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
          color: TONES.green.fg,
          background: TONES.green.bg,
        }}
      >
        ☑
      </span>
      <span style={{ fontSize: 12, color: "#3a3630", flex: 1, marginLeft: 4 }}>체크리스트</span>
      {(["one", "many"] as CheckMode[]).map((m) => (
        <Box
          key={m}
          role="menuitem"
          aria-disabled={broken || undefined}
          title={m === "one" ? "할 일 하나 — Enter 로 마침" : "여러 항목 — Enter 로 다음 항목을 곧바로"}
          onClick={() => {
            if (!broken) run(() => act.addCheck(at, m))();
          }}
          style={{
            height: 24,
            padding: "0 9px",
            display: "flex",
            alignItems: "center",
            borderRadius: 4,
            border: "1px solid #ece8e0",
            fontSize: 11.5,
            color: broken ? "#b5afa2" : "#3a3630",
            cursor: broken ? "default" : "pointer",
          }}
          hover={broken ? undefined : { background: "#e9f5ee", border: "1px solid #bfe0cc" }}
        >
          {CHECK_NAME[m]}
        </Box>
      ))}
    </div>
  );
}

// ---- 완료 표시 · 오늘의 한일 · 예정일 · 글자 ----------------------------------------------

/**
 * [지금 하는 업무로] 또는 [지금 하는 업무에서 빼기] — 보드에서 지금 손대는 2~3개를 따로 고른다('강조'와 별개). 가득 찼으면
 * 꺼 두고 까닭을 적는다(패널에서 하나를 빼야 한다).
 */
function NowItem({
  id,
  doc,
  broken,
  act,
  run,
}: {
  id: string;
  doc: CanvasDoc;
  broken: boolean;
  act: BoardMenuActions;
  run: (f: () => void) => () => void;
}) {
  const ids = nowOf(doc);
  const on = ids.includes(id);
  const full = !on && ids.length >= NOW_MAX;
  return (
    <Item
      badge="◎"
      tone={on ? "now" : undefined}
      label={on ? "지금 하는 업무에서 빼기" : "지금 하는 업무로"}
      hint={on ? `${ids.indexOf(id) + 1}번째` : `${ids.length}/${NOW_MAX}`}
      title="보드 왼쪽 패널에 모아 보고, 카드 둘레에 도는 고리를 두릅니다 — 강조와는 따로입니다."
      off={broken || full}
      why={full ? `지금 하는 업무는 ${NOW_MAX}개까지입니다 — 패널에서 하나를 빼고 넣으세요` : undefined}
      onClick={run(() => act.setNow(id, !on))}
    />
  );
}

/**
 * [완료 표시] — 켜면 카드에 사선 · 흐리게, 다시 누르면 뗀다. 업무를 완료하는 것(보드에서 빠진다)과 다르다 — 아직 이어지는
 * 흐름에서 끝난 단계를 보려는 표시일 뿐, 진행 상태 · 오늘의 한일은 그대로다. 여럿이면 모두 표시돼 있을 때만 켜져 보이고,
 * 누르면 모두 뗀다(아니면 모두 붙인다).
 */
function DoneItem({
  ids,
  on,
  hint,
  task,
  broken,
  act,
  run,
}: {
  ids: string[];
  on: boolean;
  hint?: string;
  /** 업무 카드 — 진행 상태의 완료와 헷갈리지 않게 까닭을 적는다. */
  task?: boolean;
  broken: boolean;
  act: BoardMenuActions;
  run: (f: () => void) => () => void;
}) {
  return (
    <Item
      role="menuitemcheckbox"
      checked={on}
      label="완료 표시"
      hint={hint ?? "사선 · 상태는 그대로"}
      title={
        task
          ? "카드에 사선만 긋습니다. 업무의 진행 상태는 바뀌지 않습니다 — 보드에서 빼려면 업무를 열어 완료하세요."
          : "카드에 사선을 긋고 흐리게 합니다 — 다시 누르면 뗍니다. 오늘의 한일에는 남지 않습니다."
      }
      off={broken}
      onClick={run(() => act.setDone(ids, !on))}
    />
  );
}

/**
 * [오늘의 한일로 등록] 또는 [오늘의 한일에서 제거] — 오늘 줄이 있는가로 정한다. 지난 날의 줄은 지우지 않는다(힌트로만
 * 알린다). 오늘 줄에는 [카테고리 · 수행시간…] 이 함께 붙는다 — 등록할 때 미룬 것을 여기서 정한다. 등록은 보드 파일이 깨져도 업무 · 서브업무는 된다(문서를 바꾸지 않는다) — 메모 등은 `off` 로 끈다.
 */
function RegItems({
  id,
  reg,
  title,
  off,
  why,
  act,
  run,
}: {
  id: string;
  reg: Map<string, RegState>;
  title?: string;
  off?: boolean;
  why?: string;
  act: BoardMenuActions;
  run: (f: () => void) => () => void;
}) {
  const categories: WorkCategory[] = useWorklog((s) => s.categories);
  const r = reg.get(id) ?? { kind: "loading" as const };
  if (r.kind === "today")
    return (
      <>
        <Item
          badge="◔"
          tone="blue"
          label="카테고리 · 수행시간…"
          hint={workLabel(r.work, categories)}
          title="오늘의 한일에 적을 카테고리와 수행시간을 정합니다"
          onClick={run(() => act.workToday(id))}
        />
        <Item
          badge="✓"
          tone="green"
          label="오늘의 한일에서 제거"
          hint={`오늘 ${r.at} 등록`}
          title="오늘 줄만 지웁니다 — 6초 동안 되돌릴 수 있습니다"
          onClick={run(() => act.unregToday(id))}
        />
        {r.past && <Note>지난 {shortDay(r.past)} 기록은 그대로 둡니다</Note>}
      </>
    );
  const past = r.kind === "past" ? r.day : null;
  return (
    <Item
      badge="✓"
      tone="blue"
      label="오늘의 한일로 등록…"
      hint={past ? `지난 ${shortDay(past)} 기록은 그대로` : "카테고리 · 수행시간"}
      title={title}
      off={off}
      why={why}
      onClick={run(() => act.regToday(id))}
    />
  );
}

/** 예정일 — 없으면 [예정일 등록…], 있으면 [예정일 고치기…] · [예정일 지우기]. 형식은 강제하지 않는다. */
function DueItems({
  node,
  broken,
  act,
  run,
}: {
  node: CanvasNode;
  broken: boolean;
  act: BoardMenuActions;
  run: (f: () => void) => () => void;
}) {
  const due = dueOf(node);
  const [editing, setEditing] = useState(false);
  if (editing)
    return (
      <TextRow
        initial={due ?? ""}
        label="예정일"
        placeholder="예정일 — 12/10 · 다음 주 화 · 릴리스 전"
        help="형식은 자유입니다 — Enter = 저장 · Esc = 취소. 카드 오른쪽 위 빨간 상자로 보입니다"
        max={DUE_MAX}
        onCancel={() => setEditing(false)}
        onSubmit={(v) => {
          if (!v && !due) {
            setEditing(false);
            return;
          }
          if (v === due) {
            run(() => {})();
            return;
          }
          run(() => act.setDue(node.id, v || null))();
        }}
      />
    );
  return due ? (
    <>
      <Item badge="◷" tone="due" label="예정일 고치기…" hint={due} title={due} off={broken} onClick={() => setEditing(true)} />
      <Item badge="−" label="예정일 지우기" hint="그날이 왔으면" off={broken} onClick={run(() => act.setDue(node.id, null))} />
    </>
  ) : (
    <Item badge="◷" label="예정일 등록…" hint="자유 형식" off={broken} onClick={() => setEditing(true)} />
  );
}

/** 한 줄 글 칸 — Enter 로 저장(한글 조합 중 Enter 는 조합 확정일 뿐), Esc 는 칸만 닫는다. */
function TextRow({
  initial,
  label,
  placeholder,
  help,
  max,
  onCancel,
  onSubmit,
}: {
  initial: string;
  label: string;
  placeholder: string;
  help: string;
  max?: number;
  onCancel: () => void;
  /** 다듬은 글(비었을 수 있다). */
  onSubmit: (v: string) => void;
}) {
  const [v, setV] = useState(initial);
  return (
    <div style={{ padding: "4px 6px 6px" }}>
      <input
        autoFocus
        value={v}
        maxLength={max}
        placeholder={placeholder}
        aria-label={label}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter") {
            e.preventDefault();
            onSubmit(v.trim());
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          }
        }}
        style={{
          width: "100%",
          boxSizing: "border-box",
          height: 26,
          border: "1px solid #3a6fd8",
          borderRadius: 4,
          padding: "0 7px",
          fontSize: 12,
          outline: "none",
          boxShadow: "0 0 0 3px rgba(58,111,216,.12)",
        }}
      />
      <div style={{ marginTop: 4, fontSize: 11, lineHeight: 1.5, color: TEXT.sub }}>{help}</div>
    </div>
  );
}

/** 메모 전체의 글자 크기 네 단계와 글자 색 — 곧바로 칠한다. 메뉴는 남는다. */
export function TextStyleRows({
  ids,
  style,
  broken,
  act,
}: {
  ids: string[];
  style: TextStyle;
  broken: boolean;
  act: BoardMenuActions;
}) {
  return (
    <div style={{ padding: "3px 8px 4px", display: "flex", flexDirection: "column", gap: 6 }}>
      <div role="radiogroup" aria-label="글자 크기" style={{ display: "flex", alignItems: "center", gap: 4 }}>
        <span style={{ fontSize: 12, color: "#3a3630", width: 34 }}>글자</span>
        {TEXT_SIZES.map((t) => {
          const on = style.size === t.key;
          return (
            <Box
              key={t.key}
              role="radio"
              aria-checked={on}
              aria-label={t.label}
              aria-disabled={broken || undefined}
              title={`${t.label} (${t.px}px)`}
              onClick={() => {
                if (!broken && !on) act.setTextStyle(ids, { size: t.key });
              }}
              style={{
                flex: 1,
                height: 24,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                borderRadius: 4,
                border: `1px solid ${on ? "#3a6fd8" : "#ece8e0"}`,
                background: on ? "#eef3fd" : "#fff",
                fontSize: Math.min(16, t.px),
                fontWeight: 600,
                color: on ? "#2f5cbb" : "#4e4a43",
                cursor: broken ? "default" : "pointer",
              }}
              hover={broken || on ? undefined : { background: "#f4f1ec" }}
            >
              가
            </Box>
          );
        })}
        <Box
          role="button"
          aria-pressed={style.bold}
          aria-label="메모 전체 굵게"
          aria-disabled={broken || undefined}
          title="메모 전체 굵게 — 글 일부는 고치는 중에 Ctrl+B"
          onClick={() => {
            if (!broken) act.setTextStyle(ids, { bold: !style.bold });
          }}
          style={{
            flex: 1,
            height: 24,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 4,
            border: `1px solid ${style.bold ? "#3a6fd8" : "#ece8e0"}`,
            background: style.bold ? "#eef3fd" : "#fff",
            fontSize: 13,
            fontWeight: 800,
            color: style.bold ? "#2f5cbb" : "#4e4a43",
            cursor: broken ? "default" : "pointer",
          }}
          hover={broken || style.bold ? undefined : { background: "#f4f1ec" }}
        >
          B
        </Box>
      </div>
      <div role="radiogroup" aria-label="글자 색" style={{ display: "flex", alignItems: "center", gap: 5 }}>
        <span style={{ fontSize: 12, color: "#3a3630", width: 34 }}>색</span>
        {[null, ...Object.keys(TEXT_COLORS)].map((k) => {
          const on = style.color === k;
          const name = k ? TEXT_COLORS[k].name : "기본 글자색";
          return (
            <Box
              key={k ?? "base"}
              role="radio"
              aria-checked={on}
              aria-label={name}
              title={name}
              onClick={() => {
                if (!broken && !on) act.setTextStyle(ids, { color: k });
              }}
              style={{
                width: 16,
                height: 16,
                borderRadius: "50%",
                boxSizing: "border-box",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: 10,
                fontWeight: 700,
                color: "#fff",
                background: k ? TEXT_COLORS[k].fg : "#3a3630",
                boxShadow: on ? "0 0 0 2px #fff, 0 0 0 3.5px #3a6fd8" : undefined,
                cursor: broken ? "default" : "pointer",
              }}
              hover={broken ? undefined : { transform: "scale(1.12)" }}
            >
              가
            </Box>
          );
        })}
      </div>
    </div>
  );
}

// ---- 겹침 순서 · 자유선 ----------------------------------------------------------------

const ORDER: { op: StackOp; label: string; keys: string; up: boolean }[] = [
  { op: "front", label: "맨 앞으로", keys: "Ctrl+Shift+]", up: true },
  { op: "forward", label: "앞으로", keys: "Ctrl+]", up: true },
  { op: "backward", label: "뒤로", keys: "Ctrl+[", up: false },
  { op: "back", label: "맨 뒤로", keys: "Ctrl+Shift+[", up: false },
];

/** 겹침 순서 네 단추(2 × 2) — 누르고도 메뉴는 남는다(몇 번이고 누른다). 더 갈 곳이 없으면 끈다. */
function OrderGrid({ ids, doc, broken, act }: { ids: string[]; doc: CanvasDoc; broken: boolean; act: BoardMenuActions }) {
  const can = restackable(doc, ids);
  return (
    <div role="group" aria-label="겹침 순서" style={{ padding: "3px 6px 4px" }}>
      <div style={{ padding: "0 2px 4px", fontSize: 10.5, fontWeight: 600, color: TEXT.sub, letterSpacing: 0.2 }}>겹침 순서</div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 3 }}>
        {ORDER.map((o) => {
          const on = !broken && (o.up ? can.up : can.down);
          return (
            <Box
              key={o.op}
              role="menuitem"
              aria-disabled={!on || undefined}
              title={`${o.label} (${o.keys})${on ? "" : o.up ? " — 이미 맨 앞입니다" : " — 이미 맨 뒤입니다"}`}
              onClick={() => {
                if (on) act.restack(ids, o.op);
              }}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 4,
                height: 24,
                borderRadius: 4,
                border: "1px solid #ece8e0",
                fontSize: 11.5,
                color: on ? "#3a3630" : "#b5afa2",
                cursor: on ? "pointer" : "default",
              }}
              hover={on ? { background: "#eef3fd", border: "1px solid #c9d7f2" } : undefined}
            >
              <span aria-hidden style={{ fontSize: 10, color: on ? "#2f5cbb" : "#c9c4ba" }}>
                {o.op === "front" ? "⤒" : o.op === "forward" ? "↑" : o.op === "backward" ? "↓" : "⤓"}
              </span>
              {o.label}
            </Box>
          );
        })}
      </div>
    </div>
  );
}

/** 자유선의 굵기 · 색 — 고른 자유선에 곧바로. 메뉴는 남는다. */
function InkRows({
  ids,
  width,
  color,
  broken,
  act,
}: {
  ids: string[];
  width: number;
  color: string | undefined;
  broken: boolean;
  act: BoardMenuActions;
}) {
  const names: Record<number, string> = { 2: "가늘게", 4: "보통", 8: "굵게" };
  return (
    <div style={{ padding: "3px 8px 4px", display: "flex", flexDirection: "column", gap: 6 }}>
      <div role="radiogroup" aria-label="굵기" style={{ display: "flex", alignItems: "center", gap: 4 }}>
        <span style={{ fontSize: 12, color: "#3a3630", width: 34 }}>굵기</span>
        {INK_WIDTHS.map((w) => {
          const on = width === w;
          return (
            <Box
              key={w}
              role="radio"
              aria-checked={on}
              aria-disabled={broken || undefined}
              title={`${names[w]} (${w}px)`}
              onClick={() => {
                if (!broken && !on) act.setInkWidth(ids, w);
              }}
              style={{
                flex: 1,
                height: 24,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 5,
                borderRadius: 4,
                border: `1px solid ${on ? "#3a6fd8" : "#ece8e0"}`,
                background: on ? "#eef3fd" : "#fff",
                fontSize: 11,
                color: on ? "#2f5cbb" : "#4e4a43",
                cursor: broken ? "default" : "pointer",
              }}
              hover={broken || on ? undefined : { background: "#f4f1ec" }}
            >
              <span aria-hidden style={{ width: 14, height: Math.max(1, w / 2), borderRadius: 2, background: "currentColor" }} />
              {names[w]}
            </Box>
          );
        })}
      </div>
      <div role="radiogroup" aria-label="색" style={{ display: "flex", alignItems: "center", gap: 5 }}>
        <span style={{ fontSize: 12, color: "#3a3630", width: 34 }}>색</span>
        {[undefined, ...Object.keys(PRESETS)].map((k) => {
          const on = (color ?? undefined) === k;
          const c = k ? PRESETS[k].bd : INK_COLOR;
          return (
            <Box
              key={k ?? "base"}
              role="radio"
              aria-checked={on}
              aria-label={k ? PRESETS[k].name : "기본 색"}
              title={k ? PRESETS[k].name : "기본 색"}
              onClick={() => {
                if (!broken && !on) act.paintNodes(ids, k);
              }}
              style={{
                width: 16,
                height: 16,
                borderRadius: "50%",
                background: c,
                boxShadow: on ? "0 0 0 2px #fff, 0 0 0 3.5px #3a6fd8" : undefined,
                cursor: broken ? "default" : "pointer",
              }}
              hover={broken ? undefined : { transform: "scale(1.12)" }}
            />
          );
        })}
      </div>
    </div>
  );
}

/** 여럿을 고른 메뉴의 머리 — 무엇이 몇 개인지. */
function kinds(nodes: CanvasNode[], tasks: Map<string, TaskMeta>): string {
  const count = new Map<string, number>();
  const add = (k: string) => count.set(k, (count.get(k) ?? 0) + 1);
  for (const n of nodes) {
    if (tasks.has(n.id)) add("업무");
    else if (isSubNode(n)) add("서브업무");
    else if (isInk(n)) add("자유선");
    else if (isInlineNode(n)) add("인라인");
    else if (isCheckNode(n)) add("체크리스트");
    else if (isImageNode(n)) add("그림");
    else if (n.type === "text") add("메모");
    else if (n.type === "group") add("영역");
    else add("기타");
  }
  return [...count].map(([k, v]) => `${k} ${v}`).join(" · ");
}

// ---- 부품 -------------------------------------------------------------------------

function firstLine(text: string | undefined): string {
  const line = (text ?? "").split(/\r?\n/).find((l) => l.trim()) ?? "";
  return line.replace(/^\s*#{1,6}\s+/, "").trim();
}

function nodeName(n: CanvasNode): string {
  if (isInk(n)) return "자유선";
  if (isInlineNode(n)) return `⚡ ${firstLine(n.text).replace(/^⚡\s*/, "") || "인라인 템플릿"}`;
  const chk = checkOf(n);
  if (chk) return `☑ ${chk.title || chk.items[0]?.text || "체크리스트"}`;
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
  now: { fg: NOW.ink, bg: NOW.soft },
  green: { fg: "#22764b", bg: "#e3f4ea" },
  due: { fg: "#fff", bg: "#d9452f" },
  violet: { fg: "#6d4fd8", bg: "#f1edfd" },
};

function Item({
  badge,
  tone,
  label,
  hint,
  title,
  off,
  why,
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
  /** 꺼진 까닭 — 없으면 보드 파일이 깨졌다는 뜻이다. */
  why?: string;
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
      title={off ? (why ?? "보드 파일이 깨져 있어 바꾸지 않습니다") : title}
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
