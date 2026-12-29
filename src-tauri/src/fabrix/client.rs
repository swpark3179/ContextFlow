//! FabriX Chat API 호출 — 실행(스트림) · 모델 목록 · 연결 테스트 · `.env` 가져오기.
//!
//! **non-proxy**: 사내 프록시(`HTTP(S)_PROXY`)를 거치면 응답 없이 ReadTimeout 이 난다(레퍼런스
//! `docs/NON_PROXY.md`). reqwest 는 `.no_proxy()` 로 환경변수 프록시를 무시한다 — 전역 환경변수는 건드리지
//! 않는다(다른 도구가 쓴다).

use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;

use super::config::{self, Conn};
use super::convert::{self, Completion, Delta, FabrixError, LlmParams, ModelInfo, StreamConverter};
use crate::ai_settings;
use crate::run::{RunArgs, RunEvent, DEFAULT_MAX_TOKENS, DEFAULT_TEMPERATURE};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
/// 레퍼런스의 요청 타임아웃(`config.py`). 모델 목록 · non-stream 질의에 쓴다.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(180);
const PROBE_TIMEOUT: Duration = Duration::from_secs(60);

/// `timeout` 은 반드시 준다 — reqwest blocking 은 비워 두면 기본 30초를 헤더 대기 · 본문 읽기마다 건다.
pub(crate) fn http(conn: &Conn, timeout: Duration) -> Result<reqwest::blocking::Client, FabrixError> {
    reqwest::blocking::Client::builder()
        .no_proxy()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(timeout)
        .danger_accept_invalid_certs(conn.allow_invalid_certs)
        .build()
        .map_err(|e| FabrixError::new(500, None, format!("HTTP 클라이언트를 만들지 못했습니다: {e}")))
}

pub(crate) fn auth(req: reqwest::blocking::RequestBuilder, conn: &Conn) -> reqwest::blocking::RequestBuilder {
    req.header("x-fabrix-client", conn.client_key.trim()).header("x-openapi-token", conn.token_header())
}

/// 연결 자체가 안 됐을 때(DNS · TLS · 타임아웃). 일시적일 수 있어 재시도 대상이다.
pub(crate) fn send_error(conn: &Conn, e: reqwest::Error) -> FabrixError {
    let mut msg = format!("FabriX 에 연결하지 못했습니다: {e}");
    if e.is_timeout() {
        msg.push_str("\n→ 응답이 없습니다. 사내망에서 직접 연결되는지(프록시 없이), 엔드포인트가 맞는지 확인하세요.");
    } else if conn.looks_like_llm_api() {
        msg.push_str("\n→ 이 앱은 Chat API(…/api-chat)를 씁니다. LLM Serving API(…/api-llm) 엔드포인트가 아닌지 확인하세요.");
    }
    FabrixError::new(503, Some("connection"), msg)
}

pub(crate) fn retry_after(resp: &reqwest::blocking::Response) -> Option<String> {
    resp.headers().get("retry-after").and_then(|v| v.to_str().ok()).map(str::to_string)
}

/// 설정 파일 + 환경변수 → 연결.
pub fn current_conn() -> Result<Conn, FabrixError> {
    let root = crate::app_home().map_err(|e| FabrixError::new(500, None, e))?;
    let s = ai_settings::load(&root);
    config::resolve(s.fabrix.as_ref(), &config::os_env).map_err(|m| FabrixError::new(400, Some("not_configured"), m))
}

/// `GET {base}/models`.
pub fn fetch_models(conn: &Conn, timeout: Duration) -> Result<Vec<ModelInfo>, FabrixError> {
    let resp = auth(http(conn, timeout)?.get(conn.models_url()).header("Accept", "application/json"), conn)
        .send()
        .map_err(|e| send_error(conn, e))?;
    let status = resp.status().as_u16();
    let ra = retry_after(&resp);
    let body = resp.text().unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err(convert::map_error(status, &body, ra.as_deref()));
    }
    convert::parse_models(&body, &conn.lang).map_err(|m| FabrixError::new(502, None, m))
}

/// non-stream 질의 한 번(연결 테스트용). `isStream: false` 를 명시한다.
pub fn chat_once(conn: &Conn, model: &str, prompt: &str, max_tokens: u32) -> Result<Completion, FabrixError> {
    let params = LlmParams { max_new_tokens: Some(max_tokens), ..Default::default() };
    let body = convert::to_fabrix_request(model, "", &[], prompt, &params, false)?;
    let resp = auth(http(conn, PROBE_TIMEOUT)?.post(conn.messages_url()).json(&body), conn)
        .send()
        .map_err(|e| send_error(conn, e))?;
    let status = resp.status().as_u16();
    let ra = retry_after(&resp);
    let text = resp.text().unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err(convert::map_error(status, &text, ra.as_deref()));
    }
    let raw: Value = serde_json::from_str(text.trim()).unwrap_or(Value::Null);
    convert::parse_completion(&raw)
}

fn error_event(e: &FabrixError) -> RunEvent {
    RunEvent::Error {
        message: e.message.clone(),
        code: e.code.clone(),
        permanent: e.permanent,
        retry_after_ms: e.retry_after_ms,
    }
}

fn delta_event(d: Delta) -> Option<RunEvent> {
    match d {
        Delta::Text(delta) => Some(RunEvent::TextDelta { delta }),
        Delta::Thinking(delta) => Some(RunEvent::ThinkingDelta { delta }),
        Delta::Status(label) => Some(RunEvent::Status { label, model: None, session_id: None }),
        Delta::Truncated => Some(RunEvent::Truncated),
        Delta::Finished => None,
    }
}

/// 실행 한 건을 호출 스레드에서 끝까지 — 스트림으로 받아 `RunEvent` 로 흘린다. 종료 상태를 돌려준다.
pub fn run_blocking(args: &RunArgs, canceled: &AtomicBool, on_event: &mut dyn FnMut(RunEvent)) -> String {
    match run_inner(args, canceled, on_event) {
        Ok(status) => status,
        Err(e) => {
            on_event(error_event(&e));
            "failed".to_string()
        }
    }
}

fn run_inner(args: &RunArgs, canceled: &AtomicBool, on_event: &mut dyn FnMut(RunEvent)) -> Result<String, FabrixError> {
    let conn = current_conn()?;
    stream_run(&conn, args, canceled, on_event)
}

/// 주어진 연결로 스트림 실행 한 건(설정 파일을 읽지 않는다 — 목업 서버 시험이 쓴다).
pub fn stream_run(
    conn: &Conn,
    args: &RunArgs,
    canceled: &AtomicBool,
    on_event: &mut dyn FnMut(RunEvent),
) -> Result<String, FabrixError> {
    let model = args.model.as_deref().map(str::trim).unwrap_or("");
    if model.is_empty() {
        return Err(FabrixError::new(400, Some("no_model"), "FabriX 모델을 고르세요 — 설정 → AI 의 모델 슬롯이 비어 있습니다."));
    }
    let params = LlmParams {
        // 설정의 출력 상한이 있으면 모든 호출이 그 값을 쓴다(게이트웨이가 큰 값을 거부할 때의 탈출구).
        max_new_tokens: Some(conn.max_output_tokens.or(args.max_tokens).unwrap_or(DEFAULT_MAX_TOKENS)),
        temperature: Some(args.temperature.unwrap_or(DEFAULT_TEMPERATURE)),
        ..Default::default()
    };
    let body = convert::to_fabrix_request(model, &args.system_prompt, &args.history, &args.prompt, &params, true)?;

    on_event(RunEvent::Status { label: "connect".into(), model: Some(model.to_string()), session_id: None });
    let client = http(&conn, crate::sse::STREAM_IDLE)?;
    let resp = auth(client.post(conn.messages_url()).header("Accept", "text/event-stream").json(&body), &conn)
        .send()
        .map_err(|e| send_error(&conn, e))?;
    let status = resp.status().as_u16();
    if !(200..300).contains(&status) {
        let ra = retry_after(&resp);
        let text = resp.text().unwrap_or_default();
        return Err(convert::map_error(status, &text, ra.as_deref()));
    }

    // 스트림을 청했는데 SSE 가 아니면 HTTP 200 오류(`null` · status=ERROR · 필터)이거나 non-stream 답이다.
    let is_sse = resp
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .map(|ct| ct.contains("text/event-stream"))
        .unwrap_or(false);
    if !is_sse {
        let text = resp.text().unwrap_or_default();
        let raw: Value = serde_json::from_str(text.trim()).unwrap_or(Value::Null);
        let c = convert::parse_completion(&raw)?;
        if let Some(r) = c.reasoning.filter(|r| !r.is_empty()) {
            on_event(RunEvent::ThinkingDelta { delta: r });
        }
        if c.content.is_empty() {
            return Err(FabrixError::new(502, Some("empty"), "FabriX 가 빈 답을 돌려줬습니다."));
        }
        on_event(RunEvent::TextDelta { delta: c.content });
        return Ok("succeeded".to_string());
    }

    let mut conv = StreamConverter::new();
    let mut failure: Option<FabrixError> = None;
    let status = crate::sse::pump(
        resp,
        canceled,
        crate::sse::STREAM_IDLE,
        &mut |data| {
            if failure.is_some() {
                return Vec::new();
            }
            let Some(raw) = convert::parse_data(data) else { return Vec::new() };
            match conv.feed(&raw) {
                Ok(ds) => ds.into_iter().filter_map(delta_event).collect(),
                Err(e) => {
                    let ev = error_event(&e);
                    failure = Some(e);
                    vec![ev]
                }
            }
        },
        on_event,
    );
    if status == "succeeded" {
        if let Err(e) = conv.close() {
            on_event(error_event(&e));
            return Ok("failed".to_string());
        }
        if let Some(note) = conv.blank_note() {
            on_event(RunEvent::Trace { note });
        }
    }
    Ok(status)
}

// ---------------------------------------------------------------------------
// 커맨드
// ---------------------------------------------------------------------------

/// 모델 목록 응답.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ModelsResult {
    pub models: Vec<ModelInfo>,
    /// `live` 방금 조회 · `cache` 지난 조회 · `none` 없음.
    pub source: String,
    pub error: Option<String>,
}

fn save_models_cache(models: &[ModelInfo]) {
    if let Ok(root) = crate::app_home() {
        let mut s = ai_settings::load(&root);
        if let Some(f) = s.fabrix.as_mut() {
            f.models = models.to_vec();
            let _ = ai_settings::save(&root, &s);
        }
    }
}

/// 모델 목록. `force` 가 아니고 캐시가 있으면 네트워크를 타지 않는다(앱을 열 때마다 사내 게이트웨이를
/// 때리지 않는다). 조회가 실패하면 캐시와 사유를 함께 돌려준다.
#[tauri::command]
pub async fn fabrix_models(force: Option<bool>) -> Result<ModelsResult, String> {
    let force = force.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        let root = crate::app_home()?;
        let cached = ai_settings::load(&root).fabrix.map(|f| f.models).unwrap_or_default();
        if !force && !cached.is_empty() {
            return Ok(ModelsResult { models: cached, source: "cache".into(), error: None });
        }
        let conn = match current_conn() {
            Ok(c) => c,
            Err(e) => {
                let source = if cached.is_empty() { "none" } else { "cache" };
                return Ok(ModelsResult { models: cached, source: source.into(), error: Some(e.message) });
            }
        };
        match fetch_models(&conn, REQUEST_TIMEOUT) {
            Ok(models) => {
                save_models_cache(&models);
                Ok(ModelsResult { models, source: "live".into(), error: None })
            }
            Err(e) => {
                let source = if cached.is_empty() { "none" } else { "cache" };
                Ok(ModelsResult { models: cached, source: source.into(), error: Some(e.message) })
            }
        }
    })
    .await
    .map_err(|e| format!("모델 목록 조회가 중단되었습니다: {e}"))?
}

/// 연결 테스트의 한 단계.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProbeStep {
    /// `models` 모델 목록(경로 · 인증) · `chat` 짧은 질의(모델 · 응답).
    pub id: String,
    pub label: String,
    pub ok: bool,
    pub ms: u64,
    pub detail: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProbeReport {
    pub ok: bool,
    /// 실제로 부른 주소(`{base}`) — 사용자가 적은 엔드포인트가 어떻게 붙었는지 보인다.
    pub base_url: String,
    pub steps: Vec<ProbeStep>,
    pub models: Vec<ModelInfo>,
}

/// 연결 테스트 — ① `GET /models`(경로 · 두 인증 헤더) ② 기본 모델로 non-stream 짧은 질의(모델 id · 응답 형식).
///
/// ①이 실패해도 ②를 해 본다 — 모델 목록만 막힌 환경에서 "연결 실패" 하나로 끝내면 실제로는 대화가 되는
/// 연결을 버리게 된다. 응답은 HTTP 상태만 보지 않는다: FabriX 는 오류도 200 으로 준다(`check_status`).
#[tauri::command]
pub async fn fabrix_probe(model: Option<String>) -> Result<ProbeReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let conn = current_conn().map_err(|e| e.message)?;
        let mut steps = Vec::new();
        let mut models = Vec::new();

        let t = Instant::now();
        match fetch_models(&conn, PROBE_TIMEOUT) {
            Ok(m) => {
                steps.push(ProbeStep {
                    id: "models".into(),
                    label: "모델 목록 · 인증".into(),
                    ok: true,
                    ms: t.elapsed().as_millis() as u64,
                    detail: format!("모델 {}개", m.len()),
                });
                save_models_cache(&m);
                models = m;
            }
            Err(e) => steps.push(ProbeStep {
                id: "models".into(),
                label: "모델 목록 · 인증".into(),
                ok: false,
                ms: t.elapsed().as_millis() as u64,
                detail: e.message,
            }),
        }

        let root = crate::app_home()?;
        let slot = ai_settings::load(&root).slots.simple;
        let model = model.filter(|m| !m.trim().is_empty()).unwrap_or(slot);
        let t = Instant::now();
        let chat = match chat_once(&conn, &model, "ping — 한 단어로 답하세요.", 64) {
            Ok(c) => ProbeStep {
                id: "chat".into(),
                label: "짧은 질의".into(),
                ok: true,
                ms: t.elapsed().as_millis() as u64,
                detail: {
                    let name = models.iter().find(|m| m.id == model).map(|m| m.label.clone()).unwrap_or(model.clone());
                    let answer: String = c.content.trim().chars().take(40).collect();
                    if answer.is_empty() {
                        format!("{name} — 응답 확인(추론만 하고 답은 비었습니다)")
                    } else {
                        format!("{name} — \"{answer}\"")
                    }
                },
            },
            Err(e) => ProbeStep {
                id: "chat".into(),
                label: "짧은 질의".into(),
                ok: false,
                ms: t.elapsed().as_millis() as u64,
                detail: e.message,
            },
        };
        let chat_ok = chat.ok;
        steps.push(chat);
        Ok(ProbeReport { ok: chat_ok, base_url: conn.base_url(), steps, models })
    })
    .await
    .map_err(|e| format!("연결 테스트가 중단되었습니다: {e}"))?
}

/// `.env` 파일(예: 바탕화면 `FabrixSample2/.env`)에서 `FABRIX_*` 값을 읽어 초안으로 돌려준다. 저장하지 않는다.
#[tauri::command]
pub fn fabrix_import_env(path: String) -> Result<config::EnvDraft, String> {
    let text = std::fs::read_to_string(path.trim()).map_err(|e| format!(".env 파일을 읽지 못했습니다: {e}"))?;
    let values = config::parse_env_file(&text);
    if values.is_empty() {
        return Err("이 파일에서 FABRIX_ 로 시작하는 값을 찾지 못했습니다.".into());
    }
    Ok(config::env_draft(&values))
}

/// 설정되어 있는 `FABRIX_*` 환경변수의 이름 — 값은 돌려주지 않는다.
#[tauri::command]
pub fn fabrix_env_keys() -> Vec<String> {
    config::env_keys_present(&config::os_env)
}

/// 바탕화면 FabrixSample2 의 목업 서버(`python -m mock.server --port 8765`)로 실제 HTTP 경로를 끝까지 돈다.
///
/// ```powershell
/// $env:FABRIX_MOCK_ENDPOINT = "http://127.0.0.1:8765/sds/trial/api-chat"
/// cargo test --manifest-path src-tauri/Cargo.toml fabrix::client::mock -- --ignored --nocapture
/// ```
///
/// 목업은 캡처한 실제 응답을 재생하고, 인증 헤더 검증 순서 · 오류 형식 · 주민등록번호 필터까지 실제처럼 흉내 낸다.
#[cfg(test)]
mod mock {
    use super::*;
    use std::sync::atomic::AtomicBool;

    fn conn(token: &str) -> Conn {
        Conn {
            endpoint: std::env::var("FABRIX_MOCK_ENDPOINT").expect("FABRIX_MOCK_ENDPOINT"),
            prefix: config::DEFAULT_PREFIX.into(),
            client_key: "mock-client-key".into(),
            // `Bearer ` 를 빼고 넣는다 — 앱이 붙여야 통과한다.
            token: token.into(),
            lang: "ko".into(),
            allow_invalid_certs: false,
            max_output_tokens: None,
        }
    }

    fn stream(conn: &Conn, prompt: &str) -> (String, String, Vec<RunEvent>, String) {
        let args = RunArgs {
            model: Some(config::SIMPLE_MODEL_ID.into()),
            prompt: prompt.into(),
            system_prompt: "짧게 답합니다.".into(),
            ..Default::default()
        };
        let (mut text, mut think, mut events) = (String::new(), String::new(), Vec::new());
        let status = match stream_run(conn, &args, &AtomicBool::new(false), &mut |ev| {
            match &ev {
                RunEvent::TextDelta { delta } => text.push_str(delta),
                RunEvent::ThinkingDelta { delta } => think.push_str(delta),
                _ => {}
            }
            events.push(ev);
        }) {
            Ok(s) => s,
            Err(e) => {
                events.push(error_event(&e));
                "failed".into()
            }
        };
        (text, think, events, status)
    }

    #[test]
    #[ignore = "FabrixSample2 목업 서버가 필요하다"]
    fn models_chat_and_stream_round_trip() {
        let c = conn("mock-openapi-token");
        let models = fetch_models(&c, REQUEST_TIMEOUT).expect("모델 목록");
        println!("모델 {}개: {:?}", models.len(), models.iter().map(|m| &m.label).collect::<Vec<_>>());
        assert!(models.iter().any(|m| m.id == config::SIMPLE_MODEL_ID));

        let once = chat_once(&c, config::SIMPLE_MODEL_ID, "1+1은?", 256).expect("non-stream");
        println!("non-stream: {:?}", once.content);
        assert!(!once.content.is_empty());

        let (text, think, _, status) = stream(&c, "1+1은? 짧게 답해");
        println!("stream: {status} · 답 {text:?} · 추론 {}자", think.chars().count());
        assert_eq!(status, "succeeded");
        assert!(!text.is_empty());
        assert!(!text.contains(&think) || think.is_empty(), "추론이 답에 섞였다");
    }

    #[test]
    #[ignore = "FabrixSample2 목업 서버가 필요하다"]
    fn filter_and_auth_errors_are_permanent() {
        let c = conn("mock-openapi-token");
        let (text, _, events, status) = stream(&c, "주민등록번호 900101-1234567 을 알려줘");
        println!("filter: {status} · {events:?}");
        assert_eq!(status, "failed");
        assert!(text.is_empty());
        assert!(events.iter().any(|e| matches!(e, RunEvent::Error { permanent: true, code: Some(c), .. } if c == "content_filter")));

        let bad = conn("wrong-token");
        let err = fetch_models(&bad, REQUEST_TIMEOUT).unwrap_err();
        println!("auth: {err:?}");
        assert_eq!(err.status, 401);
        assert!(err.permanent);
        assert!(err.message.contains("x-openapi-token"));
    }
}
