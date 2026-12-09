import { useAtomValue } from "@effect/atom-react";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { environmentIdsKey, refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useEffectEvent, useState } from "react";

import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

/** Asks connected environments for fresh limits while `active`, and whenever that set changes. */
export function useUsageLimitsRefresh(
  selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null,
  active: boolean,
) {
  const [now, setNow] = useState(() => Date.now());
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const refresh = (automatic = false) =>
    // Settled so the timestamp still advances when a refresh throws.
    settlePromise(() =>
      Promise.all(
        Array.from(presentations, ([environmentId, presentation]) => {
          if (selectedEnvironmentIds !== null && !selectedEnvironmentIds.has(environmentId)) return;
          if (presentation.connection.phase === "connected" && presentation.serverConfig !== null) {
            return refreshUsageLimits(
              environmentId,
              () => refreshProviders({ environmentId, input: { limitsOnly: true } }),
              automatic,
            );
          }
        }),
      ),
    ).then((result) => {
      setNow(Date.now());
      if (!AsyncResult.isSuccess(result)) throw Cause.squash(result.cause);
    });
  const connectedEnvironments = environmentIdsKey(
    [...presentations]
      .filter(
        ([environmentId, presentation]) =>
          presentation.connection.phase === "connected" &&
          presentation.serverConfig !== null &&
          (selectedEnvironmentIds === null || selectedEnvironmentIds.has(environmentId)),
      )
      .map(([environmentId]) => environmentId),
  );
  const autoRefresh = useEffectEvent(() => {
    void refresh(true);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes provider limits from the server when the connected environment set changes
  useEffect(() => {
    if (active && connectedEnvironments) autoRefresh();
  }, [active, connectedEnvironments]);
  return { now, refresh, markNow: () => setNow(Date.now()) };
}
