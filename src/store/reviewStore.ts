import { create } from "zustand";

/**
 * 업무 보드의 [요청 분석] 창을 여닫는 손잡이. 창 자체의 상태(입력 · 진행 · 결과)는 창(`ReviewModal`)이 든다 — 여기는
 * 밖(보드 툴바 · 끌어 놓기 — `App.tsx`)에서 열고 첨부를 보탤 수 있게 하는 것뿐이다.
 *
 * * 창이 닫혀 있을 때 보드에 .eml 만 놓으면 그 메일들을 첨부로 창을 연다.
 * * 창이 열려 있으면 무엇을 놓든(파일 · 폴더 · 메일) 첨부로 보탠다(`addPaths`) — 업무 가져오기 창은 뜨지 않는다.
 */
interface ReviewOpen {
  open: boolean;
  /** 끌어 놓은 경로 — 창이 받아 첨부 줄로 올린다. `n` 은 같은 경로를 다시 놓아도 바뀌게. */
  drop: { paths: string[]; n: number } | null;
  openReview: (paths?: string[]) => void;
  /** 열린 창에 첨부를 보탠다. 닫혀 있으면 연다. */
  addPaths: (paths: string[]) => void;
  closeReview: () => void;
}

export const useReview = create<ReviewOpen>((set) => ({
  open: false,
  drop: null,
  openReview: (paths) =>
    set((s) => ({ open: true, drop: paths?.length ? { paths, n: (s.drop?.n ?? 0) + 1 } : s.drop })),
  addPaths: (paths) =>
    set((s) => (paths.length ? { open: true, drop: { paths, n: (s.drop?.n ?? 0) + 1 } } : {})),
  closeReview: () => set({ open: false, drop: null }),
}));
