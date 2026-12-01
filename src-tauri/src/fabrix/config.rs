//! FabriX 연결 값 해석 — 바탕화면 FabrixSample2 `fabrix/config.py` 의 이식.
//!
//! * URL: `base = {엔드포인트}/{접두사}`(접두사 기본 `openapi/chat/v1`). 채팅 `POST {base}/messages`,
//!   모델 목록 `GET {base}/models`. 엔드포인트는 `…/api-chat` 이다(LLM Serving API 의 `…/api-llm` 과 다르다).
//! * 인증 헤더 두 개: `x-fabrix-client: <JWT>`, `x-openapi-token: Bearer <JWT>`. `Bearer ` 가 없으면 WSO2 가
//!   401 `900902` 를 돌려주므로 빠졌으면 붙인다. `Authorization` 헤더는 쓰지 않는다.
//! * 설정 화면의 값이 비어 있으면 같은 이름의 OS 환경변수(`FABRIX_ENDPOINT_URL` …)를 쓴다 — 레퍼런스와
//!   같은 이름이라 거기서 쓰던 값을 그대로 옮겨 올 수 있다(`.env` 가져오기도 같은 키를 읽는다).

use std::collections::HashMap;

use serde::Serialize;

use crate::ai_settings::FabrixConfig;

/// OpenAPI 경로 접두사 기본값.
pub const DEFAULT_PREFIX: &str = "openapi/chat/v1";

/// 간단한 질의 · 테스트(기본) — gpt-oss-120b(Mid). 빠르고 저렴한 추론 모델.
pub const SIMPLE_MODEL_ID: &str = "019a774a-c6ad-7518-b37c-d651c2696c66";
/// 복잡한 질의 · 분석 — Glm 5.2(128K).
pub const COMPLEX_MODEL_ID: &str = "019f23a1-46aa-7fa5-a6ab-391127fea7e6";
/// 한국어 문서 작성 · 요약 — Samsung 2.3 37B. 추론 과정 없이 바로 답한다.
pub const SAMSUNG_MODEL_ID: &str = "01992d20-4584-752b-a3aa-4d17612e8df9";

/// 레퍼런스 `.env` · OS 환경변수의 키.
pub const ENV_KEYS: [&str; 7] = [
    "FABRIX_ENDPOINT_URL",
    "FABRIX_PREFIX_PATH",
    "FABRIX_CLIENT_KEY",
    "FABRIX_OPENAPI_TOKEN",
    "FABRIX_DEFAULT_MODEL_ID",
    "FABRIX_COMPLEX_MODEL_ID",
    "FABRIX_LANG",
];

/// 호출에 쓸 연결 — 설정과 환경변수를 합친 결과.
#[derive(Clone, Debug, PartialEq)]
pub struct Conn {
    pub endpoint: String,
    pub prefix: String,
    pub client_key: String,
    pub token: String,
    pub lang: String,
    pub allow_invalid_certs: bool,
    pub max_output_tokens: Option<u32>,
}

impl Conn {
    /// `{엔드포인트}/{접두사}`. 엔드포인트에 접두사나 `/messages` · `/models` 까지 붙여 적었어도 한 번만 붙는다.
    pub fn base_url(&self) -> String {
        let mut e = self.endpoint.trim().trim_end_matches('/').to_string();
        for tail in ["/messages", "/models"] {
            if e.ends_with(tail) {
                e.truncate(e.len() - tail.len());
            }
        }
        let prefix = self.prefix.trim().trim_matches('/');
        if prefix.is_empty() || e.ends_with(&format!("/{prefix}")) {
            e
        } else {
            format!("{e}/{prefix}")
        }
    }

    pub fn models_url(&self) -> String {
        format!("{}/models", self.base_url())
    }

    pub fn messages_url(&self) -> String {
        format!("{}/messages", self.base_url())
    }

    /// `x-openapi-token` 헤더 값 — `Bearer ` 를 보장한다.
    pub fn token_header(&self) -> String {
        bearer(&self.token)
    }

    /// LLM Serving API(`api-llm`) 엔드포인트를 적은 것 같은가 — 이 앱은 Chat API(`api-chat`)만 쓴다.
    pub fn looks_like_llm_api(&self) -> bool {
        self.endpoint.contains("/api-llm") || self.endpoint.contains("/openapi/llm")
    }
}

/// `Bearer ` 접두사를 보장한다(대소문자 무시).
pub fn bearer(token: &str) -> String {
    let t = token.trim();
    if t.get(..7).map(|p| p.eq_ignore_ascii_case("bearer ")).unwrap_or(false) {
        format!("Bearer {}", t[7..].trim())
    } else {
        format!("Bearer {t}")
    }
}

fn pick(value: Option<&str>, env: &dyn Fn(&str) -> Option<String>, key: &str) -> Option<String> {
    value
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_string)
        .or_else(|| env(key).map(|v| v.trim().to_string()).filter(|v| !v.is_empty()))
}

/// 설정 + 환경변수 → 연결. 빠진 값이 있으면 무엇이 빠졌는지 적어 돌려준다.
pub fn resolve(cfg: Option<&FabrixConfig>, env: &dyn Fn(&str) -> Option<String>) -> Result<Conn, String> {
    let endpoint = pick(cfg.map(|c| c.endpoint_url.as_str()), env, "FABRIX_ENDPOINT_URL")
        .ok_or("FabriX 연결 정보가 없습니다 — 설정 → AI 에서 엔드포인트와 인증 키를 저장하세요.")?;
    let client_key = pick(cfg.and_then(|c| c.client_key.as_deref()), env, "FABRIX_CLIENT_KEY")
        .ok_or("x-fabrix-client 값이 없습니다 — 설정 → AI 에서 입력하세요.")?;
    let token = pick(cfg.and_then(|c| c.openapi_token.as_deref()), env, "FABRIX_OPENAPI_TOKEN")
        .ok_or("x-openapi-token 값이 없습니다 — 설정 → AI 에서 입력하세요.")?;
    let prefix = pick(cfg.map(|c| c.prefix_path.as_str()), env, "FABRIX_PREFIX_PATH")
        .unwrap_or_else(|| DEFAULT_PREFIX.to_string());
    let lang = pick(cfg.map(|c| c.lang.as_str()), env, "FABRIX_LANG").unwrap_or_else(|| "ko".to_string());
    Ok(Conn {
        endpoint,
        prefix,
        client_key,
        token,
        lang,
        allow_invalid_certs: cfg.map(|c| c.allow_invalid_certs).unwrap_or(false),
        max_output_tokens: cfg.and_then(|c| c.max_output_tokens),
    })
}

/// 실제 OS 환경변수.
pub fn os_env(key: &str) -> Option<String> {
    std::env::var(key).ok()
}

/// 설정되어 있는 `FABRIX_*` 환경변수의 **이름**(값은 돌려주지 않는다) — 설정 화면이 "환경변수 사용 중" 을 적는다.
pub fn env_keys_present(env: &dyn Fn(&str) -> Option<String>) -> Vec<String> {
    ENV_KEYS
        .iter()
        .filter(|k| env(k).map(|v| !v.trim().is_empty()).unwrap_or(false))
        .map(|k| k.to_string())
        .collect()
}

/// `.env` 파일 → `FABRIX_*` 값. `KEY=VALUE`, `export KEY=VALUE`, 따옴표, `#` 주석을 받는다.
pub fn parse_env_file(text: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let line = line.strip_prefix("export ").unwrap_or(line);
        let Some((key, value)) = line.split_once('=') else { continue };
        let key = key.trim();
        if !ENV_KEYS.contains(&key) {
            continue;
        }
        let mut value = value.trim();
        if let Some(stripped) = value.strip_prefix('"').and_then(|v| v.strip_suffix('"')) {
            value = stripped;
        } else if let Some(stripped) = value.strip_prefix('\'').and_then(|v| v.strip_suffix('\'')) {
            value = stripped;
        } else if let Some(i) = value.find(" #") {
            value = value[..i].trim_end();
        }
        if !value.is_empty() {
            out.insert(key.to_string(), value.to_string());
        }
    }
    out
}

/// `.env` 가져오기 결과 — 설정 화면이 초안으로 채운다(저장은 사용자가 누른다).
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct EnvDraft {
    pub endpoint_url: String,
    pub prefix_path: String,
    pub client_key: String,
    pub openapi_token: String,
    pub lang: String,
    pub default_model_id: String,
    pub complex_model_id: String,
    /// 파일에서 찾은 키 이름.
    pub found: Vec<String>,
}

pub fn env_draft(values: &HashMap<String, String>) -> EnvDraft {
    let get = |k: &str| values.get(k).cloned().unwrap_or_default();
    let mut found: Vec<String> = values.keys().cloned().collect();
    found.sort();
    EnvDraft {
        endpoint_url: get("FABRIX_ENDPOINT_URL"),
        prefix_path: get("FABRIX_PREFIX_PATH"),
        client_key: get("FABRIX_CLIENT_KEY"),
        openapi_token: get("FABRIX_OPENAPI_TOKEN"),
        lang: get("FABRIX_LANG"),
        default_model_id: get("FABRIX_DEFAULT_MODEL_ID"),
        complex_model_id: get("FABRIX_COMPLEX_MODEL_ID"),
        found,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn no_env(_: &str) -> Option<String> {
        None
    }

    fn cfg(endpoint: &str) -> FabrixConfig {
        FabrixConfig {
            endpoint_url: endpoint.into(),
            client_key: Some("client-jwt".into()),
            openapi_token: Some("token-jwt".into()),
            ..Default::default()
        }
    }

    #[test]
    fn urls_follow_the_reference() {
        let c = resolve(Some(&cfg("https://nsds-api.fabrix-s.samsungsds.com/sds/trial/api-chat/")), &no_env).unwrap();
        assert_eq!(c.models_url(), "https://nsds-api.fabrix-s.samsungsds.com/sds/trial/api-chat/openapi/chat/v1/models");
        assert_eq!(c.messages_url(), "https://nsds-api.fabrix-s.samsungsds.com/sds/trial/api-chat/openapi/chat/v1/messages");
        assert_eq!(c.token_header(), "Bearer token-jwt");
        assert_eq!(c.lang, "ko");
        assert!(!c.looks_like_llm_api());
    }

    #[test]
    fn a_full_base_or_endpoint_url_is_not_doubled() {
        for typed in [
            "https://h/api-chat/openapi/chat/v1",
            "https://h/api-chat/openapi/chat/v1/messages",
            "https://h/api-chat/openapi/chat/v1/models/",
        ] {
            let c = resolve(Some(&cfg(typed)), &no_env).unwrap();
            assert_eq!(c.base_url(), "https://h/api-chat/openapi/chat/v1", "{typed}");
        }
    }

    #[test]
    fn bearer_is_added_once() {
        assert_eq!(bearer("abc"), "Bearer abc");
        assert_eq!(bearer("Bearer abc"), "Bearer abc");
        assert_eq!(bearer(" bearer  abc "), "Bearer abc");
    }

    #[test]
    fn empty_settings_fall_back_to_environment_variables() {
        let env = |k: &str| match k {
            "FABRIX_ENDPOINT_URL" => Some("https://env/api-chat".to_string()),
            "FABRIX_CLIENT_KEY" => Some("c".to_string()),
            "FABRIX_OPENAPI_TOKEN" => Some("Bearer t".to_string()),
            "FABRIX_LANG" => Some("en".to_string()),
            _ => None,
        };
        let c = resolve(None, &env).unwrap();
        assert_eq!(c.messages_url(), "https://env/api-chat/openapi/chat/v1/messages");
        assert_eq!(c.token_header(), "Bearer t");
        assert_eq!(c.lang, "en");
        // 설정에 값이 있으면 그것이 이긴다.
        let c = resolve(Some(&cfg("https://set/api-chat")), &env).unwrap();
        assert_eq!(c.endpoint, "https://set/api-chat");
        assert_eq!(env_keys_present(&env), vec!["FABRIX_ENDPOINT_URL", "FABRIX_CLIENT_KEY", "FABRIX_OPENAPI_TOKEN", "FABRIX_LANG"]);
    }

    #[test]
    fn missing_values_say_what_is_missing() {
        assert!(resolve(None, &no_env).unwrap_err().contains("엔드포인트"));
        let mut c = cfg("https://h/api-chat");
        c.client_key = None;
        assert!(resolve(Some(&c), &no_env).unwrap_err().contains("x-fabrix-client"));
        let mut c = cfg("https://h/api-chat");
        c.openapi_token = Some("  ".into());
        assert!(resolve(Some(&c), &no_env).unwrap_err().contains("x-openapi-token"));
    }

    #[test]
    fn llm_serving_endpoints_are_recognized() {
        let c = resolve(Some(&cfg("https://h/sds/trial/api-llm")), &no_env).unwrap();
        assert!(c.looks_like_llm_api());
    }

    #[test]
    fn env_files_are_read_like_python_dotenv() {
        let text = "# FabriX\nFABRIX_ENDPOINT_URL=https://h/api-chat\nexport FABRIX_CLIENT_KEY=\"eyJ.a\"\nFABRIX_OPENAPI_TOKEN='Bearer eyJ.b'\nFABRIX_LANG=ko # 언어\nOTHER=1\nFABRIX_PREFIX_PATH=\n";
        let v = parse_env_file(text);
        assert_eq!(v.len(), 4);
        let d = env_draft(&v);
        assert_eq!(d.endpoint_url, "https://h/api-chat");
        assert_eq!(d.client_key, "eyJ.a");
        assert_eq!(d.openapi_token, "Bearer eyJ.b");
        assert_eq!(d.lang, "ko");
        assert!(d.found.contains(&"FABRIX_CLIENT_KEY".to_string()));
    }
}
