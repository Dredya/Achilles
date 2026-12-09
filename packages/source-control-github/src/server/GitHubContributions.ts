import {
  SourceControlContributionsError,
  UsageDay,
  type SourceControlContributions,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { GraphQLClient } from "effect/graphql";

import { definition } from "../shared/definition.ts";

import { ContributionsGraphQLGroup } from "./contributions.graphql.ts";
import * as GitHubGraphQlClient from "./gitHubGraphQlClient.ts";

const group = ContributionsGraphQLGroup.middleware(GitHubGraphQlClient.GitHubGraphQlAuth);
const isUsageDay = Schema.is(UsageDay);
// No credential for the host reads as signed out rather than as a failure.
const SIGNED_OUT = new Set([
  "GitHubCliMissingError",
  "GitHubNotSignedInError",
  "GitHubHostDisabledError",
]);

export const make = Effect.gen(function* () {
  const client = yield* GraphQLClient.make(group).pipe(Effect.provide(GitHubGraphQlClient.layer));
  return Effect.fn("GitHubContributions.read")(function* (host: string) {
    return yield* client.ViewerContributions({}).pipe(
      GitHubGraphQlClient.call({ host, operation: "readContributions", allowReserve: false }),
      Effect.map(({ viewer }): SourceControlContributions => {
        const calendar = viewer.contributionsCollection.contributionCalendar;
        return {
          account: viewer.login,
          total: calendar.totalContributions,
          days: calendar.weeks.flatMap((week) =>
            week.contributionDays.flatMap(({ date, contributionCount }) =>
              isUsageDay(date) && contributionCount > 0
                ? [{ day: date, count: contributionCount }]
                : [],
            ),
          ),
        };
      }),
      Effect.catch((error) =>
        SIGNED_OUT.has(error._tag)
          ? Effect.succeed(null)
          : Effect.fail(
              new SourceControlContributionsError({
                provider: definition.kind,
                host,
                detail: error.message,
                cause: error,
              }),
            ),
      ),
    );
  });
});
