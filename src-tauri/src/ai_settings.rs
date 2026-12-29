//! AI 연결 설정의 영속화 — `~/.contextflow/ai.json`(스키마 v2).
//!
//! **왜 기존 `settings.json` 과 파일을 나누는가**: `settings.json` 은 프런트가 통째로
//! 소유하고 `patchSettings` 가 키 입력마다 덮어쓴다. 이 파일은 반대로 **백엔드가 소유**
//! 한다 — 모델 캐시 이월, `.corrupt` 백업, 죽은 훅 prune 이 전부 여기서 일어난다. 같은
//! 파일을 공유하면 두 소유자의 쓰기가 서로를 지운다. 파일 하나에 소유자 하나.
//!
//! **v2(2026-12)**: AI 연결은 FabriX Chat API 하나다(바탕화면 FabrixSample2 방식). 기능마다 "어느 서비스의
//! 어느 모델" 을 고르던 v1 의 `active` · `routes` · `agents` 대신, 모델 **슬롯 셋**(기본 · 복잡 · 한국어 문서)을
//! 두고 기능은 슬롯(또는 특정 모델)을 고른다. v1 파일은 읽을 때 한 번 옮기고 원본을 `ai.json.v1.bak` 으로 둔다.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::fabrix::config::{COMPLEX_MODEL_ID, SAMSUNG_MODEL_ID, SIMPLE_MODEL_ID};
use crate::fabrix::convert::{looks_like_guid, ModelInfo};

pub const VERSION: u32 = 2;

/// FabriX Chat API 연결 — 레퍼런스 `.env` 의 항목과 같다.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct FabrixConfig {
    /// 발급받은 Chat API 엔드포인트(`…/api-chat`). 비어 있으면 `FABRIX_ENDPOINT_URL` 환경변수.
    #[serde(default)]
    pub endpoint_url: String,
    /// OpenAPI 경로 접두사. 비어 있으면 `openapi/chat/v1`.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub prefix_path: String,
    /// `x-fabrix-client` 헤더 값(JWT). v1 의 `client` 를 그대로 읽는다.
    #[serde(default, alias = "client", skip_serializing_if = "Option::is_none")]
    pub client_key: Option<String>,
    /// `x-openapi-token` 헤더 값. `Bearer ` 가 빠져 있으면 보낼 때 붙인다(저장된 값은 적은 그대로).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub openapi_token: Option<String>,
    /// 모델 이름 · 설명 언어(`ko` · `en`). 비어 있으면 `ko`.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub lang: String,
    #[serde(default)]
    pub allow_invalid_certs: bool,
    /// 출력 토큰 상한 **재정의**. 비어 있으면 호출자가 요청한 값을 쓴다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_output_tokens: Option<u32>,
    /// 마지막으로 성공한 모델 목록 조회의 캐시. 백엔드가 소유한다(연결 값이 바뀌면 버린다).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub models: Vec<ModelInfo>,
}

/// 모델 슬롯 — 기능이 고르는 세 가지 모델. 기본값은 레퍼런스의 기본 모델 셋.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ModelSlots {
    /// 간단한 질의 · 빠른 응답(기본) — gpt-oss-120b(Mid).
    pub simple: String,
    /// 복잡한 분석 · 긴 입력 — Glm 5.2.
    pub complex: String,
    /// 한국어 문서 작성 · 요약 — Samsung 2.3 37B.
    pub writing: String,
}

impl Default for ModelSlots {
    fn default() -> Self {
        ModelSlots {
            simple: SIMPLE_MODEL_ID.to_string(),
            complex: COMPLEX_MODEL_ID.to_string(),
            writing: SAMSUNG_MODEL_ID.to_string(),
        }
    }
}

pub const SLOTS: [&str; 3] = ["simple", "complex", "writing"];

/// 프롬프트 팩을 어느 훅에 붙일지의 배선.
///
/// 팩 본문은 `~/.contextflow/prompts/` 의 파일이 갖고 여기에는 파일명만 담는다 —
/// 사용자가 파일을 고쳐도 설정을 다시 저장할 필요가 없어야 한다. 명시적 opt-in 이므로
/// 비어 있으면 아무것도 주입되지 않는다.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct PromptConfig {
    /// 훅 이름 → 적용 순서대로의 팩 파일명.
    #[serde(default)]
    pub hooks: HashMap<String, Vec<String>>,
}

/// 주입 지점. 여기 없는 이름은 `set_prompt_hook` 이 거부하고 `load` 가 걷어낸다 — 오타로
/// 만들어진 죽은 키가 설정 파일에 쌓이면 왜 안 먹히는지 알 방법이 없다.
///
/// 지점마다 그 요청의 **출력 계약 앞**에 붙는다. 시스템 프롬프트에는 주입하지 않는다 —
/// 판단의 정체성을 사용자 지침이 통과하면 결과가 왜 기울었는지 추적할 수 없다
/// (`src/lib/promptPacks.ts` 참조).
pub const HOOKS: [&str; 12] = [
    "recommend.rank",
    "wiki.ingest",
    "wiki.query",
    "wiki.lint",
    "wiki.web",
    "wiki.correct",
    "task.guide",
    "task.brief",
    "task.issue",
    "wiki.learn",
    "board.review",
    "report.write",
];

/// 훅 하나에 붙일 수 있는 팩 수. 프롬프트가 무한정 길어지는 것을 막는 1차 방어선이다.
pub const MAX_PACKS_PER_HOOK: usize = 5;

/// 모델을 고를 수 있는 기능 — 프런트 `AI_FEATURES` 와 1:1. 기능별 기본 슬롯은 프런트가 정한다.
pub const FEATURES: [&str; 16] = [
    "recommend",
    "wiki.ingest",
    "wiki.query",
    "wiki.lint",
    "wiki.web",
    "wiki.correct",
    "task.guide",
    "task.brief",
    "task.issue",
    "wiki.learn",
    "board.review",
    "board.memo",
    "board.place",
    "board.arrange",
    "report.classify",
    "report.write",
];

/// 화면에 한 번 알릴 일(마이그레이션 결과). 사용자가 닫거나 연결을 다시 저장하면 지운다.
pub const NOTICES: [&str; 2] = [
    // v1 이 LLM 게이트웨이(api-llm) 방식이었다 — 엔드포인트를 Chat API(…/api-chat)로 바꿔야 한다.
    "legacy-gateway",
    // v1 에서 로컬 CLI(Claude Code · Codex)를 쓰던 기능이 있었다 — FabriX 기본 슬롯으로 바뀌었다.
    "local-cli-removed",
];

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AiSettings {
    #[serde(default)]
    pub version: u32,
    /// 프롬프트 팩 배선.
    #[serde(default)]
    pub prompts: PromptConfig,
    /// FabriX 연결. `None` 이면 미설정(환경변수가 있으면 그것을 쓴다).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fabrix: Option<FabrixConfig>,
    #[serde(default)]
    pub slots: ModelSlots,
    /// 기능 → `simple` · `complex` · `writing` 또는 모델 id. 키가 없으면 그 기능의 기본 슬롯.
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub features: HashMap<String, String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub notices: Vec<String>,
}

impl Default for AiSettings {
    fn default() -> Self {
        AiSettings {
            version: VERSION,
            prompts: PromptConfig::default(),
            fabrix: None,
            slots: ModelSlots::default(),
            features: HashMap::new(),
            notices: Vec::new(),
        }
    }
}

impl AiSettings {
    /// 기능의 모델을 지정한다. 빈 값은 해제 — 그 기능의 기본 슬롯으로 돌아간다.
    pub fn set_feature(&mut self, feature: &str, value: &str) -> Result<(), String> {
        if !FEATURES.contains(&feature) {
            return Err(format!("알 수 없는 기능입니다: {feature}"));
        }
        let v = value.trim();
        if v.is_empty() {
            self.features.remove(feature);
        } else if SLOTS.contains(&v) || looks_like_guid(v) {
            self.features.insert(feature.to_string(), v.to_string());
        } else {
            return Err(format!("모델은 슬롯(simple · complex · writing) 또는 모델 id(GUID)여야 합니다: {v}"));
        }
        Ok(())
    }

    /// 슬롯 셋을 통째로 바꾼다. 빈 슬롯은 기본값으로 돌린다.
    pub fn set_slots(&mut self, slots: ModelSlots) {
        let d = ModelSlots::default();
        let pick = |v: String, fallback: String| {
            let v = v.trim().to_string();
            if v.is_empty() {
                fallback
            } else {
                v
            }
        };
        self.slots = ModelSlots {
            simple: pick(slots.simple, d.simple),
            complex: pick(slots.complex, d.complex),
            writing: pick(slots.writing, d.writing),
        };
    }

    /// 한 훅의 팩 목록을 통째로 교체한다.
    ///
    /// 파일이 실제로 있는지는 확인하지 않는다 — 사용자가 파일을 잠깐 빼 두었다 되돌릴
    /// 수 있고, 없는 파일은 프롬프트를 조립할 때 건너뛰면 그만이다.
    pub fn set_prompt_hook(&mut self, stage: &str, files: Vec<String>) -> Result<(), String> {
        if !HOOKS.contains(&stage) {
            return Err(format!("알 수 없는 주입 지점입니다: {stage}"));
        }
        let mut seen: Vec<String> = Vec::new();
        for f in files {
            let f = f.trim().to_string();
            if f.is_empty() || seen.contains(&f) {
                continue;
            }
            seen.push(f);
            if seen.len() >= MAX_PACKS_PER_HOOK {
                break;
            }
        }
        if seen.is_empty() {
            self.prompts.hooks.remove(stage);
        } else {
            self.prompts.hooks.insert(stage.to_string(), seen);
        }
        Ok(())
    }

    /// 읽은 뒤의 정리 — 모르는 훅 · 기능 · 알림은 걷어 낸다(남기면 화면에 뜨지도, 지울 수도 없다).
    fn prune(&mut self) {
        self.prompts.hooks.retain(|k, _| HOOKS.contains(&k.as_str()));
        self.features.retain(|k, v| {
            FEATURES.contains(&k.as_str()) && (SLOTS.contains(&v.as_str()) || looks_like_guid(v))
        });
        self.notices.retain(|n| NOTICES.contains(&n.as_str()));
        self.notices.dedup();
        let d = ModelSlots::default();
        for (slot, fallback) in [
            (&mut self.slots.simple, d.simple),
            (&mut self.slots.complex, d.complex),
            (&mut self.slots.writing, d.writing),
        ] {
            if slot.trim().is_empty() {
                *slot = fallback;
            }
        }
    }
}

/// v1(`active` · `routes` · `agents` · `fabrix.apiStyle`) → v2.
///
/// * 연결 값(엔드포인트 · 두 키 · 출력 상한 · 인증서)은 그대로. `client` → `clientKey`.
/// * FabriX 를 가리키던 기본 연결의 모델 → `slots.simple`, 기능별 연결의 모델 → 그 기능의 모델 지정.
///   이름으로 적은 직접 지정 모델은 캐시에서 id 로 푼다. 위키 질의 연결은 점검(`wiki.lint`)도 따른다.
/// * 로컬 CLI(Claude Code · Codex)를 쓰던 기능은 기본 슬롯으로 — `local-cli-removed` 알림.
/// * 게이트웨이(api-llm) 방식이었으면 모델 id 형식이 달라(숫자) 아무것도 옮기지 않는다 — `legacy-gateway` 알림.
fn migrate_v1(v: &Value) -> AiSettings {
    let mut s = AiSettings::default();
    if let Some(p) = v.get("prompts") {
        s.prompts = serde_json::from_value(p.clone()).unwrap_or_default();
    }
    let fab = v.get("fabrix").filter(|f| f.is_object());
    let gateway = fab.and_then(|f| f.get("apiStyle")).and_then(Value::as_str) == Some("openai");
    if let Some(f) = fab {
        s.fabrix = serde_json::from_value::<FabrixConfig>(f.clone()).ok();
    }
    if gateway {
        s.notices.push("legacy-gateway".into());
        if let Some(f) = s.fabrix.as_mut() {
            f.models.clear();
        }
    }
    let mut known: Vec<ModelInfo> = s.fabrix.as_ref().map(|f| f.models.clone()).unwrap_or_default();
    if let Some(custom) = fab.and_then(|f| f.get("customModels")) {
        known.extend(serde_json::from_value::<Vec<ModelInfo>>(custom.clone()).unwrap_or_default());
    }
    let resolve = |m: &str| -> Option<String> {
        let m = m.trim();
        if m.is_empty() {
            return None;
        }
        if looks_like_guid(m) {
            return Some(m.to_string());
        }
        known
            .iter()
            .find(|k| k.id == m || k.label.trim().eq_ignore_ascii_case(m))
            .map(|k| k.id.clone())
            .filter(|id| looks_like_guid(id))
    };
    let choice = |c: &Value| {
        (
            c.get("agentId").and_then(Value::as_str).unwrap_or("").trim().to_string(),
            c.get("model").and_then(Value::as_str).unwrap_or("").trim().to_string(),
        )
    };
    let mut dropped_local = false;
    if let Some(a) = v.get("active") {
        let (agent, model) = choice(a);
        match agent.as_str() {
            "fabrix" if !gateway => {
                if let Some(id) = resolve(&model) {
                    s.slots.simple = id;
                }
            }
            "claude" | "codex" => dropped_local = true,
            _ => {}
        }
    }
    if let Some(routes) = v.get("routes").and_then(Value::as_object) {
        for (feature, r) in routes {
            let (agent, model) = choice(r);
            match agent.as_str() {
                "fabrix" if !gateway => {
                    if let Some(id) = resolve(&model) {
                        if FEATURES.contains(&feature.as_str()) {
                            s.features.insert(feature.clone(), id.clone());
                        }
                        if feature == "wiki.query" {
                            s.features.entry("wiki.lint".into()).or_insert(id);
                        }
                    }
                }
                "claude" | "codex" => dropped_local = true,
                _ => {}
            }
        }
    }
    if dropped_local {
        s.notices.push("local-cli-removed".into());
    }
    s
}

fn file_path(root: &Path) -> PathBuf {
    root.join("ai.json")
}

/// 설정 파일을 읽는다. 파일이 없으면 기본값.
///
/// **파싱 실패 시 원본을 `ai.json.corrupt` 로 먼저 보존한다.** `load` 는 거의 모든
/// 커맨드가 호출하고 그 뒤 `save` 가 따라오므로, 그냥 기본값으로 넘어가면 다음 저장이
/// 사용자의 엔드포인트·토큰을 전부 지운다. 백업은 keep-first — 이미 백업이 있으면
/// 덮어쓰지 않는다(2차 파손이 원본을 밀어내지 않도록).
///
/// v1 파일은 여기서 v2 로 옮겨 곧바로 저장한다(원본은 `ai.json.v1.bak`, keep-first).
pub fn load(root: &Path) -> AiSettings {
    let path = file_path(root);
    let raw = match fs::read_to_string(&path) {
        Ok(r) => r,
        Err(_) => return AiSettings::default(),
    };
    let value: Value = match serde_json::from_str(&raw) {
        Ok(v) => v,
        Err(err) => return corrupt(root, &raw, &err.to_string()),
    };
    let version = value.get("version").and_then(Value::as_u64).unwrap_or(0);
    let mut s = if version < VERSION as u64 {
        let migrated = migrate_v1(&value);
        let backup = root.join("ai.json.v1.bak");
        if !backup.exists() {
            let _ = fs::write(&backup, &raw);
        }
        let _ = save(root, &migrated);
        migrated
    } else {
        match serde_json::from_value::<AiSettings>(value) {
            Ok(s) => s,
            Err(err) => return corrupt(root, &raw, &err.to_string()),
        }
    };
    s.prune();
    s
}

fn corrupt(root: &Path, raw: &str, err: &str) -> AiSettings {
    let backup = root.join("ai.json.corrupt");
    if !backup.exists() {
        let _ = fs::write(&backup, raw);
    }
    eprintln!("[contextflow] ai.json 파싱 실패 ({err}) — 기본값으로 시작한다");
    AiSettings::default()
}

pub fn save(root: &Path, settings: &AiSettings) -> Result<(), String> {
    fs::create_dir_all(root).map_err(|e| format!("설정 폴더를 만들 수 없다: {e}"))?;
    let mut s = settings.clone();
    s.version = VERSION;
    let json = serde_json::to_string_pretty(&s).map_err(|e| e.to_string())?;
    fs::write(file_path(root), json).map_err(|e| format!("설정을 저장할 수 없다: {e}"))
}

/// 엔드포인트 정규화 — 앞뒤 공백과 끝 슬래시를 떼어 경로 조립이 `//` 가 되지 않게 한다.
pub fn normalize_endpoint(raw: &str) -> String {
    raw.trim().trim_end_matches('/').to_string()
}

/// 빈 문자열은 "값 없음"으로 접는다(시크릿 필드 공용).
pub fn normalize_secret(raw: Option<String>) -> Option<String> {
    raw.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_root(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("contextflow-ai-settings-v2-{name}"));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    const GUID_A: &str = "019a774a-c6ad-7518-b37c-d651c2696c66";
    const GUID_B: &str = "019f23a1-46aa-7fa5-a6ab-391127fea7e6";

    #[test]
    fn missing_file_is_default_with_reference_slots() {
        let root = tmp_root("missing");
        let s = load(&root);
        assert_eq!(s, AiSettings::default());
        assert_eq!(s.slots.simple, SIMPLE_MODEL_ID);
        assert_eq!(s.slots.writing, SAMSUNG_MODEL_ID);
    }

    #[test]
    fn round_trips() {
        let root = tmp_root("roundtrip");
        let mut s = AiSettings::default();
        s.fabrix = Some(FabrixConfig {
            endpoint_url: "https://h/api-chat".into(),
            client_key: Some("c".into()),
            openapi_token: Some("t".into()),
            max_output_tokens: Some(16_384),
            models: vec![ModelInfo { id: GUID_A.into(), label: "gpt-oss".into(), context: "128K".into(), ..Default::default() }],
            ..FabrixConfig::default()
        });
        s.set_feature("wiki.ingest", "complex").unwrap();
        s.set_feature("task.brief", GUID_B).unwrap();
        save(&root, &s).unwrap();
        assert_eq!(load(&root), s);
    }

    #[test]
    fn features_accept_slots_or_guids_only() {
        let mut s = AiSettings::default();
        assert!(s.set_feature("wiki.nope", "simple").is_err());
        assert!(s.set_feature("wiki.query", "Glm 5.2").is_err());
        s.set_feature("wiki.query", " writing ").unwrap();
        assert_eq!(s.features["wiki.query"], "writing");
        s.set_feature("wiki.query", "").unwrap();
        assert!(s.features.is_empty());
    }

    #[test]
    fn empty_slots_fall_back_to_the_defaults() {
        let mut s = AiSettings::default();
        s.set_slots(ModelSlots { simple: " ".into(), complex: GUID_A.into(), writing: String::new() });
        assert_eq!(s.slots.simple, SIMPLE_MODEL_ID);
        assert_eq!(s.slots.complex, GUID_A);
        assert_eq!(s.slots.writing, SAMSUNG_MODEL_ID);
    }

    /// v1 의 FabriX 채팅 API 설정 — 연결 값과 모델 선택이 슬롯 · 기능으로 옮겨진다.
    #[test]
    fn v1_chat_settings_migrate_and_keep_a_backup() {
        let root = tmp_root("v1-chat");
        let v1 = format!(
            r#"{{"agents":{{"claude":{{"customBin":"C:\\c.cmd"}}}},
                "prompts":{{"hooks":{{"wiki.ingest":["a.md"]}}}},
                "fabrix":{{"endpointUrl":"https://h/api-chat","client":"c","openapiToken":"t","userEmail":"x@y",
                           "models":[{{"id":"{GUID_B}","label":"Glm 5.2"}}],
                           "customModels":[{{"id":"Glm 5.2","label":"Glm 5.2"}}]}},
                "active":{{"agentId":"fabrix","model":"{GUID_A}"}},
                "routes":{{"wiki.ingest":{{"agentId":"fabrix","model":"Glm 5.2"}},
                          "wiki.query":{{"agentId":"fabrix","model":"{GUID_A}"}},
                          "task.brief":{{"agentId":"claude","model":"default"}}}}}}"#
        );
        fs::write(file_path(&root), &v1).unwrap();
        let s = load(&root);
        let f = s.fabrix.clone().unwrap();
        assert_eq!(f.endpoint_url, "https://h/api-chat");
        assert_eq!(f.client_key.as_deref(), Some("c"));
        assert_eq!(s.slots.simple, GUID_A);
        assert_eq!(s.features["wiki.ingest"], GUID_B, "이름으로 적은 모델은 캐시에서 id 로 푼다");
        assert_eq!(s.features["wiki.query"], GUID_A);
        assert_eq!(s.features["wiki.lint"], GUID_A, "위키 질의 연결은 점검도 따른다");
        assert!(!s.features.contains_key("task.brief"));
        assert_eq!(s.notices, vec!["local-cli-removed"]);
        assert_eq!(s.prompts.hooks["wiki.ingest"], vec!["a.md"]);

        // 원본은 남고, 파일은 v2 가 됐다 — 다시 읽어도 같다.
        assert_eq!(fs::read_to_string(root.join("ai.json.v1.bak")).unwrap(), v1);
        let saved = fs::read_to_string(file_path(&root)).unwrap();
        assert!(saved.contains("\"version\": 2") && !saved.contains("agents") && !saved.contains("routes"));
        assert_eq!(load(&root), s);
    }

    /// v1 이 게이트웨이(api-llm) 방식이었다 — 숫자 모델 id 는 Chat API 에서 404 라 옮기지 않는다.
    #[test]
    fn v1_gateway_settings_keep_the_connection_but_warn() {
        let root = tmp_root("v1-gateway");
        fs::write(
            file_path(&root),
            r#"{"fabrix":{"endpointUrl":"https://h/api-llm","apiStyle":"openai","client":"c","openapiToken":"t",
                          "models":[{"id":"16","label":"gpt-oss"}]},
                "active":{"agentId":"fabrix","model":"16"}}"#,
        )
        .unwrap();
        let s = load(&root);
        assert_eq!(s.notices, vec!["legacy-gateway"]);
        assert_eq!(s.slots.simple, SIMPLE_MODEL_ID);
        assert!(s.fabrix.unwrap().models.is_empty());
    }

    #[test]
    fn corrupt_file_is_backed_up_and_kept() {
        let root = tmp_root("corrupt");
        fs::write(file_path(&root), "{ not json").unwrap();
        assert_eq!(load(&root), AiSettings::default());
        let backup = root.join("ai.json.corrupt");
        assert_eq!(fs::read_to_string(&backup).unwrap(), "{ not json");

        // 2차 파손이 1차 백업을 밀어내지 않는다.
        fs::write(file_path(&root), "also broken").unwrap();
        let _ = load(&root);
        assert_eq!(fs::read_to_string(&backup).unwrap(), "{ not json");
    }

    #[test]
    fn unknown_keys_features_and_hooks_are_pruned() {
        let root = tmp_root("prune");
        fs::write(
            file_path(&root),
            format!(
                r#"{{"version":2,"somethingNew":42,
                    "prompts":{{"hooks":{{"recommend.system":["a.md"],"recommend.rank":["b.md"]}}}},
                    "features":{{"wiki.query":"complex","old.feature":"simple","task.guide":"not a model"}},
                    "notices":["legacy-gateway","whatever"],
                    "slots":{{"simple":"","complex":"{GUID_B}"}}}}"#
            ),
        )
        .unwrap();
        let s = load(&root);
        assert_eq!(s.prompts.hooks.len(), 1);
        assert_eq!(s.features.len(), 1);
        assert_eq!(s.features["wiki.query"], "complex");
        assert_eq!(s.notices, vec!["legacy-gateway"]);
        assert_eq!(s.slots.simple, SIMPLE_MODEL_ID);
        assert_eq!(s.slots.complex, GUID_B);
        assert_eq!(s.slots.writing, SAMSUNG_MODEL_ID);
    }

    #[test]
    fn prompt_hook_rules() {
        let mut s = AiSettings::default();
        assert!(s.set_prompt_hook("recommend.nope", vec!["a.md".into()]).is_err());
        let many: Vec<String> = (0..10).map(|i| format!("p{i}.md")).collect();
        s.set_prompt_hook("recommend.rank", many).unwrap();
        assert_eq!(s.prompts.hooks["recommend.rank"].len(), MAX_PACKS_PER_HOOK);
        s.set_prompt_hook("recommend.rank", vec!["a.md".into(), " a.md ".into(), "b.md".into()]).unwrap();
        assert_eq!(s.prompts.hooks["recommend.rank"], vec!["a.md", "b.md"]);
        for h in ["wiki.ingest", "wiki.query", "wiki.lint", "wiki.web", "wiki.correct", "task.guide", "task.brief", "task.issue", "wiki.learn", "board.review"] {
            s.set_prompt_hook(h, vec!["a.md".into()]).unwrap();
        }
        s.set_prompt_hook("recommend.rank", vec![]).unwrap();
        assert!(!s.prompts.hooks.contains_key("recommend.rank"));
    }

    #[test]
    fn endpoint_and_secret_normalization() {
        assert_eq!(normalize_endpoint("  https://a.test/api-chat/  "), "https://a.test/api-chat");
        assert_eq!(normalize_secret(Some("  ".into())), None);
        assert_eq!(normalize_secret(Some(" k ".into())), Some("k".into()));
    }
}
