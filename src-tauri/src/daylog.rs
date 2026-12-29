//! 오늘의 한일 — 날짜별로 쌓이는 영구 기록.
//!
//! **왜 이것만 DB 인가.** 이 앱의 진실의 원천은 Obsidian Vault 다(`vault.rs`). 업무
//! 메타데이터는 `index.md` frontmatter 에 있고 별도 DB 가 없다 — Obsidian 에 보이는 것이
//! 곧 앱에 보이는 것이라는 약속이다. 오늘의 한일만 그 밖에 산다. 이 목록이 담는 것은
//! "어느 날 어떤 업무를 손댔는가" 이고, 그것은 어느 한 업무의 속성이 아니라 **날짜를 축으로
//! 한 교차 기록**이다. 노트로 남기면 Vault 에 날짜 노트가 하루 한 장씩 쌓이고 지우는 손이
//! 하나 더 생기며, 업무 폴더 안에 넣으면 "9월 3일에 뭐 했지" 에 답하려고 폴더 전체를
//! 뒤져야 한다. 날짜로 묻는 질문에는 날짜로 색인된 저장소가 답한다.
//!
//! 파일은 `~/.contextflow/today.db` 다. Vault **밖**이라 Vault 를 갈아타도 기록이 남고,
//! 행마다 `vault_root` 를 들고 있어 지금 Vault 의 것만 골라 읽는다. 같은 이유로 Vault 를
//! 통째로 옮기면 그 기록은 다른 Vault 의 것으로 보인다 — 절대 경로를 키로 쓰는 대가다.
//!
//! 저장소를 못 열면 커맨드는 오류를 돌려준다. 삼키지 않는 이유는 부르는 자리마다 원하는
//! 것이 달라서다 — 업무를 손댈 때의 기록은 프런트가 조용히 흘리고(파일을 저장할 때마다
//! 경고가 뜨면 안 된다), 사용자가 직접 연 팝업에서는 실패가 보여야 한다. 연결은 실패해도
//! 캐시하지 않으므로 다음 호출이 다시 시도한다.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};

use rusqlite::{named_params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use crate::error::{AppError, Result};
use crate::worklog::DayWork;

const DB_FILE: &str = "today.db";

/// 스키마 버전. 컬럼을 늘릴 때는 이 값을 올리고 `migrate` 에 계단을 하나 더 붙인다.
const SCHEMA_VERSION: i64 = 6;

/// `folder` 에 붙은 부분 유니크 인덱스가 이 스키마의 핵심이다. "같은 날 같은 업무는 한
/// 줄" 규칙을 DB 제약으로 지키면서, 팝업에서 손으로 넣는 자유 항목(`folder IS NULL`)은
/// 몇 개든 공존하게 한다. `WHERE folder IS NOT NULL` 을 명시하는 것은 SQLite 가 유니크
/// 인덱스에서 NULL 을 서로 다른 값으로 보는 성질에 기대지 않으려는 것이다 — 의도를
/// 스키마에 적어 두면 읽는 사람이 헷갈리지 않는다.
const DDL_V1: &str = "
CREATE TABLE IF NOT EXISTS entries (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  day        TEXT    NOT NULL,
  vault_root TEXT    NOT NULL,
  folder     TEXT,
  title      TEXT    NOT NULL,
  body       TEXT    NOT NULL DEFAULT '',
  at         TEXT    NOT NULL,
  seq        INTEGER NOT NULL,
  created_at TEXT    NOT NULL,
  updated_at TEXT    NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS entries_day_folder
  ON entries(day, vault_root, folder) WHERE folder IS NOT NULL;
CREATE INDEX IF NOT EXISTS entries_day ON entries(vault_root, day);
";

/// v2 — v2.7.2 까지 있던 i-WMS 자동 입력의 표. 기능은 없앴고 이제 **쓰지도 읽지도 않는다**(v5 가 한 번 옮겨
/// 온다). 그때의 이력이라 지우지 않고 둔다. 새 DB 에도 만드는 것은 계단을 하나로 두려는 것뿐이다.
const DDL_V2: &str = "
CREATE TABLE IF NOT EXISTS iwms_marks (
  entry_id   INTEGER PRIMARY KEY,
  price      TEXT    NOT NULL CHECK (price IN ('O', 'N')),
  updated_at TEXT    NOT NULL
);
CREATE TABLE IF NOT EXISTS iwms_pushes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  commit_id   TEXT    NOT NULL,
  entry_id    INTEGER,
  day         TEXT    NOT NULL,
  title       TEXT    NOT NULL,
  ci_key      TEXT    NOT NULL,
  ci_name     TEXT    NOT NULL,
  wbsid       TEXT    NOT NULL,
  task        TEXT    NOT NULL,
  price       TEXT    NOT NULL,
  minutes     INTEGER NOT NULL,
  note        TEXT    NOT NULL,
  pushed_at   TEXT    NOT NULL,
  undone_at   TEXT,
  before_json TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS iwms_pushes_day ON iwms_pushes(day);
CREATE INDEX IF NOT EXISTS iwms_pushes_commit ON iwms_pushes(commit_id);
";

/// v3 — 인라인 템플릿.
///
/// "DNS 서버에 {도메인} 을 {IP} 에 맵핑" 처럼 값만 바뀌는 짧은 일을 업무 · 문서 없이 한 줄로 기록하고 건수를
/// 쌓는다. 템플릿은 Vault 별로(`vault_root`) 두고, **기록은 오늘의 한일 줄 그대로**다 — 자유 항목(`folder` 없음)에
/// 템플릿 id 와 칸 값(`vals_json`)이 붙은 것. 그래서 도크 · 날짜 팝업 · 되돌리기를 그대로 탄다.
/// 칸(placeholder)은 패턴 문자열에서 프런트가 읽는다(`src/lib/inline.ts`) — DB 는 패턴을 그대로 들고만 있다.
const DDL_V3: &str = "
CREATE TABLE IF NOT EXISTS inline_templates (
  id         TEXT    PRIMARY KEY,
  vault_root TEXT    NOT NULL,
  name       TEXT    NOT NULL,
  pattern    TEXT    NOT NULL,
  category   TEXT,
  iwms_key   TEXT,
  minutes    INTEGER NOT NULL DEFAULT 10,
  archived   INTEGER NOT NULL DEFAULT 0,
  sort       INTEGER NOT NULL DEFAULT 0,
  created_at TEXT    NOT NULL,
  updated_at TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS inline_templates_vault ON inline_templates(vault_root);
ALTER TABLE entries ADD COLUMN tpl_id TEXT;
ALTER TABLE entries ADD COLUMN vals_json TEXT;
CREATE INDEX IF NOT EXISTS entries_tpl ON entries(vault_root, tpl_id) WHERE tpl_id IS NOT NULL;
";

/// v4 — 서브업무 줄.
///
/// 업무 보드에서 서브업무 카드를 [오늘의 한일로 등록] 하면 그 서브업무가 **따로 한 줄**이 되고, 부모 업무 폴더에
/// 연결된다(누르면 그 업무가 열린다). 그래서 "같은 날 같은 업무는 한 줄" 규칙의 키에 `sub`(업무 폴더 안 경로)를
/// 더한다. 업무 줄은 `sub = ''` 이라 지금까지처럼 접히고, 서브업무 줄은 서브업무마다 하나씩 공존한다. NULL 이 아니라
/// 빈 문자열인 것은 유니크 인덱스가 NULL 을 서로 다른 값으로 보기 때문이다 — 업무 줄이 다시 접히지 않게 된다.
const DDL_V4: &str = "
ALTER TABLE entries ADD COLUMN sub TEXT NOT NULL DEFAULT '';
DROP INDEX IF EXISTS entries_day_folder;
CREATE UNIQUE INDEX IF NOT EXISTS entries_day_folder_sub
  ON entries(day, vault_root, folder, sub) WHERE folder IS NOT NULL;
";

/// v5 — 줄마다 정한 업무량 카테고리 · 수행시간(`worklog.rs`). 행이 없으면 `미정` 이다.
///
/// `entries` 의 열이 아니라 따로 둔 표인 것은 업무를 다시 손대 줄이 접힐 때(`insert_line` 의 upsert) 정해 둔 값이
/// 휩쓸리지 않게 하려는 것이다. 이름 · 대가 구분은 고를 때의 사본이라 카테고리를 지워도 기록에 남는다.
///
/// 되돌리지 않은 옛 i-WMS 입력 이력에서 카테고리(분이 가장 많은 것)와 분(합)을 한 번 옮겨 온다. 대가 구분만 골라
/// 두었던 줄(`iwms_marks`)은 카테고리가 없으므로 `미정` 으로 남는다.
const DDL_V5: &str = "
CREATE TABLE IF NOT EXISTS day_work (
  entry_id      INTEGER PRIMARY KEY,
  category_id   TEXT,
  category_name TEXT    NOT NULL DEFAULT '',
  price         TEXT    CHECK (price IN ('O', 'N')),
  minutes       INTEGER,
  updated_at    TEXT    NOT NULL
);
INSERT OR IGNORE INTO day_work (entry_id, category_id, category_name, price, minutes, updated_at)
SELECT entry_id, category, task, price, total, pushed_at FROM (
  SELECT p.entry_id, p.ci_key || '|' || p.wbsid AS category, MAX(p.task) AS task, MAX(p.price) AS price,
         MAX(p.pushed_at) AS pushed_at,
         SUM(SUM(p.minutes)) OVER (PARTITION BY p.entry_id) AS total,
         ROW_NUMBER() OVER (PARTITION BY p.entry_id ORDER BY SUM(p.minutes) DESC, MAX(p.id) DESC) AS rank
  FROM iwms_pushes p JOIN entries e ON e.id = p.entry_id
  WHERE p.undone_at IS NULL AND p.price IN ('O', 'N')
  GROUP BY p.entry_id, p.ci_key, p.wbsid
) WHERE rank = 1;
";

/// v6 — 업무 유형(`worktype.rs`). 업무 리포트가 "어떤 종류의 일이 많았나" 를 셀 때 쓰는 이름이다.
///
/// 유형은 Vault 의 어휘다 — 카테고리에 매이지 않아, 같은 유형이 여러 카테고리에 걸쳐 있을 수 있다. `entry_types` 를
/// 업무가 아니라 **줄마다** 두는 것은 업무 폴더가 옮겨지거나 이름이 바뀌어도(`relocate`) 따로 따라갈 것이 없게
/// 하려는 것이다. 같은 업무의 새 줄은 읽을 때 물려받는다. 인라인 템플릿 줄은 템플릿이 곧 유형이라 여기 없다.
const DDL_V6: &str = "
CREATE TABLE IF NOT EXISTS work_types (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  vault_root TEXT    NOT NULL,
  name       TEXT    NOT NULL COLLATE NOCASE,
  created_at TEXT    NOT NULL,
  updated_at TEXT    NOT NULL,
  UNIQUE (vault_root, name)
);
CREATE TABLE IF NOT EXISTS entry_types (
  entry_id   INTEGER PRIMARY KEY,
  type_id    INTEGER NOT NULL,
  source     TEXT    NOT NULL CHECK (source IN ('ai', 'user')),
  updated_at TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS entry_types_type ON entry_types(type_id);
";

/// 기록 한 줄. `folder` 가 `None` 이면 업무와 연결되지 않은 자유 항목이라 눌러 갈 곳이 없다.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DayEntry {
    pub id: i64,
    pub day: String,
    pub folder: Option<String>,
    pub title: String,
    pub body: String,
    pub at: String,
    /// 인라인 템플릿으로 남긴 줄이면 그 템플릿 id.
    pub tpl_id: Option<String>,
    /// 인라인 템플릿의 칸 값 `{칸 이름: 값}`.
    pub vals: Option<serde_json::Value>,
    /// 서브업무 줄이면 업무 폴더 안 경로(`folder` 는 부모 업무). 업무 줄 · 자유 항목은 `None`.
    pub sub: Option<String>,
    /// 정해 둔 카테고리 · 수행시간. 아직이면 `None`.
    pub work: Option<DayWork>,
}

/// 업무 · 서브업무마다 기준일 이전의 가장 최근 기록 날짜 — 업무 보드의 "지난 한일" 표시용.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LastDay {
    pub folder: String,
    /// 업무 줄이면 `None`.
    pub sub: Option<String>,
    pub day: String,
}

/// 인라인 템플릿 하나.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct InlineTemplate {
    /// 비어 있으면 저장할 때 만든다.
    pub id: String,
    pub name: String,
    /// `DNS 서버에 {도메인} 을 {IP:ip} 에 맵핑`.
    pub pattern: String,
    /// ContextFlow 카테고리(`인프라/DNS`) — 업무량 카테고리의 매핑 · 통계 묶음에 쓴다.
    pub category: Option<String>,
    /// 고정할 업무량 카테고리의 id. 없으면 카테고리 매핑을 따른다. DB 열 이름은 옛 `iwms_key` 그대로다.
    pub work_category: Option<String>,
    /// 건당 기본 수행시간(분). 0 이면 정하지 않는다.
    pub minutes: i64,
    pub archived: bool,
    pub sort: i64,
}

/// 템플릿 · 날짜별 건수.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct InlineCount {
    pub tpl_id: String,
    pub day: String,
    pub count: i64,
}

/// 팝업 왼쪽의 날짜 목록용. 본문까지 끌고 오지 않는다.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DaySummary {
    pub day: String,
    pub count: i64,
}

/// `localStorage` 시절의 한 줄. 1회 이관에만 쓴다.
#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ImportRow {
    #[serde(default)]
    pub folder: Option<String>,
    pub title: String,
    #[serde(default)]
    pub at: String,
}

// ---------------------------------------------------------------------------
// 커넥션
// ---------------------------------------------------------------------------

/// 앱이 하나 들고 있는 커넥션. `RunRegistry`(`run.rs`) 와 같은 자리에 같은 방식으로 산다.
#[derive(Default)]
pub struct DayLog {
    /// 아직 열지 않았거나 열기에 실패했으면 `None`. 파일은 첫 사용 때 생긴다 — 이 기능을
    /// 쓰지 않는 사용자의 홈에 빈 DB 를 만들어 두지 않는다.
    conn: Mutex<Option<Connection>>,
    /// 백업에서 되살리는 동안(`backup.rs`) — 파일을 바꿔 끼우는 사이에 다른 호출이 옛 DB 를 다시 열지 않게 막는다.
    paused: AtomicBool,
}

impl DayLog {
    /// 뮤텍스 중독을 흡수한다. 한 번 poisoned 되면 기록 경로가 영구히 죽으므로
    /// `.unwrap()` 은 쓰지 않는다 — `run.rs` 의 `RunRegistry::lock` 과 같은 이유다.
    fn lock(&self) -> MutexGuard<'_, Option<Connection>> {
        self.conn.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// 열려 있지 않으면 열고 스키마를 맞춘 뒤 넘겨준다. 열기에 실패한 것은 캐시하지
    /// 않으므로(=`None` 으로 남으므로) 다음 호출이 다시 시도한다.
    pub(crate) fn with<T>(&self, f: impl FnOnce(&mut Connection) -> Result<T>) -> Result<T> {
        let mut guard = self.lock();
        // 잠금을 쥔 뒤에 본다 — `pause` 도 잠금 안에서 바꾸므로 그 사이에 끼어든 호출이 연결을 다시 열 수 없다.
        if self.paused.load(Ordering::SeqCst) {
            return Err(AppError::new("db", "백업에서 되살리는 중이라 기록할 수 없습니다"));
        }
        if guard.is_none() {
            *guard = Some(open(db_path()?)?);
        }
        match guard.as_mut() {
            Some(conn) => f(conn),
            // `open` 이 성공했으면 여기 올 수 없다. 그래도 패닉 대신 오류로 돌려준다.
            None => Err(AppError::new("db", "기록 저장소를 열지 못했습니다")),
        }
    }

    /// 연결을 닫고 `resume` 까지 새로 열지 않는다. 복원이 `today.db` 를 옮기고 새 것을 놓는 동안 쓴다 —
    /// Windows 는 열린 파일을 옮기지 못하고, 열린 채로 두면 복원 뒤에도 옛 파일을 계속 읽는다.
    pub(crate) fn pause(&self) {
        let mut guard = self.lock();
        self.paused.store(true, Ordering::SeqCst);
        *guard = None;
    }

    /// 다음 호출이 (새로 놓인) 파일을 다시 연다.
    pub(crate) fn resume(&self) {
        let _guard = self.lock();
        self.paused.store(false, Ordering::SeqCst);
    }
}

fn db_path() -> Result<PathBuf> {
    let dir = crate::app_home().map_err(AppError::io)?;
    std::fs::create_dir_all(&dir)?;
    Ok(dir.join(DB_FILE))
}

fn open(path: PathBuf) -> Result<Connection> {
    let conn = Connection::open(path)?;
    // WAL 은 읽기가 쓰기를 막지 않게 한다. `pragma_update` 대신 batch 인 이유는
    // `journal_mode` 가 값을 한 줄 돌려주는 pragma 라 execute 계열이 거부하기 때문이다.
    conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;")?;
    migrate(&conn)?;
    Ok(conn)
}

pub(crate) fn migrate(conn: &Connection) -> Result<()> {
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version >= SCHEMA_VERSION {
        return Ok(());
    }
    if version < 1 {
        conn.execute_batch(DDL_V1)?;
    }
    if version < 2 {
        conn.execute_batch(DDL_V2)?;
    }
    if version < 3 {
        conn.execute_batch(DDL_V3)?;
    }
    if version < 4 {
        conn.execute_batch(DDL_V4)?;
    }
    if version < 5 {
        conn.execute_batch(DDL_V5)?;
    }
    if version < 6 {
        conn.execute_batch(DDL_V6)?;
    }
    // pragma 는 바인딩을 받지 않는다. 값이 코드 안의 상수라 문자열 조립이 안전하다.
    conn.execute_batch(&format!("PRAGMA user_version = {SCHEMA_VERSION}"))?;
    Ok(())
}

// ---------------------------------------------------------------------------
// 쿼리
// ---------------------------------------------------------------------------

/// 업무량은 다른 표에 있어 하위 질의로 붙인다 — `RETURNING` 에는 JOIN 을 쓸 수 없는데, 다시 접힌 줄 · 고친 줄도
/// 정해 둔 값을 그대로 들고 돌아가야 한다.
pub(crate) const SELECT_COLS: &str = "id, day, folder, title, body, at, tpl_id, vals_json, sub,
  (SELECT json_object('categoryId', w.category_id, 'categoryName', w.category_name, 'price', w.price, 'minutes', w.minutes)
     FROM day_work w WHERE w.entry_id = entries.id)";

pub(crate) fn row_to_entry(row: &Row<'_>) -> rusqlite::Result<DayEntry> {
    let vals: Option<String> = row.get(7)?;
    Ok(DayEntry {
        id: row.get(0)?,
        day: row.get(1)?,
        folder: row.get(2)?,
        title: row.get(3)?,
        body: row.get(4)?,
        at: row.get(5)?,
        tpl_id: row.get(6)?,
        vals: vals.and_then(|v| serde_json::from_str(&v).ok()),
        sub: row.get::<_, Option<String>>(8)?.filter(|s| !s.is_empty()),
        work: row.get::<_, Option<String>>(9)?.and_then(|w| serde_json::from_str(&w).ok()),
    })
}

pub(crate) fn entry_by_id(conn: &Connection, id: i64) -> Result<DayEntry> {
    conn.query_row(&format!("SELECT {SELECT_COLS} FROM entries WHERE id = ?1"), [id], row_to_entry)
        .optional()?
        .ok_or_else(|| AppError::new("not_found", "이미 지워진 기록입니다"))
}

/// 줄과 그 줄의 업무량 · 유형을 함께 지운다.
fn delete_entry(conn: &Connection, id: i64) -> Result<()> {
    conn.execute("DELETE FROM entries WHERE id = ?1", [id])?;
    conn.execute("DELETE FROM day_work WHERE entry_id = ?1", [id])?;
    conn.execute("DELETE FROM entry_types WHERE entry_id = ?1", [id])?;
    Ok(())
}

/// 업무 한 줄을 그날의 기록에 올린다.
///
/// `folder` 가 있으면 `(day, vault_root, folder)` 로 접히고 `at` 과 `seq` 만 새로 적힌다 —
/// 한 업무를 열 번 고친 날의 기록이 열 줄이 되면 읽을 수 없다. `seq` 를 그날의 최댓값 +1 로
/// 올리므로 다시 건드린 업무가 맨 위로 온다.
///
/// `body` 가 `None` 이면 **기존 본문을 건드리지 않는다**. 업무를 다시 손댔다는 이유로
/// 팝업에서 적어 둔 내용이 지워지면 안 된다.
fn insert_entry(
    conn: &Connection,
    vault: &str,
    day: &str,
    at: &str,
    folder: Option<&str>,
    title: &str,
    body: Option<&str>,
) -> Result<DayEntry> {
    insert_line(conn, vault, day, at, folder, None, title, body)
}

/// `insert_entry` 에 서브업무 경로를 더한 것. `sub` 는 `folder` 가 있을 때만 뜻이 있다 — 자유 항목에 붙은 `sub` 는
/// 버린다. 접히는 키가 `(day, vault_root, folder, sub)` 라 같은 업무의 업무 줄과 서브업무 줄은 따로 산다.
#[allow(clippy::too_many_arguments)]
fn insert_line(
    conn: &Connection,
    vault: &str,
    day: &str,
    at: &str,
    folder: Option<&str>,
    sub: Option<&str>,
    title: &str,
    body: Option<&str>,
) -> Result<DayEntry> {
    let now = crate::vault::now_stamp();
    let sub = match folder {
        Some(_) => sub.map(str::trim).unwrap_or(""),
        None => "",
    };
    let sql = format!(
        "INSERT INTO entries (day, vault_root, folder, sub, title, body, at, seq, created_at, updated_at)
         VALUES (
           :day, :vault, :folder, :sub, :title, COALESCE(:body, ''), :at,
           (SELECT IFNULL(MAX(seq), 0) + 1 FROM entries WHERE vault_root = :vault AND day = :day),
           :now, :now
         )
         ON CONFLICT(day, vault_root, folder, sub) WHERE folder IS NOT NULL DO UPDATE SET
           title      = excluded.title,
           body       = COALESCE(:body, entries.body),
           at         = excluded.at,
           seq        = excluded.seq,
           updated_at = excluded.updated_at
         RETURNING {SELECT_COLS}"
    );
    let entry = conn.query_row(
        &sql,
        named_params! {
            ":day": day,
            ":vault": vault,
            ":folder": folder,
            ":sub": sub,
            ":title": title,
            ":body": body,
            ":at": at,
            ":now": now,
        },
        row_to_entry,
    )?;
    Ok(entry)
}

/// 업무 · 서브업무마다 `before` 이전 가장 최근의 기록 날짜. 자유 항목은 뺀다.
fn last_days(conn: &Connection, vault: &str, before: &str) -> Result<Vec<LastDay>> {
    let mut stmt = conn.prepare(
        "SELECT folder, sub, MAX(day) FROM entries
         WHERE vault_root = ?1 AND folder IS NOT NULL AND day < ?2
         GROUP BY folder, sub",
    )?;
    let rows = stmt.query_map((vault, before), |r| {
        Ok(LastDay {
            folder: r.get(0)?,
            sub: r.get::<_, String>(1).map(|s| Some(s).filter(|s| !s.is_empty()))?,
            day: r.get(2)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// 주어진 id 중 아직 남아 있는 것. 순서는 주어진 순서 그대로다.
fn live_ids(conn: &Connection, ids: &[i64]) -> Result<Vec<i64>> {
    let mut stmt = conn.prepare("SELECT 1 FROM entries WHERE id = ?1")?;
    let mut out = Vec::new();
    for &id in ids {
        if !out.contains(&id) && stmt.exists([id])? {
            out.push(id);
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// 커맨드
// ---------------------------------------------------------------------------
//
// 로컬 SQLite 의 단일 행 조작이라 `spawn_blocking` 없이 동기 커맨드로 둔다 —
// `run::cancel_run` 이 이미 `State` 를 받는 동기 커맨드다.

/// 그 날짜의 기록을 최신 먼저 돌려준다.
#[tauri::command]
pub fn day_entries(
    state: tauri::State<'_, DayLog>,
    vault: String,
    day: String,
) -> Result<Vec<DayEntry>> {
    state.with(|conn| {
        let sql = format!(
            "SELECT {SELECT_COLS} FROM entries
             WHERE vault_root = ?1 AND day = ?2
             ORDER BY seq DESC"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map((&vault, &day), row_to_entry)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })
}

/// 기록이 있는 날짜와 건수를 최신 먼저. 팝업 왼쪽 목록이 쓴다.
///
/// `from`/`to` 는 `YYYY-MM-DD` 이고 양끝을 포함한다. 날짜가 사전식으로 정렬되는 형식이라
/// 문자열 비교가 곧 날짜 비교다.
#[tauri::command]
pub fn day_index(
    state: tauri::State<'_, DayLog>,
    vault: String,
    from: String,
    to: String,
) -> Result<Vec<DaySummary>> {
    state.with(|conn| {
        let mut stmt = conn.prepare(
            "SELECT day, COUNT(*) FROM entries
             WHERE vault_root = ?1 AND day >= ?2 AND day <= ?3
             GROUP BY day ORDER BY day DESC",
        )?;
        let rows = stmt.query_map((&vault, &from, &to), |row| {
            Ok(DaySummary { day: row.get(0)?, count: row.get(1)? })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })
}

/// 기록 한 줄을 올린다(같은 날 같은 업무는 접힌다). `folder` 가 `None` 이면 항상 새 줄이다.
/// `sub` 가 있으면 그 업무의 서브업무 줄이다 — 업무 줄과 따로 접힌다.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn note_day_entry(
    state: tauri::State<'_, DayLog>,
    vault: String,
    day: String,
    at: String,
    folder: Option<String>,
    title: String,
    body: Option<String>,
    sub: Option<String>,
) -> Result<DayEntry> {
    state.with(|conn| {
        insert_line(conn, &vault, &day, &at, folder.as_deref(), sub.as_deref(), &title, body.as_deref())
    })
}

/// 업무 · 서브업무마다 `before`(보통 오늘) 이전의 가장 최근 기록 날짜.
#[tauri::command]
pub fn last_entry_days(state: tauri::State<'_, DayLog>, vault: String, before: String) -> Result<Vec<LastDay>> {
    state.with(|conn| last_days(conn, &vault, &before))
}

/// 주어진 기록 id 중 아직 지워지지 않은 것 — 보드 카드가 가리키는 지난 기록이 살아 있는지 본다.
#[tauri::command]
pub fn live_entry_ids(state: tauri::State<'_, DayLog>, ids: Vec<i64>) -> Result<Vec<i64>> {
    state.with(|conn| live_ids(conn, &ids))
}

/// 팝업에서 제목과 본문을 고친다. **`seq` 는 건드리지 않는다** — 고치는 것이 순서를 바꾸는
/// 일이 되면, 오타 하나 고친 항목이 그날 목록의 맨 위로 튀어 오른다.
#[tauri::command]
pub fn edit_day_entry(
    state: tauri::State<'_, DayLog>,
    id: i64,
    title: String,
    body: String,
) -> Result<DayEntry> {
    state.with(|conn| {
        let sql = format!(
            "UPDATE entries SET title = ?1, body = ?2, updated_at = ?3
             WHERE id = ?4
             RETURNING {SELECT_COLS}"
        );
        let now = crate::vault::now_stamp();
        conn.query_row(&sql, (&title, &body, &now, id), row_to_entry)
            .optional()?
            .ok_or_else(|| AppError::new("not_found", "이미 지워진 기록입니다"))
    })
}

/// 기록 한 줄을 지운다. 이미 없는 줄을 지우는 것은 오류가 아니다 — 같은 ✕ 를 두 번 누른
/// 것과 팝업과 도크에서 같은 줄을 지운 것이 모두 이 경우다.
#[tauri::command]
pub fn remove_day_entry(state: tauri::State<'_, DayLog>, id: i64) -> Result<()> {
    state.with(|conn| delete_entry(conn, id))
}

/// 업무 폴더 경로가 바뀐 것을 기록에도 반영한다(업무명 변경 · Archive 로 이동).
///
/// **과거 날짜의 줄까지 모두** 따라간다. 경로가 기본키라 이걸 안 하면 지난주의 그 줄은
/// 없는 업무를 가리키고, 눌러도 아무 일이 일어나지 않는다.
#[tauri::command]
pub fn relocate_day_entries(
    state: tauri::State<'_, DayLog>,
    vault: String,
    from: String,
    to: String,
    title: String,
) -> Result<()> {
    state.with(|conn| {
        // `OR REPLACE` 는 목적지 경로의 같은 날 줄이 이미 있을 때를 위한 것이다(옛 업무를
        // 보관한 자리에 새 업무가 같은 이름으로 들어선 경우). 그때 남길 것은 지금 옮기는
        // 쪽이다 — 한 업무당 한 줄이라는 규칙이 곧 이 기록의 읽는 방식이다.
        let now = crate::vault::now_stamp();
        relocate(conn, &vault, &from, &to, &title, &now)
    })
}

/// 서브업무 줄(`sub` 가 있다)의 제목은 `업무 › 서브` 라, 앞의 업무 이름만 새 것으로 바꾼다.
fn relocate(conn: &Connection, vault: &str, from: &str, to: &str, title: &str, now: &str) -> Result<()> {
    conn.execute(
        "UPDATE OR REPLACE entries SET folder = ?1, updated_at = ?3,
           title = CASE
             WHEN sub = '' THEN ?2
             WHEN instr(title, ' › ') > 0 THEN ?2 || substr(title, instr(title, ' › '))
             ELSE title
           END
         WHERE vault_root = ?4 AND folder = ?5",
        (to, title, now, vault, from),
    )?;
    Ok(())
}

/// 백업을 다른 자리에 되살린 뒤(`backup.rs`) 기록의 Vault 경로 키를 새 경로로 바꾼다.
///
/// 키는 설정에 적힌 경로 문자열 그대로이고 `folder` 는 그 뒤에 OS 구분자로 이어 붙인 절대 경로다
/// (`C:/…/Vault\Tasks\업무`). 그래서 `vault_root` 는 통째로, `folder` 는 앞부분만 바꾼다. 구분자(`\` · `/`)와
/// 끝의 `/` 는 같은 것으로 본다 — 손으로 고친 설정이 남긴 차이로 기록이 숨지 않게. 다른 Vault 의 줄은 그대로 둔다.
/// 바뀐 기록 줄 수를 돌려준다.
pub(crate) fn rebase_vault(conn: &Connection, old: &str, new: &str) -> Result<u64> {
    let norm = |s: &str| s.replace('\\', "/").trim_end_matches('/').to_lowercase();
    let want = norm(old);
    let mut roots: Vec<String> = Vec::new();
    {
        let mut stmt = conn.prepare(
            "SELECT vault_root FROM entries UNION SELECT vault_root FROM inline_templates UNION SELECT vault_root FROM work_types",
        )?;
        for root in stmt.query_map([], |r| r.get::<_, String>(0))? {
            roots.push(root?);
        }
    }
    let tx = conn.unchecked_transaction()?;
    let mut n = 0u64;
    for root in roots.iter().filter(|r| norm(r) == want && r.as_str() != new) {
        // `folder` 먼저 — 옛 `vault_root` 로 골라야 한다. `OR REPLACE` 는 새 자리에 같은 날 같은 업무 줄이 이미
        // 있을 때(`relocate_day_entries` 와 같은 이유)다.
        tx.execute(
            "UPDATE OR REPLACE entries SET folder = ?2 || substr(folder, length(?1) + 1)
             WHERE vault_root = ?1 AND folder IS NOT NULL AND substr(folder, 1, length(?1)) = ?1",
            (root, new),
        )?;
        n += tx.execute("UPDATE OR REPLACE entries SET vault_root = ?2 WHERE vault_root = ?1", (root, new))? as u64;
        tx.execute("UPDATE inline_templates SET vault_root = ?2 WHERE vault_root = ?1", (root, new))?;
        crate::worktype::rebase(&tx, root, new)?;
    }
    tx.commit()?;
    Ok(n)
}

/// `localStorage` 에 있던 옛 목록을 옮긴다. 부팅 때 한 번만 부른다.
///
/// 하나의 트랜잭션으로 묶는 이유는 중간에 실패했을 때 절반만 옮겨진 기록이 남지 않게 하는
/// 것이다 — 프런트는 이 호출이 성공한 뒤에야 `localStorage` 키를 지운다.
#[tauri::command]
pub fn import_day_log(
    state: tauri::State<'_, DayLog>,
    vault: String,
    day: String,
    rows: Vec<ImportRow>,
) -> Result<usize> {
    state.with(|conn| {
        let tx = conn.transaction()?;
        let mut n = 0;
        // 옛 목록은 최신이 앞이다. 거꾸로 넣어야 `seq` 가 오래된 것부터 올라가 순서가 산다.
        for row in rows.iter().rev() {
            let folder = row.folder.as_deref().filter(|f| !f.is_empty());
            insert_entry(&tx, &vault, &day, &row.at, folder, &row.title, None)?;
            n += 1;
        }
        tx.commit()?;
        Ok(n)
    })
}

// ---------------------------------------------------------------------------
// 인라인 템플릿
// ---------------------------------------------------------------------------

const TPL_COLS: &str = "id, name, pattern, category, iwms_key, minutes, archived, sort";

fn row_to_template(row: &Row<'_>) -> rusqlite::Result<InlineTemplate> {
    Ok(InlineTemplate {
        id: row.get(0)?,
        name: row.get(1)?,
        pattern: row.get(2)?,
        category: row.get(3)?,
        work_category: row.get(4)?,
        minutes: row.get(5)?,
        archived: row.get::<_, i64>(6)? != 0,
        sort: row.get(7)?,
    })
}

fn list_templates(conn: &Connection, vault: &str) -> Result<Vec<InlineTemplate>> {
    let sql = format!(
        "SELECT {TPL_COLS} FROM inline_templates WHERE vault_root = ?1 ORDER BY archived, sort, created_at"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map((vault,), row_to_template)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

fn new_template_id() -> String {
    let ns = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("tpl-{ns:x}")
}

fn clean_opt(v: Option<String>) -> Option<String> {
    v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// 저장(새로 만들기 · 고치기). 이름과 패턴은 비울 수 없다. 새 템플릿은 목록 맨 뒤에 붙는다.
fn upsert_template(conn: &Connection, vault: &str, t: InlineTemplate) -> Result<InlineTemplate> {
    let name = t.name.trim().to_string();
    let pattern = t.pattern.trim().to_string();
    if name.is_empty() || pattern.is_empty() {
        return Err(AppError::new("invalid", "인라인 템플릿의 이름과 문장을 채워 주세요"));
    }
    let id = if t.id.trim().is_empty() { new_template_id() } else { t.id.trim().to_string() };
    let now = crate::vault::now_stamp();
    let minutes = t.minutes.clamp(0, 1440);
    let sql = format!(
        "INSERT INTO inline_templates (id, vault_root, name, pattern, category, iwms_key, minutes, archived, sort, created_at, updated_at)
         VALUES (:id, :vault, :name, :pattern, :category, :work, :minutes, :archived,
                 (SELECT IFNULL(MAX(sort), 0) + 1 FROM inline_templates WHERE vault_root = :vault), :now, :now)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name, pattern = excluded.pattern, category = excluded.category,
           iwms_key = excluded.iwms_key, minutes = excluded.minutes, archived = excluded.archived,
           updated_at = excluded.updated_at
         RETURNING {TPL_COLS}"
    );
    Ok(conn.query_row(
        &sql,
        named_params! {
            ":id": id,
            ":vault": vault,
            ":name": name,
            ":pattern": pattern,
            ":category": clean_opt(t.category),
            ":work": clean_opt(t.work_category),
            ":minutes": minutes,
            ":archived": t.archived as i64,
            ":now": now,
        },
        row_to_template,
    )?)
}

/// 템플릿으로 한 줄 남긴다 — 자유 항목이라 같은 날 몇 번이든 따로 쌓인다(접히지 않는다).
fn insert_inline(
    conn: &Connection,
    vault: &str,
    day: &str,
    at: &str,
    tpl_id: &str,
    title: &str,
    vals: &serde_json::Value,
) -> Result<DayEntry> {
    insert_inline_with(conn, vault, day, at, tpl_id, title, vals, "")
}

/// `insert_inline` 에 본문(상세 내용)까지 — 업무 보드의 인라인 템플릿 카드가 [상세 입력] 으로 남길 때.
#[allow(clippy::too_many_arguments)]
fn insert_inline_with(
    conn: &Connection,
    vault: &str,
    day: &str,
    at: &str,
    tpl_id: &str,
    title: &str,
    vals: &serde_json::Value,
    body: &str,
) -> Result<DayEntry> {
    let exists: Option<String> = conn
        .query_row(
            "SELECT id FROM inline_templates WHERE id = ?1 AND vault_root = ?2",
            (tpl_id, vault),
            |r| r.get(0),
        )
        .optional()?;
    if exists.is_none() {
        return Err(AppError::new("not_found", "없는 인라인 템플릿입니다"));
    }
    let title = title.trim();
    if title.is_empty() {
        return Err(AppError::new("invalid", "기록할 내용이 비어 있습니다"));
    }
    let now = crate::vault::now_stamp();
    let sql = format!(
        "INSERT INTO entries (day, vault_root, folder, title, body, at, seq, created_at, updated_at, tpl_id, vals_json)
         VALUES (:day, :vault, NULL, :title, :body, :at,
                 (SELECT IFNULL(MAX(seq), 0) + 1 FROM entries WHERE vault_root = :vault AND day = :day),
                 :now, :now, :tpl, :vals)
         RETURNING {SELECT_COLS}"
    );
    Ok(conn.query_row(
        &sql,
        named_params! {
            ":day": day,
            ":vault": vault,
            ":title": title,
            ":body": body,
            ":at": at,
            ":now": now,
            ":tpl": tpl_id,
            ":vals": vals.to_string(),
        },
        row_to_entry,
    )?)
}

/// 템플릿으로 남긴 줄의 내용 · 칸 값 · 본문을 고친다 — 업무 보드의 인라인 카드를 [상세 수정] 할 때. **`seq` 는
/// 건드리지 않는다**(`edit_day_entry` 와 같은 까닭). 날짜 · 템플릿 · 시각도 그대로다. 없는 줄(지워졌다) · 템플릿
/// 줄이 아닌 것은 `not_found`.
fn edit_inline(conn: &Connection, id: i64, title: &str, vals: &serde_json::Value, body: &str) -> Result<DayEntry> {
    let title = title.trim();
    if title.is_empty() {
        return Err(AppError::new("invalid", "기록할 내용이 비어 있습니다"));
    }
    let sql = format!(
        "UPDATE entries SET title = ?1, vals_json = ?2, body = ?3, updated_at = ?4
         WHERE id = ?5 AND tpl_id IS NOT NULL
         RETURNING {SELECT_COLS}"
    );
    let now = crate::vault::now_stamp();
    conn.query_row(&sql, (title, vals.to_string(), body, &now, id), row_to_entry)
        .optional()?
        .ok_or_else(|| AppError::new("not_found", "이미 지워진 기록입니다"))
}

fn count_inline(conn: &Connection, vault: &str) -> Result<Vec<InlineCount>> {
    let mut stmt = conn.prepare(
        "SELECT tpl_id, day, COUNT(*) FROM entries
         WHERE vault_root = ?1 AND tpl_id IS NOT NULL
         GROUP BY tpl_id, day ORDER BY day DESC",
    )?;
    let rows = stmt.query_map((vault,), |r| {
        Ok(InlineCount { tpl_id: r.get(0)?, day: r.get(1)?, count: r.get(2)? })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// Vault 의 인라인 템플릿(보관한 것은 뒤에).
#[tauri::command]
pub fn inline_templates(state: tauri::State<'_, DayLog>, vault: String) -> Result<Vec<InlineTemplate>> {
    state.with(|conn| list_templates(conn, &vault))
}

#[tauri::command]
pub fn save_inline_template(
    state: tauri::State<'_, DayLog>,
    vault: String,
    template: InlineTemplate,
) -> Result<InlineTemplate> {
    state.with(|conn| upsert_template(conn, &vault, template))
}

/// 지운다 — 기록이 남아 있으면 지우지 않는다(건수 · 위키 대장이 그 템플릿을 가리킨다). 그때는 보관한다.
#[tauri::command]
pub fn delete_inline_template(state: tauri::State<'_, DayLog>, vault: String, id: String) -> Result<()> {
    state.with(|conn| {
        let n: i64 = conn.query_row(
            "SELECT COUNT(*) FROM entries WHERE vault_root = ?1 AND tpl_id = ?2",
            (&vault, &id),
            |r| r.get(0),
        )?;
        if n > 0 {
            return Err(AppError::new("in_use", format!("기록이 {n}건 있어 지울 수 없습니다 — 보관하면 목록에서 숨겨집니다")));
        }
        conn.execute("DELETE FROM inline_templates WHERE vault_root = ?1 AND id = ?2", (&vault, &id))?;
        Ok(())
    })
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn record_inline(
    state: tauri::State<'_, DayLog>,
    vault: String,
    day: String,
    at: String,
    tpl_id: String,
    title: String,
    vals: serde_json::Value,
    body: Option<String>,
) -> Result<DayEntry> {
    state.with(|conn| insert_inline_with(conn, &vault, &day, &at, &tpl_id, &title, &vals, body.as_deref().unwrap_or("")))
}

#[tauri::command]
pub fn edit_inline_entry(
    state: tauri::State<'_, DayLog>,
    id: i64,
    title: String,
    vals: serde_json::Value,
    body: String,
) -> Result<DayEntry> {
    state.with(|conn| edit_inline(conn, id, &title, &vals, &body))
}

/// 템플릿 · 날짜별 건수 — 통계 카드 · 도크 칩의 "오늘 ×N" · 누적이 이것으로 센다.
#[tauri::command]
pub fn inline_counts(state: tauri::State<'_, DayLog>, vault: String) -> Result<Vec<InlineCount>> {
    state.with(|conn| count_inline(conn, &vault))
}

/// 한 템플릿의 기록(최신 먼저). `limit` 이 없으면 전부.
#[tauri::command]
pub fn inline_records(
    state: tauri::State<'_, DayLog>,
    vault: String,
    tpl_id: String,
    limit: Option<i64>,
) -> Result<Vec<DayEntry>> {
    state.with(|conn| {
        let sql = format!(
            "SELECT {SELECT_COLS} FROM entries WHERE vault_root = ?1 AND tpl_id = ?2
             ORDER BY day DESC, seq DESC LIMIT ?3"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map((&vault, &tpl_id, limit.unwrap_or(-1)), row_to_entry)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })
}

/// 인라인 템플릿의 기록을 위키 대장(`Wiki/ledgers/<이름> 기록.md`)으로 옮겨 쓴다 — 위키 검색으로
/// "test1.com 언제 맵핑했지?" 가 바로 찾아지게. 보관한 템플릿도 기록이 있으면 대장은 남긴다.
/// `vault` 는 오늘의 한일 키이자 Vault 경로다. 바뀐 대장 수를 돌려준다.
#[tauri::command]
pub fn sync_inline_ledgers(state: tauri::State<'_, DayLog>, vault: String) -> Result<usize> {
    let pages = state.with(|conn| {
        let templates = list_templates(conn, &vault)?;
        let mut out = Vec::new();
        for t in templates {
            let mut stmt = conn.prepare(
                "SELECT day, at, title FROM entries WHERE vault_root = ?1 AND tpl_id = ?2 ORDER BY day DESC, seq DESC",
            )?;
            let rows = stmt
                .query_map((&vault, &t.id), |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            if t.archived && rows.is_empty() {
                continue;
            }
            out.push(crate::wiki::LedgerPage { name: t.name, pattern: t.pattern, category: t.category, rows });
        }
        Ok(out)
    })?;
    crate::wiki::write_ledgers(std::path::Path::new(&vault), &pages)
}

// ---------------------------------------------------------------------------

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// 테스트는 파일을 만들지 않는다 — 스키마와 쿼리가 검증 대상이고 둘 다 메모리에서 같다.
    pub(crate) fn db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        migrate(&conn).unwrap();
        conn
    }

    /// 자유 항목 한 줄의 id — `worklog.rs` 의 테스트가 쓴다.
    pub(crate) fn line(conn: &Connection, title: &str) -> i64 {
        note(conn, None, title, "09:00").id
    }

    /// 날짜 · Vault · 업무를 골라 한 줄 — `worktype.rs` 의 테스트가 쓴다.
    pub(crate) fn add(
        conn: &Connection,
        vault: &str,
        day: &str,
        folder: Option<&str>,
        sub: Option<&str>,
        title: &str,
    ) -> i64 {
        insert_line(conn, vault, day, "09:00", folder, sub, title, None).unwrap().id
    }

    const V: &str = "/vault";
    const DAY: &str = "2026-09-11";

    fn note(conn: &Connection, folder: Option<&str>, title: &str, at: &str) -> DayEntry {
        insert_entry(conn, V, DAY, at, folder, title, None).unwrap()
    }

    fn titles(conn: &Connection, day: &str) -> Vec<String> {
        let sql = format!(
            "SELECT {SELECT_COLS} FROM entries WHERE vault_root = ?1 AND day = ?2 ORDER BY seq DESC"
        );
        let mut stmt = conn.prepare(&sql).unwrap();
        let rows = stmt.query_map((V, day), row_to_entry).unwrap();
        rows.map(|r| r.unwrap().title).collect()
    }

    /// `fsops` · `vault` 의 테스트와 같은 방식으로 손으로 만든 임시 폴더.
    /// `tempfile` 은 이 프로젝트의 dev-dependency 가 아니다.
    struct TempDir(PathBuf);

    impl TempDir {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "contextflow-daylog-{}-{}",
                tag,
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            std::fs::create_dir_all(&dir).unwrap();
            TempDir(dir)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// 메모리가 아닌 **파일**로 한 번은 돌려 본다 — `open` 의 WAL pragma 와 마이그레이션이
    /// 실제 파일에서도 통과하는지, 그리고 닫고 다시 열면 기록이 남아 있는지가 이 기능의
    /// 약속 자체다("반영구적으로 보관").
    #[test]
    fn a_file_backed_log_survives_being_closed_and_reopened() {
        let dir = TempDir::new("file");
        let path = dir.0.join("today.db");

        {
            let conn = open(path.clone()).unwrap();
            insert_entry(&conn, V, DAY, "09:00", Some("/t/a"), "어제 만든 업무", None).unwrap();
            insert_entry(&conn, V, DAY, "10:00", None, "회의", Some("본문")).unwrap();
        }
        assert!(path.is_file());

        // 같은 파일을 다시 연다. `migrate` 는 이미 올라간 버전을 보고 아무것도 하지 않는다.
        let conn = open(path).unwrap();
        assert_eq!(titles(&conn, DAY), ["회의", "어제 만든 업무"]);

        let body: String = conn
            .query_row("SELECT body FROM entries WHERE folder IS NULL", [], |r| r.get(0))
            .unwrap();
        assert_eq!(body, "본문");
    }

    /// v1 시절의 DB 가 그대로 지금 것으로 올라간다 — 기록은 남고 표만 늘어난다.
    #[test]
    fn a_v1_log_is_upgraded_in_place() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(DDL_V1).unwrap();
        conn.execute_batch("PRAGMA user_version = 1").unwrap();
        // v1 표에는 인라인 열이 없다 — 지금의 `insert_entry` 가 아니라 그 시절 모양 그대로 넣는다.
        conn.execute(
            "INSERT INTO entries (day, vault_root, folder, title, body, at, seq, created_at, updated_at)
             VALUES (?1, ?2, '/vault/Tasks/a', 'v1 시절의 기록', '', '09:00', 1, 'x', 'x')",
            (DAY, V),
        )
        .unwrap();

        migrate(&conn).unwrap();
        let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        assert_eq!(titles(&conn, DAY), ["v1 시절의 기록"]);
        for table in ["inline_templates", "day_work", "work_types", "entry_types"] {
            let n: i64 = conn
                .query_row("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1", [table], |r| r.get(0))
                .unwrap();
            assert_eq!(n, 1, "{table}");
        }
    }

    #[test]
    fn migrating_twice_changes_nothing() {
        let conn = db();
        note(&conn, Some("/vault/Tasks/a"), "a", "09:00");
        migrate(&conn).unwrap();
        let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        assert_eq!(titles(&conn, DAY), ["a"]);
    }

    #[test]
    fn same_task_same_day_folds_into_one_line_and_rises() {
        let conn = db();
        note(&conn, Some("/vault/Tasks/a"), "a", "09:00");
        note(&conn, Some("/vault/Tasks/b"), "b", "10:00");
        let again = note(&conn, Some("/vault/Tasks/a"), "a 이름 바뀜", "17:20");

        // 두 줄뿐이고, 다시 건드린 쪽이 맨 위다.
        assert_eq!(titles(&conn, DAY), ["a 이름 바뀜", "b"]);
        assert_eq!(again.at, "17:20");
    }

    #[test]
    fn touching_a_task_again_keeps_the_body_written_in_the_popup() {
        let conn = db();
        let row = insert_entry(&conn, V, DAY, "09:00", Some("/t/a"), "a", Some("메모 본문")).unwrap();
        assert_eq!(row.body, "메모 본문");

        // 업무를 다시 손댄 것은 본문을 지우는 일이 아니다.
        let again = insert_entry(&conn, V, DAY, "11:00", Some("/t/a"), "a", None).unwrap();
        assert_eq!(again.body, "메모 본문");
        assert_eq!(again.id, row.id);
    }

    #[test]
    fn free_entries_never_collapse_into_each_other() {
        let conn = db();
        note(&conn, None, "회의", "09:00");
        note(&conn, None, "전화", "10:00");
        note(&conn, None, "회의", "11:00"); // 제목이 같아도 다른 줄이다
        assert_eq!(titles(&conn, DAY).len(), 3);
    }

    #[test]
    fn a_different_vault_is_a_different_log() {
        let conn = db();
        note(&conn, Some("/vault/Tasks/a"), "a", "09:00");
        insert_entry(&conn, "/other", DAY, "09:00", Some("/other/Tasks/a"), "남의 업무", None)
            .unwrap();
        assert_eq!(titles(&conn, DAY), ["a"]);
    }

    #[test]
    fn each_day_keeps_its_own_lines() {
        let conn = db();
        note(&conn, Some("/t/a"), "어제의 a", "09:00");
        insert_entry(&conn, V, "2026-09-12", "09:00", Some("/t/a"), "오늘의 a", None).unwrap();
        assert_eq!(titles(&conn, DAY), ["어제의 a"]);
        assert_eq!(titles(&conn, "2026-09-12"), ["오늘의 a"]);
    }

    #[test]
    fn editing_does_not_reorder_the_day() {
        let conn = db();
        let first = note(&conn, Some("/t/a"), "a", "09:00");
        note(&conn, Some("/t/b"), "b", "10:00");

        let sql = format!(
            "UPDATE entries SET title = ?1, body = ?2 WHERE id = ?3 RETURNING {SELECT_COLS}"
        );
        let edited: DayEntry = conn
            .query_row(&sql, ("a 고침", "본문", first.id), row_to_entry)
            .unwrap();
        assert_eq!(edited.body, "본문");
        // 고친 줄이 위로 튀어 오르지 않는다.
        assert_eq!(titles(&conn, DAY), ["b", "a 고침"]);
    }

    #[test]
    fn relocating_follows_past_days_too() {
        let conn = db();
        insert_entry(&conn, V, "2026-09-01", "09:00", Some("/t/옛 이름"), "옛 이름", None).unwrap();
        insert_entry(&conn, V, DAY, "09:00", Some("/t/옛 이름"), "옛 이름", None).unwrap();

        conn.execute(
            "UPDATE OR REPLACE entries SET folder = ?1, title = ?2
             WHERE vault_root = ?3 AND folder = ?4",
            ("/t/Archive/새 이름", "새 이름", V, "/t/옛 이름"),
        )
        .unwrap();

        assert_eq!(titles(&conn, "2026-09-01"), ["새 이름"]);
        assert_eq!(titles(&conn, DAY), ["새 이름"]);
        let folders: Vec<Option<String>> = conn
            .prepare("SELECT folder FROM entries ORDER BY day")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        assert!(folders.iter().all(|f| f.as_deref() == Some("/t/Archive/새 이름")));
    }

    #[test]
    fn relocating_onto_an_occupied_path_leaves_one_line() {
        let conn = db();
        note(&conn, Some("/t/옛 업무"), "옛 업무", "09:00");
        note(&conn, Some("/t/새 업무"), "새 업무", "10:00");

        // 옛 업무가 새 업무의 경로로 옮겨 간다 — 같은 날 같은 경로에 두 줄이 될 수 없다.
        conn.execute(
            "UPDATE OR REPLACE entries SET folder = ?1, title = ?2
             WHERE vault_root = ?3 AND folder = ?4",
            ("/t/새 업무", "옮겨 온 업무", V, "/t/옛 업무"),
        )
        .unwrap();
        assert_eq!(titles(&conn, DAY), ["옮겨 온 업무"]);
    }

    #[test]
    fn the_day_index_counts_lines_per_day() {
        let conn = db();
        note(&conn, Some("/t/a"), "a", "09:00");
        note(&conn, None, "회의", "10:00");
        insert_entry(&conn, V, "2026-09-12", "09:00", Some("/t/b"), "b", None).unwrap();

        let mut stmt = conn
            .prepare(
                "SELECT day, COUNT(*) FROM entries
                 WHERE vault_root = ?1 AND day >= ?2 AND day <= ?3
                 GROUP BY day ORDER BY day DESC",
            )
            .unwrap();
        let rows: Vec<DaySummary> = stmt
            .query_map((V, "2026-09-01", "2026-09-30"), |row| {
                Ok(DaySummary { day: row.get(0)?, count: row.get(1)? })
            })
            .unwrap()
            .map(|r| r.unwrap())
            .collect();

        assert_eq!(
            rows,
            [
                DaySummary { day: "2026-09-12".into(), count: 1 },
                DaySummary { day: DAY.into(), count: 2 },
            ]
        );
    }

    #[test]
    fn importing_keeps_the_newest_first_order_of_the_old_list() {
        let conn = db();
        // 옛 `localStorage` 목록은 최신이 앞이다.
        let rows = [("/t/c", "c"), ("/t/b", "b"), ("/t/a", "a")];
        for (folder, title) in rows.iter().rev() {
            note(&conn, Some(folder), title, "09:00");
        }
        assert_eq!(titles(&conn, DAY), ["c", "b", "a"]);
    }

    // -- 인라인 템플릿 -------------------------------------------------------

    fn tpl(conn: &Connection, name: &str) -> InlineTemplate {
        upsert_template(
            conn,
            V,
            InlineTemplate { name: name.into(), pattern: "DNS 서버에 {도메인} 을 {IP} 에 맵핑".into(), minutes: 10, ..Default::default() },
        )
        .unwrap()
    }

    #[test]
    fn inline_templates_are_created_listed_and_updated() {
        let conn = db();
        let a = tpl(&conn, "DNS 매핑");
        let b = tpl(&conn, "방화벽 오픈");
        assert!(a.id.starts_with("tpl-") && a.id != b.id);
        assert_eq!((a.sort, b.sort), (1, 2));
        let a2 = upsert_template(&conn, V, InlineTemplate { name: " DNS 등록 ".into(), archived: true, ..a.clone() }).unwrap();
        assert_eq!(a2.name, "DNS 등록");
        assert_eq!(a2.sort, 1, "고쳐도 자리는 그대로");
        let names: Vec<_> = list_templates(&conn, V).unwrap().into_iter().map(|t| t.name).collect();
        assert_eq!(names, ["방화벽 오픈", "DNS 등록"], "보관한 것은 뒤로");
        assert!(upsert_template(&conn, V, InlineTemplate { name: "".into(), pattern: "x".into(), ..Default::default() }).is_err());
        assert!(list_templates(&conn, "/other").unwrap().is_empty());
    }

    #[test]
    fn inline_records_never_fold_and_are_counted_per_day() {
        let conn = db();
        let t = tpl(&conn, "DNS 매핑");
        let vals = serde_json::json!({"도메인": "test1.com", "IP": "1.2.3.4"});
        let e = insert_inline(&conn, V, DAY, "09:00", &t.id, "DNS 서버에 test1.com 을 1.2.3.4 에 맵핑", &vals).unwrap();
        assert_eq!(e.tpl_id.as_deref(), Some(t.id.as_str()));
        assert_eq!(e.vals, Some(vals.clone()));
        assert!(e.folder.is_none());
        insert_inline(&conn, V, DAY, "09:10", &t.id, "DNS 서버에 test2.com 을 1.2.3.5 에 맵핑", &vals).unwrap();
        insert_inline(&conn, V, "2026-09-12", "10:00", &t.id, "DNS 서버에 test3.com 을 1.2.3.6 에 맵핑", &vals).unwrap();
        // 같은 날 업무 줄 · 자유 줄과 섞여 최신 먼저.
        note(&conn, Some("/t/a"), "업무", "09:20");
        assert_eq!(titles(&conn, DAY)[0], "업무");
        let counts = count_inline(&conn, V).unwrap();
        assert_eq!(
            counts,
            vec![
                InlineCount { tpl_id: t.id.clone(), day: "2026-09-12".into(), count: 1 },
                InlineCount { tpl_id: t.id.clone(), day: DAY.into(), count: 2 },
            ]
        );
        // 없는 템플릿 · 빈 내용은 받지 않는다.
        assert!(insert_inline(&conn, V, DAY, "09:00", "tpl-none", "x", &vals).is_err());
        assert!(insert_inline(&conn, V, DAY, "09:00", &t.id, "  ", &vals).is_err());
    }

    #[test]
    fn inline_records_carry_a_body_and_edit_in_place() {
        let conn = db();
        let t = tpl(&conn, "DNS 매핑");
        let vals = serde_json::json!({"도메인": "a.com"});
        let first = insert_inline_with(&conn, V, DAY, "09:00", &t.id, "a.com 맵핑", &vals, "요청: 김").unwrap();
        assert_eq!(first.body, "요청: 김");
        note(&conn, None, "회의", "09:30");
        assert_eq!(titles(&conn, DAY), ["회의", "a.com 맵핑"]);
        // 고쳐도 순서 · 날짜 · 시각 · 템플릿은 그대로.
        let vals2 = serde_json::json!({"도메인": "b.com"});
        let e = edit_inline(&conn, first.id, " b.com 맵핑 ", &vals2, "요청: 이").unwrap();
        assert_eq!((e.title.as_str(), e.body.as_str(), e.at.as_str(), e.day.as_str()), ("b.com 맵핑", "요청: 이", "09:00", DAY));
        assert_eq!(e.vals, Some(vals2));
        assert_eq!(e.tpl_id.as_deref(), Some(t.id.as_str()));
        assert_eq!(titles(&conn, DAY), ["회의", "b.com 맵핑"]);
        // 템플릿 줄이 아닌 것 · 지워진 줄 · 빈 내용은 고치지 않는다.
        let free = note(&conn, None, "자유", "10:00");
        assert!(edit_inline(&conn, free.id, "x", &vals, "").is_err());
        conn.execute("DELETE FROM entries WHERE id = ?1", (first.id,)).unwrap();
        let gone = edit_inline(&conn, first.id, "x", &vals, "").unwrap_err();
        assert_eq!(gone.kind, "not_found");
        assert!(edit_inline(&conn, free.id, "  ", &vals, "").is_err());
    }

    /// v2 시절의 DB 가 그대로 v3 로 올라간다 — 기록은 남고 인라인 열 · 표만 생긴다.
    #[test]
    fn a_v2_log_gains_inline_columns_in_place() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(DDL_V1).unwrap();
        conn.execute_batch(DDL_V2).unwrap();
        conn.execute_batch("PRAGMA user_version = 2").unwrap();
        conn.execute(
            "INSERT INTO entries (day, vault_root, folder, title, body, at, seq, created_at, updated_at)
             VALUES ('2026-09-11', '/vault', NULL, '예전 줄', '', '09:00', 1, 'x', 'x')",
            [],
        )
        .unwrap();
        migrate(&conn).unwrap();
        let v: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION);
        assert_eq!(titles(&conn, DAY), ["예전 줄"]);
        let t = tpl(&conn, "DNS 매핑");
        insert_inline(&conn, V, DAY, "10:00", &t.id, "새 줄", &serde_json::json!({})).unwrap();
        assert_eq!(titles(&conn, DAY), ["새 줄", "예전 줄"]);
    }

    /// v3 시절의 DB 가 v4 로 올라간다 — 업무 줄은 `sub` 없는 줄로 남고, 같은 업무의 서브업무 줄이 따로 설 수 있다.
    #[test]
    fn a_v3_log_gains_sub_lines_in_place() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(DDL_V1).unwrap();
        conn.execute_batch(DDL_V2).unwrap();
        conn.execute_batch(DDL_V3).unwrap();
        conn.execute_batch("PRAGMA user_version = 3").unwrap();
        conn.execute(
            "INSERT INTO entries (day, vault_root, folder, title, body, at, seq, created_at, updated_at)
             VALUES (?1, ?2, '/t/a', 'a', '적어 둔 본문', '09:00', 1, 'x', 'x')",
            (DAY, V),
        )
        .unwrap();
        migrate(&conn).unwrap();
        let v: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION);
        let old: i64 = conn
            .query_row("SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'entries_day_folder'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(old, 0);
        // 옛 업무 줄에 다시 접힌다 — 본문은 그대로다.
        let again = note(&conn, Some("/t/a"), "a", "11:00");
        assert_eq!(again.body, "적어 둔 본문");
        assert_eq!(again.sub, None);
        let sub = insert_line(&conn, V, DAY, "12:00", Some("/t/a"), Some("설계.md"), "a › 설계", None).unwrap();
        assert_eq!(sub.sub.as_deref(), Some("설계.md"));
        assert_eq!(titles(&conn, DAY), ["a › 설계", "a"]);
    }

    /// v4 시절의 DB 가 v5 로 올라간다 — 옛 i-WMS 입력 이력에서 카테고리 · 분을 옮겨 오고 이력은 그대로 둔다.
    #[test]
    fn a_v4_log_brings_its_pushed_minutes_along() {
        let conn = Connection::open_in_memory().unwrap();
        for ddl in [DDL_V1, DDL_V2, DDL_V3, DDL_V4] {
            conn.execute_batch(ddl).unwrap();
        }
        conn.execute_batch("PRAGMA user_version = 4").unwrap();
        for (id, title) in [(1, "두 카테고리"), (2, "되돌린 것만"), (3, "대가 구분만")] {
            conn.execute(
                "INSERT INTO entries (id, day, vault_root, folder, title, body, at, seq, created_at, updated_at)
                 VALUES (?1, ?2, ?3, NULL, ?4, '', '09:00', ?1, 'x', 'x')",
                (id, DAY, V, title),
            )
            .unwrap();
        }
        conn.execute("INSERT INTO iwms_marks VALUES (3, 'O', 'x')", []).unwrap();
        // (줄, wbsid, 대가, 분, 되돌린 시각) — 줄 99 는 이미 지워졌다.
        let pushes: [(i64, &str, &str, i64, Option<&str>); 6] = [
            (1, "w1", "O", 30, None),
            (1, "w2", "N", 40, None),
            (1, "w1", "O", 20, None),
            (1, "w3", "O", 500, Some("x")),
            (2, "w1", "O", 60, Some("x")),
            (99, "w1", "O", 60, None),
        ];
        for (entry, wbs, price, minutes, undone) in pushes {
            conn.execute(
                "INSERT INTO iwms_pushes
                   (commit_id, entry_id, day, title, ci_key, ci_name, wbsid, task, price, minutes, note, pushed_at, undone_at, before_json)
                 VALUES ('c', ?1, ?2, 't', 'CI', '공통', ?3, '업무 ' || ?3, ?4, ?5, '', 'x', ?6, '[]')",
                (entry, DAY, wbs, price, minutes, undone),
            )
            .unwrap();
        }
        migrate(&conn).unwrap();

        let got = |id| entry_by_id(&conn, id).unwrap().work;
        assert_eq!(
            got(1),
            Some(DayWork {
                category_id: Some("CI|w1".into()),
                category_name: "업무 w1".into(),
                price: Some("O".into()),
                minutes: Some(90),
            })
        );
        assert_eq!(got(2), None);
        assert_eq!(got(3), None);
        let n = |t: &str| conn.query_row(&format!("SELECT COUNT(*) FROM {t}"), [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!((n("day_work"), n("iwms_pushes"), n("iwms_marks")), (1, 6, 1));
        // 다시 불러도 그사이 고친 값을 되돌리지 않는다.
        conn.execute("UPDATE day_work SET minutes = 10", []).unwrap();
        conn.execute_batch("PRAGMA user_version = 4").unwrap();
        migrate(&conn).unwrap();
        assert_eq!(got(1).unwrap().minutes, Some(10));
    }

    #[test]
    fn work_survives_touching_the_task_again_and_goes_with_the_line() {
        let conn = db();
        let row = note(&conn, Some("/t/a"), "a", "09:00");
        let other = note(&conn, Some("/t/b"), "b", "09:00");
        conn.execute("INSERT INTO day_work VALUES (?1, 'k', '분석', 'O', 60, 'x')", [row.id]).unwrap();
        conn.execute("INSERT INTO entry_types VALUES (?1, 1, 'ai', 'x')", [row.id]).unwrap();
        // 업무를 다시 손대 접혀도 정해 둔 값은 그대로 돌아온다.
        let again = note(&conn, Some("/t/a"), "a", "11:00");
        assert_eq!(again.id, row.id);
        assert_eq!(again.work.unwrap().minutes, Some(60));
        assert_eq!(entry_by_id(&conn, other.id).unwrap().work, None);

        delete_entry(&conn, row.id).unwrap();
        for table in ["day_work", "entry_types"] {
            let n: i64 = conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0)).unwrap();
            assert_eq!(n, 0, "{table}");
        }
        assert_eq!(entry_by_id(&conn, row.id).unwrap_err().kind, "not_found");
    }

    #[test]
    fn sub_lines_fold_per_sub_and_never_into_the_task_line() {
        let conn = db();
        let task = note(&conn, Some("/t/a"), "a", "09:00");
        let one = insert_line(&conn, V, DAY, "10:00", Some("/t/a"), Some("1단계.md"), "a › 1단계", None).unwrap();
        let two = insert_line(&conn, V, DAY, "11:00", Some("/t/a"), Some("2단계.md"), "a › 2단계", None).unwrap();
        // 같은 서브업무는 한 줄로 접힌다.
        let one_again = insert_line(&conn, V, DAY, "12:00", Some("/t/a"), Some("1단계.md"), "a › 1단계", None).unwrap();
        assert_eq!(one_again.id, one.id);
        assert_eq!(one_again.at, "12:00");
        // 업무 줄끼리도 여전히 접힌다.
        let task_again = note(&conn, Some("/t/a"), "a", "13:00");
        assert_eq!(task_again.id, task.id);
        assert_ne!(two.id, task.id);
        assert_eq!(titles(&conn, DAY), ["a", "a › 1단계", "a › 2단계"]);
        // 빈 `sub` 는 업무 줄이다. 자유 항목에 붙은 `sub` 는 버린다.
        let blank = insert_line(&conn, V, DAY, "14:00", Some("/t/a"), Some("  "), "a", None).unwrap();
        assert_eq!(blank.id, task.id);
        let free = insert_line(&conn, V, DAY, "15:00", None, Some("x.md"), "자유", None).unwrap();
        assert_eq!(free.sub, None);
    }

    #[test]
    fn sub_lines_follow_their_task_when_it_moves() {
        let conn = db();
        note(&conn, Some("/t/a"), "a", "09:00");
        insert_line(&conn, V, DAY, "10:00", Some("/t/a"), Some("1단계.md"), "a › 1단계", None).unwrap();
        relocate(&conn, V, "/t/a", "/Archive/a", "a", "x").unwrap();
        let n: i64 = conn
            .query_row("SELECT COUNT(*) FROM entries WHERE folder = '/Archive/a'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 2);
    }

    #[test]
    fn relocating_a_task_renames_only_the_task_part_of_its_sub_lines() {
        let conn = db();
        note(&conn, Some("/t/a"), "a", "09:00");
        insert_line(&conn, V, DAY, "10:00", Some("/t/a"), Some("1단계.md"), "a › 1단계", None).unwrap();
        relocate(&conn, V, "/t/a", "/t/새 a", "새 a", "x").unwrap();
        assert_eq!(titles(&conn, DAY), ["새 a › 1단계", "새 a"]);
    }

    #[test]
    fn last_days_gives_the_latest_earlier_day_per_task_and_sub() {
        let conn = db();
        insert_entry(&conn, V, "2026-09-01", "09:00", Some("/t/a"), "a", None).unwrap();
        insert_entry(&conn, V, "2026-09-05", "09:00", Some("/t/a"), "a", None).unwrap();
        insert_line(&conn, V, "2026-09-03", "09:00", Some("/t/a"), Some("1단계.md"), "a › 1단계", None).unwrap();
        // 기준일 당일 · 뒤의 줄, 자유 항목, 다른 Vault 는 세지 않는다.
        insert_entry(&conn, V, DAY, "09:00", Some("/t/a"), "a", None).unwrap();
        insert_entry(&conn, V, "2026-09-02", "09:00", None, "자유", None).unwrap();
        insert_entry(&conn, "/other", "2026-09-10", "09:00", Some("/t/a"), "a", None).unwrap();
        let mut got = last_days(&conn, V, DAY).unwrap();
        got.sort_by(|a, b| a.sub.cmp(&b.sub));
        assert_eq!(
            got,
            vec![
                LastDay { folder: "/t/a".into(), sub: None, day: "2026-09-05".into() },
                LastDay { folder: "/t/a".into(), sub: Some("1단계.md".into()), day: "2026-09-03".into() },
            ]
        );
    }

    #[test]
    fn live_ids_keeps_only_rows_that_still_exist() {
        let conn = db();
        let a = note(&conn, None, "a", "09:00");
        let b = note(&conn, None, "b", "10:00");
        conn.execute("DELETE FROM entries WHERE id = ?1", (a.id,)).unwrap();
        assert_eq!(live_ids(&conn, &[a.id, b.id, b.id, 9999]).unwrap(), vec![b.id]);
        assert!(live_ids(&conn, &[]).unwrap().is_empty());
    }

    #[test]
    fn rebase_vault_moves_only_the_old_vaults_rows_and_their_folder_prefix() {
        let conn = db();
        let old = "C:/Users/a/Vault";
        insert_entry(&conn, old, DAY, "09:00", Some("C:/Users/a/Vault\\Tasks\\알파"), "알파", None).unwrap();
        insert_entry(&conn, old, DAY, "10:00", None, "자유", None).unwrap();
        // 끝의 `/` · 역슬래시로 적힌 같은 Vault 도 같은 것으로 본다.
        insert_entry(&conn, "C:\\Users\\a\\Vault\\", DAY, "11:00", None, "옛 설정", None).unwrap();
        insert_entry(&conn, "D:/Other", DAY, "12:00", Some("D:/Other\\Tasks\\베타"), "베타", None).unwrap();
        let new = "E:/새 Vault";
        assert_eq!(rebase_vault(&conn, old, new).unwrap(), 3);
        let rows: Vec<(String, Option<String>)> = conn
            .prepare("SELECT vault_root, folder FROM entries ORDER BY id")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        assert_eq!(rows[0], (new.into(), Some("E:/새 Vault\\Tasks\\알파".into())));
        assert_eq!(rows[1], (new.into(), None));
        assert_eq!(rows[2], (new.into(), None));
        assert_eq!(rows[3], ("D:/Other".into(), Some("D:/Other\\Tasks\\베타".into())));
        // 같은 자리로는 아무것도 하지 않는다.
        assert_eq!(rebase_vault(&conn, new, new).unwrap(), 0);
    }
}
