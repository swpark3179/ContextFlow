/** 업무 리포트 테스트의 공용 재료. 앱 코드는 쓰지 않는다. */
import type { DayRange, RangeRow, TaskMeta } from "../api";
import type { InlineTemplate } from "../inline";
import type { DayWork, WorkCategory } from "../worklog";

let id = 0;

/** 줄 하나. `unit` 은 백엔드가 만드는 키와 같은 식으로 만든다. */
export function row(day: string, title: string, over: Partial<RangeRow> = {}): RangeRow {
  const folder = over.folder ?? null;
  const unit = over.tplId ? `tpl:${over.tplId}` : folder ? `task:${folder}\n${over.sub ?? ""}` : `free:${title}`;
  return { id: ++id, day, folder, title, body: "", at: "09:00", unit, typeId: null, typeSource: null, work: null, ...over };
}

export const CATS: WorkCategory[] = [
  { id: "ops", group: "공통", name: "서비스 운영", price: "O", hint: "", mapFrom: ["운영"] },
  { id: "dev", group: "", name: "개발", price: "N", hint: "", mapFrom: ["프로젝트"] },
];

export const work = (categoryId: string | null, minutes: number | null): DayWork => {
  const c = CATS.find((x) => x.id === categoryId);
  return { categoryId, categoryName: c?.name ?? "", price: c?.price ?? null, minutes };
};

export const DNS: InlineTemplate = {
  id: "dns",
  name: "DNS 매핑",
  pattern: "DNS 서버에 {도메인} 을 {IP} 에 맵핑",
  category: "운영/DNS",
  workCategory: null,
  minutes: 10,
  archived: false,
  sort: 0,
};

export function task(folder: string, over: Partial<TaskMeta> = {}): TaskMeta {
  return {
    id: `id-${folder}`,
    title: folder.split("/").pop()!,
    status: "in-progress",
    tags: [],
    category: null,
    created: "",
    updated: "",
    parentTask: null,
    templateRef: null,
    completedAt: null,
    archived: null,
    archivedAt: null,
    runs: 1,
    order: null,
    highlight: false,
    folder,
    relFolder: "",
    indexPath: `${folder}/index.md`,
    tagline: "",
    ...over,
  };
}

export const TYPES: DayRange["types"] = [
  { id: 1, name: "장애 원인 분석" },
  { id: 2, name: "배치 개발" },
];
