import { Context } from "effect"
import type { InstanceContext } from "@/project/instance-context"
import type { WorkspaceV2 } from "@zuckcli/core/workspace"

export const InstanceRef = Context.Reference<InstanceContext | undefined>("~zuckcli/InstanceRef", {
  defaultValue: () => undefined,
})

export const WorkspaceRef = Context.Reference<WorkspaceV2.ID | undefined>("~zuckcli/WorkspaceRef", {
  defaultValue: () => undefined,
})
