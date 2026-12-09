import { describe, expect, it } from "@effect/vitest";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as GitHubAppSignIn from "./GitHubAppSignIn.ts";
import * as GitHubContributions from "./GitHubContributions.ts";
import * as GitHubCredentials from "./GitHubCredentials.ts";
import * as GitHubQuota from "./GitHubQuota.ts";
import * as GitHubRest from "./GitHubRest.ts";

function read(options: { readonly signedIn: boolean; readonly body: unknown }) {
  const http = HttpClient.make((request) =>
    Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(JSON.stringify(options.body), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    ),
  );
  const transport = GitHubRest.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        GitHubQuota.layer,
        SourceControlRateLimit.layer,
        Layer.mock(GitHubCredentials.GitHubCredentials)({
          saved: () => Effect.succeedNone,
          get: (host) =>
            options.signedIn
              ? Effect.succeed({
                  host,
                  token: Redacted.make("test-token"),
                  source: "gh" as const,
                  fingerprint: "test",
                })
              : Effect.fail(new GitHubCredentials.GitHubNotSignedInError({ host })),
        }),
        Layer.mock(GitHubAppSignIn.GitHubAppSignIn)({
          enabled: false,
          token: () => Effect.succeedNone,
          invalidate: () => Effect.void,
        }),
        Layer.succeed(HttpClient.HttpClient, http),
      ),
    ),
  );
  return GitHubContributions.make.pipe(
    Effect.flatMap((contributions) => contributions("github.com")),
    Effect.provide(transport),
  );
}

const CALENDAR = {
  data: {
    viewer: {
      login: "octocat",
      contributionsCollection: {
        contributionCalendar: {
          totalContributions: 7,
          weeks: [
            {
              contributionDays: [
                { date: "2026-12-06", contributionCount: 0 },
                { date: "2026-12-07", contributionCount: 5 },
                { date: "2026-12-08", contributionCount: 2 },
              ],
            },
          ],
        },
      },
    },
  },
};

describe("GitHubContributions", () => {
  it.effect("keeps the days with contributions", () =>
    Effect.gen(function* () {
      expect(yield* read({ signedIn: true, body: CALENDAR })).toEqual({
        account: "octocat",
        total: 7,
        days: [
          { day: "2026-12-07", count: 5 },
          { day: "2026-12-08", count: 2 },
        ],
      });
    }),
  );

  it.effect("reads as signed out when the host has no credential", () =>
    Effect.gen(function* () {
      expect(yield* read({ signedIn: false, body: CALENDAR })).toBeNull();
    }),
  );

  it.effect("fails when GitHub refuses the read", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        read({
          signedIn: true,
          body: { data: null, errors: [{ type: "FORBIDDEN", message: "Resource not accessible" }] },
        }),
      );
      expect(error._tag).toBe("SourceControlContributionsError");
    }),
  );
});
