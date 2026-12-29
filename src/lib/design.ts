import type { BsStatus, EvidenceKind } from "./bstorm";

/**
 * Design tokens lifted verbatim from design/ContextFlow.dc.html (script block,
 * lines 1043-1070). Changing a value here changes it everywhere, which is why
 * no component hardcodes these four hues.
 */
export const BLUE = "#3a6fd8";
export const AMBER = "#b07520";
export const GREEN = "#2f7f57";
export const VIOLET = "#6a54c6";

/**
 * 글자색 단계. 디자인 검토(AI 대기 표시 검토 · 04)에서 흰 바탕 대비를 다시 쟀다 —
 * `#a09a8f` 는 2.8:1, `#8a857c` 는 3.7:1, 경고 `#b07520` 는 3.9:1 로 기준(4.5:1) 미달이다.
 *
 * * 수치 · 상태 · 모델 이름처럼 **뜻이 있는** 보조 정보는 `sub`(5.7:1).
 * * 경고 글자는 `warn`(5.6:1). `AMBER` 는 점 · 막대 같은 면에만 쓴다.
 * * `hint` 는 12px 이상의 설명문에만, `off` 는 비활성 상태에만.
 */
export const TEXT = {
  ink: "#23211e",
  body: "#4e4a43",
  sub: "#6a665e",
  hint: "#8a857c",
  off: "#a09a8f",
  warn: "#8f5d17",
} as const;

/**
 * 강조 — 업무 리스트에서 진행 중인 업무를 "지금 먼저" 로 칠하는 형광펜. 파랑(조작) · 초록(완료) · 주황(보류 ·
 * 미저장) · 보라(AI) 어느 뜻과도 겹치지 않게 노랑이다. 제목 아래 깔리는 획 자체는 `global.css` 의 `.cf-mark`
 * 가 그린다 — 반투명이라 고른 행의 흰 알약 위에서도, 사이드바 바탕 위에서도 같은 색으로 읽힌다. 여기 값은
 * 메뉴 배지처럼 면으로 쓰는 자리용이다(`ink` 는 `soft` 위에서 5.5:1).
 */
export const MARK = {
  soft: "#fff1bf",
  ink: "#7a5c00",
  /** 업무 보드의 강조 카드 테두리 — 제목 형광펜만으로는 카드 더미 속에서 눈에 덜 띈다. */
  ring: "#e0a800",
  /** 강조 카드 바깥에 한 겹 더 두르는 고리(box-shadow). 골라서 테두리가 파래져도 남는다. */
  halo: "rgba(255,205,64,.42)",
} as const;

/**
 * 지금 하는 업무 — 업무 보드에서 지금 손대는 2~3장(`cfNow`). 파랑(조작 · 진행 중) · 초록(완료) · 주황(보류) · 보라(AI) ·
 * 노랑(강조)과 겹치지 않게 청록이다. 카드 둘레를 도는 고리(`global.css` `.cf-now-ring`)와 왼쪽 패널(`BoardNowPanel`)이 쓴다.
 * `ink` 는 `soft` 위에서 5.6:1.
 */
export const NOW = {
  dot: "#1f9bb0",
  ring: "#2bb3c6",
  ink: "#126b7a",
  soft: "#e6f6f8",
  bd: "#bfe5eb",
} as const;

/** AI 신호 점의 모양 — 설정(`settings.aiSignal`)에서 고르고 `AiSignal`(`lib/ui.tsx`)이 그린다. */
export type AiSignalKind = "pulse" | "dots" | "orbit";

export const AI_SIGNAL_KINDS: [AiSignalKind, string][] = [
  ["pulse", "숨쉬는 점"],
  ["dots", "세 점"],
  ["orbit", "궤도"],
];

/**
 * AI 전용 보라. "움직이는 보라 = AI 가 지금 일한다" 가 통하려면 다른 뜻에는 보라를 쓰지
 * 않는다(마크다운 확장자 · 병합 · 연결 앱은 다른 색으로 옮겼다).
 */
export const AI = {
  dot: VIOLET,
  fg: "#5a44b4",
  bg: "#f4f0fd",
  bd: "#d8cdf6",
  /** 진행 중 안내 띠의 바탕 · 테두리. */
  soft: "#f7f4fe",
  softBd: "#ebe4fb",
  /** 진행선의 홈. */
  track: "#ebe5fb",
  /** 흐르는 라벨의 빛. */
  hi: "#b5a3f5",
  /** AI 가 채운 입력 칸. 사람이 고치면 보통 칸으로 돌아간다. */
  fieldBd: "#d8cdf6",
  fieldBg: "#fcfbff",
} as const;

/**
 * 위험 · 오류 — 지우기 단추, 실패 알림, 충돌. 예전에는 빨강이 네 가지(`#c04a4a` · `#a83c3c` · `#9b4b42` · `#b03a2e`)로
 * 흩어져 있었다. 새 코드는 이것을 쓴다(`fg` 글자 5.4:1 · `solid` 면 · `bg`/`bd` 알림 바탕). `global.css` 의 `--c-danger*`.
 */
export const DANGER = {
  fg: "#8d3b33",
  solid: "#c04a4a",
  bg: "#fbeeec",
  bd: "#f2d6d2",
} as const;

export type StatusKey = "in-progress" | "on-hold" | "completed";

export interface StatusStyle {
  label: string;
  dot: string;
  bg: string;
  fg: string;
  bd: string;
}

export const STATUS: Record<StatusKey, StatusStyle> = {
  "in-progress": { label: "진행 중", dot: BLUE, bg: "#eef3fd", fg: "#2f5cbb", bd: "#cddcf8" },
  "on-hold": { label: "보류", dot: AMBER, bg: "#fbf3e6", fg: "#8f5d17", bd: "#eeddc0" },
  completed: { label: "완료", dot: GREEN, bg: "#e9f4ee", fg: "#256b47", bd: "#c9e4d5" },
};

/**
 * 옛 vault 의 `reopened` 를 진행 중으로 접는다.
 *
 * '재개됨' 은 상태가 아니라 표식이었다 — 필터도 카운트도 그것을 진행 중으로 세고 있어서
 * (`Sidebar.tsx`) 실제로 갈리는 것은 배지 색 하나뿐이었고, 다시 손댄 업무라는 사실은
 * Run Log 의 `보관함에서 재개` 줄과 회차(`runs`)가 이미 말해 준다. 손으로 고친 Obsidian
 * 노트나 예전 vault 에는 그 값이 남아 있으므로 읽는 쪽에서 접어 준다.
 */
export function normalizeStatus(key: string): StatusKey {
  return key === "reopened" ? "in-progress" : (key as StatusKey);
}

export function statusOf(key: string): StatusStyle {
  return STATUS[normalizeStatus(key)] ?? STATUS["in-progress"];
}

/**
 * 브레인스토밍 노드의 상태 다섯 가지. 설계 원본은 `design/Brainstorming.dc.html`
 * 의 `ST` 표(503-509)이고, 업무 상태(`STATUS`)와 같은 모양으로 맞춰 두었다.
 *
 * 원본에는 색 넷(`dot` · `bg` · `fg` · `bd`)뿐이었는데, 캔버스에서는 그 중 7px 점
 * 하나만 보여서 채택과 유력이 사실상 같아 보였다. 그래서 **색 말고도 갈리는** 값을
 * 셋 더 둔다 — 카드 바탕(`card`) · 진한 테두리(`line`) · 점선 여부(`dash`). 색각
 * 이상에서도, 축소한 캔버스에서도 상태가 갈려야 한다.
 */
export interface BsStatusStyle {
  label: string;
  dot: string;
  bg: string;
  fg: string;
  bd: string;
  /** 카드 전체에 까는 옅은 바탕. 멀리서 봐도 정해진 것과 아직인 것이 갈린다. */
  card: string;
  /** 카드 테두리. `bd` 보다 진하다 — 흰 바탕 위의 `bd` 1px 은 거의 보이지 않았다. */
  line: string;
  /** 테두리를 점선으로 그린다. "아직 확정이 아니다"를 색 없이도 말해 준다. */
  dash: boolean;
}

export const BS_STATUS: Record<BsStatus, BsStatusStyle> = {
  explore: {
    label: "탐색중",
    dot: "#8a857c",
    bg: "#f2efe9",
    fg: "#6a665e",
    bd: "#e0dcd4",
    card: "#fff",
    line: "#ddd8cf",
    dash: false,
  },
  // 유력은 청록이다 — 예전에는 보라였는데, 보라는 "AI 가 지금 일한다" 에만 쓴다(`AI`).
  strong: {
    label: "유력",
    dot: "#2f6f80",
    bg: "#e8f3f5",
    fg: "#2f6f80",
    bd: "#c7e2e7",
    card: "#f3fafb",
    line: "#93c9d3",
    dash: false,
  },
  adopted: {
    label: "채택",
    dot: GREEN,
    bg: "#e9f4ee",
    fg: "#256b47",
    bd: "#c9e4d5",
    card: "#f1faf5",
    line: "#8ecdb0",
    dash: false,
  },
  hold: {
    label: "보류",
    dot: AMBER,
    bg: "#fbf3e6",
    fg: "#8f5d17",
    bd: "#eeddc0",
    card: "#fdf9f0",
    line: "#e2c185",
    dash: true,
  },
  dropped: {
    label: "폐기",
    dot: "#b5afa2",
    bg: "#f6f5f2",
    fg: "#8a857c",
    bd: "#e4e0d8",
    card: "#f7f6f3",
    line: "#cfcabf",
    dash: true,
  },
};

/**
 * 가지마다 다른 색. 뿌리의 몇 번째 자식에서 갈라졌는지로 고른다.
 *
 * 설계 원본에는 초록이 세 번째로 들어 있었는데 뺐다 — 채택된 경로를 굵은 초록 선으로
 * 잇기 때문에, 세 번째 가지가 통째로 "채택된 것처럼" 보였다. 굵기 차이(2.2px 대 1.3px)로
 * 구분하기를 기대하는 것은 무리다. 의미를 가진 색은 그 의미로만 쓴다. 같은 까닭으로 보라(AI)와
 * 청록(유력)도 뺐다 — 가지 색이 상태 색과 겹치면 정해지지 않은 가지가 정해진 것처럼 보인다.
 */
export const BS_BRANCH = [BLUE, "#59708a", AMBER, "#a3557c"];

export const BS_EVIDENCE: Record<EvidenceKind, { bg: string; fg: string; bd: string }> = {
  근거: { bg: "#e9f4ee", fg: "#256b47", bd: "#c9e4d5" },
  리스크: { bg: "#fbf3e6", fg: "#8f5d17", bd: "#eeddc0" },
  질문: { bg: "#eef3fd", fg: "#2f5cbb", bd: "#cddcf8" },
};

/** 캔버스·인스펙터가 미리보기를 그려 주는 그림 파일. */
const IMAGE_EXT = ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"];

export function isImagePath(path: string): boolean {
  return IMAGE_EXT.includes(extOf(path));
}

export const LANG: Record<string, string> = {
  md: "Markdown",
  json: "JSON",
  ts: "TypeScript",
  tsx: "TypeScript",
  js: "JavaScript",
  sql: "SQL",
  ps1: "PowerShell",
  csv: "CSV",
  log: "Plain Text",
  txt: "Plain Text",
  har: "JSON",
  yaml: "YAML",
  yml: "YAML",
  toml: "TOML",
  rs: "Rust",
  py: "Python",
  html: "HTML",
  css: "CSS",
  xml: "XML",
  png: "Binary",
  pdf: "Binary",
  xlsx: "Binary",
};

export interface AppChoice {
  n: string;
  d: string;
  c: string;
}

const NOTEPAD: AppChoice = { n: "메모장", d: "Windows 기본 텍스트 편집기", c: "#8a857c" };
const VSCODE: AppChoice = { n: "Visual Studio Code", d: "소스 편집기", c: BLUE };

export const APPS: Record<string, AppChoice[]> = {
  md: [
    { n: "Obsidian", d: "기본 앱 · 이 Vault에 연결됨", c: "#6a665e" },
    VSCODE,
    NOTEPAD,
  ],
  json: [{ ...VSCODE, d: "기본 앱 · 소스 편집기" }, NOTEPAD],
  ts: [{ ...VSCODE, d: "기본 앱 · 소스 편집기" }, NOTEPAD],
  tsx: [{ ...VSCODE, d: "기본 앱 · 소스 편집기" }, NOTEPAD],
  rs: [{ ...VSCODE, d: "기본 앱 · 소스 편집기" }, NOTEPAD],
  sql: [
    { n: "DBeaver", d: "기본 앱 · SQL 클라이언트", c: GREEN },
    VSCODE,
  ],
  ps1: [
    { n: "Windows PowerShell ISE", d: "기본 앱 · 스크립트 편집기", c: "#2f5cbb" },
    NOTEPAD,
  ],
  csv: [
    { n: "스프레드시트", d: "기본 앱 · 표 편집기", c: GREEN },
    NOTEPAD,
  ],
  xlsx: [{ n: "스프레드시트", d: "기본 앱 · 표 편집기", c: GREEN }],
  png: [
    { n: "사진 뷰어", d: "기본 앱 · 이미지 보기", c: AMBER },
    { n: "그림판", d: "이미지 편집", c: "#8a857c" },
  ],
  jpg: [{ n: "사진 뷰어", d: "기본 앱 · 이미지 보기", c: AMBER }],
  pdf: [
    { n: "PDF 뷰어", d: "기본 앱 · 문서 보기", c: "#c04a4a" },
    { n: "웹 브라우저", d: "PDF 열기 지원", c: BLUE },
  ],
  har: [
    { n: "웹 브라우저", d: "기본 앱 · 네트워크 로그 분석", c: BLUE },
    NOTEPAD,
  ],
  html: [
    { n: "웹 브라우저", d: "기본 앱 · 스크립트까지 실행", c: BLUE },
    VSCODE,
    NOTEPAD,
  ],
  htm: [
    { n: "웹 브라우저", d: "기본 앱 · 스크립트까지 실행", c: BLUE },
    VSCODE,
    NOTEPAD,
  ],
  txt: [{ ...NOTEPAD, d: "기본 앱 · Windows 기본 텍스트 편집기" }, VSCODE],
  log: [{ ...NOTEPAD, d: "기본 앱 · Windows 기본 텍스트 편집기" }, VSCODE],
};

export function appsFor(ext: string): AppChoice[] {
  return APPS[ext] ?? [{ ...NOTEPAD, d: "기본 앱 · Windows 기본 텍스트 편집기" }];
}

/**
 * 파일 이름이나 경로의 확장자(소문자). **마지막 이름에서만** 찾는다 — `v1.2 배포/노트` 의 점은 폴더
 * 이름의 것이지 확장자가 아니다.
 */
export function extOf(path: string): string {
  const parts = (path.split(/[\\/]/).pop() ?? "").split(".");
  return parts.length > 1 ? (parts.pop() as string).toLowerCase() : "";
}

export function extStyle(ext: string): { fg: string; bg: string } {
  // 보라는 AI 전용이라 마크다운은 청록(브레인스토밍 가지 색 `#3f8ea3` 계열)으로.
  if (ext === "md") return { fg: "#2f6f80", bg: "#e8f3f5" };
  // 내장 뷰어가 있는 나머지 한 종류 — 마크다운과 구분되는 색을 준다.
  if (ext === "html" || ext === "htm") return { fg: "#8f5d17", bg: "#fbf3e6" };
  if (["json", "ts", "tsx", "js", "sql", "ps1", "rs", "py"].includes(ext))
    return { fg: "#2f5cbb", bg: "#eef3fd" };
  if (["csv", "xlsx", "tsv"].includes(ext)) return { fg: "#256b47", bg: "#e9f4ee" };
  return { fg: "#6a665e", bg: "#f0ede7" };
}

/**
 * [되돌리기] 를 누를 수 있는 시간 — 토스트의 카운트다운 · 미뤄 둔 삭제 · 미뤄 둔 위키 반영이 같은
 * 값을 쓴다. 마우스를 올린 동안은 카운트다운이 멈추므로 실제로는 그보다 길 수 있다.
 */
export const UNDO_MS = 6000;
/** 단추 없는 토스트가 떠 있는 시간. */
export const TOAST_MS = 2800;

/** 토스트의 점 색 — `toast(...)` 의 셋째 인자. */
export const TOAST = {
  info: "#6a9ff0",
  ok: "#5fbf8d",
  warn: "#e0a955",
  danger: "#e0705a",
  violet: "#a78bfa",
  muted: "#a8a29a",
} as const;
