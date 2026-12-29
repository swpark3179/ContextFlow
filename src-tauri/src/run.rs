//! AI 실행 엔진.
//!
//! 상주 데몬이나 HTTP 서버는 없다. 실행 1건 = 워커 스레드 1개이며, 그 스레드가 FabriX Chat API 의 SSE
//! 연결을 소유하고 정규화된 `RunEvent` 를 채널로 밀어 넣는다(`fabrix::run_blocking`).
//!
//! 예전에는 로컬 CLI(Claude Code · Codex)를 자식 프로세스로 띄우는 길도 있었다. AI 연결을 FabriX Chat API
//! 하나로 바꾸면서(바탕화면 FabrixSample2 방식) 걷어 냈다 — 이벤트 어휘(`RunEvent`)는 그대로라 프런트의
//! 실행 래퍼(`runOnce`)는 그대로 쓴다.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;

use crate::fabrix::convert::ChatMessage;

/// 실행 중 발생하는 사건. `rename_all_fields` 가 없으면 `sessionId` 등이 snake_case 로 나가 프런트가
/// 조용히 흘린다.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum RunEvent {
    /// 진행 알림 — 연결 · FabriX 의 진행 이벤트(`REQUEST_ANALYSIS` 등). 프런트의 정지 감시를 다시 감는다.
    Status { label: String, model: Option<String>, session_id: Option<String> },
    TextDelta { delta: String },
    ThinkingDelta { delta: String },
    /// 모델이 출력 토큰 상한에 닿아 답변이 **중간에 끊겼다**.
    ///
    /// `Error` 가 아니다 — 스트림은 정상 종료하고 받은 데까지는 쓸 수 있다. 이것이 없으면
    /// 프런트는 잘림과 형식 위반을 구별하지 못해 "형식을 지키세요" 라는 엉뚱한 재질의를
    /// 보내고, 같은 상한에서 똑같이 잘린다.
    Truncated,
    /// 답이 한 글자도 없이 끝났다 — 무엇이 왔는지(종료 사유 · 추론 글자 수 · 쓰지 않은 이벤트). 오류가 아니다: 빈 답을 어떻게
    /// 할지는 부르는 쪽이 정하고, 이 글은 까닭을 화면에 보이는 데만 쓴다.
    Trace { note: String },
    /// 실패. `permanent` 면 다시 보내도 같은 결과(설정 · 인증 · 모델 · 콘텐츠 필터)라 프런트가 재시도하지
    /// 않는다. `retry_after_ms` 는 429 의 `Retry-After`.
    Error { message: String, code: Option<String>, permanent: bool, retry_after_ms: Option<u64> },
    End { code: Option<i32>, status: String },
}

impl RunEvent {
    /// 앱 안에서 만든 실패(설정 · 입력) — 재시도해도 같다.
    pub fn fatal(message: impl Into<String>) -> Self {
        RunEvent::Error { message: message.into(), code: None, permanent: true, retry_after_ms: None }
    }
}

/// 실행 요청. 예전 필드(`agentId` · `cwd` · `sessionId`)가 와도 무시한다(serde 는 모르는 키를 버린다).
#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct RunArgs {
    /// FabriX 모델 id(GUID). 프런트가 기능의 슬롯에서 푼다.
    #[serde(default)]
    pub model: Option<String>,
    pub prompt: String,
    #[serde(default)]
    pub system_prompt: String,
    /// 이전 대화(`user` · `assistant`). FabriX `contents` 교대 배열의 앞부분이 된다.
    #[serde(default)]
    pub history: Vec<ChatMessage>,
    /// 출력 토큰 상한. `None` 이면 `DEFAULT_MAX_TOKENS`.
    ///
    /// 상한에 닿아 잘리면 닫는 `}` 가 오지 않아 펜스 JSON 이 통째로 버려진다.
    #[serde(default)]
    pub max_tokens: Option<u32>,
    /// 샘플링 온도. `None` 이면 `DEFAULT_TEMPERATURE`. 위키 반영처럼 원문에 붙어 있어야 하는 호출은 낮춘다.
    #[serde(default)]
    pub temperature: Option<f32>,
}

/// 기본 출력 상한. 호출자가 `max_tokens` 를 주지 않았을 때의 값이다.
pub const DEFAULT_MAX_TOKENS: u32 = 8192;
/// 기본 샘플링 온도.
pub const DEFAULT_TEMPERATURE: f32 = 0.4;

/// 취소를 위해 살아 있는 실행을 들고 있는다.
#[derive(Default)]
pub struct RunRegistry {
    counter: AtomicU64,
    runs: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl RunRegistry {
    pub fn next_id(&self) -> String {
        format!("run-{}", self.counter.fetch_add(1, Ordering::Relaxed))
    }

    pub fn register(&self, id: &str) -> Arc<AtomicBool> {
        let canceled = Arc::new(AtomicBool::new(false));
        self.lock().insert(id.to_string(), canceled.clone());
        canceled
    }

    pub fn unregister(&self, id: &str) {
        self.lock().remove(id);
    }

    /// 뮤텍스 중독을 흡수한다 — 한 번 poisoned 되면 취소 경로가 영구히 죽는다.
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Arc<AtomicBool>>> {
        self.runs.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// 실행 한 건을 **호출 스레드에서 끝까지** 수행한다. 종료 상태(`succeeded`/`failed`/`canceled`)를 돌려준다.
pub fn execute_blocking(args: &RunArgs, canceled: &Arc<AtomicBool>, on_event: &mut dyn FnMut(RunEvent)) -> String {
    if args.prompt.trim().is_empty() {
        on_event(RunEvent::fatal("보낼 내용이 비어 있습니다."));
        return "failed".to_string();
    }
    crate::fabrix::run_blocking(args, canceled, on_event)
}

/// 단건 실행. `runId` 를 즉시 반환하고 워커 스레드에서 스트리밍한다. `End` 는 언제나 마지막에 한 번 간다.
#[tauri::command]
pub fn run_agent(app: tauri::AppHandle, args: RunArgs, on_event: Channel<RunEvent>) -> Result<String, String> {
    use tauri::Manager;

    let registry = app.state::<RunRegistry>();
    let run_id = registry.next_id();
    let canceled = registry.register(&run_id);

    let app_handle = app.clone();
    let id = run_id.clone();
    std::thread::spawn(move || {
        let registry = app_handle.state::<RunRegistry>();
        let mut emit = |ev: RunEvent| {
            let _ = on_event.send(ev);
        };
        let status = execute_blocking(&args, &canceled, &mut emit);
        registry.unregister(&id);
        let _ = on_event.send(RunEvent::End { code: None, status });
    });

    Ok(run_id)
}

/// 취소 — 플래그만 세운다. SSE 읽기 루프가 150ms 안에 보고 돌아온다(`sse::pump`).
#[tauri::command]
pub fn cancel_run(registry: tauri::State<RunRegistry>, run_id: String) -> Result<(), String> {
    if let Some(flag) = registry.lock().get(&run_id) {
        flag.store(true, Ordering::Relaxed);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn error_events_serialize_for_the_frontend() {
        let ev = RunEvent::Error {
            message: "막힘".into(),
            code: Some("content_filter".into()),
            permanent: true,
            retry_after_ms: None,
        };
        let v = serde_json::to_value(&ev).unwrap();
        assert_eq!(v["type"], "error");
        assert_eq!(v["permanent"], true);
        assert_eq!(v["code"], "content_filter");
        assert!(v.get("retryAfterMs").is_some());
    }

    #[test]
    fn old_run_args_still_parse() {
        let a: RunArgs = serde_json::from_value(serde_json::json!({
            "agentId": "fabrix", "cwd": "", "sessionId": null,
            "model": "m", "prompt": "q", "systemPrompt": "s", "maxTokens": 100
        }))
        .unwrap();
        assert_eq!(a.model.as_deref(), Some("m"));
        assert!(a.history.is_empty());
        assert_eq!(a.max_tokens, Some(100));
    }

    #[test]
    fn an_empty_prompt_fails_without_calling_out() {
        let mut events = Vec::new();
        let status = execute_blocking(
            &RunArgs { prompt: "  ".into(), ..Default::default() },
            &Arc::new(AtomicBool::new(false)),
            &mut |ev| events.push(ev),
        );
        assert_eq!(status, "failed");
        assert!(matches!(events[0], RunEvent::Error { permanent: true, .. }));
    }
}
