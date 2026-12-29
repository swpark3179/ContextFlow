import { create } from "zustand";
import * as api from "../lib/api";
import { replaceEntry, type DayEntry } from "../lib/daylog";
import type { DayWork, WorkCategory } from "../lib/worklog";
import { useStore } from "./useStore";

/**
 * 업무량 카테고리와, 오늘의 한일 줄에 그것을 적는 일.
 *
 * `categories` 는 `~/.contextflow/iwms.json` 의 사본이고 **백엔드가 원본을 소유한다**. 업무 상태(`useStore`)와
 * 수명이 달라 스토어를 나눈다. 줄마다 정한 값은 여기 들지 않는다 — 오늘의 한일 줄(`DayEntry.work`)에 붙어 다닌다.
 */
interface WorklogState {
  categories: WorkCategory[];
  loaded: boolean;
  error: string;
  /** 한 번만 읽는다. `force` 면 다시 읽는다. */
  load: (force?: boolean) => Promise<void>;
  /**
   * 지금 목록을 고쳐 저장한다. 화면은 곧바로 바뀌고, 저장에 실패하면 되돌린 뒤 알린다. 잇달아 고쳐도 순서대로
   * 저장된다 — 늦게 온 앞 저장의 답이 뒤의 고침을 덮지 않는다.
   */
  update: (f: (list: WorkCategory[]) => WorkCategory[]) => Promise<boolean>;
  /** 한 줄의 카테고리 · 수행시간을 적는다(`null` = 미정). 고친 줄을 돌려준다. 실패는 알리고 `null`. */
  setWork: (entryId: number, work: DayWork | null) => Promise<DayEntry | null>;
  /** 설정의 업무량 카테고리 탭을 연다 — 등록 팝업의 "카테고리 만들기" 가 쓴다. */
  openSettings: () => void;
  wantSettings: boolean;
}

let queue: Promise<unknown> = Promise.resolve();
let seq = 0;

export const useWorklog = create<WorklogState>((set, get) => ({
  categories: [],
  loaded: false,
  error: "",
  wantSettings: false,

  load: async (force = false) => {
    if (get().loaded && !force) return;
    try {
      const s = await api.getWorkSettings();
      set({ categories: s.categories, loaded: true, error: "" });
    } catch (e) {
      set({ error: api.errMessage(e) });
    }
  },

  update: async (f) => {
    // 읽지 못한 채 저장하면 있던 카테고리를 빈 목록으로 덮는다.
    if (!get().loaded) await get().load();
    if (!get().loaded) return false;
    const before = get().categories;
    const next = f(before);
    if (next === before) return true;
    const my = ++seq;
    set({ categories: next });
    const run = queue.then(() => api.saveWorkSettings({ categories: next }));
    queue = run.catch(() => undefined);
    try {
      const saved = await run;
      if (my === seq) set({ categories: saved.categories });
      return true;
    } catch (e) {
      if (my === seq) await get().load(true);
      useStore.getState().fail(e, "업무량 카테고리를 저장하지 못했습니다");
      return false;
    }
  },

  setWork: async (entryId, work) => {
    try {
      const row = await api.setDayWork(entryId, work);
      useStore.setState({ dayLog: replaceEntry(useStore.getState().dayLog, row) });
      return row;
    } catch (e) {
      useStore.getState().fail(e, "카테고리 · 수행시간을 적지 못했습니다");
      return null;
    }
  },

  openSettings: () => {
    set({ wantSettings: true });
    useStore.getState().setScreen("settings");
  },
}));
