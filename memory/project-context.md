# ZuckCLI Project Context

## Project Goals & Philosophy
**Last Updated:** 2026-07-10
**Status:** Active

ZuckCLI is an AI coding agent built for the terminal, designed with a focus on local execution, high compatibility with local models, and native Model Context Protocol (MCP) integrations.

---

## Core Architecture Decisions

### 1. Local-First Model Focus
* **Primary Target:** Local Language Models (LLMs) and Small Language Models (SLMs).
* **Local Model Runner:** Deep integration with **Ollama** for running and managing model lifecycles (starting, stopping, and serving models) directly from the CLI.
* **Meta Llama Priority:** Tailored and optimized for excellent performance with Meta's open-source Llama models.
* **Cloud Models:** Legacy/secondary support remains for API-based models (Anthropic Claude, OpenAI GPT, Google Gemini), though these may be deprecated or decoupled in the future to keep the CLI purely local-first.

### 2. Tool Integration & Primitives for SLMs
* **The Problem:** Many small or local models do not natively support tool calling (function calling).
* **The Solution:** ZuckCLI provides orchestration primitives that handle loops, goal execution, and agent creation. It injects capabilities into these models, enabling them to use system tools, terminal environments, and filesystems effectively.

### 3. Model Context Protocol (MCP)
* ZuckCLI is designed to be highly compatible with **MCP servers** (Model Context Protocol).
* It hosts and connects to MCP servers to extend the context and capability boundary of local models (e.g., integrating file access, search tools, and custom system tools).

### 4. Asynchronous Command & Prompt Loading
* **Built-in & Config Commands Instant Availability:** Built-in commands (`init`, `review`, `goal`, `loop`, `local-llm`, `local-llm-manager`) and user configuration commands load synchronously in `<1ms`.
* **Async MCP & Skill Resolution:** Heavy prompt queries to external MCP servers and disk/URL skill discovery run concurrently in background fibers (`Effect.all(..., { concurrency: "unbounded" })`). Commands are immediately viewable without waiting for MCP/skill discovery.
* **Real-time Catalog Synchronization:** Upon completing background resolution of MCP prompts and skills, `Command.state` emits `Catalog.Event.Updated`. Both TUI (`sync.tsx`, `data.tsx`) and CLI interactive mode (`stream.transport.ts`) listen for `catalog.updated` events and update `command` state reactively, making newly loaded skills and MCP commands dynamically appear in autocomplete without restarting or blocking startup.

