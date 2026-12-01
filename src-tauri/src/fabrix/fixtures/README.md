# FabriX Chat API fixtures

바탕화면 `FabrixSample2/mock/fixtures/` 에서 복사한 **캡처된 실제 응답**(`provenance: captured`, 2026-10-18~19).
`convert.rs` 의 단위 테스트가 이 응답을 그대로 먹여 레퍼런스(`fabrix/convert.py`)와 같은 결과가 나오는지 본다.

손으로 고치지 않는다. API 가 바뀌면 레퍼런스에서 다시 캡처(`scripts/capture_fixtures.py`)한 뒤 복사한다.
인증값은 레퍼런스가 캡처할 때 `<FABRIX_CLIENT_KEY>` 같은 자리표시자로 지워 두었다.
