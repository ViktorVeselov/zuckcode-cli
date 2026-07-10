declare global {
  const ZUCKCLI_VERSION: string
  const ZUCKCLI_CHANNEL: string
}

export const InstallationVersion = typeof ZUCKCLI_VERSION === "string" ? ZUCKCLI_VERSION : "local"
export const InstallationChannel = typeof ZUCKCLI_CHANNEL === "string" ? ZUCKCLI_CHANNEL : "local"
export const InstallationLocal = InstallationChannel === "local"
