Default to using Bun instead of Node.js

- Use `bun <file>` instead of `node <file>` or `ts-node <file>`
- Use `bun test` instead of `jest` or `vitest`
- Use `bun build <file.html|file.ts|file.css>` instead of `webpack` or `esbuild`
- Use `bun install` instead of `npm install` or `yarn install` or `pnpm install`
- Use `bun run <script>` instead of `npm run <script>` or `yarn run <script>` or `pnpm run <script>`
- Check `node_modules/bun-types/docs/**.md` for bun API before use any node API
- Bun automatically loads .env, so don't use dotenv

## Project scope

This repository contains an OpenCode plugin that exposes a web search capability as a custom tool

- The primary tool is `websearch_cited`
- The tool calls provider web search endpoints directly over HTTP
- The tool returns markdown output with inline citations and a Sources list when available

## Coding and implementation

- Keep the implementation minimal and focused on the `websearch_cited` tool
- Prefer small, single-purpose functions, use aliases when import
- Since we are building a plugin, minimal dependencies will be a better design choice
- Let errors propagate instead of swallowing them, follow the `fast fail` principal, let callers to deal with the error
- Do not add comments in code, logs, or exceptions beyond what is strictly necessary
- We must NEVER have type any anywhere, unless absolutely, positively necessary
- If you are working with an external API, check node_modules for the type definitions as needed instead of assuming things
- After any change, run `bun run check` (Biome lint/format + tsgo) and `bun run ci` before pushing; CI scripts must never pass `--write` to Biome

## Architecture

- One default export serves both hosts: OpenCode 1.x calls `server()`, OpenCode 2.x calls `setup()`; keep both entries working
- The 2.x code imports `@opencode/plugin` as types only; the SDK is an optional peer dependency and the bundle must carry no runtime import of it
- All exported 1.x plugin functions must come from one `createWebsearchCitedPlugins()` call, and the factory owns the auth registry; the token caches in `src/google.ts` are upstream module-level state kept by design
- `src/openai.ts`, `src/openrouter.ts` and `src/google.ts` talk to the providers directly; their internal guards that are shadowed by the factory or client guards are intentional, leave them
- Provider error bodies are truncated through `src/truncate.ts` (8 KB) before they reach the model context; OpenAI OAuth retries once on 401 after re-reading the credential
- Releases are GitHub Releases only: push a `vX.Y.Z` tag equal to `package.json` `version`; nothing is published to npm

## Testing

- `bun run test` runs the suite with coverage and the per-module gate in `scripts/coverage-gate.ts`; every module must stay at or above 80% lines and functions
- `bun test:agent` is the agent-oriented runner (`AGENT=1 bun test --bail`); prefer `bun run test` when you need the gate
- Tests are native async, construct every fixture explicitly, and share the helpers in `websearch.test.ts`
