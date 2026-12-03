import { useAtomValue } from "@effect/atom-react";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { deriveThreadTitleSeed } from "@t3tools/client-runtime/operations";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";

import { APP_DISPLAY_NAME } from "../../branding";
import { useComposerDraftStore } from "../../composerDraftStore";
import {
  LAST_USED_PROJECT_STORAGE_KEY,
  lastUsedProjectKeySchema,
  resolveDefaultProjectRef,
} from "../../hooks/useHandleNewThread";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useClientSettings } from "../../hooks/useSettings";
import { m } from "../../i18n/messages";
import { newMessageId, newThreadId } from "../../lib/utils";
import { useProjects } from "../../state/entities";
import { defaultProjectFallbackReadyAtom } from "../../state/projects";
import { environmentServerConfigsAtom } from "../../state/server";
import { allReachableShellsLiveAtom } from "../../state/shell";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { DEFAULT_INTERACTION_MODE } from "../../types";
import { useUiStateStore } from "../../uiStateStore";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { quickTaskModelName, quickTaskProjects, resolveQuickTaskDefaults } from "./QuickTask.logic";

const projectKey = (project: EnvironmentProject) =>
  scopedProjectKey(scopeProjectRef(project.environmentId, project.id));

const closeBox = () => void window.desktopBridge?.closeQuickTask?.();

/** The desktop quick task window: one task, one project, Enter starts it in the background. */
export function QuickTaskBox() {
  const gt = useGT();
  const projects = useProjects();
  const projectOrder = useUiStateStore((store) => store.projectOrder);
  const [lastUsedProjectKey] = useLocalStorage(
    LAST_USED_PROJECT_STORAGE_KEY,
    null,
    lastUsedProjectKeySchema,
  );
  const fallbackReady = useAtomValue(defaultProjectFallbackReadyAtom(lastUsedProjectKey));
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const shellsLive = useAtomValue(allReachableShellsLiveAtom);
  const serverConfigs = useAtomValue(environmentServerConfigsAtom);
  const lastPickedSelection = useComposerDraftStore((store) =>
    store.stickyActiveProvider === null
      ? null
      : (store.stickyModelSelectionByProvider[store.stickyActiveProvider] ?? null),
  );
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [text, setText] = useState("");
  const [pickedProjectKey, setPickedProjectKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  // Usage limits decide the fallback model; the box lives on hidden, so this refreshes on focus.
  const [now, setNow] = useState(() => Date.now());
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const choices = quickTaskProjects(projects, projectOrder);
  const defaultRef = resolveDefaultProjectRef(
    projects,
    projectOrder,
    lastUsedProjectKey,
    fallbackReady,
    groupingSettings,
  );
  const project =
    choices.find((candidate) => projectKey(candidate) === pickedProjectKey) ??
    choices.find(
      (candidate) =>
        defaultRef !== null &&
        candidate.id === defaultRef.projectId &&
        candidate.environmentId === defaultRef.environmentId,
    ) ??
    choices[0];
  const serverConfig = project ? serverConfigs.get(project.environmentId) : undefined;
  const providers = serverConfig?.providers ?? [];
  const defaults = project
    ? resolveQuickTaskDefaults({
        project,
        settings: serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS,
        providers,
        lastPickedSelection,
        now,
      })
    : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the desktop window is hidden and shown again; each time it comes forward the cursor goes to the box and the last model picked in the main window is reread from storage
  useEffect(() => {
    const onWindowFocus = () => {
      textareaRef.current?.focus();
      setNow(Date.now());
      void useComposerDraftStore.persist.rehydrate();
    };
    // The box handles its own Esc; this covers the states without one, like connecting.
    const onWindowKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && event.target === document.body) closeBox();
    };
    textareaRef.current?.focus();
    window.addEventListener("focus", onWindowFocus);
    window.addEventListener("keydown", onWindowKeyDown);
    return () => {
      window.removeEventListener("focus", onWindowFocus);
      window.removeEventListener("keydown", onWindowKeyDown);
    };
  }, []);

  const start = async () => {
    const prompt = text.trim();
    if (prompt.length === 0 || project === undefined || defaults === null || starting) return;
    setStarting(true);
    setError(null);
    const { modelSelection, runtimeMode } = defaults;
    const title = deriveThreadTitleSeed({ text: prompt, attachments: [] });
    const createdAt = new Date().toISOString();
    const result = await startTurn({
      environmentId: project.environmentId,
      input: {
        threadId: newThreadId(),
        message: { messageId: newMessageId(), role: "user", text: prompt, attachments: [] },
        modelSelection,
        titleSeed: title,
        runtimeMode,
        interactionMode: DEFAULT_INTERACTION_MODE,
        bootstrap: {
          createThread: {
            projectId: project.id,
            title,
            modelSelection,
            runtimeMode,
            interactionMode: DEFAULT_INTERACTION_MODE,
            branch: null,
            worktreePath: null,
            createdAt,
          },
        },
        createdAt,
      },
    });
    setStarting(false);
    if (result._tag === "Failure") {
      setError(
        thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt("Could not start the task."),
      );
      return;
    }
    setText("");
    closeBox();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closeBox();
    } else if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void start();
    }
  };

  return (
    <main className="flex h-dvh flex-col gap-2 border border-border bg-background p-3 text-foreground">
      <div className="flex items-center justify-between gap-3">
        <h1 className="font-medium text-sm">
          <T>Quick task</T>
        </h1>
        {choices.length > 0 && project !== undefined ? (
          <Select
            value={projectKey(project)}
            onValueChange={(value) => {
              setPickedProjectKey(value);
              textareaRef.current?.focus();
            }}
          >
            <SelectTrigger size="sm" className="w-56" aria-label={gt("Project")}>
              <SelectValue>{project.title}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {choices.map((choice) => (
                <SelectItem hideIndicator key={projectKey(choice)} value={projectKey(choice)}>
                  {choice.title}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        ) : null}
      </div>
      {choices.length === 0 ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-muted-foreground text-sm">
          {shellsLive ? (
            <T>
              Add a project in <Var>{APP_DISPLAY_NAME}</Var> first.
            </T>
          ) : (
            <>
              <Spinner />
              <T>Connecting…</T>
            </>
          )}
        </div>
      ) : (
        <Textarea
          ref={textareaRef}
          className="flex-1"
          rows={3}
          value={text}
          disabled={starting}
          placeholder={gt("What should the agent do?")}
          aria-label={gt("Task")}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
        />
      )}
      <div className="flex items-center justify-between gap-3 text-muted-foreground text-xs">
        <span className="truncate">
          {error !== null ? (
            <span className="text-destructive">{error}</span>
          ) : project !== undefined && defaults === null ? (
            <T>No model is set up for this project. Pick one in Settings.</T>
          ) : defaults !== null ? (
            quickTaskModelName(providers, defaults.modelSelection)
          ) : null}
        </span>
        <span className="shrink-0">
          {starting ? <T>Starting…</T> : <T>Enter to start · Esc to close</T>}
        </span>
      </div>
    </main>
  );
}
