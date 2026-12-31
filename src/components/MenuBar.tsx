import { usePalette } from "./CommandPalette";
import { useEffect, useRef, useState } from "react";
import { Box, EASE_OUT, useExitSnapshot } from "../lib/ui";
import { emptyNewTask, isArchived, openCategoryHub, useStore } from "../store/useStore";
import { useAssist } from "../store/assistStore";
import { GREEN } from "../lib/design";
import * as api from "../lib/api";
import { revealBackupCard } from "../screens/settings/BackupCard";

interface MenuItem {
  label: string;
  hint?: string;
  run: () => void;
  /** 지금 할 수 없는 항목. 흐리게 그리고 눌러도 아무 일도 하지 않는다. */
  off?: boolean;
  /** 위에 구분선을 긋는다 — 하는 일이 다른 묶음의 시작. */
  line?: boolean;
}

type Store = ReturnType<typeof useStore.getState>;

/**
 * 메뉴 띠의 항목. 스토어 상태만 보고 정하므로, 그리지 않고도 어느 항목이 어디에 있는지 읽을 수 있다
 * (`MenuBar.test.ts`).
 */
export function menuItems(s: Store): Record<string, MenuItem[]> {
  /**
   * 고른 업무가 없다 — 완료로 창을 닫은 직후(`setStatus`)이거나 Vault 가 비었을 때다.
   * 그때 업무 하나를 집어야 하는 항목들은 폴더 경로가 빈 문자열이라, 그대로 누르면
   * 백엔드가 거절하고 실패 토스트만 뜬다. 눌리지 않는 것으로 먼저 보여 준다.
   */
  const noTask = !s.activeFolder;
  // AI 도우미 · 업무 삭제는 살아 있는 업무에만 — 워크스페이스 머리의 [AI ▾] · 상태 메뉴와 같은 조건.
  const active = s.tasks.find((t) => t.folder === s.activeFolder);
  const noLive = !active || isArchived(active, s.settings.archDays);

  return {
    파일: [
      {
        label: "새 업무…",
        hint: "Ctrl+N",
        // Ctrl+N · 사이드바 버튼과 같게 빈 칸으로 연다 — 여는 길마다 지난 입력이 남고 말고가
        // 달라서는 안 된다.
        run: () => s.set({ newOpen: true, nt: emptyNewTask(), ntRecs: [], recTag: {}, ntRefs: [] }),
      },
      {
        label: "새 파일",
        hint: "Ctrl+Alt+N",
        off: noTask,
        run: () => s.set({ mk: { kind: "file", parent: "", name: "" } }),
      },
      {
        label: "새 폴더",
        off: noTask,
        run: () => s.set({ mk: { kind: "folder", parent: "", name: "" } }),
      },
      {
        label: "찾기 · 이동…",
        hint: "Ctrl+K",
        // 명령 팔레트 — 업무 · 위키 · 인라인 기록 · 동작을 한 칸에서.
        run: () => usePalette.getState().setOpen(true),
      },
      { label: "저장", hint: "Ctrl+S", off: noTask, run: () => void s.saveAll() },
      {
        label: "업무 폴더 열기",
        off: noTask,
        run: () => {
          if (s.activeFolder) void api.revealPath(s.activeFolder);
        },
      },
      {
        label: "백업 · 복원…",
        hint: "다른 PC 로",
        line: true,
        run: () => {
          s.setScreen("settings");
          revealBackupCard();
        },
      },
    ],
    편집: [
      {
        label: "경로 복사",
        off: !s.ui.sel,
        run: () => {
          if (!s.ui.sel) return;
          void navigator.clipboard.writeText(`${s.activeFolder}/${s.ui.sel}`);
          s.toast("클립보드에 경로를 복사했습니다", `${s.activeFolder}/${s.ui.sel}`);
        },
      },
    ],
    보기: [
      { label: "업무 보드", hint: "전체 현황", run: () => s.openBoard() },
      { label: "업무 리포트", hint: "주 · 월 · 연", run: () => s.setScreen("report") },
      { label: "업무 리스트 접기/펼치기", line: true, run: () => s.set({ sidebarMin: !s.sidebarMin }) },
      { label: "탐색기 접기/펼치기", run: () => s.set({ explorerMin: !s.explorerMin }) },
      { label: "메모장 올리기/내리기", off: noTask, run: () => s.toggleNote() },
    ],
    업무: [
      { label: "진행 중으로", off: noTask, run: () => void s.setStatus("in-progress") },
      { label: "보류", off: noTask, run: () => void s.setStatus("on-hold") },
      // 완료는 카테고리 · 수행시간을 묻고(`askComplete`), 그 자리에서 보관하고 창을 닫는다(`setStatus`).
      { label: "완료 (보관함으로)", off: noTask, run: () => void s.askComplete() },
      { label: "지금 보관함으로", off: noTask, run: () => void s.archiveNow(s.activeFolder) },
      // 업무의 경계를 다시 그리는 두 항목. 폴더가 실제로 움직이므로 상태 변경 아래,
      // 보기·정렬 항목 위에 둔다.
      {
        label: "다른 업무에 편입…",
        hint: "하위 폴더로",
        line: true,
        off: noTask,
        run: () => void s.openAbsorb(s.activeFolder),
      },
      { label: "업무 분할…", hint: "새 업무로", off: noTask, run: () => void s.openSplit(s.activeFolder) },
      // 지금 업무에 대한 AI 도우미 — 워크스페이스 머리의 [AI ▾] 와 같다.
      {
        label: "위키 가이드…",
        hint: "AI",
        line: true,
        off: noLive,
        run: () => useAssist.getState().openGuide(s.activeFolder),
      },
      {
        label: "간략 입력 정리…",
        hint: "AI",
        off: noLive,
        run: () => useAssist.getState().openBrief(s.activeFolder),
      },
      {
        label: "이슈 추가…",
        hint: "AI",
        off: noLive,
        run: () => useAssist.getState().openIssue(s.activeFolder),
      },
      // 한 번 끌어 옮기면 그 순서가 계속 이긴다 — 돌아가는 길이 있어야 한다.
      // 업무 하나가 아니라 목록 전체를 다루므로 고른 업무가 없어도 쓸 수 있다.
      { label: "정렬 초기화 (최근 수정순)", line: true, run: () => void s.clearTaskOrder() },
      // 이것도 목록 전체를 다룬다. 정리의 시작점인 미분류에서 연다.
      { label: "카테고리 관리…", run: () => s.openCatMgr() },
      // 전체 허브는 진행 중 업무에 카테고리가 하나도 없어도 쓰인다(보관한 업무만 분류했을 때) —
      // 그때는 업무 리스트의 ⋯ 가 숨으므로 언제나 있는 이 메뉴에도 둔다.
      { label: "카테고리 허브 열기", run: () => void openCategoryHub(null) },
      {
        label: "Obsidian에서 열기",
        line: true,
        off: noTask,
        run: () => void s.openTaskInObsidian(s.activeFolder),
      },
      // 되돌릴 수 없으므로 맨 아래. 워크스페이스 머리의 상태 메뉴와 같은 조건 — 살아 있는 업무만.
      {
        label: "업무 삭제…",
        hint: "되돌릴 수 없음",
        line: true,
        off: noLive,
        run: () => void s.askDeleteTask(s.activeFolder),
      },
    ],
    도움말: [
      {
        label: "Obsidian 연동 상태",
        run: () =>
          s.toast(
            s.obsidianOk ? "Obsidian이 설치되어 있습니다" : "Obsidian이 설치되어 있지 않습니다",
            s.obsidianOk
              ? "obsidian:// 링크로 노트를 바로 엽니다"
              : "[Obsidian] 버튼은 탐색기로 폴백합니다",
            s.obsidianOk ? "#5fbf8d" : "#a8a29a",
          ),
      },
      { label: "설정 열기", run: () => s.setScreen("settings") },
    ],
  };
}

/**
 * The design's menu strip, wired to the actions it names.
 *
 * 펼친 판은 하나다 — 메뉴 사이를 옮겨 다니면 판이 옆 메뉴 밑으로 미끄러지고 내용만 바뀐다. 메뉴마다 판을
 * 새로 띄우면 옮길 때마다 닫힘 · 열림이 겹쳐 깜빡였다. 처음 열 때만 자라나고(`cf-menu`) 닫을 때만
 * 잔상이 나간다. Esc 로 닫는다(capture — App 의 Esc 사슬이 밑의 대화상자를 닫지 않게).
 */
export default function MenuBar() {
  const [open, setOpen] = useState<string | null>(null);
  const s = useStore();
  const menus = menuItems(s);
  const heads = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      setOpen(null);
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [open]);

  return (
    <div
      style={{
        height: 27,
        flex: "0 0 27px",
        display: "flex",
        alignItems: "center",
        gap: 2,
        padding: "0 8px",
        background: "#faf9f6",
        borderBottom: "1px solid #e6e2da",
        position: "relative",
      }}
      onMouseLeave={() => setOpen(null)}
    >
      {Object.keys(menus).map((m) => (
        <Box
          key={m}
          ref={(el) => {
            heads.current[m] = el;
          }}
          role="button"
          aria-haspopup="menu"
          aria-expanded={open === m}
          style={{
            fontSize: 12.5,
            color: "#4e4a43",
            padding: "3px 7px",
            borderRadius: 4,
            cursor: "default",
            background: open === m ? "#ece8e0" : "transparent",
          }}
          hover={{ background: "#ece8e0" }}
          onClick={() => setOpen(open === m ? null : m)}
          onMouseEnter={() => open && setOpen(m)}
        >
          {m}
        </Box>
      ))}
      {open && menus[open] && (
        <MenuPanel
          left={heads.current[open]?.offsetLeft ?? 8}
          items={menus[open]}
          onPick={(item) => {
            setOpen(null);
            item.run();
          }}
        />
      )}
      <div style={{ flex: 1 }} />
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <div
          style={{
            width: 6,
            height: 6,
            borderRadius: "50%",
            background: s.bootError ? "#c04a4a" : GREEN,
          }}
        />
        <span
          style={{ fontFamily: "'Roboto Mono',monospace", fontSize: 11.5, color: "#6a665e" }}
        >
          {s.settings.vault}
        </span>
      </div>
    </div>
  );
}

function MenuPanel({
  left,
  items,
  onPick,
}: {
  left: number;
  items: MenuItem[];
  onPick: (item: MenuItem) => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  useExitSnapshot(ref, "menu");
  // 처음 그릴 때는 그 자리에서 자라난다. 그 뒤로 옮길 때만 미끄러진다.
  const [moved, setMoved] = useState(false);
  const first = useRef(left);
  if (!moved && first.current !== left) setMoved(true);
  return (
    <div
      ref={ref}
      role="menu"
      className="cf-menu cf-mv"
      style={{
        position: "absolute",
        top: 24,
        // 자리는 `left` 로 옮긴다 — `transform` 은 여는 움직임(`cf-menu`)이 쓴다.
        left,
        transformOrigin: "top left",
        transition: moved ? `left var(--m-quick) ${EASE_OUT}` : "none",
        minWidth: 190,
        background: "#fff",
        border: "1px solid #ddd8cf",
        borderRadius: 6,
        boxShadow: "0 12px 28px rgba(35,33,30,.18)",
        padding: 4,
        zIndex: 60,
      }}
    >
      {items.map((item) => (
        <div key={item.label}>
          {item.line && <div style={{ height: 1, background: "#f0ede7", margin: "3px 2px" }} />}
          <Box
            role="menuitem"
            aria-disabled={item.off || undefined}
            title={item.off ? "먼저 왼쪽 업무 리스트에서 업무를 선택하세요" : undefined}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              fontSize: 12.5,
              color: item.off ? "#b5afa2" : "#3a3630",
              padding: "5px 8px",
              borderRadius: 4,
              cursor: item.off ? "default" : "pointer",
              whiteSpace: "nowrap",
            }}
            hover={item.off ? undefined : { background: "#f2efe9" }}
            onClick={() => {
              if (!item.off) onPick(item);
            }}
          >
            <span style={{ flex: 1 }}>{item.label}</span>
            {item.hint && (
              <span
                style={{
                  fontFamily: "'Roboto Mono',monospace",
                  fontSize: 11.5,
                  color: "#6a665e",
                }}
              >
                {item.hint}
              </span>
            )}
          </Box>
        </div>
      ))}
    </div>
  );
}
