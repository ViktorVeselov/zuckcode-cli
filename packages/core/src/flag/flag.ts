import { Config } from "effect"

export function truthy(key: string) {
  const value = process.env[key]?.toLowerCase()
  return value === "true" || value === "1"
}

const copy = process.env["ZUCKCLI_EXPERIMENTAL_DISABLE_COPY_ON_SELECT"]
const fff = process.env["ZUCKCLI_DISABLE_FFF"]

function enabledByExperimental(key: string) {
  return process.env[key] === undefined ? truthy("ZUCKCLI_EXPERIMENTAL") : truthy(key)
}

export const Flag = {
  OTEL_EXPORTER_OTLP_ENDPOINT: process.env["OTEL_EXPORTER_OTLP_ENDPOINT"],
  OTEL_EXPORTER_OTLP_HEADERS: process.env["OTEL_EXPORTER_OTLP_HEADERS"],

  ZUCKCLI_AUTO_HEAP_SNAPSHOT: truthy("ZUCKCLI_AUTO_HEAP_SNAPSHOT"),
  ZUCKCLI_GIT_BASH_PATH: process.env["ZUCKCLI_GIT_BASH_PATH"],
  ZUCKCLI_CONFIG: process.env["ZUCKCLI_CONFIG"],
  ZUCKCLI_CONFIG_CONTENT: process.env["ZUCKCLI_CONFIG_CONTENT"],
  ZUCKCLI_DISABLE_AUTOUPDATE: truthy("ZUCKCLI_DISABLE_AUTOUPDATE"),
  ZUCKCLI_ALWAYS_NOTIFY_UPDATE: truthy("ZUCKCLI_ALWAYS_NOTIFY_UPDATE"),
  ZUCKCLI_DISABLE_PRUNE: truthy("ZUCKCLI_DISABLE_PRUNE"),
  ZUCKCLI_DISABLE_TERMINAL_TITLE: truthy("ZUCKCLI_DISABLE_TERMINAL_TITLE"),
  ZUCKCLI_SHOW_TTFD: truthy("ZUCKCLI_SHOW_TTFD"),
  ZUCKCLI_DISABLE_AUTOCOMPACT: truthy("ZUCKCLI_DISABLE_AUTOCOMPACT"),
  ZUCKCLI_DISABLE_MODELS_FETCH: truthy("ZUCKCLI_DISABLE_MODELS_FETCH"),
  ZUCKCLI_DISABLE_MOUSE: truthy("ZUCKCLI_DISABLE_MOUSE"),
  ZUCKCLI_FAKE_VCS: process.env["ZUCKCLI_FAKE_VCS"],
  ZUCKCLI_SERVER_PASSWORD: process.env["ZUCKCLI_SERVER_PASSWORD"],
  ZUCKCLI_SERVER_USERNAME: process.env["ZUCKCLI_SERVER_USERNAME"],
  ZUCKCLI_DISABLE_FFF: fff === undefined ? process.platform === "win32" : truthy("ZUCKCLI_DISABLE_FFF"),

  // Experimental
  ZUCKCLI_EXPERIMENTAL_FILEWATCHER: Config.boolean("ZUCKCLI_EXPERIMENTAL_FILEWATCHER").pipe(
    Config.withDefault(false),
  ),
  ZUCKCLI_EXPERIMENTAL_DISABLE_FILEWATCHER: Config.boolean("ZUCKCLI_EXPERIMENTAL_DISABLE_FILEWATCHER").pipe(
    Config.withDefault(false),
  ),
  ZUCKCLI_EXPERIMENTAL_DISABLE_COPY_ON_SELECT:
    copy === undefined ? process.platform === "win32" : truthy("ZUCKCLI_EXPERIMENTAL_DISABLE_COPY_ON_SELECT"),
  ZUCKCLI_MODELS_URL: process.env["ZUCKCLI_MODELS_URL"],
  ZUCKCLI_MODELS_PATH: process.env["ZUCKCLI_MODELS_PATH"],
  ZUCKCLI_DB: process.env["ZUCKCLI_DB"],

  ZUCKCLI_WORKSPACE_ID: process.env["ZUCKCLI_WORKSPACE_ID"],
  ZUCKCLI_EXPERIMENTAL_WORKSPACES: enabledByExperimental("ZUCKCLI_EXPERIMENTAL_WORKSPACES"),

  // Evaluated at access time (not module load) because tests, the CLI, and
  // external tooling set these env vars at runtime.
  get ZUCKCLI_DISABLE_PROJECT_CONFIG() {
    return truthy("ZUCKCLI_DISABLE_PROJECT_CONFIG")
  },
  get ZUCKCLI_EXPERIMENTAL_REFERENCES() {
    return enabledByExperimental("ZUCKCLI_EXPERIMENTAL_REFERENCES")
  },
  get ZUCKCLI_TUI_CONFIG() {
    return process.env["ZUCKCLI_TUI_CONFIG"]
  },
  get ZUCKCLI_CONFIG_DIR() {
    return process.env["ZUCKCLI_CONFIG_DIR"]
  },
  get ZUCKCLI_PURE() {
    return truthy("ZUCKCLI_PURE")
  },
  get ZUCKCLI_PERMISSION() {
    return process.env["ZUCKCLI_PERMISSION"]
  },
  get ZUCKCLI_PLUGIN_META_FILE() {
    return process.env["ZUCKCLI_PLUGIN_META_FILE"]
  },
  get ZUCKCLI_CLIENT() {
    return process.env["ZUCKCLI_CLIENT"] ?? "cli"
  },
}
