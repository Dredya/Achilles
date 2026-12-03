import { getProjectOrderKey } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { quickTaskProjects, resolveQuickTaskDefaults } from "./QuickTask.logic";

const environmentId = EnvironmentId.make("laptop");

const project = (id: string, extra: Partial<EnvironmentProject> = {}) =>
  ({
    id: ProjectId.make(id),
    environmentId,
    title: id,
    workspaceRoot: `/work/${id}`,
    archivedAt: null,
    ...extra,
  }) as unknown as EnvironmentProject;

const provider = (instanceId: string, models: string[]): ServerProvider => ({
  instanceId: ProviderInstanceId.make(instanceId),
  driver: ProviderDriverKind.make(instanceId),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: models.map((slug) => ({ slug, name: slug, isCustom: false, capabilities: {} })),
  slashCommands: [],
  skills: [],
});

const selection = (instanceId: string, model: string) => ({
  instanceId: ProviderInstanceId.make(instanceId),
  model,
});

const defaultsFor = (input: {
  project?: EnvironmentProject;
  providers: ServerProvider[];
  lastPickedSelection?: ReturnType<typeof selection> | null;
}) =>
  resolveQuickTaskDefaults({
    project: input.project ?? project("app"),
    settings: DEFAULT_SERVER_SETTINGS,
    providers: input.providers,
    lastPickedSelection: input.lastPickedSelection ?? null,
    now: Date.parse("2026-01-01T00:00:00.000Z"),
  });

describe("resolveQuickTaskDefaults", () => {
  const providers = [provider("codex", ["gpt-5"]), provider("claudeAgent", ["opus", "haiku"])];

  it("uses the project's own default model over the last one picked", () => {
    const defaults = defaultsFor({
      project: project("app", { defaultModelSelection: selection("claudeAgent", "opus") }),
      providers,
      lastPickedSelection: selection("claudeAgent", "haiku"),
    });
    expect(defaults?.modelSelection).toEqual(selection("claudeAgent", "opus"));
    expect(defaults?.runtimeMode).toBe(DEFAULT_SERVER_SETTINGS.defaultRuntimeMode);
  });

  it("uses the last model picked in the composer when the project has no default", () => {
    expect(
      defaultsFor({ providers, lastPickedSelection: selection("claudeAgent", "haiku") })
        ?.modelSelection,
    ).toEqual(selection("claudeAgent", "haiku"));
  });

  it("skips a last pick whose provider this machine doesn't have", () => {
    expect(
      defaultsFor({ providers, lastPickedSelection: selection("cursor", "auto") })?.modelSelection,
    ).toEqual(selection("codex", "gpt-5"));
  });

  it("has nothing to start with when no provider is set up", () => {
    expect(defaultsFor({ providers: [] })).toBeNull();
  });
});

describe("quickTaskProjects", () => {
  it("lists live projects in sidebar order", () => {
    const api = project("api");
    const web = project("web");
    const old = project("old", { archivedAt: "2026-01-01T00:00:00.000Z" });
    expect(
      quickTaskProjects([api, old, web], [getProjectOrderKey(web), getProjectOrderKey(api)]).map(
        (choice) => choice.id,
      ),
    ).toEqual([web.id, api.id]);
  });
});
