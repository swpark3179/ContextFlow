/**
 * 백업 · 복원의 표시용 도우미(`src/screens/settings/BackupCard.tsx` · `useStore.boot`).
 * 실제 일은 Rust 가 한다(`src-tauri/src/backup.rs`).
 */
import type { BackupManifest, RestoreReport } from "./api";

/** 되살린 뒤 다시 뜬 창이 결과를 알리도록 넘기는 자리(`sessionStorage`). */
export const RESTORED_KEY = "cf-restored";

/** 첫 실행 견본 업무의 제목(`vault.rs` 의 `SAMPLE_TITLE`). 이것뿐인 Vault 는 빈 것으로 본다. */
export const SAMPLE_TITLE = "ContextFlow 시작하기";

/** 저장 대화상자의 기본 파일 이름 — `ContextFlow 백업 2026-12-07 1530.zip`. */
export function backupFileName(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `ContextFlow 백업 ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}.zip`;
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/** 백업에 든 것을 한 줄로 — 확인 단계와 만든 결과에 같이 쓴다. */
export function backupSummary(m: BackupManifest): string {
  const c = m.counts;
  const parts = [`업무 ${c.tasks}개`];
  if (c.archived) parts.push(`보관 ${c.archived}개`);
  if (m.includes.dayLog) parts.push(`오늘의 한일 ${c.dayEntries}줄`, `인라인 템플릿 ${c.templates}개`);
  parts.push(`파일 ${c.files}개 · ${fmtBytes(c.bytes)}`);
  return parts.join(" · ");
}

/** 되살린 결과의 토스트 둘째 줄. 못 다시 만든 링크 · 경고가 있으면 그것을 먼저. */
export function restoredNote(r: RestoreReport): string {
  const parts = [`파일 ${r.files}개`];
  if (r.linksFailed.length) parts.push(`다시 만들지 못한 링크 ${r.linksFailed.length}개(${r.linksFailed.map((l) => l.path).join(", ")})`);
  if (r.warnings.length) parts.push(...r.warnings);
  if (r.aside) parts.push(`이 PC 의 이전 파일: ${r.aside}`);
  return parts.join(" · ");
}

/** 다시 뜬 창에서 한 번 꺼낸다. 없거나 깨졌으면 `null`. */
export function takeRestored(store: Pick<Storage, "getItem" | "removeItem">): RestoreReport | null {
  const raw = store.getItem(RESTORED_KEY);
  if (!raw) return null;
  store.removeItem(RESTORED_KEY);
  try {
    const r = JSON.parse(raw) as RestoreReport;
    return typeof r?.files === "number" ? { ...r, linksFailed: r.linksFailed ?? [], warnings: r.warnings ?? [] } : null;
  } catch {
    return null;
  }
}
