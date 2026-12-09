import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  activityLevel,
  activityStats,
  activityWeeks,
  activityWindow,
  mergeActivityDays,
} from "@t3tools/shared/activityHeatmap";
import { formatCount, formatDayShort } from "@t3tools/shared/usageFormat";
import { Link } from "@tanstack/react-router";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { useRef, useState, type PointerEvent, type ReactNode } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useStableCallback } from "../../hooks/useStableCallback";
import { cn } from "../../lib/utils";
import { useActivity } from "../../state/activity";
import { useProjects, useVisibleThreadShells } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatElapsedDurationLabel } from "../../timestampFormat";
import {
  resolveSidebarThreadStatus,
  resolveThreadStatusPill,
  resolveWorkingStartedAt,
} from "../Sidebar.logic";
import { Skeleton } from "../ui/skeleton";

const LEVEL_CLASS = [
  "bg-foreground/[0.07]",
  "bg-success/30",
  "bg-success/55",
  "bg-success/80",
  "bg-success",
] as const;

const LIVE_STATUSES = new Set(["approval", "input", "preparing", "working", "waiting"]);

export function UsageActivity({
  selectedEnvironmentIds,
}: {
  readonly selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
}) {
  return (
    <div className="flex flex-col gap-8">
      <ActivityOverview selectedEnvironmentIds={selectedEnvironmentIds} />
      <WorkingSessions selectedEnvironmentIds={selectedEnvironmentIds} />
    </div>
  );
}

/** The heatmap of days the user wrote to agents, with its streaks. */
export function ActivityOverview({
  selectedEnvironmentIds,
}: {
  readonly selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
}) {
  // The window changes only at local midnight, and the query is keyed on it, not on the minute.
  const window = activityWindow(new Date(`${useNowMinute()}Z`));
  const environments = useActivity(window).filter(
    (environment) =>
      selectedEnvironmentIds === null || selectedEnvironmentIds.has(environment.environmentId),
  );
  const days = mergeActivityDays(environments.map((environment) => environment.days ?? []));
  const stats = activityStats(days, window);
  const loading = environments.some(
    (environment) => environment.days === null && environment.isPending,
  );
  const failed = environments.filter((environment) => environment.failed);
  const gt = useGT();
  const locale = useLocale();
  const describeDay = (day: string) => {
    const totals = days.get(day);
    const date = formatDayShort(day, locale);
    if (totals === undefined || totals.messages === 0) {
      return gt("No activity on {date}", { date });
    }
    return gt(
      "{count, plural, one {{formatted} message} other {{formatted} messages}} in {threads, plural, one {# thread} other {# threads}} on {date}",
      {
        count: totals.messages,
        formatted: formatCount(totals.messages, locale),
        threads: totals.threads,
        date,
      },
    );
  };

  return (
    <div className="flex flex-col gap-8">
      <ActivityHeatmap
        title={gt(
          "{count, plural, one {{formatted} message} other {{formatted} messages}} in the last year",
          { count: stats.messages, formatted: formatCount(stats.messages, locale) },
        )}
        label={gt("Days you used Achilles")}
        weeks={activityWeeks(window)}
        count={(day) => days.get(day)?.messages ?? 0}
        peak={stats.peak}
        describeDay={describeDay}
        loading={loading}
      />
      {failed.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>
            Some environments could not report activity. Update them to the latest Achilles to
            include them.
          </T>
        </p>
      ) : null}
      <ActivityStats stats={stats} loading={loading} />
    </div>
  );
}

/** A year of days as a contribution graph, shaded by each day's count against the busiest. */
export function ActivityHeatmap({
  title,
  action,
  label,
  weeks,
  count,
  peak,
  describeDay,
  loading,
}: {
  readonly title: ReactNode;
  readonly action?: ReactNode;
  readonly label: string;
  readonly weeks: ReadonlyArray<ReadonlyArray<string | null>>;
  readonly count: (day: string) => number;
  readonly peak: number;
  readonly describeDay: (day: string) => string;
  readonly loading: boolean;
}) {
  const locale = useLocale();
  const [hovered, setHovered] = useState<{
    readonly day: string;
    readonly left: number;
    readonly top: number;
    readonly align: "start" | "center" | "end";
  } | null>(null);
  // On narrow screens the grid scrolls; open it on the latest weeks, as a contribution graph does.
  const scrolledRef = useRef(false);
  const scrollToLatest = useStableCallback((node: HTMLDivElement | null) => {
    if (node === null || scrolledRef.current) return;
    scrolledRef.current = true;
    node.scrollLeft = node.scrollWidth;
  });
  const monthFormat = new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" });
  const weekdayFormat = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" });
  // 2023-01-01 was a Sunday, so offsets 1, 3 and 5 name Monday, Wednesday and Friday.
  const weekdayLabel = (offset: number) => weekdayFormat.format(Date.UTC(2023, 0, 1 + offset));
  // Every week starts on a real day; only the current week ends early.
  const monthLabels = weeks.map((week, index) => {
    const first = week[0] ?? "";
    const previous = index === 0 ? null : weeks[index - 1]?.[0];
    const hidden =
      previous?.slice(5, 7) === first.slice(5, 7) ||
      // The first column is often a partial month; GitHub skips its label too.
      (index === 0 && Number(first.slice(8, 10)) > 7) ||
      // A label in the last column would spill past the grid's edge.
      index === weeks.length - 1;
    return {
      week: first,
      label: hidden ? null : monthFormat.format(Date.parse(`${first}T00:00:00Z`)),
    };
  });
  const showTip = (event: PointerEvent<HTMLDivElement>) => {
    const cell = (event.target as HTMLElement).closest<HTMLElement>("[data-day]");
    const day = cell?.dataset.day;
    if (!cell || day === undefined) {
      setHovered(null);
      return;
    }
    const box = event.currentTarget.getBoundingClientRect();
    const rect = cell.getBoundingClientRect();
    const left = rect.left - box.left + rect.width / 2;
    // The scroll container clips overflow, so tips near an edge grow inward.
    const edge = 160;
    setHovered({
      day,
      left,
      top: rect.top - box.top,
      align: left < edge ? "start" : left > box.width - edge ? "end" : "center",
    });
  };

  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-medium text-foreground">
          {loading ? <Skeleton className="h-5 w-56" /> : title}
        </h2>
        {action}
      </div>
      <div ref={scrollToLatest} className="overflow-x-auto rounded-lg border p-3">
        <div
          className="relative grid min-w-[42rem] grid-cols-[auto_minmax(0,1fr)] gap-x-2"
          onPointerOver={showTip}
          onPointerLeave={() => setHovered(null)}
        >
          <div />
          <div
            className="grid gap-0.75 pb-1 text-3xs text-muted-foreground"
            style={{ gridTemplateColumns: `repeat(${weeks.length}, minmax(0, 1fr))` }}
            aria-hidden
          >
            {monthLabels.map(({ week, label }) => (
              <span key={week} className="overflow-visible whitespace-nowrap">
                {label}
              </span>
            ))}
          </div>
          <div className="grid grid-rows-7 gap-0.75 text-3xs text-muted-foreground" aria-hidden>
            {[0, 1, 2, 3, 4, 5, 6].map((offset) => (
              <span key={offset} className="flex items-center leading-none">
                {offset % 2 === 1 ? weekdayLabel(offset) : null}
              </span>
            ))}
          </div>
          <div
            role="grid"
            aria-label={label}
            aria-busy={loading}
            className={cn(
              "grid grid-flow-col grid-rows-7 gap-0.75 transition-opacity",
              loading && "opacity-40",
            )}
            style={{ gridTemplateColumns: `repeat(${weeks.length}, minmax(0, 1fr))` }}
          >
            {/* Only the last week has empty days, so the grid simply ends early. */}
            {weeks.flatMap((week) =>
              week.map((day) =>
                day === null ? null : (
                  <span
                    key={day}
                    role="gridcell"
                    data-day={day}
                    aria-label={describeDay(day)}
                    className={cn(
                      "aspect-square rounded-xs",
                      LEVEL_CLASS[activityLevel(count(day), peak)],
                      hovered?.day === day && "ring-1 ring-foreground/60 ring-inset",
                    )}
                  />
                ),
              ),
            )}
          </div>
          {hovered === null ? null : (
            <span
              role="tooltip"
              className={cn(
                "pointer-events-none absolute z-10 -translate-y-[calc(100%+6px)] rounded-md bg-popover px-2 py-1 text-xs whitespace-nowrap text-popover-foreground shadow-md ring-1 ring-border",
                hovered.align === "center" && "-translate-x-1/2",
                hovered.align === "start" && "-translate-x-2",
                hovered.align === "end" && "-translate-x-[calc(100%-0.5rem)]",
              )}
              style={{ left: hovered.left, top: hovered.top }}
            >
              {describeDay(hovered.day)}
            </span>
          )}
        </div>
        <div className="mt-2 flex min-w-[42rem] items-center justify-end gap-1 text-3xs text-muted-foreground">
          <span className="me-1">
            <T>Less</T>
          </span>
          {LEVEL_CLASS.map((levelClass) => (
            <span key={levelClass} className={cn("size-2.5 rounded-xs", levelClass)} />
          ))}
          <span className="ms-1">
            <T>More</T>
          </span>
        </div>
      </div>
    </section>
  );
}

function ActivityStats({
  stats,
  loading,
}: {
  readonly stats: ReturnType<typeof activityStats>;
  readonly loading: boolean;
}) {
  const gt = useGT();
  const locale = useLocale();
  const dayCount = (count: number) =>
    gt("{count, plural, one {{formatted} day} other {{formatted} days}}", {
      count,
      formatted: formatCount(count, locale),
    });
  const items = [
    { label: gt("Active days"), value: dayCount(stats.activeDays) },
    { label: gt("Current streak"), value: dayCount(stats.currentStreak) },
    { label: gt("Longest streak"), value: dayCount(stats.longestStreak) },
    {
      label: gt("Busiest day"),
      value:
        stats.busiestDay === null
          ? gt("None")
          : gt("{date} · {count, plural, one {{formatted} message} other {{formatted} messages}}", {
              date: formatDayShort(stats.busiestDay.day, locale),
              count: stats.busiestDay.messages,
              formatted: formatCount(stats.busiestDay.messages, locale),
            }),
    },
  ];
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
      {items.map((item) => (
        <div key={item.label} className="flex min-w-0 flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">{item.label}</dt>
          <dd
            className={cn(
              "truncate text-base font-medium text-foreground tabular-nums transition-opacity",
              loading && "opacity-40",
            )}
          >
            {item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function WorkingSessions({
  selectedEnvironmentIds,
}: {
  readonly selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const nowMs = Date.parse(`${useNowMinute()}Z`);
  const projects = useProjects();
  const projectNames = new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project.title]),
  );
  const working = useVisibleThreadShells()
    .filter(
      (thread) =>
        (selectedEnvironmentIds === null || selectedEnvironmentIds.has(thread.environmentId)) &&
        LIVE_STATUSES.has(resolveSidebarThreadStatus(thread)),
    )
    .map((thread) => ({ thread, startedAt: resolveWorkingStartedAt(thread) }))
    .toSorted((a, b) => (a.startedAt ?? "").localeCompare(b.startedAt ?? ""));

  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-medium text-foreground">
        {gt("Working now")}
        {working.length > 0 ? (
          <span className="ms-2 text-muted-foreground tabular-nums">{working.length}</span>
        ) : null}
      </h2>
      {working.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <T>No agents are working right now.</T>
        </p>
      ) : (
        <ul className="flex flex-col divide-y rounded-lg border">
          {working.map(({ thread, startedAt }) => {
            const pill = resolveThreadStatusPill({ thread });
            const project = projectNames.get(`${thread.environmentId}:${thread.projectId}`);
            return (
              <li key={`${thread.environmentId}:${thread.id}`}>
                <Link
                  to="/$environmentId/$threadId"
                  params={buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id))}
                  className="flex min-w-0 items-center gap-3 px-3 py-2 text-sm hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-inset focus-visible:outline-none"
                >
                  <span
                    className={cn("size-1.5 shrink-0 rounded-full", pill?.dotClass ?? "bg-muted")}
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1 truncate text-foreground">{thread.title}</span>
                  {project === undefined ? null : (
                    <span className="hidden max-w-48 truncate text-xs text-muted-foreground sm:inline">
                      {project}
                    </span>
                  )}
                  <span className={cn("shrink-0 text-xs", pill?.colorClass)}>
                    {pill ? m(pill.label) : null}
                  </span>
                  {startedAt === null ? null : (
                    <span className="w-16 shrink-0 text-end text-xs text-muted-foreground tabular-nums">
                      {formatElapsedDurationLabel(startedAt, nowMs, m)}
                    </span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
