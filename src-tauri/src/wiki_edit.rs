//! 위키 정정 — 앱 안에서 고치기 · 이전 판 보기 · 되돌리기 · 지우기 · 이름 바꾸기.
//!
//! 위키의 원칙(`AI-ROADMAP.md`)은 "사람이 고친 것을 덮어쓰지 않는다" 다. 여기 있는 쓰기는 모두
//! * **읽은 본문의 해시**(`base_hash`)가 지금 파일과 같을 때만 쓴다 — 그사이 다른 곳(Obsidian · 반영)에서 바뀌었으면
//!   충돌로 돌려준다.
//! * 덮어쓰거나 지우기 전에 지금 내용을 `.history/<시각>/` 에 남긴다 — 반영(`apply`)과 같은 백업 자리라 이전 판
//!   보기 · 되돌리기가 반영 · 정정 · 편집의 백업을 한 줄로 보여 준다.
//! * `log.md` 에 한 항목을 남기고 색인을 다시 만든다.

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::error::{AppError, Result};
use crate::frontmatter::Doc;
use crate::fsops::write_atomic;
use crate::vault;
use crate::wiki::{
    append_log, content_hash, history_dir, load_pages, page_path, prune_history, rebuild_index, stem_of, wiki_dir,
    yaml_quote,
};

/// 이전 판 하나.
#[derive(Debug, Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    /// 백업 회차 폴더 이름(`20261201-140312`).
    pub stamp: String,
    /// 사람이 읽는 시각(`2026-12-01 14:03:12`).
    pub at: String,
    pub size: u64,
    pub hash: String,
}

/// 쓴 결과.
#[derive(Debug, Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EditResult {
    pub path: String,
    pub stem: String,
    pub hash: String,
}

fn conflict() -> AppError {
    AppError::new("conflict", "읽은 뒤 다른 곳에서 바뀌었습니다 — 페이지를 다시 연 뒤 고쳐 주세요")
}

fn title_of(text: &str, rel: &str) -> String {
    crate::wiki::fm_str(&Doc::parse(text), "title")
        .unwrap_or_else(|| Path::new(rel).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default())
}

fn stem_of_rel(rel: &str) -> String {
    Path::new(rel).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default()
}

/// 이번 쓰기의 백업 회차 폴더(없으면 만든다). 같은 초에 두 번이면 `-2` 를 붙인다.
fn backup_dir(root: &Path, suffix: &str) -> Result<PathBuf> {
    let base = history_dir(root).join(format!("{}{suffix}", chrono::Local::now().format("%Y%m%d-%H%M%S")));
    let mut b = base.clone();
    let mut n = 2;
    while b.exists() {
        b = PathBuf::from(format!("{}-{n}", base.display()));
        n += 1;
    }
    fs::create_dir_all(&b)?;
    Ok(b)
}

fn backup(dir: &Path, rel: &str, text: &str) -> Result<()> {
    let dest = dir.join(rel);
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(dest, text)?;
    Ok(())
}

fn read_checked(root: &Path, rel: &str, base_hash: &str) -> Result<(PathBuf, String)> {
    let path = page_path(root, rel)?;
    let text = fs::read_to_string(&path).map_err(|_| AppError::new("not_found", format!("페이지가 없습니다: {rel}")))?;
    if content_hash(&text) != base_hash {
        return Err(conflict());
    }
    Ok((path, text))
}

/// 본문을 고친다 — 머리말(유형 · 근거 업무 · 소스 정보)은 그대로 두고 `updated` 만 올린다. 요약을 주면 바꾼다.
pub fn edit(root: &Path, rel: &str, body: &str, base_hash: &str, summary: Option<&str>, reason: &str) -> Result<EditResult> {
    let (path, text) = read_checked(root, rel, base_hash)?;
    let mut doc = Doc::parse(&text);
    let mut content = body.trim().to_string();
    // 소스 페이지의 앱 소유 꼬리말은 사람이 지웠어도 되살린다(원본 업무 링크).
    if let Some(i) = text.find(crate::wiki::SOURCE_FOOTER) {
        if !content.contains(crate::wiki::SOURCE_FOOTER) {
            content = format!("{}\n\n{}", content.trim_end(), text[i..].trim_end());
        }
    }
    if content.is_empty() {
        return Err(AppError::new("invalid", "본문이 비어 있습니다 — 페이지를 지우려면 [지우기] 를 쓰세요"));
    }
    let b = backup_dir(root, "")?;
    backup(&b, rel, &text)?;
    if let Some(s) = summary.map(str::trim).filter(|s| !s.is_empty()) {
        doc.set("summary", yaml_quote(&s.chars().take(160).collect::<String>()));
    }
    let stamp = vault::now_stamp();
    doc.set("updated", stamp);
    doc.set_body(format!("\n{}\n", content));
    let out = doc.render();
    write_atomic(&path, &out)?;
    prune_history(root);
    rebuild_index(root)?;
    let title = title_of(&out, rel);
    let mut lines = vec![format!("고침: [[{}]]", stem_of_rel(rel))];
    if !reason.trim().is_empty() {
        lines.push(format!("사유: {}", reason.trim()));
    }
    append_log(root, &format!("edit | {title}"), &lines)?;
    Ok(EditResult { path: rel.to_string(), stem: stem_of_rel(rel), hash: content_hash(&out) })
}

/// 이 페이지의 이전 판(새 것이 앞). 반영 · 정정 · 편집 · 되돌리기 · 지우기가 남긴 백업을 모두 본다.
pub fn history(root: &Path, rel: &str) -> Result<Vec<HistoryEntry>> {
    page_path(root, rel)?; // 경로 검증
    let rel = rel.replace('\\', "/");
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir(history_dir(root)) else {
        return Ok(out);
    };
    for e in entries.flatten() {
        let dir = e.path();
        if !dir.is_dir() {
            continue;
        }
        let file = dir.join(&rel);
        let Ok(text) = fs::read_to_string(&file) else {
            continue;
        };
        let stamp = e.file_name().to_string_lossy().to_string();
        let at = {
            let s: Vec<char> = stamp.chars().collect();
            if s.len() >= 15 {
                format!(
                    "{}-{}-{} {}:{}:{}",
                    s[0..4].iter().collect::<String>(),
                    s[4..6].iter().collect::<String>(),
                    s[6..8].iter().collect::<String>(),
                    s[9..11].iter().collect::<String>(),
                    s[11..13].iter().collect::<String>(),
                    s[13..15].iter().collect::<String>()
                )
            } else {
                stamp.clone()
            }
        };
        out.push(HistoryEntry { stamp, at, size: text.len() as u64, hash: content_hash(&text) });
    }
    out.sort_by(|a, b| b.stamp.cmp(&a.stamp));
    Ok(out)
}

/// 이전 판 하나의 내용.
pub fn read_history(root: &Path, stamp: &str, rel: &str) -> Result<String> {
    page_path(root, rel)?;
    if stamp.contains(['/', '\\']) || stamp.starts_with('.') {
        return Err(AppError::new("invalid_path", "잘못된 백업 이름입니다"));
    }
    let file = crate::fsops::safe_join(&history_dir(root).join(stamp), &rel.replace('\\', "/"))?;
    fs::read_to_string(file).map_err(|_| AppError::new("not_found", "그 판을 찾지 못했습니다"))
}

/// 이전 판으로 되돌린다 — 지금 판도 백업해 두므로 되돌리기를 다시 되돌릴 수 있다. 지운 페이지(지금 파일이 없음)도
/// 되살린다(`base_hash` 는 빈 값).
pub fn restore(root: &Path, stamp: &str, rel: &str, base_hash: &str) -> Result<EditResult> {
    let old = read_history(root, stamp, rel)?;
    let path = page_path(root, rel)?;
    match fs::read_to_string(&path) {
        Ok(cur) => {
            if content_hash(&cur) != base_hash {
                return Err(conflict());
            }
            let b = backup_dir(root, "")?;
            backup(&b, rel, &cur)?;
        }
        Err(_) if base_hash.is_empty() => {
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent)?;
            }
        }
        Err(_) => return Err(conflict()),
    }
    let mut doc = Doc::parse(&old);
    doc.set("updated", vault::now_stamp());
    let out = doc.render();
    write_atomic(&path, &out)?;
    prune_history(root);
    rebuild_index(root)?;
    append_log(
        root,
        &format!("restore | {}", title_of(&out, rel)),
        &[format!("되돌림: [[{}]] ← {stamp} 판", stem_of_rel(rel))],
    )?;
    Ok(EditResult { path: rel.to_string(), stem: stem_of_rel(rel), hash: content_hash(&out) })
}

/// 지운다 — 파일은 `.history/<시각>-deleted/` 로 옮겨 이전 판 보기에서 되살릴 수 있다.
pub fn delete(root: &Path, rel: &str, base_hash: &str, reason: &str) -> Result<()> {
    let (path, text) = read_checked(root, rel, base_hash)?;
    let b = backup_dir(root, "-deleted")?;
    backup(&b, rel, &text)?;
    fs::remove_file(&path)?;
    prune_history(root);
    rebuild_index(root)?;
    let mut lines = vec![format!("지움: {} ({})", title_of(&text, rel), rel)];
    if !reason.trim().is_empty() {
        lines.push(format!("사유: {}", reason.trim()));
    }
    append_log(root, &format!("delete | {}", title_of(&text, rel)), &lines)?;
    Ok(())
}

/// `[[옛 이름|별칭]]` · `[[옛 이름#제목]]` 의 대상만 새 이름으로(대소문자 무시). 바뀐 수를 돌려준다.
pub fn rewrite_links(text: &str, old_stem: &str, new_stem: &str) -> (String, usize) {
    let low_old = old_stem.to_lowercase();
    let mut out = String::with_capacity(text.len());
    let mut n = 0;
    let mut rest = text;
    while let Some(i) = rest.find("[[") {
        out.push_str(&rest[..i]);
        let after = &rest[i + 2..];
        let Some(end) = after.find("]]") else {
            out.push_str(&rest[i..]);
            rest = "";
            break;
        };
        let inner = &after[..end];
        if inner.contains('\n') {
            out.push_str("[[");
            rest = after;
            continue;
        }
        let cut = inner.find(['|', '#', '^']).unwrap_or(inner.len());
        let target = inner[..cut].trim();
        let bare = target.rsplit('/').next().unwrap_or(target).trim_end_matches(".md");
        if bare.to_lowercase() == low_old {
            out.push_str("[[");
            out.push_str(new_stem);
            out.push_str(&inner[cut..]);
            out.push_str("]]");
            n += 1;
        } else {
            out.push_str("[[");
            out.push_str(inner);
            out.push_str("]]");
        }
        rest = &after[end + 2..];
    }
    out.push_str(rest);
    (out, n)
}

/// 이름(제목)을 바꾼다 — 파일 이름 · 머리말 `title` · `# 제목` 줄을 바꾸고, 다른 페이지의 `[[링크]]` 를 새 이름으로
/// 고친다. 소스 페이지(이름이 업무 id)와 대장은 바꿀 수 없다.
pub fn rename(root: &Path, rel: &str, base_hash: &str, new_title: &str) -> Result<EditResult> {
    let new_title = new_title.trim();
    if new_title.is_empty() {
        return Err(AppError::new("invalid", "새 이름이 비어 있습니다"));
    }
    if rel.starts_with("sources/") || rel.starts_with("ledgers/") {
        return Err(AppError::new("invalid", "업무 소스 · 인라인 기록 페이지는 이름을 바꿀 수 없습니다"));
    }
    let (path, text) = read_checked(root, rel, base_hash)?;
    let old_stem = stem_of_rel(rel);
    let new_stem = stem_of(new_title);
    let folder = rel.rsplit_once('/').map(|(f, _)| f).unwrap_or("");
    let new_rel = if folder.is_empty() { format!("{new_stem}.md") } else { format!("{folder}/{new_stem}.md") };
    let pages = load_pages(root);
    if new_stem.to_lowercase() != old_stem.to_lowercase()
        && pages.iter().any(|(m, _)| m.stem.to_lowercase() == new_stem.to_lowercase())
    {
        return Err(AppError::new("exists", format!("같은 이름의 페이지가 이미 있습니다: {new_stem}")));
    }
    let b = backup_dir(root, "")?;
    backup(&b, rel, &text)?;

    let mut doc = Doc::parse(&text);
    let old_title = title_of(&text, rel);
    doc.set("title", yaml_quote(new_title));
    doc.set("updated", vault::now_stamp());
    // 첫 `# 제목` 줄만 새 이름으로.
    let mut done = false;
    let body: Vec<String> = doc
        .body
        .lines()
        .map(|l| {
            if !done && l.trim_start().starts_with("# ") {
                done = true;
                format!("# {new_title}")
            } else {
                l.to_string()
            }
        })
        .collect();
    doc.set_body(format!("{}\n", body.join("\n")));
    let out = doc.render();
    let new_path = page_path(root, &new_rel)?;
    write_atomic(&new_path, &out)?;
    if new_path != path {
        fs::remove_file(&path)?;
    }

    // 다른 페이지의 링크.
    let mut relinked = Vec::new();
    for (m, t) in &pages {
        if m.path == rel {
            continue;
        }
        let (next, n) = rewrite_links(t, &old_stem, &new_stem);
        if n > 0 {
            backup(&b, &m.path, t)?;
            write_atomic(&wiki_dir(root).join(&m.path), &next)?;
            relinked.push(format!("링크 고침: [[{}]] ({n}곳)", m.stem));
        }
    }
    prune_history(root);
    rebuild_index(root)?;
    let mut lines = vec![format!("이름 바꿈: {old_title} → [[{new_stem}]]")];
    lines.extend(relinked);
    append_log(root, &format!("rename | {new_title}"), &lines)?;
    Ok(EditResult { path: new_rel, stem: new_stem, hash: content_hash(&out) })
}

// ---------------------------------------------------------------------------
// 커맨드
// ---------------------------------------------------------------------------

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| AppError::io(format!("위키 작업이 중단되었습니다: {e}")))?
}

#[tauri::command]
pub async fn wiki_edit(
    root: String,
    path: String,
    body: String,
    base_hash: String,
    summary: Option<String>,
    reason: Option<String>,
) -> Result<EditResult> {
    blocking(move || edit(Path::new(&root), &path, &body, &base_hash, summary.as_deref(), reason.as_deref().unwrap_or(""))).await
}

#[tauri::command]
pub async fn wiki_history(root: String, path: String) -> Result<Vec<HistoryEntry>> {
    blocking(move || history(Path::new(&root), &path)).await
}

#[tauri::command]
pub async fn wiki_history_read(root: String, stamp: String, path: String) -> Result<String> {
    blocking(move || read_history(Path::new(&root), &stamp, &path)).await
}

#[tauri::command]
pub async fn wiki_restore(root: String, stamp: String, path: String, base_hash: String) -> Result<EditResult> {
    blocking(move || restore(Path::new(&root), &stamp, &path, &base_hash)).await
}

#[tauri::command]
pub async fn wiki_delete(root: String, path: String, base_hash: String, reason: Option<String>) -> Result<()> {
    blocking(move || delete(Path::new(&root), &path, &base_hash, reason.as_deref().unwrap_or(""))).await
}

#[tauri::command]
pub async fn wiki_rename(root: String, path: String, base_hash: String, title: String) -> Result<EditResult> {
    blocking(move || rename(Path::new(&root), &path, &base_hash, &title)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempVault(PathBuf);
    impl TempVault {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("contextflow-wiki-edit-{tag}"));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            vault::ensure_layout(&dir).unwrap();
            crate::wiki::init(&dir).unwrap();
            TempVault(dir)
        }
    }
    impl Drop for TempVault {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn write_page(root: &Path, rel: &str, title: &str, body: &str) -> String {
        let text = format!("---\ntype: topic\ntitle: \"{title}\"\nsummary: \"{title} 요약\"\n---\n\n# {title}\n\n{body}\n");
        let path = wiki_dir(root).join(rel);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, &text).unwrap();
        content_hash(&text)
    }

    #[test]
    fn edit_keeps_frontmatter_backs_up_and_refuses_stale_hashes() {
        let v = TempVault::new("edit");
        let root = &v.0;
        let h = write_page(root, "topics/DNS.md", "DNS", "서버는 1.2.3.4 다.");
        assert_eq!(edit(root, "topics/DNS.md", "# DNS\n\n서버는 1.2.3.5 다.", "stale", None, "").unwrap_err().kind, "conflict");
        let r = edit(root, "topics/DNS.md", "# DNS\n\n서버는 1.2.3.5 다.", &h, Some("바뀐 요약"), "IP 정정").unwrap();
        let text = fs::read_to_string(wiki_dir(root).join("topics/DNS.md")).unwrap();
        assert!(text.contains("type: topic") && text.contains("1.2.3.5") && text.contains("바뀐 요약"));
        assert_eq!(r.hash, content_hash(&text));
        let hist = history(root, "topics/DNS.md").unwrap();
        assert_eq!(hist.len(), 1);
        assert!(read_history(root, &hist[0].stamp, "topics/DNS.md").unwrap().contains("1.2.3.4"));
        let log = fs::read_to_string(wiki_dir(root).join("log.md")).unwrap();
        assert!(log.contains("edit | DNS") && log.contains("사유: IP 정정"));
    }

    #[test]
    fn restore_brings_back_an_old_version_and_can_be_undone() {
        let v = TempVault::new("restore");
        let root = &v.0;
        let h = write_page(root, "topics/A.md", "A", "처음");
        let r = edit(root, "topics/A.md", "# A\n\n두 번째", &h, None, "").unwrap();
        let stamp = history(root, "topics/A.md").unwrap()[0].stamp.clone();
        std::thread::sleep(std::time::Duration::from_millis(1100)); // 백업 폴더 이름이 초 단위다
        let back = restore(root, &stamp, "topics/A.md", &r.hash).unwrap();
        let text = fs::read_to_string(wiki_dir(root).join("topics/A.md")).unwrap();
        assert!(text.contains("처음") && !text.contains("두 번째"));
        assert_eq!(back.hash, content_hash(&text));
        // 되돌리기 전 판(두 번째)도 남아 있다.
        assert!(history(root, "topics/A.md").unwrap().len() >= 2);
    }

    #[test]
    fn delete_moves_to_history_and_restore_revives_it() {
        let v = TempVault::new("delete");
        let root = &v.0;
        let h = write_page(root, "topics/B.md", "B", "지울 것");
        delete(root, "topics/B.md", &h, "중복").unwrap();
        assert!(!wiki_dir(root).join("topics/B.md").exists());
        let hist = history(root, "topics/B.md").unwrap();
        assert!(hist[0].stamp.ends_with("-deleted"));
        restore(root, &hist[0].stamp, "topics/B.md", "").unwrap();
        assert!(wiki_dir(root).join("topics/B.md").exists());
    }

    #[test]
    fn rename_moves_the_file_and_rewrites_links_elsewhere() {
        let v = TempVault::new("rename");
        let root = &v.0;
        let h = write_page(root, "topics/배포.md", "배포", "내용");
        write_page(root, "procedures/절차.md", "절차", "[[배포]] 와 [[배포|그 배포]] 와 [[topics/배포#순서]] 그리고 [[다른것]]");
        let r = rename(root, "topics/배포.md", &h, "운영 배포").unwrap();
        assert_eq!(r.path, "topics/운영 배포.md");
        assert!(!wiki_dir(root).join("topics/배포.md").exists());
        let moved = fs::read_to_string(wiki_dir(root).join("topics/운영 배포.md")).unwrap();
        assert!(moved.contains("title: \"운영 배포\"") && moved.contains("# 운영 배포"));
        let other = fs::read_to_string(wiki_dir(root).join("procedures/절차.md")).unwrap();
        assert!(other.contains("[[운영 배포]] 와 [[운영 배포|그 배포]] 와 [[운영 배포#순서]] 그리고 [[다른것]]"), "{other}");
        // 같은 이름이 이미 있으면 거절.
        let h2 = write_page(root, "topics/C.md", "C", "x");
        assert_eq!(rename(root, "topics/C.md", &h2, "절차").unwrap_err().kind, "exists");
        assert!(rename(root, "sources/task-1.md", "x", "y").is_err());
    }

    #[test]
    fn link_rewriting_leaves_other_links_and_code_alone() {
        let (t, n) = rewrite_links("[[A]] [[a|별칭]] [[AB]] [[x/A.md#h]] [[\n]] [[B", "a", "새");
        assert_eq!(n, 3);
        assert_eq!(t, "[[새]] [[새|별칭]] [[AB]] [[새#h]] [[\n]] [[B");
    }
}
