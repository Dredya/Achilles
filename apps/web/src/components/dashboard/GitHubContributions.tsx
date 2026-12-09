import { SourceControlProviderKind } from "@t3tools/contracts";
import { activityWeeks, activityWindow } from "@t3tools/shared/activityHeatmap";
import { formatCount, formatDayShort } from "@t3tools/shared/usageFormat";
import { Link } from "@tanstack/react-router";
import { ArrowUpRightIcon } from "lucide-react";
import { T, useGT, useLocale } from "gt-react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readPrimaryEnvironmentId, usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { sourceControlEnvironment } from "../../state/sourceControl";
import { ActivityHeatmap } from "../usage/UsageActivity";

const GITHUB = { provider: SourceControlProviderKind.make("github"), host: "github.com" };

export function refreshGitHubContributions(): void {
  const environmentId = readPrimaryEnvironmentId();
  if (environmentId === null) return;
  appAtomRegistry.refresh(sourceControlEnvironment.contributions({ environmentId, input: GITHUB }));
}

/** The contribution graph of the GitHub account the primary environment is signed in as. */
export function GitHubContributions() {
  const gt = useGT();
  const locale = useLocale();
  const environmentId = usePrimaryEnvironmentId();
  const window = activityWindow(new Date(`${useNowMinute()}Z`));
  const query = useEnvironmentQuery(
    environmentId === null
      ? null
      : sourceControlEnvironment.contributions({ environmentId, input: GITHUB }),
  );
  const calendar = query.data;

  if (query.error !== null && calendar === null) {
    return (
      <p className="text-xs text-muted-foreground">
        <T>Your GitHub contributions could not load.</T>
      </p>
    );
  }
  if (query.isSuccess && calendar === null) {
    return (
      <p className="text-xs text-muted-foreground">
        <T>
          <Link to="/settings/source-control" className="text-foreground hover:underline">
            Sign in to GitHub
          </Link>{" "}
          to see your contributions here.
        </T>
      </p>
    );
  }

  const counts = new Map<string, number>(calendar?.days.map(({ day, count }) => [day, count]));
  let peak = 0;
  for (const count of counts.values()) peak = Math.max(peak, count);
  const describeDay = (day: string) => {
    const count = counts.get(day) ?? 0;
    const date = formatDayShort(day, locale);
    return count === 0
      ? gt("No contributions on {date}", { date })
      : gt(
          "{count, plural, one {{formatted} contribution} other {{formatted} contributions}} on {date}",
          { count, formatted: formatCount(count, locale), date },
        );
  };
  const total = calendar?.total ?? 0;

  return (
    <ActivityHeatmap
      title={gt(
        "{count, plural, one {{formatted} contribution} other {{formatted} contributions}} on GitHub in the last year",
        { count: total, formatted: formatCount(total, locale) },
      )}
      action={
        calendar === null ? null : (
          <a
            href={`https://github.com/${encodeURIComponent(calendar.account)}`}
            target="_blank"
            rel="noreferrer noopener"
            className="inline-flex items-center gap-0.5 rounded-sm text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-inset focus-visible:outline-none"
          >
            {calendar.account}
            <ArrowUpRightIcon className="size-3" aria-hidden />
          </a>
        )
      }
      label={gt("Your GitHub contributions")}
      weeks={activityWeeks(window)}
      count={(day) => counts.get(day) ?? 0}
      peak={peak}
      describeDay={describeDay}
      loading={calendar === null}
    />
  );
}
