import { describe, expect, it } from "vitest";
import type { BackupManifest, RestoreReport } from "./api";
import { RESTORED_KEY, backupFileName, backupSummary, fmtBytes, restoredNote, takeRestored } from "./backup";

const manifest = (over: Partial<BackupManifest["counts"]> = {}, dayLog = true): BackupManifest => ({
  format: "contextflow-backup",
  version: 1,
  appVersion: "1.0.0",
  createdAt: "2026-12-07 15:30:00",
  sourceVault: "C:/Users/a/Vault",
  includes: { vault: true, dayLog, ai: true, aiKeys: false, iwms: false, prompts: false, settings: true },
  counts: { files: 120, bytes: 5 * 1024 * 1024, tasks: 12, archived: 0, dayEntries: 340, templates: 4, ...over },
  links: [],
  warnings: [],
});

const report = (over: Partial<RestoreReport> = {}): RestoreReport => ({
  vault: "D:/Vault",
  files: 120,
  aside: null,
  replaced: 0,
  keptKeys: false,
  rebased: 340,
  linksFailed: [],
  warnings: [],
  ...over,
});

function memory(): Pick<Storage, "getItem" | "removeItem" | "setItem"> {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, v),
  };
}

describe("백업 표시", () => {
  it("기본 파일 이름은 날짜와 시각", () => {
    expect(backupFileName(new Date(2026, 11, 7, 9, 5))).toBe("ContextFlow 백업 2026-12-07 0905.zip");
  });

  it("크기", () => {
    expect(fmtBytes(512)).toBe("512 B");
    expect(fmtBytes(2048)).toBe("2 KB");
    expect(fmtBytes(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(fmtBytes(3 * 1024 ** 3)).toBe("3.00 GB");
  });

  it("요약 — 보관은 있을 때만, 오늘의 한일은 든 때만", () => {
    expect(backupSummary(manifest())).toBe("업무 12개 · 오늘의 한일 340줄 · 인라인 템플릿 4개 · 파일 120개 · 5.0 MB");
    expect(backupSummary(manifest({ archived: 3 }, false))).toBe("업무 12개 · 보관 3개 · 파일 120개 · 5.0 MB");
  });

  it("되살린 결과 — 못 만든 링크 · 옮겨 둔 자리", () => {
    expect(restoredNote(report())).toBe("파일 120개");
    expect(
      restoredNote(report({ aside: "C:/Users/b/.contextflow/restore-backup-1", linksFailed: [{ path: "Tasks/a/공유", target: "Z:/x" }] })),
    ).toBe("파일 120개 · 다시 만들지 못한 링크 1개(Tasks/a/공유) · 이 PC 의 이전 파일: C:/Users/b/.contextflow/restore-backup-1");
  });

  it("다시 뜬 창은 결과를 한 번만 꺼낸다", () => {
    const st = memory();
    expect(takeRestored(st)).toBeNull();
    st.setItem(RESTORED_KEY, JSON.stringify(report()));
    expect(takeRestored(st)?.files).toBe(120);
    expect(takeRestored(st)).toBeNull();
    st.setItem(RESTORED_KEY, "{ broken");
    expect(takeRestored(st)).toBeNull();
    expect(st.getItem(RESTORED_KEY)).toBeNull();
  });
});
