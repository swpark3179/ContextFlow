//! 업무량 — 오늘의 한일 줄마다 정하는 **카테고리 · 수행시간**.
//!
//! 카테고리는 사용자가 설정에서 직접 적는다(`~/.contextflow/iwms.json`, 백엔드가 원본을 소유한다). 줄마다 고른
//! 값은 `today.db` 의 `day_work` 표에 있다(`daylog.rs` 의 `DDL_V5`) — 같은 커넥션(`DayLog::with`)을 쓴다.
//! **여기서 어디로 보내는 일은 없다.** 기록하고 다시 보는 것이 전부다. 나가는 길은 하나, 사용자가 업무 리포트에서
//! AI 를 부를 때 프런트가 싣는 것뿐이다.
//!
//! 파일 이름이 `iwms.json` 인 것은 v2.7.2 까지 이 자리에 있던 i-WMS 자동 입력의 설정을 그대로 잇기 때문이다 —
//! 그때 지정해 둔 카테고리가 남고, 백업(`backup.rs`)도 옛 묶음까지 같은 이름으로 되살린다.

use std::path::{Path, PathBuf};

use rusqlite::{named_params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::daylog::DayLog;
use crate::error::{AppError, Result};

const FILE: &str = "iwms.json";
/// 이 값이 없거나 낮은 파일은 i-WMS 자동 입력 시절의 것이다(`from_legacy`).
const VERSION: u64 = 2;
/// 하루보다 긴 수행시간은 잘못 적은 것이다.
const MAX_MINUTES: i64 = 24 * 60;

/// 업무량 카테고리 하나.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Category {
    /// 비어 있으면 저장할 때 만든다. 이름을 고쳐도 바뀌지 않는다 — 기록이 이것을 가리킨다.
    pub id: String,
    /// 묶음 이름(`공통 > 운영업무`). 고르는 목록에서 같은 묶음끼리 모인다. 비울 수 있다.
    pub group: String,
    pub name: String,
    /// `O` 대가포함 · `N` 대가미포함.
    pub price: String,
    /// 어떤 일을 넣는 카테고리인지 — 고를 때 곁에 보인다.
    pub hint: String,
    /// 이 ContextFlow 카테고리(하위 포함)의 업무는 이것을 먼저 골라 둔다.
    pub map_from: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct WorkSettings {
    pub categories: Vec<Category>,
}

/// 줄 하나에 정한 것. 둘 다 없으면 `미정` 이고 표에 줄을 두지 않는다.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DayWork {
    pub category_id: Option<String>,
    /// 고를 때의 이름 · 대가 구분. 카테고리를 지운 뒤에도 기록에 무엇이었는지 남는다.
    pub category_name: String,
    pub price: Option<String>,
    pub minutes: Option<i64>,
}

fn file_path(root: &Path) -> PathBuf {
    root.join(FILE)
}

fn text(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().trim().to_string()
}

/// i-WMS 자동 입력 시절의 파일에서 카테고리만 잇는다. id 는 그때의 키(`ciKey|wbsid`) 그대로라 인라인 템플릿의
/// 고정 카테고리 · 옮겨 온 기록이 끊기지 않는다. 주소 · 작성 규칙 · 샘플 문구는 쓰는 곳이 없어 잇지 않는다.
fn from_legacy(v: &Value) -> WorkSettings {
    let rows = v.get("categories").and_then(Value::as_array).cloned().unwrap_or_default();
    let categories = rows
        .iter()
        .filter_map(|c| {
            let (ci, wbs) = (text(c, "ciKey"), text(c, "wbsid"));
            if ci.is_empty() || wbs.is_empty() {
                return None;
            }
            let (tab, path, task) = (text(c, "ciName"), text(c, "path"), text(c, "task"));
            let group = [tab, path].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" > ");
            Some(Category {
                id: format!("{ci}|{wbs}"),
                group,
                name: if task.is_empty() { wbs } else { task },
                price: text(c, "priceType"),
                hint: text(c, "hint"),
                map_from: c
                    .get("mapFrom")
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
                    .unwrap_or_default(),
            })
        })
        .collect();
    WorkSettings { categories }
}

fn is_legacy(v: &Value) -> bool {
    v.get("version").and_then(Value::as_u64).unwrap_or(0) < VERSION
}

/// 읽는다. 없으면 빈 목록. 깨진 파일은 `iwms.json.corrupt` 로 먼저 남긴다 — 다음 저장이 적어 둔 카테고리를
/// 지우지 않게(`ai_settings::load` 와 같은 규칙, 처음 것만).
pub fn load(root: &Path) -> WorkSettings {
    let Ok(raw) = std::fs::read_to_string(file_path(root)) else {
        return WorkSettings::default();
    };
    let parsed = serde_json::from_str::<Value>(&raw).and_then(|v| {
        if is_legacy(&v) {
            Ok(from_legacy(&v))
        } else {
            serde_json::from_value::<WorkSettings>(v)
        }
    });
    match parsed {
        Ok(s) => normalize(s),
        Err(err) => {
            keep_aside(root, "iwms.json.corrupt", &raw);
            eprintln!("[contextflow] iwms.json 파싱 실패 ({err}) — 빈 목록으로 시작한다");
            WorkSettings::default()
        }
    }
}

fn keep_aside(root: &Path, name: &str, raw: &str) {
    let path = root.join(name);
    if !path.exists() {
        let _ = std::fs::write(path, raw);
    }
}

/// 통째로 저장하고 정리된 값을 돌려준다. 옛 형식의 파일을 처음 덮어쓸 때는 원본을 `iwms.json.old` 로 남긴다 —
/// 사용자가 손으로 쓴 작성 규칙 · 샘플 문구가 들어 있다.
pub fn save(root: &Path, settings: WorkSettings) -> Result<WorkSettings> {
    if settings.categories.iter().any(|c| c.name.trim().is_empty()) {
        return Err(AppError::new("invalid", "카테고리 이름을 채워 주세요"));
    }
    std::fs::create_dir_all(root)?;
    if let Ok(raw) = std::fs::read_to_string(file_path(root)) {
        if serde_json::from_str::<Value>(&raw).is_ok_and(|v| is_legacy(&v)) {
            keep_aside(root, "iwms.json.old", &raw);
        }
    }
    let s = normalize(settings);
    let json = serde_json::json!({ "version": VERSION, "categories": s.categories });
    crate::fsops::replace_text(&file_path(root), &serde_json::to_string_pretty(&json)?)?;
    Ok(s)
}

fn new_id(n: usize) -> String {
    let ns = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    format!("wc-{ns:x}-{n}")
}

/// 정리 — 앞뒤 공백, 빈 이름, 빈 id(만든다), 같은 id 두 번, 모르는 대가 구분(대가포함으로), 빈 매핑 · 중복.
fn normalize(mut s: WorkSettings) -> WorkSettings {
    let mut seen: Vec<String> = Vec::new();
    let mut n = 0;
    s.categories.retain_mut(|c| {
        c.id = c.id.trim().to_string();
        c.name = c.name.trim().to_string();
        if c.id.is_empty() {
            n += 1;
            c.id = new_id(n);
        }
        if c.name.is_empty() || seen.contains(&c.id) {
            return false;
        }
        seen.push(c.id.clone());
        c.group = c.group.trim().to_string();
        c.hint = c.hint.trim().to_string();
        if c.price != "N" {
            c.price = "O".into();
        }
        let mut from: Vec<String> = Vec::new();
        for m in c.map_from.iter().map(|m| m.trim()) {
            if !m.is_empty() && !from.iter().any(|x| x == m) {
                from.push(m.to_string());
            }
        }
        c.map_from = from;
        true
    });
    s
}

/// 한 줄의 카테고리 · 수행시간을 정한다. 둘 다 비었으면 `미정` 으로 되돌린다. 없는 줄이면 오류다.
fn set_work(conn: &Connection, entry_id: i64, work: Option<DayWork>) -> Result<()> {
    let exists: Option<i64> =
        conn.query_row("SELECT id FROM entries WHERE id = ?1", [entry_id], |r| r.get(0)).optional()?;
    if exists.is_none() {
        return Err(AppError::new("not_found", "이미 지워진 기록입니다"));
    }
    let work = work.unwrap_or_default();
    let category = work.category_id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let minutes = work.minutes.filter(|m| *m > 0);
    if minutes.is_some_and(|m| m > MAX_MINUTES) {
        return Err(AppError::new("invalid", "수행시간은 하루(1440분)를 넘을 수 없습니다"));
    }
    if category.is_none() && minutes.is_none() {
        conn.execute("DELETE FROM day_work WHERE entry_id = ?1", [entry_id])?;
        return Ok(());
    }
    let (name, price) = match category {
        Some(_) => (work.category_name.trim().to_string(), work.price.filter(|p| p == "O" || p == "N")),
        None => (String::new(), None),
    };
    conn.execute(
        "INSERT INTO day_work (entry_id, category_id, category_name, price, minutes, updated_at)
         VALUES (:id, :category, :name, :price, :minutes, :now)
         ON CONFLICT(entry_id) DO UPDATE SET
           category_id = excluded.category_id, category_name = excluded.category_name, price = excluded.price,
           minutes = excluded.minutes, updated_at = excluded.updated_at",
        named_params! {
            ":id": entry_id,
            ":category": category,
            ":name": name,
            ":price": price,
            ":minutes": minutes,
            ":now": crate::vault::now_stamp(),
        },
    )?;
    Ok(())
}

// ---------------------------------------------------------------------------
// 커맨드
// ---------------------------------------------------------------------------

fn home() -> Result<PathBuf> {
    crate::app_home().map_err(AppError::io)
}

#[tauri::command]
pub fn get_work_settings() -> Result<WorkSettings> {
    Ok(load(&home()?))
}

/// 통째로 바꾼다. 정리된 값을 돌려준다.
#[tauri::command]
pub fn save_work_settings(settings: WorkSettings) -> Result<WorkSettings> {
    save(&home()?, settings)
}

/// 오늘의 한일 한 줄의 카테고리 · 수행시간. `null` = 미정. 고친 줄을 돌려준다.
#[tauri::command]
pub fn set_day_work(
    log: tauri::State<'_, DayLog>,
    entry_id: i64,
    work: Option<DayWork>,
) -> Result<crate::daylog::DayEntry> {
    log.with(|conn| {
        set_work(conn, entry_id, work)?;
        crate::daylog::entry_by_id(conn, entry_id)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(tag: &str) -> Self {
            let ns = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
            let dir = std::env::temp_dir().join(format!("contextflow-worklog-{tag}-{ns}"));
            std::fs::create_dir_all(&dir).unwrap();
            TempDir(dir)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn cat(id: &str, name: &str) -> Category {
        Category { id: id.into(), name: name.into(), price: "O".into(), ..Default::default() }
    }

    const LEGACY: &str = r#"{
      "baseUrl": "http://old", "fillToStandard": true, "minuteStep": 10, "styleGuide": "- 내가 쓴 규칙",
      "categories": [
        {"ciKey": "CI-1", "ciName": "공통", "wbsid": "w1", "path": "운영업무 > 서비스 요청", "task": "데이터 요청",
         "priceType": "O", "hint": "자료 추출", "mapFrom": ["프로젝트/S-PCS-Plus"], "samples": ["손으로 쓴 샘플"]},
        {"ciKey": "CI-1", "ciName": "공통", "wbsid": "w2", "path": "", "task": "", "priceType": "N"},
        {"ciKey": "", "wbsid": "w3", "task": "키 없음"}
      ]
    }"#;

    #[test]
    fn a_legacy_file_keeps_its_categories_under_the_same_ids() {
        let dir = TempDir::new("legacy");
        std::fs::write(dir.0.join(FILE), LEGACY).unwrap();
        let s = load(&dir.0);
        assert_eq!(
            s.categories,
            vec![
                Category {
                    id: "CI-1|w1".into(),
                    group: "공통 > 운영업무 > 서비스 요청".into(),
                    name: "데이터 요청".into(),
                    price: "O".into(),
                    hint: "자료 추출".into(),
                    map_from: vec!["프로젝트/S-PCS-Plus".into()],
                },
                Category { id: "CI-1|w2".into(), group: "공통".into(), name: "w2".into(), price: "N".into(), ..Default::default() },
            ]
        );
        // 읽기만 해서는 파일을 건드리지 않는다.
        assert_eq!(std::fs::read_to_string(dir.0.join(FILE)).unwrap(), LEGACY);
    }

    #[test]
    fn the_first_save_over_a_legacy_file_keeps_the_original_once() {
        let dir = TempDir::new("old");
        std::fs::write(dir.0.join(FILE), LEGACY).unwrap();
        let mut s = load(&dir.0);
        s.categories.push(cat("", "새 카테고리"));
        let saved = save(&dir.0, s).unwrap();
        assert!(saved.categories[2].id.starts_with("wc-"));
        assert_eq!(load(&dir.0), saved);
        assert_eq!(std::fs::read_to_string(dir.0.join("iwms.json.old")).unwrap(), LEGACY);
        let raw = std::fs::read_to_string(dir.0.join(FILE)).unwrap();
        assert!(!raw.contains("baseUrl") && !raw.contains("http://old"));
        // 새 형식끼리의 저장은 사본을 다시 만들지 않는다.
        std::fs::remove_file(dir.0.join("iwms.json.old")).unwrap();
        save(&dir.0, saved).unwrap();
        assert!(!dir.0.join("iwms.json.old").exists());
    }

    #[test]
    fn a_missing_file_is_empty_and_a_broken_one_is_kept_aside() {
        let dir = TempDir::new("broken");
        assert_eq!(load(&dir.0), WorkSettings::default());
        std::fs::write(dir.0.join(FILE), "{ broken").unwrap();
        assert_eq!(load(&dir.0), WorkSettings::default());
        assert_eq!(std::fs::read_to_string(dir.0.join("iwms.json.corrupt")).unwrap(), "{ broken");
    }

    #[test]
    fn normalize_trims_dedupes_and_fixes_the_price() {
        let s = normalize(WorkSettings {
            categories: vec![
                Category { price: "X".into(), map_from: vec![" a ".into(), "".into(), "a".into()], ..cat(" k ", " 이름 ") },
                cat("k", "같은 id"),
                cat("빈 이름", "  "),
                cat("", "하나"),
                cat("", "둘"),
            ],
        });
        assert_eq!(s.categories.len(), 3);
        assert_eq!((s.categories[0].id.as_str(), s.categories[0].name.as_str()), ("k", "이름"));
        assert_eq!(s.categories[0].price, "O");
        assert_eq!(s.categories[0].map_from, ["a"]);
        assert_ne!(s.categories[1].id, s.categories[2].id);
    }

    #[test]
    fn a_nameless_category_is_refused_instead_of_dropped() {
        let dir = TempDir::new("noname");
        let err = save(&dir.0, WorkSettings { categories: vec![cat("a", " ")] }).unwrap_err();
        assert_eq!(err.kind, "invalid");
        assert!(!dir.0.join(FILE).exists());
    }

    fn work(category: Option<&str>, minutes: Option<i64>) -> Option<DayWork> {
        Some(DayWork {
            category_id: category.map(Into::into),
            category_name: "데이터 요청".into(),
            price: Some("O".into()),
            minutes,
        })
    }

    #[test]
    fn work_can_be_set_half_way_changed_and_cleared() {
        let conn = crate::daylog::tests::db();
        let id = crate::daylog::tests::line(&conn, "업무");
        let get = || crate::daylog::entry_by_id(&conn, id).unwrap().work;
        assert_eq!(get(), None);

        set_work(&conn, id, work(Some("k"), None)).unwrap();
        assert_eq!(get().unwrap().category_id.as_deref(), Some("k"));
        assert_eq!(get().unwrap().minutes, None);

        // 카테고리 없이 시간만 — 이름 · 대가 구분은 카테고리에 딸린 값이라 남기지 않는다.
        set_work(&conn, id, work(None, Some(30))).unwrap();
        assert_eq!(get(), Some(DayWork { minutes: Some(30), ..Default::default() }));

        set_work(&conn, id, work(Some(" "), Some(0))).unwrap();
        assert_eq!(get(), None);
        set_work(&conn, id, work(Some("k"), Some(60))).unwrap();
        set_work(&conn, id, None).unwrap();
        assert_eq!(get(), None);
    }

    #[test]
    fn impossible_minutes_and_missing_lines_are_refused() {
        let conn = crate::daylog::tests::db();
        let id = crate::daylog::tests::line(&conn, "업무");
        assert_eq!(set_work(&conn, id, work(None, Some(1441))).unwrap_err().kind, "invalid");
        assert_eq!(set_work(&conn, 9999, work(None, Some(10))).unwrap_err().kind, "not_found");
    }
}
