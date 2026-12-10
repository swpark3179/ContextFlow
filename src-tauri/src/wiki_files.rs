//! 파일 학습 — PC 의 파일 · 폴더(하위 폴더 포함)를 위키의 원본으로 삼는다.
//!
//! 업무 반영(`wiki.rs` `read_source`)이 업무 폴더 하나를 소스 한 장으로 만들듯, 여기서는 **파일 하나가 소스 한 장**이다
//! (`sources/<파일 이름> <키>.md`). 위키는 원본 파일에 아무것도 쓰지 않는다 — 학습 여부와 서명은 소스 페이지의
//! frontmatter(`origin_path` · `origin_key` · `origin_sig`)가 기억한다. 그래서 학습 큐를 파일에 남기지 않아도 된다:
//! 같은 폴더를 다시 넣으면 서명이 같은 파일은 "변경 없음" 으로 건너뛴다.
//!
//! 읽는 형식은 텍스트 계열(`fsops::is_text`)과 `.eml` 이다. Office · PDF 같은 문서 파일은 목록에서 형식별 건수만 센다.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;
use walkdir::WalkDir;

use crate::error::{AppError, Result};
use crate::wiki::{self, Fnv};

/// 한 번에 넣을 수 있는 파일 수 — 폴더를 잘못 골라(드라이브 전체 · 사진 폴더) 큐가 끝없이 늘지 않게.
pub const MAX_FILES: usize = 2000;
/// 소스 한 장에 싣는 원본 글자 수. 업무 반영은 파일 여럿을 합쳐 16,000자지만 여기는 파일 하나가 원본 전부라 더 넉넉히.
pub const FILE_SOURCE_CAP: usize = 24_000;
/// 텍스트 파일 크기 상한 — 로그 덤프 · 내보낸 데이터는 읽지 않는다.
pub const TEXT_LIMIT: u64 = 2_000_000;
/// 폴더 깊이 상한.
const MAX_DEPTH: usize = 12;
/// 내려가지 않는 폴더(점 폴더는 따로 거른다) — 빌드 산출물 · 의존성.
const SKIP_DIRS: [&str; 8] = ["node_modules", "target", "dist", "build", "out", "__pycache__", "venv", "bin"];

/// 파일 한 개 — 학습 큐의 한 줄.
#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LearnFile {
    /// 절대 경로(`/` 구분).
    pub path: String,
    pub name: String,
    /// 고른 폴더 기준 상대 경로(파일을 직접 골랐으면 이름).
    pub rel: String,
    pub size: u64,
    /// `text` · `eml`
    pub kind: String,
    /// 경로의 키 — 소스 페이지 이름 · `sources` 의 `file:<키>`.
    pub key: String,
    /// 크기 · 수정 시각의 서명 — 바뀌었나만 본다.
    pub sig: String,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SkippedKind {
    /// 확장자(없으면 빈 글).
    pub ext: String,
    pub count: usize,
    /// 왜 건너뛰었나 — 형식 · 크기.
    pub reason: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanResult {
    pub files: Vec<LearnFile>,
    pub skipped: Vec<SkippedKind>,
    /// `MAX_FILES` 에서 끊었다.
    pub truncated: bool,
    /// 찾지 못한 경로.
    pub missing: Vec<String>,
}

/// 학습할 파일의 원본 정보 — 소스 페이지의 frontmatter · 꼬리말이 된다.
#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FileOrigin {
    pub path: String,
    pub name: String,
    pub size: u64,
    /// `YYYY-MM-DD HH:MM`(로컬).
    pub modified: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileBundle {
    pub origin: FileOrigin,
    pub key: String,
    pub sig: String,
    /// `Wiki/` 기준 소스 페이지 경로와 stem — 다른 페이지가 `[[stem]]` 으로 인용한다.
    pub source_path: String,
    pub source_stem: String,
    /// 전에 학습한 적이 있는가.
    pub reingest: bool,
    pub kind: String,
    pub text: String,
    /// 원본 글자 수(자르기 전).
    pub chars: usize,
    pub truncated: bool,
}

/// 경로 표기를 맞춘다 — `\` → `/`. Windows 는 대소문자를 가리지 않으므로 키는 소문자로 잰다.
pub fn norm_path(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

/// 경로의 키(12자리 hex). 같은 파일은 언제나 같은 키 — 소스 페이지 이름이 된다.
pub fn origin_key(path: &str) -> String {
    let mut h = Fnv::new();
    h.write(path.replace('\\', "/").trim_end_matches('/').to_lowercase().as_bytes());
    h.hex()[..12].to_string()
}

fn mtime_of(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// 크기 · 수정 시각의 서명.
pub fn origin_sig(meta: &fs::Metadata) -> String {
    let mut h = Fnv::new();
    h.write(format!("{}:{}", meta.len(), mtime_of(meta)).as_bytes());
    h.hex()
}

/// 지금 디스크의 서명 — 없으면 `None`(지워졌다).
pub fn current_sig(path: &str) -> Option<String> {
    fs::metadata(path).ok().filter(|m| m.is_file()).map(|m| origin_sig(&m))
}

fn stem_base(name: &str) -> &str {
    match name.rsplit_once('.') {
        Some((head, _)) if !head.is_empty() => head,
        _ => name,
    }
}

/// 소스 페이지의 stem — `<파일 이름(확장자 제외, 50자)> <키 앞 6자>`. 다른 폴더의 같은 이름 파일이 갈라진다.
pub fn file_stem(name: &str, key: &str) -> String {
    let base: String = stem_base(name).chars().take(50).collect();
    wiki::stem_of(&format!("{} {}", base.trim(), &key[..6.min(key.len())]))
}

pub fn file_source_rel(name: &str, key: &str) -> String {
    format!("sources/{}.md", file_stem(name, key))
}

/// 읽는 형식인가 — `text` · `eml`. 아니면 `None`.
fn kind_of(name: &str) -> Option<&'static str> {
    let ext = crate::fsops::ext_of(name);
    if ext == "eml" {
        Some("eml")
    } else if crate::fsops::is_text(name) {
        Some("text")
    } else {
        None
    }
}

fn note_skip(skipped: &mut Vec<SkippedKind>, name: &str, reason: &str) {
    let ext = crate::fsops::ext_of(name);
    match skipped.iter_mut().find(|s| s.ext == ext && s.reason == reason) {
        Some(s) => s.count += 1,
        None => skipped.push(SkippedKind { ext, count: 1, reason: reason.to_string() }),
    }
}

fn entry(path: &Path, rel: String, meta: &fs::Metadata, kind: &str) -> LearnFile {
    let p = norm_path(path);
    LearnFile {
        name: path.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default(),
        rel,
        size: meta.len(),
        kind: kind.to_string(),
        key: origin_key(&p),
        sig: origin_sig(meta),
        path: p,
    }
}

/// 폴더 아래의 파일을 이름순으로 걷는다(하위 폴더 포함, 깊이 `MAX_DEPTH`). 점 폴더 · 점 파일 · 오피스 임시 파일(`~$…`) ·
/// `SKIP_DIRS` · 심볼릭 링크는 건너뛴다. `f(경로, 폴더 기준 상대 경로)` 가 `false` 를 돌려주면 멈추고 `false` 를 돌려준다.
/// 파일 학습(`scan`)과 요청 분석(`review::review_scan`)이 함께 쓴다.
pub fn walk_dir(root: &Path, mut f: impl FnMut(&Path, String) -> bool) -> bool {
    let walker = WalkDir::new(root)
        .follow_links(false)
        .max_depth(MAX_DEPTH)
        .sort_by(|a, b| a.file_name().to_ascii_lowercase().cmp(&b.file_name().to_ascii_lowercase()))
        .into_iter()
        .filter_entry(|e| {
            if e.depth() == 0 {
                return true;
            }
            let n = e.file_name().to_string_lossy();
            if n.starts_with('.') || n.starts_with('~') {
                return false; // .git · .obsidian · 오피스 임시 파일(~$…)
            }
            !(e.file_type().is_dir() && SKIP_DIRS.iter().any(|d| n.eq_ignore_ascii_case(d)))
        });
    for e in walker.flatten() {
        if !e.file_type().is_file() {
            continue;
        }
        let rel = e
            .path()
            .strip_prefix(root)
            .map(|r| r.to_string_lossy().replace('\\', "/"))
            .unwrap_or_else(|_| e.file_name().to_string_lossy().to_string());
        if !f(e.path(), rel) {
            return false;
        }
    }
    true
}

/// 고른 파일 · 폴더를 펼친다. 폴더는 하위 폴더까지(점 폴더 · `SKIP_DIRS` · 심볼릭 링크 제외). 같은 파일은 한 번만.
pub fn scan(paths: &[String]) -> ScanResult {
    let mut files = Vec::new();
    let mut skipped = Vec::new();
    let mut missing = Vec::new();
    let mut seen = HashSet::new();
    let mut truncated = false;

    let mut take = |path: &Path, rel: String, files: &mut Vec<LearnFile>, skipped: &mut Vec<SkippedKind>| -> bool {
        let Ok(meta) = fs::symlink_metadata(path) else { return true };
        if !meta.is_file() {
            return true;
        }
        let name = path.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        let Some(kind) = kind_of(&name) else {
            note_skip(skipped, &name, "읽지 않는 형식 — 이름만");
            return true;
        };
        let limit = if kind == "eml" { crate::eml::EML_READ_LIMIT } else { TEXT_LIMIT };
        if meta.len() > limit {
            note_skip(skipped, &name, "파일이 커서 읽지 않음");
            return true;
        }
        if meta.len() == 0 {
            note_skip(skipped, &name, "빈 파일");
            return true;
        }
        let e = entry(path, rel, &meta, kind);
        if !seen.insert(e.key.clone()) {
            return true;
        }
        if files.len() >= MAX_FILES {
            return false;
        }
        files.push(e);
        true
    };

    'outer: for raw in paths {
        let root = PathBuf::from(raw.trim());
        let Ok(meta) = fs::symlink_metadata(&root) else {
            missing.push(raw.clone());
            continue;
        };
        if meta.is_file() {
            let name = root.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
            if !take(&root, name, &mut files, &mut skipped) {
                truncated = true;
                break;
            }
            continue;
        }
        if !meta.is_dir() {
            continue;
        }
        if !walk_dir(&root, |path, rel| take(path, rel, &mut files, &mut skipped)) {
            truncated = true;
            break 'outer;
        }
    }
    skipped.sort_by(|a, b| b.count.cmp(&a.count).then(a.ext.cmp(&b.ext)));
    ScanResult { files, skipped, truncated, missing }
}

/// 바이트 → 글. UTF-8 이 아니면 BOM 으로 UTF-16 을, 그 밖에는 CP949(한국어 Windows 의 기본)를 시도한다.
pub fn decode_text(bytes: &[u8]) -> String {
    if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(rest).into_owned();
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        return encoding_rs::UTF_16LE.decode(bytes).0.into_owned();
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        return encoding_rs::UTF_16BE.decode(bytes).0.into_owned();
    }
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(_) => {
            let (text, _, bad) = encoding_rs::EUC_KR.decode(bytes);
            if bad {
                String::from_utf8_lossy(bytes).into_owned()
            } else {
                text.into_owned()
            }
        }
    }
}

fn take_chars(s: &str, n: usize) -> (String, bool) {
    let mut it = s.chars();
    let head: String = it.by_ref().take(n).collect();
    let cut = it.next().is_some();
    (head, cut)
}

/// 파일 하나 → 학습 번들. 읽는 형식이 아니거나 너무 크면 거절한다(`scan` 을 거치지 않고 부를 수도 있다).
pub fn read_file(root: &Path, path: &str) -> Result<FileBundle> {
    let p = PathBuf::from(path.trim());
    let meta = fs::metadata(&p).map_err(|e| AppError::new("not_found", format!("파일을 읽지 못했습니다: {path} ({e})")))?;
    if !meta.is_file() {
        return Err(AppError::new("invalid_path", format!("파일이 아닙니다: {path}")));
    }
    let name = p.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let kind = kind_of(&name)
        .ok_or_else(|| AppError::new("unsupported", format!("읽지 않는 형식입니다(텍스트 · .eml 만): {name}")))?;
    let limit = if kind == "eml" { crate::eml::EML_READ_LIMIT } else { TEXT_LIMIT };
    if meta.len() > limit {
        return Err(AppError::new("too_large", format!("파일이 커서 읽지 않습니다: {name}")));
    }
    let bytes = fs::read(&p)?;
    let raw = if kind == "eml" {
        crate::eml::parse(&bytes).map(|m| crate::eml::to_text(&m)).unwrap_or_else(|| decode_text(&bytes))
    } else {
        decode_text(&bytes)
    };
    let raw = raw.replace("\r\n", "\n");
    let raw = raw.trim();
    let chars = raw.chars().count();
    let (text, truncated) = take_chars(raw, FILE_SOURCE_CAP);

    let norm = norm_path(&p);
    let key = origin_key(&norm);
    let source_path = file_source_rel(&name, &key);
    let reingest = wiki::wiki_dir(root).join(&source_path).is_file();
    let modified = meta
        .modified()
        .ok()
        .map(|t| chrono::DateTime::<chrono::Local>::from(t).format("%Y-%m-%d %H:%M").to_string())
        .unwrap_or_default();
    Ok(FileBundle {
        sig: origin_sig(&meta),
        source_stem: file_stem(&name, &key),
        source_path,
        reingest,
        kind: kind.to_string(),
        text,
        chars,
        truncated,
        key,
        origin: FileOrigin { path: norm, name, size: meta.len(), modified },
    })
}

// ---------------------------------------------------------------------------
// 커맨드
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn wiki_scan_paths(paths: Vec<String>) -> std::result::Result<ScanResult, String> {
    tauri::async_runtime::spawn_blocking(move || scan(&paths))
        .await
        .map_err(|e| format!("파일 목록을 만들지 못했습니다: {e}"))
}

#[tauri::command]
pub async fn wiki_read_file(root: String, path: String) -> Result<FileBundle> {
    tauri::async_runtime::spawn_blocking(move || read_file(Path::new(&root), &path))
        .await
        .map_err(|e| AppError::io(format!("파일 읽기가 중단되었습니다: {e}")))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("cf-wiki-files-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn scan_walks_folders_skips_hidden_build_and_unknown_formats() {
        let d = tmp("scan");
        fs::create_dir_all(d.join("docs/deep")).unwrap();
        fs::create_dir_all(d.join(".git")).unwrap();
        fs::create_dir_all(d.join("node_modules/x")).unwrap();
        fs::write(d.join("readme.md"), "# 안내").unwrap();
        fs::write(d.join("docs/deep/절차.txt"), "1. 접속").unwrap();
        fs::write(d.join("docs/mail.eml"), "Subject: hi\r\n\r\nbody").unwrap();
        fs::write(d.join("docs/spec.pdf"), "%PDF").unwrap();
        fs::write(d.join("docs/empty.md"), "").unwrap();
        fs::write(d.join(".git/config"), "x").unwrap();
        fs::write(d.join("node_modules/x/a.js"), "x").unwrap();
        fs::write(d.join("~$temp.txt"), "x").unwrap();

        let r = scan(&[d.to_string_lossy().to_string(), d.join("readme.md").to_string_lossy().to_string(), "Z:/없는/곳".into()]);
        let rels: Vec<&str> = r.files.iter().map(|f| f.rel.as_str()).collect();
        assert_eq!(rels, vec!["docs/deep/절차.txt", "docs/mail.eml", "readme.md"]);
        assert_eq!(r.files[1].kind, "eml");
        assert!(r.skipped.iter().any(|s| s.ext == "pdf" && s.count == 1));
        assert!(r.skipped.iter().any(|s| s.reason == "빈 파일"));
        assert_eq!(r.missing, vec!["Z:/없는/곳".to_string()]);
        assert!(!r.truncated);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn keys_are_stable_case_insensitive_and_names_stay_readable() {
        assert_eq!(origin_key("C:\\Docs\\A.md"), origin_key("c:/docs/a.md"));
        assert_ne!(origin_key("c:/docs/a.md"), origin_key("c:/other/a.md"));
        let key = origin_key("c:/docs/배포 절차.md");
        let stem = file_stem("배포 절차.md", &key);
        assert!(stem.starts_with("배포 절차 "), "{stem}");
        assert!(stem.ends_with(&key[..6]));
        let long = "가".repeat(80) + ".txt";
        assert!(file_stem(&long, &key).ends_with(&key[..6]), "긴 이름도 키를 잃지 않는다");
    }

    #[test]
    fn reads_cp949_utf16_and_eml_and_caps_length() {
        let d = tmp("read");
        let root = d.join("vault");
        fs::create_dir_all(&root).unwrap();
        // "안녕" CP949 = BE C8 B3 E7 — 한국어 메모장의 ANSI 저장.
        fs::write(d.join("ansi.txt"), [0xBE, 0xC8, 0xB3, 0xE7]).unwrap();
        let b = read_file(&root, &d.join("ansi.txt").to_string_lossy()).unwrap();
        assert_eq!(b.text, "안녕");
        // UTF-16 LE BOM.
        fs::write(d.join("u16.txt"), [0xFF, 0xFE, 0x48, 0x00, 0x69, 0x00]).unwrap();
        assert_eq!(read_file(&root, &d.join("u16.txt").to_string_lossy()).unwrap().text, "Hi");
        // eml 은 머리 줄 + 본문.
        fs::write(d.join("m.eml"), "Subject: =?UTF-8?B?67Cw7Y+s?=\r\nFrom: a@b.c\r\n\r\nhello").unwrap();
        let m = read_file(&root, &d.join("m.eml").to_string_lossy()).unwrap();
        assert!(m.text.starts_with("제목: 배포\n"), "{}", m.text);
        assert!(m.text.contains("hello"));
        assert_eq!(m.kind, "eml");
        assert!(m.source_path.starts_with("sources/m "));
        assert!(!m.reingest);
        // 상한에서 자른다.
        fs::write(d.join("big.md"), "가".repeat(FILE_SOURCE_CAP + 10)).unwrap();
        let big = read_file(&root, &d.join("big.md").to_string_lossy()).unwrap();
        assert!(big.truncated);
        assert_eq!(big.text.chars().count(), FILE_SOURCE_CAP);
        assert_eq!(big.chars, FILE_SOURCE_CAP + 10);
        // 형식이 아니면 거절.
        fs::write(d.join("x.pdf"), "%PDF").unwrap();
        assert!(read_file(&root, &d.join("x.pdf").to_string_lossy()).is_err());
        let _ = fs::remove_dir_all(&d);
    }
}
