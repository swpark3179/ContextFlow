//! 업무 보드의 **요청 분석** — 입력한 글과 첨부(메일 · 파일 · 폴더)를 읽어 위키에 비추어 분석한다(프런트
//! `lib/review/collect.ts` · `lib/wiki/review.ts`).
//!
//! 여기는 그 앞단이다.
//!
//! * `.eml` 을 풀어(`eml.rs`) 머리 줄 · 본문 · 그림 · 첨부 이름을 돌려준다. 그림은 `~/.contextflow/tmp/review/<회차>/` 에
//!   임시로 둔다 — 분석 창이 썸네일(`asset:`)로 보이고, 이미지 분석에 보내고, 업무로 등록하면 업무 폴더로 복사한다.
//!   창을 닫으면 지우고(`review_cleanup`), 하루 지난 회차는 다음 분석 때 치운다.
//! * 붙여넣은 그림 · 웹뷰가 PNG 로 바꾼 그림(GIF · BMP · WebP)도 같은 곳에 둔다(`review_save_image`).
//! * 첨부 경로를 펼친다(`review_scan` — 폴더는 하위까지, 파일 학습과 같은 걷기 `wiki_files::walk_dir`).
//! * 파일 하나를 읽는다(`review_read_file`) — 텍스트(CP949 · UTF-16 판별) · 메일 · Office/hwpx(`extract.rs`) · 그림(임시
//!   폴더로 복사). DRM 으로 보이거나 읽지 못하면 오류가 아니라 **건너뜀 사유**를 돌려준다 — 분석은 다음 파일로 이어 간다.
//! * 그림 한 장을 FabriX I2T 로 분석한다(`fabrix::image`). 임시 폴더 밖의 파일은 받지 않는다.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde::Serialize;

use crate::error::{AppError, Result};

/// 하루 지난 회차는 지운다.
const KEEP: Duration = Duration::from_secs(24 * 3600);
/// 붙여넣는 그림 한 장의 상한.
const IMAGE_MAX: usize = 32 * 1024 * 1024;
/// 첨부 경로 하나를 펼칠 때 목록에 싣는 파일 수.
pub const SCAN_MAX: usize = 1000;
/// 파일 하나에서 꺼내는 글자 수 — 파일별 상세 리포트가 20,000자씩 네 부분으로 나눠 끝까지 읽는다(웹 쪽
/// `REPORT_PART_CHARS` × `REPORT_PARTS_MAX`). 종합 분석에는 상한(`MATERIALS_CAP`) 안에서 나눠 싣거나 줄여 싣는다.
pub const READ_CAP: usize = 80_000;
/// Office · hwpx 파일 크기 상한.
const OFFICE_LIMIT: u64 = 50 * 1024 * 1024;
/// 그림으로 보는 확장자.
const IMAGE_EXTS: [&str; 6] = ["png", "jpg", "jpeg", "gif", "webp", "bmp"];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewImage {
    pub name: String,
    pub mime: String,
    /// 임시 폴더 안의 절대 경로(`/` 구분).
    pub path: String,
    pub size: usize,
    /// 본문에 든 그림(cid · inline) — 따로 붙인 첨부와 가른다.
    pub inline: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewAttachment {
    pub name: String,
    pub mime: String,
    pub size: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedMail {
    /// 원본 .eml 경로.
    pub path: String,
    /// 이 회차의 임시 폴더.
    pub dir: String,
    pub subject: String,
    pub from: String,
    pub to: Vec<String>,
    pub cc: Vec<String>,
    pub date: Option<String>,
    pub text: String,
    pub images: Vec<ReviewImage>,
    pub attachments: Vec<ReviewAttachment>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedImage {
    pub path: String,
    pub dir: String,
}

fn norm(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

/// 검토 임시 폴더의 뿌리 — `~/.contextflow/tmp/review`.
pub fn review_root() -> Result<PathBuf> {
    let home = crate::app_home().map_err(|e| AppError::io(e))?;
    Ok(home.join("tmp").join("review"))
}

/// 하루 지난 회차를 지운다(실패는 무시 — 다음에 또 지운다).
fn prune(root: &Path) {
    let Ok(entries) = fs::read_dir(root) else { return };
    let now = SystemTime::now();
    for e in entries.flatten() {
        let old = e
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| now.duration_since(t).ok())
            .map(|d| d > KEEP)
            .unwrap_or(false);
        if old {
            let _ = fs::remove_dir_all(e.path());
        }
    }
}

/// 새 회차 폴더.
fn new_dir(root: &Path) -> Result<PathBuf> {
    prune(root);
    let base = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
    let mut d = root.join(&base);
    let mut n = 2;
    while d.exists() {
        d = root.join(format!("{base}-{n}"));
        n += 1;
    }
    fs::create_dir_all(&d)?;
    Ok(d)
}

/// `path` 가 검토 임시 폴더 안인가 — 밖의 파일을 분석 · 삭제하지 않는다.
fn inside(root: &Path, path: &Path) -> bool {
    match (fs::canonicalize(root), fs::canonicalize(path)) {
        (Ok(r), Ok(p)) => p.starts_with(&r) && p != r,
        _ => false,
    }
}

/// 파일 이름 위생 — 경로 문자를 걷고, 앞에 순번을 붙여 같은 이름이 겹치지 않게.
fn file_name(n: usize, name: &str) -> String {
    let clean = if name.trim().is_empty() { String::new() } else { crate::vault::sanitize_name(name) };
    let clean = clean.trim().trim_start_matches('.');
    format!("{n:02}-{}", if clean.is_empty() { "image" } else { clean })
}

fn parse_eml(path: &str) -> Result<ParsedMail> {
    let src = PathBuf::from(path.trim());
    let meta = fs::metadata(&src).map_err(|e| AppError::new("not_found", format!("메일 파일을 읽지 못했습니다: {e}")))?;
    if meta.len() > crate::eml::EML_READ_LIMIT {
        return Err(AppError::new("too_large", "메일 파일이 너무 큽니다(30MB 상한)"));
    }
    let bytes = fs::read(&src)?;
    let mail = crate::eml::parse(&bytes).ok_or_else(|| AppError::new("invalid", "메일(.eml)로 읽히지 않습니다"))?;
    let root = review_root()?;
    fs::create_dir_all(&root)?;
    let dir = new_dir(&root)?;
    let mut images = Vec::new();
    for (i, img) in mail.images.iter().enumerate() {
        let target = dir.join(file_name(i + 1, &img.name));
        fs::write(&target, &img.bytes)?;
        images.push(ReviewImage {
            name: img.name.clone(),
            mime: img.mime.clone(),
            path: norm(&target),
            size: img.bytes.len(),
            inline: img.inline,
        });
    }
    Ok(ParsedMail {
        path: norm(&src),
        dir: norm(&dir),
        subject: mail.subject,
        from: mail.from,
        to: mail.to,
        cc: mail.cc,
        date: mail.date,
        text: mail.text,
        images,
        attachments: mail
            .attachments
            .into_iter()
            .map(|a| ReviewAttachment { name: a.name, mime: a.mime, size: a.size })
            .collect(),
    })
}

/// 메일 파일 → 머리 줄 · 본문 · 그림(임시 폴더) · 첨부 이름. 임시 폴더를 `asset:` 스코프에 연다(썸네일).
#[tauri::command]
pub async fn review_parse_eml(app: tauri::AppHandle, path: String) -> Result<ParsedMail> {
    let out = tauri::async_runtime::spawn_blocking(move || parse_eml(&path))
        .await
        .map_err(|e| AppError::io(format!("메일 읽기가 중단되었습니다: {e}")))??;
    allow_preview(&app);
    Ok(out)
}

fn allow_preview(app: &tauri::AppHandle) {
    use tauri::Manager;
    if let Ok(root) = review_root() {
        let _ = fs::create_dir_all(&root);
        if let Err(e) = app.asset_protocol_scope().allow_directory(&root, true) {
            eprintln!("asset 스코프에 검토 임시 폴더를 등록하지 못했습니다: {e}");
        }
    }
}

/// 붙여넣은 그림 · PNG 로 바꾼 그림을 임시 폴더에 둔다. 바이트는 본문 그대로, 확장자는 `x-cf-ext`, 이어 쓸 회차 폴더는
/// `x-cf-dir`(퍼센트 인코딩, 없으면 새 회차).
#[tauri::command]
pub fn review_save_image(app: tauri::AppHandle, request: tauri::ipc::Request<'_>) -> Result<SavedImage> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(AppError::new("invalid_image", "이미지 데이터가 바이트로 오지 않았습니다"));
    };
    if bytes.is_empty() || bytes.len() > IMAGE_MAX {
        return Err(AppError::new("invalid_image", "이미지가 비었거나 너무 큽니다"));
    }
    let header = |key: &str| -> Option<String> {
        request
            .headers()
            .get(key)
            .and_then(|v| v.to_str().ok())
            .and_then(|raw| urlencoding::decode(raw).ok().map(|v| v.into_owned()))
            .filter(|v| !v.trim().is_empty())
    };
    let ext = header("x-cf-ext").unwrap_or_else(|| "png".into()).trim_start_matches('.').to_ascii_lowercase();
    if !["png", "jpg", "jpeg", "gif", "webp", "bmp"].contains(&ext.as_str()) {
        return Err(AppError::new("invalid_image", format!("지원하지 않는 이미지 형식입니다: {ext}")));
    }
    let root = review_root()?;
    fs::create_dir_all(&root)?;
    let dir = match header("x-cf-dir") {
        Some(d) if inside(&root, Path::new(&d)) => PathBuf::from(d),
        _ => new_dir(&root)?,
    };
    let n = fs::read_dir(&dir).map(|r| r.count()).unwrap_or(0) + 1;
    let target = dir.join(format!("{n:02}-pasted.{ext}"));
    fs::write(&target, bytes)?;
    allow_preview(&app);
    Ok(SavedImage { path: norm(&target), dir: norm(&dir) })
}

/// 그림 한 장을 FabriX I2T 로 분석한다. 임시 폴더 안의 파일만. 오류의 `kind` 는 FabriX 분류
/// (`unsupported_image_format` · `content_filter` · `image_not_analyzed` · `invalid_api_key` …)다.
#[tauri::command]
pub async fn review_analyze_image(path: String, question: String) -> Result<crate::fabrix::image::ImageAnswer> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = review_root()?;
        let p = PathBuf::from(path.trim());
        if !inside(&root, &p) {
            return Err(AppError::new("invalid_path", "검토 임시 폴더 밖의 그림은 분석하지 않습니다"));
        }
        let bytes = fs::read(&p)?;
        let conn = crate::fabrix::client::current_conn().map_err(fabrix_error)?;
        crate::fabrix::image::analyze(&conn, bytes, &question).map_err(fabrix_error)
    })
    .await
    .map_err(|e| AppError::io(format!("이미지 분석이 중단되었습니다: {e}")))?
}

// ---------------------------------------------------------------------------
// 첨부 펼치기 · 파일 읽기
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ScanFile {
    pub path: String,
    /// 첨부 경로 기준 상대 경로(파일을 직접 골랐으면 이름).
    pub rel: String,
    pub name: String,
    pub size: u64,
    /// `text` · `eml` · `office` · `image` · `other`
    pub kind: String,
    pub ext: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanRoot {
    pub path: String,
    pub name: String,
    pub is_dir: bool,
    pub files: Vec<ScanFile>,
    /// `SCAN_MAX` 에서 끊었다.
    pub truncated: bool,
    /// 경로를 찾지 못했다.
    pub missing: bool,
}

/// 형식 — 확장자로만 가른다(속이 다른 것은 읽을 때 `extract::detect_drm` 이 본다).
pub fn kind_of(name: &str) -> &'static str {
    let ext = crate::fsops::ext_of(name);
    if ext == "eml" {
        "eml"
    } else if crate::fsops::is_text(name) {
        "text"
    } else if crate::extract::is_office(&ext) {
        "office"
    } else if IMAGE_EXTS.contains(&ext.as_str()) {
        "image"
    } else {
        "other"
    }
}

fn scan_file(path: &Path, rel: String, size: u64) -> ScanFile {
    let name = path.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    ScanFile {
        path: norm(path),
        rel,
        kind: kind_of(&name).to_string(),
        ext: crate::fsops::ext_of(&name),
        name,
        size,
    }
}

/// 첨부 경로 하나 → 파일 목록(폴더면 하위까지 이름순).
pub fn scan_root(raw: &str) -> ScanRoot {
    let root = PathBuf::from(raw.trim());
    let name = root.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| norm(&root));
    let mut out = ScanRoot { path: norm(&root), name, is_dir: false, files: Vec::new(), truncated: false, missing: false };
    let Ok(meta) = fs::symlink_metadata(&root) else {
        out.missing = true;
        return out;
    };
    if meta.is_file() {
        let rel = out.name.clone();
        out.files.push(scan_file(&root, rel, meta.len()));
        return out;
    }
    if !meta.is_dir() {
        out.missing = true;
        return out;
    }
    out.is_dir = true;
    let mut files = Vec::new();
    let done = crate::wiki_files::walk_dir(&root, |path, rel| {
        if files.len() >= SCAN_MAX {
            return false;
        }
        let size = fs::symlink_metadata(path).map(|m| m.len()).unwrap_or(0);
        files.push(scan_file(path, rel, size));
        true
    });
    out.files = files;
    out.truncated = !done;
    out
}

#[tauri::command]
pub async fn review_scan(paths: Vec<String>) -> Result<Vec<ScanRoot>> {
    tauri::async_runtime::spawn_blocking(move || paths.iter().map(|p| scan_root(p)).collect())
        .await
        .map_err(|e| AppError::io(format!("첨부 목록을 만들지 못했습니다: {e}")))
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReadSkip {
    /// `drm` · `unsupported` · `too_large` · `empty` · `failed`
    pub code: String,
    pub reason: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadImage {
    /// 검토 임시 폴더로 복사한 그림.
    pub path: String,
    pub dir: String,
    pub size: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadOut {
    pub path: String,
    pub name: String,
    pub kind: String,
    /// 형식 이름(`Word 문서` · `텍스트` …).
    pub label: String,
    pub text: String,
    /// 원본 글자 수(자르기 전, Office 는 상한까지 센 값).
    pub chars: usize,
    pub truncated: bool,
    pub image: Option<ReadImage>,
    pub skip: Option<ReadSkip>,
}

fn skip(code: &str, reason: impl Into<String>) -> Option<ReadSkip> {
    Some(ReadSkip { code: code.into(), reason: reason.into() })
}

/// 읽지 않는 형식의 사유 — 형식마다 다음에 할 일을 붙인다.
fn unsupported_reason(ext: &str) -> String {
    match ext {
        "pdf" => "PDF 는 읽지 않습니다 — 글을 복사해 입력란에 붙여 넣어 주세요".into(),
        "doc" | "xls" | "ppt" => "옛 Office 형식(바이너리)은 읽지 않습니다 — docx · xlsx · pptx 로 저장해 주세요".into(),
        "hwp" => "한글(.hwp) 바이너리는 읽지 않습니다 — hwpx 로 저장해 주세요".into(),
        "zip" | "7z" | "rar" | "alz" | "egg" | "tar" | "gz" => "압축 파일은 풀지 않습니다 — 풀어서 폴더로 첨부해 주세요".into(),
        "" => "확장자가 없어 형식을 알 수 없습니다".into(),
        e => format!("읽지 않는 형식입니다(.{e})"),
    }
}

fn label_of(kind: &str, ext: &str) -> String {
    match kind {
        "text" => "텍스트".into(),
        "eml" => "메일".into(),
        "office" => crate::extract::office_label(ext).into(),
        "image" => "그림".into(),
        _ if ext.is_empty() => "파일".into(),
        _ => format!("{} 파일", ext.to_ascii_uppercase()),
    }
}

fn head_of(path: &Path, n: usize) -> std::io::Result<Vec<u8>> {
    use std::io::Read;
    let mut f = fs::File::open(path)?;
    let mut buf = vec![0u8; n];
    let mut got = 0;
    while got < n {
        let k = f.read(&mut buf[got..])?;
        if k == 0 {
            break;
        }
        got += k;
    }
    buf.truncate(got);
    Ok(buf)
}

fn cap_text(raw: &str) -> (String, usize, bool) {
    let raw = raw.replace("\r\n", "\n");
    let raw = raw.trim();
    let chars = raw.chars().count();
    if chars <= READ_CAP {
        return (raw.to_string(), chars, false);
    }
    (raw.chars().take(READ_CAP).collect(), chars, true)
}

/// 파일 하나를 읽는다. 실패도 `skip` 으로 돌려준다(`Err` 는 내지 않는다). 그림은 `dir`(검토 임시 폴더 안, 없으면 새 회차)로
/// 복사한다 — 이미지 분석은 임시 폴더 안의 파일만 받는다.
pub fn read_one(path: &str, dir: Option<&str>) -> ReadOut {
    let p = PathBuf::from(path.trim());
    let name = p.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let kind = kind_of(&name);
    let ext = crate::fsops::ext_of(&name);
    let mut out = ReadOut {
        path: norm(&p),
        name: name.clone(),
        kind: kind.into(),
        label: label_of(kind, &ext),
        text: String::new(),
        chars: 0,
        truncated: false,
        image: None,
        skip: None,
    };
    let meta = match fs::metadata(&p) {
        Ok(m) if m.is_file() => m,
        Ok(_) => {
            out.skip = skip("failed", "파일이 아닙니다");
            return out;
        }
        Err(e) => {
            out.skip = skip("failed", format!("파일을 찾지 못했습니다({e})"));
            return out;
        }
    };
    let len = meta.len();
    if len == 0 {
        out.skip = skip("empty", "빈 파일입니다");
        return out;
    }
    let limit = match kind {
        "text" => crate::wiki_files::TEXT_LIMIT,
        "eml" => crate::eml::EML_READ_LIMIT,
        "office" => OFFICE_LIMIT,
        "image" => IMAGE_MAX as u64,
        _ => u64::MAX,
    };
    if len > limit {
        out.skip = skip("too_large", format!("파일이 커서 읽지 않습니다({}, 상한 {})", crate::fsops::human_size(len), crate::fsops::human_size(limit)));
        return out;
    }
    let head = match head_of(&p, 4096) {
        Ok(h) => h,
        Err(e) => {
            out.skip = skip("failed", format!("파일을 열지 못했습니다({e}) — 다른 프로그램이 잡고 있거나 권한이 없습니다"));
            return out;
        }
    };
    if let Some(reason) = crate::extract::detect_drm(&head, &ext, kind == "text" || kind == "eml") {
        out.skip = skip("drm", reason);
        return out;
    }
    match kind {
        "text" | "eml" => {
            let bytes = match fs::read(&p) {
                Ok(b) => b,
                Err(e) => {
                    out.skip = skip("failed", format!("파일을 읽지 못했습니다({e})"));
                    return out;
                }
            };
            let raw = if kind == "eml" {
                crate::eml::parse(&bytes).map(|m| crate::eml::to_text(&m)).unwrap_or_else(|| crate::wiki_files::decode_text(&bytes))
            } else {
                crate::wiki_files::decode_text(&bytes)
            };
            let bad = raw.chars().filter(|&c| c == '\u{FFFD}').count();
            if bad > 32 && bad * 20 > raw.chars().count() {
                out.skip = skip("failed", "글자로 읽히지 않습니다(문자 인코딩을 알 수 없음)");
                return out;
            }
            let (text, chars, truncated) = cap_text(&raw);
            if text.is_empty() {
                out.skip = skip("empty", "읽을 글이 없습니다");
                return out;
            }
            out.text = text;
            out.chars = chars;
            out.truncated = truncated;
        }
        "office" => {
            let file = match fs::File::open(&p) {
                Ok(f) => std::io::BufReader::new(f),
                Err(e) => {
                    out.skip = skip("failed", format!("파일을 열지 못했습니다({e})"));
                    return out;
                }
            };
            match crate::extract::office_text(file, &ext, READ_CAP) {
                Ok(t) if t.text.trim().is_empty() => out.skip = skip("empty", "문서에 글이 없습니다(그림 · 도형만 있을 수 있습니다)"),
                Ok(t) => {
                    out.chars = t.text.chars().count();
                    out.truncated = t.truncated;
                    out.text = t.text;
                }
                Err(crate::extract::OfficeError::Encrypted(r)) => out.skip = skip("drm", r),
                Err(crate::extract::OfficeError::Bad(r)) => out.skip = skip("failed", r),
            }
        }
        "image" => match copy_image(&p, dir, &ext) {
            Ok(img) => out.image = Some(img),
            Err(e) => out.skip = skip("failed", format!("그림을 준비하지 못했습니다({})", e.message)),
        },
        _ => out.skip = skip("unsupported", unsupported_reason(&ext)),
    }
    out
}

fn copy_image(src: &Path, dir: Option<&str>, ext: &str) -> Result<ReadImage> {
    let root = review_root()?;
    fs::create_dir_all(&root)?;
    let d = match dir {
        Some(d) if inside(&root, Path::new(d)) => PathBuf::from(d),
        _ => new_dir(&root)?,
    };
    let n = fs::read_dir(&d).map(|r| r.count()).unwrap_or(0) + 1;
    let stem = src.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let target = d.join(file_name(n, &format!("{stem}.{ext}")));
    let size = fs::copy(src, &target)?;
    Ok(ReadImage { path: norm(&target), dir: norm(&d), size })
}

#[tauri::command]
pub async fn review_read_file(app: tauri::AppHandle, path: String, dir: Option<String>) -> Result<ReadOut> {
    let out = tauri::async_runtime::spawn_blocking(move || read_one(&path, dir.as_deref()))
        .await
        .map_err(|e| AppError::io(format!("파일 읽기가 중단되었습니다: {e}")))?;
    if out.image.is_some() {
        allow_preview(&app);
    }
    Ok(out)
}

fn fabrix_error(e: crate::fabrix::convert::FabrixError) -> AppError {
    AppError::new(e.code.as_deref().unwrap_or("fabrix"), e.message)
}

/// 검토 창을 닫았다 — 그 회차의 임시 폴더를 지운다. 임시 폴더 밖은 지우지 않는다.
#[tauri::command]
pub fn review_cleanup(dir: String) -> Result<()> {
    let root = review_root()?;
    let d = PathBuf::from(dir.trim());
    if d.is_dir() && inside(&root, &d) {
        fs::remove_dir_all(&d)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("cf-review-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn scan_lists_folder_files_in_name_order_with_kinds() {
        let d = tmp("scan");
        fs::create_dir_all(d.join("b/deep")).unwrap();
        fs::create_dir_all(d.join(".git")).unwrap();
        fs::write(d.join("a.md"), "# a").unwrap();
        fs::write(d.join("b/deep/c.docx"), "PK").unwrap();
        fs::write(d.join("b/mail.eml"), "Subject: x").unwrap();
        fs::write(d.join("b/shot.PNG"), "x").unwrap();
        fs::write(d.join("z.pdf"), "%PDF").unwrap();
        fs::write(d.join(".git/config"), "x").unwrap();
        fs::write(d.join("~$tmp.docx"), "x").unwrap();
        let r = scan_root(&d.to_string_lossy());
        assert!(r.is_dir && !r.missing && !r.truncated);
        let got: Vec<(&str, &str)> = r.files.iter().map(|f| (f.rel.as_str(), f.kind.as_str())).collect();
        assert_eq!(got, vec![("a.md", "text"), ("b/deep/c.docx", "office"), ("b/mail.eml", "eml"), ("b/shot.PNG", "image"), ("z.pdf", "other")]);
        let one = scan_root(&d.join("a.md").to_string_lossy());
        assert!(!one.is_dir && one.files.len() == 1 && one.files[0].rel == "a.md");
        assert!(scan_root(&d.join("없음").to_string_lossy()).missing);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn read_one_reads_text_skips_drm_unsupported_and_empty() {
        let d = tmp("read");
        fs::write(d.join("ansi.txt"), [0xBE, 0xC8, 0xB3, 0xE7]).unwrap();
        let t = read_one(&d.join("ansi.txt").to_string_lossy(), None);
        assert_eq!((t.text.as_str(), t.skip.is_none()), ("안녕", true));
        assert_eq!(t.label, "텍스트");

        let mut drm = b"SCDSA002".to_vec();
        drm.extend_from_slice(&[0u8; 64]);
        fs::write(d.join("보고서.docx"), &drm).unwrap();
        let r = read_one(&d.join("보고서.docx").to_string_lossy(), None);
        assert_eq!(r.skip.as_ref().map(|s| s.code.as_str()), Some("drm"), "{:?}", r.skip);

        let mut bin = vec![0u8; 300];
        bin.extend_from_slice(b"x");
        fs::write(d.join("locked.txt"), &bin).unwrap();
        assert_eq!(read_one(&d.join("locked.txt").to_string_lossy(), None).skip.unwrap().code, "drm");

        fs::write(d.join("spec.pdf"), "%PDF-1.7").unwrap();
        let p = read_one(&d.join("spec.pdf").to_string_lossy(), None);
        assert_eq!(p.skip.as_ref().unwrap().code, "unsupported");
        assert!(p.skip.unwrap().reason.contains("PDF"));

        fs::write(d.join("empty.md"), "").unwrap();
        assert_eq!(read_one(&d.join("empty.md").to_string_lossy(), None).skip.unwrap().code, "empty");
        assert_eq!(read_one(&d.join("없는.md").to_string_lossy(), None).skip.unwrap().code, "failed");

        fs::write(d.join("m.eml"), "Subject: =?UTF-8?B?67Cw7Y+s?=\r\n\r\nhello").unwrap();
        let m = read_one(&d.join("m.eml").to_string_lossy(), None);
        assert!(m.text.starts_with("제목: 배포"), "{}", m.text);

        fs::write(d.join("big.md"), "가".repeat(READ_CAP + 5)).unwrap();
        let b = read_one(&d.join("big.md").to_string_lossy(), None);
        assert!(b.truncated && b.chars == READ_CAP + 5 && b.text.chars().count() == READ_CAP);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn names_are_clean_numbered_and_paths_stay_inside_the_root() {
        assert_eq!(file_name(1, "화면 캡처.png"), "01-화면 캡처.png");
        let up = file_name(2, "../../x.png");
        assert!(up.starts_with("02-") && !up.contains('/') && !up.contains('\\'), "{up}");
        assert_eq!(file_name(3, ""), "03-image");
        let root = std::env::temp_dir().join(format!("cf-review-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let d = new_dir(&root).unwrap();
        fs::write(d.join("a.png"), b"x").unwrap();
        assert!(inside(&root, &d.join("a.png")));
        assert!(!inside(&root, &root), "뿌리 자체는 안이 아니다");
        assert!(!inside(&root, &std::env::temp_dir()));
        let d2 = new_dir(&root).unwrap();
        assert_ne!(d, d2, "같은 초에 두 번 열어도 다른 회차");
        let _ = fs::remove_dir_all(&root);
    }
}
