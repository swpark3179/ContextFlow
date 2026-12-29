/** Typed wrappers over the Rust commands in src-tauri/src/lib.rs. */
import { Channel, invoke } from "@tauri-apps/api/core";
import type { DayEntry } from "./daylog";
import type { InlineCount, InlineTemplate } from "./inline";
import type { DayWork, WorkCategory } from "./worklog";
import type { FileEntry } from "./tree";
import type {
  AiSettings,
  EnvDraft,
  FabrixConfig,
  ModelSlots,
  ModelsResult,
  ProbeReport,
  PromptPack,
  RunArgs,
  RunEvent,
} from "./ai";

export { Channel };

export interface TaskMeta {
  id: string;
  title: string;
  status: string;
  tags: string[];
  /** `프로젝트/ContextFlow` 처럼 `/` 로 이은 1~3단계. `null` = 미분류. 백엔드가 정규화해 준다. */
  category: string | null;
  created: string;
  updated: string;
  parentTask: string | null;
  templateRef: string | null;
  completedAt: string | null;
  archived: boolean | null;
  archivedAt: string | null;
  runs: number;
  /** 사용자가 끌어 정한 자리. `null` = 아직 손대지 않았고, 그때는 최근 수정순이다. */
  order: number | null;
  /**
   * 업무 리스트의 강조. 진행 중일 때만 뜻이 있다 — 보류 중에는 값이 남아도 칠하지 않고, 완료 · 보관하면
   * 백엔드가 지운다(`vault::set_highlight`).
   */
  highlight: boolean;
  folder: string;
  relFolder: string;
  indexPath: string;
  tagline: string;
}

export interface TemplateRun {
  date: string;
  text: string;
}

export interface TemplateMeta {
  id: string;
  name: string;
  desc: string;
  /** `note` = `Templates/<id>.md` 한 장, `folder` = `Templates/<id>/` 폴더 통째. */
  kind: "note" | "folder";
  path: string;
  relPath: string;
  uses: number;
  last: string;
  saved: number;
  runs: TemplateRun[];
  /**
   * 기본 카테고리 — 이 템플릿으로 새 업무를 만들면 카테고리 칸에 미리 채운다. 노트는 `<id>.md`, 폴더는
   * `<id>/index.md` 의 frontmatter 에 있다(폴더에 index.md 가 없으면 `null`). 카테고리 경로를 바꾸거나
   * 해제하면 백엔드가 같이 고친다. `null` = 없음.
   */
  category: string | null;
}

export interface DeletePreview {
  files: number;
  dirs: number;
}

export interface ImportResult {
  added: string[];
  fellBackToCopy: string[];
}

export interface ExportResult {
  /** 바탕화면에 실제로 만들어진 이름 — 같은 이름이 있으면 `name (2).ext` 가 된다. */
  name: string;
  /** 심볼릭 링크를 요청했지만 권한이 없어 복사로 처리했다. */
  fellBackToCopy: boolean;
}

export interface OpenOutcome {
  /**
   * `unregistered` = 노트가 Obsidian 에 등록된 어느 vault 에도 들어 있지 않아 URL 을
   * 쏘지 않고 탐색기로 열었다. 이때 `detail` 은 등록해야 할 Vault 루트 경로다.
   */
  opened: "obsidian" | "explorer" | "unregistered";
  detail: string;
  /** `unregistered` 일 때 Obsidian 이 아는 vault 경로들 — 어느 경로와 어긋났는지 보여 준다. */
  known?: string[];
}

export interface VaultStatus {
  /** Obsidian 의 vault 목록 자체를 읽었는지. false 면 `registered` 는 판단하지 않은 값이다. */
  registryFound: boolean;
  registered: boolean;
  vaultName: string | null;
  /** Obsidian 이 아는 vault 경로들. */
  known: string[];
}

export interface RecCandidate {
  id: string;
  title: string;
  tags: string[];
  path: string;
  date: string;
  text: string;
}

export interface ClusterItem {
  id: string;
  date: string;
  title: string;
  path: string;
  sim: number;
}

export interface Recommendation {
  id: string;
  sim: number;
  title: string;
  path: string;
  cluster: ClusterItem[] | null;
  /** AI 가 단 추천 근거 한 줄. 로컬 엔진은 없다. */
  reason?: string;
}

export interface RecommendResult {
  /** `"local"` (로컬 유사도) 또는 추천을 만든 AI 에이전트의 id. */
  engine: string;
  note: string;
  items: Recommendation[];
}

export interface AppError {
  kind: string;
  message: string;
}

/** Commands reject with the serialised `AppError`; normalise it to a string. */
export function errMessage(e: unknown): string {
  if (typeof e === "string") return e;
  if (e && typeof e === "object" && "message" in e) return String((e as AppError).message);
  return String(e);
}

export function errKind(e: unknown): string {
  if (e && typeof e === "object" && "kind" in e) return String((e as AppError).kind);
  return "unknown";
}

// -- settings ---------------------------------------------------------------

export const loadSettings = () => invoke<unknown>("load_settings");
export const saveSettings = (value: unknown) => invoke<void>("save_settings", { value });
export const defaultVaultRoot = () => invoke<string>("default_vault_root");

// -- vault ------------------------------------------------------------------

export const initVault = (root: string, seed: boolean) =>
  invoke<void>("init_vault", { root, seed });
export const scanVault = (root: string) => invoke<TaskMeta[]>("scan_vault", { root });
export const createTask = (
  root: string,
  title: string,
  summary: string,
  tags: string[],
  template: string | null,
  category: string | null,
) => invoke<TaskMeta>("create_task", { root, title, summary, tags, template, category });
export const renameTask = (root: string, folder: string, title: string) =>
  invoke<TaskMeta>("rename_task", { root, folder, title });
export const setTaskStatus = (root: string, folder: string, status: string) =>
  invoke<TaskMeta>("set_task_status", { root, folder, status });
/** 켜기는 진행 중인 업무에만 받는다. `updated` 는 바뀌지 않는다 — 표시는 작업이 아니다. */
export const setTaskHighlight = (root: string, folder: string, on: boolean) =>
  invoke<TaskMeta>("set_task_highlight", { root, folder, on });
export const appendTaskRun = (root: string, folder: string, text: string) =>
  invoke<TaskMeta>("append_task_run", { root, folder, text });
/** `folders` 는 원하는 **최종 순서 전체**다. 값 계산과 최소 쓰기는 Rust 가 한다. */
export const reorderTasks = (root: string, folders: string[]) =>
  invoke<TaskMeta[]>("reorder_tasks", { root, folders });
export const clearTaskOrder = (root: string) => invoke<TaskMeta[]>("clear_task_order", { root });
export const setTaskArchived = (
  root: string,
  folder: string,
  archived: boolean,
  mode: string,
  reopen: boolean,
) => invoke<TaskMeta>("set_task_archived", { root, folder, archived, mode, reopen });
export const mergeTasks = (root: string, primary: string, sources: string[], mode: string) =>
  invoke<TaskMeta>("merge_tasks", { root, primary, sources, mode });

export interface AbsorbResult {
  /** 편입을 받은 업무의 새 메타데이터. */
  task: TaskMeta;
  /** 편입된 폴더의 **받는 업무 폴더 기준** 상대 경로 — 폴더이므로 `/` 로 끝난다. */
  rel: string;
  /** 편입된 업무의 제목. */
  title: string;
}

/**
 * 업무 하나를 다른 업무의 하위 폴더로 옮긴다(편입). `name` 을 생략하면 원본 폴더
 * 이름 그대로 들어간다. 실패하면 아무것도 옮기지 않고, 사유에 막은 파일 이름이 실린다.
 */
export const absorbTask = (
  root: string,
  source: string,
  target: string,
  name?: string | null,
) => invoke<AbsorbResult>("absorb_task", { root, source, target, name: name ?? null });

export interface SplitResult {
  /** 갈라져 나온 새 업무. */
  task: TaskMeta;
  /** 실제로 옮겨진 최상위 항목들. 폴더는 `/` 로 끝난다. */
  moved: string[];
}

/**
 * 업무를 둘로 나눈다 — 고른 **최상위** 항목을 새 업무로 옮긴다. 폴더를 고르면 그 아래는
 * 통째로 따라온다. 하나라도 실패하면 옮긴 것을 되돌린 뒤 오류가 온다.
 */
export const splitTask = (
  root: string,
  source: string,
  title: string,
  summary: string,
  tags: string[],
  items: string[],
  category: string | null,
) => invoke<SplitResult>("split_task", { root, source, title, summary, tags, items, category });

/** 카테고리를 지정하지 못한 업무 하나. 나머지는 그대로 진행된다. */
export interface CategoryIssue {
  folder: string;
  title: string;
  reason: string;
}

export interface CategoryChange {
  /** 지정한 뒤 새로 읽은 업무 목록 전체. */
  tasks: TaskMeta[];
  /** `index.md` 를 실제로 고쳐 쓴 폴더 — 이미 같은 값이던 업무는 빠진다. */
  changed: string[];
  failed: CategoryIssue[];
}

/**
 * 여러 업무에 카테고리 하나를 지정한다(`null` = 해제). 값은 한 번 검증하고, 업무마다의
 * 실패는 `failed` 로 모은다. `updated` 는 바뀌지 않는다 — 정리는 작업이 아니다.
 */
export const setTaskCategory = (root: string, folders: string[], category: string | null) =>
  invoke<CategoryChange>("set_task_category", { root, folders, category });
/**
 * 카테고리 `from`(키 — 하위 포함)의 경로를 `to` 로 바꾼다(`null` = 최상위로 올리기). 쓰기 전에
 * 전부 검사해 한 건이라도 규칙을 어기면 아무것도 쓰지 않는다. 이미 있는 카테고리와 합쳐지면
 * `allowMerge` 없이는 `already_exists` 로 거절한다.
 *
 * `only` 는 다시 시도할 업무 폴더다 — 그 사이 카테고리가 바뀐 업무는 건너뛰므로, 이미 옮긴
 * 업무를 두 번 옮기지 않는다.
 */
export const moveCategory = (
  root: string,
  from: string,
  to: string | null,
  allowMerge: boolean,
  only?: string[],
) => invoke<CategoryChange>("move_category", { root, from, to, allowMerge, only: only ?? null });
/** 카테고리 `from`(키 — 하위 포함)의 업무를 모두 미분류로 돌린다. `only` 는 `moveCategory` 와 같다. */
export const clearCategory = (root: string, from: string, only?: string[]) =>
  invoke<CategoryChange>("clear_category", { root, from, only: only ?? null });
/**
 * 업무 폴더를 통째로 지운다. 파일을 하나도 붙이지 않은 업무를 완료했을 때만 부르며,
 * 제목과 내용은 그 전에 오늘의 한일에 적어 둔다(`useStore.logAndDiscard`).
 */
export const discardTask = (root: string, folder: string) =>
  invoke<void>("discard_task", { root, folder });
/**
 * [업무 삭제] — 업무 폴더를 통째로 지운다(휴지통을 거치지 않는다). 열려 있는 파일이 있으면
 * 아무것도 지우지 않고 `locked` 로 실패한다(`vault::delete_task`).
 */
export const deleteTask = (root: string, folder: string) =>
  invoke<void>("delete_task", { root, folder });

// -- files ------------------------------------------------------------------

export const readTextFile = (path: string) => invoke<string>("read_text_file", { path });
export const writeTextFile = (path: string, content: string) =>
  invoke<void>("write_text_file", { path, content });
export const listTaskFiles = (folder: string) => invoke<FileEntry[]>("list_task_files", { folder });
export const createTaskFile = (folder: string, rel: string) =>
  invoke<string>("create_task_file", { folder, rel });
/**
 * 붙여넣은 이미지를 노트(`note`, 업무 폴더 기준) 옆에 저장하고 파일 이름을 돌려준다.
 * 바이트는 본문 그대로 가고(JSON 배열로 부풀리지 않는다) 나머지는 머리글로 간다 —
 * 머리글에는 ASCII 만 실리므로 한글 경로를 퍼센트 인코딩한다.
 */
export const savePastedImage = (folder: string, note: string, ext: string, bytes: Uint8Array) =>
  invoke<string>("save_pasted_image", bytes, {
    headers: {
      "x-cf-folder": encodeURIComponent(folder),
      "x-cf-note": encodeURIComponent(note),
      "x-cf-ext": ext,
    },
  });
/** 업무 보드에 붙여넣은 그림을 Vault 최상위 `업무 보드 이미지/` 에 저장하고 Vault 기준 경로를 돌려준다. */
export const BOARD_IMAGE_DIR = "업무 보드 이미지";
export const saveBoardImage = (vault: string, ext: string, bytes: Uint8Array) =>
  invoke<string>("save_pasted_image", bytes, {
    headers: {
      "x-cf-folder": encodeURIComponent(vault),
      "x-cf-note": encodeURIComponent("업무 보드.canvas"),
      "x-cf-ext": ext,
      "x-cf-dir": encodeURIComponent(BOARD_IMAGE_DIR),
    },
  });
export const createTaskDir = (folder: string, rel: string) =>
  invoke<string>("create_task_dir", { folder, rel });
export const previewDelete = (folder: string, rel: string) =>
  invoke<DeletePreview>("preview_delete", { folder, rel });
export const deleteTaskPath = (folder: string, rel: string) =>
  invoke<void>("delete_task_path", { folder, rel });
export const importIntoTask = (
  folder: string,
  target: string,
  sources: string[],
  mode: string,
) => invoke<ImportResult>("import_into_task", { folder, target, sources, mode });
/** 업무 폴더 안에서 옮긴다. 새 상대 경로를 돌려주며, 폴더는 입력과 같이 `/` 로 끝난다. */
export const moveTaskPath = (folder: string, rel: string, targetDir: string) =>
  invoke<string>("move_task_path", { folder, rel, targetDir });
/** 업무 폴더 안에서 이름만 바꾼다. 새 상대 경로를 돌려주며, 폴더는 `/` 로 끝난다. */
export const renameTaskPath = (folder: string, rel: string, name: string) =>
  invoke<string>("rename_task_path", { folder, rel, name });
export const exportToDesktop = (folder: string, rel: string, mode: string) =>
  invoke<ExportResult>("export_to_desktop", { folder, rel, mode });

// -- snapshots --------------------------------------------------------------

export const loadSnapshot = (folder: string) =>
  invoke<Record<string, unknown> | null>("load_snapshot", { folder });
export const saveSnapshot = (folder: string, value: unknown) =>
  invoke<void>("save_snapshot", { folder, value });

// -- backup -----------------------------------------------------------------

/** 백업 파일 안의 `manifest.json`(`backup.rs` 의 `Manifest`). */
export interface BackupManifest {
  format: string;
  version: number;
  appVersion: string;
  createdAt: string;
  /** 백업한 PC 의 Vault 경로. */
  sourceVault: string;
  includes: {
    vault: boolean;
    dayLog: boolean;
    ai: boolean;
    aiKeys: boolean;
    iwms: boolean;
    prompts: boolean;
    settings: boolean;
  };
  counts: { files: number; bytes: number; tasks: number; archived: number; dayEntries: number; templates: number };
  links: { path: string; target: string }[];
  warnings: string[];
}

export interface BackupProgress {
  done: number;
  total: number;
}

export interface RestoreReport {
  vault: string;
  files: number;
  /** 이 PC 의 지금 파일을 옮겨 둔 폴더. */
  aside: string | null;
  replaced: number;
  keptKeys: boolean;
  rebased: number;
  linksFailed: { path: string; target: string }[];
  warnings: string[];
}

export const createBackup = (vault: string, dest: string, aiKeys: boolean, onProgress: Channel<BackupProgress>) =>
  invoke<BackupManifest>("create_backup", { vault, dest, aiKeys, onProgress });
export const inspectBackup = (src: string) => invoke<BackupManifest>("inspect_backup", { src });
export const restoreBackup = (src: string, vault: string, onProgress: Channel<BackupProgress>) =>
  invoke<RestoreReport>("restore_backup", { src, vault, onProgress });

// -- shell ------------------------------------------------------------------

export const openPathDefault = (path: string) => invoke<void>("open_path_default", { path });
export const openPathWithDialog = (path: string) => invoke<void>("open_path_with_dialog", { path });
export const openPathWithApp = (exe: string, path: string) =>
  invoke<void>("open_path_with_app", { exe, path });
export const revealPath = (path: string) => invoke<void>("reveal_path", { path });
export const obsidianAvailable = () => invoke<boolean>("obsidian_available");
export const openInObsidian = (root: string, path: string) =>
  invoke<OpenOutcome>("open_in_obsidian", { root, path });
export const obsidianVaultStatus = (root: string) =>
  invoke<VaultStatus>("obsidian_vault_status", { root });

// -- templates & archive ----------------------------------------------------

export const scanTemplates = (root: string) => invoke<TemplateMeta[]>("scan_templates", { root });
/** `category` 는 기본 카테고리다(`null` = 없음). */
export const createTemplate = (
  root: string,
  name: string,
  desc: string,
  sections: string,
  category: string | null,
) => invoke<string>("create_template", { root, name, desc, sections, category });
/**
 * 폴더 하나를 통째로 표준 패턴으로 등록한다. 원본은 Vault 밖이어도 되며 복사해 온다. `category` 는
 * 늘 그 값으로 쓴다 — `null` 이면 업무 폴더에서 따라온 `category:` 를 지운다(보이지 않는 기본값이
 * 남지 않게).
 */
export const createTemplateFromFolder = (
  root: string,
  name: string,
  desc: string,
  source: string,
  category: string | null,
) => invoke<string>("create_template_from_folder", { root, name, desc, source, category });
/**
 * 템플릿의 기본 카테고리를 고쳐 쓴다(`null` = 해제). 값은 백엔드가 정규화한다. 잘못된 id 는 `invalid`,
 * 없는 템플릿은 `not_found`.
 */
export const setTemplateCategory = (root: string, id: string, category: string | null) =>
  invoke<void>("set_template_category", { root, id, category });
/**
 * 보관함 MOC 를 다시 쓴다. 보관한 업무가 없고 파일도 없으면 만들지 않는데, `force` 면 그래도
 * 만든다 — 사용자가 직접 열 때 열 노트가 있어야 한다.
 */
export const writeArchiveMoc = (root: string, archiveDays: number, force = false) =>
  invoke<string>("write_archive_moc", { root, archiveDays, force });

/** 카테고리 허브 자동 갱신의 결과(src-tauri/src/hub.rs `HubReport`). */
export interface HubReport {
  /** 바이트가 바뀌어 실제로 쓴 허브 수. */
  written: number;
  /** 지운 표식 있는 옛 허브 수(카테고리가 사라졌거나 철자가 바뀌었다). */
  removed: number;
  /**
   * 같은 자리에 표식 없는 노트가 있거나 읽지 못해 쓰지 않은 허브 — Vault 기준 `/` 경로, 정렬됨.
   * 읽지 못한 것은 앱이 쓴 허브일 수도 있다(권한 · 다른 프로그램이 잡고 있음 · 같은 이름의 폴더).
   */
  conflicts: string[];
}

/**
 * `_index/카테고리.md` · `_index/카테고리/` 의 허브 노트를 다시 쓴다(자동 갱신). 카테고리를 한 번도
 * 쓰지 않은 Vault 에는 만들지 않는다. 바이트가 같은 허브는 건드리지 않는다.
 */
export const writeCategoryHubs = (root: string, archDays: number) =>
  invoke<HubReport>("write_category_hubs", { root, archDays });
/**
 * 허브 하나를 열기 위해 모든 허브를 쓰고 그 절대 경로를 돌려준다. `key` 는 `null` = 전체 허브,
 * `""` = 미분류, 그 밖은 카테고리 키(`keyOf`)다. 업무가 없는 노드면 `not_found`, 그 허브가
 * `conflicts` 에 들면(자리에 표식 없는 노트가 있거나 읽지 못함) `already_exists` 로 거절한다.
 */
export const categoryHubPath = (root: string, archDays: number, key: string | null) =>
  invoke<string>("category_hub_path", { root, archDays, key });

// -- recommendation ---------------------------------------------------------

/**
 * 로컬 유사도 추천. AI 경로가 없거나 실패했을 때의 폴백이며 언제나 동작한다.
 *
 * `maxItems` 를 생략하면 화면용 3건. AI 경로는 후보를 추리는 1차 필터로도 이 커맨드를
 * 쓰면서 더 큰 값을 준다.
 */
export const recommendTasks = (
  query: string,
  candidates: RecCandidate[],
  threshold: number,
  maxItems?: number,
) => invoke<RecommendResult>("recommend_tasks", { query, candidates, threshold, maxItems });

// -- 인라인 템플릿 (today.db v3) -------------------------------------------

export const inlineTemplates = (vault: string) => invoke<InlineTemplate[]>("inline_templates", { vault });
export const saveInlineTemplate = (vault: string, template: InlineTemplate) =>
  invoke<InlineTemplate>("save_inline_template", { vault, template });
/** 기록이 있으면 거절한다(보관하라는 사유). */
export const deleteInlineTemplate = (vault: string, id: string) => invoke<void>("delete_inline_template", { vault, id });
/** 템플릿으로 한 줄 남긴다 — 오늘의 한일 자유 항목이 된다. */
/** `body` 는 상세 내용(오늘의 한일 줄의 본문) — 업무 보드의 인라인 카드가 쓴다. 없으면 빈 본문. */
export const recordInline = (
  vault: string,
  day: string,
  at: string,
  tplId: string,
  title: string,
  vals: Record<string, string>,
  body?: string,
) => invoke<DayEntry>("record_inline", { vault, day, at, tplId, title, vals, body: body ?? null });
/**
 * 템플릿으로 남긴 줄의 내용 · 칸 값 · 본문을 고친다. 날짜 · 시각 · 그날 목록의 순서는 그대로다. 지워진 줄이면
 * `not_found` 로 실패한다.
 */
export const editInlineEntry = (id: number, title: string, vals: Record<string, string>, body: string) =>
  invoke<DayEntry>("edit_inline_entry", { id, title, vals, body });
export const inlineCounts = (vault: string) => invoke<InlineCount[]>("inline_counts", { vault });
export const inlineRecords = (vault: string, tplId: string, limit?: number) =>
  invoke<DayEntry[]>("inline_records", { vault, tplId, limit: limit ?? null });
/** 템플릿별 기록 대장을 위키(`Wiki/ledgers/`)에 쓴다. 바뀐 파일 수. */
export const syncInlineLedgers = (vault: string) => invoke<number>("sync_inline_ledgers", { vault });

// -- AI 연결 (FabriX Chat API) ----------------------------------------------

export const getAiSettings = () => invoke<AiSettings>("get_ai_settings");
/** `null` · 빈 엔드포인트 = 연결 해제. 모델 캐시는 백엔드가 소유하므로 `models` 는 보내지 않아도 된다. */
export const setFabrixConfig = (config: FabrixConfig | null) =>
  invoke<AiSettings>("set_fabrix_config", { config });
export const setAiSlots = (slots: ModelSlots) => invoke<AiSettings>("set_ai_slots", { slots });
/** 빈 `value` = 그 기능의 기본 슬롯으로. */
export const setAiFeature = (feature: string, value: string) =>
  invoke<AiSettings>("set_ai_feature", { feature, value });
export const dismissAiNotice = (id: string) => invoke<AiSettings>("dismiss_ai_notice", { id });

/** 모델 목록. `force` 가 아니면 캐시를 먼저 쓴다. */
export const fabrixModels = (force = false) => invoke<ModelsResult>("fabrix_models", { force });
/** 연결 테스트 — 모델 목록(경로 · 인증) → 짧은 질의(모델 · 응답). */
export const fabrixProbe = (model?: string) => invoke<ProbeReport>("fabrix_probe", { model: model ?? null });
/** `.env` 파일의 `FABRIX_*` 값을 초안으로 읽는다(저장하지 않는다). */
export const fabrixImportEnv = (path: string) => invoke<EnvDraft>("fabrix_import_env", { path });
/** 설정되어 있는 `FABRIX_*` 환경변수 이름(값은 오지 않는다). */
export const fabrixEnvKeys = () => invoke<string[]>("fabrix_env_keys");

// -- 프롬프트 팩 -----------------------------------------------------------

export const listPromptPacks = () => invoke<PromptPack[]>("list_prompt_packs");
export const promptDirPath = () => invoke<string>("prompt_dir_path");
export const openPromptDir = () => invoke<void>("open_prompt_dir");
export const setPromptHook = (stage: string, files: string[]) =>
  invoke<AiSettings>("set_prompt_hook", { stage, files });

// -- AI 실행 ---------------------------------------------------------------

/** `runId` 를 즉시 돌려주고 `onEvent` 로 스트리밍한다. */
export const runAgent = (args: RunArgs, onEvent: Channel<RunEvent>) =>
  invoke<string>("run_agent", { args, onEvent });
export const cancelRun = (runId: string) => invoke<void>("cancel_run", { runId });

// -- 웹 검색 (PC 의 브라우저) -------------------------------------------------
//
// Rust 는 `src-tauri/src/browser.rs`. 브라우저는 전용 프로필로 띄워 DevTools 프로토콜로
// 조종하고, 할 수 있는 일은 검색 결과 읽기와 결과 페이지 본문 읽기 둘뿐이다.

export type WebEngine = "google" | "bing" | "duckduckgo" | "naver";

/** `system` = OS 프록시 설정을 따름 · `manual` = 직접 지정 · `direct` = 프록시 없이. */
export type WebProxyMode = "system" | "manual" | "direct";

/** Rust `ProxyOptions` 와 1:1. 브라우저를 띄울 때의 인자라, 바꾸면 다음 검색에서 다시 띄운다. */
export interface ProxyOptions {
  mode: WebProxyMode;
  /** `manual` 의 프록시 — `host:port` 나 `http://host:port`. */
  server: string;
  /** 프록시 없이 바로 갈 주소들 — 줄 · 쉼표 · 세미콜론으로 나눈다. 호스트 단위로만 고른다. */
  bypass: string;
}

/** Rust `BrowserOptions` 와 1:1 — 설정(`settings.json`)의 웹 검색 항목에서 만든다. */
export interface BrowserOptions {
  /** 직접 지정한 실행 파일. 비우면 Chrome → Edge → PATH 순으로 찾는다. */
  path: string | null;
  show: boolean;
  engine: WebEngine;
  proxy: ProxyOptions;
}

export interface BrowserInfo {
  path: string | null;
  name: string | null;
  source: "custom" | "auto" | "not-found";
  running: boolean;
}

export interface WebResult {
  title: string;
  url: string;
  snippet: string;
}

export interface SerpResult {
  query: string;
  engine: string;
  url: string;
  results: WebResult[];
}

export interface WebPage {
  url: string;
  finalUrl: string;
  title: string;
  text: string;
  truncated: boolean;
}

export const browserDetect = (path: string | null) => invoke<BrowserInfo>("browser_detect", { path });
export const webSearch = (opts: BrowserOptions, query: string) =>
  invoke<SerpResult>("web_search", { opts, query });
export const webRead = (opts: BrowserOptions, url: string) => invoke<WebPage>("web_read", { opts, url });
export const browserClose = () => invoke<void>("browser_close");
/** 프록시 설정이 브라우저에 넘어갈 인자. 주소가 틀리면 그 사유로 실패한다(띄우지는 않는다). */
export const browserProxyArgs = (proxy: ProxyOptions) => invoke<string[]>("browser_proxy_args", { proxy });

/** 웹 주소를 사용자의 기본 브라우저로 연다(AI 가 조종하는 전용 창이 아니라). */
export async function openWebUrl(url: string): Promise<void> {
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  await openUrl(url);
}

export interface SearchHit {
  folder: string;
  snippet: string;
}

export const searchFullText = (root: string, query: string) =>
  invoke<SearchHit[]>("search_full_text", { root, query });

export const pathExists = (path: string) => invoke<boolean>("path_exists", { path });

// -- 오늘의 한일 -------------------------------------------------------------
//
// 저장소는 `~/.contextflow/today.db` 이고 Rust 쪽은 `src-tauri/src/daylog.rs` 다.
// 실패를 삼키는 쪽은 여기가 아니라 부르는 자리다 — 업무를 손댈 때의 기록은 스토어가
// 조용히 흘리고(파일 저장마다 경고가 뜨면 안 된다), 사용자가 직접 연 팝업에서는 보여야 한다.

export interface DaySummary {
  day: string;
  count: number;
}

/** 그 날짜의 기록을 최신 먼저. */
export const dayEntries = (vault: string, day: string) =>
  invoke<DayEntry[]>("day_entries", { vault, day });

/** 기록이 있는 날짜와 건수를 최신 먼저. `from`/`to` 는 양끝을 포함한다. */
export const dayIndex = (vault: string, from: string, to: string) =>
  invoke<DaySummary[]>("day_index", { vault, from, to });

/**
 * 기록 한 줄을 올린다. `folder` 가 있으면 같은 날 같은 업무는 한 줄로 접히고 시각만 새로
 * 적힌다. `body` 를 `null` 로 주면 **기존 내용을 건드리지 않는다** — 업무를 다시 손댔다고
 * 팝업에서 적어 둔 내용이 지워지면 안 된다.
 */
export const noteDayEntry = (
  vault: string,
  day: string,
  at: string,
  folder: string | null,
  title: string,
  body: string | null,
  sub: string | null = null,
) => invoke<DayEntry>("note_day_entry", { vault, day, at, folder, title, body, sub });

/** 업무 · 서브업무마다 `before` 이전 가장 최근의 기록 날짜. 업무 줄이면 `sub` 가 `null`. */
export interface LastDay {
  folder: string;
  sub: string | null;
  day: string;
}
export const lastEntryDays = (vault: string, before: string) =>
  invoke<LastDay[]>("last_entry_days", { vault, before });

/** 주어진 기록 id 중 아직 지워지지 않은 것. */
export const liveEntryIds = (ids: number[]) => invoke<number[]>("live_entry_ids", { ids });

/** 팝업에서 제목과 내용을 고친다. 그날 목록의 순서는 바뀌지 않는다. */
export const editDayEntry = (id: number, title: string, body: string) =>
  invoke<DayEntry>("edit_day_entry", { id, title, body });

/** 기록 한 줄을 지운다. 이미 없는 줄이어도 오류가 아니다. */
export const removeDayEntry = (id: number) => invoke<void>("remove_day_entry", { id });

/** 한 줄의 카테고리 · 수행시간. `null` = 미정으로 되돌린다. 고친 줄을 돌려준다. */
export const setDayWork = (entryId: number, work: DayWork | null) =>
  invoke<DayEntry>("set_day_work", { entryId, work });

/** 업무 유형 하나(`src-tauri/src/worktype.rs`) — 업무 리포트가 카테고리 아래에서 일을 나누는 이름. */
export interface WorkType {
  id: number;
  name: string;
}

/** 기간의 한 줄 — 기록에 업무 단위와 유형을 붙인 것. */
export interface RangeRow extends DayEntry {
  /** 같은 업무인지 가르는 키. 뜻을 읽지 말고 같은지만 본다. */
  unit: string;
  /** `null` = 미분류. 인라인 템플릿 줄은 늘 `null` 이다(템플릿이 곧 유형이다). */
  typeId: number | null;
  typeSource: "ai" | "user" | null;
}

export interface DayRange {
  /** 오래된 것부터. */
  rows: RangeRow[];
  /** 이 Vault 에서 쓰는 유형 전부 — 기간 밖의 것도 있다. */
  types: WorkType[];
}

/** 기간의 기록 전부(양끝 포함)와 업무 유형. */
export const dayRange = (vault: string, from: string, to: string) =>
  invoke<DayRange>("day_range", { vault, from, to });

/**
 * 업무마다 유형을 정한다 — 그 업무의 줄 아무거나 하나(`entryId`)로 가리키면 줄 전부에 적힌다. `name` 이 `null` 이면
 * 미분류로 되돌린다. `source` 가 `ai` 면 사용자가 정한 업무는 건너뛴다. 바뀐 업무 수를 돌려준다.
 */
export const assignWorkTypes = (
  vault: string,
  items: { entryId: number; name: string | null }[],
  source: "ai" | "user",
) => invoke<number>("assign_work_types", { vault, items, source });

/** 유형의 이름을 바꾼다. 이미 있는 이름이면 그 유형으로 합친다. */
export const renameWorkType = (vault: string, id: number, name: string) =>
  invoke<WorkType>("rename_work_type", { vault, id, name });

/** 업무량 카테고리(`~/.contextflow/iwms.json`, `src-tauri/src/worklog.rs`). */
export interface WorkSettings {
  categories: WorkCategory[];
}
export const getWorkSettings = () => invoke<WorkSettings>("get_work_settings");
/** 통째로 바꿔 쓴다. 이름이 빈 카테고리가 있으면 거절한다. 정리된 값을 돌려준다. */
export const saveWorkSettings = (settings: WorkSettings) => invoke<WorkSettings>("save_work_settings", { settings });

/** 업무 폴더 경로가 바뀐 것을 **과거 날짜의 줄까지** 반영한다. */
export const relocateDayEntries = (vault: string, from: string, to: string, title: string) =>
  invoke<void>("relocate_day_entries", { vault, from, to, title });

/** `localStorage` 에 있던 옛 목록을 옮긴다. 부팅 때 한 번만. 옮긴 줄 수를 돌려준다. */
export const importDayLog = (
  vault: string,
  day: string,
  rows: { folder: string; title: string; at: string }[],
) => invoke<number>("import_day_log", { vault, day, rows });

// -- LLM 위키 (src-tauri/src/wiki.rs) ---------------------------------------

/** 페이지 유형. 순서가 색인의 순서다(절차가 맨 앞). */
export type WikiKind = "procedure" | "topic" | "entity" | "source" | "answer" | "ledger";

export interface WikiPageMeta {
  /** `Wiki/` 기준 경로. 예: `procedures/배포 절차.md` */
  path: string;
  /** 확장자를 뺀 파일 이름 — 위키링크의 대상. */
  stem: string;
  kind: WikiKind;
  title: string;
  summary: string;
  tags: string[];
  /** 이 페이지를 뒷받침하는 업무 id. */
  sources: string[];
  created: string;
  updated: string;
  taskId: string | null;
  taskPath: string | null;
  sourceSig: string | null;
  /** 본문에서 나가는 위키링크의 대상. */
  links: string[];
  hash: string;
  /** 소스 페이지: 반영 뒤 사람이 고쳤다 — 재반영이 고친 내용을 유지하며 합친다. */
  edited?: boolean;
  /** 파일 학습의 소스 페이지만: 원본 파일 경로 · 경로 키 · 학습 당시 서명. */
  originPath?: string | null;
  originKey?: string | null;
  originSig?: string | null;
}

/** 학습한 파일 하나의 지금 상태 — `fresh` 그대로 · `stale` 원본이 바뀜 · `gone` 원본이 사라짐. */
export interface WikiFileState {
  key: string;
  path: string;
  page: string;
  title: string;
  sig: string;
  updated: string;
  state: "fresh" | "stale" | "gone";
}

export interface WikiSourceState {
  taskId: string;
  title: string;
  folder: string;
  relFolder: string;
  completedAt: string | null;
  /** `fresh` = 반영됨 · `stale` = 반영 뒤 업무가 바뀜 · `missing` = 아직 반영 안 됨 */
  state: "fresh" | "stale" | "missing";
  page: string | null;
}

export interface WikiStatus {
  dir: string;
  exists: boolean;
  pages: WikiPageMeta[];
  /** 보관된 업무만. */
  tasks: WikiSourceState[];
  orphans: string[];
  moved: string[];
  logTail: string[];
  /** 파일 학습으로 만든 소스 페이지(`wiki_files.rs`). 백엔드는 늘 싣는다 — 옛 시험 fixture 를 위해 선택. */
  files?: WikiFileState[];
}

/** 파일 학습 큐에 넣을 파일 하나(`wiki_scan_paths`). */
export interface LearnFile {
  /** 절대 경로(`/` 구분). */
  path: string;
  name: string;
  /** 고른 폴더 기준 상대 경로(파일을 직접 골랐으면 이름). */
  rel: string;
  size: number;
  kind: "text" | "eml";
  key: string;
  sig: string;
}

export interface LearnScan {
  files: LearnFile[];
  /** 읽지 않은 파일 — 확장자 · 사유별 건수. */
  skipped: { ext: string; count: number; reason: string }[];
  /** 한 번에 넣는 상한(2000개)에서 끊었다. */
  truncated: boolean;
  missing: string[];
}

/** 파일 학습의 원본 번들(`wiki_read_file`). */
export interface WikiFileBundle {
  origin: { path: string; name: string; size: number; modified: string };
  key: string;
  sig: string;
  sourcePath: string;
  sourceStem: string;
  reingest: boolean;
  kind: "text" | "eml";
  text: string;
  chars: number;
  truncated: boolean;
}

export interface WikiSourceFile {
  rel: string;
  chars: number;
  text: string | null;
  truncated: boolean;
  skipped: string | null;
}

export interface WikiSourceBundle {
  task: TaskMeta;
  sig: string;
  sourcePath: string;
  sourceStem: string;
  reingest: boolean;
  files: WikiSourceFile[];
  totalChars: number;
}

export interface WikiPage {
  path: string;
  content: string;
  hash: string;
}

export interface WikiHit {
  path: string;
  stem: string;
  kind: WikiKind;
  title: string;
  summary: string;
  score: number;
  snippet: string;
  /** 일치한 줄(최대 3) — `[글, 일치인가]` 조각. 하이라이트용(`wiki_search.rs`). */
  lines?: [string, boolean][][];
  tags?: string[];
  updated?: string;
}

export interface WikiPageWrite {
  kind: WikiKind;
  title: string;
  body: string;
  summary?: string | null;
  tags?: string[];
  sources?: string[];
  /** 모델에게 보여 준 기존 내용의 해시. 없는데 같은 이름이 있으면 백엔드가 덧붙인다. */
  baseHash?: string | null;
  /** 정정(`correct`)만: 고칠 기존 페이지의 경로. */
  path?: string | null;
}

/** 정정 한 건 — `Wiki/CORRECTIONS.md` 에 남는다. */
export interface WikiCorrectionNote {
  wrong: string;
  right: string;
  reason: string;
}

export interface WikiApplyReq {
  op: "ingest" | "query" | "lint" | "correct" | "learn";
  title: string;
  taskId?: string | null;
  pages: WikiPageWrite[];
  log?: string[];
  correction?: WikiCorrectionNote | null;
  /** 파일 학습(`learn`)의 원본 — 경로와 읽을 때의 서명. */
  origin?: { path: string; sig: string; modified?: string } | null;
}

/** 이전 판 하나(`.history/<stamp>/`). */
export interface WikiHistoryEntry {
  stamp: string;
  at: string;
  size: number;
  hash: string;
}

export interface WikiEditResult {
  path: string;
  stem: string;
  hash: string;
}

export interface WikiApplyResult {
  written: { path: string; stem: string; title: string; action: "created" | "updated" | "appended" }[];
  skipped: { title: string; reason: string }[];
}

export interface WikiLintIssue {
  kind: string;
  path: string;
  detail: string;
}

export const wikiInit = (root: string) =>
  invoke<{ dir: string; seeded: boolean }>("wiki_init", { root });
export const wikiStatus = (root: string, archDays: number) =>
  invoke<WikiStatus>("wiki_status", { root, archDays });
export const wikiReadSource = (root: string, taskId: string) =>
  invoke<WikiSourceBundle>("wiki_read_source", { root, taskId });
export const wikiReadPages = (root: string, paths: string[]) =>
  invoke<WikiPage[]>("wiki_read_pages", { root, paths });
/**
 * 로컬 BM25 검색. `syntax` 를 켜면 질의 문법(`"정확한 구"` · `-제외` · `kind:절차` · `tag:x` · `since:2026-11`)을
 * 읽는다 — 위키 화면의 검색 칸만 켠다. AI 파이프라인은 자연어 질문을 그대로 넣으므로 끈다(기본).
 */
export const wikiSearch = (root: string, query: string, limit?: number, syntax = false) =>
  invoke<WikiHit[]>("wiki_search", { root, query, limit, syntax });

// -- 위키 정정 (`wiki_edit.rs`) — 모두 읽은 본문의 해시가 맞을 때만 쓴다(아니면 `conflict`).

export const wikiEdit = (root: string, path: string, body: string, baseHash: string, summary?: string, reason?: string) =>
  invoke<WikiEditResult>("wiki_edit", { root, path, body, baseHash, summary: summary ?? null, reason: reason ?? null });
export const wikiHistory = (root: string, path: string) => invoke<WikiHistoryEntry[]>("wiki_history", { root, path });
export const wikiHistoryRead = (root: string, stamp: string, path: string) =>
  invoke<string>("wiki_history_read", { root, stamp, path });
/** 지운 페이지를 되살릴 때는 `baseHash` 가 빈 값. */
export const wikiRestore = (root: string, stamp: string, path: string, baseHash: string) =>
  invoke<WikiEditResult>("wiki_restore", { root, stamp, path, baseHash });
export const wikiDelete = (root: string, path: string, baseHash: string, reason?: string) =>
  invoke<void>("wiki_delete", { root, path, baseHash, reason: reason ?? null });
export const wikiRename = (root: string, path: string, baseHash: string, title: string) =>
  invoke<WikiEditResult>("wiki_rename", { root, path, baseHash, title });
export const wikiApply = (root: string, req: WikiApplyReq) =>
  invoke<WikiApplyResult>("wiki_apply", { root, req });
export const wikiRelink = (root: string, archDays: number) =>
  invoke<number>("wiki_relink", { root, archDays });
export const wikiLintLocal = (root: string, archDays: number) =>
  invoke<WikiLintIssue[]>("wiki_lint_local", { root, archDays });
// -- 업무 보드의 요청 분석 (`review.rs`) ------------------------------------------------

/** 요청 분석의 그림 한 장 — 임시 폴더(`~/.contextflow/tmp/review/<회차>/`)에 있다. */
export interface ReviewImageFile {
  name: string;
  mime: string;
  path: string;
  size: number;
  /** 본문에 든 그림(cid · inline). */
  inline: boolean;
}

export interface ParsedMail {
  path: string;
  /** 이 회차의 임시 폴더. */
  dir: string;
  subject: string;
  from: string;
  to: string[];
  cc: string[];
  date: string | null;
  text: string;
  images: ReviewImageFile[];
  attachments: { name: string; mime: string; size: number }[];
}

/** I2T 분석 결과 — `text` 최종 답, `imageAnswer` I2T 의 직접 답. */
export interface ImageAnswer {
  text: string;
  imageAnswer: string;
}

export const reviewParseEml = (path: string) => invoke<ParsedMail>("review_parse_eml", { path });
/** 그림 바이트를 검토 임시 폴더에 둔다. `dir` 를 주면 그 회차에 이어 쓴다. */
export const reviewSaveImage = (bytes: Uint8Array, ext: string, dir?: string | null) =>
  invoke<{ path: string; dir: string }>("review_save_image", bytes, {
    headers: { "x-cf-ext": ext, ...(dir ? { "x-cf-dir": encodeURIComponent(dir) } : {}) },
  });
/** 그림 한 장을 FabriX I2T 로 분석한다. 오류의 `kind` 는 FabriX 분류(`unsupported_image_format` · `content_filter` …). */
export const reviewAnalyzeImage = (path: string, question: string) =>
  invoke<ImageAnswer>("review_analyze_image", { path, question });
export const reviewCleanup = (dir: string) => invoke<void>("review_cleanup", { dir });

/** 첨부 경로에서 찾은 파일 하나 — `kind` 는 확장자로만 가른 형식. */
export type ReviewFileKind = "text" | "eml" | "office" | "image" | "other";
export interface ReviewScanFile {
  path: string;
  /** 첨부 경로 기준 상대 경로(파일을 직접 골랐으면 이름). */
  rel: string;
  name: string;
  size: number;
  kind: ReviewFileKind;
  ext: string;
}
/** 첨부 경로 하나를 펼친 것 — 폴더는 하위까지 이름순. */
export interface ReviewScanRoot {
  path: string;
  name: string;
  isDir: boolean;
  files: ReviewScanFile[];
  truncated: boolean;
  missing: boolean;
}
/** 읽지 못한 까닭 — `drm` 은 짐작이다(사유 글에 그렇게 적혀 있다). */
export type ReviewSkipCode = "drm" | "unsupported" | "too_large" | "empty" | "failed";
export interface ReviewReadOut {
  path: string;
  name: string;
  kind: ReviewFileKind;
  /** 형식 이름(`Word 문서` · `텍스트` …). */
  label: string;
  text: string;
  chars: number;
  truncated: boolean;
  /** 그림 — 검토 임시 폴더로 복사한 것(이미지 분석은 그 안의 파일만 받는다). */
  image: { path: string; dir: string; size: number } | null;
  skip: { code: ReviewSkipCode; reason: string } | null;
}
/** 첨부 경로들을 펼친다(하위 폴더 포함 — 점 폴더 · 빌드 폴더 · 오피스 임시 파일 제외). */
export const reviewScan = (paths: string[]) => invoke<ReviewScanRoot[]>("review_scan", { paths });
/** 파일 하나를 읽는다. 실패 · DRM 은 오류가 아니라 `skip` 으로 온다. `dir` 는 그림을 복사할 검토 임시 회차. */
export const reviewReadFile = (path: string, dir?: string | null) =>
  invoke<ReviewReadOut>("review_read_file", { path, dir: dir ?? null });

/** 고른 파일 · 폴더를 펼쳐 학습할 파일 목록으로(하위 폴더 포함 · 텍스트와 .eml 만). */
export const wikiScanPaths = (paths: string[]) => invoke<LearnScan>("wiki_scan_paths", { paths });
export const wikiReadFile = (root: string, path: string) => invoke<WikiFileBundle>("wiki_read_file", { root, path });
