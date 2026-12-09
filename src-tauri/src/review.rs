//! 업무 보드의 **요청 검토** — 메일(.eml)이나 글로 받은 요청을 위키에 비추어 검토한다(프런트 `lib/wiki/review.ts`).
//!
//! 여기는 그 앞단이다.
//!
//! * `.eml` 을 풀어(`eml.rs`) 머리 줄 · 본문 · 그림 · 첨부 이름을 돌려준다. 그림은 `~/.contextflow/tmp/review/<회차>/` 에
//!   임시로 둔다 — 검토 창이 썸네일(`asset:`)로 보이고, 이미지 분석에 보내고, 업무로 등록하면 업무 폴더로 복사한다.
//!   창을 닫으면 지우고(`review_cleanup`), 하루 지난 회차는 다음 검토 때 치운다.
//! * 텍스트 모드에서 붙여넣은 그림 · 웹뷰가 PNG 로 바꾼 그림(GIF · BMP · WebP)도 같은 곳에 둔다(`review_save_image`).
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
