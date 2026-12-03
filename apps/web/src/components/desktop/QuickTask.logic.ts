import {
  type ModelSelection,
  type RuntimeMode,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { getProjectOrderKey } from "@t3tools/client-runtime/state/project-grouping";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";

import {
  resolveProjectDefaultProviderModelSelection,
  resolveSelectableProviderInstance,
} from "../../providerInstances";
import { legacyProjectCwdPreferenceKey } from "../../uiStateStore";
import { orderItemsByPreferredIds } from "../Sidebar.logic";

/** Live projects in sidebar order, the order the quick task picker lists them in. */
export function quickTaskProjects(
  projects: ReadonlyArray<EnvironmentProject>,
  projectOrder: readonly string[],
): EnvironmentProject[] {
  return orderItemsByPreferredIds({
    items: projects.filter((project) => project.archivedAt == null),
    preferredIds: projectOrder,
    getId: getProjectOrderKey,
    getPreferenceIds: (project) => [
      getProjectOrderKey(project),
      legacyProjectCwdPreferenceKey(project.workspaceRoot),
    ],
  });
}

/**
 * What a quick task starts with: the model a new chat in the project would get (its default,
 * else the last model picked in the composer, else the first provider's) and its default mode.
 */
export function resolveQuickTaskDefaults(input: {
  readonly project: EnvironmentProject;
  readonly settings: ServerSettings;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly lastPickedSelection: ModelSelection | null;
  readonly now: number;
}): { readonly modelSelection: ModelSelection; readonly runtimeMode: RuntimeMode } | null {
  const { project, settings, providers, lastPickedSelection } = input;
  const projectSettings = resolveProjectSettings(settings, project.id, project).settings;
  // The pick may come from another machine, whose providers this project doesn't have.
  const usableLastPick =
    lastPickedSelection !== null &&
    resolveSelectableProviderInstance(providers, lastPickedSelection.instanceId) ===
      lastPickedSelection.instanceId
      ? lastPickedSelection
      : null;
  const { selection } = resolveNewThreadModelSelection({
    defaultSelection:
      projectSettings.defaultModelSelection ??
      usableLastPick ??
      resolveProjectDefaultProviderModelSelection(providers, settings, project.id),
    fallbackSelection: projectSettings.fallbackModelSelection ?? null,
    providers,
    settings,
    projectId: project.id,
    now: input.now,
  });
  if (selection === null) return null;
  return { modelSelection: selection, runtimeMode: projectSettings.defaultRuntimeMode };
}

export function quickTaskModelName(
  providers: ReadonlyArray<ServerProvider>,
  selection: ModelSelection,
): string {
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  const model = provider?.models.find((candidate) => candidate.slug === selection.model);
  return model?.name ?? selection.model;
}
