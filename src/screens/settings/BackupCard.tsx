/**
 * 백업 · 복원 카드 — 데이터 전체를 `.zip` 한 파일로 다른 PC 에 옮긴다(`src-tauri/src/backup.rs`).
 *
 * 만들기는 한 번에 끝난다: 저장할 자리를 고르면 열린 글을 먼저 내려쓰고 묶는다. 되살리기는 두 걸음이다 —
 * 파일을 고르면 안에 든 것(만든 날 · 업무 수 · 키 포함 여부)을 먼저 보이고, 되살릴 폴더와 바뀌는 것을 확인한
 * 뒤에야 손댄다. 끝나면 창을 다시 읽는다(`boot`) — 설정 · Vault · 오늘의 한일 · 템플릿 · AI 를 한꺼번에
 * 새로 읽는 가장 확실한 길이고, 결과는 다시 뜬 창의 토스트로 알린다(`lib/backup.ts` 의 `RESTORED_KEY`).
 */
import { useState } from "react";
import * as api from "../../lib/api";
import { Input } from "../../lib/ui";
import { RESTORED_KEY, SAMPLE_TITLE, backupFileName, backupSummary as summary } from "../../lib/backup";
import { useStore } from "../../store/useStore";
import { Btn, Toggle, cardStyle, headStyle, hintStyle, inputFocus, inputMono, rowStyle } from "./shared";

/** 카드의 DOM id — 메뉴 · 명령 팔레트가 설정 화면을 연 뒤 이 카드로 스크롤한다. */
const CARD_ID = "cf-backup-card";

/** 설정 화면이 그려진 다음 틀에 이 카드를 보이게 한다. */
export function revealBackupCard() {
  requestAnimationFrame(() =>
    requestAnimationFrame(() => document.getElementById(CARD_ID)?.scrollIntoView({ block: "start", behavior: "smooth" })),
  );
}

type Busy = { kind: "backup" | "inspect" | "restore"; done: number; total: number };
type Pending = { src: string; m: api.BackupManifest; target: string };

function ProgressLine({ busy }: { busy: Busy }) {
  const verb = busy.kind === "backup" ? "묶는 중" : busy.kind === "restore" ? "되살리는 중" : "읽는 중";
  const pct = busy.total ? Math.min(100, Math.round((busy.done / busy.total) * 100)) : 0;
  return (
    <div role="status" style={{ padding: "8px 12px 10px", borderBottom: "1px solid #f4f1ec" }}>
      <div style={{ ...hintStyle, display: "flex", gap: 8 }}>
        <span>{verb}…</span>
        {busy.total > 0 && (
          <span style={{ marginLeft: "auto", fontFamily: "'Roboto Mono',monospace" }}>
            {busy.done} / {busy.total}
          </span>
        )}
      </div>
      <div style={{ height: 3, borderRadius: 2, background: "#eeebe5", marginTop: 6, overflow: "hidden" }}>
        <div
          style={{
            height: "100%",
            width: `${busy.total ? pct : 30}%`,
            background: "#3a6fd8",
            transition: "width 160ms linear",
          }}
        />
      </div>
    </div>
  );
}

export default function BackupCard() {
  const s = useStore();
  const [keys, setKeys] = useState(false);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [made, setMade] = useState<{ path: string; m: api.BackupManifest } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [err, setErr] = useState("");

  const flush = async () => {
    await s.saveAll();
    await s.persistSnapshot();
  };

  const backup = async () => {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const dest = await save({
      title: "백업 파일 저장",
      defaultPath: backupFileName(),
      filters: [{ name: "ContextFlow 백업", extensions: ["zip"] }],
    });
    if (typeof dest !== "string") return;
    setErr("");
    setMade(null);
    setPending(null);
    setBusy({ kind: "backup", done: 0, total: 0 });
    try {
      await flush();
      const ch = new api.Channel<api.BackupProgress>();
      ch.onmessage = (p) => setBusy({ kind: "backup", ...p });
      const m = await api.createBackup(s.settings.vault, dest, keys, ch);
      setMade({ path: dest, m });
    } catch (e) {
      setErr(api.errMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const pick = async () => {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const src = await open({
      title: "되살릴 백업 파일",
      multiple: false,
      filters: [{ name: "ContextFlow 백업", extensions: ["zip"] }],
    });
    if (typeof src !== "string") return;
    setErr("");
    setMade(null);
    setBusy({ kind: "inspect", done: 0, total: 0 });
    try {
      const m = await api.inspectBackup(src);
      // 지금 Vault 에 견본뿐이면(새 PC 의 첫 실행) 그 자리로 — 아니면 빈 폴더를 고르게 비워 둔다.
      const blank = s.tasks.every((t) => t.title === SAMPLE_TITLE);
      setPending({ src, m, target: blank ? s.settings.vault : "" });
    } catch (e) {
      setErr(api.errMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const chooseTarget = async () => {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const dir = await open({ directory: true, multiple: false, title: "되살릴 Vault 폴더 — 빈 폴더" });
    if (typeof dir === "string" && pending) setPending({ ...pending, target: dir.replace(/\\/g, "/") });
  };

  const restore = async () => {
    if (!pending) return;
    const target = pending.target.trim().replace(/\\/g, "/").replace(/\/+$/, "");
    if (!target) {
      setErr("되살릴 Vault 폴더를 고르세요");
      return;
    }
    setErr("");
    setBusy({ kind: "restore", done: 0, total: 0 });
    try {
      await flush();
      const ch = new api.Channel<api.BackupProgress>();
      ch.onmessage = (p) => setBusy({ kind: "restore", ...p });
      const report = await api.restoreBackup(pending.src, target, ch);
      // 다시 뜬 창이 알린다. 그 사이에 이 창이 옛 상태를 쓰지 않도록 곧바로 다시 읽는다.
      sessionStorage.setItem(RESTORED_KEY, JSON.stringify(report));
      location.reload();
    } catch (e) {
      setErr(api.errMessage(e));
      setBusy(null);
    }
  };

  const off = !!busy;
  const m = pending?.m;
  return (
    <div id={CARD_ID} style={{ ...cardStyle, scrollMarginTop: 12 }}>
      <div style={headStyle}>백업 · 복원 — 다른 PC 로 옮기기</div>

      <div style={rowStyle}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 12.5, fontWeight: 500 }}>백업 파일 만들기</div>
          <div style={{ ...hintStyle, marginTop: 2 }}>
            Vault 전체 · 오늘의 한일 · 인라인 템플릿 · AI 설정 · 업무량 카테고리 · 프롬프트 팩 · 앱 설정을 .zip 한 파일로 저장합니다.
          </div>
        </div>
        <Btn label="백업 파일 만들기…" onClick={() => void backup()} disabled={off} busy={busy?.kind === "backup"} busyLabel="묶는 중" />
      </div>
      <div style={rowStyle}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 12.5, fontWeight: 500 }}>AI 연결 키 포함</div>
          <div style={{ ...hintStyle, marginTop: 2, color: keys ? "#a5622a" : hintStyle.color }}>
            {keys
              ? "zip 은 암호화되지 않습니다 — 키가 든 백업 파일은 비밀번호처럼 보관하세요."
              : "끄면 연결 주소 · 모델만 옮겨 가고, 새 PC 에서 키를 다시 넣습니다(새 PC 에 키가 있으면 그대로 둡니다)."}
          </div>
        </div>
        <Toggle on={keys} onClick={() => setKeys(!keys)} label="AI 연결 키 포함" />
      </div>
      {busy?.kind === "backup" && <ProgressLine busy={busy} />}
      {made && (
        <div role="status" style={{ padding: "9px 12px", borderBottom: "1px solid #f4f1ec", background: "#f4faf6" }}>
          <div style={{ fontSize: 12.5, color: "#2e7d55", fontWeight: 500 }}>✓ 백업을 저장했습니다</div>
          <div style={{ ...hintStyle, marginTop: 2 }}>{summary(made.m)}</div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 6 }}>
            <span
              style={{
                flex: 1,
                minWidth: 0,
                fontFamily: "'Roboto Mono',monospace",
                fontSize: 11,
                color: "#6a665e",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
              title={made.path}
            >
              {made.path}
            </span>
            <Btn label="폴더에서 보기" onClick={() => void api.revealPath(made.path).catch((e) => s.fail(e))} />
          </div>
          {made.m.warnings.map((w) => (
            <div key={w} style={{ ...hintStyle, color: "#a5622a", marginTop: 4 }}>
              {w}
            </div>
          ))}
        </div>
      )}

      <div style={{ ...rowStyle, borderBottom: pending || busy?.kind === "restore" || err ? rowStyle.borderBottom : "none" }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 12.5, fontWeight: 500 }}>백업에서 복원</div>
          <div style={{ ...hintStyle, marginTop: 2 }}>
            다른 PC 에서 만든 백업을 이 PC 에 되살립니다. 파일을 고르면 무엇이 들었는지 먼저 보여 줍니다.
          </div>
        </div>
        <Btn label="백업 파일 고르기…" onClick={() => void pick()} disabled={off} busy={busy?.kind === "inspect"} busyLabel="읽는 중" />
      </div>

      {pending && m && (
        <div style={{ padding: "10px 12px", borderBottom: err || busy ? "1px solid #f4f1ec" : "none" }}>
          <div style={{ fontSize: 12.5, fontWeight: 500 }}>
            {m.createdAt} 에 만든 백업
            {m.appVersion && <span style={{ ...hintStyle, fontWeight: 400 }}> · 앱 {m.appVersion}</span>}
          </div>
          <div style={{ ...hintStyle, marginTop: 3 }}>{summary(m)}</div>
          <div style={{ ...hintStyle, marginTop: 1, wordBreak: "break-all" }}>
            원래 Vault <span style={{ fontFamily: "'Roboto Mono',monospace", fontSize: 11 }}>{m.sourceVault}</span>
          </div>
          <div style={{ ...hintStyle, marginTop: 1 }}>
            AI 연결 키 {m.includes.aiKeys ? "포함" : "없음 — 이 PC 에 넣어 둔 키가 있으면 그대로 둡니다"}
          </div>

          <div style={{ fontSize: 12.5, fontWeight: 500, margin: "10px 0 5px" }}>되살릴 Vault 폴더</div>
          <div style={{ display: "flex", gap: 6 }}>
            <Input
              value={pending.target}
              placeholder="빈 폴더를 고르세요"
              onChange={(e) => setPending({ ...pending, target: e.target.value })}
              style={{ ...inputMono, flex: 1 }}
              focusStyle={inputFocus}
            />
            <Btn label="찾아보기" onClick={() => void chooseTarget()} disabled={off} />
          </div>
          <ul style={{ ...hintStyle, margin: "8px 0 0", paddingLeft: 18 }}>
            <li>업무가 이미 있는 폴더에는 되살리지 않습니다 — 새 PC 의 첫 실행이 만든 견본 업무만 있으면 비켜 두고 되살립니다.</li>
            <li>앱의 Vault 경로가 이 폴더로 바뀌고, 오늘의 한일 · 인라인 템플릿 · AI 설정 · 업무량 카테고리 · 앱 설정이 백업의 것으로 바뀝니다.</li>
            <li>
              이 PC 의 지금 파일은 지우지 않고{" "}
              <span style={{ fontFamily: "'Roboto Mono',monospace", fontSize: 11 }}>~/.contextflow/restore-backup-…</span> 에 옮겨
              둡니다. 끝나면 앱을 다시 불러옵니다.
            </li>
          </ul>
          <div style={{ display: "flex", gap: 6, marginTop: 10, justifyContent: "flex-end" }}>
            <Btn label="취소" onClick={() => setPending(null)} disabled={off} />
            <Btn label="되살리기" primary onClick={() => void restore()} disabled={off || !pending.target.trim()} busy={busy?.kind === "restore"} busyLabel="되살리는 중" />
          </div>
        </div>
      )}
      {busy?.kind === "restore" && <ProgressLine busy={busy} />}
      {err && (
        <div role="alert" style={{ padding: "8px 12px", fontSize: 12, color: "#b4452c", background: "#fdf3f0", lineHeight: 1.6 }}>
          {err}
        </div>
      )}
    </div>
  );
}
