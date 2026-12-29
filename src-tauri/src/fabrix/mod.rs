//! FabriX Chat API 커넥터 — 이 앱의 유일한 AI 연결.
//!
//! 바탕화면 **FabrixSample2**(FabriX Chat API 를 OpenAI 형식으로 호출하는 검증된 레퍼런스)를 그대로 옮겼다.
//! 레퍼런스의 파일과 1:1 이다.
//!
//! | 레퍼런스 | 여기 |
//! | --- | --- |
//! | `fabrix/config.py` — URL · 인증 헤더 · 기본 모델 · `.env` | [`config`] |
//! | `fabrix/convert.py` — 요청 본문 · 응답/스트림 해석 · 오류 매핑(진실의 원천) | [`convert`] |
//! | `fabrix/client.py` — non-proxy 호출 | [`client`] |
//! | `mock/fixtures/*.json` — 캡처한 실제 응답 | `fixtures/`(단위 테스트) |
//! | 바탕화면 `ref-fabrix-image` — 이미지 분석(I2T, `messages-with-models`) | [`image`] (fixture 는 `fixtures/image_*`) |
//!
//! 예전에 있던 LLM 게이트웨이(api-llm, OpenAI 스타일)와 로컬 CLI(Claude Code · Codex) 연결은 걷어 냈다.
//! FabriX Chat API 는 tool calling · JSON 모드를 지원하지 않는다 — 이 앱의 기능들은 처음부터 펜스 블록
//! (```` ```brief ```` 등)으로 구조를 받으므로 영향이 없다.

pub mod client;
pub mod config;
pub mod convert;
pub mod image;

pub use client::run_blocking;
