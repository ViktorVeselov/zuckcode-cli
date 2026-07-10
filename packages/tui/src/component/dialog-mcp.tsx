import { createMemo, createSignal } from "solid-js"
import { useLocal } from "../context/local"
import { useSync } from "../context/sync"
import { map, pipe, entries, sortBy } from "remeda"
import { DialogSelect, type DialogSelectRef, type DialogSelectOption } from "../ui/dialog-select"
import { useTheme } from "../context/theme"
import { TextAttributes } from "@opentui/core"
import { useSDK } from "../context/sdk"
import { useDialog } from "../ui/dialog"
import { DialogPrompt } from "../ui/dialog-prompt"
import { useProject } from "../context/project"
import { useToast } from "../ui/toast"

function Status(props: { enabled: boolean; loading: boolean }) {
  const { theme } = useTheme()
  if (props.loading) {
    return <span style={{ fg: theme.textMuted }}>⋯ Loading</span>
  }
  if (props.enabled) {
    return <span style={{ fg: theme.success, attributes: TextAttributes.BOLD }}>✓ Enabled</span>
  }
  return <span style={{ fg: theme.textMuted }}>○ Disabled</span>
}

export function DialogMcp() {
  const local = useLocal()
  const sync = useSync()
  const sdk = useSDK()
  const dialog = useDialog()
  const project = useProject()
  const toast = useToast()
  const [, setRef] = createSignal<DialogSelectRef<unknown>>()
  const [loading, setLoading] = createSignal<string | null>(null)

  const handleConnectNewMcp = async (dialogContext: any) => {
    const name = await DialogPrompt.show(dialogContext, "MCP Server Name", {
      placeholder: "e.g., my-server",
    })
    if (!name) {
      dialogContext.replace(() => <DialogMcp />)
      return
    }

    const type = await new Promise<"local" | "remote" | null>((resolve) => {
      dialogContext.replace(
        () => (
          <DialogSelect
            title="Select MCP Server Type"
            options={[
              { title: "Local", value: "local", description: "Run a local command" },
              { title: "Remote", value: "remote", description: "Connect to a remote URL" },
            ]}
            onSelect={(option) => resolve(option.value as "local" | "remote")}
          />
        ),
        () => resolve(null),
      )
    })

    if (!type) {
      dialogContext.replace(() => <DialogMcp />)
      return
    }

    let config: any
    if (type === "local") {
      const command = await DialogPrompt.show(dialogContext, "Enter command to run", {
        placeholder: "e.g., node /path/to/server.js",
      })
      if (!command) {
        dialogContext.replace(() => <DialogMcp />)
        return
      }
      config = {
        type: "local" as const,
        command: command.trim().split(" "),
      }
    } else {
      const url = await DialogPrompt.show(dialogContext, "Enter MCP server URL", {
        placeholder: "e.g., https://example.com/mcp",
      })
      if (!url) {
        dialogContext.replace(() => <DialogMcp />)
        return
      }
      config = {
        type: "remote" as const,
        url: url.trim(),
      }
    }

    setLoading(name)
    try {
      const workspace = project.workspace.current()
      await sdk.client.mcp.add({ workspace, name, config })
      // Refresh MCP status from server
      const status = await sdk.client.mcp.status({ workspace })
      if (status.data) {
        sync.set("mcp", status.data)
      }
      toast.show({
        variant: "success",
        message: `MCP server "${name}" connected successfully`,
      })
    } catch (error) {
      console.error("Failed to connect MCP:", error)
      toast.show({
        variant: "error",
        message: `Failed to connect MCP: ${error instanceof Error ? error.message : String(error)}`,
      })
    } finally {
      setLoading(null)
      dialogContext.replace(() => <DialogMcp />)
    }
  }

  const options = createMemo(() => {
    // Track sync data and loading state to trigger re-render when they change
    const mcpData = sync.data.mcp
    const loadingMcp = loading()

    const list = pipe(
      mcpData ?? {},
      entries(),
      sortBy(([name]) => name),
      map(([name, status]) => ({
        value: name,
        title: name,
        description: status.status === "failed" ? "failed" : status.status,
        footer: <Status enabled={local.mcp.isEnabled(name)} loading={loadingMcp === name} />,
        category: undefined,
      })),
    )

    return [
      ...list,
      {
        value: "__connect_new_mcp__",
        title: "Connect new MCP...",
        description: "Add a new local or remote MCP server",
        footer: undefined,
        category: undefined,
        onSelect: handleConnectNewMcp,
      },
    ]
  })

  const actions = createMemo(() => [
    {
      command: "dialog.mcp.toggle",
      title: "toggle",
      onTrigger: async (option: DialogSelectOption<string>) => {
        // Prevent toggling while an operation is already in progress
        if (loading() !== null) return
        if (option.value === "__connect_new_mcp__") return

        setLoading(option.value)
        try {
          await local.mcp.toggle(option.value)
          // Refresh MCP status from server
          const status = await sdk.client.mcp.status()
          if (status.data) {
            sync.set("mcp", status.data)
          } else {
            console.error("Failed to refresh MCP status: no data returned")
          }
        } catch (error) {
          console.error("Failed to toggle MCP:", error)
        } finally {
          setLoading(null)
        }
      },
    },
  ])

  return (
    <DialogSelect
      ref={setRef}
      title="MCPs"
      options={options()}
      actions={actions()}
      onSelect={(_option) => {
        // Don't close on select, only on escape
      }}
    />
  )
}
