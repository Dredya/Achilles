import { activityWindow } from "@t3tools/shared/activityHeatmap";
import { Link } from "@tanstack/react-router";
import { ChevronRightIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { isElectron } from "../../env";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { refreshActivity } from "../../state/activity";
import { Button } from "../ui/button";
import { RefreshIcon } from "../ui/refresh-icon";
import { SidebarInset } from "../ui/sidebar";
import { ActivityOverview, WorkingSessions } from "../usage/UsageActivity";
import { UsageLimitsSection } from "../usage/UsageLimits";
import { readUsagePagePreferences } from "../usage/usagePagePreferences";
import { useUsageLimitsRefresh } from "../usage/useUsageLimitsRefresh";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { GitHubContributions, refreshGitHubContributions } from "./GitHubContributions";

export function DashboardPage() {
  const gt = useGT();
  // Providers hidden on the Usage page stay hidden here.
  const [hiddenProviders] = useState(
    () => new Set(readUsagePagePreferences().hiddenProviders ?? []),
  );
  const limits = useUsageLimitsRefresh(null, true);
  const [refreshing, setRefreshing] = useState(false);
  const refresh = () => {
    if (refreshing) return;
    refreshActivity(activityWindow());
    refreshGitHubContributions();
    setRefreshing(true);
    void limits.refresh().finally(() => setRefreshing(false));
  };

  return (
    <SidebarInset
      {...workspaceAreaProps("dashboard", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="relative bg-background">
          <WorkspaceBreadcrumb ariaLabel={gt("Dashboard breadcrumb")}>
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T>Dashboard</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          <div className="min-w-0 flex-1" />
          <div
            className="flex items-center gap-1 [-webkit-app-region:no-drag]"
            data-workspace-titlebar-controls
          >
            <Button
              onClick={refresh}
              aria-label={gt("Refresh dashboard")}
              aria-busy={refreshing}
              disabled={refreshing}
              size="icon-sm"
              variant="ghost"
            >
              <RefreshIcon size="sm" refreshing={refreshing} />
            </Button>
          </div>
        </WorkspacePageHeader>
        <div className="topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
          <WorkspacePageContainer width="wide" className="gap-10 pb-12">
            <ActivityOverview selectedEnvironmentIds={null} />
            <section className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-medium text-foreground">
                  <T>Usage limits</T>
                </h2>
                <Link
                  to="/usage"
                  className="inline-flex items-center gap-0.5 rounded-sm text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-inset focus-visible:outline-none"
                >
                  <T>Cost and tokens</T>
                  <ChevronRightIcon className="size-3" aria-hidden />
                </Link>
              </div>
              <UsageLimitsSection
                selectedEnvironmentIds={null}
                hiddenProviders={hiddenProviders}
                now={limits.now}
              />
            </section>
            <WorkingSessions selectedEnvironmentIds={null} />
            <GitHubContributions />
          </WorkspacePageContainer>
        </div>
      </div>
    </SidebarInset>
  );
}
