import { useAtomValue } from "@effect/atom-react";
import type { ActivityDay, ActivityHistoryInput, EnvironmentId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";

export interface EnvironmentActivity {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly isPending: boolean;
  readonly failed: boolean;
  readonly days: ReadonlyArray<ActivityDay> | null;
}

const activityByWindowAtom = Atom.family((windowKey: string) =>
  Atom.make((get): ReadonlyArray<EnvironmentActivity> => {
    const input = JSON.parse(windowKey) as ActivityHistoryInput;
    const statuses: EnvironmentActivity[] = [];
    for (const [environmentId, presentation] of get(environmentPresentations.presentationsAtom)) {
      const label = presentation.entry.target.label;
      if (presentation.connection.phase !== "connected") {
        statuses.push({ environmentId, label, isPending: false, failed: false, days: null });
        continue;
      }
      const result = get(serverEnvironment.activityHistory({ environmentId, input }));
      statuses.push({
        environmentId,
        label,
        isPending: result.waiting,
        failed: result._tag === "Failure",
        days: AsyncResult.getOrElse(result, () => null)?.days ?? null,
      });
    }
    return statuses;
  }).pipe(Atom.withLabel(`web-activity:window:${windowKey}`)),
);

export function useActivity(input: ActivityHistoryInput): ReadonlyArray<EnvironmentActivity> {
  return useAtomValue(
    activityByWindowAtom(
      JSON.stringify({
        sinceDay: input.sinceDay,
        untilDay: input.untilDay,
        timeZone: input.timeZone,
      }),
    ),
  );
}

export function refreshActivity(input: ActivityHistoryInput): void {
  for (const [environmentId, presentation] of appAtomRegistry.get(
    environmentPresentations.presentationsAtom,
  )) {
    if (presentation.connection.phase !== "connected") continue;
    appAtomRegistry.refresh(serverEnvironment.activityHistory({ environmentId, input }));
  }
}
