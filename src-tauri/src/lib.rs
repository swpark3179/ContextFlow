mod ai_settings;
mod backup;
mod browser;
mod category;
mod daylog;
mod eml;
mod error;
mod exec;
mod extract;
mod fabrix;
mod frontmatter;
mod fsops;
mod hub;
mod iwms;
mod prompts;
mod recommend;
mod review;
mod run;
mod shell;
mod snapshot;
mod sse;
mod vault;
mod wiki;
mod wiki_search;
mod wiki_edit;
mod wiki_files;

use ai_settings::{AiSettings, FabrixConfig, ModelSlots};
use error::{AppError, Result};
use serde_json::Value;
use std::path::{Path, PathBuf};
use tauri::Manager;

fn p(s: &str) -> PathBuf {
    PathBuf::from(s)
}

// ---------------------------------------------------------------------------
// AI 데이터 루트
// ---------------------------------------------------------------------------

/// AI 커맨드의 오류 타입. 기존 커맨드는 `kind` 로 분기하는 `AppError` 를 쓰지만 AI
/// 쪽은 사유를 그대로 보여 주는 문자열이면 충분하다. `error::Result` 는 제네릭이
/// 하나뿐이라 여기서 재사용할 수 없어 별칭을 따로 둔다.
type AiResult<T> = std::result::Result<T, String>;

/// AI 연결 설정과 프롬프트 팩이 사는 폴더 — `~/.contextflow/`.
///
/// Vault 는 사용자가 고른 경로에, 앱 설정(`settings.json`)은 Tauri 의 `app_config_dir`
/// 에 있다. AI 쪽만 홈 루트를 쓰는 이유는 **사용자가 직접 파일을 넣는 폴더**
/// (`prompts/`)가 여기 있기 때문이다 — `%APPDATA%` 깊숙한 곳이면 찾지 못한다.
pub(crate) fn app_home() -> AiResult<PathBuf> {
    std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map(|h| PathBuf::from(h).join(".contextflow"))
        .map_err(|_| "홈 디렉터리를 찾을 수 없습니다 (USERPROFILE/HOME 미설정)".to_string())
}


// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

fn settings_path(app: &tauri::AppHandle) -> Result<PathBuf> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| AppError::io(format!("설정 폴더를 찾을 수 없습니다: {}", e)))?;
    std::fs::create_dir_all(&dir)?;
    Ok(dir.join("settings.json"))
}

#[tauri::command]
fn load_settings(app: tauri::AppHandle) -> Result<Value> {
    let path = settings_path(&app)?;
    if !path.is_file() {
        return Ok(Value::Null);
    }
    let text = std::fs::read_to_string(&path)?;
    Ok(serde_json::from_str(&text).unwrap_or(Value::Null))
}

/// 쓰다 끊겨도 설정 파일이 반쯤 남지 않게 바꿔 끼운다(`replace_text`). 깨진 설정은
/// `load_settings` 가 `null` 로 읽어 모든 값이 기본값으로 돌아간다.
#[tauri::command]
fn save_settings(app: tauri::AppHandle, value: Value) -> Result<()> {
    let path = settings_path(&app)?;
    fsops::replace_text(&path, &serde_json::to_string_pretty(&value)?)
}

// ---------------------------------------------------------------------------
// 백업 · 복원 — `backup.rs`
// ---------------------------------------------------------------------------

/// `vault` 는 설정의 Vault 경로 문자열 그대로다(오늘의 한일 키와 같은 모양 — 복원할 때 이것을 새 경로로 바꾼다).
/// Vault 를 통째로 읽고 압축하므로 블로킹 풀에서 돈다.
#[tauri::command]
async fn create_backup(
    app: tauri::AppHandle,
    vault: String,
    dest: String,
    ai_keys: bool,
    on_progress: tauri::ipc::Channel<backup::Progress>,
) -> Result<backup::Manifest> {
    let settings = settings_path(&app)?;
    let home = app_home().map_err(AppError::io)?;
    let version = app.package_info().version.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        backup::create(
            &backup::CreateOptions {
                vault: &vault,
                home: &home,
                settings: &settings,
                dest: Path::new(&dest),
                ai_keys,
                app_version: &version,
            },
            &mut |p| {
                let _ = on_progress.send(p);
            },
        )
    })
    .await
    .map_err(|e| AppError::io(format!("백업이 중단되었습니다: {e}")))?
}

#[tauri::command]
async fn inspect_backup(src: String) -> Result<backup::Manifest> {
    tauri::async_runtime::spawn_blocking(move || backup::inspect(Path::new(&src)))
        .await
        .map_err(|e| AppError::io(format!("백업 파일을 읽지 못했습니다: {e}")))?
}

/// 되살리는 동안 오늘의 한일 저장소를 닫아 둔다(`DayLog::pause`) — 파일을 바꿔 끼우는 사이에 다른 호출이 옛
/// 파일을 다시 열지 않게. 끝나면 프런트가 창을 다시 읽어 모든 것을 새로 불러온다.
#[tauri::command]
async fn restore_backup(
    app: tauri::AppHandle,
    src: String,
    vault: String,
    on_progress: tauri::ipc::Channel<backup::Progress>,
) -> Result<backup::RestoreReport> {
    let settings = settings_path(&app)?;
    let home = app_home().map_err(AppError::io)?;
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let log = app.state::<daylog::DayLog>();
        log.pause();
        let report = backup::restore(
            &backup::RestoreOptions { src: Path::new(&src), vault: &vault, home: &home, settings: &settings, stamp: &stamp },
            &mut |p| {
                let _ = on_progress.send(p);
            },
        );
        log.resume();
        report
    })
    .await
    .map_err(|e| AppError::io(format!("복원이 중단되었습니다: {e}")))?
}

#[tauri::command]
fn default_vault_root(app: tauri::AppHandle) -> Result<String> {
    let docs = app
        .path()
        .document_dir()
        .or_else(|_| app.path().home_dir())
        .map_err(|e| AppError::io(format!("문서 폴더를 찾을 수 없습니다: {}", e)))?;
    Ok(docs.join("ContextFlow Vault").to_string_lossy().replace('\\', "/"))
}

// ---------------------------------------------------------------------------
// Vault
// ---------------------------------------------------------------------------

/// Vault 를 쓸 수 있는 상태로 만든다. 부팅과 Vault 변경 때 모두 지나가는 길목이라
/// HTML 뷰어가 쓰는 `asset:` 스코프도 여기서 연다.
#[tauri::command]
fn init_vault(app: tauri::AppHandle, root: String, seed: bool) -> Result<()> {
    let root = p(&root);
    vault::ensure_layout(&root)?;
    if seed {
        vault::seed_sample(&root)?;
    }
    // 스코프는 정적 설정으로 적을 수 없다 — Vault 경로는 사용자가 고르는 값이다.
    // 실패해도 Vault 자체는 멀쩡하므로 부팅을 막지 않는다. 이 등록이 빠지면 HTML
    // 뷰어의 스크립트 모드만 빈 화면이 되고, 그 자리에서 스크립트를 끄면 srcdoc 으로
    // 그대로 읽을 수 있다.
    if let Err(e) = app.asset_protocol_scope().allow_directory(&root, true) {
        eprintln!("asset 스코프에 Vault 를 등록하지 못했습니다: {e}");
    }
    Ok(())
}

#[tauri::command]
fn scan_vault(root: String) -> Result<Vec<vault::TaskMeta>> {
    vault::scan(&p(&root))
}

#[tauri::command]
fn create_task(
    root: String,
    title: String,
    summary: String,
    tags: Vec<String>,
    template: Option<String>,
    category: Option<String>,
) -> Result<vault::TaskMeta> {
    vault::create_task(
        &p(&root),
        vault::NewTask {
            title: &title,
            summary: &summary,
            tags: &tags,
            template: template.as_deref().filter(|t| !t.is_empty()),
            // 빈 문자열은 정규화가 미분류로 읽는다.
            category: category.as_deref(),
        },
    )
}

#[tauri::command]
fn rename_task(root: String, folder: String, title: String) -> Result<vault::TaskMeta> {
    vault::rename_task(&p(&root), &p(&folder), &title)
}

#[tauri::command]
fn set_task_status(root: String, folder: String, status: String) -> Result<vault::TaskMeta> {
    vault::set_status(&p(&root), &p(&folder), &status)
}

/// 업무 리스트의 강조. 켜기는 진행 중인 업무에만 받는다(`vault::set_highlight`).
#[tauri::command]
fn set_task_highlight(root: String, folder: String, on: bool) -> Result<vault::TaskMeta> {
    vault::set_highlight(&p(&root), &p(&folder), on)
}

#[tauri::command]
fn append_task_run(root: String, folder: String, text: String) -> Result<vault::TaskMeta> {
    vault::append_run(&p(&root), &p(&folder), &text)
}

/// `folders` 는 원하는 최종 순서 전체다. 값 계산은 Rust 가 하고, 실제로 바뀐 노트만 쓴다.
/// 처음 끌 때는 업무 N 개를 하나씩 `fsync` 하며 쓰므로 IPC 스레드를 막지 않게 블로킹 풀에서 돈다.
#[tauri::command]
async fn reorder_tasks(root: String, folders: Vec<String>) -> Result<Vec<vault::TaskMeta>> {
    tauri::async_runtime::spawn_blocking(move || vault::reorder_tasks(&p(&root), &folders))
        .await
        .map_err(|e| AppError::io(format!("순서 저장이 중단되었습니다: {e}")))?
}

/// 순서를 정한 업무 전부에서 `order` 를 지운다 — `reorder_tasks` 와 같은 이유로 블로킹 풀에서 돈다.
#[tauri::command]
async fn clear_task_order(root: String) -> Result<Vec<vault::TaskMeta>> {
    tauri::async_runtime::spawn_blocking(move || vault::clear_task_order(&p(&root)))
        .await
        .map_err(|e| AppError::io(format!("순서 되돌리기가 중단되었습니다: {e}")))?
}

#[tauri::command]
fn set_task_archived(
    root: String,
    folder: String,
    archived: bool,
    mode: String,
    reopen: bool,
) -> Result<vault::TaskMeta> {
    vault::set_archived(&p(&root), &p(&folder), archived, &mode, reopen)
}

/// 파일을 붙이지 않은 업무를 완료했을 때 그 폴더를 지운다. 제목과 메모는 부르는 쪽이
/// 오늘의 한일에 먼저 적어 둔다 — 안전장치는 `vault::discard_task` 에 있다.
#[tauri::command]
fn discard_task(root: String, folder: String) -> Result<()> {
    vault::discard_task(&p(&root), &p(&folder))
}

/// [업무 삭제] — 업무 폴더를 통째로 지운다. 확인은 부르는 쪽 대화상자가 받았다.
#[tauri::command]
fn delete_task(root: String, folder: String) -> Result<()> {
    vault::delete_task(&p(&root), &p(&folder))
}

/// 업무 하나를 다른 업무의 하위 폴더로 옮긴다(편입). `name` 이 비면 원본 폴더 이름 그대로다.
#[tauri::command]
fn absorb_task(
    root: String,
    source: String,
    target: String,
    name: Option<String>,
) -> Result<vault::AbsorbResult> {
    vault::absorb_task(
        &p(&root),
        &p(&source),
        &p(&target),
        name.as_deref().filter(|n| !n.trim().is_empty()),
    )
}

/// 고른 최상위 파일·폴더를 새 업무로 옮긴다(분할). 실패하면 아무것도 옮기지 않는다.
#[tauri::command]
fn split_task(
    root: String,
    source: String,
    title: String,
    summary: String,
    tags: Vec<String>,
    items: Vec<String>,
    category: Option<String>,
) -> Result<vault::SplitResult> {
    vault::split_task(
        &p(&root),
        &p(&source),
        vault::SplitTask {
            title: &title,
            summary: &summary,
            tags: &tags,
            items: &items,
            category: category.as_deref(),
        },
    )
}

/// 여러 업무의 카테고리를 한 번에 지정한다(`None` 이면 해제). 업무마다 index.md 를 읽고
/// 쓰므로 IPC 스레드를 막지 않게 블로킹 풀에서 돈다.
#[tauri::command]
async fn set_task_category(
    root: String,
    folders: Vec<String>,
    category: Option<String>,
) -> Result<category::CategoryChange> {
    tauri::async_runtime::spawn_blocking(move || {
        category::set_category(&p(&root), &folders, category.as_deref())
    })
    .await
    .map_err(|e| AppError::io(format!("카테고리 지정이 중단되었습니다: {e}")))?
}

/// 카테고리 노드 하나(하위 포함)의 경로를 바꾼다. `to` 가 `None` 이면 최상위로 올린다.
/// 다시 시도는 `only` 에 실패한 업무 폴더만 담아 보낸다.
#[tauri::command]
async fn move_category(
    root: String,
    from: String,
    to: Option<String>,
    allow_merge: bool,
    only: Option<Vec<String>>,
) -> Result<category::CategoryChange> {
    tauri::async_runtime::spawn_blocking(move || {
        category::move_category(&p(&root), &from, to.as_deref(), allow_merge, only.as_deref())
    })
    .await
    .map_err(|e| AppError::io(format!("카테고리 바꾸기가 중단되었습니다: {e}")))?
}

/// 카테고리 노드 하나(하위 포함)를 해제해 그 업무들을 미분류로 돌린다.
#[tauri::command]
async fn clear_category(
    root: String,
    from: String,
    only: Option<Vec<String>>,
) -> Result<category::CategoryChange> {
    tauri::async_runtime::spawn_blocking(move || {
        category::clear_category(&p(&root), &from, only.as_deref())
    })
    .await
    .map_err(|e| AppError::io(format!("카테고리 해제가 중단되었습니다: {e}")))?
}

#[tauri::command]
fn merge_tasks(
    root: String,
    primary: String,
    sources: Vec<String>,
    mode: String,
) -> Result<vault::TaskMeta> {
    let sources: Vec<PathBuf> = sources.iter().map(|s| p(s)).collect();
    vault::merge_tasks(&p(&root), &p(&primary), &sources, &mode)
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

#[tauri::command]
fn read_text_file(path: String) -> Result<String> {
    let bytes = std::fs::read(p(&path))?;
    // Lossy so a stray non-UTF-8 byte shows a replacement char instead of
    // failing the whole open.
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// 편집기 저장 전부가 지나는 길. 쓰다 끊겨도 노트가 반쯤 남지 않게 바꿔 끼운다(`replace_text`).
/// `fsync` 와 Windows 의 다시 시도로 시간이 걸릴 수 있어 블로킹 풀에서 돈다 — 그래서 같은 파일의
/// 저장 두 개가 IPC 순서대로 끝난다는 보장이 없다. 프런트가 경로마다 한 줄로 세워 보낸다.
#[tauri::command]
async fn write_text_file(path: String, content: String) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || -> Result<()> {
        let path = p(&path);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        fsops::replace_text(&path, &content)
    })
    .await
    .map_err(|e| AppError::io(format!("파일 저장이 중단되었습니다: {e}")))?
}

#[tauri::command]
fn list_task_files(folder: String) -> Result<Vec<fsops::FileNode>> {
    fsops::list_tree(&p(&folder))
}

#[tauri::command]
fn create_task_file(folder: String, rel: String) -> Result<String> {
    fsops::create_file(&p(&folder), &rel)
}

/// 클립보드에서 붙여넣은 이미지를 업무 폴더 최상위의 `images/` 에 저장한다. 돌려주는 값은
/// 업무 폴더 기준 경로(`images/image-….png`)다 — 노트에서의 상대 경로는 프런트가 만든다.
///
/// 본문은 JSON 이 아니라 **바이트 그대로** 받는다(`InvokeBody::Raw`). 스크린샷 한 장이
/// 수 MB 라, 숫자 배열로 직렬화하면 IPC 로 넘기는 양만 몇 배가 된다. 그래서 나머지 인자는
/// 머리글로 오고, 경로에 한글이 들어가므로 퍼센트 인코딩되어 있다.
#[tauri::command]
fn save_pasted_image(request: tauri::ipc::Request<'_>) -> Result<String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(AppError::new("invalid_image", "이미지 데이터가 바이트로 오지 않았습니다"));
    };
    let header = |key: &str| -> Result<String> {
        let raw = request
            .headers()
            .get(key)
            .and_then(|v| v.to_str().ok())
            .ok_or_else(|| AppError::new("invalid_args", format!("{} 머리글이 없습니다", key)))?;
        urlencoding::decode(raw)
            .map(|v| v.into_owned())
            .map_err(|e| AppError::new("invalid_args", e.to_string()))
    };
    let folder = header("x-cf-folder")?;
    let note = header("x-cf-note")?;
    let ext = header("x-cf-ext")?;
    // 하위 폴더 이름은 선택이다(없으면 `images/`) — 업무 보드는 Vault 최상위 `업무 보드 이미지/` 에 둔다.
    let dir = request.headers().get("x-cf-dir").map(|_| header("x-cf-dir")).transpose()?;
    fsops::save_image(&p(&folder), &note, &ext, bytes, dir.as_deref())
}

#[tauri::command]
fn create_task_dir(folder: String, rel: String) -> Result<String> {
    fsops::create_dir(&p(&folder), &rel)
}

#[tauri::command]
fn preview_delete(folder: String, rel: String) -> Result<fsops::DeletePreview> {
    fsops::preview_delete(&p(&folder), &rel)
}

#[tauri::command]
fn delete_task_path(folder: String, rel: String) -> Result<()> {
    fsops::delete_path(&p(&folder), &rel)
}

#[tauri::command]
fn import_into_task(
    folder: String,
    target: String,
    sources: Vec<String>,
    mode: String,
) -> Result<fsops::ImportResult> {
    fsops::import_files(&p(&folder), &target, &sources, &mode)
}

#[tauri::command]
fn move_task_path(folder: String, rel: String, target_dir: String) -> Result<String> {
    fsops::move_path(&p(&folder), &rel, &target_dir)
}

#[tauri::command]
fn rename_task_path(folder: String, rel: String, name: String) -> Result<String> {
    fsops::rename_path(&p(&folder), &rel, &name)
}

#[tauri::command]
fn export_to_desktop(
    app: tauri::AppHandle,
    folder: String,
    rel: String,
    mode: String,
) -> Result<fsops::ExportResult> {
    // 바탕화면은 OS 마다 다른 곳에 있고 리다이렉트(OneDrive 등)되기도 한다 —
    // 경로를 추측하지 말고 Tauri 의 리졸버에 묻는다. 없으면 홈 아래를 쓴다.
    let desktop = app
        .path()
        .desktop_dir()
        .or_else(|_| app.path().home_dir().map(|h| h.join("Desktop")))
        .map_err(|e| AppError::io(format!("바탕화면 폴더를 찾을 수 없습니다: {}", e)))?;
    fsops::export_path(&p(&folder), &rel, &desktop, &mode)
}

// ---------------------------------------------------------------------------
// Snapshots
// ---------------------------------------------------------------------------

#[tauri::command]
fn load_snapshot(folder: String) -> Result<Option<Value>> {
    snapshot::load(&p(&folder))
}

#[tauri::command]
fn save_snapshot(folder: String, value: Value) -> Result<()> {
    snapshot::save(&p(&folder), &value)
}

// ---------------------------------------------------------------------------
// Shell / Obsidian
// ---------------------------------------------------------------------------

#[tauri::command]
fn open_path_default(path: String) -> Result<()> {
    shell::open_default(&p(&path))
}

#[tauri::command]
fn open_path_with_dialog(path: String) -> Result<()> {
    shell::open_with_dialog(&p(&path))
}

#[tauri::command]
fn open_path_with_app(exe: String, path: String) -> Result<()> {
    shell::open_with_app(&exe, &p(&path))
}

#[tauri::command]
fn reveal_path(path: String) -> Result<()> {
    shell::reveal(&p(&path))
}

#[tauri::command]
fn obsidian_available() -> bool {
    shell::obsidian_installed()
}

/// Obsidian 의 vault 목록이 사는 곳. 해석에 실패하면 `None` 이고, 그때 `shell` 쪽은
/// "등록 안 됨" 이라고 단정하지 않고 예전 경로로 돌아간다.
fn obsidian_config_dir(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path().config_dir().ok()
}

#[tauri::command]
fn open_in_obsidian(
    app: tauri::AppHandle,
    root: String,
    path: String,
) -> Result<shell::OpenOutcome> {
    let dir = obsidian_config_dir(&app);
    shell::open_in_obsidian(dir.as_deref(), &p(&root), &p(&path))
}

#[tauri::command]
fn obsidian_vault_status(app: tauri::AppHandle, root: String) -> shell::VaultStatus {
    let dir = obsidian_config_dir(&app);
    shell::vault_status(dir.as_deref(), &p(&root))
}

// ---------------------------------------------------------------------------
// Templates & archive index
// ---------------------------------------------------------------------------

#[tauri::command]
fn scan_templates(root: String) -> Result<Vec<vault::TemplateMeta>> {
    let root = p(&root);
    let tasks = vault::scan(&root)?;
    vault::scan_templates(&root, &tasks)
}

/// `category` 는 템플릿 기본 카테고리다. `None` · 빈 문자열이면 키를 만들지 않는다.
#[tauri::command]
fn create_template(
    root: String,
    name: String,
    desc: String,
    sections: String,
    category: Option<String>,
) -> Result<String> {
    let path = vault::create_template(&p(&root), &name, &desc, &sections, category.as_deref())?;
    Ok(path.to_string_lossy().replace('\\', "/"))
}

/// `category` 로 기본 카테고리를 늘 덮어쓴다 — `None` 이면 원본 폴더에서 따라온 값을 지운다.
#[tauri::command]
fn create_template_from_folder(
    root: String,
    name: String,
    desc: String,
    source: String,
    category: Option<String>,
) -> Result<String> {
    let path = vault::create_template_from_folder(
        &p(&root),
        &name,
        &desc,
        &p(&source),
        category.as_deref(),
    )?;
    Ok(path.to_string_lossy().replace('\\', "/"))
}

/// 템플릿 하나의 기본 카테고리를 지정(`Some`)하거나 해제(`None`)한다. `id` 는 `TemplateMeta.id` 다.
#[tauri::command]
async fn set_template_category(
    root: String,
    id: String,
    category: Option<String>,
) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        vault::set_template_category(&p(&root), &id, category.as_deref())
    })
    .await
    .map_err(|e| AppError::io(format!("템플릿 기본 카테고리 지정이 중단되었습니다: {e}")))?
}

/// 보관함 MOC(`_index/Archive.md`)를 다시 쓴다. Vault 전체를 훑으므로 블로킹 풀에서 돌고,
/// 허브와 같은 `_index/*` 잠금 아래에서 쓴다.
#[tauri::command]
async fn write_archive_moc(root: String, archive_days: i64, force: bool) -> Result<String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<String> {
        let root = p(&root);
        let _held = hub::lock_index();
        let tasks = vault::scan(&root)?;
        let archived: Vec<vault::TaskMeta> =
            tasks.into_iter().filter(|t| vault::is_archived(t, archive_days)).collect();
        let path = vault::write_archive_moc(&root, &archived, archive_days, force)?;
        Ok(path.to_string_lossy().replace('\\', "/"))
    })
    .await
    .map_err(|e| AppError::io(format!("보관함 MOC 쓰기가 중단되었습니다: {e}")))?
}

/// 카테고리 허브 노트를 다시 쓴다(자동 갱신). 카테고리를 한 번도 쓰지 않은 Vault 에는 만들지
/// 않고, 같은 자리의 사용자 노트는 건드리지 않고 `conflicts` 로 알린다.
#[tauri::command]
async fn write_category_hubs(root: String, arch_days: i64) -> Result<hub::HubReport> {
    tauri::async_runtime::spawn_blocking(move || hub::write_hubs(&p(&root), arch_days, false))
        .await
        .map_err(|e| AppError::io(format!("카테고리 허브 갱신이 중단되었습니다: {e}")))?
}

/// 허브를 모두 다시 쓴 뒤 한 허브의 경로를 돌려준다(Obsidian 에서 보기). `key` 가 `None` 이면
/// 전체 허브, `""` 면 미분류, 그 밖은 카테고리 키다. 파일이 있어야 Obsidian 이 연다.
#[tauri::command]
async fn category_hub_path(
    root: String,
    arch_days: i64,
    key: Option<String>,
) -> Result<String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<String> {
        let path = hub::hub_path(&p(&root), arch_days, key.as_deref())?;
        Ok(path.to_string_lossy().replace('\\', "/"))
    })
    .await
    .map_err(|e| AppError::io(format!("카테고리 허브 열기가 중단되었습니다: {e}")))?
}

// ---------------------------------------------------------------------------
// Recommendation
// ---------------------------------------------------------------------------

/// 로컬 유사도 추천. AI 연결이 없거나 AI 경로가 실패했을 때의 폴백이며, 외부 통신이
/// 없으므로 언제나 동작한다. AI 경로는 프런트가 `run_agent` 로 직접 돈다.
///
/// `max_items` 는 화면에 낼 카드 수(기본 3)이지만, AI 경로는 후보를 추리는 1차 필터로도
/// 이 커맨드를 써서 더 큰 값을 준다 — Vault 가 커지면 후보 전부를 프롬프트에 실을 수 없다.
#[tauri::command]
fn recommend_tasks(
    query: String,
    candidates: Vec<recommend::Candidate>,
    threshold: u32,
    max_items: Option<usize>,
) -> Result<recommend::RecommendResult> {
    recommend::recommend(&query, &candidates, threshold, max_items.unwrap_or(3).max(1))
}

// ---------------------------------------------------------------------------
// AI 연결 — FabriX Chat API 하나(`fabrix/`). 모델 목록 · 연결 테스트 · `.env` 가져오기는 `fabrix::client`.
// ---------------------------------------------------------------------------

/// AI 설정을 읽는다. 파일이 없으면 기본값(v1 파일은 여기서 v2 로 옮겨진다 — `ai_settings::load`).
#[tauri::command]
fn get_ai_settings() -> AiResult<AiSettings> {
    Ok(ai_settings::load(&app_home()?))
}

/// 한 주입 지점에 붙일 프롬프트 팩 목록을 통째로 교체한다.
#[tauri::command]
fn set_prompt_hook(stage: String, files: Vec<String>) -> AiResult<AiSettings> {
    let root = app_home()?;
    let mut s = ai_settings::load(&root);
    s.set_prompt_hook(&stage, files)?;
    ai_settings::save(&root, &s)?;
    Ok(s)
}

/// FabriX 연결을 저장하거나(빈 엔드포인트면) 해제한다.
///
/// 모델 캐시는 연결을 가리키는 값이 **하나라도** 바뀌면 버린다 — 다른 계정 · 다른 엔드포인트의 모델 id 를
/// 이월하면 선택기에 쓸 수 없는 모델이 남는다. 연결을 다시 저장하면 마이그레이션 알림도 지운다.
#[tauri::command]
fn set_fabrix_config(config: Option<FabrixConfig>) -> AiResult<AiSettings> {
    let root = app_home()?;
    let mut s = ai_settings::load(&root);
    let prev = s.fabrix.clone();

    s.fabrix = match config {
        Some(mut c) if !c.endpoint_url.trim().is_empty() => {
            c.endpoint_url = ai_settings::normalize_endpoint(&c.endpoint_url);
            c.prefix_path = c.prefix_path.trim().trim_matches('/').to_string();
            if c.prefix_path == fabrix::config::DEFAULT_PREFIX {
                c.prefix_path = String::new(); // 기본값은 파일에 적지 않는다
            }
            c.client_key = ai_settings::normalize_secret(c.client_key);
            c.openapi_token = ai_settings::normalize_secret(c.openapi_token);
            c.lang = c.lang.trim().to_string();
            c.models = match &prev {
                Some(p)
                    if p.endpoint_url == c.endpoint_url
                        && p.prefix_path == c.prefix_path
                        && p.client_key == c.client_key
                        && p.openapi_token == c.openapi_token
                        && p.lang == c.lang =>
                {
                    p.models.clone()
                }
                _ => Vec::new(),
            };
            Some(c)
        }
        _ => None,
    };
    s.notices.clear();
    ai_settings::save(&root, &s)?;
    Ok(s)
}

/// 모델 슬롯(기본 · 복잡 · 한국어 문서). 빈 슬롯은 레퍼런스 기본 모델로 돌아간다.
#[tauri::command]
fn set_ai_slots(slots: ModelSlots) -> AiResult<AiSettings> {
    let root = app_home()?;
    let mut s = ai_settings::load(&root);
    s.set_slots(slots);
    ai_settings::save(&root, &s)?;
    Ok(s)
}

/// 기능의 모델 — 슬롯 이름(`simple` · `complex` · `writing`) 또는 모델 id. 빈 값은 기능의 기본 슬롯.
#[tauri::command]
fn set_ai_feature(feature: String, value: String) -> AiResult<AiSettings> {
    let root = app_home()?;
    let mut s = ai_settings::load(&root);
    s.set_feature(&feature, &value)?;
    ai_settings::save(&root, &s)?;
    Ok(s)
}

/// 마이그레이션 알림 하나를 닫는다.
#[tauri::command]
fn dismiss_ai_notice(id: String) -> AiResult<AiSettings> {
    let root = app_home()?;
    let mut s = ai_settings::load(&root);
    s.notices.retain(|n| n != &id);
    ai_settings::save(&root, &s)?;
    Ok(s)
}

#[tauri::command]
fn search_full_text(root: String, query: String) -> Result<Vec<vault::SearchHit>> {
    let root = p(&root);
    let tasks = vault::scan(&root)?;
    Ok(vault::search_full_text(&tasks, &query))
}

#[tauri::command]
fn path_exists(path: String) -> bool {
    Path::new(&path).exists()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(run::RunRegistry::default())
        .manage(browser::BrowserState::default())
        .manage(daylog::DayLog::default())
        .manage(iwms::IwmsState::default())
        .invoke_handler(tauri::generate_handler![
            load_settings,
            save_settings,
            default_vault_root,
            init_vault,
            scan_vault,
            create_task,
            rename_task,
            set_task_status,
            set_task_highlight,
            append_task_run,
            reorder_tasks,
            clear_task_order,
            set_task_archived,
            merge_tasks,
            absorb_task,
            split_task,
            set_task_category,
            move_category,
            clear_category,
            discard_task,
            delete_task,
            read_text_file,
            write_text_file,
            list_task_files,
            create_task_file,
            save_pasted_image,
            create_task_dir,
            preview_delete,
            delete_task_path,
            import_into_task,
            move_task_path,
            rename_task_path,
            export_to_desktop,
            load_snapshot,
            save_snapshot,
            open_path_default,
            open_path_with_dialog,
            open_path_with_app,
            reveal_path,
            obsidian_available,
            open_in_obsidian,
            obsidian_vault_status,
            scan_templates,
            create_template,
            create_template_from_folder,
            set_template_category,
            write_archive_moc,
            write_category_hubs,
            category_hub_path,
            recommend_tasks,
            search_full_text,
            path_exists,
            get_ai_settings,
            set_fabrix_config,
            set_ai_slots,
            set_ai_feature,
            dismiss_ai_notice,
            set_prompt_hook,
            create_backup,
            inspect_backup,
            restore_backup,
            daylog::day_entries,
            daylog::day_index,
            daylog::note_day_entry,
            daylog::last_entry_days,
            daylog::live_entry_ids,
            daylog::edit_day_entry,
            daylog::remove_day_entry,
            daylog::relocate_day_entries,
            daylog::import_day_log,
            daylog::inline_templates,
            daylog::save_inline_template,
            daylog::delete_inline_template,
            daylog::record_inline,
            daylog::edit_inline_entry,
            daylog::inline_counts,
            daylog::inline_records,
            daylog::sync_inline_ledgers,
            prompts::list_prompt_packs,
            prompts::prompt_dir_path,
            prompts::open_prompt_dir,
            fabrix::client::fabrix_models,
            fabrix::client::fabrix_probe,
            fabrix::client::fabrix_import_env,
            fabrix::client::fabrix_env_keys,
            run::run_agent,
            run::cancel_run,
            browser::browser_detect,
            browser::web_search,
            browser::web_read,
            browser::browser_close,
            browser::browser_proxy_args,
            wiki::wiki_init,
            wiki::wiki_status,
            wiki::wiki_read_source,
            wiki::wiki_read_pages,
            wiki::wiki_search,
            wiki::wiki_apply,
            wiki::wiki_relink,
            wiki::wiki_lint_local,
            wiki_files::wiki_scan_paths,
            wiki_files::wiki_read_file,
            review::review_parse_eml,
            review::review_save_image,
            review::review_analyze_image,
            review::review_cleanup,
            review::review_scan,
            review::review_read_file,
            wiki_edit::wiki_edit,
            wiki_edit::wiki_history,
            wiki_edit::wiki_history_read,
            wiki_edit::wiki_restore,
            wiki_edit::wiki_delete,
            wiki_edit::wiki_rename,
            iwms::iwms_connect,
            iwms::iwms_status,
            iwms::iwms_disconnect,
            iwms::iwms_day,
            iwms::iwms_marks,
            iwms::set_iwms_mark,
            iwms::iwms_pushes,
            iwms::iwms_recent_pushes,
            iwms::iwms_preview,
            iwms::iwms_commit,
            iwms::iwms_undo,
            iwms::get_iwms_settings,
            iwms::save_iwms_settings,
        ])
        .build(tauri::generate_context!())
        .expect("error while running ContextFlow")
        .run(|app, event| {
            // 웹 검색에 띄운 브라우저는 앱과 함께 닫는다 — 헤드리스면 창이 없어 사용자가 닫을 길이 없다.
            if let tauri::RunEvent::Exit = event {
                app.state::<browser::BrowserState>().shutdown();
            }
        });
}
