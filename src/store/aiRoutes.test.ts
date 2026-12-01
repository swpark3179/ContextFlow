import { describe, expect, it } from "vitest";
import { DEFAULT_SLOTS, type AiSettings, type ModelInfo } from "../lib/ai";
import { activeRun, connected, featureChoice, routeInfo, routeRun } from "./aiStore";

/**
 * 기능 → FabriX 모델 해석. 연결이 없으면 `null`(= AI 없이 간다), 있으면 기능의 기본 슬롯 · 지정한 슬롯 ·
 * 지정한 모델 id 순으로 푼다.
 */

const GLM = "019f23a1-46aa-7fa5-a6ab-391127fea7e6";
const OTHER = "01a08af2-8aef-7d8a-893d-f88b6a875802";

const FABRIX = { endpointUrl: "https://f.test/api-chat", clientKey: "c", openapiToken: "t", allowInvalidCerts: false };

function state(settings: Partial<AiSettings> = {}, envKeys: string[] = [], models: ModelInfo[] = []) {
  return {
    settings: { version: 2, slots: DEFAULT_SLOTS, fabrix: FABRIX, ...settings } as AiSettings,
    envKeys,
    models,
  };
}

describe("연결", () => {
  it("엔드포인트와 두 키가 모두 있어야 연결된 것으로 본다", () => {
    expect(connected(state())).toBe(true);
    expect(connected(state({ fabrix: { ...FABRIX, clientKey: " " } }))).toBe(false);
    expect(connected(state({ fabrix: null }))).toBe(false);
    expect(routeRun(state({ fabrix: null }), "wiki.query")).toBeNull();
  });

  it("빈 칸은 같은 이름의 환경변수로 채워진다(레퍼런스와 같은 규칙)", () => {
    const env = ["FABRIX_ENDPOINT_URL", "FABRIX_CLIENT_KEY", "FABRIX_OPENAPI_TOKEN"];
    expect(connected(state({ fabrix: null }, env))).toBe(true);
    expect(connected(state({ fabrix: null }, env.slice(0, 2)))).toBe(false);
  });
});

describe("기능 → 모델", () => {
  it("지정이 없으면 기능의 기본 슬롯", () => {
    const s = state();
    expect(routeRun(s, "wiki.query")).toEqual({ model: DEFAULT_SLOTS.simple });
    expect(routeRun(s, "wiki.ingest")).toEqual({ model: DEFAULT_SLOTS.complex });
    expect(routeRun(s, "task.brief")).toEqual({ model: DEFAULT_SLOTS.writing });
    expect(activeRun(s)).toEqual({ model: DEFAULT_SLOTS.simple });
  });

  it("슬롯의 모델을 바꾸면 그 슬롯을 쓰는 기능이 모두 따른다", () => {
    const s = state({ slots: { ...DEFAULT_SLOTS, complex: OTHER } });
    expect(routeRun(s, "wiki.ingest")).toEqual({ model: OTHER });
    expect(routeRun(s, "wiki.lint")).toEqual({ model: OTHER });
  });

  it("기능마다 다른 슬롯이나 특정 모델을 고를 수 있다", () => {
    const s = state({ features: { "wiki.query": "complex", "iwms.refine": OTHER } });
    expect(featureChoice(s, "wiki.query")).toBe("complex");
    expect(routeRun(s, "wiki.query")).toEqual({ model: GLM });
    expect(routeRun(s, "iwms.refine")).toEqual({ model: OTHER });
  });

  it("모델 id 가 아닌 값은 쓰지 않는다", () => {
    const s = state({ features: { "wiki.query": "Glm 5.2" } });
    expect(routeRun(s, "wiki.query")).toBeNull();
  });
});

describe("표시", () => {
  it("슬롯 이름과 모델 이름을 적는다", () => {
    const models: ModelInfo[] = [{ id: GLM, label: "Glm 5.2" }];
    const s = state({ features: { "wiki.query": "complex" } }, [], models);
    expect(routeInfo(s, "wiki.query")).toEqual({
      run: { model: GLM },
      via: "route",
      name: "복잡한 분석",
      modelLabel: "Glm 5.2",
    });
    // 목록에 없는 기본 모델은 레퍼런스의 이름으로.
    expect(routeInfo(state(), "task.brief").modelLabel).toBe("Samsung 2.3 37B");
    expect(routeInfo(state(), "task.brief").via).toBe("default");
    expect(routeInfo(state({ fabrix: null }), "task.brief").via).toBe("none");
  });
});
