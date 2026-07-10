// @ts-nocheck

import { ZuckCLI } from "@zuckcli/core"
import { ReadTool } from "@zuckcli/core/tools"

const zuckcli = ZuckCLI.make({})

zuckcli.tool.add(ReadTool)

zuckcli.tool.add({
  name: "bash",
  schema: {
    type: "object",
    properties: {
      command: {
        type: "string",
        description: "The command to run.",
      },
    },
    required: ["command"],
  },
  execute(input, ctx) {},
})

zuckcli.auth.add({
  provider: "openai",
  type: "api",
  value: process.env.OPENAI_API_KEY,
})

zuckcli.agent.add({
  name: "build",
  permissions: [],
  model: {
    id: "gpt-5-5",
    provider: "openai",
    variant: "xhigh",
  },
})

const sessionID = await zuckcli.session.create({
  agent: "build",
})

zuckcli.subscribe((event) => {
  console.log(event)
})

await zuckcli.session.prompt({
  sessionID,
  text: "hey what is up",
})

await zuckcli.session.prompt({
  sessionID,
  text: "what is up with this",
  files: [
    {
      mime: "image/png",
      uri: "data:image/png;base64,xxxx",
    },
  ],
})

await zuckcli.session.wait()

console.log(await zuckcli.session.messages(sessionID))
