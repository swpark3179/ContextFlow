//! The Obsidian vault is the single source of truth. Task metadata lives in the
//! `index.md` frontmatter of each task folder — there is no sidecar database, so
//! anything Obsidian shows is what ContextFlow shows.
//!
//! 그 말은 **업무 데이터에 한해** 참이다. 오늘의 한일만 예외로 Vault 밖 SQLite 에 산다 —
//! 날짜를 축으로 한 교차 기록이라 어느 한 업무의 frontmatter 에 넣을 자리가 없다.
//! 이유는 `daylog.rs` 의 머리말에 적어 두었다.

use crate::error::{AppError, Result};
use crate::frontmatter::{append_run_log, Doc};
use chrono::Local;
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::fs;
use std::path::{Path, PathBuf};

pub const TASKS_DIR: &str = "Tasks";
pub const TEMPLATES_DIR: &str = "Templates";
pub const ARCHIVE_DIR: &str = "Archive";
pub const INDEX_DIR: &str = "_index";
pub const SNAPSHOT_FILE: &str = ".context_snapshot.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskMeta {
    pub id: String,
    pub title: String,
    pub status: String,
    pub tags: Vec<String>,
    /// 카테고리 경로(`프로젝트/ContextFlow`). `None` = 미분류. Obsidian 에서 손으로 고친
    /// 모양이어도 읽기 규칙으로 정리된 값이다(`category::read`).
    pub category: Option<String>,
    pub created: String,
    pub updated: String,
    pub parent_task: Option<String>,
    pub template_ref: Option<String>,
    pub completed_at: Option<String>,
    /// `None` = never explicitly set, so the age-based rule decides.
    pub archived: Option<bool>,
    pub archived_at: Option<String>,
    pub runs: u32,
    /// 사용자가 끌어 정한 자리. `None` = 아직 손대지 않았다는 뜻이고, 그때는 `updated`
    /// 내림차순이라는 예전 규칙이 그대로 적용된다(`scan` 참고).
    pub order: Option<i64>,
    /// 업무 리스트의 강조(`highlight: true`). **진행 중일 때만 뜻이 있다** — 보류 중에는 키가 남아도
    /// 칠하지 않고(다시 진행하면 그대로 보인다), 완료 · 보관하면 지운다(`set_status` · `set_archived`).
    pub highlight: bool,
    /// Absolute path to the task folder.
    pub folder: String,
    /// Vault-relative folder path, e.g. `Tasks/[2026-08] 제목/`.
    pub rel_folder: String,
    /// Absolute path to `index.md`.
    pub index_path: String,
    pub tagline: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateRun {
    pub date: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateMeta {
    pub id: String,
    pub name: String,
    pub desc: String,
    /// `note` = `Templates/<id>.md` 한 장, `folder` = `Templates/<id>/` 폴더 통째.
    /// 폴더 템플릿은 업무 생성 시 파일이 실제로 복사된다.
    pub kind: String,
    pub path: String,
    pub rel_path: String,
    /// 이 템플릿으로 만드는 새 업무에 미리 채울 카테고리. 노트 템플릿은 그 노트, 폴더 템플릿은
    /// 안의 `index.md`(없으면 `None`)의 `category` 를 업무와 같은 읽기 규칙(`category::read`)으로
    /// 읽는다. 채울 뿐이라 사용자가 새 업무 창에서 바꿀 수 있다.
    pub category: Option<String>,
    pub uses: u32,
    pub last: String,
    /// Run-log entries that did NOT become their own note.
    pub saved: u32,
    pub runs: Vec<TemplateRun>,
}

pub fn now_stamp() -> String {
    Local::now().format("%Y-%m-%d %H:%M").to_string()
}

pub fn today() -> String {
    Local::now().format("%Y-%m-%d").to_string()
}

fn month_prefix() -> String {
    Local::now().format("%Y-%m").to_string()
}

/// 보관된 업무인가 — 프런트의 `isArchived` 와 같은 규칙(보관함 MOC 와 위키가 함께 쓴다).
///
/// `archived` 키가 있으면 그것이 답이다. 없으면(Obsidian 에서 손으로 완료로 고친 경우)
/// 완료일과 보관 기간으로 판단한다.
pub fn is_archived(t: &TaskMeta, archive_days: i64) -> bool {
    if let Some(flag) = t.archived {
        return flag;
    }
    if archive_days <= 0 || t.status != "completed" {
        return false;
    }
    let Some(done) = t.completed_at.as_deref() else { return false };
    let Ok(date) = chrono::NaiveDate::parse_from_str(done, "%Y-%m-%d") else { return false };
    (Local::now().date_naive() - date).num_days() >= archive_days
}

/// Windows forbids `\ / : * ? " < > |` in file names; Obsidian additionally
/// chokes on `#` and `^` inside links.
pub fn sanitize_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| match c {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '#' | '^' => '-',
            c if (c as u32) < 0x20 => ' ',
            c => c,
        })
        .collect();
    let cleaned = cleaned.trim().trim_end_matches('.').trim().to_string();
    if cleaned.is_empty() {
        "제목 없음".to_string()
    } else {
        cleaned
    }
}

fn rel_of(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

/// First meaningful body line, used as the one-line summary in the task list.
fn derive_tagline(body: &str) -> String {
    for raw in body.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with("---") {
            continue;
        }
        let line = line
            .trim_start_matches("- [ ]")
            .trim_start_matches("- [x]")
            .trim_start_matches("- [X]")
            .trim_start_matches(['-', '*', '>', '·'])
            .trim();
        if line.is_empty() {
            continue;
        }
        return line.chars().take(60).collect();
    }
    String::new()
}

fn count_run_log(body: &str) -> u32 {
    let Some(pos) = body.find(crate::frontmatter::RUN_LOG_HEADING) else {
        return 0;
    };
    body[pos..]
        .lines()
        .skip(1)
        // Stop at the next heading so we only count this section.
        .take_while(|l| !l.trim_start().starts_with("## "))
        .filter(|l| l.trim_start().starts_with("- "))
        .count() as u32
}

fn parse_run_log(body: &str) -> Vec<TemplateRun> {
    let Some(pos) = body.find(crate::frontmatter::RUN_LOG_HEADING) else {
        return Vec::new();
    };
    body[pos..]
        .lines()
        .skip(1)
        .take_while(|l| !l.trim_start().starts_with("## "))
        .filter_map(|l| {
            let entry = l.trim().strip_prefix("- ")?;
            match entry.split_once('·') {
                Some((date, text)) => Some(TemplateRun {
                    date: date.trim().to_string(),
                    text: text.trim().to_string(),
                }),
                None => Some(TemplateRun { date: String::new(), text: entry.trim().to_string() }),
            }
        })
        .collect()
}

pub fn read_task(root: &Path, index_path: &Path) -> Result<TaskMeta> {
    let src = fs::read_to_string(index_path)?;
    let doc = Doc::parse(&src);
    let folder = index_path
        .parent()
        .ok_or_else(|| AppError::io("index.md 의 상위 폴더를 찾을 수 없습니다"))?;
    let folder_name = folder.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();

    // Folder name is `[YYYY-MM] 제목` — strip the prefix for the fallback title.
    let fallback_title = match folder_name.split_once("] ") {
        Some((prefix, rest)) if prefix.starts_with('[') => rest.to_string(),
        _ => folder_name.clone(),
    };

    let mut rel_folder = rel_of(root, folder);
    if !rel_folder.ends_with('/') {
        rel_folder.push('/');
    }

    Ok(TaskMeta {
        id: doc.get_str("id").unwrap_or_else(|| folder_name.clone()),
        title: doc.get_str("title").unwrap_or(fallback_title),
        status: doc.get_str("status").unwrap_or_else(|| "in-progress".into()),
        tags: doc.get_list("tags"),
        category: crate::category::read(&doc),
        created: doc.get_str("created").unwrap_or_default(),
        updated: doc.get_str("updated").unwrap_or_default(),
        parent_task: doc.get_str("parent_task"),
        template_ref: doc.get_str("template_ref"),
        completed_at: doc.get_str("completed_at"),
        archived: doc.get_bool("archived"),
        archived_at: doc.get_str("archived_at"),
        runs: doc.get_u32("runs").unwrap_or_else(|| count_run_log(&doc.body).max(1)),
        order: doc.get_i64("order"),
        highlight: doc.get_bool("highlight").unwrap_or(false),
        folder: folder.to_string_lossy().to_string(),
        rel_folder,
        index_path: index_path.to_string_lossy().to_string(),
        tagline: derive_tagline(&doc.body),
    })
}

/// Scans `Tasks/` and `Archive/**` one task-folder deep.
pub fn scan(root: &Path) -> Result<Vec<TaskMeta>> {
    match scan_all(root) {
        (_, Some(e)) => Err(e.into()),
        (tasks, None) => Ok(tasks),
    }
}

/// `scan` 과 같되, 폴더를 읽다 막혀도(잠김 · 동기화 중) 오류로 끝내지 않고 읽힌 업무만
/// 돌려준다 — 노트 하나가 깨져도 목록을 비우지 않는 규칙을 폴더까지 넓혔다. 이미 디스크에
/// 쓴 뒤라 오류로 되돌릴 수 없는 곳(카테고리 일괄 변경의 마지막 목록)이 쓴다.
pub fn scan_best_effort(root: &Path) -> Vec<TaskMeta> {
    scan_all(root).0
}

/// 훑은 업무와, 폴더를 읽다 처음 막힌 오류. 막힌 폴더만 건너뛰고 읽히는 것은 다 읽는다.
fn scan_all(root: &Path) -> (Vec<TaskMeta>, Option<std::io::Error>) {
    let mut blocked = None;
    // `dir` 바로 아래 폴더들. 없는 폴더는 빈 목록이다.
    let mut subdirs = |dir: &Path| -> Vec<PathBuf> {
        let mut out = Vec::new();
        if !dir.is_dir() {
            return out;
        }
        let entries = match fs::read_dir(dir) {
            Ok(entries) => entries,
            Err(e) => {
                eprintln!("[vault] skipping {}: {}", dir.display(), e);
                blocked.get_or_insert(e);
                return out;
            }
        };
        for entry in entries {
            match entry.and_then(|entry| Ok((entry.file_type()?, entry.path()))) {
                Ok((kind, path)) if kind.is_dir() => out.push(path),
                Ok(_) => {}
                Err(e) => {
                    eprintln!("[vault] skipping an entry of {}: {}", dir.display(), e);
                    blocked.get_or_insert(e);
                }
            }
        }
        out
    };

    let mut folders = subdirs(&root.join(TASKS_DIR));
    // Archive/<year>/<task>/ when the vault uses the "move" archive mode.
    for year in subdirs(&root.join(ARCHIVE_DIR)) {
        folders.extend(subdirs(&year));
    }

    let mut out = Vec::new();
    for folder in folders {
        let index = folder.join("index.md");
        if index.is_file() {
            match read_task(root, &index) {
                Ok(t) => out.push(t),
                // A single malformed note must not blank the whole list.
                Err(e) => eprintln!("[vault] skipping {}: {}", index.display(), e),
            }
        }
    }

    // 사용자가 정한 자리가 있으면 그것이 먼저다. 한 번도 끌어 본 적 없는 Vault 는
    // `order` 가 전부 비어 있어 예전과 똑같이 "최근 수정순" 으로 남는다.
    out.sort_by(|a, b| match (a.order, b.order) {
        (Some(x), Some(y)) => x.cmp(&y),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => b.updated.cmp(&a.updated),
    });
    (out, blocked)
}

/// 수동 정렬의 기본 간격. 두 이웃 사이에 새 값을 넣을 자리를 남겨 두려는 것이라,
/// 보통은 드래그 한 번에 파일 하나만 다시 쓰면 된다.
const ORDER_STEP: i64 = 1024;

/// 요청한 순서대로 `order` 값을 정한다. **이미 순서에 맞는 값은 그대로 둔다** — 바꿀
/// 필요가 없는 파일까지 다시 쓰면 드래그 한 번에 Vault 전체가 수정된 것으로 보인다.
///
/// 돌려주는 `Vec` 은 입력과 같은 길이이고, `Some(v)` 는 "이 값으로 써라",
/// `None` 은 "그대로 둬라" 다.
///
/// 끼워 넣을 정수 자리가 없으면 그 구간만 `ORDER_STEP` 간격으로 다시 번호를 매긴다.
fn assign_orders(current: &[Option<i64>]) -> Vec<Option<i64>> {
    let n = current.len();
    let mut out = vec![None; n];
    if n == 0 {
        return out;
    }

    let keep = longest_increasing(current);
    let anchor = |i: usize| if keep[i] { current[i] } else { None };

    let mut i = 0;
    while i < n {
        if keep[i] {
            i += 1;
            continue;
        }
        let start = i;
        while i < n && !keep[i] {
            i += 1;
        }
        let gap = (i - start) as i64; // 새 값을 받아야 하는 칸 수
        let lo = if start == 0 { None } else { anchor(start - 1) };
        let hi = if i == n { None } else { anchor(i) };

        let values: Vec<i64> = match (lo, hi) {
            // 맨 앞으로 끌어왔다 — 뒤 고정점보다 작은 값을 붙인다. 음수여도 정상이며,
            // 다음 재번호 때 정리된다.
            (None, Some(h)) => (1..=gap).rev().map(|k| h - k * ORDER_STEP).collect(),
            // 맨 뒤로 보냈다.
            (Some(l), None) => (1..=gap).map(|k| l + k * ORDER_STEP).collect(),
            // 아직 아무 값도 없는 Vault — 처음 끌었을 때다. 보이던 순서를 그대로 굳힌다.
            (None, None) => (1..=gap).map(|k| k * ORDER_STEP).collect(),
            (Some(l), Some(h)) => {
                let step = (h - l) / (gap + 1);
                if step >= 1 {
                    (1..=gap).map(|k| l + k * step).collect()
                } else {
                    // 두 이웃 사이에 정수가 남지 않았다. 여기부터 끝까지 다시 번호를
                    // 매긴다 — 앞쪽에서 이미 정한 값은 그대로 살린다.
                    for (k, slot) in out.iter_mut().enumerate().skip(start) {
                        let v = l + (k - start + 1) as i64 * ORDER_STEP;
                        *slot = (current[k] != Some(v)).then_some(v);
                    }
                    return out;
                }
            }
        };
        for (k, v) in values.into_iter().enumerate() {
            out[start + k] = Some(v);
        }
    }
    out
}

/// 업무 리스트를 `folders` 가 준 순서대로 고정한다.
///
/// 프런트는 **원하는 최종 순서만** 보내고 값 계산은 여기서 한다. 처음 끌었을 때는 그때
/// 보이던 순서 전체가 굳고(그러지 않으면 끌어온 하나만 맨 위로 튀어 사용자가 기대한
/// 결과와 달라진다), 그 뒤로는 보통 파일 하나만 다시 쓴다.
pub fn reorder_tasks(root: &Path, folders: &[String]) -> Result<Vec<TaskMeta>> {
    let current: Vec<Option<i64>> = folders
        .iter()
        .map(|f| {
            let index = Path::new(f).join("index.md");
            fs::read_to_string(&index).ok().and_then(|s| Doc::parse(&s).get_i64("order"))
        })
        .collect();

    for (folder, value) in folders.iter().zip(assign_orders(&current)) {
        let Some(v) = value else { continue };
        // 순서는 작업 이력이 아니다 — `updated` 는 그대로 둔다.
        edit_index_inner(root, Path::new(folder), false, |doc| doc.set("order", v.to_string()))?;
    }
    scan(root)
}

/// 모든 업무에서 `order` 를 지워 "최근 수정순" 으로 되돌린다. 한 번 수동 정렬하면
/// 그 규칙이 계속 이기므로 돌아가는 길이 있어야 한다.
pub fn clear_task_order(root: &Path) -> Result<Vec<TaskMeta>> {
    for task in scan(root)? {
        if task.order.is_none() {
            continue;
        }
        edit_index_inner(root, Path::new(&task.folder), false, |doc| doc.remove("order"))?;
    }
    scan(root)
}

/// 값이 있는 항목 중 **이미 오름차순인 가장 긴 부분열**을 고른다. 그 항목들만 제자리에
/// 두고 나머지에 새 값을 주면 다시 쓰는 파일이 최소가 된다.
///
/// 왼쪽부터 욕심껏 고르면 안 된다 — 맨 아래 업무를 맨 위로 끌어온 순간 그 하나가 첫
/// 고정점이 되어 버려서, 자리가 그대로인 나머지 전부가 새 값을 받는다(파일 N개 쓰기).
/// 가장 긴 부분열을 고르면 그 경우 끌어온 하나만 바뀐다.
fn longest_increasing(values: &[Option<i64>]) -> Vec<bool> {
    let n = values.len();
    let mut keep = vec![false; n];
    // tails[l] = 길이 l+1 짜리 증가 부분열의 마지막 인덱스 중 값이 가장 작은 것.
    let mut tails: Vec<usize> = Vec::new();
    let mut prev: Vec<Option<usize>> = vec![None; n];

    for (i, v) in values.iter().enumerate() {
        let Some(v) = *v else { continue };
        // 엄격 증가라 v 이상인 첫 자리를 v 로 덮는다.
        let pos = tails.partition_point(|&j| values[j].unwrap_or(i64::MIN) < v);
        prev[i] = (pos > 0).then(|| tails[pos - 1]);
        if pos == tails.len() {
            tails.push(i);
        } else {
            tails[pos] = i;
        }
    }

    let mut cur = tails.last().copied();
    while let Some(i) = cur {
        keep[i] = true;
        cur = prev[i];
    }
    keep
}

pub fn ensure_layout(root: &Path) -> Result<()> {
    for dir in [TASKS_DIR, TEMPLATES_DIR, INDEX_DIR] {
        fs::create_dir_all(root.join(dir))?;
    }
    Ok(())
}

pub struct NewTask<'a> {
    pub title: &'a str,
    pub summary: &'a str,
    pub tags: &'a [String],
    pub template: Option<&'a str>,
    /// 사용자가 적은 그대로의 값. `create_task` 가 정규화하고, 규칙에 어긋나면 거절한다.
    pub category: Option<&'a str>,
}

/// 템플릿이 없을 때의 골격 — 개요 한 섹션뿐이다. 새 업무의 첫 화면을 남의 골격으로
/// 채우지 않는다. Run Log 는 첫 회차를 기록할 때 `append_run_log` 가 만들어 붙인다.
const DEFAULT_SKELETON: &str = "## 개요\n";

/// 템플릿 하나가 가리키는 실체. 폴더 템플릿이 우선한다 — 같은 이름의 노트와 폴더가
/// 동시에 있으면 `create_template*` 이 애초에 거부하므로 실제로는 한쪽만 존재한다.
enum TemplateSource {
    Note(PathBuf),
    Folder(PathBuf),
}

fn resolve_template(root: &Path, template: Option<&str>) -> Option<TemplateSource> {
    let id = template.filter(|t| !t.is_empty())?;
    let dir = root.join(TEMPLATES_DIR);
    let folder = dir.join(id);
    if folder.is_dir() {
        return Some(TemplateSource::Folder(folder));
    }
    let note = dir.join(format!("{}.md", id));
    note.is_file().then_some(TemplateSource::Note(note))
}

/// 새 업무 본문의 골격을 템플릿에서 읽는다. 노트 템플릿은 그 파일의 body, 폴더 템플릿은
/// 폴더 안 `index.md` 의 body 다. 비어 있으면 기본 골격으로 떨어진다.
fn skeleton_of(src: &TemplateSource) -> Option<String> {
    let path = match src {
        TemplateSource::Note(p) => p.clone(),
        TemplateSource::Folder(dir) => dir.join("index.md"),
    };
    let body = Doc::parse(&fs::read_to_string(path).ok()?).body;
    (!body.trim().is_empty()).then_some(body)
}

/// 사용자가 적은 개요를 본문의 `## 개요` 아래에 넣는다. 템플릿에 그 섹션이 없으면 맨 앞에
/// 만든다 — 개요 첫 줄은 `derive_tagline` 이 업무 목록에 뽑아 쓰므로 어디든 있어야 한다.
fn insert_summary(body: &str, summary: &str) -> String {
    let mut out = String::with_capacity(body.len() + summary.len() + 16);
    let mut done = false;
    for line in body.lines() {
        out.push_str(line);
        out.push('\n');
        if !done && line.trim_end() == "## 개요" {
            out.push_str(summary);
            out.push('\n');
            done = true;
        }
    }
    if done {
        out
    } else {
        format!("## 개요\n{}\n\n{}", summary, out.trim_start_matches('\n'))
    }
}

/// 골격과 개요를 합쳐 최종 본문을 만든다.
///
/// **템플릿에서 온 골격에만 Run Log 를 붙인다.** 그 섹션은 장식이 아니라 `count_run_log` 와
/// `append_run` 이 찾는 앵커여서, 표준 패턴이 빠뜨리면 회차 기록이 조용히 죽기 때문이다.
/// 기본 골격은 개요 한 줄로 시작하고, 첫 회차를 기록하는 순간 `append_run_log` 가 없는
/// 섹션을 만들어 붙인다 — 앵커는 그때 생겨도 늦지 않다.
fn compose_body(skeleton: Option<String>, summary: &str, stamp: &str) -> String {
    match skeleton {
        Some(base) => append_run_log(&insert_summary(&base, summary), stamp, "업무 생성"),
        None => insert_summary(DEFAULT_SKELETON, summary),
    }
}

pub fn create_task(root: &Path, spec: NewTask<'_>) -> Result<TaskMeta> {
    // 폴더를 만들기 **전에** 거절한다 — 받지 못할 값 때문에 빈 업무가 목록에 남으면 안 된다.
    let category = spec
        .category
        .map(|raw| crate::category::normalize(raw, crate::category::Mode::Write))
        .transpose()?
        .flatten();
    ensure_layout(root)?;
    let title = sanitize_name(spec.title);
    let base = format!("[{}] {}", month_prefix(), title);

    // Never silently write into an existing task folder.
    let mut folder = root.join(TASKS_DIR).join(&base);
    let mut n = 2;
    while folder.exists() {
        folder = root.join(TASKS_DIR).join(format!("{} ({})", base, n));
        n += 1;
    }
    // 빈 폴더도 미리 만들지 않는다. 예전에는 `attachments/` 를 함께 팠지만, 쓰지 않는
    // 업무에서는 영영 비어 있는 칸이 트리 맨 위를 차지했다. 파일을 그리로 가져오는
    // 순간 `import_files` 가 만들어 준다 — 필요할 때 생기는 것이 곧 있는 것이다.
    fs::create_dir_all(&folder)?;

    let stamp = now_stamp();
    let id = format!(
        "task-{}-{}",
        Local::now().format("%Y-%m%d"),
        Local::now().format("%H%M%S")
    );
    // 개요를 비워 두면 비운 채로 만든다. 예전에는 "(개요를 입력하세요)" 를 넣었는데,
    // 지우는 손이 한 번 더 가는 데다 `derive_tagline` 이 그 문구를 업무 목록의 한 줄
    // 설명으로 그대로 뽑아 썼다.
    let summary = spec.summary.trim();
    let source = resolve_template(root, spec.template);
    let body = compose_body(source.as_ref().and_then(skeleton_of), summary, &stamp);

    let mut doc = Doc::parse("");
    doc.set("id", &id);
    doc.set("title", crate::frontmatter::quote_if_needed(&title));
    doc.set("status", "in-progress");
    doc.set_list("tags", spec.tags);
    // 미분류면 키를 만들지 않는다.
    crate::category::write(&mut doc, category.as_deref());
    doc.set("created", &stamp);
    doc.set("updated", &stamp);
    doc.set("parent_task", "null");
    doc.set(
        "template_ref",
        match spec.template {
            Some(t) if !t.is_empty() => format!("\"[[{}/{}]]\"", TEMPLATES_DIR, t),
            _ => "null".to_string(),
        },
    );
    doc.set("runs", "1");
    // 사용자가 이미 순서를 정해 둔 Vault 라면 새 업무는 맨 위다 — `updated` 내림차순일
    // 때와 같은 자리다. 아직 끌어 본 적 없는 Vault 에는 키를 만들지 않는다(그쪽은 예전
    // 규칙 그대로 돌아간다). 이 시점에는 `index.md` 를 아직 쓰지 않아 자기 자신은 안 잡힌다.
    if let Some(min) = scan(root)?.iter().filter_map(|t| t.order).min() {
        doc.set("order", (min - ORDER_STEP).to_string());
    }
    doc.set_body(body);

    // 기본 노트는 `index.md` 하나뿐이다. 예전에는 빈 `notes.md` 도 함께 만들었지만
    // 아무 데서도 읽지 않는 빈 파일이었고, 자유 메모 자리는 워크스페이스 하단의
    // 메모장 패널이 갖고 있다. 폴더 템플릿이 `notes.md` 를 담고 있으면 아래에서
    // 그대로 복사돼 온다 — 그 경우에만 생긴다.
    fs::write(folder.join("index.md"), doc.render())?;

    // 폴더 템플릿의 파일을 실제로 가져온다. `index.md` 만 빼는데, 그 body 는 이미 위에서
    // 본문 골격으로 썼고 frontmatter 는 이 업무의 것이어야 하기 때문이다.
    if let Some(TemplateSource::Folder(dir)) = &source {
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            if entry.file_name() == "index.md" {
                continue;
            }
            crate::fsops::copy_recursive(&entry.path(), &folder.join(entry.file_name()))?;
        }
    }

    read_task(root, &folder.join("index.md"))
}

/// 업무명 변경. frontmatter 의 `title` 과 디스크 폴더 이름을 함께 바꾼다 — 둘이 갈라지면
/// Obsidian 에서 보이는 것과 앱에서 보이는 것이 달라진다. 생성 월을 뜻하는 `[YYYY-MM]`
/// 접두사는 이름이 바뀌어도 그대로 둔다.
pub fn rename_task(root: &Path, folder: &Path, title: &str) -> Result<TaskMeta> {
    // 빈 제목은 거절한다. `sanitize_name` 은 비면 "제목 없음" 으로 채우는데(:92), 새 업무를
    // 만들 때와 달리 이름 변경에서는 그 대체가 멀쩡한 이름을 지우는 결과가 된다.
    if title.trim().is_empty() {
        return Err(AppError::new("invalid", "업무 제목이 비어 있습니다"));
    }
    let safe = sanitize_name(title);
    let current = folder
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .ok_or_else(|| AppError::io("업무 폴더 이름을 읽을 수 없습니다"))?;
    let parent = folder
        .parent()
        .ok_or_else(|| AppError::io("업무 폴더의 상위 경로를 찾을 수 없습니다"))?;

    // "[2026-08] " 처럼 닫는 대괄호와 공백까지가 접두사다.
    let prefix = match (current.starts_with('['), current.find("] ")) {
        (true, Some(end)) => &current[..end + 2],
        _ => "",
    };

    let mut dest = parent.join(format!("{}{}", prefix, safe));
    // 대소문자만 바꾸는 이름 변경은 Windows 에서 `exists()` 가 참이라 충돌로 오인된다.
    // 지금 폴더 자신이면 충돌 루프를 건너뛴다.
    let same_folder = |p: &Path| {
        p.file_name()
            .zip(Some(current.as_str()))
            .map(|(a, b)| a.to_string_lossy().eq_ignore_ascii_case(b))
            .unwrap_or(false)
    };
    if !same_folder(&dest) {
        let mut n = 2;
        while dest.exists() {
            dest = parent.join(format!("{}{} ({})", prefix, safe, n));
            n += 1;
        }
    }
    if dest != folder {
        fs::rename(folder, &dest)?;
    }
    edit_index(root, &dest, |doc| {
        doc.set("title", crate::frontmatter::quote_if_needed(&safe));
    })
}

fn edit_index<F>(root: &Path, folder: &Path, f: F) -> Result<TaskMeta>
where
    F: FnMut(&mut Doc),
{
    edit_index_inner(root, folder, true, f).map(|(meta, _)| meta)
}

/// `bump_updated` 가 false 면 `updated` 를 손대지 않는다.
///
/// 목록에서 순서를 바꾸는 것은 업무를 **작업한** 것이 아니다. 그런데도 `updated` 를
/// 갱신하면 사이드바가 그 값을 "마지막 작업 시각" 으로 그대로 보여 주므로(`shortStamp`)
/// 끌어 옮기기만 해도 방금 만진 것처럼 보인다.
///
/// 고친 결과가 고치기 전과 같으면 쓰지 않는다 — 수정 시각만 바뀌어도 OneDrive 가 다시
/// 동기화한다. 함께 돌려주는 `bool` 이 실제로 썼는지다(카테고리 지정이 바뀐 업무만 알린다).
pub(crate) fn edit_index_inner<F>(
    root: &Path,
    folder: &Path,
    bump_updated: bool,
    mut f: F,
) -> Result<(TaskMeta, bool)>
where
    F: FnMut(&mut Doc),
{
    let index = folder.join("index.md");
    let mut doc = Doc::parse(&fs::read_to_string(&index)?);
    // 원문이 아니라 고치기 전의 렌더와 견준다. BOM · `key:value` · 닫는 `---` 뒤 줄바꿈
    // 없음처럼 `Doc` 이 그대로 되살리지 못하는 노트는 원문과 늘 달라, 바뀐 것이 없어도
    // 다시 쓰게 된다.
    let before = doc.render();
    f(&mut doc);
    if bump_updated {
        doc.set("updated", now_stamp());
    }
    let out = doc.render();
    let wrote = out != before;
    if wrote {
        // 상태 · 이름 · 보관 · 회차 · 순서 · 편입 · 분할 · 카테고리 쓰기가 모두 이 길을 지난다.
        // 쓰다 끊겨도 `index.md` 가 반쯤 남지 않게 바꿔 끼운다(`replace_text`).
        crate::fsops::replace_text(&index, &out)?;
    }
    Ok((read_task(root, &index)?, wrote))
}

pub fn set_status(root: &Path, folder: &Path, status: &str) -> Result<TaskMeta> {
    edit_index(root, folder, |doc| {
        doc.set("status", status);
        if status == "completed" {
            doc.set("completed_at", today());
            // 강조는 "지금 먼저 할 일" 이다 — 끝낸 일의 노트에 남길 값이 아니다. 완료를 [되돌리기] 하면
            // 부르는 쪽이 다시 켠다(`undoComplete`).
            doc.remove("highlight");
        } else {
            // Reopening clears the completion date and un-archives.
            doc.remove("completed_at");
            doc.set("archived", "false");
            doc.remove("archived_at");
        }
    })
}

/// 업무 리스트의 강조를 켜고 끈다. 켜면 `highlight: true`, 끄면 키를 지운다 — `false` 를 적어 두면
/// 한 번이라도 켰던 노트마다 뜻 없는 줄이 남는다.
///
/// **켜기는 진행 중인 업무에만 받는다.** 끝낸 일 · 멈춘 일을 "지금 먼저" 로 칠할 수는 없다. 끄기는
/// 상태와 상관없이 받는다 — Obsidian 에서 손으로 남긴 키를 지우는 길이기도 하다.
///
/// `order` · 카테고리와 같이 `updated` 를 올리지 않는다. 표시를 바꾼 것은 업무를 작업한 것이 아니다.
pub fn set_highlight(root: &Path, folder: &Path, on: bool) -> Result<TaskMeta> {
    if on {
        let cur = read_task(root, &folder.join("index.md"))?;
        // 옛 vault 의 `reopened` 는 진행 중으로 접는다(`normalizeStatus` 와 같다).
        let live = matches!(cur.status.as_str(), "in-progress" | "reopened");
        if !live || cur.archived == Some(true) {
            return Err(AppError::new("invalid", "진행 중인 업무만 강조할 수 있습니다."));
        }
    }
    edit_index_inner(root, folder, false, |doc| {
        if on {
            doc.set("highlight", "true");
        } else {
            doc.remove("highlight");
        }
    })
    .map(|(meta, _)| meta)
}

/// Run Log 에 한 줄 적고 `runs` 를 맞춘다.
///
/// 회차는 원칙적으로 Run Log 의 줄 수다. 그런데 기본 골격에는 그 섹션이 아예 없고
/// (`DEFAULT_SKELETON`) frontmatter 만 `runs: 1` 을 들고 있어서, 그런 노트의 첫 기록에서는
/// 세어 나온 값이 1 이라 회차가 2 로 오르지 않고 제자리에 선다. 세어 나온 값과
/// "직전 값 + 1" 중 큰 쪽을 써서 회차가 뒷걸음치거나 멈추지 않게 한다.
fn record_run(doc: &mut Doc, stamp: &str, text: &str) {
    let next = append_run_log(&doc.body, stamp, text);
    let runs = count_run_log(&next).max(doc.get_u32("runs").unwrap_or(0) + 1);
    doc.set_body(next);
    doc.set("runs", runs.to_string());
}

pub fn append_run(root: &Path, folder: &Path, text: &str) -> Result<TaskMeta> {
    let stamp = now_stamp();
    edit_index(root, folder, |doc| record_run(doc, &stamp, text))
}

/// `mode` is `tag` (frontmatter only, files stay put — Obsidian links survive)
/// or `move` (relocate to `Archive/<year>/`).
pub fn set_archived(
    root: &Path,
    folder: &Path,
    archived: bool,
    mode: &str,
    reopen_note: bool,
) -> Result<TaskMeta> {
    let stamp = now_stamp();
    let meta = edit_index(root, folder, |doc| {
        doc.set("archived", if archived { "true" } else { "false" });
        if archived {
            doc.set("archived_at", today());
            // 완료 없이 보관해도([지금 보관함으로] · 병합의 원본) 목록을 떠난다 — 재개했을 때 옛 강조가
            // 되살아나지 않게 여기서도 지운다.
            doc.remove("highlight");
        } else {
            doc.remove("archived_at");
            if reopen_note {
                // 재개한 업무는 그냥 진행 중이다. 예전에는 `reopened` 라는 상태를 따로 두었지만
                // 필터도 카운트도 그것을 진행 중으로 접어 세고 있어서 배지 색만 달랐고,
                // "다시 손댄 업무" 라는 사실은 아래 Run Log 줄과 `runs` 회차가 이미 말해 준다.
                doc.set("status", "in-progress");
                doc.remove("completed_at");
                record_run(doc, &stamp, "보관함에서 재개");
            }
        }
    })?;

    if mode != "move" {
        return Ok(meta);
    }

    // "move" mode physically relocates the folder.
    let name = folder
        .file_name()
        .ok_or_else(|| AppError::io("업무 폴더 이름을 읽을 수 없습니다"))?;
    let dest_parent = if archived {
        let year = meta
            .completed_at
            .as_deref()
            .or(meta.archived_at.as_deref())
            .unwrap_or("")
            .get(0..4)
            .unwrap_or("unknown")
            .to_string();
        root.join(ARCHIVE_DIR).join(year)
    } else {
        root.join(TASKS_DIR)
    };
    fs::create_dir_all(&dest_parent)?;
    let dest = dest_parent.join(name);
    if dest != folder {
        if dest.exists() {
            return Err(AppError::new(
                "already_exists",
                format!("이동 대상에 같은 이름의 폴더가 이미 있습니다: {}", dest.display()),
            ));
        }
        fs::rename(folder, &dest)?;
        return read_task(root, &dest.join("index.md"));
    }
    Ok(meta)
}

/// 업무 폴더를 통째로 지운다. **파일을 하나도 붙이지 않은 업무를 완료했을 때만** 부른다.
///
/// 그런 업무는 보관함에 넣지 않는다. 한 줄짜리 메모로 끝난 일까지 보관하면 보관함이 돌아볼
/// 값이 없는 폴더로 채워지고, 그 업무가 남긴 것은 제목과 메모뿐이라 오늘의 한일 한 줄이
/// 폴더 하나보다 정확한 기록이다. 부르는 쪽(`logAndDiscard`)이 제목과 본문을 기록에 먼저
/// 적고 나서 이 함수를 부르므로, 지워지는 것은 껍데기다.
///
/// `fsops::delete_path` 를 쓸 수 없다 — 그쪽은 `index.md` 삭제를 일부러 막는다(업무의
/// 메타데이터라 탐색기에서 지울 수 있으면 안 된다). 그 금지는 그대로 두고, 업무 하나를
/// 접는다는 다른 뜻의 동작을 여기 따로 둔다.
///
/// 휴지통을 거치지 않는 영구 삭제다 — 이 앱의 삭제는 전부 그렇다.
pub fn discard_task(root: &Path, folder: &Path) -> Result<()> {
    ensure_deletable(root, folder)?;
    fs::remove_dir_all(folder)?;
    Ok(())
}

/// 업무 하나를 통째로 지운다 — [업무 삭제] 가 부른다. 사용자가 대화상자에서 업무 제목을
/// 다시 입력해 확인한 뒤다. 휴지통을 거치지 않는다.
///
/// 지울 수 있는 자리는 `discard_task` 와 같다(`ensure_deletable`). 보관 방식이 'move' 라
/// `Archive/` 로 옮겨 간 업무는 여기서 지우지 못한다.
///
/// **지우기 전에 폴더 이름부터 바꾼다.** `remove_dir_all` 은 파일을 하나씩 지우다 막힌 파일에서
/// 멈춘다 — Windows 에서 엑셀로 열어 둔 파일 하나 때문에 업무가 반쯤 지워진 채 남고, `index.md`
/// 가 먼저 지워졌으면 업무 리스트에서는 사라진 채 파일만 남는다. 폴더 이름 바꾸기는 그 안의
/// 파일이 하나라도 열려 있으면 통째로 막히므로(편입이 기대는 그 성질이다), 막히면 아무것도
/// 지워지지 않았고 사유에 쥐고 있는 파일 이름이 실린다.
///
/// 그래도 지우다 멈추면 남은 것을 원래 이름으로 되돌려 둔다. 바뀐 이름으로 남은 폴더는
/// 업무 리스트에서 찾을 길이 없다.
pub fn delete_task(root: &Path, folder: &Path) -> Result<()> {
    ensure_deletable(root, folder)?;
    let doomed = doomed_path(folder);
    fs::rename(folder, &doomed)
        .map_err(|e| move_error("업무 폴더를 지우지 못했습니다", folder, e))?;
    if let Err(e) = fs::remove_dir_all(&doomed) {
        let err = move_error("업무 폴더를 끝까지 지우지 못했습니다", &doomed, e);
        if fs::rename(&doomed, folder).is_err() {
            // 되돌리기마저 막혔다 — 남은 파일이 어디 있는지는 알려야 한다.
            return Err(AppError::new(
                &err.kind,
                format!("{} · 남은 파일: {}", err.message, doomed.display()),
            ));
        }
        return Err(err);
    }
    Ok(())
}

/// 지우는 동안 업무 폴더가 잠시 쓰는 이름. 같은 자리(`Tasks/`)라 이름 바꾸기가 볼륨을 넘지
/// 않고, 점으로 시작하므로 Obsidian 은 보여 주지 않는다. 앞서 끊긴 삭제가 남긴 것이 있으면
/// 번호를 붙여 비켜 간다.
fn doomed_path(folder: &Path) -> PathBuf {
    let name = folder.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let parent = folder.parent().unwrap_or(folder);
    let mut path = parent.join(format!(".삭제 중 {}", name));
    let mut n = 2;
    while path.exists() {
        path = parent.join(format!(".삭제 중 {} ({})", name, n));
        n += 1;
    }
    path
}

/// 지워도 되는 업무 폴더인지 본다 — `Tasks/` 의 직계 자식이면서 `index.md` 를 든 폴더뿐이다.
fn ensure_deletable(root: &Path, folder: &Path) -> Result<()> {
    // `create_task` 가 업무 폴더를 `Tasks/` 에만 만들므로(`root/Tasks/[YYYY-MM] 제목`), 이
    // 검사 하나가 Vault 바깥 · Archive · 템플릿 · Vault 루트 자신을 한꺼번에 막는다.
    // `fsops::safe_join` 은 쓸 수 없다 — 그쪽은 상대 경로를 검사하는 함수이고 여기 오는
    // 것은 절대 경로다.
    let tasks_dir = root.join(TASKS_DIR);
    if folder.parent() != Some(tasks_dir.as_path()) {
        return Err(AppError::new(
            "invalid_path",
            format!("업무 폴더가 아닙니다: {}", folder.display()),
        ));
    }
    // 업무 폴더는 `index.md` 를 갖는다. 이것이 없으면 업무가 아니라 사용자가 `Tasks/` 에
    // 손으로 넣어 둔 무언가이고, 그것을 지울 권한은 여기에 없다.
    if !folder.join("index.md").is_file() {
        return Err(AppError::new(
            "invalid_path",
            format!("index.md 가 없어 업무 폴더로 볼 수 없습니다: {}", folder.display()),
        ));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 업무 편입 · 업무 분할
//
// 둘 다 **폴더를 옮기는 일**이다. 노트를 섞거나 파일을 합치지 않는다 — 업무의 경계가
// 폴더 경계와 같다는 이 앱의 규칙을 그대로 쓰면, 편입은 폴더 하나를 남의 업무 안으로
// 옮기는 것이고 분할은 고른 몇 개를 새 업무 폴더로 옮기는 것이 전부다.
//
// 그래서 실패 조건도 하나로 모인다: `fs::rename` 이 막히는 경우다. 가장 흔한 것이 파일
// 락이고(Windows 는 열려 있는 파일을 담은 폴더도 옮기지 못한다), 그때는 "실패했다" 로
// 끝내지 않고 어느 파일을 닫아야 하는지까지 사유에 싣는다(`move_error`).
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AbsorbResult {
    /// 편입을 받은 업무의 새 메타데이터.
    pub task: TaskMeta,
    /// 편입된 폴더의 **받는 업무 폴더 기준** 상대 경로. `list_tree` 와 같은 규약이라
    /// 폴더이므로 `/` 로 끝난다 — 프런트가 트리에서 그 자리를 펼쳐 보여 준다.
    pub rel: String,
    /// 편입된 업무의 제목. 토스트와 오늘의 한일이 쓴다.
    pub title: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SplitResult {
    /// 갈라져 나온 새 업무.
    pub task: TaskMeta,
    /// 실제로 옮겨진 최상위 항목들. 폴더는 `/` 로 끝난다.
    pub moved: Vec<String>,
}

/// `scan` 이 업무로 세는 자리인지 확인한다 — `Tasks/` 의 직계 자식이거나
/// `Archive/<연도>/` 아래이고, `index.md` 를 들고 있어야 한다.
///
/// `discard_task` 와 같은 방식의 검사다. 절대 경로를 받으므로 `fsops::safe_join` 을
/// 쓸 수 없고(그쪽은 상대 경로용이다), 이 검사 하나가 Vault 바깥 · 템플릿 · Vault
/// 루트 자신을 한꺼번에 막는다.
pub(crate) fn ensure_task_folder(root: &Path, folder: &Path, what: &str) -> Result<()> {
    let tasks_dir = root.join(TASKS_DIR);
    let archive_dir = root.join(ARCHIVE_DIR);
    let parent = folder.parent();
    let placed = parent == Some(tasks_dir.as_path())
        || parent.and_then(|p| p.parent()).map(|p| p == archive_dir.as_path()).unwrap_or(false);
    if !placed {
        return Err(AppError::new(
            "invalid_path",
            format!("{}이 Vault 의 업무 폴더가 아닙니다: {}", what, folder.display()),
        ));
    }
    if !folder.join("index.md").is_file() {
        return Err(AppError::new(
            "invalid_path",
            format!("{}에 index.md 가 없어 업무로 볼 수 없습니다: {}", what, folder.display()),
        ));
    }
    Ok(())
}

/// 옮기기가 막혔을 때의 오류. OS 가 준 사유에 **쥐고 있는 파일 이름**을 덧붙인다 —
/// 파일을 닫는 것은 사용자가 할 수 있는 일이고, 이름이 보이지 않으면 무엇을 닫아야
/// 할지 알 수 없다.
fn move_error(what: impl Into<String>, src: &Path, e: std::io::Error) -> AppError {
    let busy = crate::fsops::busy_files(src, 3);
    let message = format!("{}: {}", what.into(), e);
    if busy.is_empty() {
        // OS 오류의 종류 분류는 `AppError::from` 이 이미 갖고 있다 — 문구만 우리 것을 쓴다.
        return AppError::new(&AppError::from(e).kind, message);
    }
    // "열어 둔" 이라고 단정하지 않는다 — 읽기 전용 속성처럼 이동과 무관한 이유로도
    // 쓰기가 막힐 수 있고, 그때는 이 이름이 진짜 원인이 아니다. 짚어 볼 곳을 주는 것이
    // 이 목록의 몫이다.
    AppError::new(
        "locked",
        format!("{} · 열려 있거나 쓰기가 막힌 파일: {}", message, busy.join(" · ")),
    )
}

/// 업무 하나를 다른 업무의 **하위 폴더로** 옮긴다(편입).
///
/// 옮겨진 폴더는 더 이상 업무가 아니다 — `scan` 은 `Tasks/` 를 한 단계만 보므로 업무
/// 리스트에서 조용히 사라지고, 파일은 전부 받는 업무 안에 그대로 있다. 그 사실은 노트에도
/// 남는다: 편입된 `index.md` 의 `parent_task` 에 받는 업무의 id 가 적히고(스키마에 처음부터
/// 있던 자리다) 양쪽 Run Log 에 한 줄씩 기록된다.
///
/// **실패하면 아무것도 옮기지 않는다.** 옮기기가 `fs::rename` 한 번이라 절반만 옮겨진
/// 상태 자체가 없다.
///
/// `name` 은 받는 업무 안에서 쓸 폴더 이름이다. 비워 두면 원본 폴더 이름 그대로 간다 —
/// 편입은 옮기는 일이고, 이름까지 바꾸면 Obsidian 에서 찾던 이름이 사라진다.
pub fn absorb_task(
    root: &Path,
    source: &Path,
    target: &Path,
    name: Option<&str>,
) -> Result<AbsorbResult> {
    ensure_task_folder(root, source, "편입할 업무")?;
    ensure_task_folder(root, target, "받는 업무")?;
    if source == target {
        return Err(AppError::new("invalid", "같은 업무에는 편입할 수 없습니다."));
    }
    if target.starts_with(source) {
        return Err(AppError::new("invalid", "자기 안에 있는 업무에는 편입할 수 없습니다."));
    }

    let source_meta = read_task(root, &source.join("index.md"))?;
    let target_meta = read_task(root, &target.join("index.md"))?;

    let fallback = source
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| source_meta.title.clone());
    let wanted =
        sanitize_name(name.map(str::trim).filter(|n| !n.is_empty()).unwrap_or(&fallback));
    let dest = crate::fsops::unique_dest(target, &wanted);

    fs::rename(source, &dest).map_err(|e| {
        move_error(format!("'{}' 을(를) 옮길 수 없습니다", source_meta.title), source, e)
    })?;

    let stamp = now_stamp();
    // 편입된 노트에 부모를 적는다. 위키링크가 아니라 id 를 쓰는 이유는 업무 폴더 이름에
    // `[2026-08] ` 접두사가 있어 `[[...]]` 안에 넣으면 링크가 깨지기 때문이다.
    // 이 쓰기가 실패해도 편입 자체를 물릴 수는 없다 — 파일은 이미 옮겨졌고, 되돌리면
    // 그것이 더 큰 사고다. 사유만 남기고 지나간다.
    if let Err(e) = edit_index_inner(root, &dest, true, |doc| {
        doc.set("parent_task", &target_meta.id);
        // `order` · `highlight` 는 업무 리스트의 자리 · 표시다 — 목록에 서지 않는 노트가 들고 있을 값이 아니다.
        doc.remove("order");
        doc.remove("highlight");
        record_run(doc, &stamp, &format!("'{}' 에 편입", target_meta.title));
    }) {
        eprintln!("[vault] 편입된 노트를 갱신하지 못했습니다: {}", e);
    }

    let task = edit_index(root, target, |doc| {
        record_run(doc, &stamp, &format!("업무 편입: {}", source_meta.title));
    })?;

    let mut rel = rel_of(target, &dest);
    if !rel.ends_with('/') {
        rel.push('/');
    }
    Ok(AbsorbResult { task, rel, title: source_meta.title })
}

pub struct SplitTask<'a> {
    pub title: &'a str,
    pub summary: &'a str,
    pub tags: &'a [String],
    /// 옮길 **최상위** 항목의 이름들. 폴더는 `/` 로 끝나도 되고 아니어도 된다.
    pub items: &'a [String],
    /// 새 업무의 카테고리(정규화 전). 프런트가 원본 값을 미리 채워 보낸다.
    pub category: Option<&'a str>,
}

/// 고른 항목 이름을 검사해 다듬는다. 최상위 이름 하나씩이어야 하고, 실제로 있어야 하며,
/// `index.md` 와 점으로 시작하는 이름(스냅샷 파일)은 받지 않는다.
///
/// 새 업무를 만들기 **전에** 전부 검사한다 — 거절될 요청 때문에 빈 업무 폴더가 목록에
/// 남으면 사용자가 손으로 지워야 한다.
fn check_items(source: &Path, items: &[String]) -> Result<Vec<String>> {
    if items.is_empty() {
        return Err(AppError::new("invalid", "옮길 항목을 하나 이상 고르세요."));
    }
    let mut out: Vec<String> = Vec::new();
    for raw in items {
        let name = raw.replace('\\', "/").trim_end_matches('/').to_string();
        if name.is_empty() || name.contains('/') || name == "." || name == ".." {
            return Err(AppError::new(
                "invalid_path",
                format!("최상위 항목만 옮길 수 있습니다: {}", raw),
            ));
        }
        if name == "index.md" {
            return Err(AppError::new(
                "protected",
                "index.md 는 업무의 메타데이터 노트라 옮길 수 없습니다.",
            ));
        }
        if name.starts_with('.') {
            return Err(AppError::new(
                "protected",
                format!("점으로 시작하는 항목은 옮길 수 없습니다: {}", name),
            ));
        }
        if !source.join(&name).exists() {
            return Err(AppError::new("not_found", format!("대상을 찾을 수 없습니다: {}", name)));
        }
        if out.contains(&name) {
            return Err(AppError::new("invalid", format!("같은 항목이 두 번 들어왔습니다: {}", name)));
        }
        out.push(name);
    }
    Ok(out)
}

/// 옮긴 것을 되돌려 놓고, 되돌리지 못한 것이 있으면 그 사실을 사유에 덧붙인다.
///
/// 되돌리기까지 실패한 파일이 어디 있는지는 반드시 말해야 한다 — 원본 업무에서 사라진
/// 파일을 새 업무 폴더에서 찾을 수 있다는 것을 모르면 잃어버린 것으로 보인다.
fn rollback_items(source: &Path, dest: &Path, done: &[String], err: AppError) -> AppError {
    let mut stuck: Vec<String> = Vec::new();
    for name in done {
        if fs::rename(dest.join(name), source.join(name)).is_err() {
            stuck.push(name.clone());
        }
    }
    if stuck.is_empty() {
        return err;
    }
    let message = format!(
        "{} · 되돌리지 못한 항목이 새 업무 폴더에 남았습니다: {}",
        err.message,
        stuck.join(" · ")
    );
    AppError::new(&err.kind, message)
}

/// 고른 항목들을 새 업무 폴더로 옮긴다. **하나라도 실패하면 옮긴 것을 되돌려 놓고**
/// 오류를 낸다 — 절반만 나뉜 업무는 어느 쪽에서도 온전하지 않다.
///
/// 돌려주는 이름은 `list_tree` 규약을 따른다(폴더는 `/` 로 끝난다). 프런트가 옮겨 간
/// 경로를 가리키던 탭과 미저장 버퍼를 그 이름으로 걷어내기 때문이다.
fn move_items(source: &Path, dest: &Path, names: &[String]) -> Result<Vec<String>> {
    let mut done: Vec<String> = Vec::new();
    for name in names {
        let from = source.join(name);
        let to = dest.join(name);
        // 갓 만든 업무 폴더에는 `index.md` 하나뿐이라 사실상 오지 않는 길이다.
        if to.exists() {
            let err = AppError::new(
                "already_exists",
                format!("새 업무에 같은 이름이 이미 있습니다: {}", name),
            );
            return Err(rollback_items(source, dest, &done, err));
        }
        if let Err(e) = fs::rename(&from, &to) {
            let err = move_error(format!("'{}' 을(를) 옮길 수 없습니다", name), &from, e);
            return Err(rollback_items(source, dest, &done, err));
        }
        done.push(name.clone());
    }
    Ok(done
        .iter()
        .map(|n| if dest.join(n).is_dir() { format!("{}/", n) } else { n.clone() })
        .collect())
}

/// 되돌리기가 끝난 새 업무 폴더에 `index.md` 밖에 없는가.
///
/// 실패한 분할이 남긴 빈 업무를 지워도 되는지 가르는 값이다. 되돌리지 못한 파일이 남아
/// 있으면 지우지 않는다 — 그것을 지우는 것은 정리가 아니라 파일 삭제다.
fn only_index(folder: &Path) -> bool {
    match fs::read_dir(folder) {
        Ok(entries) => entries.flatten().all(|e| e.file_name() == "index.md"),
        Err(_) => false,
    }
}

/// 업무 하나를 둘로 나눈다 — 고른 **최상위** 파일·폴더를 새 업무로 옮긴다.
///
/// 폴더를 고르면 그 아래는 통째로 따라온다(옮기는 것이 폴더 하나이므로 저절로 그렇다).
/// 복사가 아니라 이동이라서, 끝난 뒤 같은 파일이 두 업무에 있는 일은 없다.
///
/// 실패하면 **아무것도 옮기지 않은 상태**로 돌아간다. 새 업무 폴더까지 치우므로 목록에
/// 빈 업무가 남지 않는다(되돌리지 못한 파일이 있으면 그 폴더는 남기고 사유에 적는다).
pub fn split_task(root: &Path, source: &Path, spec: SplitTask<'_>) -> Result<SplitResult> {
    ensure_task_folder(root, source, "분할할 업무")?;
    if spec.title.trim().is_empty() {
        return Err(AppError::new("invalid", "새 업무 제목이 비어 있습니다."));
    }
    let names = check_items(source, spec.items)?;
    let source_meta = read_task(root, &source.join("index.md"))?;

    let created = create_task(
        root,
        NewTask {
            title: spec.title,
            summary: spec.summary,
            tags: spec.tags,
            template: None,
            // 잘못된 값이면 `create_task` 가 폴더를 만들기 전에 거절한다 — 아직 아무것도
            // 옮기지 않았다.
            category: spec.category,
        },
    )?;
    let dest = PathBuf::from(&created.folder);

    let moved = match move_items(source, &dest, &names) {
        Ok(moved) => moved,
        Err(e) => {
            if only_index(&dest) {
                let _ = fs::remove_dir_all(&dest);
            }
            return Err(e);
        }
    };

    let stamp = now_stamp();
    let n = moved.len();
    let task = edit_index(root, &dest, |doc| {
        record_run(doc, &stamp, &format!("업무 분할: '{}' 에서 {}개 항목", source_meta.title, n));
    })?;
    // 원본 쪽 기록이 실패해도 분할은 이미 끝났다 — 물리면 파일이 다시 오갈 뿐이다.
    if let Err(e) = edit_index(root, source, |doc| {
        record_run(doc, &stamp, &format!("업무 분할: '{}' 로 {}개 항목 이동", task.title, n));
    }) {
        eprintln!("[vault] 분할한 원본 노트를 갱신하지 못했습니다: {}", e);
    }
    Ok(SplitResult { task, moved })
}

/// Folds `sources` into `primary`: their Run Log lines move into the primary
/// note and the source folders are archived (never deleted).
pub fn merge_tasks(root: &Path, primary: &Path, sources: &[PathBuf], mode: &str) -> Result<TaskMeta> {
    let mut collected: Vec<String> = Vec::new();
    for src in sources {
        if src == primary {
            continue;
        }
        let index = src.join("index.md");
        let Ok(text) = fs::read_to_string(&index) else { continue };
        let doc = Doc::parse(&text);
        let title = doc.get_str("title").unwrap_or_default();
        for run in parse_run_log(&doc.body) {
            collected.push(format!("- {} · {} — {}", run.date, title, run.text));
        }
    }

    let index = primary.join("index.md");
    let src = fs::read_to_string(&index)?;
    let mut doc = Doc::parse(&src);
    let needle = format!("{}\n", crate::frontmatter::RUN_LOG_HEADING);
    let block = collected.join("\n");
    let merged_body = if collected.is_empty() {
        doc.body.clone()
    } else if let Some(pos) = doc.body.find(&needle) {
        let cut = pos + needle.len();
        format!("{}{}\n{}", &doc.body[..cut], block, &doc.body[cut..])
    } else {
        format!(
            "{}\n\n{}\n{}\n",
            doc.body.trim_end(),
            crate::frontmatter::RUN_LOG_HEADING,
            block
        )
    };
    let runs = count_run_log(&merged_body);
    doc.set_body(merged_body);
    doc.set("runs", runs.to_string());
    doc.set("merged_from", (sources.len().saturating_sub(1)).to_string());
    doc.set("updated", now_stamp());
    crate::fsops::replace_text(&index, &doc.render())?;

    for s in sources {
        if s != primary {
            let _ = set_archived(root, s, true, mode, false);
        }
    }
    read_task(root, &index)
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

/// Template stats are derived from the tasks that reference them, so the
/// "만들지 않은 중복 노트" figure reflects the real vault rather than a counter.
pub fn scan_templates(root: &Path, tasks: &[TaskMeta]) -> Result<Vec<TemplateMeta>> {
    let dir = root.join(TEMPLATES_DIR);
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    for entry in fs::read_dir(&dir)? {
        let entry = entry?;
        let path = entry.path();

        // 템플릿은 두 모양이다: 노트 한 장(`x.md`)이거나 폴더 통째(`x/`). 폴더 쪽은
        // 안에 있는 `index.md` 의 frontmatter 를 이름·설명으로 쓰되, 없어도 폴더 이름만으로
        // 성립한다 — 사용자가 탐색기에서 폴더를 툭 던져 넣어도 템플릿이 되어야 한다.
        let is_dir = path.is_dir();
        if !is_dir && path.extension().and_then(|e| e.to_str()) != Some("md") {
            continue;
        }
        // `.obsidian` 같은 숨김 항목은 템플릿이 아니다.
        if path.file_name().is_some_and(|n| n.to_string_lossy().starts_with('.')) {
            continue;
        }
        // 같은 이름의 폴더와 노트가 함께 있으면 폴더가 이긴다(`resolve_template`) — 노트까지 내면 같은
        // id 가 둘이 되고, 고른 쪽과 다른 템플릿으로 업무가 만들어진다.
        if !is_dir && path.file_stem().is_some_and(|s| dir.join(s).is_dir()) {
            continue;
        }
        let (stem, meta_path, kind, rel_path) = if is_dir {
            let stem = path.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
            let rel = format!("{}/{}/", TEMPLATES_DIR, stem);
            (stem, path.join("index.md"), "folder", rel)
        } else {
            let stem = path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
            let rel = format!("{}/{}.md", TEMPLATES_DIR, stem);
            (stem, path.clone(), "note", rel)
        };
        let text = fs::read_to_string(&meta_path).unwrap_or_default();
        let doc = Doc::parse(&text);
        let name = doc.get_str("template").unwrap_or_else(|| stem.clone());
        let desc = doc.get_str("purpose").unwrap_or_default();
        let category = crate::category::read(&doc);

        let link = format!("[[{}/{}]]", TEMPLATES_DIR, stem);
        let users: Vec<&TaskMeta> = tasks
            .iter()
            .filter(|t| t.template_ref.as_deref().map(|r| r.contains(&link) || r.contains(&stem)).unwrap_or(false))
            .collect();

        let mut runs: Vec<TemplateRun> = Vec::new();
        for t in &users {
            let body = fs::read_to_string(&t.index_path)
                .map(|s| Doc::parse(&s).body)
                .unwrap_or_default();
            for r in parse_run_log(&body) {
                runs.push(TemplateRun {
                    date: r.date,
                    text: format!("{} — {}", t.title, r.text),
                });
            }
        }
        runs.sort_by(|a, b| b.date.cmp(&a.date));

        let uses = runs.len() as u32;
        let last = runs.first().map(|r| r.date.clone()).unwrap_or_else(|| "—".into());
        let saved = uses.saturating_sub(users.len() as u32);

        out.push(TemplateMeta {
            id: stem.clone(),
            name,
            desc,
            kind: kind.to_string(),
            path: path.to_string_lossy().to_string(),
            rel_path,
            category,
            uses,
            last,
            saved,
            runs,
        });
    }
    out.sort_by(|a, b| b.last.cmp(&a.last));
    Ok(out)
}

/// 노트와 폴더는 같은 id 네임스페이스를 쓴다(`template_ref` 위키링크가 하나뿐이므로).
/// 그래서 어느 쪽을 만들든 두 모양 다 비어 있어야 한다.
fn claim_template_name(root: &Path, name: &str) -> Result<(String, PathBuf)> {
    ensure_layout(root)?;
    if name.trim().is_empty() {
        return Err(AppError::new("invalid", "템플릿 이름이 비어 있습니다"));
    }
    let safe = sanitize_name(name);
    let dir = root.join(TEMPLATES_DIR);
    if dir.join(format!("{}.md", safe)).exists() || dir.join(&safe).exists() {
        return Err(AppError::new(
            "already_exists",
            format!("같은 이름의 템플릿이 이미 있습니다: {}", safe),
        ));
    }
    Ok((safe, dir))
}

/// 템플릿 기본 카테고리를 쓰기 규칙으로 정규화한다. 무엇이든 만들기 **전에** 거절하려고 따로 둔다.
fn template_category(category: Option<&str>) -> Result<Option<String>> {
    Ok(category
        .map(|raw| crate::category::normalize(raw, crate::category::Mode::Write))
        .transpose()?
        .flatten())
}

/// 폴더 하나를 통째로 표준 패턴으로 등록한다. 원본은 Vault 밖일 수 있으므로 복사해 온다 —
/// 경로만 참조하면 원본이 옮겨지는 순간 템플릿이 깨지고 Obsidian 에서도 보이지 않는다.
///
/// 기본 카테고리는 **받은 값으로 늘 덮는다.** `None` 이면 원본에서 따라온 `category:` 를 지운다 —
/// 업무 폴더에서 만든 템플릿에 화면에서 고르지 않은, 보이지 않는 기본값이 남으면 안 된다.
pub fn create_template_from_folder(
    root: &Path,
    name: &str,
    desc: &str,
    source: &Path,
    category: Option<&str>,
) -> Result<PathBuf> {
    if !source.is_dir() {
        return Err(AppError::new("not_found", format!("폴더를 찾을 수 없습니다: {}", source.display())));
    }
    let category = template_category(category)?;
    let (safe, dir) = claim_template_name(root, name)?;
    let path = dir.join(&safe);
    crate::fsops::copy_recursive(source, &path)?;

    // 이름·설명은 폴더 안 `index.md` 의 frontmatter 에 산다. 원본이 이미 `index.md` 를
    // 갖고 있으면 본문은 그대로 두고 키만 얹는다 — 그 본문이 곧 새 업무의 골격이 된다.
    let index = path.join("index.md");
    let existing = fs::read_to_string(&index).unwrap_or_default();
    let mut doc = Doc::parse(&existing);
    doc.set("template", crate::frontmatter::quote_if_needed(&safe));
    doc.set("purpose", crate::frontmatter::quote_if_needed(desc));
    if doc.get_str("created").is_none() {
        doc.set("created", now_stamp());
    }
    crate::category::write(&mut doc, category.as_deref());
    fs::write(&index, doc.render())?;
    Ok(path)
}

pub fn create_template(
    root: &Path,
    name: &str,
    desc: &str,
    sections: &str,
    category: Option<&str>,
) -> Result<PathBuf> {
    let category = template_category(category)?;
    let (safe, dir) = claim_template_name(root, name)?;
    let path = dir.join(format!("{}.md", safe));
    let body: String = sections
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .map(|l| format!("## {}\n\n", l))
        .collect();
    let mut doc = Doc::parse("");
    doc.set("template", crate::frontmatter::quote_if_needed(&safe));
    doc.set("purpose", crate::frontmatter::quote_if_needed(desc));
    doc.set("created", now_stamp());
    // 미분류면 키를 만들지 않는다(업무와 같다).
    crate::category::write(&mut doc, category.as_deref());
    doc.set_body(body);
    fs::write(&path, doc.render())?;
    Ok(path)
}

/// 템플릿의 기본 카테고리를 지정(`Some`)하거나 해제(`None`)한다. 노트 템플릿은 그 노트, 폴더
/// 템플릿은 안의 `index.md` 에 쓴다 — 폴더에 `index.md` 가 없으면 frontmatter 만 있는 파일을
/// 만든다(없어도 템플릿으로 성립하므로 그 자리가 비어 있을 수 있다).
///
/// * `id` 는 `Templates/` 바로 아래 이름 하나다. 경로를 벗어나거나 숨김 항목을 가리키면 `invalid`.
/// * 찾지 못하면 `not_found`. 같은 이름의 폴더와 노트가 함께 있으면 폴더가 이긴다(`resolve_template`).
/// * 값은 업무와 같은 쓰기 규칙으로 정규화하고 늘 큰따옴표로 쓴다(`category::write`).
/// * 읽은 값이 이미 그 값이면 쓰지 않는다 — 손으로 쓴 주석 · 목록 모양이 남는다.
pub fn set_template_category(root: &Path, id: &str, category: Option<&str>) -> Result<()> {
    // `..` 하나 · `../x` 는 `.` 시작 · `/` 검사로 막힌다. `1..2단계` 처럼 이름 안의 점 둘은 템플릿 이름이다.
    let bad = id.trim().is_empty() || id.starts_with('.') || id.contains(['/', '\\', ':']);
    if bad {
        return Err(AppError::new("invalid", format!("잘못된 템플릿 이름입니다: {}", id)));
    }
    let (doc_path, folder) = match resolve_template(root, Some(id)) {
        Some(TemplateSource::Note(path)) => (path, false),
        Some(TemplateSource::Folder(dir)) => (dir.join("index.md"), true),
        None => {
            return Err(AppError::new("not_found", format!("템플릿을 찾을 수 없습니다: {}", id)))
        }
    };
    let value = template_category(category)?;
    let text = match fs::read_to_string(&doc_path) {
        Ok(text) => text,
        // 폴더 템플릿의 `index.md` 는 없을 수 있다 — 빈 노트로 보고 아래에서 만든다.
        Err(e) if folder && e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(e.into()),
    };
    let mut doc = Doc::parse(&text);
    if crate::category::read(&doc) == value {
        return Ok(());
    }
    crate::category::write(&mut doc, value.as_deref());
    crate::fsops::replace_text(&doc_path, &doc.render())
}

// ---------------------------------------------------------------------------
// Archive MOC — keeps the archive browsable from inside Obsidian too
// ---------------------------------------------------------------------------

/// 보관함 MOC(`_index/Archive.md`) — 보관한 업무의 Dataview 표와, 플러그인 없이도 읽히는 정적 표.
///
/// **같은 보관 목록이면 몇 번을 다시 써도 같은 바이트**다. 시각을 넣지 않고 줄을 업무 내용으로만
/// 정렬하며(훑은 순서는 `updated` 를 타서 흔들린다), 바뀐 경우에만 쓴다. 보관한 업무가 없고 파일도
/// 없으면 만들지 않는다 — 시작할 때 한 번 쓰므로, 이 규칙이 없으면 보관한 적 없는 Vault 에도 빈
/// MOC 가 생긴다. 사용자가 직접 여는 길(`force`)은 그래도 만든다 — 열 노트가 있어야 한다.
///
/// Dataview 쿼리는 프런트 `archiveDataview`(`src/lib/archiveGroups.ts`)와 글자 하나까지 같다.
/// * `Archive/` 로 옮긴 업무까지 보고, 폴더 깊이 regex 로 `reference/` 사본과 편입된 하위
///   노트를 뺀다.
/// * 나이로 보관하는 규칙은 `is_archived` 와 같다. `completed_at AND` 는 Dataview 가 null 을
///   모든 값보다 작게 보아 날짜 없는 완료 업무까지 보관으로 잡는 것을 막는다.
pub fn write_archive_moc(
    root: &Path,
    archived: &[TaskMeta],
    arch_days: i64,
    force: bool,
) -> Result<PathBuf> {
    let path = root.join(INDEX_DIR).join("Archive.md");
    if !force && archived.is_empty() && !path.exists() {
        return Ok(path);
    }
    let rule = if arch_days > 0 {
        format!(
            "(archived = true OR (archived = null AND status = \"completed\" AND completed_at AND completed_at <= date(today) - dur({arch_days} days)))"
        )
    } else {
        "archived = true".to_string()
    };

    let mut md = String::new();
    md.push_str("# 보관함\n\n");
    md.push_str("> ContextFlow가 자동으로 갱신합니다. 직접 수정한 내용은 다음 갱신 때 덮어써집니다.\n\n");
    md.push_str("```dataview\n");
    md.push_str("TABLE WITHOUT ID link(file.path, title) AS \"업무\", completed_at AS \"완료\", category AS \"카테고리\"\n");
    md.push_str("FROM \"Tasks\" OR \"Archive\"\n");
    md.push_str(&format!(
        "WHERE file.name = \"index\" AND regexmatch(\"^(Tasks/[^/]+|Archive/[^/]+/[^/]+)$\", file.folder) AND {rule}\n"
    ));
    md.push_str("SORT completed_at DESC\n```\n\n");

    let mut rows: Vec<&TaskMeta> = archived.iter().collect();
    // 완료일 내림차순(없으면 끝), 그다음 제목, 그다음 폴더.
    rows.sort_by(|a, b| {
        b.completed_at
            .cmp(&a.completed_at)
            .then(a.title.to_lowercase().cmp(&b.title.to_lowercase()))
            .then(a.rel_folder.cmp(&b.rel_folder))
    });
    md.push_str(&format!("## 목록 ({})\n\n", rows.len()));
    md.push_str("| 업무 | 완료 | 카테고리 | 회차 | 태그 |\n| --- | --- | --- | --- | --- |\n");
    // 표 칸의 `|` 는 칸을 끊는다.
    let cell = |s: &str| s.replace('|', "\\|");
    for t in rows {
        // `[YYYY-MM]` 폴더는 위키링크를 끊으므로 인코딩한 마크다운 링크로 간다(소스 페이지 꼬리말과 같다).
        let link = format!(
            "[{}]({})",
            t.title.replace(['[', ']'], " "),
            crate::fsops::encode_link(&format!("../{}index.md", t.rel_folder))
        );
        let category = t.category.as_deref().map(|c| c.replace('/', " › "));
        let tags = t.tags.iter().map(|x| format!("#{x}")).collect::<Vec<_>>().join(" ");
        md.push_str(&format!(
            "| {} | {} | {} | ×{} | {} |\n",
            cell(&link),
            cell(t.completed_at.as_deref().unwrap_or("—")),
            cell(category.as_deref().unwrap_or("—")),
            t.runs,
            cell(&tags)
        ));
    }
    crate::fsops::write_if_changed(&path, &md)?;
    Ok(path)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub folder: String,
    pub snippet: String,
}

/// Full-text search across every text file inside each task folder. Powers the
/// archive screen's [본문 전문] scope, which the title/tag filter cannot reach.
pub fn search_full_text(tasks: &[TaskMeta], query: &str) -> Vec<SearchHit> {
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::new();
    for t in tasks {
        let mut snippet = String::new();
        'files: for entry in walkdir::WalkDir::new(&t.folder)
            .max_depth(4)
            .into_iter()
            .flatten()
        {
            if !entry.file_type().is_file() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') || !crate::fsops::is_text(&name) {
                continue;
            }
            // Skip anything large enough that scanning it would stall the UI.
            if entry.metadata().map(|m| m.len() > 2_000_000).unwrap_or(false) {
                continue;
            }
            let Ok(text) = fs::read_to_string(entry.path()) else { continue };
            for line in text.lines() {
                if line.to_lowercase().contains(&q) {
                    snippet = line.trim().chars().take(96).collect();
                    break 'files;
                }
            }
        }
        if !snippet.is_empty() {
            out.push(SearchHit { folder: t.folder.clone(), snippet });
        }
    }
    out
}

/// 첫 실행 견본 업무의 제목 · 견본 템플릿 이름. 백업 복원(`backup.rs`)이 손대지 않은 견본을 알아보는 데도 쓴다.
pub const SAMPLE_TITLE: &str = "ContextFlow 시작하기";
pub const SAMPLE_TEMPLATE: &str = "업무 표준절차";

/// Seeds one sample task so a brand-new vault does not open on an empty screen.
pub fn seed_sample(root: &Path) -> Result<()> {
    ensure_layout(root)?;

    let tpl = root.join(TEMPLATES_DIR).join(format!("{SAMPLE_TEMPLATE}.md"));
    if !tpl.exists() {
        create_template(
            root,
            SAMPLE_TEMPLATE,
            "반복 업무의 기본 골격",
            "배경\n체크리스트\n실행 이력 (Run Log)",
            None,
        )?;
    }

    if fs::read_dir(root.join(TASKS_DIR))?.next().is_none() {
        create_task(
            root,
            NewTask {
                title: SAMPLE_TITLE,
                summary: "왼쪽에서 업무를 고르면 그 업무 전용 작업공간이 열립니다. 오른쪽 탐색기에서 파일을 만들고 더블클릭해 편집해 보세요.",
                tags: &["시작".to_string()],
                template: Some(SAMPLE_TEMPLATE),
                category: None,
            },
        )?;
    }
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::category::set_category;

    #[test]
    fn sanitizes_windows_forbidden_characters() {
        assert_eq!(sanitize_name("API: 연동/버그*수정?"), "API- 연동-버그-수정-");
        assert_eq!(sanitize_name("   "), "제목 없음");
        assert_eq!(sanitize_name("정상 제목"), "정상 제목");
    }

    /// `assign_orders` 의 결과를 실제 저장될 값으로 펼친다(`None` = 그대로 둠).
    fn settled(current: &[Option<i64>]) -> Vec<i64> {
        let next = assign_orders(current);
        current
            .iter()
            .zip(&next)
            .map(|(cur, new)| new.or(*cur).expect("모든 자리에 값이 정해져야 한다"))
            .collect()
    }

    fn is_ascending(v: &[i64]) -> bool {
        v.windows(2).all(|w| w[0] < w[1])
    }

    #[test]
    fn first_reorder_freezes_the_order_that_was_on_screen() {
        // 아직 아무 값도 없는 Vault. 하나만 값을 받으면 그것만 맨 위로 튄다 —
        // 보이던 순서 전체가 굳어야 한다.
        let out = assign_orders(&[None, None, None]);
        assert_eq!(out, vec![Some(1024), Some(2048), Some(3072)]);
    }

    #[test]
    fn moving_one_row_to_the_top_rewrites_only_that_row() {
        // [A,B,C,D,E] 를 [E,A,B,C,D] 로. 왼쪽부터 욕심껏 고르면 네 개를 다시 쓰게 된다.
        let current = [Some(5120), Some(1024), Some(2048), Some(3072), Some(4096)];
        let next = assign_orders(&current);
        assert_eq!(next.iter().filter(|v| v.is_some()).count(), 1, "파일 하나만 바뀌어야 한다");
        assert!(next[0].is_some(), "끌어온 행만 새 값을 받는다");
        assert!(is_ascending(&settled(&current)));
    }

    #[test]
    fn moving_one_row_into_the_middle_rewrites_only_that_row() {
        // 맨 위 업무를 셋째 자리로 내렸다.
        let current = [Some(2048), Some(3072), Some(1024), Some(4096)];
        let next = assign_orders(&current);
        assert_eq!(next.iter().filter(|v| v.is_some()).count(), 1);
        assert!(next[2].is_some());
        assert!(is_ascending(&settled(&current)));
    }

    #[test]
    fn a_row_moved_to_the_end_lands_after_everything() {
        let current = [Some(2048), Some(3072), Some(1024)];
        let out = settled(&current);
        assert!(is_ascending(&out));
        assert_eq!(out[2], 3072 + ORDER_STEP);
    }

    #[test]
    fn renumbers_when_no_integer_room_is_left_between_neighbours() {
        // 이웃이 붙어 있어 사이에 넣을 정수가 없다.
        let current = [Some(10), Some(12), Some(11)];
        let out = settled(&current);
        assert!(is_ascending(&out), "재번호 뒤에도 요청한 순서 그대로여야 한다: {out:?}");
    }

    #[test]
    fn a_vault_with_only_some_orders_still_ends_up_ascending() {
        let current = [None, Some(2048), None, Some(4096), None];
        let out = settled(&current);
        assert!(is_ascending(&out), "{out:?}");
    }

    #[test]
    fn assigning_an_already_correct_order_writes_nothing() {
        let current = [Some(1024), Some(2048), Some(3072)];
        assert!(assign_orders(&current).iter().all(|v| v.is_none()));
    }

    #[test]
    fn reorder_persists_the_requested_sequence_without_touching_updated() {
        let v = TempVault::new("reorder");
        let a = make(v.path(), "가");
        let b = make(v.path(), "나");
        let c = make(v.path(), "다");

        let reordered =
            reorder_tasks(v.path(), &[c.folder.clone(), a.folder.clone(), b.folder.clone()])
                .unwrap();
        let titles: Vec<&str> = reordered.iter().map(|t| t.title.as_str()).collect();
        assert_eq!(titles, vec!["다", "가", "나"]);

        // 순서를 바꾼 것은 업무를 작업한 것이 아니다 — "마지막 작업 시각" 은 그대로다.
        for (before, after) in [(&a, "가"), (&b, "나"), (&c, "다")] {
            let now = reordered.iter().find(|t| t.title == after).unwrap();
            assert_eq!(now.updated, before.updated, "{after} 의 updated 가 바뀌었다");
        }

        // 다시 읽어도 그 순서다.
        let titles: Vec<String> =
            scan(v.path()).unwrap().into_iter().map(|t| t.title).collect();
        assert_eq!(titles, vec!["다", "가", "나"]);
    }

    #[test]
    fn a_new_task_goes_to_the_top_of_an_ordered_vault() {
        let v = TempVault::new("newtop");
        let a = make(v.path(), "가");
        let b = make(v.path(), "나");
        reorder_tasks(v.path(), &[a.folder.clone(), b.folder.clone()]).unwrap();

        let fresh = make(v.path(), "새 업무");
        assert!(fresh.order.is_some());
        let titles: Vec<String> = scan(v.path()).unwrap().into_iter().map(|t| t.title).collect();
        assert_eq!(titles, vec!["새 업무", "가", "나"]);
    }

    /// `now_stamp` 은 분 단위라 한 테스트 안에서 만든 업무들은 `updated` 가 모두 같다.
    /// 정렬을 보려면 값을 직접 벌려 놓아야 한다.
    pub(crate) fn set_updated(folder: &str, stamp: &str) {
        let index = Path::new(folder).join("index.md");
        let mut doc = Doc::parse(&fs::read_to_string(&index).unwrap());
        doc.set("updated", stamp);
        fs::write(&index, doc.render()).unwrap();
    }

    /// frontmatter 의 키 하나를 그대로 적는다. 업무 id 는 초 단위라 한 테스트에서 만든 업무끼리
    /// 겹치고, `created` · `completed_at` 도 분 · 날 단위라 순서를 보려면 직접 벌려야 한다.
    pub(crate) fn set_field(folder: &str, key: &str, val: &str) {
        let index = Path::new(folder).join("index.md");
        let mut doc = Doc::parse(&fs::read_to_string(&index).unwrap());
        doc.set(key, val);
        fs::write(&index, doc.render()).unwrap();
    }

    #[test]
    fn an_untouched_vault_keeps_the_recently_updated_ordering() {
        let v = TempVault::new("nosort");
        let a = make(v.path(), "가");
        let b = make(v.path(), "나");
        // 한 번도 끌지 않았으면 order 키 자체가 없다 — 정렬 규칙도 예전 그대로다.
        assert!(scan(v.path()).unwrap().iter().all(|t| t.order.is_none()));

        set_updated(&a.folder, "2026-08-14 10:00");
        set_updated(&b.folder, "2026-08-14 09:00");
        assert_eq!(scan(v.path()).unwrap()[0].title, "가", "가장 최근에 손댄 업무가 위로");

        set_updated(&b.folder, "2026-08-14 11:00");
        assert_eq!(scan(v.path()).unwrap()[0].title, "나");
    }

    #[test]
    fn a_manual_order_outranks_the_updated_stamp() {
        let v = TempVault::new("orderwins");
        let a = make(v.path(), "가");
        let b = make(v.path(), "나");
        reorder_tasks(v.path(), &[b.folder.clone(), a.folder.clone()]).unwrap();

        // 가를 방금 손댄 것으로 만들어도 사용자가 정한 자리는 그대로다.
        set_updated(&a.folder, "2026-08-14 23:59");
        assert_eq!(scan(v.path()).unwrap()[0].title, "나");
    }

    #[test]
    fn clearing_the_order_returns_to_recently_updated() {
        let v = TempVault::new("clearorder");
        let a = make(v.path(), "가");
        let b = make(v.path(), "나");
        reorder_tasks(v.path(), &[b.folder.clone(), a.folder.clone()]).unwrap();
        assert_eq!(scan(v.path()).unwrap()[0].title, "나");

        let cleared = clear_task_order(v.path()).unwrap();
        assert!(cleared.iter().all(|t| t.order.is_none()));
        let body = fs::read_to_string(Path::new(&a.folder).join("index.md")).unwrap();
        assert!(!body.contains("order:"), "키가 노트에 남으면 안 된다");
    }

    #[test]
    fn highlight_toggles_one_key_without_touching_updated() {
        let v = TempVault::new("highlight");
        let a = make(v.path(), "가");
        assert!(!a.highlight);
        let index = Path::new(&a.folder).join("index.md");
        let before = fs::read_to_string(&index).unwrap();
        assert!(!before.contains("highlight:"), "새 업무에는 키가 없다");

        let on = set_highlight(v.path(), Path::new(&a.folder), true).unwrap();
        assert!(on.highlight);
        // 표시를 바꾼 것은 작업한 것이 아니다 — "마지막 작업 시각" 은 그대로다.
        assert_eq!(on.updated, a.updated);
        assert!(fs::read_to_string(&index).unwrap().contains("highlight: true"));
        assert!(scan(v.path()).unwrap()[0].highlight, "다시 읽어도 켜져 있다");

        // 끄면 `false` 를 남기지 않고 키를 지운다 — 노트가 켜기 전과 바이트 단위로 같다.
        let off = set_highlight(v.path(), Path::new(&a.folder), false).unwrap();
        assert!(!off.highlight);
        assert_eq!(fs::read_to_string(&index).unwrap(), before);
    }

    #[test]
    fn only_a_task_in_progress_can_be_highlighted() {
        let v = TempVault::new("highlight-held");
        let a = make(v.path(), "가");
        set_status(v.path(), Path::new(&a.folder), "on-hold").unwrap();
        let err = set_highlight(v.path(), Path::new(&a.folder), true).unwrap_err();
        assert!(err.to_string().contains("진행 중인 업무만"), "{err}");
        // 끄기는 상태와 상관없이 받는다.
        assert!(!set_highlight(v.path(), Path::new(&a.folder), false).unwrap().highlight);

        // 옛 vault 의 `reopened` 는 진행 중이다.
        set_field(&a.folder, "status", "reopened");
        assert!(set_highlight(v.path(), Path::new(&a.folder), true).unwrap().highlight);
    }

    #[test]
    fn holding_keeps_the_highlight_but_completing_or_archiving_drops_it() {
        let v = TempVault::new("highlight-life");
        let a = make(v.path(), "가");
        let b = make(v.path(), "나");
        set_highlight(v.path(), Path::new(&a.folder), true).unwrap();
        set_highlight(v.path(), Path::new(&b.folder), true).unwrap();

        // 보류는 잠시 멈춘 것이다 — 키는 남고(화면이 칠하지 않을 뿐) 다시 진행하면 그대로다.
        let held = set_status(v.path(), Path::new(&a.folder), "on-hold").unwrap();
        assert!(held.highlight);
        assert!(set_status(v.path(), Path::new(&a.folder), "in-progress").unwrap().highlight);

        // 완료하면 지운다.
        let done = set_status(v.path(), Path::new(&a.folder), "completed").unwrap();
        assert!(!done.highlight);
        let body = fs::read_to_string(Path::new(&a.folder).join("index.md")).unwrap();
        assert!(!body.contains("highlight:"), "{body}");

        // 완료 없이 보관해도 지운다 — 재개했을 때 옛 강조가 되살아나지 않는다.
        let kept = set_archived(v.path(), Path::new(&b.folder), true, "tag", false).unwrap();
        assert!(!kept.highlight);
        let back = set_archived(v.path(), Path::new(&b.folder), false, "tag", true).unwrap();
        assert!(!back.highlight);
    }

    #[test]
    fn counts_only_the_run_log_section() {
        let body = "## 실행 이력 (Run Log)\n- a · 1\n- b · 2\n\n## 다른 섹션\n- c · 3\n";
        assert_eq!(count_run_log(body), 2);
        assert_eq!(count_run_log("## 개요\n내용"), 0);
    }

    #[test]
    fn parses_run_log_into_date_and_text() {
        let body = "## 실행 이력 (Run Log)\n- 2026-08-03 15:30 · capabilities 초안 작성\n";
        let runs = parse_run_log(body);
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].date, "2026-08-03 15:30");
        assert_eq!(runs[0].text, "capabilities 초안 작성");
    }

    #[test]
    fn tagline_skips_headings_and_bullets() {
        assert_eq!(derive_tagline("## 개요\n- [ ] 할 일 항목\n"), "할 일 항목");
        assert_eq!(derive_tagline("## 개요\n실제 설명 문장\n"), "실제 설명 문장");
        assert_eq!(derive_tagline("## 개요\n"), "");
    }

    // -- on-disk lifecycle ---------------------------------------------------

    pub(crate) struct TempVault(PathBuf);

    impl TempVault {
        pub(crate) fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "contextflow-test-{}-{}",
                tag,
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            fs::create_dir_all(&dir).unwrap();
            ensure_layout(&dir).unwrap();
            TempVault(dir)
        }
        pub(crate) fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempVault {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn make(root: &Path, title: &str) -> TaskMeta {
        create_task(
            root,
            NewTask {
                title,
                summary: "테스트 개요",
                tags: &["test".into()],
                template: None,
                category: None,
            },
        )
        .unwrap()
    }

    #[test]
    fn creates_a_task_folder_matching_the_spec_layout() {
        let v = TempVault::new("create");
        let t = make(v.path(), "Tauri 2.0 마이그레이션");

        let folder = Path::new(&t.folder);
        assert!(folder.join("index.md").is_file());
        // 만들어지는 것은 index.md 하나뿐이다 — 빈 notes.md 도, 빈 attachments/ 도
        // 미리 파 두지 않는다(템플릿이 담고 있을 때만 생긴다).
        assert!(!folder.join("notes.md").exists());
        assert!(!folder.join("attachments").exists());
        assert_eq!(fs::read_dir(folder).unwrap().count(), 1);
        assert!(t.rel_folder.starts_with("Tasks/["));
        assert!(t.rel_folder.ends_with("Tauri 2.0 마이그레이션/"));

        assert_eq!(t.status, "in-progress");
        assert_eq!(t.tags, vec!["test"]);
        assert_eq!(t.runs, 1);

        // 기본 골격은 개요 한 섹션뿐이다 — 체크리스트도 Run Log 도 미리 만들지 않는다.
        let body = fs::read_to_string(folder.join("index.md")).unwrap();
        assert!(body.contains("## 개요\n테스트 개요"));
        assert!(!body.contains("## 체크리스트"));
        assert!(!body.contains("## 실행 이력 (Run Log)"));
    }

    #[test]
    fn an_empty_summary_stays_empty_rather_than_becoming_a_placeholder() {
        let v = TempVault::new("emptysummary");
        let t = create_task(
            v.path(),
            NewTask {
                title: "개요 없음",
                summary: "  ",
                tags: &[],
                template: None,
                category: None,
            },
        )
        .unwrap();

        let body = fs::read_to_string(Path::new(&t.folder).join("index.md")).unwrap();
        assert!(body.contains("## 개요"));
        assert!(!body.contains("개요를 입력하세요"));
        // 한 줄 설명은 개요 첫 줄에서 뽑는다. 비었으면 비어 있어야 한다.
        assert_eq!(t.tagline, "");
    }

    #[test]
    fn the_first_run_log_entry_advances_the_count_even_without_a_section() {
        let v = TempVault::new("runbump");
        let t = make(v.path(), "회차 세기");
        assert_eq!(t.runs, 1);
        // 기본 골격에는 Run Log 섹션이 없다. 줄 수만 세면 여기서 1 에 머무른다.
        let after = append_run(v.path(), Path::new(&t.folder), "두 번째 회차").unwrap();
        assert_eq!(after.runs, 2);

        let again = append_run(v.path(), Path::new(&t.folder), "세 번째 회차").unwrap();
        assert_eq!(again.runs, 3);
    }

    #[test]
    fn a_second_task_with_the_same_title_never_overwrites_the_first() {
        let v = TempVault::new("dup");
        let a = make(v.path(), "같은 제목");
        let b = make(v.path(), "같은 제목");
        assert_ne!(a.folder, b.folder);
        assert!(b.folder.ends_with("(2)"));
        assert_eq!(scan(v.path()).unwrap().len(), 2);
    }

    #[test]
    fn scan_reads_back_everything_create_wrote() {
        let v = TempVault::new("scan");
        make(v.path(), "첫 업무");
        make(v.path(), "둘째 업무");
        let tasks = scan(v.path()).unwrap();
        assert_eq!(tasks.len(), 2);
        let titles: Vec<&str> = tasks.iter().map(|t| t.title.as_str()).collect();
        assert!(titles.contains(&"첫 업무"));
        assert!(titles.contains(&"둘째 업무"));
    }

    #[test]
    fn completing_stamps_a_date_and_reopening_clears_it() {
        let v = TempVault::new("status");
        let t = make(v.path(), "상태 전환");
        let folder = PathBuf::from(&t.folder);

        let done = set_status(v.path(), &folder, "completed").unwrap();
        assert_eq!(done.status, "completed");
        assert_eq!(done.completed_at.as_deref(), Some(today().as_str()));

        let back = set_status(v.path(), &folder, "in-progress").unwrap();
        assert_eq!(back.status, "in-progress");
        assert_eq!(back.completed_at, None);
    }

    #[test]
    fn run_log_entries_accumulate_newest_first_and_bump_the_count() {
        let v = TempVault::new("runlog");
        let t = make(v.path(), "회차 누적");
        let folder = PathBuf::from(&t.folder);

        append_run(v.path(), &folder, "첫 회차").unwrap();
        let after = append_run(v.path(), &folder, "둘째 회차").unwrap();
        assert_eq!(after.runs, 3); // creation + two appends

        // 기본 골격에는 Run Log 가 없으므로 생성 시점의 줄도 없다. 회차 수는 frontmatter 가
        // 이어 세고, 섹션은 첫 기록 때 생긴다.
        let body = fs::read_to_string(folder.join("index.md")).unwrap();
        assert!(!body.contains("· 업무 생성"));
        let second = body.find("둘째 회차").unwrap();
        let first = body.find("첫 회차").unwrap();
        assert!(second < first, "newest entry must be on top");
    }

    #[test]
    fn tag_mode_archiving_leaves_the_files_exactly_where_obsidian_expects_them() {
        let v = TempVault::new("archtag");
        let t = make(v.path(), "보관 대상");
        let folder = PathBuf::from(&t.folder);
        set_status(v.path(), &folder, "completed").unwrap();

        let archived = set_archived(v.path(), &folder, true, "tag", false).unwrap();
        assert_eq!(archived.archived, Some(true));
        assert_eq!(archived.archived_at.as_deref(), Some(today().as_str()));
        // The whole point of tag mode: nothing moves.
        assert_eq!(archived.folder, t.folder);
        assert!(folder.join("index.md").is_file());
    }

    #[test]
    fn restoring_adds_a_run_log_entry_instead_of_creating_a_new_note() {
        let v = TempVault::new("restore");
        let t = make(v.path(), "재개 대상");
        let folder = PathBuf::from(&t.folder);
        set_status(v.path(), &folder, "completed").unwrap();
        set_archived(v.path(), &folder, true, "tag", false).unwrap();

        let before = scan(v.path()).unwrap().len();
        let resumed = set_archived(v.path(), &folder, false, "tag", true).unwrap();

        assert_eq!(scan(v.path()).unwrap().len(), before, "no new task node");
        // 재개는 별도 상태를 만들지 않는다 — 그냥 다시 진행 중이다.
        assert_eq!(resumed.status, "in-progress");
        assert_eq!(resumed.archived, Some(false));
        assert_eq!(resumed.completed_at, None);
        assert!(resumed.runs > t.runs);
        // 재개했다는 사실은 Run Log 가 들고 있다.
        let body = fs::read_to_string(folder.join("index.md")).unwrap();
        assert!(body.contains("보관함에서 재개"));
    }

    #[test]
    fn move_mode_archiving_relocates_under_archive_year() {
        let v = TempVault::new("archmove");
        let t = make(v.path(), "이동 대상");
        let folder = PathBuf::from(&t.folder);
        set_status(v.path(), &folder, "completed").unwrap();

        let moved = set_archived(v.path(), &folder, true, "move", false).unwrap();
        assert!(!folder.exists(), "original folder should be gone");
        assert!(moved.rel_folder.starts_with("Archive/"));
        assert!(Path::new(&moved.folder).join("index.md").is_file());
        // Archived tasks must still be discoverable by a scan.
        assert_eq!(scan(v.path()).unwrap().len(), 1);
    }

    /// 카테고리 일괄 변경은 다 쓴 뒤의 목록을 `scan_best_effort` 로 읽는다. 막힌 폴더가 없으면
    /// `scan` 과 같아야 한다 — 보관 이동 폴더 · 순서 · 깨진 노트 건너뛰기까지.
    #[test]
    fn best_effort_scan_matches_scan_when_nothing_is_blocked() {
        let v = TempVault::new("scan-best-effort");
        make(v.path(), "진행");
        let archived = make(v.path(), "보관");
        set_status(v.path(), Path::new(&archived.folder), "completed").unwrap();
        set_archived(v.path(), Path::new(&archived.folder), true, "move", false).unwrap();
        let broken = v.path().join(TASKS_DIR).join("깨진 노트");
        fs::create_dir_all(&broken).unwrap();
        fs::write(broken.join("index.md"), [0xff, 0xfe]).unwrap();
        fs::write(v.path().join(TASKS_DIR).join("낱 파일.md"), "x").unwrap();

        let strict: Vec<String> = scan(v.path()).unwrap().into_iter().map(|t| t.folder).collect();
        let lenient: Vec<String> =
            scan_best_effort(v.path()).into_iter().map(|t| t.folder).collect();
        assert_eq!(strict.len(), 2);
        assert_eq!(lenient, strict);
    }

    #[test]
    fn renaming_moves_the_folder_and_keeps_the_month_prefix() {
        let v = TempVault::new("rename");
        let t = make(v.path(), "옛 이름");
        let old = PathBuf::from(&t.folder);
        let prefix = old.file_name().unwrap().to_string_lossy()[..10].to_string();

        let renamed = rename_task(v.path(), &old, "새 이름").unwrap();

        assert!(!old.exists(), "old folder should be gone");
        assert_eq!(renamed.title, "새 이름");
        assert!(renamed.rel_folder.ends_with(&format!("{}새 이름/", prefix)));
        assert!(Path::new(&renamed.folder).join("index.md").is_file());
        // frontmatter 와 폴더가 함께 움직였는지 스캔으로 되읽어 확인한다.
        let tasks = scan(v.path()).unwrap();
        assert_eq!(tasks.len(), 1);
        assert_eq!(tasks[0].title, "새 이름");
    }

    #[test]
    fn renaming_onto_an_existing_name_never_overwrites_it() {
        let v = TempVault::new("renamedup");
        let a = make(v.path(), "첫 업무");
        let b = make(v.path(), "둘째 업무");

        let renamed = rename_task(v.path(), Path::new(&b.folder), "첫 업무").unwrap();

        assert!(renamed.folder.ends_with("(2)"));
        assert!(Path::new(&a.folder).exists(), "the original keeps its folder");
        assert_eq!(scan(v.path()).unwrap().len(), 2);
    }

    #[test]
    fn renaming_to_a_blank_title_is_refused() {
        let v = TempVault::new("renameblank");
        let t = make(v.path(), "그대로");
        let err = rename_task(v.path(), Path::new(&t.folder), "  ").unwrap_err();
        assert_eq!(err.kind, "invalid");
        assert!(Path::new(&t.folder).exists());
    }

    #[test]
    fn a_note_template_supplies_the_body_of_the_task_it_creates() {
        let v = TempVault::new("tplnote");
        create_template(v.path(), "릴리스 절차", "배포용", "배경\n검증 항목", None).unwrap();

        let t = create_task(
            v.path(),
            NewTask {
                title: "v1.0 릴리스",
                summary: "첫 배포",
                tags: &[],
                template: Some("릴리스 절차"),
                category: None,
            },
        )
        .unwrap();

        let body = fs::read_to_string(Path::new(&t.folder).join("index.md")).unwrap();
        assert!(body.contains("## 배경"), "template sections reach the task");
        assert!(body.contains("## 검증 항목"));
        // 템플릿에 개요 섹션이 없어도 개요와 Run Log 는 항상 들어간다.
        assert!(body.contains("## 개요\n첫 배포"));
        assert_eq!(t.runs, 1);
        assert!(body.contains("· 업무 생성"));
    }

    #[test]
    fn a_folder_template_is_scanned_and_its_files_are_copied_into_the_task() {
        let v = TempVault::new("tplfolder");
        let src = v.path().join("원본 폴더");
        fs::create_dir_all(src.join("자료")).unwrap();
        fs::write(src.join("index.md"), "---\n---\n## 개요\n\n## 표준 절차\n- [ ] 준비\n").unwrap();
        fs::write(src.join("notes.md"), "템플릿 메모").unwrap();
        fs::write(src.join("자료/체크리스트.md"), "항목").unwrap();

        create_template_from_folder(
            v.path(),
            "표준 패키지",
            "반복 업무용",
            &src,
            Some("운영/점검"),
        )
        .unwrap();

        let tpls = scan_templates(v.path(), &[]).unwrap();
        let tpl = tpls.iter().find(|t| t.id == "표준 패키지").unwrap();
        assert_eq!(tpl.kind, "folder");
        assert_eq!(tpl.desc, "반복 업무용");
        assert_eq!(tpl.rel_path, "Templates/표준 패키지/");
        assert_eq!(tpl.category.as_deref(), Some("운영/점검"));

        let t = create_task(
            v.path(),
            NewTask {
                title: "8월 정기 점검",
                summary: "이번 회차",
                tags: &[],
                template: Some("표준 패키지"),
                category: None,
            },
        )
        .unwrap();
        let folder = PathBuf::from(&t.folder);

        // 파일은 실제로 복사된다 — notes.md 는 이제 템플릿이 준 것만 생긴다.
        assert_eq!(fs::read_to_string(folder.join("notes.md")).unwrap(), "템플릿 메모");
        assert_eq!(fs::read_to_string(folder.join("자료/체크리스트.md")).unwrap(), "항목");

        // 템플릿의 index.md 는 복사되지 않고 *본문 골격*으로만 쓰인다 — frontmatter 는
        // 이 업무의 것이어야 한다.
        let body = fs::read_to_string(folder.join("index.md")).unwrap();
        assert!(body.contains("## 표준 절차"));
        assert!(body.contains("## 개요\n이번 회차"));
        // 템플릿 본문에는 Run Log 앵커를 반드시 붙인다 — 기본 골격과 다른 점이다.
        // 이게 없으면 `count_run_log` 와 `append_run` 이 회차를 놓친다.
        assert!(body.contains("## 실행 이력 (Run Log)"));
        assert!(body.contains("· 업무 생성"));
        assert!(body.contains("template_ref"));
        assert!(!body.contains("template: 표준 패키지"), "template frontmatter must not leak");
        assert!(body.contains("· 업무 생성"));
        // 템플릿 기본 카테고리는 프런트가 새 업무 창에 미리 채우는 값일 뿐이다. 업무를
        // `category: None` 으로 만들면 템플릿에 값이 있어도 미분류다.
        assert_eq!(t.category, None);
        assert!(!body.contains("category"), "{body}");
    }

    #[test]
    fn a_template_name_cannot_be_claimed_twice_across_both_shapes() {
        let v = TempVault::new("tplclash");
        let src = v.path().join("src");
        fs::create_dir_all(&src).unwrap();
        create_template_from_folder(v.path(), "중복", "", &src, None).unwrap();

        let err = create_template(v.path(), "중복", "", "배경", None).unwrap_err();
        assert_eq!(err.kind, "already_exists");
    }

    #[test]
    fn merging_folds_run_logs_into_the_primary_and_archives_the_rest() {
        let v = TempVault::new("merge");
        let primary = make(v.path(), "릴리스 노트 v0.3");
        let dup = make(v.path(), "릴리스 노트 v0.2");
        append_run(v.path(), Path::new(&dup.folder), "v0.2 공지 발송").unwrap();

        let merged = merge_tasks(
            v.path(),
            Path::new(&primary.folder),
            &[PathBuf::from(&primary.folder), PathBuf::from(&dup.folder)],
            "tag",
        )
        .unwrap();

        let body = fs::read_to_string(Path::new(&merged.folder).join("index.md")).unwrap();
        assert!(body.contains("v0.2 공지 발송"), "source run log moved into the primary");
        assert!(body.contains("merged_from: 1"));

        // The source is archived, not deleted — no data loss.
        assert!(Path::new(&dup.folder).join("index.md").is_file());
        let src = read_task(v.path(), &Path::new(&dup.folder).join("index.md")).unwrap();
        assert_eq!(src.archived, Some(true));
    }

    #[test]
    fn template_stats_come_from_the_tasks_that_reference_them() {
        let v = TempVault::new("tpl");
        create_template(v.path(), "표준절차", "반복 업무", "배경\n체크리스트", None).unwrap();
        let t = create_task(
            v.path(),
            NewTask {
                title: "템플릿 사용 업무",
                summary: "요약",
                tags: &[],
                template: Some("표준절차"),
                category: None,
            },
        )
        .unwrap();
        append_run(v.path(), Path::new(&t.folder), "2회차 수행").unwrap();

        let tasks = scan(v.path()).unwrap();
        let templates = scan_templates(v.path(), &tasks).unwrap();
        assert_eq!(templates.len(), 1);
        let tp = &templates[0];
        assert_eq!(tp.name, "표준절차");
        assert_eq!(tp.uses, 2, "creation + one appended run");
        // Two runs across one node = one note that was never created.
        assert_eq!(tp.saved, 1);
        assert!(tp.runs.iter().any(|r| r.text.contains("2회차 수행")));
    }

    /// 이 Vault 의 보관 업무로 MOC 를 쓴다 — 커맨드(`write_archive_moc`)와 같은 길.
    fn moc(root: &Path, arch_days: i64) -> (PathBuf, String) {
        let archived: Vec<TaskMeta> =
            scan(root).unwrap().into_iter().filter(|t| is_archived(t, arch_days)).collect();
        let path = write_archive_moc(root, &archived, arch_days, false).unwrap();
        let md = fs::read_to_string(&path).unwrap_or_default();
        (path, md)
    }

    fn archive(root: &Path, t: &TaskMeta, mode: &str, done: &str) -> TaskMeta {
        set_status(root, Path::new(&t.folder), "completed").unwrap();
        set_field(&t.folder, "completed_at", done);
        set_archived(root, Path::new(&t.folder), true, mode, false).unwrap()
    }

    #[test]
    fn archive_moc_lists_archived_tasks_with_a_dataview_block() {
        let v = TempVault::new("moc");
        let tagged = make_in(v.path(), "보관된 업무", "프로젝트/CF");
        let moved = make_in(v.path(), "옮겨 보관", "");
        let piped = make_in(v.path(), "파이프", "운영");
        make_in(v.path(), "진행 중", "운영");
        archive(v.path(), &tagged, "tag", "2026-09-01");
        let moved = archive(v.path(), &moved, "move", "2026-09-20");
        set_field(&piped.folder, "title", "\"a | b [c]\"");
        set_field(&piped.folder, "tags", "[x|y]");
        archive(v.path(), &piped, "tag", "2026-08-01");
        // 같은 보관 업무의 `reference/` 사본은 scan 밖이다.
        let copy = Path::new(&tagged.folder).join("reference/사본");
        fs::create_dir_all(&copy).unwrap();
        fs::write(copy.join("index.md"), "---\ntitle: 사본\narchived: true\n---\n").unwrap();

        let (path, md) = moc(v.path(), 30);
        assert!(path.ends_with("_index/Archive.md"));
        assert!(md.contains(
            "```dataview\nTABLE WITHOUT ID link(file.path, title) AS \"업무\", completed_at AS \"완료\", category AS \"카테고리\"\nFROM \"Tasks\" OR \"Archive\"\nWHERE file.name = \"index\" AND regexmatch(\"^(Tasks/[^/]+|Archive/[^/]+/[^/]+)$\", file.folder) AND (archived = true OR (archived = null AND status = \"completed\" AND completed_at AND completed_at <= date(today) - dur(30 days)))\nSORT completed_at DESC\n```\n"
        ), "{md}");
        assert!(!md.contains("최종 갱신"), "{md}");

        let table = &md[md.find("## 목록").unwrap()..];
        let rows: Vec<&str> = table.lines().filter(|l| l.starts_with("| [")).collect();
        assert!(table.starts_with("## 목록 (3)\n\n| 업무 | 완료 | 카테고리 | 회차 | 태그 |\n"), "{table}");
        // 완료일 내림차순. 이동 모드 업무도 들고, 링크는 인코딩한 상대 경로다.
        let moved_link = format!("../{}index.md", moved.rel_folder)
            .replace(' ', "%20")
            .replace('[', "%5B")
            .replace(']', "%5D");
        assert!(moved.rel_folder.starts_with("Archive/2026/"));
        assert_eq!(rows[0], format!("| [옮겨 보관]({moved_link}) | 2026-09-20 | — | ×1 | #test |"));
        assert!(rows[1].starts_with("| [보관된 업무](../Tasks/%5B"), "{}", rows[1]);
        assert!(rows[1].ends_with(" | 2026-09-01 | 프로젝트 › CF | ×1 | #test |"), "{}", rows[1]);
        // 칸의 `|` 는 이스케이프, 링크 글자의 `[ ]` 는 공백.
        assert!(rows[2].starts_with("| [a \\| b  c ](../Tasks/"), "{}", rows[2]);
        assert!(rows[2].ends_with(" | 2026-08-01 | 운영 | ×1 | #x\\|y |"), "{}", rows[2]);
        assert_eq!(rows.len(), 3);

        // 두 번 써도 같은 바이트이고, 다시 쓰지 않는다.
        let old = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000);
        fs::File::options().write(true).open(&path).unwrap().set_modified(old).unwrap();
        let (_, again) = moc(v.path(), 30);
        assert_eq!(again, md);
        assert_eq!(fs::metadata(&path).unwrap().modified().unwrap(), old);
    }

    #[test]
    fn archive_moc_without_an_age_rule_when_arch_days_is_zero() {
        let v = TempVault::new("moc-no-age");
        let t = make_in(v.path(), "보관", "");
        archive(v.path(), &t, "tag", "2026-09-01");
        let (_, md) = moc(v.path(), 0);
        assert!(md.contains(
            "WHERE file.name = \"index\" AND regexmatch(\"^(Tasks/[^/]+|Archive/[^/]+/[^/]+)$\", file.folder) AND archived = true\nSORT"
        ), "{md}");
        assert!(!md.contains("dur("), "{md}");
    }

    #[test]
    fn archive_moc_is_not_created_for_a_vault_that_never_archived() {
        let v = TempVault::new("moc-none");
        make_in(v.path(), "진행 중", "a");
        let (path, md) = moc(v.path(), 30);
        assert!(!path.exists());
        assert!(md.is_empty());

        // 사용자가 직접 열 때(`force`)는 빈 목록으로라도 만든다 — 열 노트가 있어야 한다.
        let empty = TempVault::new("moc-none-force");
        let path = write_archive_moc(empty.path(), &[], 30, true).unwrap();
        assert!(fs::read_to_string(&path).unwrap().contains("## 목록 (0)"));

        // 한 번 생긴 뒤에는 보관 업무가 0건이 되어도 비운 목록으로 고친다.
        let t = make_in(v.path(), "보관", "a");
        let t = archive(v.path(), &t, "tag", "2026-09-01");
        assert!(moc(v.path(), 30).1.contains("## 목록 (1)"));
        set_archived(v.path(), Path::new(&t.folder), false, "tag", false).unwrap();
        let (path, md) = moc(v.path(), 30);
        assert!(path.exists());
        assert!(md.contains("## 목록 (0)"), "{md}");
    }

    /// 나이로 보관 — `archived` 키가 없고 완료일이 오래면 오늘 날짜와 상관없이 보관이다.
    #[test]
    fn archive_moc_includes_tasks_archived_by_age() {
        let v = TempVault::new("moc-age");
        let t = make_in(v.path(), "오래된 완료", "");
        set_status(v.path(), Path::new(&t.folder), "completed").unwrap();
        set_field(&t.folder, "completed_at", "2000-01-01");
        let (_, md) = moc(v.path(), 30);
        assert!(md.contains("| [오래된 완료](../Tasks/"), "{md}");
        // 날짜 없는 완료 업무는 보관이 아니다.
        set_field(&t.folder, "completed_at", "null");
        assert!(moc(v.path(), 30).1.contains("## 목록 (0)"));
    }

    #[test]
    fn full_text_search_finds_content_the_title_filter_cannot() {
        let v = TempVault::new("search");
        let t = make(v.path(), "무관한 제목");
        fs::write(
            Path::new(&t.folder).join("notes.md"),
            "게이트웨이 타임아웃 30초 고정이 원인",
        )
        .unwrap();

        let tasks = scan(v.path()).unwrap();
        let hits = search_full_text(&tasks, "타임아웃");
        assert_eq!(hits.len(), 1);
        assert!(hits[0].snippet.contains("게이트웨이 타임아웃"));
        assert!(search_full_text(&tasks, "존재하지않는단어").is_empty());
    }

    // -- discard_task --------------------------------------------------------

    #[test]
    fn discarding_removes_the_whole_task_folder() {
        let v = TempVault::new("discard");
        let t = make(v.path(), "메모만 남은 업무");
        let folder = PathBuf::from(&t.folder);
        assert!(folder.join("index.md").is_file());

        discard_task(v.path(), &folder).unwrap();

        assert!(!folder.exists());
        // Tasks/ 자체는 그대로다 — 지운 것은 업무 하나다.
        assert!(v.path().join(TASKS_DIR).is_dir());
        assert!(scan(v.path()).unwrap().is_empty());
    }

    #[test]
    fn discarding_refuses_anything_that_is_not_a_task_folder() {
        let v = TempVault::new("discard-guard");
        let root = v.path();

        // Tasks/ 의 직계 자식이 아니다.
        for outside in [
            root.to_path_buf(),
            root.join(TASKS_DIR),
            root.join(TEMPLATES_DIR),
            root.join(ARCHIVE_DIR).join("[2026-09] 보관된 업무"),
            root.join(TASKS_DIR).join("a").join("b"),
            root.parent().unwrap().join("남의 폴더"),
        ] {
            let err = discard_task(root, &outside).unwrap_err();
            assert_eq!(err.kind, "invalid_path", "{}", outside.display());
        }
        // 거부했으면 아무것도 사라지지 않았다.
        assert!(root.join(TASKS_DIR).is_dir());
        assert!(root.join(TEMPLATES_DIR).is_dir());
    }

    #[test]
    fn discarding_refuses_a_folder_without_index_md() {
        let v = TempVault::new("discard-noindex");
        // 사용자가 Tasks/ 에 손으로 넣어 둔 폴더는 업무가 아니다 — 지울 권한이 없다.
        let stray = v.path().join(TASKS_DIR).join("손으로 넣은 폴더");
        fs::create_dir_all(&stray).unwrap();
        fs::write(stray.join("자료.txt"), "지워지면 안 된다").unwrap();

        let err = discard_task(v.path(), &stray).unwrap_err();
        assert_eq!(err.kind, "invalid_path");
        assert!(stray.join("자료.txt").is_file());
    }

    #[test]
    fn discarding_takes_the_files_inside_with_it() {
        // 판정(파일이 없는 업무인가)은 프런트가 하고, 이 함수는 받은 폴더를 통째로 지운다.
        // 재귀 삭제가 실제로 되는지만 본다.
        let v = TempVault::new("discard-deep");
        let t = make(v.path(), "하위 폴더가 있는 업무");
        let folder = PathBuf::from(&t.folder);
        fs::create_dir_all(folder.join("reference/deep")).unwrap();
        fs::write(folder.join("reference/deep/note.md"), "x").unwrap();
        fs::write(folder.join(SNAPSHOT_FILE), "{}").unwrap();

        discard_task(v.path(), &folder).unwrap();
        assert!(!folder.exists());
    }

    // -- delete_task ---------------------------------------------------------

    #[test]
    fn deleting_removes_the_task_and_everything_in_it() {
        let v = TempVault::new("delete");
        let t = make(v.path(), "지울 업무");
        let keep = make(v.path(), "남는 업무");
        let folder = PathBuf::from(&t.folder);
        fs::create_dir_all(folder.join("attachments/로그")).unwrap();
        fs::write(folder.join("attachments/로그/error.log"), "x").unwrap();
        fs::write(folder.join("회의록.md"), "- [ ] 안건").unwrap();
        fs::write(folder.join(SNAPSHOT_FILE), "{}").unwrap();

        delete_task(v.path(), &folder).unwrap();

        assert!(!folder.exists());
        // 잠시 쓴 이름도 남지 않는다.
        let left: Vec<_> = fs::read_dir(v.path().join(TASKS_DIR))
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        let kept = PathBuf::from(&keep.folder).file_name().unwrap().to_string_lossy().into_owned();
        assert_eq!(left, vec![kept]);
        let tasks = scan(v.path()).unwrap();
        assert_eq!(tasks.len(), 1);
        assert_eq!(tasks[0].id, keep.id);
    }

    #[test]
    fn deleting_refuses_what_discarding_refuses() {
        let v = TempVault::new("delete-guard");
        let root = v.path();
        let stray = root.join(TASKS_DIR).join("손으로 넣은 폴더");
        fs::create_dir_all(&stray).unwrap();
        fs::write(stray.join("자료.txt"), "지워지면 안 된다").unwrap();

        for outside in [
            root.to_path_buf(),
            root.join(TASKS_DIR),
            root.join(TEMPLATES_DIR),
            root.join(ARCHIVE_DIR).join("[2026-09] 보관된 업무"),
            root.parent().unwrap().join("남의 폴더"),
            stray.clone(),
        ] {
            let err = delete_task(root, &outside).unwrap_err();
            assert_eq!(err.kind, "invalid_path", "{}", outside.display());
        }
        assert!(stray.join("자료.txt").is_file());
        assert!(root.join(TEMPLATES_DIR).is_dir());
    }

    #[test]
    fn deleting_steps_around_a_leftover_from_an_interrupted_delete() {
        // 앞서 끊긴 삭제가 남긴 폴더가 같은 이름을 차지하고 있어도 막히지 않고, 그것을 건드리지도 않는다.
        let v = TempVault::new("delete-leftover");
        let t = make(v.path(), "다시 지우는 업무");
        let folder = PathBuf::from(&t.folder);
        let leftover = doomed_path(&folder);
        fs::create_dir_all(&leftover).unwrap();
        fs::write(leftover.join("남은.txt"), "x").unwrap();

        delete_task(v.path(), &folder).unwrap();

        assert!(!folder.exists());
        assert!(leftover.join("남은.txt").is_file());
    }

    // -- 업무 편입 -----------------------------------------------------------

    #[test]
    fn absorbing_moves_the_whole_folder_under_the_target() {
        let v = TempVault::new("absorb");
        let child = make(v.path(), "결제 모듈 점검");
        let parent = make(v.path(), "3분기 인프라 정비");
        let child_folder = PathBuf::from(&child.folder);
        fs::create_dir_all(child_folder.join("attachments/로그")).unwrap();
        fs::write(child_folder.join("attachments/로그/error.log"), "stack trace").unwrap();
        fs::write(child_folder.join("점검표.md"), "- [ ] 카드사 응답 확인").unwrap();

        let res = absorb_task(v.path(), &child_folder, Path::new(&parent.folder), None).unwrap();

        // 폴더 하나가 통째로 옮겨 갔다 — 파일을 합치거나 지우지 않는다.
        assert!(!child_folder.exists(), "원본 자리에는 아무것도 남지 않는다");
        let moved = Path::new(&parent.folder).join(child_folder.file_name().unwrap());
        assert!(moved.join("index.md").is_file());
        assert_eq!(
            fs::read_to_string(moved.join("attachments/로그/error.log")).unwrap(),
            "stack trace"
        );
        assert!(moved.join("점검표.md").is_file());
        assert_eq!(res.rel, format!("{}/", child_folder.file_name().unwrap().to_string_lossy()));
        assert_eq!(res.title, "결제 모듈 점검");

        // 업무 리스트에는 받는 업무 하나만 남는다 — `scan` 은 Tasks/ 를 한 단계만 본다.
        let titles: Vec<String> = scan(v.path()).unwrap().into_iter().map(|t| t.title).collect();
        assert_eq!(titles, vec!["3분기 인프라 정비"]);

        // 받는 쪽 Run Log 에 무엇이 들어왔는지 남는다.
        let body = fs::read_to_string(Path::new(&res.task.folder).join("index.md")).unwrap();
        assert!(body.contains("업무 편입: 결제 모듈 점검"), "{body}");
    }

    #[test]
    fn an_absorbed_note_points_back_at_its_new_parent() {
        let v = TempVault::new("absorb-parent");
        let child = make(v.path(), "쿠폰 정산");
        let parent = make(v.path(), "정산 통합");
        reorder_tasks(
            v.path(),
            &[child.folder.clone(), parent.folder.clone()],
        )
        .unwrap();
        set_highlight(v.path(), Path::new(&child.folder), true).unwrap();

        let res =
            absorb_task(v.path(), Path::new(&child.folder), Path::new(&parent.folder), None)
                .unwrap();

        let note = Path::new(&res.task.folder).join(&res.rel).join("index.md");
        let doc = Doc::parse(&fs::read_to_string(&note).unwrap());
        assert_eq!(doc.get_str("parent_task").as_deref(), Some(parent.id.as_str()));
        // 목록에 서지 않는 노트가 업무 리스트의 자리 · 강조를 들고 있을 이유가 없다.
        assert_eq!(doc.get_i64("order"), None);
        assert_eq!(doc.get("highlight"), None);
        assert!(doc.body.contains("'정산 통합' 에 편입"), "{}", doc.body);
    }

    #[test]
    fn absorbing_never_overwrites_a_folder_the_target_already_has() {
        let v = TempVault::new("absorb-dup");
        let child = make(v.path(), "같은 이름");
        let parent = make(v.path(), "받는 업무");
        let taken = Path::new(&parent.folder).join(Path::new(&child.folder).file_name().unwrap());
        fs::create_dir_all(&taken).unwrap();
        fs::write(taken.join("먼저 있던 파일.md"), "건드리면 안 된다").unwrap();

        let res =
            absorb_task(v.path(), Path::new(&child.folder), Path::new(&parent.folder), None)
                .unwrap();

        assert!(res.rel.ends_with(" (2)/"), "이름을 비켜 간다: {}", res.rel);
        assert!(taken.join("먼저 있던 파일.md").is_file(), "먼저 있던 폴더는 그대로다");
        assert!(Path::new(&res.task.folder).join(&res.rel).join("index.md").is_file());
    }

    #[test]
    fn absorbing_takes_the_subfolder_name_it_is_given() {
        let v = TempVault::new("absorb-name");
        let child = make(v.path(), "원본 제목");
        let parent = make(v.path(), "받는 업무");

        let res = absorb_task(
            v.path(),
            Path::new(&child.folder),
            Path::new(&parent.folder),
            // 경로 구분자는 이름이 될 수 없다 — `sanitize_name` 이 깎아 낸다.
            Some("하위/업무: 원본"),
        )
        .unwrap();

        assert_eq!(res.rel, "하위-업무- 원본/");
        assert!(Path::new(&parent.folder).join("하위-업무- 원본/index.md").is_file());
    }

    #[test]
    fn absorbing_refuses_anything_that_is_not_another_task() {
        let v = TempVault::new("absorb-guard");
        let a = make(v.path(), "가");
        let b = make(v.path(), "나");
        let stray = v.path().join(TASKS_DIR).join("손으로 넣은 폴더");
        fs::create_dir_all(&stray).unwrap();

        // 자기 자신에게.
        let err = absorb_task(v.path(), Path::new(&a.folder), Path::new(&a.folder), None).unwrap_err();
        assert_eq!(err.kind, "invalid");
        // index.md 가 없는 폴더는 업무가 아니다 — 양쪽 다.
        for (src, dst) in [
            (stray.as_path(), Path::new(&b.folder)),
            (Path::new(&a.folder), stray.as_path()),
        ] {
            let err = absorb_task(v.path(), src, dst, None).unwrap_err();
            assert_eq!(err.kind, "invalid_path");
        }
        // Vault 밖 · 템플릿 · Vault 루트 자신.
        for outside in [v.path().to_path_buf(), v.path().join(TEMPLATES_DIR)] {
            let err = absorb_task(v.path(), &outside, Path::new(&b.folder), None).unwrap_err();
            assert_eq!(err.kind, "invalid_path", "{}", outside.display());
        }
        // 거절했으면 아무것도 옮기지 않았다.
        assert_eq!(scan(v.path()).unwrap().len(), 2);
        assert!(Path::new(&a.folder).join("index.md").is_file());
    }

    // -- 업무 분할 -----------------------------------------------------------

    /// 분할할 업무 하나를 파일 · 폴더와 함께 만든다.
    fn task_with_files(root: &Path, title: &str) -> PathBuf {
        let t = make(root, title);
        let folder = PathBuf::from(&t.folder);
        fs::write(folder.join("남는 노트.md"), "여기 그대로").unwrap();
        fs::write(folder.join("가져갈 노트.md"), "저쪽으로").unwrap();
        fs::create_dir_all(folder.join("설계/도면")).unwrap();
        fs::write(folder.join("설계/개요.md"), "설계 개요").unwrap();
        fs::write(folder.join("설계/도면/1층.svg"), "<svg/>").unwrap();
        fs::write(folder.join(SNAPSHOT_FILE), "{}").unwrap();
        folder
    }

    #[test]
    fn splitting_moves_the_selected_items_into_a_new_task() {
        let v = TempVault::new("split");
        let source = task_with_files(v.path(), "웹 개편");

        let res = split_task(
            v.path(),
            &source,
            SplitTask {
                title: "웹 개편 — 설계",
                summary: "도면과 개요만 따로 본다",
                tags: &["design".to_string()],
                // 폴더는 `/` 로 끝나도 되고 아니어도 된다.
                items: &["설계/".to_string(), "가져갈 노트.md".to_string()],
                category: None,
            },
        )
        .unwrap();

        // 이동이지 복사가 아니다 — 같은 파일이 두 업무에 있어서는 안 된다.
        let dest = PathBuf::from(&res.task.folder);
        assert!(dest.join("가져갈 노트.md").is_file());
        assert_eq!(fs::read_to_string(dest.join("설계/도면/1층.svg")).unwrap(), "<svg/>");
        assert!(!source.join("가져갈 노트.md").exists());
        assert!(!source.join("설계").exists());

        // 고르지 않은 것과 업무 노트 · 스냅샷은 원본에 남는다.
        assert!(source.join("남는 노트.md").is_file());
        assert!(source.join("index.md").is_file());
        assert!(source.join(SNAPSHOT_FILE).is_file());

        // 폴더는 `/` 로 끝나 돌아온다 — 프런트가 이 이름으로 탭과 버퍼를 걷어낸다.
        assert_eq!(res.moved, vec!["설계/".to_string(), "가져갈 노트.md".to_string()]);

        // 둘 다 업무로 서 있고, 양쪽 노트에 무슨 일이 있었는지 적혀 있다.
        let titles: Vec<String> = scan(v.path()).unwrap().into_iter().map(|t| t.title).collect();
        assert_eq!(titles.len(), 2, "{titles:?}");
        assert!(titles.contains(&"웹 개편 — 설계".to_string()));
        let new_body = fs::read_to_string(dest.join("index.md")).unwrap();
        assert!(new_body.contains("업무 분할: '웹 개편' 에서 2개 항목"), "{new_body}");
        assert!(new_body.contains("도면과 개요만 따로 본다"), "개요가 실린다: {new_body}");
        assert_eq!(res.task.tags, vec!["design".to_string()]);
        let old_body = fs::read_to_string(source.join("index.md")).unwrap();
        assert!(old_body.contains("업무 분할: '웹 개편 — 설계' 로 2개 항목 이동"), "{old_body}");
    }

    #[test]
    fn splitting_refuses_what_it_must_not_move() {
        let v = TempVault::new("split-guard");
        let source = task_with_files(v.path(), "웹 개편");
        let before = scan(v.path()).unwrap().len();

        let cases: [(&[&str], &str); 6] = [
            (&[], "invalid"),
            (&["index.md"], "protected"),
            (&[".context_snapshot.json"], "protected"),
            (&["설계/도면"], "invalid_path"),
            (&["없는 파일.md"], "not_found"),
            (&["설계/", "설계"], "invalid"),
        ];
        for (items, kind) in cases {
            let items: Vec<String> = items.iter().map(|s| s.to_string()).collect();
            let err = split_task(
                v.path(),
                &source,
                SplitTask {
                    title: "새 업무",
                    summary: "",
                    tags: &[],
                    items: &items,
                    category: None,
                },
            )
            .unwrap_err();
            assert_eq!(err.kind, kind, "{items:?}");
        }
        let err = split_task(
            v.path(),
            &source,
            SplitTask {
                title: "   ",
                summary: "",
                tags: &[],
                items: &["가져갈 노트.md".to_string()],
                category: None,
            },
        )
        .unwrap_err();
        assert_eq!(err.kind, "invalid");

        // 거절된 요청은 업무를 만들지 않는다 — 빈 업무가 목록에 남으면 손으로 지워야 한다.
        assert_eq!(scan(v.path()).unwrap().len(), before);
        assert!(source.join("index.md").is_file());
        assert!(source.join("설계/도면/1층.svg").is_file());
        assert!(source.join(SNAPSHOT_FILE).is_file());
    }

    #[test]
    fn splitting_refuses_a_folder_that_is_not_a_task() {
        let v = TempVault::new("split-nottask");
        let stray = v.path().join(TASKS_DIR).join("손으로 넣은 폴더");
        fs::create_dir_all(&stray).unwrap();
        fs::write(stray.join("자료.txt"), "그대로 있어야 한다").unwrap();

        let err = split_task(
            v.path(),
            &stray,
            SplitTask {
                title: "새 업무",
                summary: "",
                tags: &[],
                items: &["자료.txt".to_string()],
                category: None,
            },
        )
        .unwrap_err();

        assert_eq!(err.kind, "invalid_path");
        assert!(stray.join("자료.txt").is_file());
        assert!(scan(v.path()).unwrap().is_empty());
    }

    #[test]
    fn a_move_that_fails_halfway_puts_everything_back() {
        // 옮기기는 항목마다 한 번씩이라 중간에 막힐 수 있다(파일 락 · 권한). 그때 절반만
        // 나뉜 업무를 남기지 않는 것이 `move_items` 의 약속이다. 없는 이름을 섞어 두 번째
        // 이동을 실패시킨다 — 실제로는 `check_items` 가 앞에서 걸러 내는 입력이다.
        let v = TempVault::new("split-rollback");
        let source = task_with_files(v.path(), "웹 개편");
        let dest = v.path().join(TASKS_DIR).join("[2026-09] 새 업무");
        fs::create_dir_all(&dest).unwrap();

        let err = move_items(
            &source,
            &dest,
            &["가져갈 노트.md".to_string(), "없는 파일.md".to_string()],
        )
        .unwrap_err();

        assert!(!err.message.is_empty(), "사유가 비어 있으면 안 된다");
        assert!(err.message.contains("없는 파일.md"), "{}", err.message);
        // 먼저 옮긴 것이 제자리로 돌아왔다.
        assert_eq!(fs::read_to_string(source.join("가져갈 노트.md")).unwrap(), "저쪽으로");
        assert!(!dest.join("가져갈 노트.md").exists());
        assert!(only_index(&dest) || fs::read_dir(&dest).unwrap().count() == 0);
    }

    // -- 카테고리 -------------------------------------------------------------

    pub(crate) fn make_in(root: &Path, title: &str, category: &str) -> TaskMeta {
        create_task(
            root,
            NewTask {
                title,
                summary: "테스트 개요",
                tags: &["test".into()],
                template: None,
                category: Some(category),
            },
        )
        .unwrap()
    }

    /// frontmatter 의 키를 적힌 순서대로.
    fn keys_of(folder: &str) -> Vec<String> {
        let text = fs::read_to_string(Path::new(folder).join("index.md")).unwrap();
        text.lines()
            .skip(1)
            .take_while(|l| *l != "---")
            .filter(|l| !l.starts_with([' ', '-']))
            .filter_map(|l| l.split_once(':').map(|(k, _)| k.to_string()))
            .collect()
    }

    #[test]
    fn create_task_writes_category_after_tags() {
        let v = TempVault::new("cat-create");
        let t = make_in(v.path(), "카테고리 있는 업무", " 프로젝트 › ContextFlow ");
        assert_eq!(t.category.as_deref(), Some("프로젝트/ContextFlow"));
        assert_eq!(
            keys_of(&t.folder).join(" "),
            "id title status tags category created updated parent_task template_ref runs"
        );
        let text = fs::read_to_string(Path::new(&t.folder).join("index.md")).unwrap();
        assert!(text.contains("\ncategory: \"프로젝트/ContextFlow\"\n"), "{text}");

        // 미분류면 키 자체가 없다 — `null` 이나 "미분류" 를 적지 않는다.
        let plain = [make(v.path(), "그냥 업무"), make_in(v.path(), "미분류 업무", "미분류")];
        for t in plain {
            assert_eq!(t.category, None);
            assert!(!keys_of(&t.folder).contains(&"category".to_string()));
        }
    }

    #[test]
    fn create_task_invalid_category_creates_no_folder() {
        let v = TempVault::new("cat-invalid");
        // Vault 골격(`Tasks/` · `_index/`)조차 만들기 전에 거절하는지 빈 폴더에서 본다.
        let root = v.path().join("새 Vault");
        fs::create_dir_all(&root).unwrap();
        let cases = [
            ("a/b/c/d", "카테고리는 3단계까지입니다"),
            ("미분류/x", "‘미분류’는 카테고리 이름으로 쓸 수 없습니다"),
        ];
        for (raw, message) in cases {
            let err = create_task(
                &root,
                NewTask {
                    title: "거절될 업무",
                    summary: "",
                    tags: &[],
                    template: None,
                    category: Some(raw),
                },
            )
            .unwrap_err();
            assert_eq!(err.kind, "invalid");
            assert_eq!(err.message, message);
        }
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0, "아무것도 만들지 않아야 한다");
    }

    #[test]
    fn set_category_keeps_updated_and_order() {
        let v = TempVault::new("cat-set");
        let a = make(v.path(), "가");
        let b = make(v.path(), "나");
        reorder_tasks(v.path(), &[b.folder.clone(), a.folder.clone()]).unwrap();
        set_updated(&a.folder, "2026-08-14 10:00");
        let index = Path::new(&a.folder).join("index.md");
        let before = read_task(v.path(), &index).unwrap();
        let body = Doc::parse(&fs::read_to_string(&index).unwrap()).body;

        let res = set_category(v.path(), &[a.folder.clone()], Some("운영/점검")).unwrap();
        assert_eq!(res.changed, vec![a.folder.clone()]);
        assert!(res.failed.is_empty());

        // 정리는 작업이 아니다 — 마지막 작업 시각 · 자리 · 회차 · 본문이 그대로다.
        let after = res.tasks.iter().find(|t| t.folder == a.folder).unwrap();
        assert_eq!(after.category.as_deref(), Some("운영/점검"));
        assert_eq!(after.updated, "2026-08-14 10:00");
        assert_eq!(after.order, before.order);
        assert_eq!(after.runs, before.runs);
        assert_eq!(Doc::parse(&fs::read_to_string(&index).unwrap()).body, body);
        let titles: Vec<&str> = res.tasks.iter().map(|t| t.title.as_str()).collect();
        assert_eq!(titles, ["나", "가"]);
    }

    #[test]
    fn set_category_same_value_writes_nothing() {
        let v = TempVault::new("cat-same");
        let t = make_in(v.path(), "그대로", "운영");
        let plain = make(v.path(), "미분류 그대로");
        // 수정 시각을 과거로 돌려 두면 다시 썼는지를 시계 해상도와 상관없이 가릴 수 있다.
        let old = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000);
        let mut snapshot = Vec::new();
        for folder in [&t.folder, &plain.folder] {
            let index = Path::new(folder).join("index.md");
            fs::File::options().write(true).open(&index).unwrap().set_modified(old).unwrap();
            snapshot.push((index.clone(), fs::read(&index).unwrap()));
        }

        // 같은 값을 다른 철자로 보내도 정규화하면 같다.
        let res = set_category(v.path(), &[t.folder.clone()], Some(" 운영 ")).unwrap();
        assert!(res.changed.is_empty(), "{:?}", res.changed);
        let res = set_category(v.path(), &[plain.folder.clone()], None).unwrap();
        assert!(res.changed.is_empty(), "{:?}", res.changed);
        assert!(res.failed.is_empty());

        for (index, bytes) in snapshot {
            assert_eq!(fs::read(&index).unwrap(), bytes);
            assert_eq!(fs::metadata(&index).unwrap().modified().unwrap(), old, "{index:?}");
        }
    }

    #[test]
    fn set_category_same_value_leaves_a_note_doc_cannot_reproduce() {
        // BOM · `key:value` 는 `Doc` 을 거치면 모양이 바뀐다. 그래도 값이 같으면 쓰지 않는다.
        let v = TempVault::new("cat-bom");
        let t = make_in(v.path(), "BOM 노트", "운영");
        let index = Path::new(&t.folder).join("index.md");
        let text = fs::read_to_string(&index).unwrap().replace("\nruns: 1\n", "\nruns:1\n");
        assert!(text.contains("\nruns:1\n"), "{text}");
        fs::write(&index, format!("\u{feff}{text}")).unwrap();
        let old = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000);
        fs::File::options().write(true).open(&index).unwrap().set_modified(old).unwrap();
        let bytes = fs::read(&index).unwrap();

        let res = set_category(v.path(), &[t.folder.clone()], Some("운영")).unwrap();
        assert!(res.changed.is_empty(), "{:?}", res.changed);
        assert!(res.failed.is_empty());
        assert_eq!(fs::read(&index).unwrap(), bytes);
        assert_eq!(fs::metadata(&index).unwrap().modified().unwrap(), old);

        // 값이 바뀌면 쓴다.
        let res = set_category(v.path(), &[t.folder.clone()], Some("운영/점검")).unwrap();
        assert_eq!(res.changed, vec![t.folder.clone()]);
        assert_ne!(fs::read(&index).unwrap(), bytes);
        assert_ne!(fs::metadata(&index).unwrap().modified().unwrap(), old);
        assert_eq!(read_task(v.path(), &index).unwrap().category.as_deref(), Some("운영/점검"));
    }

    #[test]
    fn set_category_none_removes_key() {
        let v = TempVault::new("cat-clear");
        let t = make(v.path(), "해제");
        let index = Path::new(&t.folder).join("index.md");
        let original = fs::read_to_string(&index).unwrap();

        set_category(v.path(), &[t.folder.clone()], Some("운영")).unwrap();
        let res = set_category(v.path(), &[t.folder.clone()], None).unwrap();
        assert_eq!(res.changed, vec![t.folder.clone()]);
        assert_eq!(res.tasks[0].category, None);
        // 붙였다 떼면 원래 바이트로 돌아온다 — 다른 줄은 손대지 않았다.
        assert_eq!(fs::read_to_string(&index).unwrap(), original);
    }

    #[test]
    fn set_category_rejects_non_task_folder() {
        let v = TempVault::new("cat-guard");
        let t = make(v.path(), "진짜 업무");
        let stray = v.path().join(TASKS_DIR).join("손으로 넣은 폴더");
        fs::create_dir_all(&stray).unwrap();
        let elsewhere = v.path().join("자료");
        fs::create_dir_all(&elsewhere).unwrap();
        let note = "---\ntitle: 남의 노트\n---\n";
        fs::write(elsewhere.join("index.md"), note).unwrap();

        let stray_s = stray.to_string_lossy().to_string();
        let elsewhere_s = elsewhere.to_string_lossy().to_string();
        let folders = [stray_s.clone(), t.folder.clone(), elsewhere_s.clone()];
        let res = set_category(v.path(), &folders, Some("운영")).unwrap();

        // 막힌 것은 모아 알리고, 나머지는 그대로 진행한다.
        assert_eq!(res.changed, vec![t.folder.clone()]);
        let failed: Vec<(&str, &str)> =
            res.failed.iter().map(|f| (f.folder.as_str(), f.title.as_str())).collect();
        assert_eq!(
            failed,
            [(stray_s.as_str(), "손으로 넣은 폴더"), (elsewhere_s.as_str(), "남의 노트")]
        );
        assert!(res.failed.iter().all(|f| f.reason.contains("업무")), "{:?}", res.failed);
        assert_eq!(fs::read_to_string(elsewhere.join("index.md")).unwrap(), note);
        assert!(!stray.join("index.md").exists());

        // 값이 규칙에 어긋나면 어느 업무에도 쓰지 않는다.
        let err = set_category(v.path(), &[t.folder.clone()], Some("a/b/c/d")).unwrap_err();
        assert_eq!(err.kind, "invalid");
        let now = read_task(v.path(), &Path::new(&t.folder).join("index.md")).unwrap();
        assert_eq!(now.category.as_deref(), Some("운영"));
    }

    #[test]
    fn archive_move_restore_rename_keep_category() {
        let v = TempVault::new("cat-follow");
        let t = make_in(v.path(), "따라가는 값", "프로젝트/CF");
        let want = Some("프로젝트/CF");
        let folder = PathBuf::from(&t.folder);

        set_status(v.path(), &folder, "completed").unwrap();
        let tagged = set_archived(v.path(), &folder, true, "tag", false).unwrap();
        assert_eq!(tagged.category.as_deref(), want);
        let resumed = set_archived(v.path(), &folder, false, "tag", true).unwrap();
        assert_eq!(resumed.category.as_deref(), want);

        // 값이 index.md 안에 있으므로 폴더가 어디로 가든 함께 간다.
        set_status(v.path(), &folder, "completed").unwrap();
        let moved = set_archived(v.path(), &folder, true, "move", false).unwrap();
        assert!(moved.rel_folder.starts_with("Archive/"));
        assert_eq!(moved.category.as_deref(), want);
        let back = set_archived(v.path(), Path::new(&moved.folder), false, "move", true).unwrap();
        assert!(back.rel_folder.starts_with("Tasks/"));
        assert_eq!(back.category.as_deref(), want);

        let renamed = rename_task(v.path(), Path::new(&back.folder), "새 이름").unwrap();
        assert_eq!(renamed.category.as_deref(), want);
        assert_eq!(scan(v.path()).unwrap()[0].category.as_deref(), want);
    }

    #[test]
    fn split_inherits_category() {
        let v = TempVault::new("cat-split");
        let source = task_with_files(v.path(), "웹 개편");
        let source_s = source.to_string_lossy().to_string();
        set_category(v.path(), &[source_s], Some("프로젝트/웹")).unwrap();
        let before = scan(v.path()).unwrap().len();
        let items = ["설계/".to_string()];
        let split = |category| {
            let spec = SplitTask {
                title: "웹 개편 — 설계",
                summary: "",
                tags: &[],
                items: &items,
                category,
            };
            split_task(v.path(), &source, spec)
        };

        // 잘못된 값이면 새 업무도, 옮긴 파일도 없다.
        let err = split(Some("미분류/설계")).unwrap_err();
        assert_eq!(err.kind, "invalid");
        assert_eq!(scan(v.path()).unwrap().len(), before);
        assert!(source.join("설계/도면/1층.svg").is_file());

        // 프런트가 원본 값을 미리 채워 보낸다 — 새 업무는 그 값을, 원본은 자기 값을 갖는다.
        let res = split(Some("프로젝트/웹")).unwrap();
        assert_eq!(res.task.category.as_deref(), Some("프로젝트/웹"));
        let kept = read_task(v.path(), &source.join("index.md")).unwrap();
        assert_eq!(kept.category.as_deref(), Some("프로젝트/웹"));
    }

    // -- 원자적 쓰기 -----------------------------------------------------------

    /// `index.md` 를 고치는 길(상태 · 회차 · 카테고리 · 순서 · 합치기)이 모두 바꿔 끼우기로 쓰고,
    /// 업무 폴더에 임시 파일을 남기지 않는다.
    #[test]
    fn index_writes_swap_in_without_leaving_temp_files() {
        let v = TempVault::new("index-atomic");
        let t = make(v.path(), "원자적 쓰기");
        let folder = PathBuf::from(&t.folder);
        let index = folder.join("index.md");
        #[cfg(unix)]
        let before = {
            use std::os::unix::fs::MetadataExt;
            fs::metadata(&index).unwrap().ino()
        };

        set_status(v.path(), &folder, "completed").unwrap();
        append_run(v.path(), &folder, "회차").unwrap();
        set_category(v.path(), &[t.folder.clone()], Some("운영")).unwrap();
        reorder_tasks(v.path(), &[t.folder.clone()]).unwrap();
        clear_task_order(v.path()).unwrap();
        merge_tasks(v.path(), &folder, &[folder.clone()], "tag").unwrap();

        let names: Vec<String> = fs::read_dir(&folder)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(names, ["index.md"]);
        let tree: Vec<String> =
            crate::fsops::list_tree(&folder).unwrap().into_iter().map(|n| n.p).collect();
        assert_eq!(tree, ["index.md"]);
        let now = read_task(v.path(), &index).unwrap();
        assert_eq!((now.status.as_str(), now.category.as_deref()), ("completed", Some("운영")));
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            assert_ne!(fs::metadata(&index).unwrap().ino(), before, "바꿔 끼운 새 파일이다");
        }
    }

    // -- 템플릿 기본 카테고리 -------------------------------------------------

    fn tpl_category(root: &Path, id: &str) -> Option<String> {
        let all = scan_templates(root, &[]).unwrap();
        all.into_iter().find(|t| t.id == id).unwrap_or_else(|| panic!("{id}")).category
    }

    #[test]
    fn template_category_is_read_from_notes_and_folder_index_notes() {
        let v = TempVault::new("tpl-cat-read");
        let root = v.path();
        let dir = root.join(TEMPLATES_DIR);
        create_template(root, "앱이 쓴 것", "", "배경", Some(" 프로젝트 › CF ")).unwrap();
        fs::write(dir.join("목록형.md"), "---\ncategory: [운영/점검, 기타]\n---\n## 배경\n")
            .unwrap();
        fs::write(dir.join("블록 목록.md"), "---\ncategory:\n  - 운영\n---\n").unwrap();
        fs::write(dir.join("따옴표 없음.md"), "---\ncategory: 프로젝트/CF # 메모\n---\n").unwrap();
        // frontmatter 가 없으면 본문의 비슷한 줄은 값이 아니다.
        fs::write(dir.join("frontmatter 없음.md"), "## 배경\ncategory: 가짜\n").unwrap();
        fs::create_dir_all(dir.join("폴더형")).unwrap();
        fs::write(dir.join("폴더형/index.md"), "---\ncategory: '운영'\n---\n## 절차\n").unwrap();
        fs::create_dir_all(dir.join("index 없음")).unwrap();
        fs::write(dir.join("index 없음/notes.md"), "---\ncategory: 가짜\n---\n").unwrap();

        let cases = [
            ("앱이 쓴 것", Some("프로젝트/CF")),
            ("목록형", Some("운영/점검")),
            ("블록 목록", Some("운영")),
            ("따옴표 없음", Some("프로젝트/CF")),
            ("frontmatter 없음", None),
            ("폴더형", Some("운영")),
            ("index 없음", None),
        ];
        for (id, want) in cases {
            assert_eq!(tpl_category(root, id).as_deref(), want, "{id}");
        }
    }

    #[test]
    fn set_template_category_writes_clears_and_skips_the_same_value() {
        let v = TempVault::new("tpl-cat-set");
        let root = v.path();
        let path = create_template(root, "릴리스", "배포", "배경\n검증", None).unwrap();
        let original = fs::read_to_string(&path).unwrap();

        set_template_category(root, "릴리스", Some(" 운영 › 배포 ")).unwrap();
        let text = fs::read_to_string(&path).unwrap();
        assert!(text.contains("\ncategory: \"운영/배포\"\n"), "{text}");
        assert_eq!(Doc::parse(&text).body, Doc::parse(&original).body);
        assert_eq!(tpl_category(root, "릴리스").as_deref(), Some("운영/배포"));

        // 이미 그 값이면 쓰지 않는다 — 수정 시각을 과거로 돌려 두고 본다.
        let old = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000);
        fs::File::options().write(true).open(&path).unwrap().set_modified(old).unwrap();
        let bytes = fs::read(&path).unwrap();
        set_template_category(root, "릴리스", Some("운영/배포")).unwrap();
        assert_eq!(fs::read(&path).unwrap(), bytes);
        assert_eq!(fs::metadata(&path).unwrap().modified().unwrap(), old);

        // 규칙에 어긋나는 값은 쓰지 않는다.
        let err = set_template_category(root, "릴리스", Some("a/b/c/d")).unwrap_err();
        assert_eq!(err.kind, "invalid");
        assert_eq!(fs::read(&path).unwrap(), bytes);

        // 해제하면 키가 사라져 처음 바이트로 돌아온다. 빈 값 · `미분류` 도 해제다.
        set_template_category(root, "릴리스", None).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
        assert_eq!(tpl_category(root, "릴리스"), None);
        set_template_category(root, "릴리스", Some("운영")).unwrap();
        set_template_category(root, "릴리스", Some("미분류")).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), original);

        let names: Vec<String> = fs::read_dir(root.join(TEMPLATES_DIR))
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(names, ["릴리스.md"], "임시 파일이 남지 않는다");
    }

    #[test]
    fn set_template_category_refuses_bad_and_unknown_ids() {
        let v = TempVault::new("tpl-cat-ids");
        let root = v.path();
        create_template(root, "있는 것", "", "배경", None).unwrap();
        fs::write(root.join(TASKS_DIR).join("밖.md"), "---\n---\n").unwrap();
        let before = fs::read_dir(root.join(TEMPLATES_DIR)).unwrap().count();

        for id in
            ["", "  ", ".obsidian", "../Tasks/밖", "있는 것/x", "a\\b", "C:있는 것", ".."]
        {
            let err = set_template_category(root, id, Some("운영")).unwrap_err();
            assert_eq!(err.kind, "invalid", "{id:?}");
        }
        let err = set_template_category(root, "없는 것", Some("운영")).unwrap_err();
        assert_eq!(err.kind, "not_found");
        assert_eq!(fs::read_dir(root.join(TEMPLATES_DIR)).unwrap().count(), before);
        assert_eq!(fs::read_to_string(root.join(TASKS_DIR).join("밖.md")).unwrap(), "---\n---\n");
    }

    #[test]
    fn set_template_category_makes_index_md_for_a_bare_folder_template() {
        let v = TempVault::new("tpl-cat-folder");
        let root = v.path();
        let dir = root.join(TEMPLATES_DIR).join("묶음");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("notes.md"), "메모").unwrap();

        // 없는 값을 해제하는 것은 할 일이 없다 — 파일을 만들지 않는다.
        set_template_category(root, "묶음", None).unwrap();
        assert!(!dir.join("index.md").exists());

        set_template_category(root, "묶음", Some("운영")).unwrap();
        assert_eq!(
            fs::read_to_string(dir.join("index.md")).unwrap(),
            "---\ncategory: \"운영\"\n---\n"
        );
        assert_eq!(tpl_category(root, "묶음").as_deref(), Some("운영"));
        assert_eq!(fs::read_to_string(dir.join("notes.md")).unwrap(), "메모");

        // 같은 이름의 노트가 있어도 폴더가 이긴다(`resolve_template`).
        let note = root.join(TEMPLATES_DIR).join("묶음.md");
        fs::write(&note, "---\n---\n").unwrap();
        set_template_category(root, "묶음", Some("기타")).unwrap();
        assert_eq!(
            fs::read_to_string(dir.join("index.md")).unwrap(),
            "---\ncategory: \"기타\"\n---\n"
        );
        assert_eq!(fs::read_to_string(&note).unwrap(), "---\n---\n");
        // 목록에도 폴더 하나만 나온다 — 같은 id 가 둘이면 고른 것과 다른 템플릿을 쓸 수 있다.
        let same: Vec<_> = scan_templates(root, &[])
            .unwrap()
            .into_iter()
            .filter(|t| t.id == "묶음")
            .map(|t| t.kind)
            .collect();
        assert_eq!(same, ["folder"]);
    }

    /// 이름 안의 점 둘은 경로 벗어나기가 아니다 — 탐색기로 넣은 `1..2단계 점검.md` 도 기본값을 둔다.
    #[test]
    fn set_template_category_takes_a_name_with_two_dots_inside() {
        let v = TempVault::new("tpl-cat-dots");
        let root = v.path();
        let path = root.join(TEMPLATES_DIR).join("1..2단계 점검.md");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, "---\ntemplate: 점검\n---\n## 배경\n").unwrap();

        set_template_category(root, "1..2단계 점검", Some("운영")).unwrap();
        assert_eq!(tpl_category(root, "1..2단계 점검").as_deref(), Some("운영"));
        assert!(fs::read_to_string(&path).unwrap().ends_with("---\n## 배경\n"));
    }

    #[test]
    fn creating_templates_writes_or_strips_the_default_category() {
        let v = TempVault::new("tpl-cat-create");
        let root = v.path();
        let note = create_template(root, "노트형", "", "배경", Some("프로젝트 › CF")).unwrap();
        assert!(fs::read_to_string(&note).unwrap().contains("\ncategory: \"프로젝트/CF\"\n"));
        let plain = create_template(root, "미분류형", "", "배경", Some("미분류")).unwrap();
        assert!(!fs::read_to_string(&plain).unwrap().contains("category"));
        // 받지 못할 값이면 아무것도 만들지 않는다.
        let err = create_template(root, "거절", "", "배경", Some("a/b/c/d")).unwrap_err();
        assert_eq!(err.kind, "invalid");
        assert!(!root.join(TEMPLATES_DIR).join("거절.md").exists());

        // 업무 폴더에서 만들면 원본의 `category:` 가 따라온다 — 받은 값으로 덮거나 지운다.
        let task = make_in(root, "원본 업무", "옛/값");
        let src = PathBuf::from(&task.folder);
        create_template_from_folder(root, "덮기", "", &src, Some("새/값")).unwrap();
        let text = fs::read_to_string(root.join(TEMPLATES_DIR).join("덮기/index.md")).unwrap();
        assert!(text.contains("\ncategory: \"새/값\"\n") && !text.contains("옛/값"), "{text}");
        create_template_from_folder(root, "지우기", "", &src, None).unwrap();
        let text = fs::read_to_string(root.join(TEMPLATES_DIR).join("지우기/index.md")).unwrap();
        assert!(!text.contains("category"), "{text}");
        assert_eq!(tpl_category(root, "덮기").as_deref(), Some("새/값"));
        assert_eq!(tpl_category(root, "지우기"), None);
        let err =
            create_template_from_folder(root, "거절 폴더", "", &src, Some("미분류/x")).unwrap_err();
        assert_eq!(err.kind, "invalid");
        assert!(!root.join(TEMPLATES_DIR).join("거절 폴더").exists());
        // 원본 업무는 그대로다.
        let kept = read_task(root, &src.join("index.md")).unwrap();
        assert_eq!(kept.category.as_deref(), Some("옛/값"));
    }
}
