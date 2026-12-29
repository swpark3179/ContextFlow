//! 앱 ↔ FabriX Chat API 변환 — 바탕화면 FabrixSample2 `fabrix/convert.py` 의 이식(순수 함수).
//!
//! 레퍼런스는 2026-10-18~19 실제 API 호출로 검증됐다(`fixtures/` 는 거기서 캡처한 응답 그대로). 규칙을
//! 바꿀 때는 레퍼런스를 먼저 본다.
//!
//! * 요청 `{modelIds:[GUID], contents:[user, assistant, …, user], systemPrompt?, llmConfig?, isStream}` —
//!   OpenAI 형식이 아니다. `isStream` 을 빼면 스트림으로 답하므로 **항상** 적는다. `llmConfig` 에는 값이 있는
//!   키만 싣는다(null 을 보내면 검증 오류가 날 수 있다).
//! * 응답은 non-stream 이 camelCase, 스트림 이벤트가 snake_case 다(`get` 이 둘 다 읽는다).
//! * 스트림은 `event_status` 로 나뉜다 — 추론은 `THINK`, 답은 `CHUNK`. 이어 붙이면 추론이 답에 섞인다.
//!   `[DONE]` 없이 끝나고 마지막 이벤트에 `finish_reason` 또는 `response_code: "R20000"` 이 온다.
//! * **오류가 HTTP 200 으로도 온다** — 본문 `null`, `status: "ERROR"`, `status: "FILTER_INVALID"`(콘텐츠 필터).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

pub const STATUS_ERROR: &str = "ERROR";
pub const STATUS_FILTERED: &str = "FILTER_INVALID";
pub const RESPONSE_CODE_OK: &str = "R20000";

/// 대화 이력 한 줄 — `user` · `assistant`(· `system`). 마지막 질문은 따로 받는다(`prompt`).
#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

/// `llmConfig` 로 가는 값. `None` 은 싣지 않는다.
#[derive(Default, Clone, Debug, PartialEq)]
pub struct LlmParams {
    pub max_new_tokens: Option<u32>,
    pub temperature: Option<f32>,
    pub top_p: Option<f32>,
    pub top_k: Option<u32>,
    pub seed: Option<i64>,
    pub repetition_penalty: Option<f32>,
}

/// FabriX 호출의 실패 — 화면에 보일 문구와 재시도 여부.
#[derive(Debug, Clone, PartialEq)]
pub struct FabrixError {
    /// HTTP 상태(FabriX 가 200 으로 돌려준 오류는 레퍼런스처럼 400/500/502 로 바꿔 둔다).
    pub status: u16,
    /// 짧은 분류 — `invalid_api_key` · `model_not_found` · `rate_limit_exceeded` · `content_filter` ·
    /// `incomplete_stream` · FabriX `responseCode` …
    pub code: Option<String>,
    pub message: String,
    /// 다시 보내도 결과가 같은가(설정 · 요청 오류). 프런트는 이것을 보고 재시도하지 않는다.
    pub permanent: bool,
    /// 429 의 `Retry-After`(ms).
    pub retry_after_ms: Option<u64>,
}

impl FabrixError {
    pub fn new(status: u16, code: Option<&str>, message: impl Into<String>) -> Self {
        FabrixError {
            status,
            code: code.map(str::to_string),
            message: message.into(),
            permanent: is_permanent(status),
            retry_after_ms: None,
        }
    }

    /// 보내기 전에 걸러 낸 요청 오류.
    pub fn invalid(message: impl Into<String>) -> Self {
        FabrixError::new(400, Some("invalid_request"), message)
    }
}

impl std::fmt::Display for FabrixError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

/// 같은 요청을 다시 보내도 같은 결과인 상태. 408 · 429 · 5xx 는 일시적이라 다시 시도한다.
pub fn is_permanent(status: u16) -> bool {
    matches!(status, 400 | 401 | 403 | 404 | 405 | 422)
}

// ---------------------------------------------------------------------------
// 요청: 앱 → FabriX  POST {base}/messages
// ---------------------------------------------------------------------------

/// (시스템 프롬프트, 이력, 이번 질문) → (`systemPrompt`, `contents`).
///
/// `contents` 는 `[user, assistant, user, …, user]` 교대 배열이고 마지막이 이번 질문이다(`to_fabrix_messages`).
/// * `system` · `developer` 역할은 `systemPrompt` 로 합친다(빈 줄로).
/// * 같은 역할이 이어지면 빈 줄로 합친다.
/// * assistant 로 시작하면 앞에 빈 user 발화(`""`)를 넣는다 — 빈 문자열은 마지막이 아니면 허용된다.
pub fn to_fabrix_messages(
    system: &str,
    history: &[ChatMessage],
    prompt: &str,
) -> Result<(Option<String>, Vec<String>), FabrixError> {
    let mut systems: Vec<String> = Vec::new();
    if !system.trim().is_empty() {
        systems.push(system.to_string());
    }
    let mut turns: Vec<(String, String)> = Vec::new();
    let user_prompt = ChatMessage { role: "user".into(), content: prompt.to_string() };
    for (i, m) in history.iter().chain(std::iter::once(&user_prompt)).enumerate() {
        match m.role.as_str() {
            "system" | "developer" => {
                if !m.content.trim().is_empty() {
                    systems.push(m.content.clone());
                }
                continue;
            }
            "user" | "assistant" => {}
            other => {
                return Err(FabrixError::invalid(format!(
                    "대화 {i}번째 역할 '{other}' 은 FabriX Chat API 가 받지 않습니다(user · assistant · system 만)."
                )))
            }
        }
        match turns.last_mut() {
            Some((role, text)) if *role == m.role => {
                let joined: Vec<&str> =
                    [text.as_str(), m.content.as_str()].into_iter().filter(|t| !t.is_empty()).collect();
                *text = joined.join("\n\n");
            }
            _ => turns.push((m.role.clone(), m.content.clone())),
        }
    }
    match turns.last() {
        Some((role, text)) if role == "user" && !text.trim().is_empty() => {}
        _ => return Err(FabrixError::invalid("질문이 비어 있습니다 (FabriX: 'message is empty').")),
    }
    if turns.first().map(|(r, _)| r == "assistant").unwrap_or(false) {
        turns.insert(0, ("user".into(), String::new()));
    }
    let system_prompt = Some(systems.join("\n\n")).filter(|s| !s.trim().is_empty());
    Ok((system_prompt, turns.into_iter().map(|(_, t)| t).collect()))
}

/// FabriX `POST /messages` 본문(`to_fabrix_request`). `isStream` 은 언제나 적는다.
pub fn to_fabrix_request(
    model: &str,
    system: &str,
    history: &[ChatMessage],
    prompt: &str,
    params: &LlmParams,
    stream: bool,
) -> Result<Value, FabrixError> {
    let model = model.trim();
    if model.is_empty() {
        return Err(FabrixError::invalid("모델을 고르세요 — FabriX 모델 id(GUID)가 필요합니다."));
    }
    let (system_prompt, contents) = to_fabrix_messages(system, history, prompt)?;

    let mut cfg = Map::new();
    if let Some(v) = params.max_new_tokens {
        cfg.insert("max_new_tokens".into(), json!(v));
    }
    if let Some(v) = params.temperature {
        // f32 → JSON 은 0.2 가 0.20000000298… 로 나간다. 소수 4자리로 반올림해 보낸다.
        cfg.insert("temperature".into(), json!(round4(v)));
    }
    if let Some(v) = params.top_p {
        cfg.insert("top_p".into(), json!(round4(v)));
    }
    if let Some(v) = params.top_k {
        cfg.insert("top_k".into(), json!(v));
    }
    if let Some(v) = params.seed {
        cfg.insert("seed".into(), json!(v));
    }
    if let Some(v) = params.repetition_penalty {
        cfg.insert("repetition_penalty".into(), json!(round4(v)));
    }

    let mut body = Map::new();
    body.insert("modelIds".into(), json!([model]));
    body.insert("contents".into(), json!(contents));
    body.insert("isStream".into(), json!(stream));
    if let Some(sp) = system_prompt {
        body.insert("systemPrompt".into(), json!(sp));
    }
    if !cfg.is_empty() {
        body.insert("llmConfig".into(), Value::Object(cfg));
    }
    Ok(Value::Object(body))
}

fn round4(v: f32) -> f64 {
    ((v as f64) * 10_000.0).round() / 10_000.0
}

// ---------------------------------------------------------------------------
// 응답 공통
// ---------------------------------------------------------------------------

fn camel(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    let mut up = false;
    for c in name.chars() {
        if c == '_' {
            up = true;
        } else if up {
            out.extend(c.to_uppercase());
            up = false;
        } else {
            out.push(c);
        }
    }
    out
}

/// non-stream 은 camelCase, 스트림은 snake_case — 둘 다 읽는다. `null` 은 없는 것으로 본다.
pub fn get<'a>(raw: &'a Value, name: &str) -> Option<&'a Value> {
    raw.get(name).or_else(|| raw.get(camel(name))).filter(|v| !v.is_null())
}

fn get_str<'a>(raw: &'a Value, name: &str) -> Option<&'a str> {
    get(raw, name).and_then(Value::as_str)
}

const HINT_TOKEN: &str = "x-openapi-token 값을 확인하세요('Bearer ' 접두사 포함, 만료 여부).";
const HINT_CLIENT: &str = "x-fabrix-client 값이 잘못되었거나 만료되었습니다.";
const HINT_MODEL: &str =
    "모델 id 는 모델 목록(GET {base}/models)의 GUID 여야 합니다. 숫자 id(16, 70)는 LLM Serving API(api-llm) 전용입니다.";
const HINT_NULL: &str =
    "FabriX 가 HTTP 200 + 빈(null) 본문을 돌려줬습니다 — 모델이 비었거나 질문이 없는 요청입니다.";
const HINT_PATH: &str =
    "이 주소에 해당 경로가 없습니다. 엔드포인트가 Chat API(…/api-chat)인지, 경로 접두사(openapi/chat/v1)가 맞는지 확인하세요.";

fn with_hint(message: &str, hint: &str) -> String {
    format!("{message}\n→ {hint}")
}

/// FabriX 가 HTTP 200 으로 돌려준 오류(`check_fabrix_status`). 콘텐츠 필터는 오류가 아니다(호출부가 따로 본다).
pub fn check_status(raw: &Value) -> Result<(), FabrixError> {
    if raw.is_null() {
        return Err(FabrixError::new(400, None, format!("FabriX 오류 — {HINT_NULL}")));
    }
    if !raw.is_object() {
        return Err(FabrixError::new(502, None, format!("FabriX 응답 형식 오류: {}", clip(&raw.to_string(), 300))));
    }
    if get_str(raw, "status") != Some(STATUS_ERROR) {
        return Ok(());
    }
    let code = get_str(raw, "response_code");
    let content = get_str(raw, "content").unwrap_or("FabriX 처리 오류");
    let detail = format!("{} {}", code.unwrap_or(""), content).to_lowercase();
    let status = if detail.contains("validation") { 400 } else { 500 };
    Err(FabrixError::new(status, code, format!("FabriX 처리 오류 — {}", clip(content, 1000))))
}

/// 콘텐츠 필터 차단 문구 — `The content was blocked by the filter (Personal Information)`.
pub fn refusal(raw: &Value) -> String {
    let message = get_str(raw, "content").filter(|s| !s.trim().is_empty()).unwrap_or("The content was blocked by the filter");
    let category = get(raw, "filter_block_reason")
        .and_then(|r| r.get("ko").or_else(|| r.get("en")))
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty());
    match category {
        Some(c) => format!("{message} ({c})"),
        None => message.to_string(),
    }
}

/// 필터 차단을 화면 문구로. 재시도해도 같으므로 영구 실패다.
pub fn filter_error(raw: &Value) -> FabrixError {
    FabrixError::new(
        400,
        Some("content_filter"),
        format!(
            "FabriX 콘텐츠 필터에 막혔습니다 — {}\n→ 주민등록번호 · 전화번호 같은 개인정보나 민감한 내용을 빼고 다시 물어보세요.",
            refusal(raw)
        ),
    )
}

fn clip(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        s.to_string()
    } else {
        format!("{}…", s.chars().take(n).collect::<String>())
    }
}

// ---------------------------------------------------------------------------
// non-stream 응답
// ---------------------------------------------------------------------------

/// non-stream 응답에서 꺼낸 것.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Completion {
    pub content: String,
    pub reasoning: Option<String>,
    pub finish_reason: String,
}

/// non-stream 본문 → 답. HTTP 200 오류 · 필터는 `Err`.
pub fn parse_completion(raw: &Value) -> Result<Completion, FabrixError> {
    check_status(raw)?;
    if get_str(raw, "status") == Some(STATUS_FILTERED) {
        return Err(filter_error(raw));
    }
    Ok(Completion {
        content: get_str(raw, "content").unwrap_or("").to_string(),
        reasoning: get_str(raw, "reasoning_content").map(str::to_string),
        finish_reason: get_str(raw, "finish_reason").unwrap_or("stop").to_string(),
    })
}

// ---------------------------------------------------------------------------
// 스트림 응답 (SSE)
// ---------------------------------------------------------------------------

/// 스트림 이벤트 하나가 앱에 주는 것.
#[derive(Debug, Clone, PartialEq)]
pub enum Delta {
    /// 답 조각(`CHUNK`).
    Text(String),
    /// 추론 조각(`THINK` · `reasoning_content`).
    Thinking(String),
    /// 진행 알림(`REQUEST_ANALYSIS` · `FINAL_ANSWER` · `STATUS` …) — 정지 감시를 다시 감고 단계를 보인다.
    Status(String),
    /// 출력 상한에 닿아 끊겼다고 FabriX 가 알려 줬다(`truncated: true` · `finish_reason: "length"`).
    Truncated,
    /// 완료 이벤트.
    Finished,
}

/// FabriX SSE 이벤트를 하나씩 받아 `Delta` 로 바꾼다(`StreamConverter`).
///
/// * `status: "ERROR"` → **그 이벤트의 글을 내보내기 전에** 오류. 예전 커넥터는 오류 문구를 답으로 흘린
///   뒤 오류를 냈고, 받은 글이 비지 않아 호출부가 그것을 답으로 해석하려 했다.
/// * `status: "FILTER_INVALID"` → 영구 실패(`content_filter`). 재시도해도 같다.
/// * 완료 이벤트 없이 끝나면 `close()` 가 `incomplete_stream` 오류 — 끊긴 스트림을 성공으로 보지 않는다.
/// * 답(`CHUNK`)이 한 글자도 없이 끝나면 `blank_note()` 가 무엇이 왔는지 알려 준다. 추론만 하고 끝난 것인지, 답이 앱이
///   모르는 이벤트에 실려 온 것인지는 화면에 보이는 "빈 답" 만으로 가릴 수 없다.
#[derive(Debug, Default)]
pub struct StreamConverter {
    pub finished: bool,
    /// 완료 이벤트의 `finish_reason`(없으면 `response_code` 로 끝났다).
    finish_reason: Option<String>,
    /// 답 · 추론 글자 수.
    text_chars: usize,
    think_chars: usize,
    /// 글이 실려 왔지만 답도 추론도 아니어서 쓰지 않은 이벤트 → 글자 수. 완료 뒤에 온 것은 `이름(완료 뒤)`.
    unused: BTreeMap<String, usize>,
}

impl StreamConverter {
    pub fn new() -> Self {
        StreamConverter::default()
    }

    pub fn feed(&mut self, raw: &Value) -> Result<Vec<Delta>, FabrixError> {
        if self.finished {
            let late = get_str(raw, "content").map(|t| t.chars().count()).unwrap_or(0);
            if late > 0 {
                let event = get_str(raw, "event_status").unwrap_or("?");
                *self.unused.entry(format!("{event}(완료 뒤)")).or_default() += late;
            }
            return Ok(Vec::new());
        }
        check_status(raw)?;
        if get_str(raw, "status") == Some(STATUS_FILTERED) {
            self.finished = true;
            return Err(filter_error(raw));
        }
        let mut out = Vec::new();
        let text = get_str(raw, "content").unwrap_or("");
        let event = get_str(raw, "event_status").unwrap_or("");
        match event {
            "THINK" if !text.is_empty() => {
                self.think_chars += text.chars().count();
                out.push(Delta::Thinking(text.to_string()));
            }
            "CHUNK" if !text.is_empty() => {
                self.text_chars += text.chars().count();
                out.push(Delta::Text(text.to_string()));
            }
            "THINK" | "CHUNK" => {}
            other => {
                if !text.is_empty() {
                    let name = if other.is_empty() { "?" } else { other };
                    *self.unused.entry(name.to_string()).or_default() += text.chars().count();
                }
                if !other.is_empty() {
                    out.push(Delta::Status(other.to_string()));
                }
            }
        }
        if let Some(r) = get_str(raw, "reasoning_content").filter(|r| !r.is_empty()) {
            self.think_chars += r.chars().count();
            out.push(Delta::Thinking(r.to_string()));
        }
        let finish = get_str(raw, "finish_reason");
        if get(raw, "truncated").and_then(Value::as_bool) == Some(true) || finish == Some("length") {
            out.push(Delta::Truncated);
        }
        if finish.is_some() || get_str(raw, "response_code") == Some(RESPONSE_CODE_OK) {
            self.finished = true;
            self.finish_reason = finish.map(str::to_string);
            out.push(Delta::Finished);
        }
        Ok(out)
    }

    /// 답이 한 글자도 없이 끝났을 때 무엇이 왔는지 — `종료 stop · 추론 8,123자 · 쓰지 않은 이벤트 ANSWER 240자`. 답이 있거나
    /// 끝나지 않았으면 `None`. 글의 내용은 싣지 않는다(글자 수만).
    pub fn blank_note(&self) -> Option<String> {
        if !self.finished || self.text_chars > 0 {
            return None;
        }
        let mut parts = vec![
            format!("종료 {}", self.finish_reason.as_deref().unwrap_or(RESPONSE_CODE_OK)),
            format!("추론 {}자", self.think_chars),
        ];
        if !self.unused.is_empty() {
            let list: Vec<String> = self.unused.iter().map(|(k, n)| format!("{k} {n}자")).collect();
            parts.push(format!("쓰지 않은 이벤트 {}", list.join(", ")));
        }
        Some(parts.join(" · "))
    }

    /// 스트림이 끝났을 때. 완료 이벤트가 없었으면 오류(재시도할 만하다).
    pub fn close(&self) -> Result<(), FabrixError> {
        if self.finished {
            Ok(())
        } else {
            Err(FabrixError::new(
                502,
                Some("incomplete_stream"),
                "FabriX 스트림이 완료 이벤트 없이 끝났습니다 — 연결이 중간에 끊겼을 수 있습니다.",
            ))
        }
    }
}

/// SSE `data:` 한 줄의 값. JSON 이 아니면 `None`(무시한다).
pub fn parse_data(data: &str) -> Option<Value> {
    serde_json::from_str(data.trim()).ok()
}

// ---------------------------------------------------------------------------
// 모델 목록: GET {base}/models
// ---------------------------------------------------------------------------

/// 모델 하나 — 선택기에 그릴 것. 설명의 `[Context]` · `[Speed]` · `[Price]` 줄을 나눠 둔다.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ModelInfo {
    /// 채팅 요청의 `modelIds` 에 넣는 값(GUID).
    pub id: String,
    pub label: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub description: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub context: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub speed: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub price: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub cutoff: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tools: Vec<String>,
    /// UUIDv7 의 생성 시각(초). 알 수 없으면 0.
    #[serde(skip_serializing_if = "is_zero")]
    pub created: i64,
}

fn is_zero(v: &i64) -> bool {
    *v == 0
}

/// `[{languageCode, content}]` → `lang` → `en` → 첫 항목. 문자열이면 그대로.
fn pick_lang(items: Option<&Value>, lang: &str) -> Option<String> {
    let items = items?;
    if let Some(s) = items.as_str() {
        return Some(s.trim().to_string()).filter(|s| !s.is_empty());
    }
    let arr = items.as_array()?;
    let content = |v: &Value| {
        v.get("content").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
    };
    let by = |code: &str| {
        arr.iter().find(|v| v.get("languageCode").and_then(Value::as_str) == Some(code)).and_then(content)
    };
    by(lang).or_else(|| by("en")).or_else(|| arr.iter().find_map(content))
}

/// `요약\n[Tools] A, B\n[Context] 128K\n[Speed] Fast\n[Price] Low` 를 나눈다.
fn parse_description(text: &str, m: &mut ModelInfo) {
    let mut summary: Vec<&str> = Vec::new();
    for line in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
        let meta = line.strip_prefix('[').and_then(|rest| {
            let (key, value) = rest.split_once(']')?;
            key.chars().all(|c| c.is_ascii_alphabetic()).then(|| (key.to_ascii_lowercase(), value.trim()))
        });
        match meta {
            Some((key, value)) => match key.as_str() {
                "context" => m.context = value.to_string(),
                "speed" => m.speed = value.to_string(),
                "price" => m.price = value.to_string(),
                "cutoff" => m.cutoff = value.to_string(),
                "tools" => {
                    m.tools = value.split(',').map(str::trim).filter(|t| !t.is_empty()).map(str::to_string).collect()
                }
                _ => {}
            },
            None => summary.push(line),
        }
    }
    m.description = summary.join(" ");
}

/// modelId 는 UUIDv7 — 앞 48비트가 ms 타임스탬프다. 아니면 0.
pub fn created_from_guid(guid: &str) -> i64 {
    let hex: String = guid.chars().filter(|c| *c != '-').collect();
    if hex.len() != 32 || !hex.chars().all(|c| c.is_ascii_hexdigit()) || hex.as_bytes()[12] != b'7' {
        return 0;
    }
    i64::from_str_radix(&hex[..12], 16).map(|ms| ms / 1000).unwrap_or(0)
}

/// 모델 id 가 GUID 모양인가 — 화면이 이름을 잘못 적은 칸을 짚는 데 쓴다.
pub fn looks_like_guid(id: &str) -> bool {
    let hex: String = id.trim().chars().filter(|c| *c != '-').collect();
    hex.len() == 32 && hex.chars().all(|c| c.is_ascii_hexdigit())
}

/// 모델 목록 본문 → 선택지. 맨 배열(실제 응답) 또는 `{data:[…]}`.
pub fn parse_models(body: &str, lang: &str) -> Result<Vec<ModelInfo>, String> {
    let v: Value = serde_json::from_str(body).map_err(|e| format!("모델 목록 JSON 파싱 실패: {e}"))?;
    let arr = v
        .as_array()
        .or_else(|| v.get("data").and_then(Value::as_array))
        .ok_or("모델 목록 형식 오류: 배열을 찾지 못했습니다")?;
    let mut out: Vec<ModelInfo> = Vec::new();
    for item in arr {
        let id = match item.get("modelId") {
            Some(Value::String(s)) => s.trim().to_string(),
            Some(Value::Number(n)) => n.to_string(),
            _ => continue,
        };
        if id.is_empty() || out.iter().any(|m| m.id == id) {
            continue;
        }
        let mut m = ModelInfo { created: created_from_guid(&id), ..Default::default() };
        m.label = pick_lang(item.get("name"), lang).unwrap_or_else(|| id.clone());
        if let Some(d) = pick_lang(item.get("description"), lang) {
            parse_description(&d, &mut m);
        }
        // 이름이 같은 모델이 둘이면 선택기에서 구별할 수 없다 — id 앞부분을 덧붙인다.
        if out.iter().any(|o| o.label == m.label) {
            m.label = format!("{} · {}", m.label, &id[..id.len().min(8)]);
        }
        m.id = id;
        out.push(m);
    }
    if out.is_empty() {
        return Err("모델 목록이 비어 있습니다".to_string());
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// 오류: 계층마다 다른 본문 → 한 문구
// ---------------------------------------------------------------------------

/// HTTP 오류 응답(또는 200 + 오류 본문)을 화면 문구로(`to_openai_error`).
///
/// | 계층 | 본문 |
/// | --- | --- |
/// | WSO2 게이트웨이 | `{"code":"900901","message","description"}` — 토큰 · 경로 · 호출 한도 |
/// | OIDC | `{"statusCode":401,"code":"OIDC-TOKEN-17",…}` — x-fabrix-client |
/// | 모델 관리 | `{"error":"Not Found","detailMessage","errorCode"}` — 없는 modelId |
/// | FastAPI 검증 | `{"detail":[{"loc","msg"}]}` — 422 |
/// | FabriX 처리 | HTTP 200 + `{"status":"ERROR","content"}` / `null` |
pub fn map_error(status: u16, body: &str, retry_after: Option<&str>) -> FabrixError {
    let raw: Value = serde_json::from_str(body.trim()).unwrap_or_else(|_| Value::String(body.trim().to_string()));
    let mut code: Option<String> = match status {
        401 => Some("invalid_api_key".into()),
        403 => Some("permission_denied".into()),
        404 => Some("not_found".into()),
        405 => Some("method_not_allowed".into()),
        408 => Some("timeout".into()),
        429 => Some("rate_limit_exceeded".into()),
        _ => None,
    };
    let message: String = if raw.is_null() {
        HINT_NULL.to_string()
    } else if get_str(&raw, "status") == Some(STATUS_ERROR) {
        if let Some(c) = get_str(&raw, "response_code") {
            code = Some(c.to_string());
        }
        get_str(&raw, "content").unwrap_or("FabriX 처리 오류").to_string()
    } else if let Some(detail) = raw.get("detail").and_then(Value::as_array) {
        let parts: Vec<String> = detail
            .iter()
            .map(|item| {
                let loc: Vec<String> = item
                    .get("loc")
                    .and_then(Value::as_array)
                    .map(|l| {
                        l.iter()
                            .map(|p| p.as_str().map(str::to_string).unwrap_or_else(|| p.to_string()))
                            .filter(|p| p != "body")
                            .collect()
                    })
                    .unwrap_or_default();
                let loc = if loc.is_empty() { "body".to_string() } else { loc.join(".") };
                format!("{loc}: {}", item.get("msg").and_then(Value::as_str).unwrap_or(""))
            })
            .collect();
        if parts.is_empty() {
            format!("HTTP {status}")
        } else {
            parts.join("; ")
        }
    } else if raw.get("code").and_then(Value::as_str).map(|c| c.starts_with("OIDC")).unwrap_or(false) {
        let m = raw.get("message").or_else(|| raw.get("error")).and_then(Value::as_str).unwrap_or("인증 오류");
        with_hint(&format!("{m} ({})", raw["code"].as_str().unwrap_or("")), HINT_CLIENT)
    } else if raw.get("errorCode").is_some() {
        let detail = raw.get("detailMessage").and_then(Value::as_str).unwrap_or("");
        let inner = detail
            .find("'message': '")
            .map(|i| &detail[i + "'message': '".len()..])
            .and_then(|rest| rest.split('\'').next())
            .unwrap_or(detail);
        let head = raw.get("message").and_then(Value::as_str).unwrap_or("");
        let m = format!("{head}: {inner}").trim_matches(|c| c == ':' || c == ' ').to_string();
        if status == 404 && detail.to_lowercase().contains("model") {
            code = Some("model_not_found".into());
            with_hint(&m, HINT_MODEL)
        } else {
            m
        }
    } else if let Some(c) = raw.get("code").and_then(|c| c.as_str().map(str::to_string).or_else(|| Some(c.to_string()))) {
        let mut m = raw.get("message").and_then(Value::as_str).unwrap_or("").to_string();
        if m.is_empty() {
            m = format!("HTTP {status}");
        }
        if let Some(d) = raw.get("description").and_then(Value::as_str).filter(|d| !d.is_empty()) {
            m = format!("{m}: {d}");
        }
        if c.starts_with("9009") {
            with_hint(&m, HINT_TOKEN)
        } else if m.contains("No matching resource") {
            with_hint(&m, HINT_PATH)
        } else {
            m
        }
    } else {
        let s = raw.as_str().map(str::to_string).unwrap_or_else(|| raw.to_string());
        if s.trim().is_empty() {
            format!("HTTP {status}")
        } else {
            clip(&s, 1000)
        }
    };

    let mut err = FabrixError::new(status, code.as_deref(), format!("FabriX HTTP {status} — {message}"));
    if status == 429 {
        err.retry_after_ms = retry_after.and_then(|s| s.trim().parse::<u64>().ok()).map(|secs| secs.min(300) * 1000);
    }
    err
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 레퍼런스가 캡처한 fixture 하나.
    fn fixture(name: &str) -> Value {
        let text = match name {
            "chat_stream_gpt_oss" => include_str!("fixtures/chat_stream_gpt_oss.json"),
            "chat_stream_samsung" => include_str!("fixtures/chat_stream_samsung.json"),
            "chat_stream_filter_blocked" => include_str!("fixtures/chat_stream_filter_blocked.json"),
            "chat_stream_error_bad_llm_config" => include_str!("fixtures/chat_stream_error_bad_llm_config.json"),
            "chat_basic_samsung" => include_str!("fixtures/chat_basic_samsung.json"),
            "chat_basic_gpt_oss" => include_str!("fixtures/chat_basic_gpt_oss.json"),
            "chat_filter_blocked" => include_str!("fixtures/chat_filter_blocked.json"),
            "chat_null_missing_contents" => include_str!("fixtures/chat_null_missing_contents.json"),
            "error_401_invalid_token" => include_str!("fixtures/error_401_invalid_token.json"),
            "error_401_missing_bearer" => include_str!("fixtures/error_401_missing_bearer.json"),
            "error_401_invalid_client" => include_str!("fixtures/error_401_invalid_client.json"),
            "error_404_unknown_model" => include_str!("fixtures/error_404_unknown_model.json"),
            "error_404_wrong_path" => include_str!("fixtures/error_404_wrong_path.json"),
            "error_422_missing_model_ids" => include_str!("fixtures/error_422_missing_model_ids.json"),
            "error_429_rate_limit" => include_str!("fixtures/error_429_rate_limit.json"),
            "models_list" => include_str!("fixtures/models_list.json"),
            other => panic!("fixture 없음: {other}"),
        };
        serde_json::from_str(text).unwrap()
    }

    /// 스트림 fixture 를 끝까지 먹인다 → (답, 추론, 끝남, 오류).
    fn run_stream(f: &Value) -> (String, String, bool, Option<FabrixError>) {
        let mut conv = StreamConverter::new();
        let (mut text, mut think) = (String::new(), String::new());
        for line in f["response"]["sse"].as_array().unwrap() {
            let line = line.as_str().unwrap();
            let Some(data) = line.trim().strip_prefix("data:") else { continue };
            let Some(raw) = parse_data(data) else { continue };
            match conv.feed(&raw) {
                Ok(ds) => {
                    for d in ds {
                        match d {
                            Delta::Text(t) => text.push_str(&t),
                            Delta::Thinking(t) => think.push_str(&t),
                            _ => {}
                        }
                    }
                }
                Err(e) => return (text, think, conv.finished, Some(e)),
            }
        }
        let err = conv.close().err();
        (text, think, conv.finished, err)
    }

    /// 레퍼런스의 기대 청크를 모은다 → (답, 추론).
    fn expected_stream(f: &Value) -> (String, String) {
        let (mut text, mut think) = (String::new(), String::new());
        for chunk in f["expected_openai"]["chunks"].as_array().unwrap() {
            for choice in chunk["choices"].as_array().unwrap() {
                text.push_str(choice["delta"]["content"].as_str().unwrap_or(""));
                think.push_str(choice["delta"]["reasoning"].as_str().unwrap_or(""));
            }
        }
        (text, think)
    }

    #[test]
    fn stream_splits_reasoning_from_the_answer_like_the_reference() {
        for name in ["chat_stream_gpt_oss", "chat_stream_samsung"] {
            let f = fixture(name);
            let (text, think, finished, err) = run_stream(&f);
            assert!(err.is_none(), "{name}: {err:?}");
            assert!(finished, "{name}");
            let (want_text, want_think) = expected_stream(&f);
            assert_eq!(text, want_text, "{name}");
            assert_eq!(think, want_think, "{name}");
            assert!(!text.is_empty(), "{name}");
        }
        // gpt-oss 는 추론 모델이라 THINK 가 따로 온다 — 답에 섞이면 안 된다.
        let (text, think, _, _) = run_stream(&fixture("chat_stream_gpt_oss"));
        assert!(!think.is_empty());
        assert!(!text.contains(&think));
    }

    #[test]
    fn stream_filter_is_a_permanent_content_filter_error() {
        let (text, _, _, err) = run_stream(&fixture("chat_stream_filter_blocked"));
        let err = err.expect("필터 오류");
        assert_eq!(err.code.as_deref(), Some("content_filter"));
        assert!(err.permanent);
        assert!(err.message.contains("Personal Information"));
        assert!(text.is_empty());
    }

    #[test]
    fn stream_error_event_never_leaks_into_the_answer() {
        let f = fixture("chat_stream_error_bad_llm_config");
        let (text, _, _, err) = run_stream(&f);
        let err = err.expect("스트림 안의 ERROR");
        assert_eq!(err.status, 400, "validation 오류는 400");
        assert!(err.permanent);
        assert!(text.is_empty(), "오류 문구가 답으로 흘렀다: {text}");
        assert!(err.message.contains("validation"));
    }

    #[test]
    fn a_stream_without_a_finish_event_is_incomplete() {
        let mut conv = StreamConverter::new();
        let ev = json!({"event_status":"CHUNK","content":"반쯤","status":"SUCCESS"});
        assert_eq!(conv.feed(&ev).unwrap(), vec![Delta::Text("반쯤".into())]);
        let err = conv.close().unwrap_err();
        assert_eq!(err.code.as_deref(), Some("incomplete_stream"));
        assert!(!err.permanent);
    }

    #[test]
    fn progress_events_become_status_and_truncation_is_reported() {
        let mut conv = StreamConverter::new();
        assert_eq!(
            conv.feed(&json!({"event_status":"REQUEST_ANALYSIS","content":null})).unwrap(),
            vec![Delta::Status("REQUEST_ANALYSIS".into())]
        );
        let last = json!({"event_status":"CHUNK","content":"","finish_reason":"length","response_code":"R20000"});
        assert_eq!(conv.feed(&last).unwrap(), vec![Delta::Truncated, Delta::Finished]);
        assert!(conv.close().is_ok());
    }

    /// 추론만 하고 끝난 스트림 — 오류가 아니지만 무엇이 왔는지 남긴다. 답이 있으면 남기지 않는다.
    #[test]
    fn a_blank_answer_leaves_a_note_of_what_came() {
        let ev = |event: &str, content: &str| json!({"event_status": event, "content": content, "status": "SUCCESS"});
        let done = json!({"event_status":"CHUNK","content":"","finish_reason":"stop","response_code":"R20000"});

        let mut conv = StreamConverter::new();
        conv.feed(&ev("THINK", "요청을 읽자")).unwrap();
        assert_eq!(conv.blank_note(), None, "끝나기 전에는 없다");
        assert_eq!(conv.feed(&ev("ANSWER", "답입니다")).unwrap(), vec![Delta::Status("ANSWER".into())]);
        conv.feed(&done).unwrap();
        assert!(conv.feed(&ev("CHUNK", "늦은 답")).unwrap().is_empty());
        assert_eq!(
            conv.blank_note().as_deref(),
            Some("종료 stop · 추론 6자 · 쓰지 않은 이벤트 ANSWER 4자, CHUNK(완료 뒤) 4자")
        );

        let mut conv = StreamConverter::new();
        conv.feed(&ev("THINK", "생각")).unwrap();
        conv.feed(&ev("CHUNK", "답")).unwrap();
        conv.feed(&done).unwrap();
        assert_eq!(conv.blank_note(), None);
    }

    #[test]
    fn non_stream_bodies_and_200_errors() {
        let ok = fixture("chat_basic_samsung");
        let c = parse_completion(&ok["response"]["body"]).unwrap();
        assert_eq!(c.content, ok["expected_openai"]["body"]["choices"][0]["message"]["content"].as_str().unwrap());

        let gpt = fixture("chat_basic_gpt_oss");
        let c = parse_completion(&gpt["response"]["body"]).unwrap();
        assert_eq!(c.content, gpt["expected_openai"]["body"]["choices"][0]["message"]["content"].as_str().unwrap());
        assert_eq!(c.finish_reason, "stop");

        let filtered = fixture("chat_filter_blocked");
        let e = parse_completion(&filtered["response"]["body"]).unwrap_err();
        assert_eq!(e.code.as_deref(), Some("content_filter"));

        let null = fixture("chat_null_missing_contents");
        let e = parse_completion(&null["response"]["body"]).unwrap_err();
        assert_eq!(e.status, 400);
    }

    #[test]
    fn http_errors_map_with_hints_and_retry_rules() {
        let cases = [
            ("error_401_invalid_token", "invalid_api_key", "x-openapi-token", true),
            ("error_401_missing_bearer", "invalid_api_key", "Bearer", true),
            ("error_401_invalid_client", "invalid_api_key", "x-fabrix-client", true),
            ("error_404_unknown_model", "model_not_found", "GUID", true),
            ("error_404_wrong_path", "not_found", "api-chat", true),
            ("error_422_missing_model_ids", "", "modelIds", true),
            ("error_429_rate_limit", "rate_limit_exceeded", "throttled", false),
        ];
        for (name, code, needle, permanent) in cases {
            let f = fixture(name);
            let r = &f["response"];
            let status = r["status"].as_u64().unwrap() as u16;
            let body = r["body"].to_string();
            let retry = r["headers"]["Retry-After"].as_str();
            let e = map_error(status, &body, retry);
            assert_eq!(e.code.as_deref().unwrap_or(""), code, "{name}: {e:?}");
            assert!(e.message.contains(needle), "{name}: {}", e.message);
            assert_eq!(e.permanent, permanent, "{name}");
            assert!(e.message.starts_with(&format!("FabriX HTTP {status}")), "{name}");
        }
        let rl = fixture("error_429_rate_limit");
        let e = map_error(429, &rl["response"]["body"].to_string(), Some("60"));
        assert_eq!(e.retry_after_ms, Some(60_000));
    }

    #[test]
    fn request_body_follows_the_reference() {
        // 레퍼런스가 실제로 보낸 본문과 같다(null 키 없음 · isStream 명시 · systemPrompt 생략).
        let f = fixture("chat_stream_gpt_oss");
        let want = &f["request"]["body"];
        let model = want["modelIds"][0].as_str().unwrap();
        let prompt = want["contents"][0].as_str().unwrap();
        let body = to_fabrix_request(model, "", &[], prompt, &LlmParams::default(), true).unwrap();
        assert_eq!(&body, want);

        let params = LlmParams { max_new_tokens: Some(2048), temperature: Some(0.2), ..Default::default() };
        let body = to_fabrix_request(model, "친절하게", &[], "안녕?", &params, false).unwrap();
        assert_eq!(body["isStream"], json!(false));
        assert_eq!(body["systemPrompt"], json!("친절하게"));
        assert_eq!(body["llmConfig"], json!({"max_new_tokens": 2048, "temperature": 0.2}));
        assert!(body["llmConfig"].get("seed").is_none());
    }

    #[test]
    fn history_becomes_alternating_contents() {
        let h = |role: &str, content: &str| ChatMessage { role: role.into(), content: content.into() };
        let history = vec![
            h("system", "규칙"),
            h("assistant", "안녕하세요"),
            h("user", "첫 질문"),
            h("user", "덧붙임"),
            h("assistant", "첫 답"),
        ];
        let (sys, contents) = to_fabrix_messages("기본", &history, "이번 질문").unwrap();
        assert_eq!(sys.as_deref(), Some("기본\n\n규칙"));
        assert_eq!(contents, vec!["", "안녕하세요", "첫 질문\n\n덧붙임", "첫 답", "이번 질문"]);

        assert!(to_fabrix_messages("", &[], "  ").is_err());
        assert!(to_fabrix_request("", "", &[], "q", &LlmParams::default(), false).is_err());
    }

    #[test]
    fn models_parse_names_and_metadata() {
        let f = fixture("models_list");
        let body = f["response"]["body"].to_string();
        let models = parse_models(&body, "ko").unwrap();
        assert!(models.len() >= 3);
        let gpt = models.iter().find(|m| m.id == "019a774a-c6ad-7518-b37c-d651c2696c66").expect("gpt-oss");
        assert!(gpt.label.contains("gpt-oss"));
        assert!(!gpt.context.is_empty() && !gpt.speed.is_empty() && !gpt.price.is_empty(), "{gpt:?}");
        assert!(gpt.created > 1_700_000_000);
        assert!(!gpt.description.contains("[Context]"));
        assert!(models.iter().all(|m| looks_like_guid(&m.id)));
    }

    #[test]
    fn guid_helpers() {
        assert!(looks_like_guid("019a774a-c6ad-7518-b37c-d651c2696c66"));
        assert!(!looks_like_guid("Glm 5.2"));
        assert!(!looks_like_guid("16"));
        assert_eq!(created_from_guid("not-a-guid"), 0);
    }
}
