import { createFileRoute } from "@tanstack/react-router";

import { QuickTaskBox } from "../components/desktop/QuickTaskBox";

export const Route = createFileRoute("/quick-task")({
  component: QuickTaskBox,
});
