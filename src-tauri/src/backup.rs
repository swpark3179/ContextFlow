//! 백업 · 복원 — 이 앱의 데이터 전체를 `.zip` 한 파일로 다른 PC 에 옮긴다.
//!
//! **왜 zip 한 파일인가.** 앱 전용 형식을 만들면 앱이 없는 곳에서는 백업이 깜깜이가 된다. zip 은 탐색기에서
//! 그대로 열어 노트 한 장을 꺼낼 수 있고, 안의 `manifest.json` 을 읽으면 무엇이 들었는지 안다.
//!
//! **무엇이 들어가나.** 이 앱의 데이터는 세 곳에 산다.
//!
//! | zip 안 | 원래 자리 | 내용 |
//! | --- | --- | --- |
//! | `vault/**` | 설정의 Vault | 업무 · 보관함 · 템플릿 · 위키 · `.obsidian/` — 점 파일까지 그대로 |
//! | `home/today.db` | `~/.contextflow/` | 오늘의 한일(업무량 포함) · 인라인 템플릿 |
//! | `home/ai.json` · `home/iwms.json` · `home/prompts/**` | `~/.contextflow/` | AI 연결 · 업무량 카테고리(`worklog.rs`) · 프롬프트 팩 |
//! | `config/settings.json` | 앱 설정 폴더 | 프런트 설정 |
//!
//! 넣지 않는 것: 웹 검색 브라우저 프로필(`browser/` — 쿠키 · 로그인), 실행 로그(`runs/`), 쓰기 도중의 임시
//! 파일, 지우는 중인 업무 폴더(`.삭제 중 …`). AI 연결 키는 사용자가 "키 포함" 을 켰을 때만 넣는다 — zip 은
//! 암호화되지 않으므로 키가 든 백업은 비밀번호처럼 다뤄야 한다.
//!
//! **today.db 는 `VACUUM INTO` 로 뜬다.** WAL 모드 DB 를 파일째 복사하면 아직 본 파일에 옮겨지지 않은 쓰기가
//! `-wal` 에 남아 빠진다. `VACUUM INTO` 는 그 순간의 일관된 사본을 한 파일로 만든다.
//!
//! **복원은 빈 Vault 에만.** 사용자의 Vault 를 덮거나 지우지 않는다. `Tasks/` · `Archive/` · `Templates/` 가
//! 비었거나 없는 폴더만 받는다(새 PC 의 첫 실행이 만든 빈 골격은 통과). 홈 · 설정의 지금 파일은 덮기 전에
//! `~/.contextflow/restore-backup-<시각>/` 로 옮겨 두고, 도중에 실패하면 되돌린다.
//!
//! **절대 경로는 새 자리로 고친다.** 오늘의 한일 기록은 Vault 의 절대 경로를 키로 쓴다(`daylog.rs`). 다른
//! PC 에서는 Vault 자리가 다르므로 그대로 두면 기록이 "다른 Vault 의 것" 으로 숨는다 — `rebase_vault` 가
//! 접두사를 바꾼다. 업무 스냅샷 · 위키는 Vault 안의 상대 경로라 손댈 것이 없다.

use std::fs::{self, File};
use std::io::{self, BufWriter, Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use chrono::{Datelike, Local, NaiveDate, TimeZone, Timelike};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use walkdir::WalkDir;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::error::{AppError, Result};
use crate::vault::{ARCHIVE_DIR, SAMPLE_TEMPLATE, SAMPLE_TITLE, TASKS_DIR, TEMPLATES_DIR};

pub const FORMAT: &str = "contextflow-backup";
/// 백업 형식 버전. 읽는 쪽이 모르는 것을 넣을 때 올린다 — 더 높은 버전은 복원을 거절한다.
pub const VERSION: u32 = 1;

const MANIFEST: &str = "manifest.json";
const DB_FILE: &str = "today.db";
const AI_FILE: &str = "ai.json";
const IWMS_FILE: &str = "iwms.json";
const PROMPTS_DIR: &str = "prompts";
const AI_KEY_FIELDS: [&str; 3] = ["clientKey", "openapiToken", "client"];
/// PC 마다 다른 설정 값. 복원할 때 이 PC 의 값을 지킨다(브라우저 실행 파일 경로).
const LOCAL_SETTINGS: [&str; 1] = ["webBrowser"];
/// 이미 압축된 형식 — 다시 deflate 해 봐야 시간만 든다.
const STORED_EXT: [&str; 18] = [
    "png", "jpg", "jpeg", "gif", "webp", "avif", "zip", "7z", "gz", "rar", "mp3", "mp4", "mov", "webm", "docx", "xlsx",
    "pptx", "hwpx",
];

// ---------------------------------------------------------------------------
// 매니페스트
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Debug, Clone, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Includes {
    pub vault: bool,
    pub day_log: bool,
    pub ai: bool,
    /// AI 연결 키(`clientKey` · `openapiToken`)가 `home/ai.json` 에 들었는가.
    pub ai_keys: bool,
    pub iwms: bool,
    pub prompts: bool,
    pub settings: bool,
}

#[derive(Serialize, Deserialize, Debug, Clone, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Counts {
    /// zip 에 넣은 파일 수(폴더 · 매니페스트 제외).
    pub files: u64,
    /// 그 파일들의 원래 크기 합.
    pub bytes: u64,
    /// `Tasks/` 의 업무 폴더 수.
    pub tasks: u64,
    /// `Archive/` 의 업무 폴더 수.
    pub archived: u64,
    pub day_entries: u64,
    pub templates: u64,
}

/// 따라가지 않고 적어만 둔 심볼릭 링크. `path` 는 Vault 안의 상대 경로(`/`), `target` 은 링크가 가리키던 그대로.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    pub path: String,
    pub target: String,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub format: String,
    pub version: u32,
    #[serde(default)]
    pub app_version: String,
    #[serde(default)]
    pub created_at: String,
    /// 백업한 PC 의 Vault 경로 — 설정에 적힌 문자열 그대로(today.db 의 키와 같은 모양).
    pub source_vault: String,
    #[serde(default)]
    pub includes: Includes,
    #[serde(default)]
    pub counts: Counts,
    #[serde(default)]
    pub links: Vec<Link>,
    /// 만들면서 건너뛴 것(읽지 못한 설정 파일 등). 복원을 막지는 않는다.
    #[serde(default)]
    pub warnings: Vec<String>,
}

/// 진행 알림 — 파일 하나를 넣거나 풀 때마다.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub done: u64,
    pub total: u64,
}

// ---------------------------------------------------------------------------
// 만들기
// ---------------------------------------------------------------------------

pub struct CreateOptions<'a> {
    /// 설정의 Vault 경로 문자열 그대로. 매니페스트에 적어 두었다가 복원할 때 today.db 의 키를 고친다.
    pub vault: &'a str,
    /// `~/.contextflow`.
    pub home: &'a Path,
    /// 앱 설정 폴더의 `settings.json`.
    pub settings: &'a Path,
    pub dest: &'a Path,
    pub ai_keys: bool,
    pub app_version: &'a str,
}

enum Item {
    Dir(String),
    File { rel: String, path: PathBuf, size: u64 },
}

/// 백업을 만든다. 임시 파일에 다 쓴 뒤 `dest` 로 이름을 바꾼다 — 도중에 끊겨도 반쪽 zip 이 남지 않고, 같은
/// 이름의 옛 백업은 새 것이 다 써진 뒤에야 바뀐다.
pub fn create(o: &CreateOptions, progress: &mut dyn FnMut(Progress)) -> Result<Manifest> {
    let vault = PathBuf::from(o.vault);
    if o.vault.trim().is_empty() || !vault.is_dir() {
        return Err(AppError::new("not_found", format!("Vault 폴더가 없습니다: {}", o.vault)));
    }
    let name = o
        .dest
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .ok_or_else(|| AppError::new("invalid", "저장할 파일 이름이 없습니다"))?;
    let tmp_name = format!(".{}.{}-backup.tmp", name, std::process::id());
    let tmp = o.dest.with_file_name(&tmp_name);

    let mut manifest = Manifest {
        format: FORMAT.into(),
        version: VERSION,
        app_version: o.app_version.into(),
        created_at: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        source_vault: o.vault.into(),
        includes: Includes::default(),
        counts: Counts::default(),
        links: Vec::new(),
        warnings: Vec::new(),
    };

    // 먼저 목록을 만든다 — 진행 표시에 전체 수가 필요하고, 백업 파일 자신을 빼야 한다(Vault 안에 저장할 때).
    let dest_dir = o.dest.parent().and_then(|p| fs::canonicalize(p).ok());
    let is_self = |path: &Path| -> bool {
        let Some(file) = path.file_name().map(|n| n.to_string_lossy()) else { return false };
        if file != name && file != tmp_name {
            return false;
        }
        let parent = path.parent().and_then(|p| fs::canonicalize(p).ok());
        parent.is_some() && parent == dest_dir
    };
    let mut items = Vec::new();
    let walker = WalkDir::new(&vault).follow_links(false).min_depth(1).sort_by_file_name();
    for entry in walker.into_iter().filter_entry(|e| !is_doomed(e.file_name().to_string_lossy().as_ref())) {
        let entry = entry.map_err(|e| AppError::io(format!("Vault 를 읽지 못했습니다: {e}")))?;
        let rel = rel_of(&vault, entry.path());
        let ft = entry.file_type();
        if ft.is_symlink() {
            let target = fs::read_link(entry.path()).map(|t| t.to_string_lossy().into_owned()).unwrap_or_default();
            manifest.links.push(Link { path: rel, target });
        } else if ft.is_dir() {
            items.push(Item::Dir(rel));
        } else if ft.is_file() {
            let file = entry.file_name().to_string_lossy();
            if is_temp(&file) || is_self(entry.path()) {
                continue;
            }
            let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
            if entry.depth() == 3 && file == "index.md" {
                let top = rel.split('/').next().unwrap_or("");
                if top == TASKS_DIR {
                    manifest.counts.tasks += 1;
                }
            }
            if file == "index.md" && rel.starts_with(&format!("{ARCHIVE_DIR}/")) {
                manifest.counts.archived += 1;
            }
            items.push(Item::File { rel, path: entry.into_path(), size });
        }
    }
    manifest.includes.vault = true;

    let result = (|| -> Result<()> {
        let file = File::create(&tmp)?;
        let mut zip = ZipWriter::new(BufWriter::new(file));
        let total = items.iter().filter(|i| matches!(i, Item::File { .. })).count() as u64;
        let mut done = 0u64;
        progress(Progress { done, total });

        for item in &items {
            match item {
                Item::Dir(rel) => {
                    zip.add_directory(format!("vault/{rel}/"), dir_options())?;
                }
                Item::File { rel, path, size } => {
                    add_path(&mut zip, &format!("vault/{rel}"), path, *size)?;
                    manifest.counts.files += 1;
                    manifest.counts.bytes += size;
                    done += 1;
                    if done % 20 == 0 || done == total {
                        progress(Progress { done, total });
                    }
                }
            }
        }

        add_home(&mut zip, o, &mut manifest)?;

        if o.settings.is_file() {
            let size = fs::metadata(o.settings)?.len();
            add_path(&mut zip, "config/settings.json", o.settings, size)?;
            manifest.counts.files += 1;
            manifest.counts.bytes += size;
            manifest.includes.settings = true;
        }

        // 매니페스트는 맨 끝 — 다 넣은 뒤라야 수를 안다.
        zip.start_file(MANIFEST, file_options(CompressionMethod::Deflated, 0, None))?;
        zip.write_all(serde_json::to_string_pretty(&manifest)?.as_bytes())?;
        let mut out = zip.finish()?;
        out.flush()?;
        out.get_ref().sync_all()?;
        Ok(())
    })();

    if let Err(e) = result {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    if let Err(e) = fs::rename(&tmp, o.dest) {
        let _ = fs::remove_file(&tmp);
        return Err(e.into());
    }
    Ok(manifest)
}

fn add_home<W: Write + Seek>(zip: &mut ZipWriter<W>, o: &CreateOptions, m: &mut Manifest) -> Result<()> {
    let db = o.home.join(DB_FILE);
    if db.is_file() {
        let snap = o.home.join(format!(".{DB_FILE}.{}-backup.tmp", std::process::id()));
        let _ = fs::remove_file(&snap);
        let copied = (|| -> Result<(u64, u64)> {
            let conn = Connection::open(&db)?;
            conn.busy_timeout(std::time::Duration::from_secs(5))?;
            conn.execute("VACUUM INTO ?1", [snap.to_string_lossy().as_ref()])?;
            drop(conn);
            let copy = Connection::open(&snap)?;
            let count = |sql: &str| copy.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap_or(0).max(0) as u64;
            Ok((count("SELECT count(*) FROM entries"), count("SELECT count(*) FROM inline_templates")))
        })();
        match copied {
            Ok((entries, templates)) => {
                let size = fs::metadata(&snap)?.len();
                let added = add_path(zip, &format!("home/{DB_FILE}"), &snap, size);
                let _ = fs::remove_file(&snap);
                added?;
                m.counts.files += 1;
                m.counts.bytes += size;
                m.counts.day_entries = entries;
                m.counts.templates = templates;
                m.includes.day_log = true;
            }
            Err(e) => {
                let _ = fs::remove_file(&snap);
                return Err(AppError::new("db", format!("오늘의 한일 저장소를 복사하지 못했습니다: {}", e.message)));
            }
        }
    }

    let ai = o.home.join(AI_FILE);
    if ai.is_file() {
        let text = fs::read_to_string(&ai)?;
        match serde_json::from_str::<Value>(&text) {
            Ok(mut v) => {
                let had_keys = strip_keys(&mut v, !o.ai_keys);
                let body = serde_json::to_string_pretty(&v)?;
                add_bytes(zip, &format!("home/{AI_FILE}"), body.as_bytes(), mtime(&ai))?;
                m.counts.files += 1;
                m.counts.bytes += body.len() as u64;
                m.includes.ai = true;
                m.includes.ai_keys = o.ai_keys && had_keys;
            }
            Err(e) => m.warnings.push(format!("AI 연결 설정(ai.json)을 읽지 못해 넣지 않았습니다: {e}")),
        }
    }

    let iwms = o.home.join(IWMS_FILE);
    if iwms.is_file() {
        let size = fs::metadata(&iwms)?.len();
        add_path(zip, &format!("home/{IWMS_FILE}"), &iwms, size)?;
        m.counts.files += 1;
        m.counts.bytes += size;
        m.includes.iwms = true;
    }

    let prompts = o.home.join(PROMPTS_DIR);
    if prompts.is_dir() {
        for entry in WalkDir::new(&prompts).follow_links(false).min_depth(1).sort_by_file_name() {
            let entry = entry.map_err(|e| AppError::io(format!("프롬프트 폴더를 읽지 못했습니다: {e}")))?;
            let file = entry.file_name().to_string_lossy();
            if !entry.file_type().is_file() || is_temp(&file) {
                continue;
            }
            let rel = rel_of(&prompts, entry.path());
            let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
            add_path(zip, &format!("home/{PROMPTS_DIR}/{rel}"), entry.path(), size)?;
            m.counts.files += 1;
            m.counts.bytes += size;
        }
        m.includes.prompts = true;
    }
    Ok(())
}

/// AI 연결 키를 찾는다. `strip` 이면 지운다. 키가 하나라도 있었는지 돌려준다.
fn strip_keys(v: &mut Value, strip: bool) -> bool {
    let Some(fabrix) = v.get_mut("fabrix").and_then(Value::as_object_mut) else { return false };
    let had = AI_KEY_FIELDS.iter().any(|k| fabrix.get(*k).and_then(Value::as_str).is_some_and(|s| !s.is_empty()));
    if strip {
        for k in AI_KEY_FIELDS {
            fabrix.remove(k);
        }
    }
    had
}

fn add_path<W: Write + Seek>(zip: &mut ZipWriter<W>, name: &str, path: &Path, size: u64) -> Result<()> {
    // 열기를 먼저 한다 — 못 여는 파일 때문에 zip 에 빈 항목이 생기지 않게.
    let mut src = File::open(path).map_err(|e| AppError::io(format!("{name} 을(를) 읽지 못했습니다: {e}")))?;
    zip.start_file(name, file_options(method_for(name), size, mtime(path)))?;
    io::copy(&mut src, zip).map_err(|e| AppError::io(format!("{name} 을(를) 읽지 못했습니다: {e}")))?;
    Ok(())
}

fn add_bytes<W: Write + Seek>(zip: &mut ZipWriter<W>, name: &str, bytes: &[u8], time: Option<SystemTime>) -> Result<()> {
    zip.start_file(name, file_options(CompressionMethod::Deflated, bytes.len() as u64, time))?;
    zip.write_all(bytes)?;
    Ok(())
}

fn file_options(method: CompressionMethod, size: u64, time: Option<SystemTime>) -> SimpleFileOptions {
    SimpleFileOptions::default()
        .compression_method(method)
        .large_file(size >= u32::MAX as u64)
        .last_modified_time(zip_time(time.unwrap_or_else(SystemTime::now)))
}

fn dir_options() -> SimpleFileOptions {
    SimpleFileOptions::default().last_modified_time(zip_time(SystemTime::now()))
}

fn method_for(name: &str) -> CompressionMethod {
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    if STORED_EXT.contains(&ext.as_str()) {
        CompressionMethod::Stored
    } else {
        CompressionMethod::Deflated
    }
}

fn mtime(path: &Path) -> Option<SystemTime> {
    fs::metadata(path).and_then(|m| m.modified()).ok()
}

/// zip 의 시각은 현지 시각 · 2초 단위다. 범위(1980–2107) 밖이면 지금 시각.
fn zip_time(t: SystemTime) -> zip::DateTime {
    let conv = |t: SystemTime| {
        let l: chrono::DateTime<Local> = t.into();
        zip::DateTime::from_date_and_time(
            u16::try_from(l.year()).ok()?,
            l.month() as u8,
            l.day() as u8,
            l.hour() as u8,
            l.minute() as u8,
            l.second() as u8,
        )
        .ok()
    };
    conv(t).or_else(|| conv(SystemTime::now())).unwrap_or_default()
}

fn sys_time(d: zip::DateTime) -> Option<SystemTime> {
    // 1980-01-01 은 시각을 적지 않은 zip 의 기본값 — 그때로 되돌리지 않는다.
    if d.year() <= 1980 {
        return None;
    }
    let naive = NaiveDate::from_ymd_opt(d.year().into(), d.month().into(), d.day().into())?.and_hms_opt(
        d.hour().into(),
        d.minute().into(),
        d.second().into(),
    )?;
    Local.from_local_datetime(&naive).earliest().map(SystemTime::from)
}

/// 쓰기 도중의 임시 파일 — `fsops` 의 바꿔 끼우기(`.{이름}.{pid}-{n}.tmp`)와 `write_atomic`(`*.md.tmp`).
fn is_temp(name: &str) -> bool {
    (name.starts_with('.') && name.ends_with(".tmp")) || name.ends_with(".md.tmp")
}

/// 지우는 동안 업무 폴더가 잠시 쓰는 이름(`vault.rs` 의 `doomed_path`).
fn is_doomed(name: &str) -> bool {
    name.starts_with(".삭제 중 ")
}

fn rel_of(base: &Path, path: &Path) -> String {
    let rel = path.strip_prefix(base).unwrap_or(path);
    rel.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/")
}

// ---------------------------------------------------------------------------
// 읽기
// ---------------------------------------------------------------------------

fn open_archive(src: &Path) -> Result<ZipArchive<File>> {
    let file = File::open(src)?;
    ZipArchive::new(file).map_err(|e| AppError::new("invalid", format!("백업 파일을 열지 못했습니다: {e}")))
}

fn read_manifest<R: Read + Seek>(zip: &mut ZipArchive<R>) -> Result<Manifest> {
    let mut text = String::new();
    zip.by_name(MANIFEST)
        .map_err(|_| AppError::new("invalid", "ContextFlow 백업 파일이 아닙니다 — manifest.json 이 없습니다"))?
        .read_to_string(&mut text)?;
    let m: Manifest = serde_json::from_str(&text)
        .map_err(|e| AppError::new("invalid", format!("백업의 manifest.json 을 읽지 못했습니다: {e}")))?;
    if m.format != FORMAT {
        return Err(AppError::new("invalid", "ContextFlow 백업 파일이 아닙니다"));
    }
    if m.version > VERSION {
        return Err(AppError::new(
            "invalid",
            format!("더 새 버전의 앱에서 만든 백업입니다(형식 {}) — 앱을 업데이트한 뒤 복원하세요", m.version),
        ));
    }
    Ok(m)
}

/// 복원 전에 무엇이 들었는지 보인다.
pub fn inspect(src: &Path) -> Result<Manifest> {
    read_manifest(&mut open_archive(src)?)
}

// ---------------------------------------------------------------------------
// 복원
// ---------------------------------------------------------------------------

pub struct RestoreOptions<'a> {
    pub src: &'a Path,
    /// 되살릴 Vault 경로 — 프런트가 `/` 로 정규화한 문자열. 설정의 `vault` 와 today.db 의 키가 된다.
    pub vault: &'a str,
    pub home: &'a Path,
    pub settings: &'a Path,
    /// `restore-backup-<stamp>` 의 꼬리.
    pub stamp: &'a str,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RestoreReport {
    pub vault: String,
    pub files: u64,
    /// 이 PC 의 지금 파일을 옮겨 둔 폴더. 옮긴 것이 없으면 `None`.
    pub aside: Option<String>,
    /// Vault 에서 같은 이름이 있어 옮겨 두고 덮은 파일 수(새 PC 의 빈 골격이 만든 파일 등).
    pub replaced: u64,
    /// 백업에 키가 없어 이 PC 의 AI 연결 키를 남겼는가.
    pub kept_keys: bool,
    /// 경로를 새 Vault 로 고친 오늘의 한일 줄 수.
    pub rebased: u64,
    pub links_failed: Vec<Link>,
    pub warnings: Vec<String>,
}

/// zip 안의 한 항목이 갈 곳.
#[derive(Debug, PartialEq)]
enum Dest {
    Manifest,
    Vault(Vec<String>),
    DayDb,
    Ai,
    Iwms,
    Prompt(Vec<String>),
    Settings,
    /// `home/` · `config/` 같은 폴더 항목 — 만들 것이 없다.
    Skip,
}

/// 항목 이름을 검사해 갈 곳을 정한다. `..` · 절대 경로 · 드라이브 문자 · 역슬래시는 거절한다(zip-slip).
fn classify(name: &str) -> Option<(Dest, bool)> {
    if name.is_empty() || name.contains('\\') || name.contains('\0') || name.starts_with('/') {
        return None;
    }
    let is_dir = name.ends_with('/');
    let parts: Vec<&str> = name.trim_end_matches('/').split('/').collect();
    if parts.iter().any(|p| p.is_empty() || *p == "." || *p == ".." || p.contains(':')) {
        return None;
    }
    let owned = |s: &[&str]| s.iter().map(|p| p.to_string()).collect::<Vec<_>>();
    let dest = match parts.as_slice() {
        [MANIFEST] if !is_dir => Dest::Manifest,
        ["vault"] if is_dir => Dest::Vault(Vec::new()),
        ["vault", rest @ ..] => Dest::Vault(owned(rest)),
        ["home", DB_FILE] if !is_dir => Dest::DayDb,
        ["home", AI_FILE] if !is_dir => Dest::Ai,
        ["home", IWMS_FILE] if !is_dir => Dest::Iwms,
        ["home", PROMPTS_DIR, rest @ ..] if !rest.is_empty() => Dest::Prompt(owned(rest)),
        ["home"] | ["config"] | ["home", PROMPTS_DIR] if is_dir => Dest::Skip,
        ["config", "settings.json"] if !is_dir => Dest::Settings,
        _ => return None,
    };
    Some((dest, is_dir))
}

/// 되살릴 자리를 검사한다. 업무 데이터가 있으면 거절하고, 새 PC 의 첫 실행이 만든 견본(`vault::seed_sample` —
/// 손대지 않은 견본 업무 하나와 견본 템플릿)은 빈 것으로 보아 비켜 둘 목록으로 돌려준다. 그대로 두면 되살린
/// 업무 사이에 견본이 하나 더 끼고, 그렇다고 거절하면 새 PC 에서는 기본 Vault 로 되살릴 수가 없다.
/// 점으로 시작하는 것(`.obsidian` · 스냅샷)은 세지 않는다.
fn check_target(target: &Path) -> Result<Vec<PathBuf>> {
    if target.exists() && !target.is_dir() {
        return Err(AppError::new("invalid", format!("폴더가 아닙니다: {}", target.display())));
    }
    let busy = |dir: &str| {
        AppError::new(
            "not_empty",
            format!("이 폴더에는 이미 업무가 있습니다({dir}/) — 덮어쓰지 않습니다. 빈 폴더를 고르세요: {}", target.display()),
        )
    };
    let mut seed = Vec::new();
    for dir in [TASKS_DIR, ARCHIVE_DIR, TEMPLATES_DIR] {
        let p = target.join(dir);
        if !p.is_dir() {
            continue;
        }
        for entry in fs::read_dir(&p)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') {
                continue;
            }
            let path = entry.path();
            let is_seed = match dir {
                TASKS_DIR => is_seed_task(&path),
                TEMPLATES_DIR => name == format!("{SAMPLE_TEMPLATE}.md") || name == SAMPLE_TEMPLATE,
                _ => false,
            };
            if !is_seed {
                return Err(busy(dir));
            }
            seed.push(path);
        }
    }
    // 견본 업무가 둘 이상이면 사용자가 만든 것이다.
    if seed.iter().filter(|p| p.parent().is_some_and(|d| d.ends_with(TASKS_DIR))).count() > 1 {
        return Err(busy(TASKS_DIR));
    }
    Ok(seed)
}

/// 손대지 않은 견본 업무 — 폴더에 `index.md` 하나(점 파일 제외)이고 제목이 견본의 것.
fn is_seed_task(dir: &Path) -> bool {
    let Ok(entries) = fs::read_dir(dir) else { return false };
    let names: Vec<String> = entries
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| !n.starts_with('.'))
        .collect();
    names == ["index.md"]
        && fs::read_to_string(dir.join("index.md"))
            .is_ok_and(|t| t.lines().any(|l| l.trim() == format!("title: {SAMPLE_TITLE}")))
}

/// 복원 도중의 되돌리기 장부. 실패하면 푼 파일을 걷고 옮겨 둔 것을 제자리로 돌린다.
#[derive(Default)]
struct Journal {
    /// (원래 자리, 옮겨 둔 자리)
    moved: Vec<(PathBuf, PathBuf)>,
    created: Vec<PathBuf>,
}

impl Journal {
    fn rollback(&mut self) {
        for path in self.created.drain(..).rev() {
            let _ = fs::remove_file(&path);
        }
        for (orig, aside) in self.moved.drain(..).rev() {
            if orig.is_dir() {
                let _ = fs::remove_dir_all(&orig);
            } else {
                let _ = fs::remove_file(&orig);
            }
            let _ = move_path(&aside, &orig);
        }
    }
}

/// 이름 바꾸기, 안 되면(볼륨이 다르면) 복사 뒤 지우기.
fn move_path(from: &Path, to: &Path) -> io::Result<()> {
    if let Some(dir) = to.parent() {
        fs::create_dir_all(dir)?;
    }
    if fs::rename(from, to).is_ok() {
        return Ok(());
    }
    if from.is_dir() {
        crate::fsops::copy_recursive(from, to).map_err(|e| io::Error::other(e.message))?;
        fs::remove_dir_all(from)
    } else {
        fs::copy(from, to)?;
        fs::remove_file(from)
    }
}

pub fn restore(o: &RestoreOptions, progress: &mut dyn FnMut(Progress)) -> Result<RestoreReport> {
    let mut zip = open_archive(o.src)?;
    let manifest = read_manifest(&mut zip)?;
    if o.vault.trim().is_empty() {
        return Err(AppError::new("invalid", "되살릴 Vault 폴더를 고르세요"));
    }
    let target = PathBuf::from(o.vault);

    // 손대기 전에 전부 검사한다 — 이상한 항목이 하나라도 있으면 아무것도 바꾸지 않는다.
    let mut plan = Vec::with_capacity(zip.len());
    for i in 0..zip.len() {
        let f = zip.by_index_raw(i)?;
        let name = f.name().to_string();
        let (dest, is_dir) = classify(&name)
            .ok_or_else(|| AppError::new("invalid", format!("백업 파일 안에 받을 수 없는 경로가 있습니다: {name}")))?;
        plan.push((i, dest, is_dir));
    }
    let seed = check_target(&target)?;

    let aside_dir = o.home.join(format!("restore-backup-{}", o.stamp));
    let mut report = RestoreReport {
        vault: o.vault.into(),
        files: 0,
        aside: None,
        replaced: 0,
        kept_keys: false,
        rebased: 0,
        links_failed: Vec::new(),
        warnings: Vec::new(),
    };
    let mut journal = Journal::default();
    let has = |d: &Dest| plan.iter().any(|(_, p, _)| p == d);
    let has_prompts = plan.iter().any(|(_, p, _)| matches!(p, Dest::Prompt(_)));

    let result = (|| -> Result<()> {
        fs::create_dir_all(&target)?;
        fs::create_dir_all(o.home)?;

        // 1) 이 PC 의 지금 것을 옮겨 둔다 — 백업에 든 것만. 없는 것(예: 업무량 카테고리를 안 쓰던 백업)은 이 PC 것을 남긴다.
        let mut old_ai: Option<Value> = None;
        let mut old_settings: Option<Value> = None;
        let aside = |orig: PathBuf, journal: &mut Journal| -> Result<()> {
            if !orig.exists() {
                return Ok(());
            }
            let to = aside_dir.join(orig.file_name().unwrap_or_default());
            move_path(&orig, &to)?;
            journal.moved.push((orig, to));
            Ok(())
        };
        if has(&Dest::DayDb) {
            for suffix in ["", "-wal", "-shm"] {
                aside(o.home.join(format!("{DB_FILE}{suffix}")), &mut journal)?;
            }
        }
        if has(&Dest::Ai) {
            let path = o.home.join(AI_FILE);
            old_ai = fs::read_to_string(&path).ok().and_then(|t| serde_json::from_str(&t).ok());
            aside(path, &mut journal)?;
        }
        if has(&Dest::Iwms) {
            aside(o.home.join(IWMS_FILE), &mut journal)?;
        }
        if has_prompts {
            aside(o.home.join(PROMPTS_DIR), &mut journal)?;
        }
        // 첫 실행 견본은 Vault 쪽 옮겨 둔 자리로.
        for path in &seed {
            let rel = path.strip_prefix(&target).unwrap_or(path);
            let to = aside_dir.join("첫 실행 견본").join(rel);
            move_path(path, &to)?;
            journal.moved.push((path.clone(), to));
        }
        if o.settings.is_file() {
            old_settings = fs::read_to_string(o.settings).ok().and_then(|t| serde_json::from_str(&t).ok());
            let to = aside_dir.join("settings.json");
            fs::create_dir_all(&aside_dir)?;
            fs::copy(o.settings, &to)?;
        }

        // 2) 푼다.
        let total = plan.iter().filter(|(_, d, is_dir)| !is_dir && *d != Dest::Manifest && *d != Dest::Skip).count() as u64;
        let mut done = 0u64;
        progress(Progress { done, total });
        let mut new_ai: Option<Value> = None;
        let mut new_settings: Option<Value> = None;
        for (i, dest, is_dir) in &plan {
            let mut f = zip.by_index(*i)?;
            let out = match dest {
                Dest::Manifest | Dest::Skip => continue,
                Dest::Vault(parts) => target.join(parts.iter().collect::<PathBuf>()),
                Dest::DayDb => o.home.join(DB_FILE),
                Dest::Iwms => o.home.join(IWMS_FILE),
                Dest::Prompt(parts) => o.home.join(PROMPTS_DIR).join(parts.iter().collect::<PathBuf>()),
                Dest::Ai => {
                    let mut text = String::new();
                    f.read_to_string(&mut text)?;
                    new_ai = Some(serde_json::from_str(&text)?);
                    continue;
                }
                Dest::Settings => {
                    let mut text = String::new();
                    f.read_to_string(&mut text)?;
                    match serde_json::from_str::<Value>(&text) {
                        Ok(v) if v.is_object() => new_settings = Some(v),
                        _ => report.warnings.push("백업의 앱 설정을 읽지 못해 이 PC 의 설정을 썼습니다".into()),
                    }
                    continue;
                }
            };
            if *is_dir {
                fs::create_dir_all(&out)?;
                continue;
            }
            if out.is_dir() {
                report.warnings.push(format!("같은 이름의 폴더가 있어 건너뛰었습니다: {}", out.display()));
                continue;
            }
            if out.exists() {
                if let Dest::Vault(parts) = dest {
                    let to = aside_dir.join("vault").join(parts.iter().collect::<PathBuf>());
                    move_path(&out, &to)?;
                    journal.moved.push((out.clone(), to));
                    report.replaced += 1;
                }
            }
            if let Some(dir) = out.parent() {
                fs::create_dir_all(dir)?;
            }
            let time = f.last_modified().and_then(sys_time);
            let mut w = File::create(&out)?;
            journal.created.push(out.clone());
            io::copy(&mut f, &mut w)?;
            w.flush()?;
            if let Some(t) = time {
                let _ = w.set_modified(t);
            }
            report.files += 1;
            done += 1;
            if done % 20 == 0 || done == total {
                progress(Progress { done, total });
            }
        }

        // 3) 오늘의 한일의 경로 키를 새 Vault 로.
        if has(&Dest::DayDb) {
            let conn = Connection::open(o.home.join(DB_FILE))?;
            crate::daylog::migrate(&conn)?;
            report.rebased = crate::daylog::rebase_vault(&conn, &manifest.source_vault, o.vault)?;
        }

        // 4) AI 연결 — 백업에 키가 없으면 이 PC 의 키를 남긴다.
        if let Some(mut ai) = new_ai {
            let has_keys = strip_keys(&mut ai.clone(), false);
            if !has_keys {
                if let (Some(old), Some(fabrix)) =
                    (old_ai.as_ref().and_then(|v| v.get("fabrix")), ai.get_mut("fabrix").and_then(Value::as_object_mut))
                {
                    for k in AI_KEY_FIELDS {
                        if let Some(val) = old.get(k).filter(|v| v.as_str().is_some_and(|s| !s.is_empty())) {
                            fabrix.insert(k.to_string(), val.clone());
                            report.kept_keys = true;
                        }
                    }
                }
            }
            let path = o.home.join(AI_FILE);
            journal.created.push(path.clone());
            crate::fsops::replace_text(&path, &serde_json::to_string_pretty(&ai)?)?;
        }

        // 5) 설정 — 백업의 값에 새 Vault 경로, PC 마다 다른 값은 이 PC 것.
        let mut settings = new_settings.or_else(|| old_settings.clone()).unwrap_or_else(|| Value::Object(Default::default()));
        if let Some(obj) = settings.as_object_mut() {
            obj.insert("vault".into(), Value::String(o.vault.into()));
            for k in LOCAL_SETTINGS {
                let mine = old_settings.as_ref().and_then(|v| v.get(k)).cloned();
                obj.insert(k.into(), mine.unwrap_or(Value::String(String::new())));
            }
        }
        if let Some(dir) = o.settings.parent() {
            fs::create_dir_all(dir)?;
        }
        crate::fsops::replace_text(o.settings, &serde_json::to_string_pretty(&settings)?)?;
        Ok(())
    })();

    if let Err(e) = result {
        journal.rollback();
        let copy = aside_dir.join("settings.json");
        if let Ok(prev) = fs::read_to_string(&copy) {
            let _ = crate::fsops::replace_text(o.settings, &prev);
            let _ = fs::remove_file(&copy);
        }
        // 되돌리기가 다 되었으면 옮겨 둔 폴더는 빈 껍데기다 — 빈 폴더만 지운다(못 돌린 것이 있으면 남는다).
        for entry in WalkDir::new(&aside_dir).contents_first(true).into_iter().flatten() {
            if entry.file_type().is_dir() {
                let _ = fs::remove_dir(entry.path());
            }
        }
        return Err(e);
    }

    // 6) 심볼릭 링크 — 가리키던 것이 이 PC 에도 있을 때만. 실패는 복원을 되돌릴 일이 아니라 목록으로 알린다.
    for link in &manifest.links {
        let Some((Dest::Vault(parts), _)) = classify(&format!("vault/{}", link.path)) else {
            report.links_failed.push(link.clone());
            continue;
        };
        let at = target.join(parts.iter().collect::<PathBuf>());
        let to = Path::new(&link.target);
        let resolved = if to.is_absolute() { to.to_path_buf() } else { at.parent().unwrap_or(&target).join(to) };
        if let Some(dir) = at.parent() {
            let _ = fs::create_dir_all(dir);
        }
        if link.target.is_empty() || !resolved.exists() || at.exists() || crate::fsops::make_symlink(&resolved, &at).is_err() {
            report.links_failed.push(link.clone());
        }
    }

    if aside_dir.exists() {
        report.aside = Some(aside_dir.to_string_lossy().into_owned());
    }
    Ok(report)
}

// ---------------------------------------------------------------------------
// 테스트
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    /// 다른 모듈의 테스트와 같은 방식의 임시 폴더 — `tempfile` 은 이 프로젝트의 dev-dependency 가 아니다.
    struct TempDir(PathBuf);

    impl TempDir {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "contextflow-backup-{}-{}",
                tag,
                SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
            ));
            fs::create_dir_all(&dir).unwrap();
            TempDir(dir)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn write(path: &Path, text: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn s(p: &Path) -> String {
        p.to_string_lossy().replace('\\', "/")
    }

    /// PC 하나: Vault · 홈 · 설정 파일.
    struct Pc {
        _dir: TempDir,
        vault: PathBuf,
        home: PathBuf,
        settings: PathBuf,
    }

    fn pc(tag: &str) -> Pc {
        let dir = TempDir::new(tag);
        let vault = dir.path().join("Vault");
        let home = dir.path().join("home").join(".contextflow");
        let settings = dir.path().join("config").join("settings.json");
        fs::create_dir_all(&vault).unwrap();
        fs::create_dir_all(&home).unwrap();
        Pc { vault, home, settings, _dir: dir }
    }

    fn seed(p: &Pc) {
        let v = &p.vault;
        write(&v.join("Tasks/알파/index.md"), "---\ntitle: 알파\n---\n## 개요\n");
        write(&v.join("Tasks/알파/.context_snapshot.json"), "{\"notepad\":\"메모\"}");
        write(&v.join("Tasks/알파/자료/그림.png"), "png");
        write(&v.join("Archive/2026-11/베타/index.md"), "---\ntitle: 베타\n---\n");
        write(&v.join("Templates/주간.md"), "# 주간");
        write(&v.join(".obsidian/app.json"), "{}");
        fs::create_dir_all(v.join("Wiki/빈 폴더")).unwrap();
        // 넣지 않을 것
        write(&v.join("Tasks/알파/.index.md.123-1.tmp"), "half");
        write(&v.join("Tasks/알파/노트.md.tmp"), "half");
        write(&v.join("Tasks/.삭제 중 감마/index.md"), "doomed");

        let vs = s(v);
        let conn = Connection::open(p.home.join(DB_FILE)).unwrap();
        conn.execute_batch("PRAGMA journal_mode = WAL;").unwrap();
        crate::daylog::migrate(&conn).unwrap();
        let folder = format!("{vs}\\Tasks\\알파");
        conn.execute(
            "INSERT INTO entries(day, vault_root, folder, title, body, at, seq, created_at, updated_at)
             VALUES ('2026-12-01', ?1, ?2, '알파', '', '09:00', 1, 'x', 'x'),
                    ('2026-12-01', ?1, NULL, '자유', '', '10:00', 2, 'x', 'x'),
                    ('2026-12-01', '/other', NULL, '다른 Vault', '', '11:00', 3, 'x', 'x')",
            (&vs, &folder),
        )
        .unwrap();
        conn.execute(
            "INSERT INTO inline_templates(id, vault_root, name, pattern, created_at, updated_at)
             VALUES ('t1', ?1, 'DNS', '{도메인}', 'x', 'x')",
            [&vs],
        )
        .unwrap();
        // WAL 에만 있는 쓰기도 백업에 들어가야 한다 — 연결을 열어 둔 채로 백업한다.
        std::mem::forget(conn);

        write(
            &p.home.join(AI_FILE),
            r#"{"version":2,"fabrix":{"endpointUrl":"https://h/api-chat","clientKey":"KEY","openapiToken":"TOK"}}"#,
        );
        write(&p.home.join(IWMS_FILE), r#"{"baseUrl":"http://i"}"#);
        write(&p.home.join("prompts/요약.md"), "요약하라");
        write(&p.home.join("browser/Cookies"), "secret");
        write(&p.settings, &format!(r#"{{"vault":"{vs}","threshold":70,"webBrowser":"C:/old/chrome.exe"}}"#));
    }

    fn backup(p: &Pc, dest: &Path, ai_keys: bool) -> Manifest {
        let vs = s(&p.vault);
        create(
            &CreateOptions { vault: &vs, home: &p.home, settings: &p.settings, dest, ai_keys, app_version: "9.9.9" },
            &mut |_| {},
        )
        .unwrap()
    }

    fn names(path: &Path) -> Vec<String> {
        let mut zip = open_archive(path).unwrap();
        (0..zip.len()).map(|i| zip.by_index(i).unwrap().name().to_string()).collect()
    }

    #[test]
    fn create_packs_the_vault_and_home_but_not_temp_files_or_the_browser_profile() {
        let a = pc("create");
        seed(&a);
        let dest = a._dir.path().join("백업.zip");
        let m = backup(&a, &dest, false);
        let n = names(&dest);
        for want in [
            "vault/Tasks/알파/index.md",
            "vault/Tasks/알파/.context_snapshot.json",
            "vault/Tasks/알파/자료/그림.png",
            "vault/.obsidian/app.json",
            "vault/Wiki/빈 폴더/",
            "home/today.db",
            "home/ai.json",
            "home/iwms.json",
            "home/prompts/요약.md",
            "config/settings.json",
            "manifest.json",
        ] {
            assert!(n.iter().any(|x| x == want), "{want} 가 없다: {n:?}");
        }
        assert!(!n.iter().any(|x| x.ends_with(".tmp") || x.contains("삭제 중") || x.contains("browser")), "{n:?}");
        assert_eq!(m.counts.tasks, 1);
        assert_eq!(m.counts.archived, 1);
        assert_eq!(m.counts.day_entries, 3);
        assert_eq!(m.counts.templates, 1);
        assert!(m.includes.day_log && m.includes.ai && m.includes.iwms && m.includes.prompts && m.includes.settings);
        assert!(!m.includes.ai_keys);
        assert_eq!(inspect(&dest).unwrap(), m);
        // 임시 파일이 남지 않는다.
        assert!(fs::read_dir(a._dir.path()).unwrap().all(|e| !e.unwrap().file_name().to_string_lossy().ends_with(".tmp")));
        assert!(fs::read_dir(&a.home).unwrap().all(|e| !e.unwrap().file_name().to_string_lossy().ends_with(".tmp")));
    }

    #[test]
    fn keys_go_in_only_when_asked() {
        let a = pc("keys");
        seed(&a);
        let read_ai = |dest: &Path| -> Value {
            let mut zip = open_archive(dest).unwrap();
            let mut text = String::new();
            zip.by_name("home/ai.json").unwrap().read_to_string(&mut text).unwrap();
            serde_json::from_str(&text).unwrap()
        };
        let without = a._dir.path().join("a.zip");
        backup(&a, &without, false);
        let v = read_ai(&without);
        assert_eq!(v["fabrix"]["endpointUrl"], "https://h/api-chat");
        assert!(v["fabrix"].get("clientKey").is_none() && v["fabrix"].get("openapiToken").is_none());

        let with = a._dir.path().join("b.zip");
        let m = backup(&a, &with, true);
        assert!(m.includes.ai_keys);
        assert_eq!(read_ai(&with)["fabrix"]["clientKey"], "KEY");
    }

    #[test]
    fn a_backup_saved_inside_the_vault_does_not_pack_itself() {
        let a = pc("inside");
        seed(&a);
        let dest = a.vault.join("백업.zip");
        backup(&a, &dest, false);
        // 두 번째 백업은 첫 번째를 담지만(사용자의 파일이다) 자기 자신은 담지 않는다.
        backup(&a, &dest, false);
        assert!(!names(&dest).iter().any(|x| x == "vault/백업.zip"));
    }

    #[test]
    fn restore_on_another_pc_rebuilds_everything_and_rebases_paths() {
        let a = pc("from");
        seed(&a);
        let dest = a._dir.path().join("백업.zip");
        backup(&a, &dest, false);

        let b = pc("to");
        // 새 PC 의 첫 실행이 만든 빈 골격 · 이 PC 의 설정과 키.
        fs::create_dir_all(b.vault.join("Tasks")).unwrap();
        fs::create_dir_all(b.vault.join("Templates")).unwrap();
        write(&b.vault.join(".obsidian/app.json"), "{\"new\":true}");
        write(&b.home.join(AI_FILE), r#"{"version":2,"fabrix":{"clientKey":"MINE","openapiToken":"MYTOK"}}"#);
        write(&b.settings, r#"{"vault":"","webBrowser":"D:/chrome.exe"}"#);
        let target = format!("{}/새 Vault", s(b._dir.path()));

        let r = restore(
            &RestoreOptions { src: &dest, vault: &target, home: &b.home, settings: &b.settings, stamp: "T1" },
            &mut |_| {},
        )
        .unwrap();
        let tv = PathBuf::from(&target);
        assert_eq!(fs::read_to_string(tv.join("Tasks/알파/index.md")).unwrap(), "---\ntitle: 알파\n---\n## 개요\n");
        assert_eq!(fs::read_to_string(tv.join("Tasks/알파/.context_snapshot.json")).unwrap(), "{\"notepad\":\"메모\"}");
        assert!(tv.join("Wiki/빈 폴더").is_dir());
        assert!(tv.join("Archive/2026-11/베타/index.md").is_file());
        assert_eq!(fs::read_to_string(b.home.join("prompts/요약.md")).unwrap(), "요약하라");
        assert!(!b.home.join("browser").exists());

        // 오늘의 한일 — 경로 키가 새 Vault 로, 다른 Vault 의 줄은 그대로.
        assert_eq!(r.rebased, 2);
        let conn = Connection::open(b.home.join(DB_FILE)).unwrap();
        let rows: Vec<(String, Option<String>)> = conn
            .prepare("SELECT vault_root, folder FROM entries ORDER BY seq")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        assert_eq!(rows[0], (target.clone(), Some(format!("{target}\\Tasks\\알파"))));
        assert_eq!(rows[1], (target.clone(), None));
        assert_eq!(rows[2], ("/other".to_string(), None));
        let tpl: String = conn.query_row("SELECT vault_root FROM inline_templates", [], |r| r.get(0)).unwrap();
        assert_eq!(tpl, target);

        // AI — 백업에 키가 없으니 이 PC 의 키를 남긴다. 주소는 백업 것.
        assert!(r.kept_keys);
        let ai: Value = serde_json::from_str(&fs::read_to_string(b.home.join(AI_FILE)).unwrap()).unwrap();
        assert_eq!(ai["fabrix"]["clientKey"], "MINE");
        assert_eq!(ai["fabrix"]["endpointUrl"], "https://h/api-chat");

        // 설정 — 백업 값 + 새 Vault, 브라우저 경로는 이 PC 것.
        let st: Value = serde_json::from_str(&fs::read_to_string(&b.settings).unwrap()).unwrap();
        assert_eq!(st["vault"], target.as_str());
        assert_eq!(st["threshold"], 70);
        assert_eq!(st["webBrowser"], "D:/chrome.exe");

        // 이 PC 의 지금 것은 옮겨 두었다.
        let aside = PathBuf::from(r.aside.unwrap());
        assert!(aside.ends_with("restore-backup-T1"));
        assert!(aside.join(AI_FILE).is_file());
        assert!(aside.join("settings.json").is_file());
        assert_eq!(r.replaced, 0);
    }

    #[test]
    fn restore_moves_skeleton_files_it_overwrites_aside() {
        let a = pc("skel-from");
        seed(&a);
        let dest = a._dir.path().join("백업.zip");
        backup(&a, &dest, false);
        let b = pc("skel-to");
        write(&b.vault.join(".obsidian/app.json"), "{\"new\":true}");
        let target = s(&b.vault);
        let r = restore(
            &RestoreOptions { src: &dest, vault: &target, home: &b.home, settings: &b.settings, stamp: "T2" },
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(r.replaced, 1);
        assert_eq!(fs::read_to_string(b.vault.join(".obsidian/app.json")).unwrap(), "{}");
        let aside = PathBuf::from(r.aside.unwrap());
        assert_eq!(fs::read_to_string(aside.join("vault/.obsidian/app.json")).unwrap(), "{\"new\":true}");
    }

    #[test]
    fn restore_accepts_a_fresh_vault_with_only_the_first_run_sample_and_sets_it_aside() {
        let a = pc("seed-from");
        seed(&a);
        let dest = a._dir.path().join("백업.zip");
        backup(&a, &dest, false);
        let b = pc("seed-to");
        crate::vault::seed_sample(&b.vault).unwrap();
        let sample: Vec<_> = fs::read_dir(b.vault.join(TASKS_DIR)).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(sample.len(), 1);
        let target = s(&b.vault);
        let r = restore(
            &RestoreOptions { src: &dest, vault: &target, home: &b.home, settings: &b.settings, stamp: "T6" },
            &mut |_| {},
        )
        .unwrap();
        let tasks: Vec<String> = fs::read_dir(b.vault.join(TASKS_DIR))
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|n| !n.starts_with('.'))
            .collect();
        assert_eq!(tasks, ["알파"]);
        assert!(!b.vault.join(TEMPLATES_DIR).join(format!("{SAMPLE_TEMPLATE}.md")).exists());
        let aside = PathBuf::from(r.aside.unwrap()).join("첫 실행 견본");
        assert!(aside.join(TASKS_DIR).join(&sample[0]).join("index.md").is_file());

        // 견본을 고쳤으면 사용자의 업무다 — 거절한다.
        let c = pc("seed-edited");
        crate::vault::seed_sample(&c.vault).unwrap();
        let folder = fs::read_dir(c.vault.join(TASKS_DIR)).unwrap().next().unwrap().unwrap().path();
        write(&folder.join("메모.md"), "내 메모");
        let target = s(&c.vault);
        let err = restore(
            &RestoreOptions { src: &dest, vault: &target, home: &c.home, settings: &c.settings, stamp: "T7" },
            &mut |_| {},
        )
        .unwrap_err();
        assert_eq!(err.kind, "not_empty");
    }

    #[test]
    fn restore_refuses_a_vault_that_already_has_tasks_and_changes_nothing() {
        let a = pc("busy-from");
        seed(&a);
        let dest = a._dir.path().join("백업.zip");
        backup(&a, &dest, false);
        let b = pc("busy-to");
        write(&b.vault.join("Tasks/내 업무/index.md"), "mine");
        write(&b.home.join(IWMS_FILE), "{\"mine\":1}");
        let target = s(&b.vault);
        let err = restore(
            &RestoreOptions { src: &dest, vault: &target, home: &b.home, settings: &b.settings, stamp: "T3" },
            &mut |_| {},
        )
        .unwrap_err();
        assert_eq!(err.kind, "not_empty");
        assert_eq!(fs::read_to_string(b.home.join(IWMS_FILE)).unwrap(), "{\"mine\":1}");
        assert!(!b.home.join("restore-backup-T3").exists());
    }

    #[test]
    fn restore_refuses_paths_that_escape() {
        for bad in ["vault/../evil.md", "/etc/passwd", "vault/C:/x.md", "vault\\..\\x", "home/browser/Cookies", "other.txt"] {
            assert!(classify(bad).is_none(), "{bad}");
        }
        assert_eq!(classify("vault/Tasks/a.md"), Some((Dest::Vault(vec!["Tasks".into(), "a.md".into()]), false)));

        let b = pc("slip");
        let dest = b._dir.path().join("evil.zip");
        let mut zip = ZipWriter::new(File::create(&dest).unwrap());
        let m = Manifest {
            format: FORMAT.into(),
            version: VERSION,
            app_version: String::new(),
            created_at: String::new(),
            source_vault: "/v".into(),
            includes: Includes::default(),
            counts: Counts::default(),
            links: Vec::new(),
            warnings: Vec::new(),
        };
        zip.start_file(MANIFEST, SimpleFileOptions::default()).unwrap();
        zip.write_all(serde_json::to_string(&m).unwrap().as_bytes()).unwrap();
        zip.start_file("vault/../../escaped.md", SimpleFileOptions::default()).unwrap();
        zip.write_all(b"x").unwrap();
        zip.finish().unwrap();
        let target = s(&b.vault);
        let err = restore(
            &RestoreOptions { src: &dest, vault: &target, home: &b.home, settings: &b.settings, stamp: "T4" },
            &mut |_| {},
        )
        .unwrap_err();
        assert_eq!(err.kind, "invalid");
        assert!(!b._dir.path().join("escaped.md").exists());
    }

    #[test]
    fn inspect_rejects_other_zips_and_newer_formats() {
        let d = TempDir::new("inspect");
        let plain = d.path().join("plain.zip");
        let mut zip = ZipWriter::new(File::create(&plain).unwrap());
        zip.start_file("a.txt", SimpleFileOptions::default()).unwrap();
        zip.finish().unwrap();
        assert_eq!(inspect(&plain).unwrap_err().kind, "invalid");

        let newer = d.path().join("newer.zip");
        let mut zip = ZipWriter::new(File::create(&newer).unwrap());
        zip.start_file(MANIFEST, SimpleFileOptions::default()).unwrap();
        zip.write_all(format!(r#"{{"format":"{FORMAT}","version":99,"sourceVault":"/v"}}"#).as_bytes()).unwrap();
        zip.finish().unwrap();
        assert!(inspect(&newer).unwrap_err().message.contains("새 버전"));
    }

    #[test]
    fn file_times_survive_the_round_trip() {
        let a = pc("time");
        seed(&a);
        let note = a.vault.join("Tasks/알파/index.md");
        let old = SystemTime::now() - std::time::Duration::from_secs(40 * 24 * 3600);
        File::options().write(true).open(&note).unwrap().set_modified(old).unwrap();
        let dest = a._dir.path().join("백업.zip");
        backup(&a, &dest, false);
        let b = pc("time-to");
        let target = s(&b.vault);
        restore(
            &RestoreOptions { src: &dest, vault: &target, home: &b.home, settings: &b.settings, stamp: "T5" },
            &mut |_| {},
        )
        .unwrap();
        let got = fs::metadata(b.vault.join("Tasks/알파/index.md")).unwrap().modified().unwrap();
        let diff = got.duration_since(old).unwrap_or_else(|e| e.duration());
        assert!(diff.as_secs() <= 2, "{diff:?}");
    }
}
