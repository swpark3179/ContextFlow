import { create } from "zustand";
import * as api from "../lib/api";
import type { TaskMeta, TemplateMeta, Recommendation } from "../lib/api";
import type { FileEntry } from "../lib/tree";
import { AI_SIGNAL_KINDS, extOf, normalizeStatus, TOAST, TOAST_MS, UNDO_MS, type AiSignalKind } from "../lib/design";
import { basename, daysSince, hhmm, joinPath, nowStamp, today } from "../lib/format";
import { setImageWidth, splitFrontmatter, toggleTaskLine } from "../lib/markdown";
import { replaceTableLines } from "../lib/mdTable";
import { rebaseIndexDoc } from "../lib/indexDoc";
import {
  categoryErrorMessage,
  isWithin,
  keyOf,
  knownCategories,
  label,
  movePlan,
  normalizeCategory,
  parentOf,
  retarget,
  revealKeys,
  snapToExisting,
  UNCAT_LABEL,
} from "../lib/category";
import { imageMarkdown, insertOwnLine, relativeFromNote, type ClipImage } from "../lib/images";
import {
  composeDiscardBody,
  EMPTY_LOG,
  forgetLegacyLog,
  readLegacyLog,
  relocateEntries,
  removeEntry,
  restoreEntry,
  rollDay,
  upsertEntry,
  type DayEntry,
  type DayLog,
} from "../lib/daylog";
import { BSTORM_EXT, seedBstorm } from "../lib/bstorm";
import { applyOrder, reorderedList } from "../lib/reorder";
import { keepTabs, tabKey } from "../lib/tabs";
import { restoredNote, takeRestored } from "../lib/backup";
import { sanitizeFolderName } from "../lib/vaultPaths";
import { BRIEF_INDEX, applyBriefFile, planFiles, type BriefPlan } from "../lib/assist/brief";
import { templatePrefill } from "../lib/templates";
import { aiRecommend } from "../lib/aiRecommend";
import {
  BOARD_FILE,
  BOARD_MEMO_FILE,
  boardNoteMarkdown,
  isBoardMemoText,
  linkedObjects,
  parseCanvas,
  withHiddenMerged,
  subTitle,
  type Place,
} from "../lib/board";
import { activeRun, routeRun, useAi } from "./aiStore";
import { useWiki } from "./wikiStore";
import { useWorklog } from "./worklogStore";
import { draftOf, mappedCategory, type DayWork, type WorkDraft } from "../lib/worklog";

/** Mirrors `SNAPSHOT_FILE` in src-tauri/src/vault.rs. */
const SNAPSHOT_FILE = ".context_snapshot.json";

/** `board` = 업무 보드(`screens/Board.tsx`) — 사이드바를 감추고 화면 전체를 쓴다. */
export type Screen = "workspace" | "templates" | "archive" | "settings" | "wiki" | "board" | "report";
/** `text` = 편집기, 나머지는 읽기 전용 뷰어. 같은 파일은 한 번에 한 모드로만 열린다. */
export type TabMode = "md" | "text" | "html" | "bstorm";

export interface Tab {
  path: string;
  mode: TabMode;
}

/** 확장자별로 준비된 뷰어. 없으면 텍스트 편집기만 쓸 수 있다. */
export function viewerFor(path: string): Exclude<TabMode, "text"> | null {
  // `.bs.md` 는 `.md` 로도 끝난다 — 마크다운 검사보다 **먼저** 봐야 캔버스가 잡힌다.
  if (path.toLowerCase().endsWith(BSTORM_EXT)) return "bstorm";
  const ext = extOf(path);
  if (ext === "md") return "md";
  if (ext === "html" || ext === "htm") return "html";
  return null;
}

export interface Doc {
  /** Current buffer, including unsaved edits. */
  text: string;
  /** Last text written to disk — `text !== saved` means dirty. */
  saved: string;
}

/** 문서 하나의 저장 상태(`State.docSave`). 미저장은 버퍼에서 읽는다(`text !== saved`). */
export interface DocSave {
  state: "saving" | "saved" | "failed";
  /** 마지막으로 저장한 시각 `HH:MM`. 실패해도 앞 저장의 시각은 남는다. */
  at: string;
  error?: string;
  /** 저장이 끝날 때마다 오른다 — 탭의 체크가 그때 한 번 튄다. */
  n: number;
}

/** Everything restored when the user comes back to a task. */
export interface TaskUi {
  openTabs: Tab[];
  activeTab: string;
  sel: string;
  notepad: string;
  /**
   * 간단 메모장을 올려 두었는가. **업무마다** 기억한다(스냅샷에 실린다) — 기본은 숨김이고, 사용자가 그 업무에서
   * 일부러 올린 경우에만 올라온 채로 돌아온다. 예전에는 앱 전체에 하나(`noteMin`)였고 켤 때마다 펼쳐져 있어,
   * 쓰지 않는 업무에서도 편집기 아래 3분의 1을 늘 차지했다. 옛 스냅샷에는 키가 없어 숨김으로 읽힌다.
   */
  noteOpen?: boolean;
  colPct: number;
  rowPct: number;
  treeOpen: Record<string, boolean>;
  docs: Record<string, Doc>;
  extOpened: Record<string, string>;
  /**
   * 브레인스토밍 캔버스의 보기 상태. 경로로 키잉하는 것은 `docs` · `treeOpen` 과 같다.
   * 문서가 아니라 **보기**라서 `.bs.md` 가 아니라 스냅샷에 실린다 — 줌과 접힘은
   * 파일을 열어 본 사람마다 다르고, 잃어도 문서가 상하지 않는다.
   */
  bsView: Record<string, BsView>;
}

export type BsViewKind = "canvas" | "outline" | "decision";

export interface BsView {
  /** 캔버스는 생각을 뻗는 곳, 개요와 결정 로그는 쌓인 것을 읽는 곳이다. */
  view: BsViewKind;
  zoom: number;
  panX: number;
  panY: number;
  /** 고른 노드의 트리 경로(`"0.1.2"`). 빈 문자열이면 아무것도 고르지 않았다. */
  sel: string;
  collapsed: Record<string, boolean>;
}

export interface Settings {
  vault: string;
  /**
   * 같은 패턴으로 접는 기준(%). AI 경로에서는 프롬프트에 실리고, 로컬 유사도에서는
   * 클러스터 임계값으로 쓰인다.
   *
   * AI 연결 설정(엔드포인트 · 키 · 모델)은 여기 없다 — `ai.json` 을 Rust 가 소유하고
   * `aiStore` 가 그 사본을 든다(`src/store/aiStore.ts`).
   */
  threshold: number;
  archDays: number;
  archMode: "tag" | "move";
  mdDefault: "markdown" | "text";
  archMoc: boolean;
  autoSnap: boolean;
  restoreView: boolean;
  /**
   * 옛 설계의 "위키링크 실시간 색인" 토글. 읽는 곳이 없어 화면에서 뺐지만, 기존
   * settings.json 이 이 키를 들고 있으므로 타입에는 남긴다.
   */
  wikiIndex: boolean;
  /** [완료] 직후 그 업무를 LLM 위키에 자동 반영한다(반영 연결이 있을 때만). */
  wikiAuto: boolean;
  /** `light` = 소스 페이지만 · `full` = 관련 절차 · 주제 · 시스템 페이지까지 고친다. */
  wikiDepth: "light" | "full";
  /** `full` 에서 업무 하나가 함께 고칠 수 있는 페이지 수. */
  wikiMaxPages: number;
  /** 위키 질의 중 AI 가 PC 의 브라우저로 웹을 검색해도 되는가(묻기 패널의 [웹 검색]). */
  webSearch: boolean;
  /** 웹 검색에 쓸 검색 엔진. */
  webEngine: "google" | "bing" | "duckduckgo" | "naver";
  /** 검색하는 브라우저 창을 보이게 띄운다. 끄면 헤드리스. */
  webShow: boolean;
  /** 검색어 하나마다 본문을 읽을 결과 수(0 = 결과 목록의 요약만). */
  webPages: number;
  /** 브라우저 실행 파일 직접 지정. 비우면 Chrome → Edge 순으로 찾는다. */
  webBrowser: string;
  /**
   * 검색 브라우저의 프록시 — `system` 은 OS 설정을 따르고, `manual` 은 아래 주소로 나가되 예외
   * 목록의 주소만 바로 간다. `direct` 는 프록시 없이.
   */
  webProxyMode: api.WebProxyMode;
  /** `manual` 의 프록시 주소(`host:port`). */
  webProxyServer: string;
  /** 프록시를 거치지 않을 주소들 — 한 줄에 하나(쉼표 · 세미콜론도 됨). */
  webProxyBypass: string;
  /** 업무 리스트를 카테고리 트리로 묶어 보인다(진행 중 업무에 카테고리가 하나라도 있을 때). */
  sideGroup: boolean;
  /**
   * 업무 리스트에서 접어 둔 카테고리의 키(`keyOf`, 미분류 = `""`). 재시작 뒤에도 접힌 채로
   * 남도록 설정에 둔다 — Vault 별이 아니라 앱 전체에 하나다.
   */
  catClosed: string[];
  /**
   * 카테고리 허브 노트(`_index/카테고리.md` · `_index/카테고리/`)를 업무 목록이 바뀔 때마다 다시 쓴다.
   * 끄면 더 갱신하지 않을 뿐, 이미 만든 노트는 그대로 둔다.
   */
  catHubs: boolean;
  /** AI 가 일하는 동안의 신호 점 모양(`lib/ui.tsx` 의 `AiSignal`). */
  aiSignal: AiSignalKind;
  /** 움직임 줄이기 — `system` 은 OS 설정을 따르고, `reduce` 는 늘 줄인다. */
  motion: "system" | "reduce";
}

export const DEFAULT_SETTINGS: Settings = {
  vault: "",
  threshold: 85,
  archDays: 14,
  archMode: "tag",
  mdDefault: "markdown",
  archMoc: true,
  autoSnap: true,
  restoreView: true,
  wikiIndex: true,
  wikiAuto: true,
  wikiDepth: "full",
  wikiMaxPages: 3,
  webSearch: false,
  webEngine: "google",
  webShow: false,
  webPages: 3,
  webBrowser: "",
  webProxyMode: "system",
  webProxyServer: "",
  webProxyBypass: "",
  sideGroup: true,
  catClosed: [],
  catHubs: true,
  aiSignal: "pulse",
  motion: "system",
};

/**
 * 저장된 settings.json 을 기본값 위에 얹는다. 파일은 사람이 고칠 수도 있으니, 모양이 중요한
 * 키는 여기서 걸러 낸다 — 배열이 아닌 `catClosed` 가 들어오면 트리를 그리다 터진다.
 */
export function mergeSettings(stored: unknown): Settings {
  const raw = stored && typeof stored === "object" ? (stored as Partial<Settings>) : {};
  const merged: Settings = { ...DEFAULT_SETTINGS, ...raw };
  return {
    ...merged,
    sideGroup: typeof raw.sideGroup === "boolean" ? raw.sideGroup : DEFAULT_SETTINGS.sideGroup,
    catHubs: typeof raw.catHubs === "boolean" ? raw.catHubs : DEFAULT_SETTINGS.catHubs,
    aiSignal: AI_SIGNAL_KINDS.some(([k]) => k === raw.aiSignal) ? raw.aiSignal! : DEFAULT_SETTINGS.aiSignal,
    motion: raw.motion === "reduce" ? "reduce" : "system",
    webProxyMode: raw.webProxyMode === "manual" || raw.webProxyMode === "direct" ? raw.webProxyMode : "system",
    webProxyServer: typeof raw.webProxyServer === "string" ? raw.webProxyServer : "",
    webProxyBypass: typeof raw.webProxyBypass === "string" ? raw.webProxyBypass : "",
    catClosed: Array.isArray(raw.catClosed)
      ? [...new Set(raw.catClosed.filter((k): k is string => typeof k === "string"))]
      : DEFAULT_SETTINGS.catClosed,
  };
}

/** 설정 → 브라우저 조종 옵션(Rust `BrowserOptions`). */
export function browserOptions(s: Settings): api.BrowserOptions {
  return {
    path: s.webBrowser.trim() || null,
    show: s.webShow,
    engine: s.webEngine,
    proxy: { mode: s.webProxyMode, server: s.webProxyServer.trim(), bypass: s.webProxyBypass },
  };
}

/** 토스트 안의 단추 하나(예: [되돌리기]). */
export interface ToastAction {
  label: string;
  run: () => void;
}

export interface Toast {
  id: number;
  title: string;
  sub: string;
  color: string;
  /**
   * 있으면 그 토스트만 눌린다(`Toasts.tsx`). 스토어가 감싼 것이라 누르면 토스트를 먼저 닫고,
   * 두 번 눌러도 한 번만 돈다(`toast`).
   */
  action?: ToastAction;
  /**
   * 떠 있는 시간(ms). 단추가 있거나 실패를 알리는 토스트는 눌리고, 마우스를 올린 동안 카운트다운이
   * 멈추며, 닫는 것은 `Toasts` 의 카운트다운이 끝날 때다 — 스토어의 타이머가 아니다.
   */
  ms: number;
  interactive: boolean;
}

export interface CtxTarget {
  /** 트리의 빈 자리를 우클릭했다 — 대상은 업무 폴더 최상위(`path` 는 `""`). */
  root?: boolean;
  path: string;
  name: string;
  ext: string;
  isDir: boolean;
  bin: boolean;
  count: number;
  x: number;
  y: number;
}

export interface MkState {
  kind: "file" | "folder" | "bstorm";
  parent: string;
  name: string;
}

/** 트리 안에서 이름을 고치는 중인 항목. 한 번에 하나만 고칠 수 있다. */
export interface FileRenameState {
  /** 대상의 업무 폴더 기준 상대 경로 — 폴더는 `/` 로 끝난다. */
  path: string;
  /** 입력 중인 새 이름. 처음에는 지금 이름 그대로 채워 둔다. */
  name: string;
  isDir: boolean;
}

export interface DelState {
  path: string;
  name: string;
  isDir: boolean;
  files: number;
  dirs: number;
  confirm: string;
}

export interface DropState {
  paths: string[];
  names: string[];
  mode: "copy" | "link";
  target: string;
}

export interface OwState {
  path: string;
  ext: string;
  pick: number;
  always: boolean;
}

/**
 * 탐색기에서 길게 눌러 시작한 드래그. HTML5 드래그가 아니라 포인터 캡처를 쓴다 —
 * WebView 밖으로 파일을 넘기는 API 가 Tauri 에 없어서, 창을 벗어난 드롭은 좌표로만
 * 판정하고 바탕화면 반출로 처리하기 때문이다.
 */
export interface FileDrag {
  path: string;
  name: string;
  isDir: boolean;
  x: number;
  y: number;
  /** 드롭 대상 폴더의 상대 경로(루트는 `""`). 창 밖이면 `null`. */
  over: string | null;
  /** 포인터가 창 밖으로 나갔다 — 놓으면 바탕화면으로 간다. */
  outside: boolean;
  /** Alt 를 누르고 있다 — 복사 대신 심볼릭 링크. */
  alt: boolean;
}

export interface NewTaskState {
  title: string;
  summary: string;
  tags: string;
  template: string;
  /** 입력칸 그대로의 카테고리. 정규화는 만들 때 한다(`createTask`). */
  category: string;
  /**
   * 업무 보드에서 우클릭해 연 새 업무 창 — 만든 카드를 놓을 자리(`Place` 에서 업무 id 를 뺀 것). 만들면
   * `boardPlace` 로 넘어가 보드가 그 카드를 그 자리에 놓는다. 다른 곳에서 열면 없다(`emptyNewTask`).
   */
  place?: Omit<Place, "taskId">;
  /**
   * 업무 보드의 [요청 분석] 에서 연 새 업무 창 — 만든 업무 폴더에 함께 적을 노트 · 그림 · 원본 메일. 다른 곳에서 열면
   * 없다(`emptyNewTask` 가 비운다 — 검토를 버리고 다른 데서 새 업무를 열어도 따라붙지 않는다).
   */
  attach?: NewTaskAttach;
}

/** 분석 폴더 · 복사한 파일 · 최상위 노트 — `NewTaskAttach` 가 노트 · index.md 계획을 만들 때 받는다. */
export interface AttachCtx {
  /** 실제로 만든 분석 폴더(업무 폴더 기준) — 같은 이름이 있으면 ` (2)` 가 붙은 것. */
  dir: string;
  /** 원래 경로 → `dir` 기준 경로(복사한 그림 · 원본 메일). 못 옮긴 것은 없다. */
  images: Record<string, string>;
  emls: Record<string, string>;
  /** 만든 최상위 노트(업무 폴더 기준 경로) — `note` 가 없으면 `null`. */
  note: string | null;
}

/**
 * 새 업무 · 서브업무와 함께 적을 것(`NewTaskState.attach` · 보드의 서브업무 등록). 요청 분석의 원본 리포트는 업무 폴더 안의
 * 분석 폴더(`dir`)에 파일로 남기고, 최상위 노트(서브업무) · index.md(신규 업무)에서 링크한다.
 */
export interface NewTaskAttach {
  /** 새 업무 창에 보일 한 줄(무엇을 함께 적는지). */
  label: string;
  /** 원본을 둘 폴더(업무 폴더 기준) — 같은 이름이 있으면 ` (2)` 가 붙는다. */
  dir: string;
  /** 복사할 그림(절대 경로) — `<dir>/images/` 로 간다. */
  images: string[];
  /** 복사할 원본 메일(절대 경로) — `<dir>/` 로 간다. */
  emls: string[];
  /** 분석 폴더에 쓸 노트(`dir` 기준 경로 · 글). */
  files: (ctx: AttachCtx) => { rel: string; text: string }[];
  /** 업무 폴더 최상위에 만들 노트(서브업무) — 이름(`.md`, 같은 이름이 있으면 ` (2)`) · 본문. */
  note?: { name: string; build: (ctx: AttachCtx) => string };
  /** index.md 에 덧붙일 것(신규 업무) — 디스크의 index.md 에 `applyBriefFile` 로 얹는다. */
  index?: (ctx: AttachCtx) => BriefPlan;
}

/** 하나씩 복사한다 — 원래 경로와 복사한 경로를 짝지으려면(같은 이름은 비켜 가므로 이름으로는 못 짝짓는다). 못 옮긴 것은 뺀다. */
async function copyEach(folder: string, target: string, paths: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const src of new Set(paths)) {
    try {
      const got = (await api.importIntoTask(folder, target, [src], "copy")).added[0];
      if (got) out[src] = got;
    } catch {
      // 지워졌거나 읽을 수 없는 원본 — 노트에는 원래 경로 링크가 남는다.
    }
  }
  return out;
}

/**
 * 업무 폴더에 요청 분석의 원본을 적는다(새 업무 · 서브업무 공통) — 분석 폴더를 만들고(이름이 겹치면 ` (2)`), 그림은
 * `<dir>/images/` 로 · 원본 메일은 `<dir>/` 로 복사한 뒤, 분석 폴더의 노트 · 최상위 노트를 쓰고 index.md 에 링크를 덧붙인다.
 * 만든 최상위 노트의 업무 폴더 기준 경로(없으면 분석 폴더).
 */
export async function writeAttach(folder: string, a: NewTaskAttach): Promise<string> {
  let dir = "";
  for (let n = 1; n <= 20 && !dir; n++) {
    try {
      dir = (await api.createTaskDir(folder, n === 1 ? a.dir : `${a.dir} (${n})`)).replace(/\/+$/, "");
    } catch (e) {
      if (api.errKind(e) !== "already_exists" || n === 20) throw e;
    }
  }
  const local = (m: Record<string, string>) =>
    Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.startsWith(`${dir}/`) ? v.slice(dir.length + 1) : v]));
  const images = local(a.images.length ? await copyEach(folder, `${dir}/images`, a.images) : {});
  const emls = local(a.emls.length ? await copyEach(folder, dir, a.emls) : {});
  let note: string | null = null;
  if (a.note) {
    const base = a.note.name.replace(/\.md$/i, "");
    for (let n = 1; n <= 9 && !note; n++) {
      try {
        note = await api.createTaskFile(folder, `${n === 1 ? base : `${base} (${n})`}.md`);
      } catch (e) {
        if (api.errKind(e) !== "already_exists" || n === 9) throw e;
      }
    }
  }
  const ctx: AttachCtx = { dir, images, emls, note };
  for (const f of a.files(ctx)) await api.writeTextFile(joinPath(folder, `${dir}/${f.rel}`), f.text);
  if (a.note && note) await api.writeTextFile(joinPath(folder, note), a.note.build(ctx));
  if (a.index) {
    const f = planFiles(a.index(ctx)).find((x) => x.path === BRIEF_INDEX);
    if (f) {
      const path = joinPath(folder, BRIEF_INDEX);
      const disk = await api.readTextFile(path);
      const next = applyBriefFile(disk, f.blocks, f.checks).text;
      if (next !== disk) await api.writeTextFile(path, next);
    }
  }
  return note ?? dir;
}

/** 새 업무 대화상자를 열 때의 빈 칸. 여는 곳(사이드바 · 메뉴 · Ctrl+N)이 모두 이것을 쓴다. */
export function emptyNewTask(category = ""): NewTaskState {
  return { title: "", summary: "", tags: "", template: "(없음)", category };
}

export interface MergeState {
  rec: Recommendation;
  sel: Record<number, boolean>;
  primary: number;
}

/** 탭 우클릭 메뉴. `key` 는 그 탭의 식별자(`lib/tabs.ts` 의 `tabKey`)다. */
export interface TabCtx {
  key: string;
  x: number;
  y: number;
}

/**
 * 업무 리스트의 카테고리 묶음 머리 우클릭 메뉴. `key` 는 그 묶음의 키(`keyOf`), `path` 는 표시
 * 철자의 경로다 — 미분류는 둘 다 `""`.
 */
export interface CatCtx {
  x: number;
  y: number;
  key: string;
  path: string;
}

/** 업무 리스트의 업무 행 우클릭 메뉴(`TaskMenu`) — 연 자리와 그 업무의 폴더. */
export interface TaskCtx {
  x: number;
  y: number;
  folder: string;
}

/**
 * 업무 편입 대화상자 — `source` 업무의 폴더 전체를 `target` 업무 안으로 옮긴다.
 *
 * `error` 를 상태로 드는 이유는 실패가 이 기능의 **일상적인 결과**이기 때문이다. 파일이
 * 다른 프로그램에 열려 있으면 옮기기가 막히는데, 토스트는 2.8초 뒤 사라지므로 무엇을
 * 닫아야 하는지 읽을 시간이 모자란다. 모달을 열어 둔 채 사유를 붙여 두면 파일을 닫고
 * 그 자리에서 다시 누를 수 있다.
 */
export interface AbsorbState {
  /** 편입되는 업무의 폴더 경로 — 업무 리스트에서 사라지는 쪽이다. */
  source: string;
  /** 받는 업무의 폴더 경로. 빈 문자열이면 아직 고르지 않았다. */
  target: string;
  /** 받는 업무 안에서 쓸 폴더 이름. 기본은 원본 폴더 이름 그대로다. */
  name: string;
  /** 받는 업무를 찾는 검색어. */
  query: string;
  busy: boolean;
  error: string;
}

/** 업무 분할 대화상자. 고른 최상위 항목이 새 업무로 **옮겨** 간다(복사가 아니다). */
export interface SplitState {
  /** 분할할 업무의 폴더 경로. 항목 목록은 `files`(열려 있는 업무의 트리)에서 읽는다. */
  source: string;
  /** 고른 최상위 항목 — 키는 `files` 의 상대 경로이고 폴더는 `/` 로 끝난다. */
  sel: Record<string, boolean>;
  title: string;
  summary: string;
  tags: string;
  /** 입력칸 그대로의 카테고리. 원본 업무의 값을 미리 채운다. */
  category: string;
  busy: boolean;
  error: string;
}

/** 경로 바꾸기 폼과 해제 폼. 해제의 `parent` 는 상위로 올리기, `none` 은 모두 미분류로다. */
export type CatEdit =
  | { mode: "path"; value: string; confirmMerge: boolean }
  | { mode: "remove"; to: "parent" | "none"; confirmMerge: boolean };

/**
 * 카테고리 관리 대화상자 — 일괄 지정 · 경로 바꾸기 · 해제. 업무는 진행 · 보관을 함께 다룬다.
 * `confirmMerge` 는 화면 미리보기와 달리 백엔드가 합치기라고 거절한 뒤다 — 버튼이 [합치기] 로 바뀐다.
 */
export interface CatMgrState {
  /** 왼쪽 트리에서 고른 카테고리의 키(`keyOf`). `""` = 미분류. */
  node: string;
  scope: "live" | "all";
  query: string;
  /** 체크한 업무 폴더. 검색에 가려진 것도 남는다. */
  sel: string[];
  /** Shift+클릭의 기준 — 마지막으로 누른 업무 폴더. */
  last: string | null;
  /** 일괄 지정 입력칸 그대로의 값. */
  target: string;
  /** 일괄 지정에서 미분류를 골랐다 — 빈 입력과 가른다. */
  targetNone: boolean;
  busy: boolean;
  edit: CatEdit | null;
  /** 바꾸지 못한 업무. [다시 시도] 는 이 업무들만 다시 보낸다. */
  failed: api.CategoryIssue[];
  /** 다시 보낼 작업. 해제는 상위로 올리기도 해제로 다시 보낸다 — 알림 문구가 갈린다. */
  retry:
    | { kind: "move"; from: string; to: string | null }
    | { kind: "clear"; from: string; mode: "parent" | "none" }
    | { kind: "assign"; folders: string[]; category: string | null }
    | null;
}

/** 업무 리스트를 끌어 옮기는 중. 탐색기의 `fileDrag` 와 같은 자리에 사는 이유도 같다. */
export interface TaskDrag {
  /** 끌고 있는 업무의 폴더 경로. */
  folder: string;
  /**
   * 카테고리로 묶어 보일 때 끄는 업무가 든 묶음의 키(미분류 `""`). 그때 순서는 그 묶음
   * 안에서만 바꾸고, 다른 묶음으로는 그 머리에 놓아 카테고리를 바꾼다(`over`). 묶지 않은
   * 평평한 목록이면 없다.
   */
  group?: string;
  /** 포인터 좌표. `x` 는 포인터 아래의 묶음 머리를 찾는 데만 쓴다. */
  x: number;
  y: number;
  /**
   * 놓으면 들어갈 자리 — 화면에 보이는 목록 기준의 삽입 인덱스다. `0` 은 맨 위,
   * 목록 길이는 맨 아래를 뜻한다. `group` 이 있으면 **그 묶음 안**의 자리이고, 묶음 밖이면
   * `-1` 이다. 다른 묶음 머리에 머물러 카테고리 바꾸기가 켜지면(`over.armed`) 이 자리보다
   * 그것이 먼저다(`dropKind`).
   */
  at: number;
  /**
   * 포인터 아래의 묶음 머리 — 키(미분류 `""`)와 놓으면 쓸 표시 철자. 머리 위가 아니면 `null`.
   * `since` 는 그 머리에 들어선 시각이라 키가 바뀔 때만 새로 잡고, 거기 `HEAD_DWELL_MS` 를
   * 머물면 `armed` 가 켜진다. 자기 묶음의 머리도 들지만 놓을 곳은 아니다.
   */
  over: { key: string; path: string; since: number; armed: boolean } | null;
  /**
   * Esc 로 취소했다. 끌기를 지우지 않고 손을 뗄 때까지 남겨 둔다 — 지우면 뒤따르는 pointerup ·
   * click 이 평범한 클릭이 되어 그 업무를 연다. 그동안의 움직임 · 자동 스크롤은 무시한다.
   */
  esc?: boolean;
}

export interface RenameState {
  /** 이름을 바꿀 업무의 폴더 경로 — 확정되면 이 경로 자체가 바뀐다. */
  folder: string;
  title: string;
}

/**
 * [업무 삭제] 대화상자. 확인은 업무 제목을 그대로 다시 입력하는 것이다 — 파일 삭제
 * (`DelState`)와 같은 방식이고, 지우는 것이 업무 하나 전체라 더 가볍게 할 이유가 없다.
 */
export interface TaskDelState {
  folder: string;
  title: string;
  /** 함께 지워지는 파일 · 폴더 수. 탐색기에 보이는 것만 센다. 목록을 못 읽었으면 `null`. */
  files: number | null;
  dirs: number | null;
  confirm: string;
  busy: boolean;
  error: string;
}

export interface TemplateDraft {
  name: string;
  desc: string;
  sections: string;
  fromTask: boolean;
  /** `sections` = 헤딩만 있는 노트 한 장, `folder` = 고른 폴더를 통째로 복사해 등록. */
  mode: "sections" | "folder";
  /** 폴더 모드에서 고른 원본 폴더의 절대 경로. */
  src: string;
  /**
   * 입력칸 그대로의 기본 카테고리(빈 칸 = 없음). 정규화는 등록할 때 한다(`createTemplate`). 폴더
   * 모드에서 업무 폴더를 고르면 그 업무의 카테고리로 미리 채운다.
   */
  category: string;
}

function emptyUi(): TaskUi {
  return {
    openTabs: [],
    activeTab: "",
    sel: "",
    notepad: "",
    noteOpen: false,
    colPct: 64,
    rowPct: 62,
    treeOpen: {},
    docs: {},
    extOpened: {},
    bsView: {},
  };
}

/**
 * [Obsidian] 계열 버튼의 결과를 토스트로 옮긴다.
 *
 * Obsidian 이 떴으면 아무것도 띄우지 않는다 — 창이 뜨는 것 자체가 결과다. 알릴 값어치가
 * 있는 것은 떠야 할 것이 안 떴을 때뿐이고, 그중 `unregistered` 는 사용자가 손쓸 수 있는
 * 유일한 경우라 무엇을 하면 되는지까지 적어 준다. 업무 노트 · Archive MOC · 카테고리 허브의
 * 호출 지점이 같은 문구를 쓰도록 여기 한 곳에 둔다.
 */
export function reportObsidianOpen(res: api.OpenOutcome): void {
  const { toast } = useStore.getState();
  if (res.opened === "obsidian") return;
  if (res.opened === "unregistered") {
    // "등록했는데?" 싶을 때 어느 경로와 어긋났는지 바로 견줄 수 있게 Obsidian 쪽 목록을 붙인다.
    const known = res.known?.length
      ? ` · Obsidian이 아는 vault: ${res.known.slice(0, 3).join(", ")}${res.known.length > 3 ? " 외" : ""}`
      : "";
    toast(
      "Obsidian에 등록되지 않은 Vault입니다",
      `탐색기에서 열었습니다 · Obsidian에서 [폴더를 vault로 열기]로 ${res.detail} 를 한 번 등록하세요${known}`,
      TOAST.warn,
    );
    return;
  }
  toast("탐색기에서 열었습니다", res.detail, TOAST.muted);
}

/**
 * 카테고리 허브를 Obsidian 에서 연다. `key` 는 `null` = 전체 허브, `""` = 미분류, 그 밖은 키(`keyOf`)다.
 *
 * 여는 순간 백엔드가 허브를 모두 다시 쓴다 — 자동 갱신을 꺼 두었거나 아직 한 번도 쓰지 않은 Vault
 * 에도 열 파일이 생긴다. 자동 갱신의 충돌은 토스트로 한 번 알리고 넘어가지만(`indexSync`), 여기는
 * 사용자가 직접 누른 것이라 같은 이름의 노트 · 읽지 못한 허브 · 업무 없는 카테고리를 실패로 알린다.
 */
export async function openCategoryHub(key: string | null): Promise<void> {
  const { vault, archDays } = useStore.getState().settings;
  try {
    const path = await api.categoryHubPath(vault, archDays, key);
    reportObsidianOpen(await api.openInObsidian(vault, path));
  } catch (e) {
    useStore.getState().fail(e, "카테고리 허브를 열지 못했습니다");
  }
}

/** Mirrors `is_archived` in src-tauri/src/lib.rs so both agree on the rule. */
export function isArchived(t: TaskMeta, archDays: number): boolean {
  if (t.archived !== null) return t.archived;
  if (archDays <= 0 || t.status !== "completed" || !t.completedAt) return false;
  return daysSince(t.completedAt) >= archDays;
}

interface State {
  ready: boolean;
  bootError: string;
  settings: Settings;
  obsidianOk: boolean;

  tasks: TaskMeta[];
  templates: TemplateMeta[];
  activeFolder: string;

  screen: Screen;
  /** 업무 보드의 [‹ 돌아가기] 가 갈 화면 — 보드를 연 자리. */
  boardBack: Screen;
  /** 보드에서 막 만든 업무의 카드를 놓을 자리 — 보드가 그 카드를 놓으면 비운다(`NewTaskState.place`). */
  boardPlace: Place | null;
  filter: string;
  query: string;
  archQuery: string;
  archScope: "title" | "full";
  archYear: string;
  /** `"all"` 또는 `"01"`..`"12"`. 연도를 고른 뒤에만 의미가 있다. */
  archMonth: string;
  /** 보관함 카테고리 거르기. `null` = 전체, `""` = 미분류, 그 밖은 키(`keyOf`) — 하위 포함. */
  archCat: string | null;
  /** 위키 화면 카테고리 거르기. null = 전체, "" = 미분류, 그 밖은 키 — 하위 포함. */
  wikiCat: string | null;
  /**
   * AI에게 묻기의 범위. `null` = 화면 거르기(`wikiCat`)를 따라감, `{ key: null }` = 고정된 전체,
   * `{ key }` = 고정된 카테고리(키는 `wikiCat` 과 같다). 질문하면 그때의 범위로 고정한다 — 대화
   * 중에 화면 칩을 눌러도 범위가 몰래 바뀌지 않게. [대화 초기화] · 위키 화면을 떠나면 `null` 이다.
   */
  askCat: { key: string | null } | null;
  /** 보관함 묶는 기준. */
  archGroup: "quarter" | "category";
  /**
   * 보관함에서 상세로 들어간 업무의 폴더 경로. 값이 있으면 보관함 화면이 목록 대신
   * 그 업무의 작업공간을 그린다 — **화면은 여전히 보관함**이다.
   */
  archOpen: string;

  sidebarW: number;
  sidebarMin: boolean;
  explorerMin: boolean;
  todayMin: boolean;
  statusMenuOpen: boolean;
  /**
   * 고른 업무 — `selectTask` 가 앞 업무의 저장 · 스냅샷을 기다리는 동안에도 업무 리스트의 선택
   * 표시가 곧바로 옮겨 가게 한다(낙관적 반영). 다 열면 비운다.
   */
  pendingFolder: string;
  /** 방금 되살린 작업 맥락 — 머리의 "맥락 복원" 칩이 한 번 보인다. `n` 은 다시 열 때마다 오른다. */
  restored: { folder: string; tabs: number; memo: boolean; n: number } | null;
  /** 완료를 눌러 보관하는 중인 업무 — 상태 배지가 "보관하는 중" 이 되고 메뉴는 곧바로 닫힌다. */
  completing: string;
  /**
   * 완료하기 전에 카테고리 · 수행시간을 묻는 팝업(`CompleteModal`). `prev` 는 오늘 줄에 이미 적어 둔 값이다.
   * `null` = 닫힘.
   */
  completeAsk: { folder: string; title: string; initial: WorkDraft; prev: DayWork | null } | null;
  /**
   * 업무 리스트에서 막 빠지는(보관) · 다시 들어오는(되돌리기) 행. 행이 사라지거나 생기는 순간
   * 보관함 도크와의 사이를 날아간다(`Sidebar`). 날아간 뒤 비운다.
   */
  fly: { folder: string; dir: "out" | "in" } | null;
  /**
   * 방금 완료 · 보관하며 창을 닫은 업무(보관된 뒤의 경로). 빈 작업공간이 "무엇이 어디로 갔는지" 와
   * 이어서 할 업무를 보인다. 다른 업무를 열면 비운다.
   */
  justArchived: string;

  /**
   * **오늘** 손댄 업무들. 저장소는 Vault 밖 SQLite 이고(`src-tauri/src/daylog.rs`), 이것은
   * 그중 오늘 하루를 화면에 들고 있는 투영이다(`src/lib/daylog.ts`). 어제와 그제를 보는
   * 곳은 도크가 아니라 팝업이다.
   *
   * 이름을 `today` 로 하지 않는 이유는 `format.ts` 의 `today()` 함수와 부딪히기 때문이다 —
   * `const { today } = s;` 가 그 함수를 가려 버린다.
   */
  dayLog: DayLog;

  /** 오늘의 한일 팝업이 보고 있는 날짜 `YYYY-MM-DD`. `null` = 닫힘. */
  dayLogOpen: string | null;

  files: FileEntry[];
  /**
   * `files` 가 어느 업무 폴더의 목록인가. 열린 업무와 다르면 아직 읽는 중이다 — 탐색기가 "아직 파일이 없습니다" 를
   * 성급히 띄우지 않고 읽는 중으로 보인다.
   */
  filesFor: string | null;
  ui: TaskUi;
  uiCache: Record<string, TaskUi>;
  snapAt: string;
  caret: { ln: number; col: number };
  /**
   * 열린 업무의 문서별 저장 상태. 탭의 점 · 상태 막대가 미저장 → 저장 중 → 저장됨(또는 실패)을
   * 보인다. 버퍼(`Doc`)가 아니라 여기 두는 까닭은 스냅샷에 실리지 않아야 해서다. 업무를 바꾸면 비운다.
   */
  docSave: Record<string, DocSave>;

  toasts: Toast[];
  ctx: CtxTarget | null;
  mk: MkState | null;
  fileRen: FileRenameState | null;
  del: DelState | null;
  drop: DropState | null;
  dragOver: boolean;
  ow: OwState | null;
  fileDrag: FileDrag | null;
  taskDrag: TaskDrag | null;

  newOpen: boolean;
  nt: NewTaskState;
  ntRecs: Recommendation[];
  ntLoading: boolean;
  ntEngine: string;
  ntNote: string;
  /**
   * AI 가 다시 매기기 전의 로컬 점수(업무 id → 점수). AI 결과로 바뀐 뒤에도 "로컬 81" 처럼
   * 무엇이 바뀌었는지 보여 주려고 남긴다. AI 결과가 아니면 `null`.
   */
  ntLocal: Record<string, number> | null;
  /** AI 추천을 시작한 시각(도는 중일 때만) · 끝나기까지 걸린 시간(끝난 뒤). */
  ntAiAt: number | null;
  ntAiMs: number | null;
  /** AI 결과로 순서가 바뀌었다. */
  ntReordered: boolean;
  recTag: Record<string, string>;
  /** [참고만 하기] 로 고른 업무들의 폴더 경로. `createTask` 가 이 파일들을 복사해 온다. */
  ntRefs: string[];
  /**
   * 업무 생성이 도는 중. 모달은 생성이 **끝난 뒤에야** 닫히므로, 그 사이에 Enter 나
   * [업무 생성] 이 한 번 더 들어오면 같은 업무가 두 개 만들어진다(이름만 `(2)` 로 갈린다).
   */
  ntBusy: boolean;
  expanded: Record<string, boolean>;
  merge: MergeState | null;
  tabCtx: TabCtx | null;
  catCtx: CatCtx | null;
  taskCtx: TaskCtx | null;
  absorb: AbsorbState | null;
  split: SplitState | null;
  ren: RenameState | null;
  taskDel: TaskDelState | null;
  tplNew: TemplateDraft | null;
  openTpl: Record<string, boolean>;
  catMgr: CatMgrState | null;
}

interface Actions {
  boot: () => Promise<void>;
  /** `action` 이 있으면 단추를 그리고 더 오래 보인다. */
  /**
   * `onClose` 는 토스트가 [되돌리기] 없이 닫힐 때 한 번 돈다 — 되돌릴 수 있는 동안 미뤄 둔 일(지운 줄의
   * 실제 삭제 · 완료한 업무의 위키 반영)을 그때 한다.
   */
  toast: (
    title: string,
    sub?: string,
    color?: string,
    opts?: { action?: ToastAction; onClose?: () => void },
  ) => void;
  dropToast: (id: number) => void;
  fail: (e: unknown, title?: string) => void;

  patchSettings: (patch: Partial<Settings>) => void;
  chooseVault: () => Promise<void>;
  /**
   * 목록을 다시 읽는다. `true` 면 열린 업무를 지키고, `false` 면 목록 첫 업무를 연다. `"list"` 는
   * 목록만 바꾼다 — 곧바로 다른 업무를 열 호출부가, 그 사이에 엉뚱한 업무를 한 번 통째로 열지 않게.
   */
  reloadVault: (keepActive?: boolean | "list") => Promise<void>;

  selectTask: (folder: string, opts?: { keepScreen?: boolean }) => Promise<void>;
  renameTask: (folder: string, title: string) => Promise<void>;
  /**
   * `log: false` 면 오늘의 한일에 남기지 않는다 — 업무 보드에서 바꾼 상태(보드는 저절로 기록하지 않는다).
   * `work` 는 오늘 줄에 함께 적을 카테고리 · 수행시간이다. 없으면(`null`) 이미 적어 둔 값을 건드리지 않는다.
   */
  setStatus: (status: string, opts?: { log?: boolean; work?: DayWork | null }) => Promise<void>;
  /**
   * 열린 업무를 완료하기 전에 카테고리 · 수행시간을 묻는다 — 화면의 [완료] 는 모두 여기로 온다. 확정하면
   * `setStatus("completed")` 로 이어진다. 이미 완료된 업무면 묻지 않고 곧바로 간다.
   */
  askComplete: () => Promise<void>;
  /**
   * 열려 있지 않은 업무의 상태를 진행 중 ↔ 보류로 바꾼다(업무 보드). 열린 업무면 `setStatus` 로 간다. 완료는
   * 받지 않는다 — 완료는 보관 · 위키 반영까지 이어지는 일이라 그 업무를 열어서 한다.
   */
  setStatusOf: (folder: string, status: string, opts?: { log?: boolean }) => Promise<void>;
  /**
   * 완료(→보관)를 되돌린다 — 보관을 풀고 완료 전 상태로 돌린 뒤 그 업무를 다시 연다. 완료 토스트의
   * [되돌리기] 가 부른다. `folder` 는 보관된 자리('move' 면 Archive 아래)다.
   */
  undoComplete: (folder: string, status: string, highlight?: boolean) => Promise<void>;
  /** `close` 를 생략하면 지금 열려 있는 업무일 때만 창을 닫는다. */
  /** 보관한 뒤의 업무(경로가 바뀌었을 수 있다). 실패하면 `null`. */
  /**
   * `undoTo` 가 있으면(완료에서 왔다) 토스트에 [되돌리기] 가 붙는다. `undoHighlight` 는 완료 직전에 강조돼
   * 있었는지다 — 완료가 지운 강조를 되돌리기가 다시 켠다. `onKept` 는 그 토스트가 되돌리기 없이 닫힌 뒤에
   * 돈다 — 위키 반영처럼 되돌릴 수 있는 동안 미뤄 둘 일을 거기서 한다.
   */
  archiveNow: (
    folder: string,
    opts?: {
      close?: boolean;
      undoTo?: string;
      undoHighlight?: boolean;
      onKept?: (archived: TaskMeta) => void;
    },
  ) => Promise<TaskMeta | null>;
  restoreTask: (folder: string) => Promise<void>;
  /** [업무 삭제] 대화상자를 연다. 지울 수 있는 것은 살아 있는 업무뿐이다. */
  askDeleteTask: (folder: string) => Promise<void>;
  /** 대화상자에서 확인한 업무를 지운다 — 되돌릴 수 없다. */
  deleteTask: () => Promise<void>;
  /**
   * 업무들에 카테고리를 지정한다(`null` = 해제). 값이 잘못됐거나 한 건이라도 지정하지
   * 못했으면 토스트를 띄우고 `false`.
   */
  setCategory: (folders: string[], category: string | null) => Promise<boolean>;
  /**
   * 업무 리스트에서 끌어 다른 묶음 머리에 놓았다 — 그 카테고리로 바꾸고 [되돌리기] 토스트를
   * 띄운다. `path` 는 머리의 표시 철자이고 `""` · `null` 은 미분류 머리라 해제다.
   */
  dropOnCategory: (folder: string, path: string | null) => Promise<void>;

  /** 카테고리 관리 대화상자를 연다. `node` 는 고를 카테고리의 키(미분류 `""`). */
  openCatMgr: (node?: string, scope?: CatMgrState["scope"]) => void;
  /** 왼쪽 트리에서 카테고리를 골랐다 — 선택과 열린 폼은 비운다. */
  setCatNode: (node: string) => void;
  /** 진행 중만 / 보관 포함 — 선택은 비운다. */
  setCatScope: (scope: CatMgrState["scope"]) => void;
  /** 검색어 — 선택은 남긴다(가려진 것도 지정된다). */
  setCatQuery: (query: string) => void;
  /**
   * 업무 하나의 체크를 바꾼다. `shift` 면 `visible`(보이는 줄의 폴더, 위에서부터)에서 기준 줄부터
   * 이 줄까지를 기준 줄의 상태로 맞춘다. 기준 줄이 보이지 않으면 그냥 누른 것이다.
   */
  toggleCatSel: (folder: string, shift: boolean, visible: string[]) => void;
  /** 모두 선택 — 보이는 줄만. 이미 다 골랐으면 그 줄들을 푼다. */
  toggleCatAll: (visible: string[]) => void;
  /** 일괄 지정 입력칸. `none` = 미분류를 골랐다. */
  setCatTarget: (text: string, none: boolean) => void;
  /** 경로 바꾸기 · 해제 폼을 연다(`null` = 닫는다). */
  setCatEdit: (edit: CatEdit | null) => void;
  /** 고른 업무에 지정 입력칸의 카테고리를 붙인다. 성공한 업무만 선택에서 빠진다. */
  applyCatMgr: () => Promise<void>;
  /**
   * 카테고리 `from`(키)의 경로를 `to` 로 바꾼다(`null` = 최상위로 올리기). 백엔드가 합치기라고
   * 거절하면 폼의 `confirmMerge` 를 켠다. `only` 는 다시 시도할 업무 폴더다.
   */
  moveCategoryNode: (from: string, to: string | null, allowMerge: boolean, only?: string[]) => Promise<void>;
  /** 카테고리 `from` 을 해제한다 — `parent` 는 상위로 올리기, `none` 은 모두 미분류로. */
  clearCategoryNode: (from: string, mode: "parent" | "none", only?: string[]) => Promise<void>;
  /**
   * 바꾸지 못한 업무만 같은 작업으로 다시 보낸다. 경로 바꾸기 · 상위로 올리기는 이미 확정한 이동이라
   * 합치기를 허락한다.
   */
  retryCatMgr: () => Promise<void>;
  peekArchived: (folder: string) => Promise<void>;
  closeArchived: () => void;
  closeTask: () => void;
  openTaskInObsidian: (folder: string) => Promise<void>;
  /**
   * `at` 은 **화면에 보이던 목록** 기준의 삽입 인덱스이고, `scope` 는 그 목록의 폴더
   * 경로들이다. 상태 필터가 걸려 있으면 보이는 것이 전체의 부분집합이라 둘이 함께
   * 와야 자리를 옳게 읽을 수 있다. 생략하면 살아 있는 업무 전체가 곧 그 목록이다.
   */
  reorderTask: (folder: string, at: number, scope?: string[]) => Promise<void>;
  clearTaskOrder: () => Promise<void>;
  /**
   * 업무 리스트의 강조를 켜고 끈다(업무 행 우클릭). 켜기는 진행 중인 업무에만 — 아니면 아무것도 하지 않는다.
   */
  setHighlight: (folder: string, on: boolean) => Promise<void>;

  setScreen: (s: Screen) => void;
  /** 업무 보드를 연다 — 지금 화면을 [돌아가기] 자리로 기억한다. */
  openBoard: () => void;
  setUi: (patch: Partial<TaskUi>) => void;
  /** 간단 메모장을 올리거나 내린다 — 그 업무의 스냅샷에 남는다(`TaskUi.noteOpen`). */
  toggleNote: () => void;
  set: <K extends keyof State>(patch: Pick<State, K> | Partial<State>) => void;

  /** 열린 업무의 파일 트리를 다시 읽는다. `quiet` 면 실패를 토스트 대신 콘솔에만 남긴다. */
  refreshFiles: (opts?: { quiet?: boolean }) => Promise<void>;
  openFile: (path: string, mode: TabMode) => Promise<void>;
  defaultOpen: (path: string, bin: boolean) => Promise<void>;
  setTabMode: (path: string, from: TabMode, to: TabMode) => Promise<void>;
  closeTab: (key: string) => void;
  /** 열려 있는 탭을 전부 닫는다. 미저장 버퍼는 먼저 내려쓴다. */
  closeAllTabs: () => Promise<void>;
  /** `key` 탭 하나만 남기고 닫는다. */
  closeOtherTabs: (key: string) => Promise<void>;
  editDoc: (path: string, text: string) => void;
  /** 마크다운 뷰어에서 체크박스를 눌렀다. `line` 은 **문서** 기준 줄 번호다. */
  toggleTask: (path: string, line: number) => Promise<void>;
  /**
   * 붙여넣은 이미지를 업무 폴더 최상위의 `images/` 에 저장하고(없으면 만든다) 노트에서
   * 그 파일을 가리키는 상대 경로의 마크다운을 돌려준다.
   * 문서는 건드리지 않는다 — 어디에 넣을지는 부르는 쪽(편집기의 커서)이 안다.
   * 실패하면 토스트를 띄우고 `null`.
   */
  saveImage: (path: string, img: ClipImage) => Promise<string | null>;
  /** 뷰어에서 붙여넣었다. 커서가 없으므로 문서 **끝에** 한 줄로 붙이고 곧바로 저장한다. */
  appendImage: (path: string, img: ClipImage) => Promise<boolean>;
  /** 뷰어에서 이미지 크기 단계를 골랐다. `line` 은 **문서** 기준, `null` 은 원래 크기. */
  setImageWidth: (path: string, line: number, idx: number, width: number | null) => Promise<void>;
  /**
   * 뷰어에서 고친 표를 문서의 `[start, end)` 줄에 쓴다. 그 줄들이 `expect` 와 다르면(그사이
   * 바뀌었다) 쓰지 않고 `false`.
   */
  replaceTable: (path: string, start: number, end: number, expect: string[], md: string) => Promise<boolean>;
  /** 버퍼 하나를 내려쓴다. 같은 경로의 저장은 앞 저장이 파일을 쓴 뒤에 돈다(`saveQueue`). */
  saveDoc: (path: string) => Promise<void>;
  saveAll: () => Promise<void>;
  persistSnapshot: (folder?: string) => Promise<void>;
  /**
   * 백엔드가 이 업무들의 `index.md` 를 고친 뒤(상태 · 제목 · Run Log · 순서 …) 들고 있던
   * 버퍼를 디스크에 맞춘다. 스냅샷처럼 최선만 다하고 던지지 않는다.
   */
  resyncIndexDocs: (folders: string[]) => Promise<void>;
  /**
   * 창에 돌아왔을 때 디스크를 다시 읽는다 — Obsidian 에서 손으로 고친 업무 목록 · 열린 노트가 바로
   * 보이게. 앱이 쓰는 중이면 건너뛴다. 조용히 돈다(오류는 콘솔에만).
   */
  refreshFromDisk: () => Promise<void>;

  commitMk: () => Promise<void>;
  commitFileRename: () => Promise<void>;
  askDelete: (target: CtxTarget) => Promise<void>;
  commitDelete: () => Promise<void>;
  beginDrop: (paths: string[]) => void;
  commitImport: () => Promise<void>;
  openWith: (path: string) => void;
  confirmOpenWith: () => Promise<void>;
  moveFile: (rel: string, targetDir: string) => Promise<void>;
  exportToDesktop: (rel: string, mode: "copy" | "link") => Promise<void>;

  runRecommend: () => Promise<void>;
  /** 도는 AI 재정렬을 끊고 로컬 순서를 그대로 쓴다(새 업무 창의 [취소]). */
  cancelRecommend: () => void;
  /** 새 업무 대화상자에서 템플릿을 골랐다 — 카테고리 칸을 그 템플릿의 기본값으로 맞춘다(`templatePrefill`). */
  setNtTemplate: (id: string) => void;
  /** 새 업무 창(`nt`)으로 업무를 만든다 — 만든 업무의 id(실패 · 빈 제목이면 `null`). 요청 분석이 새 카드를 찾을 때 쓴다. */
  createTask: () => Promise<string | null>;
  /**
   * 업무 폴더 최상위에 노트(`rel`, `.md`)를 만든다 — 업무 보드의 [서브업무 만들기]. 열린 업무가 아니어도 된다.
   * `content` 가 없으면 첫 줄에 제목만 적는다. `log: false`(업무 보드)가 아니면 오늘의 한일에 그 업무를 남긴다. 만든 경로, 실패하면
   * `null`(까닭은 토스트).
   */
  createTaskNote: (folder: string, rel: string, opts?: { log?: boolean; content?: string }) => Promise<string | null>;
  doMerge: () => Promise<void>;

  /** 이 업무를 다른 업무에 편입하는 대화상자를 연다. */
  openAbsorb: (folder: string) => Promise<void>;
  /** 편입 실행 — 업무 폴더 전체를 받는 업무 아래로 옮긴다. */
  doAbsorb: () => Promise<void>;
  /** 이 업무를 둘로 나누는 대화상자를 연다. */
  openSplit: (folder: string) => Promise<void>;
  /** 분할 실행 — 고른 최상위 항목을 새 업무로 옮긴다. */
  doSplit: () => Promise<void>;

  /** 템플릿 목록을 다시 읽는다. `quiet` 면 실패를 토스트 대신 콘솔에만 남긴다. */
  reloadTemplates: (opts?: { quiet?: boolean }) => Promise<void>;
  createTemplate: () => Promise<void>;
  /** 템플릿의 기본 카테고리를 바꾼다(`null` = 해제). 바뀐 값은 목록에 보이므로 성공은 알리지 않는다. */
  setTemplateCategory: (id: string, category: string | null) => Promise<void>;

  /** 오늘의 한일에 이 업무를 올린다(같은 업무는 한 줄, 시각만 갱신). */
  noteToday: (folder?: string, title?: string) => void;
  /**
   * 기록 한 줄을 지운다. 도크의 ✕ 는 `undo` 로 부른다 — 6초 [되돌리기] 가 생기고 DB 에서는 그 뒤에
   * 지운다. 앱이 스스로 지우는 줄(병합으로 접힌 업무)은 곧바로 지운다.
   */
  dropEntry: (id: number, opts?: { undo?: boolean }) => void;
  /**
   * 업무가 아닌 일(회의 · 전화 · 지원)을 도크에서 곧바로 적어 넣는다 — 예전에는 팝업을 열어야 했다.
   * 넣었으면 참.
   */
  addTodayNote: (title: string) => Promise<boolean>;
  /**
   * 자유 항목 한 줄을 오늘 날짜에 남기고 그 줄을 돌려준다(`body` = 내용) — 업무 보드의 메모 [오늘의 한일에 한 줄로].
   * 실패는 알리고 `null`.
   */
  recordTodayLine: (title: string, body?: string) => Promise<DayEntry | null>;
  /**
   * 업무 보드의 [오늘의 한일로 등록] — 업무 줄(`sub` 없음) 또는 서브업무 줄(`sub` = 업무 폴더 안 경로)을 오늘에 남기고
   * 그 줄을 돌려준다. 기다릴 수 있다(보드가 곧바로 표시를 바꾼다). 실패는 알리고 `null`.
   */
  registerToday: (folder: string, title: string, sub?: string | null) => Promise<DayEntry | null>;
  /** 오늘 목록에서 이 업무의 줄(서브업무 줄은 빼고)을 지운다. 병합으로 접힌 업무에 쓴다. */
  dropToday: (folder: string) => void;
  /** 업무 폴더 경로가 바뀐 것을 오늘의 한일에도 반영한다(과거 날짜까지). */
  relocateToday: (from: string, to: string, title: string) => Promise<void>;
  /** 날이 바뀌었으면 화면 목록을 새 날짜로 맞춘다. 자정에 걸어 둔 타이머가 부른다. */
  rollToday: () => Promise<void>;
  /** 지금 Vault 기준으로 오늘 목록을 다시 읽는다. Vault 를 갈아탈 때 부른다. */
  rescopeToday: () => Promise<void>;
  /** 그 날짜의 기록을 읽어 팝업을 연다. 생략하면 오늘. */
  openDayLog: (day?: string) => Promise<void>;
  /**
   * 파일을 안 붙인 업무를 접는다 — 제목과 글을 오늘의 한일에 남기고 폴더를 지운다.
   * `setStatus` 의 완료 분기가 부른다. `work` 는 그 줄의 카테고리 · 수행시간 — 없으면 이 업무의 오늘 줄에 적어 둔
   * 값을 옮긴다.
   */
  logAndDiscard: (folder: string, memo: string, work?: DayWork | null) => Promise<void>;
}

/**
 * 파일이 디스크에서 옮겨지거나 이름이 바뀐 뒤, 그 파일을 가리키던 화면 상태를 새 경로로
 * 갈아 끼운다.
 *
 * 열린 탭 · 미저장 버퍼 · 트리 펼침 · 캔버스 보기 상태는 전부 **업무 폴더 기준 상대
 * 경로를 키로** 들고 있다. 디스크만 건드리면 그 키들이 한꺼번에 없는 파일을 가리키게
 * 되어, 탭 이름은 옛 이름 그대로 남고 미저장 버퍼는 갈 곳을 잃는다.
 *
 * `isDir` 이면 그 아래 모든 경로의 접두사까지 함께 옮긴다 — 폴더 하나를 바꾸면 그 안의
 * 탭이 전부 따라와야 한다.
 */
function relocateUi(ui: TaskUi, from: string, to: string, isDir: boolean): Partial<TaskUi> {
  const rewrite = (p: string) =>
    p === from ? to : isDir && p.startsWith(from) ? to + p.slice(from.length) : p;
  const remap = <T,>(m: Record<string, T>) =>
    Object.fromEntries(Object.entries(m).map(([p, v]) => [rewrite(p), v]));
  const [mode, path] = ui.activeTab.split("|");
  return {
    openTabs: ui.openTabs.map((t) => ({ ...t, path: rewrite(t.path) })),
    activeTab: path ? `${mode}|${rewrite(path)}` : ui.activeTab,
    sel: rewrite(ui.sel),
    docs: remap(ui.docs),
    treeOpen: remap(ui.treeOpen),
    extOpened: remap(ui.extOpened),
    bsView: remap(ui.bsView),
  };
}

/**
 * 파일이 이 업무에서 **없어진** 뒤(삭제 · 분할로 옮겨감), 그것을 가리키던 화면 상태를
 * 걷어낸다. `relocateUi` 의 짝이다 — 저쪽은 새 경로로 옮기고 이쪽은 지운다.
 *
 * `gone(p)` 은 그 상대 경로가 사라졌는지 답한다. 폴더째로 사라진 경우는 부르는 쪽이
 * 접두사로 판정한다 — 여기서 `/` 규약을 한 번 더 해석하면 두 곳이 서로 다른 규칙을
 * 갖게 된다.
 */
function pruneUi(ui: TaskUi, gone: (path: string) => boolean): Partial<TaskUi> {
  const left = <T,>(m: Record<string, T>) =>
    Object.fromEntries(Object.entries(m).filter(([p]) => !gone(p)));
  return {
    ...keepTabs(ui.openTabs, ui.activeTab, (t) => !gone(t.path)),
    sel: gone(ui.sel) ? "" : ui.sel,
    docs: left(ui.docs),
    treeOpen: left(ui.treeOpen),
    extOpened: left(ui.extOpened),
    bsView: left(ui.bsView),
  };
}

/**
 * 디스크의 `index.md` 를 다시 읽은 뒤의 버퍼. 깨끗했으면 디스크 그대로, 고치던 중이면
 * 본문만 남기고 frontmatter 는 디스크 것으로 바꾼다(`rebaseIndexDoc`).
 *
 * 그냥 두면 편집기가 다음 입력 때 **낡은 frontmatter 로** 파일을 다시 조립해, 방금
 * 백엔드가 쓴 값을 자동 저장이 조용히 되돌린다(`EditorPane` 의 `onEdit`).
 */
function resynced(doc: Doc, disk: string): Doc {
  return { text: doc.text === doc.saved ? disk : rebaseIndexDoc(disk, doc.text), saved: disk };
}

/**
 * 입력한 카테고리를 쓸 값으로 — 정규화하고, 이미 있는 상위는 알려진 철자로 맞춘다
 * (대소문자만 다른 카테고리가 생기지 않게). 잘못된 값이면 `error` 에 문구가 온다.
 */
function categoryInput(text: string, tasks: TaskMeta[]): { value: string | null; error: string | null } {
  const { value, error } = normalizeCategory(text);
  if (error) return { value: null, error: categoryErrorMessage(error) };
  return { value: value && snapToExisting(value, knownCategories(tasks)), error: null };
}

/**
 * 업무 보드가 열려 있으면 그 미저장 변경을 내려쓰는 함수(`screens/Board.tsx` 가 건다). 보드는 600ms 뒤에 쓰는데,
 * 보드 화면에서도 메뉴로 업무를 완료 · 보관할 수 있다 — 그 순간의 보드를 읽어야 이은 메모를 놓치지 않는다.
 * `saveAll` 이 부른다(Ctrl+S · 창을 떠날 때도 보드가 함께 저장된다).
 */
let boardFlush: (() => Promise<void>) | null = null;

export function registerBoardFlush(fn: (() => Promise<void>) | null): void {
  boardFlush = fn;
}

/**
 * 업무 보드에서 이 업무 카드에 선으로 이어 둔 오브젝트(메모 · 체크리스트 · 인라인 카드 · 그림, 사슬까지)를 업무 폴더로
 * 옮긴다 — 완료 · 보관하는 순간에. 숨긴 업무 · 카테고리에 함께 숨긴 것도 찾는다(`withHiddenMerged`). 그림 파일은
 * 업무 폴더의 `업무 보드 이미지/` 로 복사하고(같은 이름이 이미 있으면 그것을 쓴다 — 재개했다 다시 완료해도 두 장이 되지
 * 않게), 글은 `BOARD_MEMO_FILE` 에 적는다. 위키 반영은 업무 폴더의 파일을 읽으므로(`wiki.rs` 는 이 파일을 `index.md`
 * 다음에 싣고, 그림은 파일 이름으로 올린다) 함께 정리되고, 보드가 나중에 완료된 카드와 선을 걷어도 보관함에 남는다.
 *
 * 옮겼으면 `true`. 이은 것이 없으면 아무것도 하지 않는다(재개 → 다시 완료할 때 앞 스냅샷을 지우지 않게).
 * 같은 이름의 파일을 사용자가 직접 만들었으면(첫 줄 표시가 없다) 덮어쓰지 않는다. 보드 파일이 없거나 깨졌거나
 * 읽다 실패해도 완료를 막지 않는다 — 조용히 넘기거나 토스트로 알릴 뿐이다.
 */
async function snapshotBoardObjects(vault: string, task: TaskMeta | undefined, toast: Actions["toast"]): Promise<boolean> {
  if (!task) return false;
  try {
    await boardFlush?.();
    const path = joinPath(vault, BOARD_FILE);
    if (!(await api.pathExists(path))) return false;
    const doc = parseCanvas(await api.readTextFile(path));
    if (!doc) return false;
    const objs = linkedObjects(withHiddenMerged(doc), task.id);
    if (!objs.length) return false;
    const images = await copyBoardImages(vault, task, objs, toast);
    const target = joinPath(task.folder, BOARD_MEMO_FILE);
    if (await api.pathExists(target)) {
      const cur = await api.readTextFile(target).catch(() => "");
      if (!isBoardMemoText(cur)) {
        toast(
          "보드 메모를 옮겨 적지 않았습니다",
          `업무 폴더에 직접 만든 「${BOARD_MEMO_FILE}」 이 있어 덮어쓰지 않습니다`,
          TOAST.warn,
        );
        return images.size > 0;
      }
    }
    await api.writeTextFile(target, boardNoteMarkdown(task.title, objs, nowStamp(), images));
    return true;
  } catch (e) {
    toast("보드 메모를 옮겨 적지 못했습니다", api.errMessage(e), TOAST.warn);
    return false;
  }
}

/** 이은 그림을 업무 폴더의 `업무 보드 이미지/` 로 복사한다. 그림 노드 id → 업무 폴더 기준 경로. 못 옮긴 것은 빠진다. */
async function copyBoardImages(
  vault: string,
  task: TaskMeta,
  objs: ReturnType<typeof linkedObjects>,
  toast: Actions["toast"],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const imgs = objs.filter((o) => o.kind === "image" && typeof o.node.file === "string");
  if (!imgs.length) return out;
  const have = new Set((await api.listTaskFiles(task.folder).catch(() => [])).map((f) => f.p));
  let failed = 0;
  for (const o of imgs) {
    const file = o.node.file as string;
    const rel = `${api.BOARD_IMAGE_DIR}/${file.split("/").pop() ?? file}`;
    if (have.has(rel)) {
      out.set(o.id, rel);
      continue;
    }
    try {
      const abs = joinPath(vault, file);
      if (!(await api.pathExists(abs))) {
        failed++;
        continue;
      }
      const res = await api.importIntoTask(task.folder, api.BOARD_IMAGE_DIR, [abs], "copy");
      const added = res.added[0];
      if (added) {
        out.set(o.id, added);
        have.add(added);
      }
    } catch {
      failed++;
    }
  }
  if (failed) toast("그림 일부를 업무 폴더로 옮기지 못했습니다", `${failed}장 — 보드에는 그대로 있습니다`, TOAST.warn);
  return out;
}

let toastSeq = 0;
/** 토스트가 되돌리기 없이 닫힐 때 할 일(`toast` 의 `onClose`). 키는 토스트 id. */
const toastClosers = new Map<number, () => void>();
/**
 * 지웠지만 아직 DB 에서 지우지 않은 오늘의 한일 줄 — [되돌리기] 가 닫힐 때 지운다. 그사이 그 업무를
 * 다시 손대 같은 줄이 돌아왔으면(`noteToday`) 여기서 빠지고 지우지 않는다.
 */
const pendingDrops = new Set<number>();
/**
 * 자동 저장 타이머 — **문서마다 하나**. 예전에는 전역 하나였고, A 를 고친 뒤 0.9초 안에 B 를 고치면
 * A 의 저장이 취소된 채 남았다(업무를 바꾸거나 Ctrl+S 를 눌러야 내려갔다). 키 `ALL` 은 "남은 것을 모두
 * 내려쓴다"(`resyncIndexDocs` 가 다시 거는 것)이다.
 */
const saveTimers = new Map<string, number>();
const ALL = "\u0000all";
function clearSaveTimers(path?: string): void {
  if (path === undefined) {
    saveTimers.forEach((t) => window.clearTimeout(t));
    saveTimers.clear();
    return;
  }
  window.clearTimeout(saveTimers.get(path));
  saveTimers.delete(path);
}
function scheduleSave(path: string, run: () => void): void {
  clearSaveTimers(path);
  saveTimers.set(
    path,
    window.setTimeout(() => {
      saveTimers.delete(path);
      run();
    }, 900),
  );
}
let recTimer: number | undefined;

/**
 * 백엔드가 index.md 의 메타데이터를 고치는 중인 작업(`writingMeta`). 그동안 index.md 의 자동
 * 저장은 이것을 기다린다 — 커맨드가 도는 사이에 친 글자의 버퍼에는 방금 쓴 줄이 없어서, 먼저
 * 쓰면 그 줄을 지운다. 기다린 뒤의 버퍼는 디스크에 맞춰져(`resyncIndexDocs`) 있다.
 */
let metaWrite: Promise<unknown> | null = null;
/** 성공한 메타데이터 쓰기의 수. 저장 뒤에 다시 읽은 업무 목록이 그보다 낡았는지 가른다. */
let metaGen = 0;

/**
 * 경로마다의 저장 줄(`saveDoc`). 같은 파일의 저장은 앞 저장이 파일을 쓴 뒤에 돌고, 버퍼도 **그때**
 * 읽는다 — 쓰기가 블로킹 풀에서 돌아(`write_text_file`) 먼저 보낸 저장이 나중에 끝날 수 있다. 줄을
 * 세우지 않으면 낡은 글이 새 글을 덮어쓰고 `saved` 도 디스크와 엇갈린다.
 *
 * 키는 업무 폴더 기준 상대 경로다 — 저장은 늘 열린 업무의 것이다. 전역 한 줄로 세우지 않는 까닭은
 * index.md 저장이 `metaWrite` 를 기다리는 동안 다른 노트의 저장까지 막히기 때문이다.
 */
const saveQueue = new Map<string, Promise<void>>();
/**
 * 시작해서 아직 끝나지 않은 저장의 수 — 줄에서 기다리는 것과 index.md 저장 뒤의 목록 다시 읽기까지
 * 센다. 그동안은 디스크를 다시 읽지 않는다(`refreshFromDisk`).
 */
let saving = 0;
/** 지난 다시 읽기(`refreshFromDisk`)를 시작한 시각. 건너뛴 다시 읽기는 올리지 않는다. */
let reloadAt = 0;

/** 지난 다시 읽기를 시작한 시각(ms) — 창 포커스 구독이 문턱(`shouldReload`)에 넘긴다. */
export function lastReloadAt(): number {
  return reloadAt;
}

/**
 * `run`(커맨드 → `tasks` 반영 → `resyncIndexDocs`)이 도는 동안 index.md 자동 저장을 붙든다.
 * `run` 안에서 index.md 를 저장하면(`saveAll`) 자기를 기다리게 되니, 내려쓰기는 먼저 한다.
 *
 * 겹치면 차례로 돈다. 게이트는 늘 마지막 작업을 가리키므로, 먼저 시작한 작업이 끝났다고 아직
 * 도는 작업의 게이트가 풀리지 않는다. 실패한 쓰기는 `metaGen` 을 올리지 않는다 — 그때는 저장
 * 뒤에 다시 읽은 목록이 맞는 목록이다.
 */
async function writingMeta<T>(run: () => Promise<T>): Promise<T> {
  const prev = metaWrite;
  const job = (async () => {
    if (prev) await prev;
    return run();
  })();
  const gate = job.then(
    () => void metaGen++,
    () => undefined,
  );
  metaWrite = gate;
  try {
    return await job;
  } finally {
    await gate;
    if (metaWrite === gate) metaWrite = null;
  }
}

/**
 * 업무들의 `category` 를 고쳐 쓴다(`null` = 해제) — 칩의 지정과 카테고리 관리의 일괄 지정이 함께
 * 쓴다. 값이 잘못됐으면 아무것도 부르지 않고 문구를 던진다. 업무마다의 실패는 `failed` 로 온다.
 */
async function writeCategory(folders: string[], category: string | null): Promise<api.CategoryChange> {
  const { settings, tasks, activeFolder, saveAll } = useStore.getState();
  // 바꾸는 업무 자신의 철자는 세지 않는다 — 세면 `proj` → `Proj` 처럼 대소문자만 고칠 수 없다.
  const cat = categoryInput(category ?? "", tasks.filter((t) => !folders.includes(t.folder)));
  if (cat.error) throw cat.error;
  // 고치던 글을 먼저 내려쓴다. 그 뒤에 디스크에 맞추므로(`resyncIndexDocs`) 이번에
  // 바뀌는 것은 frontmatter 의 한 줄뿐이다.
  if (folders.includes(activeFolder)) await saveAll();
  return writingMeta(async () => {
    const res = await api.setTaskCategory(settings.vault, folders, cat.value);
    useStore.setState({ tasks: res.tasks });
    await useStore.getState().resyncIndexDocs(res.changed);
    return res;
  });
}

/** 열려 있을 때만 카테고리 관리 상태를 고친다 — 기다리는 사이에 대화상자가 닫혔을 수 있다. */
function patchCatMgr(patch: Partial<CatMgrState> | ((m: CatMgrState) => Partial<CatMgrState>)): void {
  useStore.setState((s) =>
    s.catMgr ? { catMgr: { ...s.catMgr, ...(typeof patch === "function" ? patch(s.catMgr) : patch) } } : {},
  );
}

/** 일괄 지정과 그 다시 시도. 결과는 목록 자체라 토스트를 띄우지 않는다. */
async function assignCategory(folders: string[], category: string | null): Promise<void> {
  patchCatMgr({ busy: true });
  try {
    const res = await writeCategory(folders, category);
    const failed = res.failed.map((f) => f.folder);
    // 지정된 업무만 선택에서 뺀다 — 못 바꾼 업무는 골라 둔 채로 다시 시도할 수 있게.
    patchCatMgr((m) => ({
      sel: m.sel.filter((f) => failed.includes(f) || !folders.includes(f)),
      failed: res.failed,
      retry: failed.length ? { kind: "assign", folders: failed, category } : null,
    }));
  } catch (e) {
    useStore.getState().fail(e, "카테고리를 지정하지 못했습니다");
  } finally {
    patchCatMgr({ busy: false });
  }
}

/**
 * 카테고리 `from` 의 업무가 옮겨 간 뒤의 화면 상태 — 보관함 · 위키 거르기 · 묻기 범위와 관리 대화상자의 노드(`patch`),
 * 업무 리스트의 접힘(`closed`, 그대로면 `null`)을 새 키로 따라 옮긴다. `next` 는 서브트리 키의 새 키
 * (미분류 `""`), `before` 는 작업 전에 있던 노드의 키, `tasks` 는 작업 뒤의 업무 목록이다. `none` 은
 * 모두 미분류로 — 노드도 거르기도 업무가 간 미분류로 옮긴다.
 *
 * 접힘은 이미 있던 노드로 합쳐지면 버린다 — 그 노드의 접힘은 그 노드 자신의 것이다. 키가 그대로인
 * 것(대소문자만 고침)은 같은 노드라 남긴다. 못 옮긴 업무가 있어 옛 노드가 남았으면 그 접힘도 남긴다.
 */
function followMove(
  s: State,
  from: string,
  next: (key: string) => string,
  before: Set<string>,
  tasks: TaskMeta[],
  none: boolean,
): { patch: Partial<State>; closed: string[] | null } {
  const moved = (k: string | null): k is string => k !== null && isWithin(k, from);
  const left = new Set(tasks.flatMap((t) => revealKeys(t.category)));
  const cur = s.settings.catClosed;
  const closed = [
    ...new Set(
      cur.flatMap((k) => {
        if (!moved(k)) return [k];
        const n = next(k);
        const kept = left.has(k) ? [k] : [];
        return n === k || (n && !before.has(n)) ? [...kept, n] : kept;
      }),
    ),
  ];
  const same = closed.length === cur.length && closed.every((k, i) => k === cur[i]);
  const mgr = s.catMgr;
  const fallback = none ? "" : (parentOf(from) ?? "");
  const node = mgr && moved(mgr.node) ? next(mgr.node) || fallback : null;
  return {
    patch: {
      ...(moved(s.archCat) && { archCat: next(s.archCat) || (none ? "" : null) }),
      ...(moved(s.wikiCat) && { wikiCat: next(s.wikiCat) || (none ? "" : null) }),
      ...(s.askCat && moved(s.askCat.key) && { askCat: { key: next(s.askCat.key) || (none ? "" : null) } }),
      // 노드가 바뀌면 선택을 비운다 — 고른 줄이 다른 목록의 것이 된다.
      ...(mgr && node !== null && node !== mgr.node && { catMgr: { ...mgr, node, sel: [], last: null } }),
    },
    closed: same ? null : closed,
  };
}

/** 백엔드가 훑을 때 읽지 못해 목록에서 빠진 업무의 사유 — 실패로 오지 않으니 화면이 적는다. */
const SKIPPED = "읽지 못해 건너뛰었습니다 — 파일을 닫고 다시 시도하세요";

/**
 * 경로 바꾸기(`move`) · 상위로 올리기(`parent`) · 모두 미분류로(`none`). 바뀔 업무는 백엔드가 새로
 * 훑어 고른다 — 화면의 목록은 낡았을 수 있다. 실패한 업무는 토스트 대신 대화상자의 목록에 남는다.
 */
async function changeCategoryNode(
  from: string,
  op: { kind: "move" | "parent"; to: string | null; allowMerge: boolean } | { kind: "none" },
  only?: string[],
): Promise<void> {
  const st = useStore.getState();
  if (st.catMgr?.busy) return;
  const { vault, archDays } = st.settings;
  const title = op.kind === "move" ? "카테고리를 바꾸지 못했습니다" : "카테고리를 해제하지 못했습니다";
  let to: string | null = null;
  let allowMerge = false;
  if (op.kind !== "none") {
    const plan = movePlan(st.tasks, from, op.to, (t) => isArchived(t, archDays));
    if (plan.invalid) return st.fail(plan.invalid, title);
    to = plan.value;
    // 해제 폼에는 [합치기] 버튼이 없다 — 미리보기의 합치기 경고를 보고 누른 것이 곧 허락이다.
    allowMerge = op.allowMerge || (op.kind === "parent" && plan.merge !== null);
  }
  // 보낼 업무. 다시 시도는 실패 목록 그대로다 — 읽지 못한 노트는 이미 `tasks` 에서 빠졌다.
  const planned: { folder: string; title: string }[] = only
    ? (st.catMgr?.failed ?? []).filter((f) => only.includes(f.folder))
    : st.tasks.filter((t) => isWithin(t.category, from));
  patchCatMgr({ busy: true });
  try {
    // 고치던 글을 먼저 내려쓴다(`writeCategory` 와 같다). 바뀔 업무는 백엔드가 고르니 서브트리로 가늠한다.
    const active = st.tasks.find((t) => t.folder === st.activeFolder);
    if (active && isWithin(active.category, from)) await st.saveAll();
    const known = knownCategories(useStore.getState().tasks);
    const before = new Set(known.map((n) => n.key));
    const next = (key: string) => {
      if (op.kind === "none") return "";
      const r = retarget(key, from, to);
      return r && !r.error ? keyOf(r.value) : "";
    };
    const res = await writingMeta(async () => {
      const res =
        op.kind === "none"
          ? await api.clearCategory(vault, from, only)
          : await api.moveCategory(vault, from, to, allowMerge, only);
      // 백엔드는 읽지 못한 노트를 목록에서 뺄 뿐 실패로 내지 않는다. 그런 노트는 옛 카테고리로 남으니
      // 옛 노드도 남는다(접힘을 지킨다). 그사이 지워졌거나 편입된 업무는 index.md 가 없어 여기서 빠진다.
      const seen = new Set([...res.changed, ...res.failed.map((f) => f.folder), ...res.tasks.map((t) => t.folder)]);
      const unread: typeof planned = [];
      for (const t of planned.filter((t) => !seen.has(t.folder))) {
        if (await api.pathExists(joinPath(t.folder, "index.md")).catch(() => true)) unread.push(t);
      }
      // 업무와 **같은 틱에** 옮긴다 — 사이에 그려지면 트리 · 보관함이 사라진 키를 보고 접힘과
      // 거르기를 놓아 버린다. 하나도 못 바꿨으면 노드는 제자리라 따라가지 않는다.
      if (!res.changed.length) useStore.setState({ tasks: res.tasks });
      else {
        const stay = st.tasks.filter((t) => unread.some((u) => u.folder === t.folder));
        const { patch, closed } = followMove(
          useStore.getState(),
          from,
          next,
          before,
          [...res.tasks, ...stay],
          op.kind === "none",
        );
        useStore.setState({ tasks: res.tasks, ...patch });
        if (closed) st.patchSettings({ catClosed: closed });
      }
      await useStore.getState().resyncIndexDocs(res.changed);
      return { ...res, unread };
    });
    // 템플릿의 기본 카테고리도 백엔드가 같이 옮겼다 — 새 업무 대화상자 · 템플릿 화면이 옛 값을 채우지 않게.
    void useStore.getState().reloadTemplates();
    // 읽지 못한 노트는 실패로 적어 [다시 시도] 가 함께 보내게 한다.
    const failed = [...res.failed, ...res.unread.map(({ folder, title }) => ({ folder, title, reason: SKIPPED }))];
    patchCatMgr({
      edit: null,
      failed,
      retry: !failed.length
        ? null
        : op.kind === "move"
          ? { kind: "move", from, to }
          : { kind: "clear", from, mode: op.kind },
    });

    const n = res.changed.length;
    if (!n) {
      if (!failed.length) st.toast("바꿀 업무가 없습니다", "", TOAST.muted);
      return;
    }
    const kept = res.tasks.filter((t) => res.changed.includes(t.folder) && isArchived(t, archDays)).length;
    const count = `업무 ${n}건${kept ? `(보관 ${kept})` : ""}`;
    const was = `‘${label(known.find((k) => k.key === from)?.path ?? from)}’`;
    const now = op.kind === "none" ? UNCAT_LABEL : to === null ? "최상위" : `‘${label(to)}’`;
    st.toast(
      op.kind !== "move"
        ? "카테고리를 해제했습니다"
        : allowMerge && !only
          ? "카테고리를 합쳤습니다"
          : "카테고리를 바꿨습니다",
      `${was} → ${now} · ${count}`,
      TOAST.ok,
    );
  } catch (e) {
    // 화면 미리보기와 달리 백엔드가 합치기를 찾았다 — 폼의 버튼을 [합치기] 로 바꿔 다시 묻는다.
    if (api.errKind(e) === "already_exists" && useStore.getState().catMgr?.edit) {
      patchCatMgr((m) => ({ edit: m.edit && { ...m.edit, confirmMerge: true } }));
    } else {
      st.fail(e, title);
      // 몇 건을 쓴 뒤에 멈췄을 수 있다 — 디스크에서 다시 읽고 폼을 닫아, 낡은 미리보기로 같은 작업을
      // 다시 보내지 않게 한다. 열린 index.md 도 맞춘다 — 낡은 버퍼가 고쳐 쓴 줄을 되돌리지 않게.
      patchCatMgr({ edit: null });
      await useStore.getState().reloadVault("list");
      await useStore.getState().resyncIndexDocs(planned.map((t) => t.folder));
    }
  } finally {
    patchCatMgr({ busy: false });
  }
}

/**
 * 업무 폴더의 경로가 바뀐 것을 화면 상태에 옮긴다 — 열어 둔 탭 · 미저장 버퍼(`uiCache` 의 키), 활성
 * 업무, 오늘의 한일, 파일 트리. 업무명 변경(`renameTask`)과, Obsidian 에서 폴더 이름을 바꾼 업무를
 * 따라갈 때(`refreshFromDisk`)가 함께 쓴다. 탭 · 버퍼는 폴더 기준 상대 경로라 키만 옮기면 그대로 산다.
 */
async function followFolder(from: string, to: string, title: string): Promise<void> {
  const wasActive = useStore.getState().activeFolder === from;
  useStore.setState((s) => {
    const { [from]: moved, ...rest } = s.uiCache;
    return {
      uiCache: moved ? { ...rest, [to]: moved } : rest,
      activeFolder: wasActive ? to : s.activeFolder,
    };
  });
  await useStore.getState().relocateToday(from, to, title);
  if (wasActive) await useStore.getState().refreshFiles();
}

/** 다시 읽기의 실패는 알리지 않는다 — 사용자가 누른 일이 아니고, 다음에 돌아올 때 다시 읽는다. */
function warnReload(what: string, e: unknown): void {
  console.warn(`디스크 다시 읽기 — ${what}:`, api.errMessage(e));
}

/** `runRecommend` 의 실행 번호. 마지막으로 시작한 실행의 결과만 화면에 남긴다. */
let recommendSeq = 0;
/** 도는 AI 재정렬 — 새 실행이 시작되거나 [취소] 하면 끊는다. */
let recommendCtl: AbortController | null = null;

export const useStore = create<State & Actions>((set, get) => ({
  ready: false,
  bootError: "",
  settings: DEFAULT_SETTINGS,
  obsidianOk: false,

  tasks: [],
  templates: [],
  activeFolder: "",

  screen: "workspace",
  boardBack: "workspace",
  boardPlace: null,
  filter: "all",
  query: "",
  archQuery: "",
  archScope: "title",
  archYear: "all",
  archMonth: "all",
  archCat: null,
  wikiCat: null,
  askCat: null,
  archGroup: "quarter",
  archOpen: "",

  sidebarW: 250,
  sidebarMin: false,
  explorerMin: false,
  todayMin: false,
  statusMenuOpen: false,
  pendingFolder: "",
  restored: null,
  completing: "",
  completeAsk: null,
  fly: null,
  justArchived: "",

  dayLog: EMPTY_LOG,
  dayLogOpen: null,

  files: [],
  filesFor: null,
  ui: emptyUi(),
  uiCache: {},
  snapAt: hhmm(),
  caret: { ln: 1, col: 1 },
  docSave: {},

  toasts: [],
  ctx: null,
  mk: null,
  fileRen: null,
  del: null,
  drop: null,
  dragOver: false,
  ow: null,
  fileDrag: null,
  taskDrag: null,

  newOpen: false,
  nt: emptyNewTask(),
  ntRecs: [],
  ntLoading: false,
  ntEngine: "local",
  ntNote: "",
  ntLocal: null,
  ntAiAt: null,
  ntAiMs: null,
  ntReordered: false,
  recTag: {},
  ntRefs: [],
  ntBusy: false,
  expanded: {},
  merge: null,
  tabCtx: null,
  catCtx: null,
  taskCtx: null,
  absorb: null,
  split: null,
  ren: null,
  taskDel: null,
  tplNew: null,
  openTpl: {},
  catMgr: null,

  set: (patch) => set(patch as Partial<State>),

  /**
   * 토스트는 **결과가 화면에 드러나지 않거나 되돌릴 수 없을 때만** 띄운다.
   *
   * 파일 트리 · 탭 · 상태 배지가 즉시 바뀌어 보이는 일(파일 열기 · 업무 전환 · 상태 변경 ·
   * 저장 · 폴더 생성)은 토스트로 중복해 알리지 않는다. 남은 것은 세 부류다:
   * 실패(`fail`), 눈에 보이지 않는 부수효과(클립보드 복사 · Obsidian 대신 탐색기로 폴백),
   * 그리고 되돌리기 어려운 조작(영구 삭제 · 병합 · Vault 교체 · 폴더 실제 이동).
   */
  toast: (title, sub = "", color = TOAST.info, opts = {}) => {
    const id = ++toastSeq;
    // 단추는 감싸서 싣는다 — 누르면 토스트를 **먼저** 닫고, 닫히기 전의 두 번째 누름은 깃발로
    // 거른다. 되돌리기가 두 번 돌면 되돌린 것을 다시 되돌린다.
    let done = false;
    const given = opts.action;
    const action: ToastAction | undefined = given && {
      label: given.label,
      run: () => {
        if (done) return;
        done = true;
        get().dropToast(id);
        given.run();
      },
    };
    // 단추를 누르지 않고 닫혔다 — 미뤄 둔 일을 한다. 단추를 눌렀으면 `done` 이 먼저 섰다.
    const onClose = opts.onClose;
    if (onClose) {
      toastClosers.set(id, () => {
        if (done) return;
        done = true;
        onClose();
      });
    }
    // 단추가 있으면 읽고 누를 시간을 더 준다. 실패도 그렇다 — 사유가 길어 2.8초 안에 다 읽을 수 없고,
    // 예전에는 한 줄로 잘린 채 사라졌다. 이 둘은 눌리고(마우스를 올리면 멈추고 사유가 펼쳐진다) 닫는
    // 것은 `Toasts` 의 카운트다운이다. 나머지는 눌리지 않는 알림이라 여기서 시간을 잰다.
    const interactive = !!action || color === TOAST.danger;
    const ms = interactive ? UNDO_MS : TOAST_MS;
    set((s) => ({
      toasts: [...s.toasts, { id, title, sub, color, ms, interactive, ...(action && { action }) }],
    }));
    if (!interactive) window.setTimeout(() => get().dropToast(id), ms);
  },
  dropToast: (id) => {
    const close = toastClosers.get(id);
    toastClosers.delete(id);
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    close?.();
  },
  fail: (e, title = "작업을 완료하지 못했습니다") => {
    get().toast(title, api.errMessage(e), TOAST.danger);
  },

  // -------------------------------------------------------------------------

  boot: async () => {
    try {
      let settings = mergeSettings(await api.loadSettings());
      if (!settings.vault) {
        settings = { ...settings, vault: await api.defaultVaultRoot() };
      }
      // A brand-new vault gets its folder skeleton and one sample task so the
      // first launch is not an empty screen.
      const fresh = !(await api.pathExists(joinPath(settings.vault, "Tasks")));
      await api.initVault(settings.vault, fresh);
      await api.saveSettings(settings);
      const obsidianOk = await api.obsidianAvailable();
      set({ settings, obsidianOk });
      await migrateLegacyDayLog(settings.vault);
      await get().rescopeToday();
      await get().reloadVault(false);
      await get().reloadTemplates();
      set({ ready: true });
      // 백업에서 되살린 직후라면(`BackupCard` 가 창을 다시 읽었다) 결과를 알린다.
      const restored = typeof sessionStorage === "undefined" ? null : takeRestored(sessionStorage);
      if (restored) get().toast("백업에서 되살렸습니다", restoredNote(restored), restored.linksFailed.length || restored.warnings.length ? TOAST.warn : TOAST.ok);
    } catch (e) {
      set({ ready: true, bootError: api.errMessage(e) });
    }
  },

  patchSettings: (patch) => {
    const settings = { ...get().settings, ...patch };
    set({ settings });
    void api.saveSettings(settings).catch((e) => get().fail(e, "설정을 저장하지 못했습니다"));
  },

  chooseVault: async () => {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({ directory: true, multiple: false, title: "Vault Root 선택" });
    if (typeof picked !== "string") return;
    const vault = picked.replace(/\\/g, "/");
    get().patchSettings({ vault });
    try {
      await api.initVault(vault, false);
      set({ activeFolder: "", uiCache: {}, ui: emptyUi(), files: [], dayLogOpen: null });
      // 기록은 지우지 않는다 — 행마다 Vault 를 들고 있어 새 Vault 의 오늘만 다시 읽으면 된다.
      await get().rescopeToday();
      await get().reloadVault(false);
      await get().reloadTemplates();
      get().toast("Vault를 변경했습니다", vault, TOAST.ok);
    } catch (e) {
      get().fail(e, "Vault를 열지 못했습니다");
    }
  },

  reloadVault: async (keepActive = true) => {
    const { settings, activeFolder } = get();
    try {
      const tasks = await api.scanVault(settings.vault);
      set({ tasks });
      if (keepActive === "list") return;
      // 아무 업무도 고르지 않은 것도 하나의 상태다 — 완료로 창을 닫은 직후가 그렇고,
      // 그때 목록을 새로 읽는다고 엉뚱한 업무가 열려서는 안 된다.
      const stillThere = tasks.some((t) => t.folder === activeFolder);
      if (keepActive && (stillThere || !activeFolder)) return;
      const live = tasks.filter((t) => !isArchived(t, settings.archDays));
      const next = (live[0] ?? tasks[0])?.folder;
      if (next) await get().selectTask(next);
      else set({ activeFolder: "", files: [], ui: emptyUi(), archOpen: "" });
    } catch (e) {
      get().fail(e, "Vault를 읽지 못했습니다");
    }
  },

  // -------------------------------------------------------------------------

  /**
   * 업무를 연다. 기본은 워크스페이스로 넘어가는 것이지만, 보관함에서 상세를 열 때는
   * `keepScreen` 으로 화면을 그대로 둔다 — 보관된 업무는 왼쪽 업무 리스트에 없어서
   * 워크스페이스로 넘기면 아무것도 고르지 않은 것처럼 보인다(`peekArchived`).
   */
  selectTask: async (folder, opts) => {
    const { activeFolder, settings } = get();
    // 이미 열려 있어도 화면은 맞춰 준다 — 보관함 상세에서 [재개] 한 업무가 그 자리에
    // 남아 버리면, 목록에 다시 나타난 업무를 상세 화면에서 보고 있게 된다.
    if (folder === activeFolder) {
      if (!opts?.keepScreen) set({ screen: "workspace", archOpen: "" });
      if (get().pendingFolder) set({ pendingFolder: "" });
      return;
    }

    // 선택 표시는 누른 순간 옮긴다 — 앞 업무의 저장 · 스냅샷을 기다리는 동안 눌렀는지 안 눌렀는지
    // 모르는 틈을 없앤다(`Sidebar` 가 `pendingFolder` 를 먼저 본다).
    set({ pendingFolder: folder });
    if (activeFolder) {
      await get().saveAll();
      await get().persistSnapshot(activeFolder);
    }
    // 기다리는 사이에 다른 업무를 눌렀다 — 그쪽 호출이 연다.
    if (get().pendingFolder !== folder) return;

    // Restore from the in-memory cache first, then from disk.
    let ui = get().uiCache[folder];
    const cached = !!ui;
    if (!ui) {
      ui = emptyUi();
      if (settings.restoreView) {
        try {
          const snap = (await api.loadSnapshot(folder)) as Partial<TaskUi> | null;
          if (snap) ui = { ...ui, ...snap, docs: snap.docs ?? {}, bsView: snap.bsView ?? {} };
        } catch {
          /* a corrupt snapshot must not block opening the task */
        }
        // 스냅샷의 index.md 는 저장 전에 접어 둔 글이다. 그 뒤에 바뀐 frontmatter(상태 ·
        // 제목 · 순서 …) 위에 본문만 다시 얹는다 — 그대로 쓰면 저장하는 순간 옛 값이 된다.
        const idx = ui.docs["index.md"];
        if (idx && idx.text !== idx.saved) {
          try {
            const disk = await api.readTextFile(joinPath(folder, "index.md"));
            ui = { ...ui, docs: { ...ui.docs, "index.md": resynced(idx, disk) } };
          } catch {
            /* 못 읽으면 스냅샷 그대로 연다 */
          }
        }
      }
    }

    // 되살린 맥락 — 탭 · 메모가 있었으면 머리에 "맥락 복원" 이 한 번 보인다. 새로 연 업무(되살릴 것이
    // 없다)에는 띄우지 않는다.
    const tabs = ui.openTabs.length;
    const memo = !!ui.notepad.trim();
    const restored = (cached || settings.restoreView) && (tabs > 0 || memo)
      ? { folder, tabs, memo, n: (get().restored?.n ?? 0) + 1 }
      : null;
    set({
      activeFolder: folder,
      pendingFolder: get().pendingFolder === folder ? "" : get().pendingFolder,
      ui,
      docSave: {},
      restored,
      justArchived: "",
      statusMenuOpen: false,
      ctx: null,
      mk: null,
      fileRen: null,
      ...(opts?.keepScreen ? {} : { screen: "workspace" as Screen, archOpen: "" }),
      snapAt: hhmm(),
    });
    await get().refreshFiles();

    // Nothing restored? Fall back to the task's own note.
    const cur = get().ui;
    if (!cur.openTabs.length) {
      const hasIndex = get().files.some((f) => f.p === "index.md");
      if (hasIndex) await get().openFile("index.md", "text");
      else if (get().files.length) set({ ui: { ...get().ui, sel: get().files[0].p } });
    } else {
      // Re-read any file whose buffer was not carried in the snapshot.
      for (const tab of cur.openTabs) {
        if (!get().ui.docs[tab.path]) await get().openFile(tab.path, tab.mode);
      }
      set({ ui: { ...get().ui, activeTab: cur.activeTab || get().ui.activeTab } });
    }
  },

  /**
   * 업무명 변경. frontmatter 의 `title` 과 디스크 폴더 이름이 함께 바뀌므로, 앱 전역에서
   * 업무의 기본키로 쓰이는 **폴더 경로가 달라진다**. 그래서 단순 재조회로는 부족하고
   * `uiCache` 키까지 옮겨 줘야 열어 둔 탭과 미저장 버퍼가 살아남는다.
   */
  renameTask: async (folder, title) => {
    try {
      await get().saveAll();
      await get().persistSnapshot(folder);
      const updated = await api.renameTask(get().settings.vault, folder, title);
      set({ ren: null });
      // 열린 탭 · 미저장 버퍼 · 오늘의 한일 · 파일 트리를 새 경로로 옮긴다.
      await followFolder(folder, updated.folder, updated.title);
      // frontmatter 의 `title` 도 바뀌었다 — 열린 index.md 가 옛 제목으로 되돌리지 않게.
      await get().resyncIndexDocs([updated.folder]);
      get().noteToday(updated.folder, updated.title);
      // 새 경로를 이미 activeFolder 에 넣었으므로 재조회는 목록만 새로 읽는다(keepActive).
      await get().reloadVault(true);
      await get().reloadTemplates();
    } catch (e) {
      set({ ren: null });
      get().fail(e, "이름을 바꾸지 못했습니다");
    }
  },

  /**
   * 상태를 바꾼다. **완료는 거기서 끝나지 않는다** — 그 자리에서 보관까지 가고 창이 닫힌다.
   *
   * 예전에는 완료로 바꾼 업무가 배지만 초록으로 바뀐 채 목록 맨 위에 남아 있었다.
   * 끝낸 일을 다시 지우는 손이 한 번 더 필요했고, 보관 기준일(`archDays`)이 지나야
   * 조용히 사라졌다 — 그 사이의 목록은 "지금 하는 일"이 아니라 "한 일이 섞인 목록"이다.
   * 완료를 누른 순간이 곧 그 업무를 손에서 놓는 순간이므로, 목록에서 빼고 창도 닫는다.
   * 다시 손대야 할 일이 남았다면 보관함의 [여기서 재개] 가 그대로 있다.
   *
   * **예외는 파일을 하나도 붙이지 않은 업무다** — 그런 업무는 보관하지 않고 오늘의 한일
   * 한 줄로 접는다(`logAndDiscard`).
   */
  setStatus: async (status, opts) => {
    const { settings, activeFolder } = get();
    if (!activeFolder) return;
    const completing = normalizeStatus(status) === "completed";
    // [되돌리기] 가 돌아갈 상태 — 완료 직전의 것이다. 강조는 완료가 지우므로(`vault::set_status`) 함께 든다.
    const was = get().tasks.find((t) => t.folder === activeFolder);
    const before = was?.status ?? "in-progress";
    // 완료는 저장 · 파일 세기 · 보관까지 몇 번의 왕복이다. 메뉴는 곧바로 닫고 배지가 그동안을 보인다
    // (`completing`) — 예전에는 메뉴가 멈춘 채 열려 있었다.
    if (completing) set({ statusMenuOpen: false, completing: activeFolder });
    try {
      await get().saveAll();

      // 가벼운 업무 판정은 `setTaskStatus` **앞**에 온다 — 곧 지울 폴더의 `index.md` 에
      // `completed_at` 을 써 넣을 이유가 없다.
      if (normalizeStatus(status) === "completed") {
        // 업무 보드에서 이 업무에 이어 둔 메모를 업무 폴더로 옮겨 적는다 — 위키 반영이 함께 정리한다. 적었으면
        // 남길 글이 있는 업무라 가벼운 업무로 접지 않는다(아래 `pristine`).
        const boardMemos = await snapshotBoardObjects(settings.vault, was, get().toast);
        // 메모는 `closeTask()` 가 `ui` 를 비우기 전에, 지금 읽어야 한다.
        const memo = get().ui.notepad.trim();
        // `list_task_files` 는 점 파일을 건너뛴다(`.context_snapshot.json` 은 세지 않는다)
        // — 그래서 파일을 안 붙인 업무는 정확히 `index.md` 한 줄이다. 목록을 못 읽었으면
        // 판정을 포기하고 기존 경로로 간다: 되돌릴 수 있는 쪽(보관)이 안전하다.
        const files = await api.listTaskFiles(activeFolder).catch(() => null);
        const pristine = !boardMemos && !!files && files.length === 1 && files[0].p === "index.md";
        // 메모까지 조건에 넣는 이유는 남길 글이 있어야 지우는 것이 무손실이기 때문이다.
        // 아무것도 쓰지 않은 빈 업무는 예전처럼 보관해 둔다.
        if (pristine && memo) {
          await get().logAndDiscard(activeFolder, memo, opts?.work);
          return;
        }
      }

      const updated = await api.setTaskStatus(settings.vault, activeFolder, status);
      set((s) => ({
        tasks: s.tasks.map((t) => (t.folder === activeFolder ? updated : t)),
        statusMenuOpen: false,
        snapAt: hhmm(),
      }));
      if (opts?.work) {
        // 보관이 폴더 경로를 바꾸기 전에 끝낸다. 못 적어도 완료는 이어 간다 — 알림이 뜨고, 나중에 다시 정하면 된다.
        const row = await get().registerToday(activeFolder, updated.title);
        if (row) await useWorklog.getState().setWork(row.id, opts.work);
      } else if (opts?.log !== false) get().noteToday(activeFolder, updated.title);
      // 보류 · 진행은 창을 그대로 둔다 — 열린 index.md 가 방금 쓴 상태를 되돌리지 않게 맞춘다.
      // 완료는 보관까지 가고 거기서 맞춘다(`archiveNow`).
      if (normalizeStatus(status) !== "completed") await get().resyncIndexDocs([activeFolder]);
      await get().persistSnapshot(activeFolder);
      if (normalizeStatus(status) === "completed") {
        // 완료한 업무를 위키에 반영한다 — 뒤에서 돈다(창 닫기 · 목록 갱신을 기다리게 하지 않는다).
        // **[되돌리기] 가 닫힌 뒤에** 시작한다 — 되돌릴 업무를 반영해 두면 위키에 소스 페이지만 남는다.
        // 그때도 보관된 채인지 다시 본다. [지금 보관함으로] 처럼 완료 없이 보관한 것은 여기를 지나지
        // 않으므로 자동 반영하지 않고, 위키 화면의 "반영 대기" 에 뜬다.
        await get().archiveNow(activeFolder, {
          close: true,
          undoTo: before,
          undoHighlight: !!was?.highlight,
          onKept: (archived) => {
            // 그사이 보관함에서 재개했으면 넣지 않는다.
            const now = get().tasks.find((t) => t.id === archived.id);
            if (now && !isArchived(now, get().settings.archDays)) return;
            if (get().settings.wikiAuto && routeRun(useAi.getState(), "wiki.ingest")) {
              useWiki.getState().enqueue(archived.id, archived.title);
            }
          },
        });
        return;
      }
      // 바뀐 상태는 헤더의 상태 배지에 즉시 나타난다.
      await get().reloadTemplates();
    } catch (e) {
      get().fail(e, "상태를 바꾸지 못했습니다");
    } finally {
      if (completing && get().completing === activeFolder) set({ completing: "" });
    }
  },

  askComplete: async () => {
    const folder = get().activeFolder;
    const task = get().tasks.find((t) => t.folder === folder);
    set({ statusMenuOpen: false });
    if (!task) return;
    if (normalizeStatus(task.status) === "completed") return get().setStatus("completed");
    // 기본값은 카테고리를 읽은 뒤에야 고를 수 있다. 못 읽어도 완료는 된다.
    await useWorklog.getState().load();
    // 읽는 사이 다른 업무로 넘어갔으면 묻지 않는다 — 넘어간 업무를 완료하게 된다.
    if (get().activeFolder !== folder) return;
    const prev = todayWork(get().dayLog, folder);
    set({
      completeAsk: {
        folder,
        title: task.title,
        initial: prev
          ? draftOf(prev)
          : { categoryId: mappedCategory(task.category, useWorklog.getState().categories)?.id ?? null, minutes: null },
        prev,
      },
    });
  },

  setStatusOf: async (folder, status, opts) => {
    if (normalizeStatus(status) === "completed") return;
    if (folder === get().activeFolder) return get().setStatus(status, opts);
    const { settings } = get();
    try {
      const updated = await api.setTaskStatus(settings.vault, folder, status);
      set((s) => ({ tasks: s.tasks.map((t) => (t.folder === folder ? updated : t)) }));
      if (opts?.log !== false) get().noteToday(folder, updated.title);
      // 전에 열어 둔 적이 있으면 그 업무의 index.md 버퍼도 방금 쓴 상태로 맞춘다(`setStatus` 와 같다).
      await get().resyncIndexDocs([folder]);
    } catch (e) {
      get().fail(e, "상태를 바꾸지 못했습니다");
    }
  },

  undoComplete: async (folder, status, highlight) => {
    const { settings } = get();
    try {
      // 보관을 먼저 푼다('move' 면 폴더가 Tasks/ 로 돌아온다) — 재개(`restoreTask`)와 달리 Run Log 에
      // 줄을 남기지 않는다. 한 일이 아니라 누른 것을 되돌린 것이다. 그다음 완료 전 상태로 돌린다
      // (`completed_at` 도 지운다).
      const back = await api.setTaskArchived(settings.vault, folder, false, settings.archMode, false);
      let updated = await api.setTaskStatus(settings.vault, back.folder, status);
      // 완료가 지운 강조도 되살린다(진행 중으로 돌아갈 때만 켤 수 있다). 되돌리기 자체는 이미 끝났으니
      // 이 한 줄이 실패해도 물리지 않는다 — 강조가 빠진 채 보이고, 우클릭으로 다시 켜면 된다.
      if (highlight && normalizeStatus(status) === "in-progress") {
        updated = await api.setTaskHighlight(settings.vault, updated.folder, true).catch(() => updated);
      }
      await get().relocateToday(folder, updated.folder, updated.title);
      // 행이 보관함 도크에서 목록으로 날아 돌아온다(`Sidebar`).
      set((s) => ({
        fly: { folder: updated.folder, dir: "in" },
        justArchived: "",
        tasks: s.tasks.map((t) => (t.folder === folder ? updated : t)),
      }));
      await get().resyncIndexDocs([updated.folder]);
      await get().reloadVault("list");
      await get().selectTask(updated.folder);
      window.setTimeout(() => {
        if (get().fly?.folder === updated.folder) set({ fly: null });
      }, 900);
    } catch (e) {
      get().fail(e, "되돌리지 못했습니다");
    }
  },

  archiveNow: async (folder, opts) => {
    const { settings, tasks, activeFolder } = get();
    // 고른 업무가 없을 때 메뉴에서 들어오면 빈 경로가 온다 — 백엔드에 물어볼 것이 없다.
    if (!folder) return null;
    const target = tasks.find((t) => t.folder === folder);
    // 보관된 업무는 업무 리스트에 없다. 그 창을 열어 둔 채로 두면 목록에서 아무것도
    // 선택되지 않은 화면에 남의 작업공간이 떠 있는 셈이라, 지금 열려 있던 업무를
    // 보관했으면 창까지 닫는다.
    const close = opts?.close ?? folder === activeFolder;
    try {
      // [지금 보관함으로] — 완료 없이 보관해도 보드는 그 카드와 선을 걷는다. 이은 메모를 먼저 옮겨 둔다(위키의
      // "반영 대기" 에서 나중에 반영된다). 완료에서 왔으면 `setStatus` 가 이미 했다.
      if (!opts?.undoTo) await snapshotBoardObjects(settings.vault, target, get().toast);
      if (folder === activeFolder) {
        // 'move' 방식은 디스크에서 폴더를 옮긴다 — 미저장 버퍼와 스냅샷은 그 전에
        // 내려놓아야 옛 경로에 쓰이지 않는다.
        await get().saveAll();
        await get().persistSnapshot(folder);
      }
      const updated = await api.setTaskArchived(
        settings.vault,
        folder,
        true,
        settings.archMode,
        false,
      );
      // 'move' 는 폴더 경로를 바꾼다 — 오늘의 한일과 열어 둔 탭 캐시도 함께 옮긴다.
      await get().relocateToday(folder, updated.folder, updated.title);
      get().noteToday(updated.folder, updated.title);
      // 행이 목록에서 빠지는 순간 보관함 도크로 날아간다(`Sidebar`) — 어디로 갔는지가 보인다.
      if (close) set({ fly: { folder, dir: "out" }, justArchived: updated.folder });
      set((s) => {
        const { [folder]: moved, ...rest } = s.uiCache;
        return {
          tasks: s.tasks.map((t) => (t.folder === folder ? updated : t)),
          uiCache: moved && updated.folder !== folder ? { ...rest, [updated.folder]: moved } : s.uiCache,
          statusMenuOpen: false,
        };
      });
      // 완료에서 왔으면 6초 [되돌리기] — 완료는 목록에서 빼고 창까지 닫는 큰 동작인데, 잘못 누른 것을
      // 되돌리는 길이 보관함 → 재개(Run Log 에 줄이 남는다)뿐이었다.
      const undoTo = opts?.undoTo;
      const onKept = opts?.onKept;
      const extra = {
        ...(undoTo && {
          action: {
            label: "되돌리기",
            run: () => void get().undoComplete(updated.folder, undoTo, opts?.undoHighlight),
          },
        }),
        ...(onKept && { onClose: () => onKept(updated) }),
      };
      // 'move' 는 디스크에서 폴더를 실제로 옮긴다 — 어디로 갔는지는 화면에 나오지 않는다.
      if (settings.archMode === "move") {
        get().toast("Archive 폴더로 이동", target?.title ?? "", TOAST.muted, extra);
      } else if (close) {
        // 창이 닫히는 것은 보이지만, 그 업무가 어디로 갔는지는 화면에 남지 않는다.
        get().toast(
          "보관함으로 옮겼습니다",
          `${target?.title ?? ""} · 보관함에서 다시 열 수 있습니다`,
          TOAST.muted,
          extra,
        );
      } else onKept?.(updated);
      window.setTimeout(() => {
        if (get().fly?.folder === folder) set({ fly: null });
      }, 900);
      if (close) get().closeTask();
      // 보관 표시도 index.md 에 쓰인다. 캐시에 남은 버퍼가 보관함에서 다시 열었을 때 그것을
      // 되돌리지 않게 맞춘다.
      await get().resyncIndexDocs([updated.folder]);
      // 목록만 새로 읽는다. 창을 닫았을 때 `reloadVault(false)` 를 쓰면 살아 있는 업무
      // 하나를 자동으로 골라 열어 버려, 방금 닫은 자리에 엉뚱한 업무가 나타난다.
      await get().reloadVault(close);
      return updated;
    } catch (e) {
      get().fail(e, "보관하지 못했습니다");
      return null;
    }
  },

  restoreTask: async (folder) => {
    const { settings } = get();
    try {
      const updated = await api.setTaskArchived(
        settings.vault,
        folder,
        false,
        settings.archMode,
        true,
      );
      set((s) => ({ tasks: s.tasks.map((t) => (t.folder === folder ? updated : t)) }));
      // 재개는 index.md 의 상태와 보관 표시를 고친다 — 보관함 상세에서 열어 둔 버퍼가 다음
      // 업무 전환의 `saveAll` 로 그것을 되돌리기 전에 맞춘다.
      await get().resyncIndexDocs([updated.folder]);
      set({ archQuery: "", query: "" });
      await get().relocateToday(folder, updated.folder, updated.title);
      get().noteToday(updated.folder, updated.title);
      // 곧 재개한 업무를 연다 — 목록 첫 업무를 먼저 열면 그 묶음까지 펼쳐진다.
      await get().reloadVault("list");
      await get().selectTask(updated.folder);
      await get().reloadTemplates();
    } catch (e) {
      get().fail(e, "재개하지 못했습니다");
    }
  },

  askDeleteTask: async (folder) => {
    const task = get().tasks.find((t) => t.folder === folder);
    // 보관된 업무는 지우지 않는다 — 'move' 방식이면 `Archive/` 에 있어 백엔드가 받지 않고,
    // 메뉴도 살아 있는 업무에서만 이 항목을 연다.
    if (!task || isArchived(task, get().settings.archDays)) return;
    // 대화상자는 곧바로 연다 — 예전에는 파일을 다 셀 때까지 메뉴를 누른 뒤 아무 일도 없었다.
    set({
      statusMenuOpen: false,
      ren: null,
      taskDel: { folder, title: task.title, files: null, dirs: null, confirm: "", busy: false, error: "" },
    });
    // 무엇이 함께 사라지는지 보여 주려고 센다. 못 읽어도 대화상자는 그대로다 — 수는 덤이다.
    const list = await api.listTaskFiles(folder).catch(() => null);
    if (!list) return;
    set((s) =>
      s.taskDel?.folder === folder
        ? {
            taskDel: {
              ...s.taskDel,
              files: list.filter((f) => !f.dir).length,
              dirs: list.filter((f) => f.dir).length,
            },
          }
        : {},
    );
  },

  /**
   * 업무를 통째로 지운다. 휴지통을 거치지 않으며 되돌릴 수 없다.
   *
   * **오늘의 한일은 건드리지 않는다.** 그 업무로 올라가 있던 줄은 취소선으로 남는다 — 그날
   * 그 일을 한 것은 사실이고, 줄을 치우고 싶으면 도크의 ✕ 가 있다. 파일을 안 붙인 업무를
   * 완료할 때(`logAndDiscard`)와 다른 까닭은, 저쪽은 그 일을 한 줄로 **접는** 것이고 이쪽은
   * 업무를 **버리는** 것이라 대신 남길 줄이 없기 때문이다.
   */
  deleteTask: async () => {
    const { taskDel, settings } = get();
    if (!taskDel || taskDel.busy || taskDel.confirm.trim() !== taskDel.title.trim()) return;
    const { folder, title } = taskDel;
    const relFolder = get().tasks.find((t) => t.folder === folder)?.relFolder ?? basename(folder);
    set({ taskDel: { ...taskDel, busy: true, error: "" } });
    try {
      // 곧 지울 파일이지만 내려쓴다. 줄 서 있던 저장이 지운 **뒤에** 도착하면
      // `write_text_file` 이 부모 폴더까지 만들며 써서 업무 폴더를 되살린다. 지우기가 막혀
      // 업무가 남는 경우에도 쓰던 글은 남아 있어야 한다.
      if (get().activeFolder === folder) await get().saveAll();
      await api.deleteTask(settings.vault, folder);
      // 창을 닫고 그 업무의 화면 상태를 버린다 — 다시 열 업무가 없다. 다른 업무를 자동으로
      // 열지 않는 것은 보관과 같은 이유다(`reloadVault(true)`).
      if (get().activeFolder === folder) get().closeTask();
      set((s) => {
        const { [folder]: _deleted, ...rest } = s.uiCache;
        return { uiCache: rest, taskDel: null };
      });
      get().toast("업무를 완전히 삭제했습니다", `${title} · ${relFolder}`, TOAST.danger);
      await get().reloadVault(true);
      // 템플릿 화면의 회차 기록은 그 템플릿으로 만든 업무들의 Run Log 에서 읽는다.
      await get().reloadTemplates();
    } catch (e) {
      // 대개 다른 프로그램이 파일을 쥐고 있어서다. 대화상자를 열어 둔 채 사유를 붙여 두면
      // 그 파일을 닫고 그 자리에서 다시 누를 수 있다 — 편입과 같다.
      const error = api.errMessage(e);
      // 사유는 대화상자에 붙는다 — 토스트까지 띄우면 같은 실패를 두 번 알린다.
      set((s) => ({ taskDel: s.taskDel ? { ...s.taskDel, busy: false, error } : null }));
    }
  },

  /**
   * 카테고리 지정. 백엔드가 `updated` 를 건드리지 않고 `category` 줄만 고친다 — 정리는
   * 작업이 아니라서 오늘의 한일에도 올리지 않는다. 바뀐 칩이 곧 결과라 성공은 알리지 않는다.
   */
  setCategory: async (folders, category) => {
    try {
      const res = await writeCategory(folders, category);
      if (res.failed.length) {
        // 파일이 잠겨 있으면(OneDrive · 백신) 그 업무만 빠진다 — 화면에서는 티가 나지 않는다.
        const [first] = res.failed;
        get().toast(
          res.failed.length > 1
            ? `${res.failed.length}건에 카테고리를 지정하지 못했습니다`
            : "카테고리를 지정하지 못했습니다",
          `${first.title} · ${first.reason}`,
          TOAST.warn,
        );
        return false;
      }
      return true;
    } catch (e) {
      get().fail(e, "카테고리를 지정하지 못했습니다");
      return false;
    }
  },

  /**
   * 끌어 놓은 카테고리 바꾸기. 칩으로 고를 때(`setCategory`)와 달리 성공도 알린다 — 업무가 손
   * 밑에서 다른 묶음(접혀 있을 수도 있다)으로 옮겨 가 결과가 눈앞에서 사라지고, 손을 놓는 순간
   * 바뀌어 잘못 놓은 것을 되돌릴 길이 있어야 한다.
   *
   * 지정 · 되돌리기 모두 `setCategory` 를 거친다(정규화 · 철자 맞춤 · 버퍼 보호). 그래서 되돌린
   * 철자는 그때 가장 많이 쓴 것으로 맞춰지고, 손으로 접힌 30자 넘는 셋째 단계는 되돌리지 못할
   * 수 있다. 되돌리기는 그 업무가 아직 있고 값이 놓은 그대로일 때만 한다 — 그사이 칩 · 관리
   * 대화상자 · Obsidian 에서 고친 값을 옛것으로 덮지 않게. 접힌 묶음에 놓아도 펼치지 않는다.
   */
  dropOnCategory: async (folder, path) => {
    const before = get().tasks.find((t) => t.folder === folder);
    if (!before) return;
    if (!(await get().setCategory([folder], path || null))) return;
    // 알리는 값은 놓은 머리의 철자가 아니라 실제로 쓴 값이다.
    const after = get().tasks.find((t) => t.folder === folder)?.category ?? null;
    const undo = () => {
      const now = get().tasks.find((t) => t.folder === folder);
      if (!now || keyOf(now.category) !== keyOf(after)) {
        get().toast("그사이 바뀌어 되돌리지 않았습니다", before.title, TOAST.muted);
        return;
      }
      void get().setCategory([folder], before.category);
    };
    get().toast(
      after ? "카테고리를 바꿨습니다" : "카테고리를 해제했습니다",
      `${before.title} · ‘${label(before.category)}’ → ‘${label(after)}’`,
      TOAST.ok,
      { action: { label: "되돌리기", run: undo } },
    );
  },

  openCatMgr: (node = "", scope = "live") =>
    set({
      catMgr: {
        node,
        scope,
        query: "",
        sel: [],
        last: null,
        target: "",
        targetNone: false,
        busy: false,
        edit: null,
        failed: [],
        retry: null,
      },
    }),
  setCatNode: (node) =>
    patchCatMgr((m) => (m.node === node ? {} : { node, sel: [], last: null, edit: null })),
  setCatScope: (scope) => patchCatMgr((m) => (m.scope === scope ? {} : { scope, sel: [], last: null })),
  setCatQuery: (query) => patchCatMgr({ query }),
  toggleCatSel: (folder, shift, visible) =>
    patchCatMgr((m) => {
      const a = shift && m.last !== null ? visible.indexOf(m.last) : -1;
      const b = visible.indexOf(folder);
      if (a < 0 || b < 0) {
        const sel = m.sel.includes(folder) ? m.sel.filter((f) => f !== folder) : [...m.sel, folder];
        return { sel, last: folder };
      }
      // 기준 줄이 누른 뒤의 상태로 범위를 맞춘다 — 켜 둔 줄에서 시작하면 켜고, 끈 줄이면 끈다.
      const range = visible.slice(Math.min(a, b), Math.max(a, b) + 1);
      const rest = m.sel.filter((f) => !range.includes(f));
      return { sel: m.sel.includes(m.last!) ? [...rest, ...range] : rest, last: folder };
    }),
  toggleCatAll: (visible) =>
    patchCatMgr((m) => {
      const rest = m.sel.filter((f) => !visible.includes(f));
      return { sel: visible.every((f) => m.sel.includes(f)) ? rest : [...rest, ...visible] };
    }),
  setCatTarget: (target, targetNone) => patchCatMgr({ target, targetNone }),
  setCatEdit: (edit) => patchCatMgr({ edit }),

  applyCatMgr: async () => {
    const m = get().catMgr;
    if (!m || m.busy || !m.sel.length || (!m.targetNone && !m.target.trim())) return;
    await assignCategory(m.sel, m.targetNone ? null : m.target);
  },

  moveCategoryNode: (from, to, allowMerge, only) =>
    changeCategoryNode(from, { kind: "move", to, allowMerge }, only),

  clearCategoryNode: async (from, mode, only) => {
    if (mode === "none") return changeCategoryNode(from, { kind: "none" }, only);
    // 상위의 표시 철자로 올린다 — 키(소문자)를 그대로 넘기면 옮긴 업무만 소문자 철자가 된다.
    const up = parentOf(from);
    const to = up && (knownCategories(get().tasks).find((n) => n.key === up)?.path ?? up);
    // 다시 시도는 이미 확정한 이동이고, `confirmMerge` 는 백엔드가 찾은 합치기를 보고 다시 누른 것이다.
    const allowMerge = !!only || !!get().catMgr?.edit?.confirmMerge;
    return changeCategoryNode(from, { kind: "parent", to, allowMerge }, only);
  },

  retryCatMgr: async () => {
    const m = get().catMgr;
    if (!m?.retry || m.busy) return;
    const only = m.failed.map((f) => f.folder);
    if (m.retry.kind === "assign") return assignCategory(m.retry.folders, m.retry.category);
    if (m.retry.kind === "clear") return get().clearCategoryNode(m.retry.from, m.retry.mode, only);
    // 이미 확정한 이동이다 — 먼저 옮긴 업무가 목적지에 있어 합치기로 보인다.
    return get().moveCategoryNode(m.retry.from, m.retry.to, true, only);
  },

  /**
   * 보관된 업무를 연다. **화면은 보관함에 머문다.**
   *
   * 예전에는 워크스페이스로 넘겼는데, 보관된 업무는 왼쪽 업무 리스트에 없으므로 넘어간
   * 화면에서는 아무것도 선택되지 않은 것처럼 보였다. 게다가 목록으로 돌아와 같은 항목을
   * 다시 눌러도 이미 활성 업무라 아무 일도 일어나지 않았다 — 한 번 열면 다시 열 수 없는
   * 항목이 되는 셈이다. 이제 보관함 화면이 `archOpen` 을 보고 목록 대신 상세를 그리고,
   * 상세 위쪽의 [보관함 목록] 버튼이 돌아가는 길이 된다.
   *
   * 보관 상태 자체는 상세 상단 바가 상시 표시하므로 여는 순간을 토스트로 알리지 않는다.
   */
  peekArchived: async (folder) => {
    set({ screen: "archive", archOpen: folder, ctx: null, statusMenuOpen: false });
    await get().selectTask(folder, { keepScreen: true });
  },

  /** 상세에서 보관함 목록으로. 연 업무는 그대로 두므로 다시 누르면 즉시 열린다. */
  closeArchived: () => set({ archOpen: "", ctx: null, statusMenuOpen: false }),

  /**
   * 지금 열려 있는 업무 창을 닫는다 — 아무 업무도 고르지 않은 상태로 되돌린다.
   *
   * `uiCache` 는 비우지 않는다. 열어 둔 탭 · 미저장 버퍼가 그대로 남아 있어야
   * 보관함에서 그 업무를 다시 열었을 때 있던 자리에서 이어진다.
   */
  closeTask: () =>
    set({
      activeFolder: "",
      ui: emptyUi(),
      files: [],
      archOpen: "",
      ctx: null,
      mk: null,
      statusMenuOpen: false,
    }),

  openTaskInObsidian: async (folder) => {
    const { settings } = get();
    if (!folder) return;
    try {
      reportObsidianOpen(await api.openInObsidian(settings.vault, joinPath(folder, "index.md")));
    } catch (e) {
      get().fail(e, "Obsidian에서 열지 못했습니다");
    }
  },

  // 화면을 직접 고르면 보관함은 언제나 목록에서 다시 시작한다.
  setScreen: (s) =>
    set({ screen: s, ctx: null, catCtx: null, taskCtx: null, statusMenuOpen: false, archOpen: "" }),

  openBoard: () => {
    const { screen } = get();
    if (screen !== "board") set({ boardBack: screen });
    get().setScreen("board");
  },

  setUi: (patch) => {
    const ui = { ...get().ui, ...patch };
    const folder = get().activeFolder;
    set({ ui, uiCache: { ...get().uiCache, [folder]: ui } });
  },

  toggleNote: () => {
    if (!get().activeFolder) return;
    get().setUi({ noteOpen: !get().ui.noteOpen });
    void get().persistSnapshot();
  },

  // -------------------------------------------------------------------------

  refreshFiles: async (opts) => {
    const folder = get().activeFolder;
    if (!folder) return set({ files: [], filesFor: null });
    try {
      const files = await api.listTaskFiles(folder);
      // 읽는 사이 다른 업무로 옮겼으면 버린다 — 앞 업무의 목록이 지금 업무의 것처럼 보이면 안 된다.
      if (get().activeFolder === folder) set({ files, filesFor: folder });
    } catch (e) {
      if (get().activeFolder === folder) set({ filesFor: folder });
      if (opts?.quiet) warnReload("파일 목록", e);
      else get().fail(e, "파일 목록을 읽지 못했습니다");
    }
  },

  openFile: async (path, mode) => {
    const { activeFolder } = get();
    if (!activeFolder) return;
    const key = `${mode}|${path}`;
    try {
      // 뷰어는 저장된 내용을 보여 준다 — HTML 뷰어는 디스크의 파일을 그대로 읽는다.
      // 편집 중이던 버퍼가 있으면 `setTabMode` 와 같은 규칙으로 먼저 저장한다.
      const buf = get().ui.docs[path];
      if (mode !== "text" && buf && buf.text !== buf.saved) await get().saveDoc(path);
      const ui = get().ui;
      let docs = ui.docs;
      if (!docs[path]) {
        const text = await api.readTextFile(joinPath(activeFolder, path));
        docs = { ...docs, [path]: { text, saved: text } };
      }
      // 한 파일은 한 탭이다. 이미 다른 모드로 열려 있으면 그 탭의 모드를 갈아 끼운다 —
      // 뷰어와 편집기를 오갈 때 같은 파일의 탭이 둘로 늘어나는 것이 혼란의 원인이었다.
      // 자리를 그대로 두는 것이 중요하다: 탭 순서가 바뀌면 옮겨 간 것처럼 보인다.
      const exists = ui.openTabs.some((t) => `${t.mode}|${t.path}` === key);
      const same = exists ? -1 : ui.openTabs.findIndex((t) => t.path === path);
      const openTabs = exists
        ? ui.openTabs
        : same >= 0
          ? ui.openTabs.map((t, i) => (i === same ? { path, mode } : t))
          : [...ui.openTabs, { path, mode }];
      get().setUi({ docs, openTabs, activeTab: key, sel: path });
      set({ ctx: null });
    } catch (e) {
      get().fail(e, "파일을 열지 못했습니다");
    }
  },

  defaultOpen: async (path, bin) => {
    if (bin) return get().openWith(path);
    const { settings } = get();
    const viewer = viewerFor(path);
    // .md 만 사용자 설정을 탄다 — 나머지 뷰어는 그 설정이 만들어질 때 없던 것이고,
    // 확장자마다 기본값을 하나씩 늘리는 것보다 뷰어 우선이 예측 가능하다.
    if (viewer === "md") return get().openFile(path, settings.mdDefault === "text" ? "text" : "md");
    return get().openFile(path, viewer ?? "text");
  },

  /**
   * 뷰어 ↔ 편집기 전환. 탭을 새로 만들지 않고 **열려 있는 탭의 모드만 바꾼다**.
   * `docs` 가 모드가 아니라 경로로 키잉돼 있어(openFile) 버퍼는 그대로 쓰면 된다.
   *
   * 편집기에서 나갈 때는 먼저 저장하고, 저장이 끝나지 않았으면 전환하지 않는다 —
   * 뷰어는 디스크가 아니라 버퍼를 그리므로 화면은 같겠지만, 저장 실패를 눈치채지
   * 못한 채 읽기 전용 화면으로 넘어가는 편이 더 나쁘다.
   */
  setTabMode: async (path, from, to) => {
    if (from === to) return;
    if (from === "text") {
      await get().saveDoc(path);
      const doc = get().ui.docs[path];
      if (doc && doc.text !== doc.saved) return;
    }
    const ui = get().ui;
    const fromKey = `${from}|${path}`;
    const toKey = `${to}|${path}`;
    const exists = ui.openTabs.some((t) => `${t.mode}|${t.path}` === toKey);
    const openTabs = exists
      ? ui.openTabs.filter((t) => `${t.mode}|${t.path}` !== fromKey)
      : ui.openTabs.map((t) => (`${t.mode}|${t.path}` === fromKey ? { path, mode: to } : t));
    get().setUi({ openTabs, activeTab: toKey, sel: path });
  },

  closeTab: (key) => {
    const ui = get().ui;
    get().setUi(keepTabs(ui.openTabs, ui.activeTab, (t) => tabKey(t) !== key));
    set({ tabCtx: null });
  },

  /**
   * 여러 탭을 한꺼번에 닫는다(탭 우클릭 메뉴).
   *
   * **먼저 내려쓴다.** 탭을 닫아도 버퍼는 `docs` 에 남아 있어 글이 사라지지는 않지만,
   * 닫힌 뒤에는 어느 탭이 미저장이었는지 화면에 표시할 자리가 없다. 한 번에 여러 개를
   * 닫는 길에서는 그 표시를 잃는 쪽이 위험해서, 자동 저장이 하던 일을 여기서 앞당긴다.
   */
  closeAllTabs: async () => {
    await get().saveAll();
    const ui = get().ui;
    get().setUi(keepTabs(ui.openTabs, ui.activeTab, () => false));
    set({ tabCtx: null });
  },

  closeOtherTabs: async (key) => {
    await get().saveAll();
    const ui = get().ui;
    get().setUi(keepTabs(ui.openTabs, ui.activeTab, (t) => tabKey(t) === key));
    set({ tabCtx: null });
  },

  editDoc: (path, text) => {
    const ui = get().ui;
    const prev = ui.docs[path] ?? { text: "", saved: "" };
    get().setUi({ docs: { ...ui.docs, [path]: { ...prev, text } } });
    // Debounced write-through; Ctrl+S and task switches flush immediately.
    scheduleSave(path, () => void get().saveDoc(path));
  },

  /**
   * 마크다운 뷰어에서 체크박스를 눌렀다. 문서의 그 줄 하나만 고쳐 쓴다.
   *
   * 900ms 자동 저장을 기다리지 않고 곧바로 내려쓴다 — 글자를 치는 것과 달리 체크는
   * **한 번의 완결된 동작**이고, 눌러 놓고 창을 닫았을 때 사라지면 안 된다.
   */
  toggleTask: async (path, line) => {
    const doc = get().ui.docs[path];
    if (!doc) return;
    const next = toggleTaskLine(doc.text, line);
    if (next === null || next === doc.text) return;
    get().editDoc(path, next);
    await get().saveDoc(path);
  },

  saveImage: async (path, img) => {
    const folder = get().activeFolder;
    if (!folder) return null;
    try {
      const bytes = new Uint8Array(await img.file.arrayBuffer());
      const rel = await api.savePastedImage(folder, path, img.ext, bytes);
      // 탐색기에 새 파일이 바로 보여야 "어디에 저장됐지?" 를 묻지 않는다.
      await get().refreshFiles();
      return imageMarkdown(relativeFromNote(path, rel));
    } catch (e) {
      get().fail(e, "이미지를 저장하지 못했습니다");
      return null;
    }
  },

  appendImage: async (path, img) => {
    const md = await get().saveImage(path, img);
    if (!md) return false;
    const doc = get().ui.docs[path];
    if (!doc) return false;
    const end = doc.text.length;
    get().editDoc(path, insertOwnLine(doc.text, end, end, md).text);
    await get().saveDoc(path);
    get().toast("이미지를 붙여넣었습니다", "문서 끝에 추가했습니다", TOAST.ok);
    return true;
  },

  setImageWidth: async (path, line, idx, width) => {
    const doc = get().ui.docs[path];
    if (!doc) return;
    const next = setImageWidth(doc.text, line, idx, width);
    if (next === null || next === doc.text) return;
    // 체크박스와 같다 — 한 번의 완결된 동작이라 자동 저장을 기다리지 않는다.
    get().editDoc(path, next);
    await get().saveDoc(path);
  },

  replaceTable: async (path, start, end, expect, md) => {
    const doc = get().ui.docs[path];
    if (!doc) return false;
    const next = replaceTableLines(doc.text, start, end, expect, md);
    if (next === null) return false;
    // 체크박스 · 이미지 크기와 같다 — 표 고치기는 한 번의 완결된 동작이라 자동 저장을 기다리지 않는다.
    if (next !== doc.text) {
      get().editDoc(path, next);
      await get().saveDoc(path);
    }
    return true;
  },

  saveDoc: async (path) => {
    // 같은 경로의 앞 저장 뒤에 줄을 선다. 버퍼는 차례가 왔을 때 읽는다 — 그사이 친 글자까지 간다.
    // 차례는 파일을 쓰고 `saved` 를 맞춘 순간 넘긴다. index.md 의 목록 다시 읽기까지 기다리면 그
    // 사이의 저장(대개 고칠 것이 없다)이 괜히 붙들린다. `saving` 은 그것까지 센다.
    const prev = saveQueue.get(path);
    let pass!: () => void;
    const turn = new Promise<void>((r) => (pass = r));
    saveQueue.set(path, turn);
    saving++;
    try {
      if (prev) await prev;
      // 백엔드가 메타데이터를 고치는 중이면 끝나기를 기다린다. 버퍼는 그 **뒤의** 것을 쓴다.
      if (path === "index.md") while (metaWrite) await metaWrite;
      const { activeFolder, ui } = get();
      const doc = ui.docs[path];
      if (!activeFolder || !doc || doc.text === doc.saved) return;
      const mark = (patch: Partial<DocSave>) => {
        // 쓰는 사이에 다른 업무로 넘어갔으면 그 업무의 표시를 건드리지 않는다.
        if (get().activeFolder !== activeFolder) return;
        const was = get().docSave[path] ?? { state: "saved" as const, at: "", n: 0 };
        set({ docSave: { ...get().docSave, [path]: { ...was, error: undefined, ...patch } } });
      };
      mark({ state: "saving" });
      try {
        await api.writeTextFile(joinPath(activeFolder, path), doc.text);
        const cur = get().ui;
        const now = cur.docs[path];
        get().setUi({ docs: { ...cur.docs, [path]: { text: now.text, saved: doc.text } } });
        pass();
        set({ snapAt: hhmm() });
        mark({ state: "saved", at: hhmm(), n: (get().docSave[path]?.n ?? 0) + 1 });
        // 파일이 실제로 쓰였다 — 오늘의 한일에서 가장 흔한 입구다.
        get().noteToday(activeFolder);
        // index.md carries the frontmatter, so its metadata may have changed.
        if (path === "index.md") {
          const gen = metaGen;
          const tasks = await api.scanVault(get().settings.vault);
          // 읽는 사이에 메타데이터 쓰기가 끝났거나 아직 돌면 이 목록이 그보다 낡았을 수 있다 —
          // 그쪽이 반영한 `tasks` 를 둔다.
          if (gen === metaGen && !metaWrite) set({ tasks });
        }
      } catch (e) {
        mark({ state: "failed", error: api.errMessage(e) });
        // 열린 탭이면 그 탭과 상태 막대가 실패를 계속 보인다([다시 시도]) — 토스트는 탭이 없는
        // 버퍼(닫은 탭 · 캔버스 밖)일 때만 띄운다.
        if (!get().ui.openTabs.some((t) => t.path === path)) get().fail(e, "저장하지 못했습니다");
      }
    } finally {
      pass();
      saving--;
      if (saveQueue.get(path) === turn) saveQueue.delete(path);
    }
  },

  saveAll: async () => {
    clearSaveTimers();
    const paths = Object.keys(get().ui.docs);
    for (const p of paths) await get().saveDoc(p);
    await boardFlush?.().catch(() => {});
  },

  persistSnapshot: async (folder) => {
    const target = folder ?? get().activeFolder;
    if (!target || !get().settings.autoSnap) return;
    const ui = get().uiCache[target] ?? (target === get().activeFolder ? get().ui : null);
    if (!ui) return;
    // Only unsaved buffers are worth carrying; saved text is on disk already.
    const docs: Record<string, Doc> = {};
    for (const [p, d] of Object.entries(ui.docs)) {
      if (d.text !== d.saved) docs[p] = d;
    }
    try {
      await api.saveSnapshot(target, { ...ui, docs });
    } catch {
      /* snapshots are best-effort; never surface as a blocking error */
    }
  },

  resyncIndexDocs: async (folders) => {
    for (const folder of new Set(folders)) {
      try {
        if (folder === get().activeFolder) {
          if (!get().ui.docs["index.md"]) continue;
          // 걸려 있던 자동 저장은 맞춘 뒤로 미룬다 — 읽는 사이에 터지면 낡은 버퍼를 쓴다.
          clearSaveTimers();
          try {
            const disk = await api.readTextFile(joinPath(folder, "index.md"));
            // 읽는 사이에 친 글자도 살린다 — 버퍼는 읽은 **뒤의** 것을 쓴다.
            const doc = get().ui.docs["index.md"];
            if (!doc || get().activeFolder !== folder) continue;
            get().setUi({ docs: { ...get().ui.docs, "index.md": resynced(doc, disk) } });
          } finally {
            // 다시 건다. 어느 문서의 저장이었는지는 모르니, 고치던 것이 남았으면 전부 내려쓴다.
            if (Object.values(get().ui.docs).some((d) => d.text !== d.saved)) {
              scheduleSave(ALL, () => void get().saveAll());
            }
          }
          continue;
        }
        // 다른 업무의 깨끗한 버퍼는 버린다 — 그 업무를 다시 열 때 `selectTask` 가 열린 탭의
        // 빠진 버퍼를 디스크에서 새로 읽는다. 고치던 버퍼만 지금 읽어 다시 얹는다.
        const cached = get().uiCache[folder]?.docs["index.md"];
        if (!cached) continue;
        const disk =
          cached.text === cached.saved
            ? null
            : await api.readTextFile(joinPath(folder, "index.md"));
        set((s) => {
          const ui = s.uiCache[folder];
          const doc = ui?.docs["index.md"];
          if (!ui || !doc) return {};
          const { "index.md": _stale, ...rest } = ui.docs;
          const docs = disk === null ? rest : { ...rest, "index.md": resynced(doc, disk) };
          return { uiCache: { ...s.uiCache, [folder]: { ...ui, docs } } };
        });
      } catch {
        /* 못 맞추면 버퍼가 그대로 남을 뿐이다 — 메타데이터를 고친 일 자체는 끝났다 */
      }
    }
  },

  /**
   * 창에 돌아왔을 때의 다시 읽기(`App` 의 창 포커스 구독). 앱 밖 — 주로 Obsidian — 에서 고친 것을
   * 다음 계기(저장 · 업무 전환)를 기다리지 않고 보이게 한다.
   *
   * **앱이 쓰는 중이면 건너뛴다**(메타데이터 쓰기 · 저장 · 카테고리 관리 · 편입 · 분할 · 업무 생성).
   * 그 쓰기들은 끝나면서 스스로 목록과 버퍼를 맞추고, 그 사이에 읽은 것은 어느 쪽이 새것인지 가를
   * 수 없다. 읽는 사이에 쓰기가 끼어들어도 이번 목록은 버린다. 건너뛴 다시 읽기는 간격(`lastReloadAt`)
   * 에 세지 않는다 — 다음에 돌아올 때 곧바로 다시 읽는다.
   *
   * 버퍼는 저장하면 앱 쪽이 이긴다는 규칙을 지킨다 — 고치던 노트는 그대로 두고, index.md 는
   * frontmatter 만 디스크를 따른다(`resyncIndexDocs`). 깨끗한 노트를 디스크 내용으로 바꾸면 편집기
   * 커서가 끝으로 간다.
   */
  refreshFromDisk: async () => {
    const s0 = get();
    if (metaWrite || saving > 0 || s0.ntBusy || s0.catMgr?.busy || s0.absorb?.busy || s0.split?.busy) return;
    reloadAt = Date.now();

    // 1) 업무 목록. 같으면 그대로 둔다 — 새 배열을 넣으면 사이드바가 통째로 다시 그려진다.
    const before = s0.tasks;
    const gen = metaGen;
    let tasks: TaskMeta[];
    try {
      tasks = await api.scanVault(s0.settings.vault);
    } catch (e) {
      return warnReload("업무 목록", e);
    }
    if (get().tasks !== before || metaGen !== gen || metaWrite || saving > 0) return;
    if (JSON.stringify(tasks) !== JSON.stringify(before)) set({ tasks });

    // 2) 열린 업무가 목록에서 사라졌고 index.md 도 없다 — 폴더 이름이 바뀌었거나 지워졌다. 그대로
    //    두면 다음 자동 저장이 옛 경로에 폴더를 되살린다(`write_text_file` 은 상위 폴더를 만든다).
    //    목록에서만 빠진 업무(읽지 못한 index.md)는 건드리지 않는다.
    const folder = get().activeFolder;
    /** 폴더를 잃은 업무를 고치던 글 때문에 열어 둔다 — 3) 에서 그 버퍼를 건드리지 않는다. */
    let orphaned = false;
    if (folder && !tasks.some((t) => t.folder === folder)) {
      const gone = !(await api.pathExists(joinPath(folder, "index.md")).catch(() => true));
      // 기다리는 사이에 다른 업무를 열었거나 저장이 시작됐으면 손대지 않는다. 여기서부터 닫기까지는
      // 한 틱이다 — 그 사이에 자동 저장이 끼어들 수 없다.
      if (gone && get().activeFolder === folder && saving === 0) {
        const old = before.find((t) => t.folder === folder);
        const same = old ? tasks.filter((t) => t.id === old.id) : [];
        if (old && same.length === 1) {
          // 같은 id 의 업무가 딱 하나 다른 폴더에 있다 — Obsidian 에서 폴더 이름을 바꿨다.
          await followFolder(folder, same[0].folder, same[0].title);
          get().toast("업무 폴더가 옮겨져 따라갔습니다", `${old.relFolder} → ${same[0].relFolder}`, TOAST.muted);
        } else if (Object.values(get().ui.docs).some((d) => d.text !== d.saved)) {
          // 고치던 글은 버리지 않는다 — 저장하면 옛 자리에 다시 생긴다는 것을 알린다. 걸려 있던 자동
          // 저장은 끄고, 아래 3) 의 index.md 맞추기도 건너뛴다(그 끝이 자동 저장을 다시 건다) — 사용자가
          // 손대지 않았는데 지운 폴더가 저절로 되살아나지 않게.
          clearSaveTimers();
          orphaned = true;
          get().toast(
            "업무 폴더를 찾을 수 없습니다",
            `${old?.title ?? basename(folder)} · 저장하지 않은 글이 있어 창을 닫지 않았습니다 — 저장하면 옛 자리에 다시 만들어집니다`,
            TOAST.warn,
          );
        } else {
          clearSaveTimers();
          set((s) => {
            const { [folder]: _gone, ...rest } = s.uiCache;
            return { uiCache: rest };
          });
          get().closeTask();
          get().toast("업무 폴더가 사라져 창을 닫았습니다", old?.title ?? basename(folder), TOAST.muted);
        }
      }
    }

    // 3) 열린 업무의 버퍼. 탭이 없는 깨끗한 버퍼는 읽지 않고 버린다 — 다시 열 때 디스크에서 읽는다.
    //    index.md 는 남겨 맞춘다 — 탭을 닫아도 템플릿 등록의 "지금 업무의 구조에서 섹션 가져오기" 가 읽는다.
    const active = orphaned ? "" : get().activeFolder;
    if (active) {
      const ui = get().ui;
      const shown = new Set(ui.openTabs.map((t) => t.path));
      const keep = Object.entries(ui.docs).filter(
        ([p, d]) => p === "index.md" || shown.has(p) || d.text !== d.saved,
      );
      if (keep.length !== Object.keys(ui.docs).length) get().setUi({ docs: Object.fromEntries(keep) });
      if (get().ui.docs["index.md"]) await get().resyncIndexDocs([active]);
      for (const [path, doc] of keep) {
        if (path === "index.md" || doc.text !== doc.saved) continue;
        try {
          const disk = await api.readTextFile(joinPath(active, path));
          // 읽는 사이에 친 글자 · 다른 업무로 옮겨 간 것은 지킨다 — 읽기 전과 **같은 버퍼**일 때만 바꾼다.
          if (disk === doc.text || get().activeFolder !== active || get().ui.docs[path] !== doc) continue;
          get().setUi({ docs: { ...get().ui.docs, [path]: { text: disk, saved: disk } } });
        } catch (e) {
          warnReload(path, e);
        }
      }
    }

    // 4) 다른 업무의 캐시. 깨끗한 버퍼는 버리고(다시 열 때 읽는다), 고치던 index.md 는 frontmatter 를 맞춘다.
    const cur = get().activeFolder;
    const others = Object.keys(get().uiCache).filter((f) => f !== cur);
    const dirtyIndex = others.filter((f) => {
      const d = get().uiCache[f].docs["index.md"];
      return d && d.text !== d.saved;
    });
    set((s) => {
      let changed = false;
      const uiCache = { ...s.uiCache };
      for (const f of others) {
        const ui = uiCache[f];
        if (!ui || f === s.activeFolder) continue;
        const docs = Object.fromEntries(Object.entries(ui.docs).filter(([, d]) => d.text !== d.saved));
        if (Object.keys(docs).length === Object.keys(ui.docs).length) continue;
        uiCache[f] = { ...ui, docs };
        changed = true;
      }
      return changed ? { uiCache } : {};
    });
    await get().resyncIndexDocs(dirtyIndex);

    // 5) 그 밖. 허브 · MOC 는 업무 목록의 서명을 보고 indexSync 가 알아서 다시 쓴다.
    if (get().activeFolder) await get().refreshFiles({ quiet: true });
    if (get().screen === "wiki" && !useWiki.getState().running) await useWiki.getState().refresh();
    // 템플릿은 Vault 를 통째로 훑어 센다 — 보이는 곳이 있을 때만.
    if (get().screen === "templates" || get().newOpen) await get().reloadTemplates({ quiet: true });
  },

  // -------------------------------------------------------------------------

  commitMk: async () => {
    const { mk, activeFolder } = get();
    if (!mk) return;
    if (!activeFolder) return set({ mk: null });
    const name = mk.name.trim();
    if (!name) return set({ mk: null });
    try {
      // 만들어진 파일·폴더는 트리에 곧바로 나타난다 — 성공은 알리지 않는다.
      if (mk.kind === "folder") {
        const rel = await api.createTaskDir(activeFolder, mk.parent + name);
        set({ mk: null });
        get().noteToday(activeFolder);
        await get().refreshFiles();
        get().setUi({ treeOpen: { ...get().ui.treeOpen, [rel]: true } });
      } else if (mk.kind === "bstorm") {
        const stripped = name.toLowerCase().endsWith(BSTORM_EXT)
          ? name.slice(0, -BSTORM_EXT.length)
          : name;
        // 이름이 확장자뿐이면 점으로 시작하는 파일이 된다. `list_tree` 는 점 파일을 건너뛰므로
        // 만들어져도 트리에 영영 나타나지 않는다 — 그 이름은 받지 않는다.
        if (!stripped.trim()) return set({ mk: null });
        const base = stripped.trim();
        const rel = await api.createTaskFile(activeFolder, mk.parent + base + BSTORM_EXT);
        // `create_file` 은 빈 파일을 만든다. 빈 캔버스 대신 중심 생각 하나를 심어 둔다.
        await api.writeTextFile(joinPath(activeFolder, rel), seedBstorm(base, nowStamp()));
        set({ mk: null });
        get().noteToday(activeFolder);
        await get().refreshFiles();
        await get().openFile(rel, "bstorm");
      } else {
        const rel = await api.createTaskFile(activeFolder, mk.parent + name);
        set({ mk: null });
        get().noteToday(activeFolder);
        await get().refreshFiles();
        await get().openFile(rel, "text");
      }
    } catch (e) {
      get().toast(
        api.errKind(e) === "already_exists" ? "이미 있는 이름입니다" : "만들지 못했습니다",
        api.errMessage(e),
        TOAST.warn,
      );
    }
  },

  /**
   * 탐색기에서 고른 파일·폴더의 이름을 바꾼다.
   *
   * 자리는 그대로이고 이름만 가는 것이라 백엔드 쪽은 단순하지만, 앱 안에서는 `moveFile`
   * 과 정확히 같은 일이 벌어진다 — 상대 경로가 달라지므로 그 경로를 키로 들고 있던
   * 열린 탭 · 미저장 버퍼 · 트리 펼침을 새 경로로 옮겨야 상단 탭 이름까지 함께 바뀐다.
   */
  commitFileRename: async () => {
    const { fileRen, activeFolder } = get();
    if (!fileRen) return;
    if (!activeFolder) return set({ fileRen: null });
    const name = fileRen.name.trim();
    const current = fileRen.path.replace(/\/$/, "").split("/").pop() ?? "";
    // 빈 이름이나 그대로인 이름은 취소와 같다 — 굳이 오류로 알릴 것이 없다.
    if (!name || name === current) return set({ fileRen: null });
    // 자동 저장은 900ms 뒤에 **경로를 잡아 둔 채** 도는데, 그 사이에 이름이 바뀌면
    // 없는 키를 찾아 아무것도 하지 않는다. 이름을 바꾸기 전에 먼저 내려쓴다.
    await get().saveAll();
    try {
      const next = await api.renameTaskPath(activeFolder, fileRen.path, name);
      set({ fileRen: null });
      get().noteToday(activeFolder);
      get().setUi(relocateUi(get().ui, fileRen.path, next, fileRen.isDir));
      // 바뀐 이름은 트리와 탭에 곧바로 나타난다 — 성공은 알리지 않는다.
      await get().refreshFiles();
    } catch (e) {
      set({ fileRen: null });
      get().toast(
        api.errKind(e) === "already_exists" ? "이미 있는 이름입니다" : "이름을 바꾸지 못했습니다",
        api.errMessage(e),
        TOAST.warn,
      );
    }
  },

  askDelete: async (target) => {
    const folder = get().activeFolder;
    try {
      const preview = await api.previewDelete(folder, target.path);
      set({
        ctx: null,
        del: {
          path: target.path,
          name: target.name,
          isDir: target.isDir,
          files: preview.files,
          dirs: preview.dirs,
          confirm: "",
        },
      });
    } catch (e) {
      get().fail(e, "삭제 대상을 확인하지 못했습니다");
    }
  },

  commitDelete: async () => {
    const { del, activeFolder, ui } = get();
    if (!del || del.confirm.trim() !== del.name) return;
    const task = get().tasks.find((t) => t.folder === activeFolder);
    try {
      await api.deleteTaskPath(activeFolder, del.path);
      get().noteToday(activeFolder);
      const gone = (p: string) => (del.isDir ? p.startsWith(del.path) : p === del.path);
      get().setUi({ ...pruneUi(ui, gone), sel: "" });
      set({ del: null });
      await get().refreshFiles();
      const rest = get().files.filter((f) => !f.dir);
      get().setUi({ sel: rest.length ? rest[0].p : "" });
      get().toast(
        del.isDir ? "폴더를 완전히 삭제했습니다" : "파일을 완전히 삭제했습니다",
        `${task?.relFolder ?? ""}${del.path}${
          del.isDir && del.files ? ` · 파일 ${del.files}개 포함` : ""
        }`,
        TOAST.danger,
      );
    } catch (e) {
      set({ del: null });
      get().fail(e, "삭제하지 못했습니다");
    }
  },

  beginDrop: (paths) => {
    const sel = get().ui.sel;
    const dir = sel ? sel.split("/").slice(0, -1).join("/") : "";
    set({
      dragOver: false,
      drop: {
        paths,
        names: paths.map((p) => p.replace(/\\/g, "/").split("/").pop() ?? p),
        mode: "copy",
        target: dir ? dir + "/" : "",
      },
    });
  },

  commitImport: async () => {
    const { drop, activeFolder } = get();
    if (!drop) return;
    try {
      const res = await api.importIntoTask(activeFolder, drop.target, drop.paths, drop.mode);
      set({ drop: null });
      get().noteToday(activeFolder);
      await get().refreshFiles();
      if (res.added.length) get().setUi({ sel: res.added[0] });
      // 가져온 항목은 트리에 바로 보인다. 알려야 하는 것은 **요청과 다르게 처리된** 경우다.
      if (res.fellBackToCopy.length) {
        get().toast(
          "심볼릭 링크를 만들 수 없어 복사했습니다",
          `${res.fellBackToCopy.join(", ")} · Windows 개발자 모드 또는 관리자 권한이 필요합니다`,
          TOAST.warn,
        );
      }
    } catch (e) {
      set({ drop: null });
      get().fail(e, "가져오지 못했습니다");
    }
  },

  openWith: (path) => {
    set({ ow: { path, ext: extOf(path), pick: 0, always: false }, ctx: null });
    get().setUi({ sel: path });
  },

  confirmOpenWith: async () => {
    const { ow, activeFolder } = get();
    if (!ow) return;
    const abs = joinPath(activeFolder, ow.path);
    set({ ow: null });
    try {
      // "항상 이 앱으로" is an OS-level association, so we hand off to the
      // Windows chooser rather than pretending we can set it ourselves.
      if (ow.always) {
        await api.openPathWithDialog(abs);
        get().toast(
          "Windows 연결 프로그램 창을 열었습니다",
          `여기서 '항상 이 앱 사용'을 선택하면 .${ow.ext} 기본 앱이 바뀝니다`,
          TOAST.muted,
        );
      } else {
        // 앱이 떴으면 눈에 보인다.
        await api.openPathDefault(abs);
      }
      get().setUi({ extOpened: { ...get().ui.extOpened, [ow.path]: "OS" } });
      // 밖에서 고친 것은 앱이 알 수 없다. 연결 프로그램으로 여는 것이 곧 그 파일을
      // 작업하는 것이라, 그 업무는 오늘 건드린 업무다.
      get().noteToday(activeFolder);
    } catch (e) {
      get().fail(e, "열지 못했습니다");
    }
  },

  /**
   * 업무 폴더 안에서 파일·폴더를 옮긴다(탐색기 드래그).
   *
   * 열린 탭 · 미저장 버퍼 · 트리 펼침 상태는 전부 **상대 경로를 키로** 들고 있어서,
   * 디스크만 옮기면 그 전부가 사라진 파일을 가리키게 된다. 그래서 접두사를 새 위치로
   * 갈아 끼운 뒤에야 파일 목록을 다시 읽는다.
   */
  moveFile: async (rel, targetDir) => {
    const { activeFolder, ui } = get();
    if (!activeFolder || !rel) return;
    const isDir = rel.endsWith("/");
    const src = rel.replace(/\/$/, "");
    const parent = src.includes("/") ? src.slice(0, src.lastIndexOf("/") + 1) : "";
    const dest = targetDir ? targetDir.replace(/\/?$/, "/") : "";
    if (dest === parent) return; // 이미 그 폴더에 있다
    if (isDir && dest.startsWith(rel)) return; // 자기 자신 아래로는 옮길 수 없다
    try {
      // 쓰는 중인 저장이 끝난 뒤에 옮긴다 — 저장은 블로킹 풀에서 돌아 옮기기와 엇갈릴 수 있다.
      await get().saveAll();
      const next = await api.moveTaskPath(activeFolder, rel, dest);
      get().noteToday(activeFolder);
      get().setUi(relocateUi(ui, rel, next, isDir));
      await get().refreshFiles();
    } catch (e) {
      get().fail(e, "옮기지 못했습니다");
    }
  },

  /**
   * 업무 리스트에서 `folder` 를 화면상 `at` 번째 자리로 옮긴다.
   *
   * 프런트는 원하는 최종 순서만 만들어 넘기고 `order` 값 계산은 Rust 가 한다. 상태
   * 필터가 걸렸을 때 보이던 목록의 자리를 전체 순서로 옮기는 규칙은 `lib/reorder.ts` 에
   * 있다 — 순수 함수라 거기서 따로 시험한다.
   */
  reorderTask: async (folder, at, scope) => {
    const { settings, tasks } = get();
    const live = tasks.filter((t) => !isArchived(t, settings.archDays)).map((t) => t.folder);
    // 끌고 있는 사이에 보관된 업무가 섞여 들어왔을 수 있다 — 살아 있는 것만 남긴다.
    const liveSet = new Set(live);
    const next = reorderedList(live, (scope ?? live).filter((f) => liveSet.has(f)), folder, at);
    if (!next) return;
    // 손을 뗀 순간 새 순서를 먼저 보인다 — 쓰기가 끝나면 돌아온 목록으로 바꾸고, 실패하면 되돌린다.
    const shown = applyOrder(tasks, next);
    set({ tasks: shown });
    try {
      // 쓰는 중인 index.md 저장을 먼저 끝낸다. 게이트(`writingMeta`)는 그 뒤에 시작하는 저장만 붙들고,
      // 저장은 블로킹 풀에서 돌아 순서 쓰기와 엇갈리면 친 글자나 순서 중 하나를 잃는다(`writeCategory` 와 같다).
      await get().saveAll();
      await writingMeta(async () => {
        const res = await api.reorderTasks(settings.vault, next);
        set({ tasks: res });
        // `order` 는 index.md 에 쓰인다 — 값이 바뀐 업무의 열린 버퍼를 맞춘다.
        const before = new Map(tasks.map((t) => [t.folder, t.order]));
        await get().resyncIndexDocs(
          res.filter((t) => before.get(t.folder) !== t.order).map((t) => t.folder),
        );
      });
    } catch (e) {
      // 그사이 다른 일이 목록을 바꾸지 않았으면 보이던 순서로 되돌린다.
      if (get().tasks === shown) set({ tasks });
      get().fail(e, "순서를 바꾸지 못했습니다");
    }
  },

  /** 수동 정렬을 버리고 최근 수정순으로 되돌린다. 노트에서 `order` 키를 지운다. */
  clearTaskOrder: async () => {
    const { settings, tasks } = get();
    if (!tasks.some((t) => t.order !== null)) {
      get().toast("이미 최근 수정순입니다", "수동으로 정한 순서가 없습니다", TOAST.muted);
      return;
    }
    try {
      // 쓰는 중인 index.md 저장을 먼저 끝낸다 — `reorderTask` 와 같은 까닭.
      await get().saveAll();
      await writingMeta(async () => {
        set({ tasks: await api.clearTaskOrder(settings.vault) });
        await get().resyncIndexDocs(tasks.filter((t) => t.order !== null).map((t) => t.folder));
      });
      // 목록이 통째로 다시 늘어서는데 그 이유가 화면에 드러나지 않는다.
      get().toast("정렬을 초기화했습니다", "다시 최근 수정순으로 정렬합니다", TOAST.ok);
    } catch (e) {
      get().fail(e, "정렬을 초기화하지 못했습니다");
    }
  },

  /**
   * 강조는 쓰기를 기다리지 않고 먼저 칠한다 — 형광펜이 그어지는 움직임이 누른 순간에 시작해야 무엇이
   * 바뀌었는지 보인다. 실패하면 그 행이 아직 칠한 그대로(같은 객체)일 때만 되돌린다 — 그사이 다시 읽은
   * 목록은 디스크의 값이라 덮지 않는다. 바뀐 것이 제자리에 보이므로 성공은 알리지 않는다.
   */
  setHighlight: async (folder, on) => {
    const { settings, tasks, activeFolder } = get();
    const cur = tasks.find((t) => t.folder === folder);
    if (!cur || cur.highlight === on) return;
    // 메뉴가 이미 거르지만 백엔드와 같은 규칙을 여기서도 지킨다 — 칠했다가 거절로 되감기지 않게.
    if (on && normalizeStatus(cur.status) !== "in-progress") return;
    const painted = { ...cur, highlight: on };
    set({ tasks: tasks.map((t) => (t === cur ? painted : t)) });
    try {
      // 강조도 frontmatter 한 줄이다 — 고치던 index.md 를 먼저 내려쓰고 쓴 뒤에 맞춘다(`writeCategory` 와 같다).
      if (folder === activeFolder) await get().saveAll();
      await writingMeta(async () => {
        const updated = await api.setTaskHighlight(settings.vault, folder, on);
        set((s) => ({ tasks: s.tasks.map((t) => (t.folder === folder ? updated : t)) }));
        await get().resyncIndexDocs([folder]);
      });
    } catch (e) {
      set((s) => ({ tasks: s.tasks.map((t) => (t === painted ? cur : t)) }));
      get().fail(e, on ? "강조하지 못했습니다" : "강조를 풀지 못했습니다");
    }
  },

  /**
   * 창 밖으로 끌어다 놓았을 때의 바탕화면 반출. 결과가 앱 화면에 전혀 드러나지 않으므로
   * (파일은 다른 창에 생긴다) 성공도 토스트로 알린다.
   */
  exportToDesktop: async (rel, mode) => {
    const { activeFolder } = get();
    if (!activeFolder || !rel) return;
    try {
      const res = await api.exportToDesktop(activeFolder, rel, mode);
      get().noteToday(activeFolder);
      if (res.fellBackToCopy) {
        get().toast(
          "심볼릭 링크를 만들 수 없어 복사했습니다",
          `${res.name} · Windows 개발자 모드 또는 관리자 권한이 필요합니다`,
          TOAST.warn,
        );
      } else {
        get().toast(
          mode === "link" ? "바탕화면에 링크를 만들었습니다" : "바탕화면으로 복사했습니다",
          res.name,
          TOAST.ok,
        );
      }
    } catch (e) {
      get().fail(e, "바탕화면으로 보내지 못했습니다");
    }
  },

  // -------------------------------------------------------------------------

  cancelRecommend: () => {
    recommendCtl?.abort();
    recommendCtl = null;
    // 늦게 돌아온 결과가 로컬 순서를 덮지 않게 순번도 올린다.
    recommendSeq++;
    set({
      ntLoading: false,
      ntAiAt: null,
      ntAiMs: null,
      ntLocal: null,
      ntReordered: false,
      ntEngine: "local",
      ntNote: "AI 확인을 취소했습니다 · 로컬 순서 그대로입니다",
    });
  },

  runRecommend: async () => {
    // 늦게 끝난 이전 실행이 새 결과를 덮어쓰지 않게 한다 — AI 경로는 몇 초씩 걸리고, 그
    // 사이에 사용자가 제목을 더 쳐서 새 실행이 시작될 수 있다.
    const seq = ++recommendSeq;
    const stale = () => seq !== recommendSeq;
    // 앞 실행은 결과를 버릴 뿐 아니라 끊는다 — 에이전트가 끝까지 돌며 자리를 차지하지 않게.
    recommendCtl?.abort();
    const ctl = new AbortController();
    recommendCtl = ctl;
    const { nt, settings, tasks } = get();
    const query = `${nt.title} ${nt.summary}`.trim();
    if (nt.title.trim().length < 2) {
      set({ ntRecs: [], ntLoading: false, ntLocal: null, ntAiAt: null, ntAiMs: null, ntReordered: false });
      return;
    }
    const candidates: api.RecCandidate[] = tasks.map((t) => ({
      id: t.folder,
      title: t.title,
      tags: t.tags,
      path: `${t.relFolder}index.md`,
      date: t.completedAt ?? t.updated.slice(0, 10),
      text: t.tagline,
    }));

    // 로컬 유사도를 항상 먼저 낸다. 두 가지 역할을 한다: AI 가 없거나 실패할 때의 답이고,
    // AI 에게 보낼 후보를 추려 주는 1차 필터다(Vault 가 커지면 전부 실을 수 없다).
    let local: api.RecommendResult;
    try {
      local = await api.recommendTasks(query, candidates, settings.threshold);
    } catch (e) {
      if (!stale())
        set({ ntRecs: [], ntLoading: false, ntNote: api.errMessage(e), ntLocal: null, ntAiAt: null, ntAiMs: null });
      return;
    }
    if (stale()) return;

    const active = activeRun(useAi.getState());
    if (!active) {
      set({
        ntRecs: local.items,
        ntLoading: false,
        ntEngine: local.engine,
        ntNote: local.note,
        ntLocal: null,
        ntAiAt: null,
        ntAiMs: null,
        ntReordered: false,
      });
      return;
    }

    // 로컬 결과를 먼저 보여 주되 엔진은 AI 로 표시한다 — 지금 도는 것이 그쪽이고,
    // 화면의 "분석 중" 라벨도 이 값에서 나온다.
    const aiAt = Date.now();
    set({
      ntRecs: local.items,
      ntEngine: "fabrix",
      ntNote: "AI 추천 중…",
      ntLocal: null,
      ntAiAt: aiAt,
      ntAiMs: null,
      ntReordered: false,
    });

    const ai = await aiRecommend({ active, query, candidates, threshold: settings.threshold, signal: ctl.signal });
    if (stale()) return;
    if ("result" in ai) {
      const r = ai.result;
      const order = (items: api.Recommendation[]) => items.map((x) => x.id).join("\n");
      set({
        ntRecs: r.items,
        ntLoading: false,
        ntEngine: r.engine,
        ntNote: r.note,
        ntLocal: Object.fromEntries(local.items.map((x) => [x.id, x.sim])),
        ntAiAt: null,
        ntAiMs: Date.now() - aiAt,
        ntReordered: order(r.items) !== order(local.items),
      });
    } else {
      // 폴백. 이미 손에 있는 로컬 결과를 그대로 쓰고 사유를 덧붙인다 — 잘림 · 형식 위반 ·
      // 연결 실패는 사용자가 할 수 있는 조치가 각각 다르다.
      set({
        ntRecs: local.items,
        ntLoading: false,
        ntEngine: local.engine,
        ntNote: `${local.note} · AI 추천 실패로 대체 — ${ai.reason}`,
        ntLocal: null,
        ntAiAt: null,
        ntAiMs: null,
        ntReordered: false,
      });
    }
  },

  setNtTemplate: (id) =>
    set((s) => {
      const def = (tid: string) => s.templates.find((t) => t.id === tid)?.category ?? null;
      return { nt: { ...s.nt, template: id, category: templatePrefill(s.nt.category, def(s.nt.template), def(id)) } };
    }),

  createTask: async () => {
    const { nt, settings, ntRefs, tasks, ntBusy } = get();
    const title = nt.title.trim();
    if (!title || ntBusy) return null;
    // 폴더를 만들기 전에 거른다 — 백엔드도 같은 검사를 하지만 그때는 이미 늦은 것처럼 보인다.
    const cat = categoryInput(nt.category, tasks);
    if (cat.error) {
      get().fail(cat.error, "업무를 만들지 못했습니다");
      return null;
    }
    set({ ntBusy: true });
    const tags = nt.tags
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
    try {
      const created = await api.createTask(
        settings.vault,
        title,
        nt.summary,
        tags,
        nt.template === "(없음)" ? null : nt.template,
        cat.value,
      );

      set({ newOpen: false, ntRecs: [], recTag: {}, ntRefs: [] });
      // 업무 보드에서 만든 업무는 기록하지 않는다 — 보드는 저절로 기록하지 않는다(우클릭 [오늘의 한일로 등록]).
      const onBoard = get().screen === "board";
      if (!onBoard) get().noteToday(created.folder, created.title);

      // [참고만 하기] 로 고른 업무들의 파일을 새 업무 안으로 복사한다. 추천 카드의 `id` 는
      // 그 업무의 절대 폴더 경로이고(`runRecommend` 가 그렇게 만든다), `importIntoTask` 는
      // 원본으로 절대 경로를 받으므로 새 백엔드 명령 없이 기존 경로를 그대로 쓴다.
      // 실패해도 업무 생성 자체는 되돌리지 않는다 — 폴더는 이미 만들어졌다.
      try {
        for (const refFolder of ntRefs) {
          const src = tasks.find((t) => t.folder === refFolder);
          const entries = await api.listTaskFiles(refFolder);
          // 최상위만 넘기면 하위 폴더는 재귀 복사로 따라온다. 원본의 index.md 는 일부러
          // 포함한다 — 개요 · 체크리스트 · Run Log 가 참조의 알맹이다. 스냅샷 파일만 뺀다:
          // 그 업무의 열린 탭과 미저장 버퍼라 새 업무에 들어가면 안 된다.
          const top = entries
            .filter((e) => !e.p.includes("/") && e.p !== SNAPSHOT_FILE)
            .map((e) => joinPath(refFolder, e.p));
          if (!top.length) continue;
          await api.importIntoTask(
            created.folder,
            `reference/${sanitizeFolderName(src?.title ?? "참조")}`,
            top,
            "copy",
          );
        }
      } catch (e) {
        get().fail(e, "참조 파일을 복사하지 못했습니다");
      }

      // [요청 분석] 에서 왔으면 분석 노트 · 그림 · 원본 메일을 함께 적는다. 실패해도 업무 생성은 되돌리지 않는다.
      if (nt.attach) {
        try {
          await writeAttach(created.folder, nt.attach);
        } catch (e) {
          get().fail(e, "검토 내용을 업무에 적지 못했습니다");
        }
      }

      // 업무 보드에서 만들었으면 보드에 남는다 — 카드가 우클릭한 자리(`place`)에 놓이고 한 번 빛난다. 업무는
      // 뒤에서 열어 두므로 보드를 떠나면 그 업무가 열려 있다.
      if (onBoard && nt.place) set({ boardPlace: { taskId: created.id, ...nt.place } });

      // 목록만 새로 읽는다. 여기서 다른 업무를 고르면 새 업무를 열기 전에 목록 첫 업무를
      // 통째로 한 번 열고, 업무 리스트는 그 업무의 묶음을 펼친다.
      await get().reloadVault(true);
      // selectTask 가 파일 트리까지 다시 읽으므로 복사된 reference/ 도 여기서 드러난다.
      await get().selectTask(created.folder, onBoard ? { keepScreen: true } : undefined);
      if (onBoard) {
        get().toast("업무를 만들었습니다", `${created.title} · 보드에서 카드를 더블클릭하면 엽니다`, TOAST.info, {
          action: { label: "열기", run: () => void get().selectTask(created.folder) },
        });
      }
      await get().reloadTemplates();
      return created.id;
    } catch (e) {
      get().fail(e, "업무를 만들지 못했습니다");
      return null;
    } finally {
      set({ ntBusy: false });
    }
  },

  createTaskNote: async (folder, rel, opts) => {
    try {
      const made = await api.createTaskFile(folder, rel);
      await api.writeTextFile(joinPath(folder, made), opts?.content ?? `# ${subTitle(made)}\n\n`);
      const task = get().tasks.find((t) => t.folder === folder);
      if (opts?.log !== false) get().noteToday(folder, task?.title);
      if (folder === get().activeFolder) await get().refreshFiles({ quiet: true });
      return made;
    } catch (e) {
      get().fail(e, api.errKind(e) === "already_exists" ? "이미 있는 이름입니다" : "서브업무를 만들지 못했습니다");
      return null;
    }
  },

  doMerge: async () => {
    const { merge, settings } = get();
    if (!merge?.rec.cluster) return;
    const picked = merge.rec.cluster.filter((_, i) => merge.sel[i]);
    if (picked.length < 2) {
      get().toast("대표 노드 외 1개 이상을 선택하세요", "", TOAST.warn);
      return;
    }
    const primary = merge.rec.cluster[merge.primary] ?? merge.rec.cluster[0];
    try {
      // 쓰는 중인 저장을 먼저 끝낸다 — 병합은 대표 업무의 index.md 를 다시 쓴다.
      await get().saveAll();
      await api.mergeTasks(
        settings.vault,
        primary.id,
        picked.map((c) => c.id),
        settings.archMode,
      );
      // 대표에는 Run Log 가, 나머지에는 보관 표시가 index.md 에 쓰였다.
      await get().resyncIndexDocs(picked.map((c) => c.id));
      // 접힌 노드들은 대표 노드 안으로 들어갔다. 오늘의 한일에서도 대표 하나로 합친다 —
      // 'move' 방식에서는 그 폴더들이 Archive 아래로 옮겨져 죽은 줄이 되고, 'tag'
      // 방식에서도 같은 일을 두 줄로 세는 셈이다.
      for (const c of picked) {
        if (c.id !== primary.id) get().dropToday(c.id);
      }
      get().noteToday(primary.id, primary.title);
      set((s) => ({
        merge: null,
        recTag: { ...s.recTag, [merge.rec.id]: "merged" },
        expanded: { ...s.expanded, [merge.rec.id]: false },
      }));
      await get().reloadVault(false);
      await get().reloadTemplates();
      get().toast(
        `${picked.length - 1}개 노드를 대표 노드로 병합`,
        `검색 노이즈 ${picked.length - 1}건 감소 · Run Log로 접힘`,
        TOAST.ok,
      );
    } catch (e) {
      set({ merge: null });
      get().fail(e, "병합하지 못했습니다");
    }
  },

  // -- 업무 편입 · 업무 분할 -------------------------------------------------
  //
  // 둘 다 디스크에서 **폴더를 옮긴다**(`vault::absorb_task` · `vault::split_task`).
  // 그래서 앱 쪽의 일도 같다: 옮기기 전에 미저장 버퍼를 내려쓰고, 옮긴 뒤에 그 경로를
  // 키로 들고 있던 화면 상태(열린 탭 · 버퍼 · 트리 펼침)를 정리한다. 이 순서가 뒤집히면
  // 900ms 뒤에 도는 자동 저장이 없는 경로에 쓰려 들거나, 탭이 사라진 파일을 가리킨다.

  openAbsorb: async (folder) => {
    if (!folder) return;
    // 편입되는 쪽을 먼저 연다. 옮기기 전에 그 업무의 버퍼를 내려쓰려면 그 업무가
    // 열려 있어야 하고(`saveAll` 은 활성 업무의 `docs` 만 본다), 사용자도 무엇이
    // 옮겨 가는지 보면서 대상을 고르게 된다. 이미 열려 있으면 부르지 않는다 —
    // `selectTask` 는 화면을 워크스페이스로 옮기므로, 보관함 상세에서 누른 사용자가
    // 대화상자를 열었다는 이유로 목록 밖으로 끌려 나가지 않게 한다.
    if (get().activeFolder !== folder) await get().selectTask(folder);
    set({
      statusMenuOpen: false,
      absorb: {
        source: folder,
        target: "",
        name: basename(folder),
        query: "",
        busy: false,
        error: "",
      },
      // 편입은 이 업무가 목록에서 사라지는 일이다 — 제목만 바꾸는 대화상자와 겹쳐 두지 않는다.
      ren: null,
    });
  },

  doAbsorb: async () => {
    const { absorb, settings } = get();
    if (!absorb || !absorb.target || absorb.busy) return;
    set({ absorb: { ...absorb, busy: true, error: "" } });
    try {
      // 옮기기 전에 내려쓴다 — 미저장 버퍼가 옛 경로를 잡고 있으면 갈 곳을 잃는다.
      await get().saveAll();
      await get().persistSnapshot(absorb.source);
      const res = await api.absorbTask(
        settings.vault,
        absorb.source,
        absorb.target,
        absorb.name.trim() || null,
      );
      // 편입된 업무의 화면 상태는 그 업무와 함께 사라진다. 폴더는 남지만 업무가 아니고,
      // 그 안의 파일은 받는 업무의 트리에서 제 경로로 다시 열린다.
      set((s) => {
        const { [absorb.source]: _absorbed, ...rest } = s.uiCache;
        return { uiCache: rest, absorb: null };
      });
      // 받는 업무의 index.md 에는 Run Log 가 붙었다.
      await get().resyncIndexDocs([res.task.folder]);
      // 편입된 업무의 작업공간은 닫는다. 없는 업무의 화면을 열어 둔 채로 두면 그 위에서
      // 자동 저장(`saveAll`)이 옛 경로에 파일을 되살리고, 업무 리스트에 없는 업무의
      // 작업공간이 떠 있는 셈이 된다 — 보관·완료와 같은 이유다.
      if (get().activeFolder === absorb.source) get().closeTask();
      // 기록은 받는 업무로 옮긴다 — 그 일은 이제 이 업무의 일부다. 지난 날짜의 줄까지
      // 따라가므로 눌러서 열 수 있는 줄로 남는다(죽은 경로를 남기지 않는다).
      await get().relocateToday(absorb.source, res.task.folder, res.task.title);
      get().noteToday(res.task.folder, res.task.title);
      // `keepActive` 로 읽는다 — 창을 닫아 둔 상태에서 `false` 를 주면 살아 있는 업무
      // 하나를 자동으로 골라 열어, 받는 업무로 넘어가기 전에 엉뚱한 업무가 한 번 뜬다.
      await get().reloadVault(true);
      await get().selectTask(res.task.folder);
      // 어디로 들어갔는지 보여 주는 것이 곧 결과다 — 그 자리를 펼쳐 두고 고른다.
      get().setUi({ treeOpen: { ...get().ui.treeOpen, [res.rel]: true }, sel: res.rel });
      await get().reloadTemplates();
      // 폴더가 디스크에서 실제로 움직였고 업무 하나가 목록에서 사라졌다 — 알린다.
      get().toast(
        "업무를 편입했습니다",
        `${res.title} → ${res.task.title}/${res.rel}`,
        TOAST.ok,
      );
    } catch (e) {
      // 실패는 이 기능의 일상적인 결과다(파일 락). 대화상자를 열어 둔 채 사유를 붙여
      // 두면 그 파일을 닫고 그 자리에서 다시 누를 수 있다.
      const error = api.errMessage(e);
      set((s) => ({ absorb: s.absorb ? { ...s.absorb, busy: false, error } : null }));
      get().fail(e, "편입하지 못했습니다");
    }
  },

  openSplit: async (folder) => {
    if (!folder) return;
    // 나눌 업무를 먼저 연다. 고를 항목은 그 업무의 파일 트리(`files`)에서 읽으므로
    // 열려 있지 않으면 목록을 만들 수 없다. 이미 열려 있으면 화면을 건드리지 않는다.
    if (get().activeFolder !== folder) await get().selectTask(folder);
    const task = get().tasks.find((t) => t.folder === folder);
    set({
      statusMenuOpen: false,
      split: {
        source: folder,
        sel: {},
        title: "",
        summary: "",
        // 갈라져 나온 업무도 같은 결의 일이다 — 태그는 채워 두고 지울 수 있게 한다.
        tags: (task?.tags ?? []).join(", "),
        category: task?.category ?? "",
        busy: false,
        error: "",
      },
      ren: null,
    });
  },

  doSplit: async () => {
    const { split, settings } = get();
    if (!split || split.busy) return;
    const items = Object.entries(split.sel)
      .filter(([, on]) => on)
      .map(([p]) => p);
    const title = split.title.trim();
    if (!title || !items.length) return;
    // 옮기기 전에 거른다 — 잘못된 값으로 파일을 옮긴 뒤에 실패하면 안 된다.
    const cat = categoryInput(split.category, get().tasks);
    if (cat.error) {
      set({ split: { ...split, error: cat.error } });
      return get().fail(cat.error, "분할하지 못했습니다");
    }
    set({ split: { ...split, busy: true, error: "" } });
    try {
      await get().saveAll();
      await get().persistSnapshot(split.source);
      const tags = split.tags
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
      const res = await api.splitTask(
        settings.vault,
        split.source,
        title,
        split.summary,
        tags,
        items,
        cat.value,
      );
      // 옮겨 간 것을 가리키던 탭 · 버퍼 · 트리 상태를 원본에서 걷어낸다. 폴더는 접두사로
      // 판정한다 — 폴더 하나가 가면 그 안의 탭도 전부 따라간다.
      const gone = (p: string) =>
        res.moved.some((m) => (m.endsWith("/") ? p.startsWith(m) : p === m));
      if (get().activeFolder === split.source) get().setUi(pruneUi(get().ui, gone));
      // 원본의 index.md 에는 Run Log 가 붙었다 — 열린 버퍼가 그것을 지우지 않게 맞춘다.
      await get().resyncIndexDocs([split.source]);
      set({ split: null });
      get().noteToday(split.source);
      get().noteToday(res.task.folder, res.task.title);
      await get().reloadVault(true);
      // 새 업무를 연다. 방금 나눈 결과를 보는 것이 다음 할 일이다.
      await get().selectTask(res.task.folder);
      await get().reloadTemplates();
      get().toast(
        "업무를 분할했습니다",
        `${res.moved.length}개 항목을 '${res.task.title}' 로 옮겼습니다`,
        TOAST.ok,
      );
    } catch (e) {
      const error = api.errMessage(e);
      set((s) => ({ split: s.split ? { ...s.split, busy: false, error } : null }));
      get().fail(e, "분할하지 못했습니다");
    }
  },

  // -------------------------------------------------------------------------

  reloadTemplates: async (opts) => {
    try {
      set({ templates: await api.scanTemplates(get().settings.vault) });
    } catch (e) {
      if (opts?.quiet) warnReload("템플릿", e);
      else get().fail(e, "템플릿을 읽지 못했습니다");
    }
  },

  createTemplate: async () => {
    const { tplNew, settings, tasks } = get();
    if (!tplNew?.name.trim()) return;
    if (tplNew.mode === "folder" && !tplNew.src) return;
    // 업무의 카테고리와 같은 규칙으로 거르고 아는 철자로 맞춘다 — 그대로 새 업무에 채워질 값이다.
    const cat = categoryInput(tplNew.category, tasks);
    if (cat.error) return get().fail(cat.error, "등록하지 못했습니다");
    try {
      if (tplNew.mode === "folder") {
        // 늘 고른 값으로 쓴다 — 비워 두면 업무 폴더에서 따라온 `category:` 를 지운다.
        await api.createTemplateFromFolder(
          settings.vault,
          tplNew.name.trim(),
          tplNew.desc,
          tplNew.src,
          cat.value,
        );
      } else {
        await api.createTemplate(
          settings.vault,
          tplNew.name.trim(),
          tplNew.desc,
          tplNew.sections,
          cat.value,
        );
      }
      set({ tplNew: null });
      // 등록된 템플릿은 목록에 곧바로 나타난다.
      await get().reloadTemplates();
    } catch (e) {
      get().toast(
        api.errKind(e) === "already_exists" ? "이미 있는 템플릿입니다" : "등록하지 못했습니다",
        api.errMessage(e),
        TOAST.warn,
      );
    }
  },

  setTemplateCategory: async (id, category) => {
    const { settings, tasks } = get();
    const cat = categoryInput(category ?? "", tasks);
    if (cat.error) return get().fail(cat.error, "기본 카테고리를 바꾸지 못했습니다");
    try {
      await api.setTemplateCategory(settings.vault, id, cat.value);
      await get().reloadTemplates();
    } catch (e) {
      get().fail(e, "기본 카테고리를 바꾸지 못했습니다");
    }
  },

  // -------------------------------------------------------------------------

  /**
   * 오늘의 한일에 이 업무를 올린다.
   *
   * 부르는 자리는 **업무를 고친 지점들**이다 — 파일 저장 · 상태 변경 · 파일 만들기 ·
   * 지우기 · 옮기기 · 가져오기 · 내보내기 · 이름 변경 · 보관 · 재개 · 병합 · 메모.
   * 업무를 **열어 본 것**은 여기 들어오지 않는다: 그것까지 세면 잠깐 확인한 업무가
   * 전부 목록에 쌓여 "오늘 무엇을 했는지"가 아니라 "오늘 무엇을 봤는지"가 된다.
   *
   * **기다리지 않는다.** 부르는 자리가 18곳이고 그중에는 메모장에서 포커스가 떠나는
   * 순간도 있다 — 기록이 화면을 붙잡으면 안 된다. 그러면서 낙관적 갱신도 하지 않는다:
   * 화면에 끼울 줄의 `id` 는 DB 가 정하므로, 임시 id 를 만들어 나중에 맞춰 끼우는
   * 복잡함을 로컬 SQLite 한 번 왕복과 맞바꿀 이유가 없다.
   *
   * `body` 를 `null` 로 보내는 것이 중요하다 — 업무를 다시 손댔다는 이유로 팝업에서
   * 적어 둔 내용이 지워지면 안 된다.
   */
  noteToday: (folder, title) => {
    const target = folder ?? get().activeFolder;
    if (!target) return;
    const name =
      title ?? get().tasks.find((t) => t.folder === target)?.title ?? basename(target);
    const day = today();
    void api
      .noteDayEntry(get().settings.vault, day, hhmm(), target, name, null)
      .then((row) => {
        // 지운 줄을 되돌리기 시간 안에 다시 손댔다 — 그 줄은 돌아왔으니 DB 에서 지우지 않는다.
        pendingDrops.delete(row.id);
        set({ dayLog: upsertEntry(get().dayLog, day, row) });
      })
      .catch(() => {
        // 기록을 못 남긴 것으로 앱이 멈추지는 않는다. 토스트도 띄우지 않는다 —
        // 파일을 저장할 때마다 경고가 뜨는 앱이 되면 그것이 더 큰 고장이다.
      });
  },

  dropEntry: (id, opts) => {
    const log = get().dayLog;
    const at = log.entries.findIndex((e) => e.id === id);
    const entry = log.entries[at];
    set({ dayLog: removeEntry(log, id) });
    const remove = () => void api.removeDayEntry(id).catch((e) => get().fail(e, "기록을 지우지 못했습니다"));
    if (!opts?.undo || !entry) {
      remove();
      return;
    }
    // 확인을 묻지 않는 대신 6초 동안 되돌릴 수 있다. DB 에서는 그 뒤에 지운다 — 되돌리기가 DB 왕복 없이
    // 화면만 되돌리면 되고, 그사이 앱이 꺼져도 잃는 것이 없다(줄이 남을 뿐이다).
    pendingDrops.add(id);
    get().toast("기록 한 줄을 지웠습니다", `${entry.title} · ${entry.at}`, TOAST.muted, {
      action: {
        label: "되돌리기",
        run: () => {
          pendingDrops.delete(id);
          set({ dayLog: restoreEntry(get().dayLog, entry, at) });
        },
      },
      onClose: () => {
        if (pendingDrops.delete(id)) remove();
      },
    });
  },

  addTodayNote: async (title) => (await get().recordTodayLine(title)) !== null,

  recordTodayLine: async (title, body) => {
    const name = title.trim();
    if (!name) return null;
    const day = today();
    try {
      // `folder` 는 `null` — 자유 항목이다(`DayLogModal` 의 손으로 넣기와 같다). 업무 줄처럼 접히지 않는다.
      const row = await api.noteDayEntry(get().settings.vault, day, hhmm(), null, name, body?.trim() ? body.trim() : null);
      set({ dayLog: upsertEntry(get().dayLog, day, row) });
      return row;
    } catch (e) {
      get().fail(e, "기록을 남기지 못했습니다");
      return null;
    }
  },

  /**
   * 오늘 목록에서 이 업무의 줄을 지운다. 병합으로 접힌 업무에 쓴다(`doMerge`) — 접힌
   * 쪽을 같은 날 목록에 남겨 두면 한 일을 여러 줄로 세는 것이 된다.
   *
   * 지우는 것은 **오늘 줄 하나**다. 지난 날짜의 줄은 그날 실제로 손댄 기록이라 남긴다.
   */
  dropToday: (folder) => {
    const hit = get().dayLog.entries.find((e) => e.folder === folder && !e.sub);
    if (hit) get().dropEntry(hit.id);
  },

  registerToday: async (folder, title, sub) => {
    const name = title.trim() || basename(folder);
    const day = today();
    try {
      const row = await api.noteDayEntry(get().settings.vault, day, hhmm(), folder, name, null, sub?.trim() ? sub.trim() : null);
      pendingDrops.delete(row.id);
      set({ dayLog: upsertEntry(get().dayLog, day, row) });
      return row;
    } catch (e) {
      get().fail(e, "오늘의 한일에 등록하지 못했습니다");
      return null;
    }
  },

  /**
   * 업무의 폴더 경로가 바뀐 것을 기록에 반영한다(업무명 변경 · Archive 로 이동).
   *
   * **과거 날짜의 줄까지** 따라간다. 경로가 업무의 기본키라 이걸 안 하면 지난주의 그 줄은
   * 없는 업무를 가리키고, 팝업에서 눌러도 아무 일이 일어나지 않는다.
   *
   * 기다리는 이유는 부르는 자리마다 곧바로 `noteToday` 가 새 경로로 따라오기 때문이다 —
   * 순서가 뒤집히면 옮기기가 방금 올린 줄을 덮어쓴다.
   */
  relocateToday: async (from, to, title) => {
    set({ dayLog: relocateEntries(get().dayLog, from, to, title) });
    try {
      await api.relocateDayEntries(get().settings.vault, from, to, title);
    } catch {
      /* 화면은 이미 새 경로를 쓴다. 다음 부팅에서 DB 를 다시 읽으면 제자리로 돌아온다 */
    }
  },

  /**
   * 날이 바뀌면 화면 목록을 새 날짜로 맞춘다. 자정에 걸어 둔 타이머가 부른다
   * (`TodayDock`) — 그것이 없으면 밤을 넘긴 창에는 다시 그릴 일이 없어 어제 목록이
   * 그대로 남는다. 하루 종일 켜 두는 앱이라 드문 경우가 아니다.
   *
   * 옛 이름이 말하던 "비운다" 는 이제 화면에만 해당한다. 어제의 줄은 DB 에 그대로 있고
   * 팝업에서 볼 수 있다.
   */
  rollToday: async () => {
    const day = today();
    if (get().dayLog.day === day) return;
    set({ dayLog: rollDay(get().dayLog, day) });
    await get().rescopeToday();
  },

  /**
   * 지금 Vault 의 오늘 줄을 다시 읽는다. 부팅과 Vault 교체가 부른다.
   *
   * Vault 를 갈아탈 때 **아무것도 지우지 않는다**. 기록은 행마다 Vault 를 들고 있어
   * 남의 Vault 의 줄이 섞여 보이지 않고, 되돌아오면 원래 기록이 그대로 있다. 열어 둔 탭 ·
   * 활성 업무 · 파일 트리를 그때 비우는 것과 이유가 다르다 — 저쪽은 경로가 죽지만
   * 이쪽은 경로째로 보관되어 있다.
   */
  rescopeToday: async () => {
    const day = today();
    try {
      // [되돌리기] 를 기다리는 줄은 DB 에 아직 있다 — 다시 읽어도 돌아오지 않게 거른다.
      const entries = (await api.dayEntries(get().settings.vault, day)).filter((e) => !pendingDrops.has(e.id));
      set({ dayLog: { day, entries } });
    } catch {
      // 저장소를 못 읽으면 목록이 비어 보일 뿐이다.
      set({ dayLog: { day, entries: [] } });
    }
  },

  openDayLog: async (day) => {
    const target = day ?? today();
    set({ dayLogOpen: target });
    // 오늘을 열었으면 도크와 같은 목록을 보는 것이므로 한 번 더 읽어 맞춰 준다.
    if (target === today()) await get().rescopeToday();
  },

  /**
   * 파일을 하나도 붙이지 않은 업무를 접는다 — 제목과 글은 오늘의 한일에 남고 폴더는 지운다.
   *
   * **왜 보관하지 않는가.** 한 줄짜리 메모로 끝난 일까지 보관함에 넣으면 보관함이 돌아볼
   * 값이 없는 폴더로 채워진다. 그런 업무가 남긴 것은 제목과 글뿐이고, 그 둘은 오늘의 한일
   * 한 줄에 그대로 들어간다 — 폴더 하나보다 정확한 기록이다.
   *
   * **순서가 전부다.** 기록을 먼저 쓰고 그 다음에 지운다. 뒤집으면 쓰기가 실패한 순간
   * 사용자의 글이 어디에도 없다. 확인 대화상자를 두지 않는 대신 이 순서와 `index.md` 본문
   * 회수(`composeDiscardBody`)가 삭제를 실질적으로 무손실로 만든다.
   */
  logAndDiscard: async (folder, memo, work) => {
    const { settings, tasks } = get();
    const task = tasks.find((t) => t.folder === folder);
    const title = task?.title ?? basename(folder);
    try {
      // 1) 폴더가 들고 있던 글을 모은다. `index.md` 를 못 읽어도 메모는 남긴다 —
      //    읽기 실패로 기록 자체를 포기하면 지울 수도 없다.
      const indexText = task ? await api.readTextFile(task.indexPath).catch(() => "") : "";
      const body = composeDiscardBody(memo, splitFrontmatter(indexText).body);

      // 2) 기록을 먼저. `folder` 는 `null` 이다 — 폴더가 곧 사라지므로 경로로 남기면
      //    눌러도 아무 일이 없는 죽은 줄이 된다.
      const day = today();
      const row = await api.noteDayEntry(settings.vault, day, hhmm(), null, title, body);
      set({ dayLog: upsertEntry(get().dayLog, day, row) });
      // 카테고리 · 수행시간은 줄에 붙어 있어, 곧 치울 옛 줄에만 적혀 있으면 함께 사라진다.
      const keep = work ?? todayWork(get().dayLog, folder);
      if (keep) await useWorklog.getState().setWork(row.id, keep);

      // 3) 이 업무로 올라가 있던 오늘 줄은 치운다. 새 줄과 같은 일을 두 줄로 세는 것이고,
      //    폴더가 사라진 뒤에는 취소선 그어진 죽은 줄이 된다. 지난 날짜의 줄은 그날 실제로
      //    손댄 기록이라 남긴다.
      get().dropToday(folder);

      // 4) 폴더를 지운다. 안전장치는 `vault::discard_task` 에 있다.
      await api.discardTask(settings.vault, folder);

      // 5) 창을 닫는다. 보관과 같은 이유다 — 업무 리스트에 없는 업무의 작업공간이 떠 있으면
      //    아무것도 고르지 않은 화면에 남의 작업공간이 보이는 셈이다.
      set((s) => {
        const { [folder]: _discarded, ...rest } = s.uiCache;
        return { uiCache: rest, statusMenuOpen: false };
      });
      get().closeTask();
      get().toast(
        "오늘의 한일에 남겼습니다",
        `${title} · 파일이 없어 보관함에 넣지 않았습니다`,
        TOAST.muted,
      );
      // 창을 닫았으므로 `keepActive` 로 읽는다 — `false` 면 살아 있는 업무 하나를 자동으로
      // 골라 열어 방금 닫은 자리에 엉뚱한 업무가 나타난다.
      await get().reloadVault(true);
    } catch (e) {
      get().fail(e, "완료 처리를 하지 못했습니다");
    }
  },
}));

/** 오늘 이 업무의 줄(서브업무 줄은 빼고)에 적어 둔 카테고리 · 수행시간. */
function todayWork(log: DayLog, folder: string): DayWork | null {
  if (log.day !== today()) return null;
  return log.entries.find((e) => e.folder === folder && !e.sub)?.work ?? null;
}

/**
 * 오늘의 한일이 `localStorage` 에 살던 시절의 값을 DB 로 옮긴다. 부팅 때 한 번 돈다.
 *
 * 날짜가 과거여도 옮긴다 — 그날 그 일을 한 것은 사실이고, 이제 하루가 지났다고 버릴
 * 이유가 없어졌다. **이관 완료 표시는 키의 부재 그 자체다**: 옮기기가 성공한 뒤에 키를
 * 지우므로, 중간에 실패하면 다음 부팅이 다시 시도하고 DB 쪽 upsert 가 중복을 접어 준다.
 */
async function migrateLegacyDayLog(vault: string): Promise<void> {
  const legacy = readLegacyLog();
  if (!legacy.day || !legacy.rows.length) {
    // 옮길 것이 없으면 키만 치운다(빈 값 · 깨진 값 · 이미 옮긴 뒤).
    forgetLegacyLog();
    return;
  }
  try {
    await api.importDayLog(vault, legacy.day, legacy.rows);
    forgetLegacyLog();
  } catch {
    /* 다음 부팅에서 다시 시도한다 — 키를 남겨 두는 것이 곧 재시도 표시다 */
  }
}

/** Debounced recommendation trigger used by the new-task title field. */
/**
 * 입력이 멎으면 추천을 돌린다. `ntLoading` 은 호출부가 세우고
 * `runRecommend` 의 모든 종료 경로가 내린다 — AI 경로는 자식 프로세스나 원격 스트림을
 * 타므로 몇 초가 걸리고, 그 사이 패널에 스피너가 돌아야 한다.
 */
export function scheduleRecommend(): void {
  window.clearTimeout(recTimer);
  recTimer = window.setTimeout(() => void useStore.getState().runRecommend(), 650);
}
