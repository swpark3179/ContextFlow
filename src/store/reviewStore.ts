import { create } from "zustand";

/**
 * 업무 보드의 [요청 검토] 창을 여닫는 손잡이. 창 자체의 상태(입력 · 진행 · 결과)는 창(`ReviewModal`)이 든다 — 여기는
 * 밖(보드 툴바 · 보드에 .eml 을 끌어 놓기 — `App.tsx`)에서 열 수 있게 하는 것뿐이다.
 */
interface ReviewOpen {
  open: boolean;
  /** 끌어 놓은 .eml — 창이 받아 곧바로 읽는다. `n` 은 같은 파일을 다시 놓아도 바뀌게. */
  drop: { path: string; n: number } | null;
  openReview: (emlPath?: string) => void;
  closeReview: () => void;
}

export const useReview = create<ReviewOpen>((set) => ({
  open: false,
  drop: null,
  openReview: (emlPath) =>
    set((s) => ({ open: true, drop: emlPath ? { path: emlPath, n: (s.drop?.n ?? 0) + 1 } : s.drop })),
  closeReview: () => set({ open: false, drop: null }),
}));
