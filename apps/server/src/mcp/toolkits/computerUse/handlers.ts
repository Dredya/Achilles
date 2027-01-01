import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ComputerUse from "../../../computerUse/ComputerUse.ts";
import { requestsDesktop } from "../../../computerUse/desktopRequest.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { assertFullAccess, readCaller, unavailable } from "../../threadAccess.ts";
import { ComputerUseToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(ComputerUseToolkit, {
  computer_use: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const context = yield* readCaller();
      yield* assertFullAccess(
        context,
        "Live desktop requires a full-access thread outside plan mode.",
      );
      const { scope, caller, threads } = context;
      if (
        !scope.thread ||
        scope.thread.subagent ||
        !caller?.activeRunId ||
        caller.latestRunStopRequested ||
        caller.linkOrigin ||
        caller.delegatedFrom ||
        caller.workflowRun ||
        (scope.runtimeModeCeiling && scope.runtimeModeCeiling !== "full-access")
      ) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Live desktop requires an active local top-level turn.",
        });
      }
      const desktop = yield* ComputerUse.ComputerUse;
      const requested =
        input.action !== "stop" &&
        requestsDesktop(
          (yield* threads
            .getThreadRecords(caller.id, ["messages"], {
              messageRoles: ["user"],
              messageRunIds: [caller.activeRunId],
            })
            .pipe(Effect.mapError(unavailable))).messages,
        );
      return yield* desktop
        .execute(
          {
            threadId: caller.id,
            runId: caller.activeRunId,
            providerSessionId: scope.thread.providerSessionId,
            provider: `${caller.providerInstanceId} · ${caller.modelSelection.model}`,
          },
          input,
          requested,
        )
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
          ),
        );
    }),
  ),
});
