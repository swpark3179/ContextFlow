import { create } from "zustand";
import type { TaskMeta } from "../lib/api";
import type { NewTaskAttach } from "./useStore";

/**
 * 업무 보드의 [요청 분석] 창을 여닫는 손잡이. 창 자체의 상태(입력 · 진행 · 결과)는 창(`ReviewModal`)이 든다 — 창은 앱 수준
 * (`App.tsx`)에 있어서 접어도, 보드를 떠나도 분석이 그대로 이어진다. 여기는 밖(보드 툴바 · 끌어 놓기)에서 열고 첨부를 보태고
 * 접고 펴는 것뿐이다.
 *
 * * 창이 닫혀 있을 때 보드에 .eml 만 놓으면 그 메일들을 첨부로 창을 연다.
 * * 창이 열려 있으면(접혀 있어도) 무엇을 놓든(파일 · 폴더 · 메일) 첨부로 보탠다(`addPaths`) — 접혀 있으면 편다.
 * * **접기**(`minimize`) — 분석 중 · 결과 · 내용 있는 입력에서 바깥을 누르거나 Esc. 창은 화면 아래 가운데의 진행 알약이 된다.
 *   멈추는 것은 [멈추기] 뿐이다.
 */
interface ReviewOpen {
  open: boolean;
  /** 접혀 진행 알약으로 보인다(분석 · 결과는 그대로). */
  minimized: boolean;
  /** 끌어 놓은 경로 — 창이 받아 첨부 줄로 올린다. `n` 은 같은 경로를 다시 놓아도 바뀌게. */
  drop: { paths: string[]; n: number } | null;
  openReview: (paths?: string[]) => void;
  /** 열린 창에 첨부를 보탠다. 닫혀 있으면 열고, 접혀 있으면 편다. */
  addPaths: (paths: string[]) => void;
  minimize: () => void;
  expand: () => void;
  closeReview: () => void;
}

export const useReview = create<ReviewOpen>((set) => ({
  open: false,
  minimized: false,
  drop: null,
  openReview: (paths) =>
    set((s) => ({ open: true, minimized: false, drop: paths?.length ? { paths, n: (s.drop?.n ?? 0) + 1 } : s.drop })),
  addPaths: (paths) =>
    set((s) => (paths.length ? { open: true, minimized: false, drop: { paths, n: (s.drop?.n ?? 0) + 1 } } : {})),
  minimize: () => set((s) => (s.open ? { minimized: true } : {})),
  expand: () => set({ minimized: false }),
  closeReview: () => set({ open: false, minimized: false, drop: null }),
}));

/**
 * 보드가 창에 빌려주는 손 — 보드가 그려질 때마다 채우고, 사라지면 비운다(`Board.tsx`). 창은 이것으로만 보드에 손댄다.
 * 보드가 없으면(다른 화면) 창은 보드로 옮긴 뒤 다시 찾는다(`boardBridge`).
 */
export interface ReviewBoardBridge {
  /** 보드에서 고른 업무 카드의 업무 id — 기존 업무에 넣기의 기본 대상. */
  selectedTaskId: () => string | null;
  /** 보드 가운데에 메모를 붙이고 그 노드 id 를 돌려준다(보드 파일이 깨졌으면 `null`). */
  addMemo: (text: string, limit: number) => string | null;
  /** 업무 폴더에 노트를 만들고 보드에 서브업무 카드로 놓는다 — 카드 id(실패하면 `null`). */
  addSub: (task: TaskMeta, attach: NewTaskAttach) => Promise<string | null>;
  /** 기존 업무에 넣었다 — 카드 미리보기를 다시 읽히고 알린다(빛내기는 착지 때). 빛낼 카드 id 들. */
  onPlaced: (task: TaskMeta, paths: string[]) => string[];
  /** 새 업무 카드를 놓을 자리 — 그 카테고리 영역이 보드에 있으면 `undefined`(영역에 들어간다), 없으면 화면 가운데. */
  placeFor: (category: string) => { x: number; y: number; cat: string | null } | undefined;
  /** 카드가 DOM 에 생길 때까지 기다린다(새로 만든 카드). 시간 안에 안 생기면 `false`. */
  awaitNode: (id: string, ms?: number) => Promise<boolean>;
  /** 카드가 화면에 들어오게 카메라를 옮기고(필요할 때만) 그 화면 rect. 없으면 `null`. */
  reveal: (id: string) => Promise<DOMRect | null>;
  /** 카드를 고르고 한 번 빛낸다(착지). */
  land: (ids: string[]) => void;
  /** 캔버스 칸의 화면 rect — 메모가 내려앉을 가운데를 잡는다. */
  canvasRect: () => DOMRect | null;
}

export const reviewBoard: { current: ReviewBoardBridge | null } = { current: null };

/** 보드의 손 — 보드가 그려질 때까지(최대 `ms`) 기다린다. */
export async function boardBridge(ms = 1500): Promise<ReviewBoardBridge | null> {
  const t0 = performance.now();
  while (!reviewBoard.current && performance.now() - t0 < ms) await new Promise((r) => setTimeout(r, 40));
  return reviewBoard.current;
}
