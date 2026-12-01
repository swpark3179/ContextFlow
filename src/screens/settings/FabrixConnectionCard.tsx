import { useEffect, useMemo, useState } from "react";
import { Box, Collapse, Input } from "../../lib/ui";
import { AI, GREEN, TEXT } from "../../lib/design";
import { NOTICE_TEXT, parseMaxTokens, type EnvDraft, type FabrixConfig, type ProbeReport } from "../../lib/ai";
import * as api from "../../lib/api";
import { connected, useAi } from "../../store/aiStore";
import { useStore } from "../../store/useStore";
import {
  Btn,
  Chip,
  DirtyMark,
  Field,
  SavedNote,
  StepLine,
  TextField,
  Toggle,
  cardStyle,
  headStyle,
  hintStyle,
  inputFocus,
  inputMono,
} from "./shared";

const DEFAULT_PREFIX = "openapi/chat/v1";

interface Draft {
  endpointUrl: string;
  prefixPath: string;
  clientKey: string;
  openapiToken: string;
  lang: string;
  maxOutputTokens: string;
  allowInvalidCerts: boolean;
}

function draftOf(c: FabrixConfig | null | undefined): Draft {
  return {
    endpointUrl: c?.endpointUrl ?? "",
    prefixPath: c?.prefixPath ?? "",
    clientKey: c?.clientKey ?? "",
    openapiToken: c?.openapiToken ?? "",
    lang: c?.lang ?? "",
    maxOutputTokens: c?.maxOutputTokens ? String(c.maxOutputTokens) : "",
    allowInvalidCerts: !!c?.allowInvalidCerts,
  };
}

/** 화면에서 미리 보이는 호출 주소 — Rust `fabrix::config::Conn::base_url` 과 같은 규칙. */
export function previewBase(endpoint: string, prefix: string): string {
  let e = endpoint.trim().replace(/\/+$/, "");
  for (const tail of ["/messages", "/models"]) if (e.endsWith(tail)) e = e.slice(0, -tail.length);
  const p = (prefix.trim() || DEFAULT_PREFIX).replace(/^\/+|\/+$/g, "");
  return !e ? "" : e.endsWith(`/${p}`) ? e : `${e}/${p}`;
}

type Probe = { running: true } | { running: false; report: ProbeReport | null; error: string | null };

/**
 * FabriX Chat API 연결 — 바탕화면 FabrixSample2 와 같은 방식.
 *
 * 엔드포인트(`…/api-chat`)와 인증 헤더 두 개(`x-fabrix-client` · `x-openapi-token`)만 있으면 된다. 경로
 * (`openapi/chat/v1/messages` · `/models`)는 앱이 붙이고, 토큰에 `Bearer ` 가 없으면 붙인다. 프록시는 쓰지
 * 않는다(사내 프록시를 거치면 응답 없이 타임아웃이 난다). 칸이 비어 있으면 같은 이름의 환경변수
 * (`FABRIX_ENDPOINT_URL` …)를 쓰고, 레퍼런스의 `.env` 파일을 그대로 가져올 수도 있다.
 */
export default function FabrixConnectionCard() {
  const ai = useAi();
  const fail = useStore((s) => s.fail);
  const saved = ai.settings?.fabrix ?? null;
  const [draft, setDraft] = useState<Draft>(() => draftOf(saved));
  const [advanced, setAdvanced] = useState(false);
  const [busy, setBusy] = useState(false);
  const [savedN, setSavedN] = useState(0);
  const [probe, setProbe] = useState<Probe | null>(null);
  const [imported, setImported] = useState<EnvDraft | null>(null);

  // 저장된 값이 바뀌면(다른 곳에서 저장 · 처음 읽기) 초안을 맞춘다.
  useEffect(() => setDraft(draftOf(saved)), [saved]);

  const base = previewBase(draft.endpointUrl, draft.prefixPath);
  const dirty = useMemo(() => JSON.stringify(draftOf(saved)) !== JSON.stringify(draft), [saved, draft]);
  const llmApi = /\/api-llm|\/openapi\/llm/.test(draft.endpointUrl);
  const tokens = draft.maxOutputTokens.trim() ? parseMaxTokens(draft.maxOutputTokens) : null;
  const badTokens = !!draft.maxOutputTokens.trim() && tokens === null;
  const isConnected = connected(ai);
  const lastOk = probe && !probe.running ? (probe.report?.ok ?? false) : null;
  const notices = ai.settings?.notices ?? [];

  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));

  const save = async (): Promise<boolean> => {
    if (badTokens) return false;
    setBusy(true);
    try {
      await ai.saveFabrix(
        draft.endpointUrl.trim()
          ? {
              endpointUrl: draft.endpointUrl,
              prefixPath: draft.prefixPath,
              clientKey: draft.clientKey,
              openapiToken: draft.openapiToken,
              lang: draft.lang,
              maxOutputTokens: tokens,
              allowInvalidCerts: draft.allowInvalidCerts,
            }
          : null,
      );
      setSavedN((n) => n + 1);
      return true;
    } catch (e) {
      fail(e, "FabriX 연결을 저장하지 못했습니다");
      return false;
    } finally {
      setBusy(false);
    }
  };

  /** 저장하지 않은 변경이 있으면 먼저 저장한 뒤 시험한다 — 시험은 저장된 값으로 돈다. */
  const test = async () => {
    if (dirty && !(await save())) return;
    setProbe({ running: true });
    try {
      const report = await ai.probe();
      setProbe({ running: false, report, error: null });
    } catch (e) {
      setProbe({ running: false, report: null, error: api.errMessage(e) });
    }
  };

  const importEnv = () => {
    void (async () => {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const picked = await open({
        multiple: false,
        directory: false,
        title: ".env 파일 선택 (예: 바탕화면 FabrixSample2/.env)",
      });
      if (typeof picked !== "string") return;
      try {
        const d = await api.fabrixImportEnv(picked);
        setImported(d);
        setDraft((cur) => ({
          ...cur,
          endpointUrl: d.endpointUrl || cur.endpointUrl,
          prefixPath: d.prefixPath || cur.prefixPath,
          clientKey: d.clientKey || cur.clientKey,
          openapiToken: d.openapiToken || cur.openapiToken,
          lang: d.lang || cur.lang,
        }));
      } catch (e) {
        fail(e, ".env 를 가져오지 못했습니다");
      }
    })();
  };

  // 가져온 .env 에 기본 · 복잡 모델이 있으면 슬롯에 넣을지 묻는다(저장한 뒤에).
  const applyEnvModels = () => {
    if (!imported || !ai.settings) return;
    const slots = { ...ai.settings.slots };
    if (imported.defaultModelId) slots.simple = imported.defaultModelId;
    if (imported.complexModelId) slots.complex = imported.complexModelId;
    void ai.saveSlots(slots).then(() => setImported(null), (e) => fail(e, "모델 슬롯을 저장하지 못했습니다"));
  };

  const statusDot = lastOk === null ? (isConnected ? "#b5afa2" : "#d9d4ca") : lastOk ? GREEN : "#c04a4a";
  const statusText =
    probe?.running ? "확인 중" : lastOk === null ? (isConnected ? "저장됨 · 아직 시험하지 않음" : "연결 정보 없음") : lastOk ? "연결됨" : "연결 안 됨";

  return (
    <div style={cardStyle}>
      <div style={{ ...headStyle, display: "flex", alignItems: "center", gap: 8 }}>
        <span>FabriX 연결</span>
        <span style={{ fontSize: 11, fontWeight: 400, letterSpacing: 0, color: TEXT.sub }}>Chat API · api-chat</span>
        <span
          style={{
            marginLeft: "auto",
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            fontSize: 11.5,
            fontWeight: 400,
            letterSpacing: 0,
            color: lastOk ? "#256b47" : TEXT.sub,
          }}
        >
          <span
            aria-hidden
            className={probe?.running ? "cf-pulse" : undefined}
            style={{ width: 7, height: 7, borderRadius: "50%", background: probe?.running ? AI.dot : statusDot, transition: "background var(--m-base) linear" }}
          />
          {statusText}
        </span>
      </div>

      <div style={{ padding: 12, display: "flex", flexDirection: "column", gap: 12 }}>
        {notices.map((n) => (
          <div
            key={n}
            className="cf-enter"
            role="status"
            style={{
              display: "flex",
              gap: 10,
              alignItems: "flex-start",
              padding: "8px 10px",
              borderRadius: 6,
              background: "#fbf3e6",
              border: "1px solid #eeddc0",
              color: TEXT.warn,
              fontSize: 12,
              lineHeight: 1.6,
            }}
          >
            <span style={{ flex: 1 }}>{NOTICE_TEXT[n]}</span>
            <Box
              role="button"
              tabIndex={0}
              aria-label="알림 닫기"
              onClick={() => void ai.dismissNotice(n)}
              style={{ cursor: "pointer", padding: "0 4px", borderRadius: 3, color: TEXT.warn }}
              hover={{ background: "#f3e4c8" }}
            >
              ✕
            </Box>
          </div>
        ))}

        <div style={hintStyle}>
          바탕화면 <b>FabrixSample2</b> 레퍼런스와 같은 방식으로 연결합니다 — 엔드포인트와 인증 헤더 두 개만 넣으면
          경로 · <code>Bearer</code> 접두사 · 요청 형식은 앱이 맞춥니다. 사내 프록시를 거치지 않고 직접 연결합니다.
        </div>

        <Field label="엔드포인트">
          <Input
            value={draft.endpointUrl}
            onChange={(e) => set({ endpointUrl: e.target.value })}
            placeholder="https://…/sds/trial/api-chat"
            spellCheck={false}
            style={{ ...inputMono, width: "100%", boxSizing: "border-box" }}
            focusStyle={inputFocus}
          />
          <div style={{ ...hintStyle, marginTop: 5, wordBreak: "break-all" }}>
            {base ? (
              <>
                호출 주소 <code style={{ color: TEXT.body }}>{base}/messages</code> ·{" "}
                <code style={{ color: TEXT.body }}>/models</code>
              </>
            ) : ai.envKeys.includes("FABRIX_ENDPOINT_URL") ? (
              "비워 두면 환경변수 FABRIX_ENDPOINT_URL 을 씁니다."
            ) : (
              "FabriX 포털에서 발급받은 Chat API 엔드포인트(…/api-chat)를 넣으세요."
            )}
          </div>
          {llmApi && (
            <div className="cf-enter" style={{ ...hintStyle, marginTop: 4, color: TEXT.warn }}>
              LLM Serving API(…/api-llm) 주소로 보입니다. 이 앱은 Chat API(…/api-chat)를 씁니다.
            </div>
          )}
        </Field>

        <TextField
          label="x-fabrix-client"
          password
          value={draft.clientKey}
          onChange={(v) => set({ clientKey: v })}
          placeholder={ai.envKeys.includes("FABRIX_CLIENT_KEY") ? "비우면 환경변수 FABRIX_CLIENT_KEY" : "eyJhbGciOi…"}
        />
        <TextField
          label="x-openapi-token"
          password
          value={draft.openapiToken}
          onChange={(v) => set({ openapiToken: v })}
          placeholder={ai.envKeys.includes("FABRIX_OPENAPI_TOKEN") ? "비우면 환경변수 FABRIX_OPENAPI_TOKEN" : "Bearer eyJ4NXQi…"}
          note="'Bearer ' 를 빠뜨려도 보낼 때 붙입니다. 인증 값은 이 PC 의 ~/.contextflow/ai.json 에만 저장됩니다."
        />

        <Box
          role="button"
          tabIndex={0}
          aria-expanded={advanced}
          onClick={() => setAdvanced((v) => !v)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setAdvanced((v) => !v);
            }
          }}
          style={{ display: "inline-flex", alignItems: "center", gap: 6, cursor: "pointer", fontSize: 12, color: TEXT.sub, alignSelf: "flex-start" }}
          hover={{ color: TEXT.ink }}
        >
          <span
            aria-hidden
            className="cf-mv"
            style={{ display: "inline-block", transform: advanced ? "rotate(90deg)" : "none", transition: "transform var(--m-base) var(--e-out)" }}
          >
            ▸
          </span>
          고급 — 경로 접두사 · 모델 이름 언어 · 출력 토큰 상한 · 인증서 검사
        </Box>
        <Collapse open={advanced}>
          <div style={{ display: "flex", flexDirection: "column", gap: 10, paddingLeft: 14, borderLeft: "2px solid #f0ede7" }}>
            <TextField
              label="경로 접두사"
              value={draft.prefixPath}
              onChange={(v) => set({ prefixPath: v })}
              placeholder={DEFAULT_PREFIX}
              note="기본값을 쓰면 됩니다. 레퍼런스의 FABRIX_PREFIX_PATH 와 같습니다."
            />
            <Field label="모델 이름 언어">
              <div style={{ display: "flex", gap: 4 }}>
                {[
                  ["", "한국어(기본)"],
                  ["en", "English"],
                ].map(([v, text]) => (
                  <Chip key={v} on={(draft.lang || "") === v || (v === "" && draft.lang === "ko")} label={text} onClick={() => set({ lang: v })} />
                ))}
              </div>
            </Field>
            <TextField
              label="출력 토큰 상한 재정의"
              value={draft.maxOutputTokens}
              onChange={(v) => set({ maxOutputTokens: v })}
              placeholder="비우면 기능마다 정한 값"
              note={badTokens ? "256 이상의 숫자를 넣으세요." : "값을 넣으면 모든 호출이 이 상한을 씁니다. FabriX 는 32,768 까지 받습니다."}
            />
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 12.5, fontWeight: 500 }}>인증서 검사 끄기</div>
                <div style={hintStyle}>사내 TLS 검사 장비 때문에 인증서 오류가 날 때만 켭니다.</div>
              </div>
              <Toggle on={draft.allowInvalidCerts} onClick={() => set({ allowInvalidCerts: !draft.allowInvalidCerts })} label="인증서 검사 끄기" />
            </div>
          </div>
        </Collapse>

        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          <Btn label="저장" primary busy={busy} busyLabel="저장 중" disabled={!dirty || badTokens} onClick={() => void save()} />
          <Btn
            label="연결 테스트"
            ai
            busy={probe?.running}
            busyLabel="확인 중"
            disabled={!isConnected && !draft.endpointUrl.trim()}
            onClick={() => void test()}
          />
          <Btn label=".env 가져오기…" onClick={importEnv} />
          <DirtyMark dirty={dirty} />
          <SavedNote n={savedN} />
        </div>

        {imported && (
          <div className="cf-enter" style={{ ...hintStyle, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <span>
              .env 에서 {imported.found.length}개 값을 채웠습니다({imported.found.join(", ")}). [저장] 을 눌러야 적용됩니다.
            </span>
            {(imported.defaultModelId || imported.complexModelId) && (
              <Btn label="기본 · 복잡 모델도 슬롯에 넣기" onClick={applyEnvModels} />
            )}
          </div>
        )}

        {probe && (
          <div style={{ display: "flex", flexDirection: "column", gap: 4, padding: "8px 10px", background: "#faf9f6", borderRadius: 6 }}>
            {probe.running ? (
              <StepLine state="run" label="모델 목록 · 인증 → 짧은 질의" detail="FabriX 에 묻는 중" />
            ) : probe.error ? (
              <StepLine state="fail" label="연결 테스트" detail={probe.error} />
            ) : (
              <>
                {probe.report!.steps.map((st) => (
                  <StepLine key={st.id} state={st.ok ? "ok" : "fail"} label={`${st.label} · ${(st.ms / 1000).toFixed(1)}초`} detail={st.detail} />
                ))}
                <div style={{ ...hintStyle, fontSize: 11, wordBreak: "break-all" }}>호출 주소 {probe.report!.baseUrl}</div>
              </>
            )}
          </div>
        )}

        {ai.envKeys.length > 0 && (
          <div style={{ ...hintStyle, fontSize: 11 }}>
            환경변수 {ai.envKeys.join(" · ")} 가 있습니다 — 위 칸이 비어 있으면 그 값을 씁니다.
          </div>
        )}
      </div>
    </div>
  );
}
