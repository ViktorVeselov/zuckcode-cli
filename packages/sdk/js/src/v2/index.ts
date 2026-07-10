export * from "./client.js";
export * from "./server.js";

import { createZuckcliClient } from "./client.js";
import { createZuckcliServer } from "./server.js";
import type { ServerOptions } from "./server.js";

export * as data from "./data.js";

export async function createZuckcli(options?: ServerOptions) {
  const server = await createZuckcliServer({
    ...options,
  });

  const client = createZuckcliClient({
    baseUrl: server.url,
  });

  return {
    client,
    server,
  };
}
