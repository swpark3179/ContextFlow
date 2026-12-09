//! FabriX 이미지 분석(I2T) — 바탕화면 `ref-fabrix-image`(검증된 Python 레퍼런스)의 프로토콜을 옮겼다.
//! 근거 실험 ID(A01 · B13 · C18 …)는 그 스킬의 `references/test-report.md` 다.
//!
//! 텍스트 채팅(`POST {base}/messages`, JSON)과 다른 점:
//!
//! * `POST {base}/messages-with-models` 에 **form-data** 로 보낸다(JSON 이면 422, B13).
//! * `modelIds` 는 **반복 필드 2개** — [텍스트 모델(오케스트레이터), I2T 모델]. 하나만 주면 500(C03).
//!   모델 GUID 는 환경마다 달라 `GET {base}/all-models` 의 `types` 로 고른다(이름은 Gemma4 가 TEXT · I2T 둘이라 못 쓴다).
//! * 질문을 "첨부한 이미지를 보고 답해줘. 질문: …" 으로 감싼다 — 감싸지 않으면 텍스트 모델이 분석 도구를 부르지 않고
//!   되묻는다(C18, 5/5 실패 → 5/5 성공).
//! * `isStream` 을 늘 적는다(생략하면 SSE, B08). 이미지는 `files` 파트 1장, PNG · JPEG 만(확장자 · Content-Type 둘 다).
//! * **HTTP 200 이어도 실패일 수 있다** — `status: ERROR` · `FILTER_INVALID`, 그리고 분석 도구가 이미지를 못 본 경우
//!   (`actions[plugin=analyze_image].response` 가 없거나 "분석 할 이미지가 없습니다.") → `image_not_analyzed`(422).
//! * non-proxy · 넉넉한 타임아웃(큰 파일 17초) — 텍스트 채팅과 같은 `http()` 를 쓴다.

use std::sync::Mutex;
use std::time::Duration;

use reqwest::blocking::multipart::{Form, Part};
use serde::Serialize;
use serde_json::Value;

use super::client::{auth, http, retry_after, send_error};
use super::config::Conn;
use super::convert::{self, FabrixError};

const ANALYZE_TIMEOUT: Duration = Duration::from_secs(300);
const MODELS_TIMEOUT: Duration = Duration::from_secs(60);
/// 분석 도구가 이미지를 받지 못했을 때의 I2T 답(C03 · C04).
const NO_IMAGE: &str = "분석 할 이미지가 없습니다";

/// 분석 한 번의 결과.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImageAnswer {
    /// 최종 답(오케스트레이터가 쓴 `content`). 비어 있으면 I2T 의 직접 답.
    pub text: String,
    /// I2T 모델의 가공 전 답(`actions[analyze_image].response`).
    pub image_answer: String,
}

/// `all-models` 의 모델 하나.
#[derive(Debug, Clone, PartialEq)]
pub struct ImageModel {
    pub id: String,
    pub name: String,
    pub types: Vec<String>,
}

/// PNG · JPEG 만 — 실제 바이트로 판별한다(파일 이름은 믿지 않는다). 아니면 `None`.
pub fn sniff(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        Some(("png", "image/png"))
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some(("jpg", "image/jpeg"))
    } else {
        None
    }
}

/// 질문을 분석 도구가 불리는 문장으로 감싼다(C18).
pub fn wrap_question(q: &str) -> String {
    let q = q.trim();
    format!("첨부한 이미지를 보고 답해줘. 질문: {}", if q.is_empty() { "이 이미지에 무엇이 있는지 자세히 설명해줘." } else { q })
}

/// 보낼 form 의 글 필드 — `modelIds` 두 번 · `contents` · `isStream` · `llmConfig`. 파일 파트는 따로.
pub fn form_fields(text_model: &str, i2t_model: &str, question: &str, max_tokens: u32) -> Vec<(&'static str, String)> {
    vec![
        ("modelIds", text_model.to_string()),
        ("modelIds", i2t_model.to_string()),
        ("contents", wrap_question(question)),
        ("isStream", "false".to_string()),
        (
            "llmConfig",
            serde_json::json!({ "max_new_tokens": max_tokens, "temperature": 0.2, "top_p": 0.9 }).to_string(),
        ),
    ]
}

/// `GET {base}/all-models` 본문 → 모델들. 이름은 `[{languageCode, content}]`(언어 고르기) 또는 문자열.
pub fn parse_models(raw: &Value, lang: &str) -> Vec<ImageModel> {
    let Some(list) = raw.as_array().or_else(|| raw.get("data").and_then(Value::as_array)) else {
        return Vec::new();
    };
    list.iter()
        .filter_map(|m| {
            let id = m.get("modelId").or_else(|| m.get("id")).and_then(Value::as_str)?.to_string();
            let name = match m.get("name") {
                Some(Value::String(s)) => s.clone(),
                Some(Value::Array(a)) => a
                    .iter()
                    .find(|n| n.get("languageCode").and_then(Value::as_str) == Some(lang))
                    .or_else(|| a.first())
                    .and_then(|n| n.get("content"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                _ => String::new(),
            };
            let types = m
                .get("types")
                .and_then(Value::as_array)
                .map(|t| t.iter().filter_map(Value::as_str).map(|s| s.to_ascii_uppercase()).collect())
                .unwrap_or_default();
            Some(ImageModel { id, name, types })
        })
        .collect()
}

/// 오케스트레이터(TEXT)와 I2T 모델을 고른다. 환경변수(`FABRIX_TEXT_MODEL_ID` · `FABRIX_I2T_MODEL_ID`)가 있으면 그것,
/// 없으면 `types` 로 — TEXT 는 레퍼런스의 기본값(gpt-oss, 빠르고 분석에서 성공)부터, 없으면 앱의 기본 슬롯 모델.
pub fn pick(models: &[ImageModel], env: &dyn Fn(&str) -> Option<String>, slot_text: &str) -> Result<(String, String), FabrixError> {
    let envv = |k: &str| env(k).map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    let has = |m: &ImageModel, t: &str| m.types.iter().any(|x| x == t);
    let i2t = envv("FABRIX_I2T_MODEL_ID")
        .or_else(|| models.iter().find(|m| has(m, "I2T")).map(|m| m.id.clone()))
        .ok_or_else(|| {
            FabrixError::new(
                404,
                Some("model_not_found"),
                "이미지 분석(I2T) 모델을 찾지 못했습니다 — 이 FabriX 테넌트의 모델 목록(all-models)에 I2T 모델이 있는지 확인하세요.",
            )
        })?;
    let texts: Vec<&ImageModel> = models.iter().filter(|m| has(m, "TEXT")).collect();
    let lower = |m: &&ImageModel| m.name.to_lowercase();
    let text = envv("FABRIX_TEXT_MODEL_ID")
        .or_else(|| texts.iter().find(|m| lower(m).contains("gpt-oss") && lower(m).contains("mid")).map(|m| m.id.clone()))
        .or_else(|| texts.iter().find(|m| lower(m).contains("gpt-oss")).map(|m| m.id.clone()))
        .or_else(|| Some(slot_text.trim().to_string()).filter(|s| !s.is_empty()))
        .or_else(|| texts.first().map(|m| m.id.clone()))
        .ok_or_else(|| FabrixError::new(404, Some("model_not_found"), "이미지 분석을 이끌 텍스트 모델을 찾지 못했습니다."))?;
    Ok((text, i2t))
}

/// 분석 응답(non-stream) → 답. HTTP 200 오류 · 필터 · 이미지를 못 본 답은 `Err`.
pub fn parse_analysis(raw: &Value) -> Result<ImageAnswer, FabrixError> {
    convert::check_status(raw)?;
    if convert::get(raw, "status").and_then(Value::as_str) == Some(convert::STATUS_FILTERED) {
        return Err(convert::filter_error(raw));
    }
    let response = convert::get(raw, "actions")
        .and_then(Value::as_array)
        .and_then(|a| a.iter().find(|x| x.get("plugin").and_then(Value::as_str) == Some("analyze_image")))
        .and_then(|a| a.get("response"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|r| !r.is_empty() && !r.contains(NO_IMAGE));
    let Some(response) = response else {
        return Err(FabrixError::new(
            422,
            Some("image_not_analyzed"),
            "이미지 분석 도구가 이미지를 보지 못했습니다 — 파일이 전달되지 않았거나 질문이 이미지를 가리키지 않았습니다.",
        ));
    };
    let content = convert::get(raw, "content").and_then(Value::as_str).unwrap_or("").trim();
    Ok(ImageAnswer {
        text: if content.is_empty() { response.to_string() } else { content.to_string() },
        image_answer: response.to_string(),
    })
}

/// 고른 모델 — 엔드포인트마다 한 번 묻는다(앱을 켜 둔 동안).
static PICKED: Mutex<Option<(String, String, String)>> = Mutex::new(None);

fn models_for(conn: &Conn) -> Result<(String, String), FabrixError> {
    let base = conn.base_url();
    if let Some((b, t, i)) = PICKED.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        if *b == base {
            return Ok((t.clone(), i.clone()));
        }
    }
    let resp = auth(http(conn, MODELS_TIMEOUT)?.get(format!("{base}/all-models")).header("Accept", "application/json"), conn)
        .send()
        .map_err(|e| send_error(conn, e))?;
    let status = resp.status().as_u16();
    let ra = retry_after(&resp);
    let body = resp.text().unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err(convert::map_error(status, &body, ra.as_deref()));
    }
    let raw: Value = serde_json::from_str(body.trim()).unwrap_or(Value::Null);
    let models = parse_models(&raw, &conn.lang);
    let slot = crate::app_home().map(|r| crate::ai_settings::load(&r).slots.simple).unwrap_or_default();
    let (t, i) = pick(&models, &super::config::os_env, &slot)?;
    *PICKED.lock().unwrap_or_else(|e| e.into_inner()) = Some((base, t.clone(), i.clone()));
    Ok((t, i))
}

fn forget_models() {
    *PICKED.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

/// 이미지 한 장 + 질문 하나 → 답. 분석은 대화를 기억하지 않는다 — 필요한 맥락은 질문에 모두 담는다(C09).
pub fn analyze(conn: &Conn, bytes: Vec<u8>, question: &str) -> Result<ImageAnswer, FabrixError> {
    let (ext, mime) = sniff(&bytes).ok_or_else(|| {
        FabrixError::new(400, Some("unsupported_image_format"), "PNG · JPEG 그림만 분석할 수 있습니다(GIF · BMP · WebP 는 바꿔서 보냅니다).")
    })?;
    let (text_model, i2t_model) = models_for(conn)?;
    let mut form = Form::new();
    for (k, v) in form_fields(&text_model, &i2t_model, question, conn.max_output_tokens.unwrap_or(4096)) {
        form = form.text(k, v);
    }
    // 이름의 확장자와 Content-Type 으로 형식을 판정한다(C04 · C14) — 바이트로 고른 확장자를 붙인 ASCII 이름.
    let part = Part::bytes(bytes)
        .file_name(format!("image.{ext}"))
        .mime_str(mime)
        .map_err(|e| FabrixError::new(500, None, format!("요청을 만들지 못했습니다: {e}")))?;
    form = form.part("files", part);

    let url = format!("{}/messages-with-models", conn.base_url());
    let resp = auth(http(conn, ANALYZE_TIMEOUT)?.post(url).header("Accept", "application/json").multipart(form), conn)
        .send()
        .map_err(|e| send_error(conn, e))?;
    let status = resp.status().as_u16();
    let ra = retry_after(&resp);
    let body = resp.text().unwrap_or_default();
    if !(200..300).contains(&status) {
        let mut e = convert::map_error(status, &body, ra.as_deref());
        if status == 404 || status == 500 {
            forget_models(); // 모델 구성이 바뀌었을 수 있다 — 다음에 다시 고른다
        }
        if status == 500 && body.contains("OPENAPI_ERROR_3") {
            e.code = Some("unsupported_image_format".into());
        }
        return Err(e);
    }
    let raw: Value = serde_json::from_str(body.trim()).unwrap_or(Value::Null);
    parse_analysis(&raw)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// ref-fabrix-image 목업 fixture(실제 응답 재생본, 민감정보 제거) 의 응답 본문.
    fn body(name: &str) -> Value {
        let text = match name {
            "ana_basic" => include_str!("fixtures/image_ana_basic.json"),
            "ana_no_file" => include_str!("fixtures/image_ana_no_file.json"),
            "ana_no_tool" => include_str!("fixtures/image_ana_no_tool.json"),
            "ana_filter" => include_str!("fixtures/image_ana_filter.json"),
            "ana_error_bad_image" => include_str!("fixtures/image_ana_error_bad_image.json"),
            "models_all" => include_str!("fixtures/image_models_all.json"),
            _ => unreachable!(),
        };
        serde_json::from_str::<Value>(text).unwrap()["response"]["body"].clone()
    }

    #[test]
    fn a_successful_analysis_returns_content_and_the_i2t_answer() {
        let a = parse_analysis(&body("ana_basic")).unwrap();
        assert_eq!(a.text, "빨간색 원, 파란색 사각형, 초록색 삼각형입니다.");
        assert_eq!(a.image_answer, "빨간색 원, 파란색 사각형, 초록색 삼각형입니다.");
    }

    #[test]
    fn http_200_failures_are_errors() {
        // 파일이 없어 도구가 "분석 할 이미지가 없습니다." 로 답했다 · 도구를 부르지 않았다.
        for case in ["ana_no_file", "ana_no_tool"] {
            let e = parse_analysis(&body(case)).unwrap_err();
            assert_eq!(e.code.as_deref(), Some("image_not_analyzed"), "{case}");
            assert_eq!(e.status, 422);
            assert!(e.permanent);
        }
        let f = parse_analysis(&body("ana_filter")).unwrap_err();
        assert_eq!(f.code.as_deref(), Some("content_filter"));
        let bad = parse_analysis(&body("ana_error_bad_image")).unwrap_err();
        assert!(bad.message.contains("Cannot analysis image"), "{}", bad.message);
    }

    #[test]
    fn models_are_picked_by_types_not_names() {
        let models = parse_models(&body("models_all"), "ko");
        assert!(models.len() > 5);
        let none = |_: &str| None;
        let (text, i2t) = pick(&models, &none, "").unwrap();
        let by = |id: &str| models.iter().find(|m| m.id == id).unwrap().clone();
        assert!(by(&i2t).types.contains(&"I2T".to_string()));
        assert!(by(&text).types.contains(&"TEXT".to_string()));
        assert!(by(&text).name.to_lowercase().contains("gpt-oss"), "{}", by(&text).name);
        // 환경변수가 이긴다.
        let env = |k: &str| (k == "FABRIX_I2T_MODEL_ID").then(|| "fixed-i2t".to_string());
        assert_eq!(pick(&models, &env, "").unwrap().1, "fixed-i2t");
        // I2T 가 없으면 무엇이 없는지 말한다.
        let texts: Vec<ImageModel> = models.into_iter().filter(|m| !m.types.contains(&"I2T".to_string())).collect();
        assert!(pick(&texts, &none, "").unwrap_err().message.contains("I2T"));
    }

    #[test]
    fn the_form_repeats_model_ids_wraps_the_question_and_names_the_stream_mode() {
        let f = form_fields("T", "I", "이 화면의 오류 문구를 옮겨 적어줘", 4096);
        let ids: Vec<&str> = f.iter().filter(|(k, _)| *k == "modelIds").map(|(_, v)| v.as_str()).collect();
        assert_eq!(ids, vec!["T", "I"]);
        let get = |k: &str| f.iter().find(|(x, _)| *x == k).map(|(_, v)| v.clone()).unwrap();
        assert_eq!(get("isStream"), "false");
        assert_eq!(get("contents"), "첨부한 이미지를 보고 답해줘. 질문: 이 화면의 오류 문구를 옮겨 적어줘");
        let cfg: Value = serde_json::from_str(&get("llmConfig")).unwrap();
        assert_eq!(cfg["max_new_tokens"], 4096);
    }

    #[test]
    fn only_png_and_jpeg_bytes_are_sent() {
        assert_eq!(sniff(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0]).unwrap().0, "png");
        assert_eq!(sniff(&[0xFF, 0xD8, 0xFF, 0xE0]).unwrap().1, "image/jpeg");
        assert!(sniff(b"GIF89a").is_none());
        assert!(sniff(b"RIFF....WEBP").is_none());
    }

    /// ref-fabrix-image 의 목업 서버로 실제 HTTP(multipart · 인증 헤더 · 모델 고르기)를 끝까지 돈다.
    ///
    /// ```powershell
    /// cd $HOME\Desktop\ref-fabrix-image\template; python -m fabrix_image.testing.server --port 8766
    /// $env:FABRIX_IMAGE_MOCK_ENDPOINT = "http://127.0.0.1:8766/mock/api-chat"
    /// cargo test --manifest-path src-tauri/Cargo.toml fabrix::image -- --ignored --nocapture
    /// ```
    #[test]
    #[ignore = "ref-fabrix-image 목업 서버가 필요하다"]
    fn mock_round_trip() {
        let conn = Conn {
            endpoint: std::env::var("FABRIX_IMAGE_MOCK_ENDPOINT").expect("FABRIX_IMAGE_MOCK_ENDPOINT"),
            prefix: super::super::config::DEFAULT_PREFIX.into(),
            client_key: "mock-client-key".into(),
            token: "mock-openapi-token".into(),
            lang: "ko".into(),
            allow_invalid_certs: false,
            max_output_tokens: None,
        };
        let home = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")).expect("home");
        let assets = std::path::Path::new(&home).join("Desktop/ref-fabrix-image/assets");
        let png = std::fs::read(assets.join("shapes.png")).expect("shapes.png");
        let a = analyze(&conn, png, "도형을 왼쪽부터 색과 모양으로 알려줘").expect("분석");
        println!("{a:?}");
        assert!(!a.text.is_empty());
        let gif = std::fs::read(assets.join("shapes.gif")).unwrap();
        assert_eq!(analyze(&conn, gif, "x").unwrap_err().code.as_deref(), Some("unsupported_image_format"));
    }
}
