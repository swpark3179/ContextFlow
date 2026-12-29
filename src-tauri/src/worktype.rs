//! 업무 유형 — 업무 리포트가 "어떤 종류의 일이 많았나" 를 셀 때 쓰는 이름과, 기간 전체를 읽는 질의.
//!
//! 업무량 카테고리(`worklog.rs`)만으로 세면 같은 카테고리 안의 서로 다른 일이 한 덩어리가 된다. 그래서 그 아래에
//! 유형을 하나 더 둔다. 이름은 AI 가 붙이고 사용자가 고친다 — 어느 쪽이 정했는지를 `source` 가 기억하고, **AI 는
//! 사용자가 정한 것을 덮지 않는다.**
//!
//! **유형은 업무 단위에 붙는다.** 같은 업무(폴더 + 서브업무, 자유 항목은 제목)를 여러 날 했으면 줄은 여럿이어도
//! 유형은 하나다. 저장은 줄마다 하지만(`daylog.rs` 의 `DDL_V6`) 정할 때는 그 업무의 줄 전부에 적고, 그 뒤에 생긴
//! 줄은 읽을 때 물려받는다. 그래서 이미 나눈 업무를 AI 에 다시 묻는 일이 없고, 주 · 월 · 연의 유형 이름이 서로 맞는다.
//!
//! 인라인 템플릿으로 남긴 줄은 다루지 않는다 — 문장이 같은 일이라 템플릿이 곧 유형이다(프런트가 그렇게 센다).

use std::collections::HashMap;

use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::daylog::{row_to_entry, DayEntry, DayLog, SELECT_COLS};
use crate::error::{AppError, Result};

/// 유형 이름의 상한. 표와 막대에 한 줄로 들어가야 한다.
const MAX_NAME: usize = 40;

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WorkType {
    pub id: i64,
    pub name: String,
}

/// 기간의 한 줄. 줄 자체에 업무 단위와 유형을 붙인다.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RangeRow {
    #[serde(flatten)]
    pub entry: DayEntry,
    /// 같은 업무인지 가르는 키. 뜻을 읽지 말고 같은지만 본다.
    pub unit: String,
    pub type_id: Option<i64>,
    /// `ai` · `user`.
    pub type_source: Option<String>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DayRange {
    /// 오래된 것부터.
    pub rows: Vec<RangeRow>,
    /// 이 Vault 에서 쓰고 있는 유형 전부 — 기간 밖의 것도 있다(이름을 맞추려고 AI 에 함께 준다).
    pub types: Vec<WorkType>,
}

/// 유형을 정할 업무 하나. 그 업무의 줄 아무거나 하나로 가리킨다.
#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TypeAssign {
    pub entry_id: i64,
    /// 없거나 비었으면 미분류로 되돌린다.
    #[serde(default)]
    pub name: Option<String>,
}

/// 업무 단위 키. 제목은 앞뒤 공백만 뗀다 — 비슷한 제목을 같은 일로 묶는 것은 유형의 몫이다.
fn unit_of(tpl: Option<&str>, folder: Option<&str>, sub: &str, title: &str) -> String {
    match (tpl, folder) {
        (Some(id), _) => format!("tpl:{id}"),
        (None, Some(folder)) => format!("task:{folder}\n{sub}"),
        (None, None) => format!("free:{}", title.trim()),
    }
}

fn unit_of_entry(e: &DayEntry) -> String {
    unit_of(e.tpl_id.as_deref(), e.folder.as_deref(), e.sub.as_deref().unwrap_or(""), &e.title)
}

/// 업무 단위 → 유형. 한 업무의 줄들이 서로 다른 유형을 들고 있으면(제목을 고쳐 두 업무가 하나가 됐다) 사용자가 정한
/// 것, 그다음 나중에 정한 것이 이긴다.
fn unit_types(conn: &Connection, vault: &str) -> Result<HashMap<String, (i64, String)>> {
    let mut stmt = conn.prepare(
        "SELECT e.folder, e.sub, e.title, t.type_id, t.source
         FROM entry_types t JOIN entries e ON e.id = t.entry_id
         WHERE e.vault_root = ?1 AND e.tpl_id IS NULL
         ORDER BY t.source = 'user', t.updated_at, t.entry_id",
    )?;
    let rows = stmt.query_map([vault], |r| {
        let (folder, sub, title): (Option<String>, String, String) = (r.get(0)?, r.get(1)?, r.get(2)?);
        Ok((unit_of(None, folder.as_deref(), &sub, &title), (r.get(3)?, r.get(4)?)))
    })?;
    Ok(rows.collect::<rusqlite::Result<HashMap<_, _>>>()?)
}

/// 줄이 하나라도 붙어 있는 유형. 업무를 지워 아무도 쓰지 않게 된 이름은 내보내지 않는다.
fn list_types(conn: &Connection, vault: &str) -> Result<Vec<WorkType>> {
    let mut stmt = conn.prepare(
        "SELECT id, name FROM work_types w
         WHERE vault_root = ?1
           AND EXISTS (SELECT 1 FROM entry_types t JOIN entries e ON e.id = t.entry_id WHERE t.type_id = w.id)
         ORDER BY name",
    )?;
    let rows = stmt.query_map([vault], |r| Ok(WorkType { id: r.get(0)?, name: r.get(1)? }))?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

fn read_range(conn: &Connection, vault: &str, from: &str, to: &str) -> Result<DayRange> {
    let types = unit_types(conn, vault)?;
    let sql = format!(
        "SELECT {SELECT_COLS} FROM entries WHERE vault_root = ?1 AND day >= ?2 AND day <= ?3 ORDER BY day, seq"
    );
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = Vec::new();
    for entry in stmt.query_map((vault, from, to), row_to_entry)? {
        let entry = entry?;
        let unit = unit_of_entry(&entry);
        let (type_id, type_source) = types.get(&unit).cloned().unzip();
        rows.push(RangeRow { entry, unit, type_id, type_source });
    }
    Ok(DayRange { rows, types: list_types(conn, vault)? })
}

/// 줄바꿈 · 겹친 공백을 하나로. 비면 `None`.
fn clean_name(name: &str) -> Option<String> {
    let s = name.split_whitespace().collect::<Vec<_>>().join(" ");
    let s: String = s.chars().take(MAX_NAME).collect();
    let s = s.trim().to_string();
    (!s.is_empty()).then_some(s)
}

/// 이름의 유형 id. 없으면 만든다. 대소문자만 다른 이름은 같은 유형이다(`COLLATE NOCASE`).
fn type_id(conn: &Connection, vault: &str, name: &str, now: &str) -> Result<i64> {
    let found = conn
        .query_row("SELECT id FROM work_types WHERE vault_root = ?1 AND name = ?2", (vault, name), |r| r.get(0))
        .optional()?;
    if let Some(id) = found {
        return Ok(id);
    }
    conn.execute(
        "INSERT INTO work_types (vault_root, name, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)",
        (vault, name, now),
    )?;
    Ok(conn.last_insert_rowid())
}

/// 아무 줄도 가리키지 않는 유형을 지운다 — 옮기고 합친 뒤에 빈 이름이 어휘에 남아 AI 에 계속 실리지 않게.
fn prune(conn: &Connection, vault: &str) -> Result<()> {
    conn.execute(
        "DELETE FROM work_types WHERE vault_root = ?1 AND id NOT IN (SELECT type_id FROM entry_types)",
        [vault],
    )?;
    Ok(())
}

/// 업무마다 유형을 정한다. 바뀐 **업무 수**를 돌려준다.
///
/// 그사이 지워진 줄은 건너뛴다 — 분류는 몇 분이 걸릴 수 있고, 줄 하나가 없어졌다고 나머지를 버릴 까닭이 없다.
fn assign(conn: &mut Connection, vault: &str, items: &[TypeAssign], source: &str) -> Result<usize> {
    if source != "ai" && source != "user" {
        return Err(AppError::new("invalid", format!("알 수 없는 분류 출처입니다: {source}")));
    }
    let mut members: HashMap<String, Vec<i64>> = HashMap::new();
    let mut unit_by_id: HashMap<i64, String> = HashMap::new();
    {
        let mut stmt = conn.prepare("SELECT id, tpl_id, folder, sub, title FROM entries WHERE vault_root = ?1")?;
        let rows = stmt.query_map([vault], |r| {
            let tpl: Option<String> = r.get(1)?;
            let folder: Option<String> = r.get(2)?;
            let (sub, title): (String, String) = (r.get(3)?, r.get(4)?);
            Ok((r.get::<_, i64>(0)?, unit_of(tpl.as_deref(), folder.as_deref(), &sub, &title)))
        })?;
        for row in rows {
            let (id, unit) = row?;
            members.entry(unit.clone()).or_default().push(id);
            unit_by_id.insert(id, unit);
        }
    }
    let fixed = unit_types(conn, vault)?;
    let now = crate::vault::now_stamp();
    let tx = conn.transaction()?;
    let mut changed = 0;
    for item in items {
        let Some(unit) = unit_by_id.get(&item.entry_id) else { continue };
        if unit.starts_with("tpl:") {
            return Err(AppError::new("invalid", "인라인 템플릿으로 남긴 기록은 템플릿이 곧 업무 유형입니다"));
        }
        if source == "ai" && fixed.get(unit).is_some_and(|(_, by)| by == "user") {
            continue;
        }
        let ids = &members[unit];
        match item.name.as_deref().and_then(clean_name) {
            Some(name) => {
                let type_id = type_id(&tx, vault, &name, &now)?;
                for id in ids {
                    tx.execute(
                        "INSERT INTO entry_types (entry_id, type_id, source, updated_at) VALUES (?1, ?2, ?3, ?4)
                         ON CONFLICT(entry_id) DO UPDATE SET
                           type_id = excluded.type_id, source = excluded.source, updated_at = excluded.updated_at",
                        (id, type_id, source, &now),
                    )?;
                }
            }
            None => {
                for id in ids {
                    tx.execute("DELETE FROM entry_types WHERE entry_id = ?1", [id])?;
                }
            }
        }
        changed += 1;
    }
    prune(&tx, vault)?;
    tx.commit()?;
    Ok(changed)
}

/// `from` 유형의 줄을 모두 `to` 로 옮기고 `from` 을 지운다.
fn merge(conn: &Connection, from: i64, to: i64) -> Result<()> {
    conn.execute("UPDATE entry_types SET type_id = ?2 WHERE type_id = ?1", (from, to))?;
    conn.execute("DELETE FROM work_types WHERE id = ?1", [from])?;
    Ok(())
}

/// 이름을 바꾼다. 이미 있는 이름이면 그 유형으로 합친다. 남은 유형을 돌려준다.
fn rename(conn: &mut Connection, vault: &str, id: i64, name: &str) -> Result<WorkType> {
    let name = clean_name(name).ok_or_else(|| AppError::new("invalid", "업무 유형의 이름을 적어 주세요"))?;
    let tx = conn.transaction()?;
    let known: Option<i64> = tx
        .query_row("SELECT id FROM work_types WHERE id = ?1 AND vault_root = ?2", (id, vault), |r| r.get(0))
        .optional()?;
    if known.is_none() {
        return Err(AppError::new("not_found", "없는 업무 유형입니다"));
    }
    let other: Option<i64> = tx
        .query_row(
            "SELECT id FROM work_types WHERE vault_root = ?1 AND name = ?2 AND id <> ?3",
            (vault, &name, id),
            |r| r.get(0),
        )
        .optional()?;
    let kept = match other {
        Some(to) => {
            merge(&tx, id, to)?;
            tx.query_row("SELECT id, name FROM work_types WHERE id = ?1", [to], |r| {
                Ok(WorkType { id: r.get(0)?, name: r.get(1)? })
            })?
        }
        None => {
            tx.execute(
                "UPDATE work_types SET name = ?2, updated_at = ?3 WHERE id = ?1",
                (id, &name, crate::vault::now_stamp()),
            )?;
            WorkType { id, name }
        }
    };
    tx.commit()?;
    Ok(kept)
}

/// Vault 가 다른 자리로 되살아났을 때(`daylog::rebase_vault`) 유형의 키도 옮긴다. 새 자리에 같은 이름이 이미 있으면
/// 합친다 — 그냥 바꾸면 `UNIQUE (vault_root, name)` 에 걸려 복원 전체가 멈춘다.
pub(crate) fn rebase(conn: &Connection, old: &str, new: &str) -> Result<()> {
    let twins: Vec<(i64, i64)> = {
        let mut stmt = conn.prepare(
            "SELECT a.id, b.id FROM work_types a JOIN work_types b ON b.name = a.name
             WHERE a.vault_root = ?1 AND b.vault_root = ?2",
        )?;
        let rows = stmt.query_map((old, new), |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    for (from, to) in twins {
        merge(conn, from, to)?;
    }
    conn.execute("UPDATE work_types SET vault_root = ?2 WHERE vault_root = ?1", (old, new))?;
    Ok(())
}

// ---------------------------------------------------------------------------
// 커맨드
// ---------------------------------------------------------------------------

/// 기간의 기록 전부(양끝 포함)와 업무 유형. 본문까지 싣는다 — 리포트가 그것을 읽는다.
#[tauri::command]
pub fn day_range(log: tauri::State<'_, DayLog>, vault: String, from: String, to: String) -> Result<DayRange> {
    log.with(|conn| read_range(conn, &vault, &from, &to))
}

/// 업무마다 유형을 정한다. `source` 가 `ai` 면 사용자가 정한 업무는 건너뛴다. 바뀐 업무 수를 돌려준다.
#[tauri::command]
pub fn assign_work_types(
    log: tauri::State<'_, DayLog>,
    vault: String,
    items: Vec<TypeAssign>,
    source: String,
) -> Result<usize> {
    log.with(|conn| assign(conn, &vault, &items, &source))
}

/// 유형의 이름을 바꾼다(이미 있는 이름이면 합친다). 남은 유형을 돌려준다.
#[tauri::command]
pub fn rename_work_type(log: tauri::State<'_, DayLog>, vault: String, id: i64, name: String) -> Result<WorkType> {
    log.with(|conn| rename(conn, &vault, id, &name))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daylog::tests::{add, db};

    const V: &str = "/vault";
    const ALL: (&str, &str) = ("2026-01-01", "2026-12-31");

    fn set(conn: &mut Connection, id: i64, name: &str, source: &str) -> usize {
        assign(conn, V, &[TypeAssign { entry_id: id, name: Some(name.into()) }], source).unwrap()
    }

    fn range(conn: &Connection) -> DayRange {
        read_range(conn, V, ALL.0, ALL.1).unwrap()
    }

    /// 줄 id → 유형 이름.
    fn name_of(conn: &Connection, id: i64) -> Option<String> {
        let r = range(conn);
        let t = r.rows.iter().find(|x| x.entry.id == id).unwrap().type_id?;
        Some(r.types.iter().find(|x| x.id == t).unwrap().name.clone())
    }

    #[test]
    fn a_range_is_inclusive_oldest_first_and_only_this_vault() {
        let conn = db();
        add(&conn, V, "2026-09-10", Some("/t/a"), None, "a");
        add(&conn, V, "2026-09-12", Some("/t/b"), None, "b");
        add(&conn, V, "2026-09-11", None, None, "c");
        add(&conn, V, "2026-09-13", None, None, "밖");
        add(&conn, "/other", "2026-09-11", None, None, "남");
        let got = read_range(&conn, V, "2026-09-10", "2026-09-12").unwrap();
        let titles: Vec<&str> = got.rows.iter().map(|r| r.entry.title.as_str()).collect();
        assert_eq!(titles, ["a", "c", "b"]);
        assert!(got.types.is_empty() && got.rows.iter().all(|r| r.type_id.is_none()));
    }

    #[test]
    fn a_unit_is_the_task_with_its_sub_or_the_trimmed_title() {
        let conn = db();
        add(&conn, V, "2026-09-10", Some("/t/a"), None, "a");
        add(&conn, V, "2026-09-11", Some("/t/a"), None, "이름이 바뀐 a");
        add(&conn, V, "2026-09-11", Some("/t/a"), Some("1단계.md"), "a › 1단계");
        add(&conn, V, "2026-09-11", None, None, "회의");
        add(&conn, V, "2026-09-12", None, None, " 회의 ");
        let units: Vec<String> = range(&conn).rows.into_iter().map(|r| r.unit).collect();
        assert_eq!(units[0], units[1]);
        assert_ne!(units[1], units[2]);
        assert_eq!(units[3], units[4]);
    }

    #[test]
    fn a_type_covers_every_line_of_the_unit_and_later_lines_inherit_it() {
        let mut conn = db();
        let a = add(&conn, V, "2026-09-10", Some("/t/a"), None, "a");
        let b = add(&conn, V, "2026-09-11", Some("/t/a"), None, "a");
        assert_eq!(set(&mut conn, a, "성능 개선", "ai"), 1);
        assert_eq!(name_of(&conn, b).as_deref(), Some("성능 개선"));
        // 나중에 다시 손댄 날의 줄 — 저장된 것이 없어도 물려받는다.
        let c = add(&conn, V, "2026-10-01", Some("/t/a"), None, "a");
        assert_eq!(name_of(&conn, c).as_deref(), Some("성능 개선"));
        assert_eq!(range(&conn).rows[2].type_source.as_deref(), Some("ai"));
    }

    #[test]
    fn ai_never_overwrites_what_the_user_chose() {
        let mut conn = db();
        let a = add(&conn, V, "2026-09-10", Some("/t/a"), None, "a");
        set(&mut conn, a, "장애 대응", "user");
        assert_eq!(set(&mut conn, a, "잡무", "ai"), 0);
        assert_eq!(name_of(&conn, a).as_deref(), Some("장애 대응"));
        // 물려받은 줄로 가리켜도 마찬가지다.
        let b = add(&conn, V, "2026-09-11", Some("/t/a"), None, "a");
        assert_eq!(set(&mut conn, b, "잡무", "ai"), 0);
        // 버려진 이름이 어휘에 남지 않는다.
        assert_eq!(range(&conn).types.len(), 1);
        // 사용자는 다시 고칠 수 있다.
        assert_eq!(set(&mut conn, b, "운영", "user"), 1);
        assert_eq!(name_of(&conn, a).as_deref(), Some("운영"));
    }

    #[test]
    fn names_are_cleaned_and_reused_without_case() {
        let mut conn = db();
        let a = add(&conn, V, "2026-09-10", None, None, "a");
        let b = add(&conn, V, "2026-09-10", None, None, "b");
        set(&mut conn, a, "  API \n 설계 ", "ai");
        set(&mut conn, b, "api 설계", "ai");
        let r = range(&conn);
        assert_eq!(r.types.iter().map(|t| t.name.as_str()).collect::<Vec<_>>(), ["API 설계"]);
        assert_eq!(r.rows[0].type_id, r.rows[1].type_id);
    }

    #[test]
    fn a_blank_name_returns_the_unit_to_unclassified_and_drops_the_empty_type() {
        let mut conn = db();
        let a = add(&conn, V, "2026-09-10", None, None, "a");
        set(&mut conn, a, "분석", "user");
        assert_eq!(assign(&mut conn, V, &[TypeAssign { entry_id: a, name: None }], "user").unwrap(), 1);
        assert_eq!(range(&conn).rows[0].type_id, None);
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM work_types", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0);
    }

    #[test]
    fn missing_lines_are_skipped_and_inline_lines_are_refused() {
        let mut conn = db();
        let a = add(&conn, V, "2026-09-10", None, None, "a");
        let items = [
            TypeAssign { entry_id: 9999, name: Some("분석".into()) },
            TypeAssign { entry_id: a, name: Some("분석".into()) },
        ];
        assert_eq!(assign(&mut conn, V, &items, "ai").unwrap(), 1);

        conn.execute("UPDATE entries SET tpl_id = 'tpl-1' WHERE id = ?1", [a]).unwrap();
        let err = assign(&mut conn, V, &[TypeAssign { entry_id: a, name: Some("x".into()) }], "user").unwrap_err();
        assert_eq!(err.kind, "invalid");
        // 템플릿 줄에는 유형을 붙여 내보내지 않는다.
        let r = range(&conn);
        assert_eq!((r.rows[0].unit.as_str(), r.rows[0].type_id), ("tpl:tpl-1", None));
        assert_eq!(assign(&mut conn, V, &[], "로봇").unwrap_err().kind, "invalid");
    }

    #[test]
    fn renaming_onto_another_name_merges_the_two() {
        let mut conn = db();
        let a = add(&conn, V, "2026-09-10", None, None, "a");
        let b = add(&conn, V, "2026-09-10", None, None, "b");
        set(&mut conn, a, "장애 분석", "ai");
        set(&mut conn, b, "장애 대응", "user");
        let types = range(&conn).types;
        let id = |name: &str| types.iter().find(|t| t.name == name).unwrap().id;

        let renamed = rename(&mut conn, V, id("장애 분석"), " 원인 분석 ").unwrap();
        assert_eq!(renamed, WorkType { id: id("장애 분석"), name: "원인 분석".into() });
        let kept = rename(&mut conn, V, renamed.id, "장애 대응").unwrap();
        assert_eq!(kept.id, id("장애 대응"));
        let r = range(&conn);
        assert_eq!(r.types, vec![kept.clone()]);
        assert!(r.rows.iter().all(|x| x.type_id == Some(kept.id)));

        assert_eq!(rename(&mut conn, V, 9999, "x").unwrap_err().kind, "not_found");
        assert_eq!(rename(&mut conn, V, kept.id, "  ").unwrap_err().kind, "invalid");
        assert_eq!(rename(&mut conn, "/other", kept.id, "x").unwrap_err().kind, "not_found");
    }

    #[test]
    fn a_type_nobody_uses_any_more_is_not_listed() {
        let mut conn = db();
        let a = add(&conn, V, "2026-09-10", None, None, "a");
        set(&mut conn, a, "분석", "ai");
        conn.execute("DELETE FROM entries WHERE id = ?1", [a]).unwrap();
        assert!(range(&conn).types.is_empty());
    }

    #[test]
    fn restoring_elsewhere_moves_the_types_and_merges_same_names() {
        let mut conn = db();
        let a = add(&conn, V, "2026-09-10", None, None, "a");
        set(&mut conn, a, "분석", "ai");
        let b = add(&conn, "/new", "2026-09-11", None, None, "b");
        assign(&mut conn, "/new", &[TypeAssign { entry_id: b, name: Some("분석".into()) }], "user").unwrap();

        crate::daylog::rebase_vault(&conn, V, "/new").unwrap();
        let r = read_range(&conn, "/new", ALL.0, ALL.1).unwrap();
        assert_eq!(r.types.len(), 1);
        assert!(r.rows.len() == 2 && r.rows.iter().all(|x| x.type_id == Some(r.types[0].id)));
        assert!(range(&conn).rows.is_empty());
    }
}
