LLM-grounded web search plugin for [OpenCode](https://opencode.ai), with inline citations and a `Sources:` list when available.

This plugin exposes a web search capability as an OpenCode custom tool, so your agent can call a single tool to perform web search with inline citations.

---

## Features

- `websearch_cited` tool backed by the builtin web search tool from:
  - [Google](https://ai.google.dev/gemini-api/docs/google-search)
  - [OpenAI](https://platform.openai.com/docs/guides/tools-web-search)
  - [OpenRouter](https://openrouter.ai/docs/guides/features/plugins/web-search)
- Outputs results with inline citations and a `Sources:` list when available.

Example output (short):

```markdown
Answer with citations[1] based on web search results[2].

Sources:
[1] Example Source (https://example.test/source-1)
[2] Another Source (https://example.test/source-2)
```

Full example see [example_output.md](./example_output.md).

---

## Installation

Add `opencode-websearch-cited` to your `~/.config/opencode/opencode.json`.

**IMPORTANT**: Put `opencode-websearch-cited` LAST in the `plugin` list to avoid impacting other plugins' auth process, and disable the plugin before start any auth process. (V1 only)

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": [
    "...other plugins",
    "opencode-websearch-cited@1.2.0"
  ]
}
```

OpenCode does not upgrade plugins automatically, so you need to pin the version once the plugin upgraded.

As long as the plugin is enabled and the provider auth is configured, any OpenCode agent that can use tools will be able to call `websearch_cited` when it needs web search with citations.

---

## OpenCode 2.x (V2)

The same package works on both OpenCode 1.x and 2.x: V2 calls the plugin's `setup()` entrypoint, V1 (>= 1.18.29) calls `server()`.

Install on V2:

```bash
opencode plugin add opencode-websearch-cited
```

or add it to your `opencode.json` / `opencode.jsonc`:

```json
{
  "plugins": ["opencode-websearch-cited"]
}
```

Configure on V2 via plugin options (V2 has no global config hook; plugin options are the supported path):

```jsonc
{
  "plugins": [
    {
      "package": "opencode-websearch-cited",
      "options": {
        "provider": "openai",
        "model": "gpt-5.2",
        "openai": { "reasoningEffort": "low" }
      }
    }
  ]
}
```

- `provider` (required): one of `google | openai | openrouter`
- `model` (required)
- `openai` (optional): `reasoningEffort`, `reasoningSummary`, `textVerbosity`, `store`, `include`

Credentials on V2 come from OpenCode integrations (`opencode auth login` / connect) and are read at call time; no extra auth plugins are needed.

Dev note: on V2, a configured local path must name a directory whose entry is `index.ts` (e.g. `./plugins/websearch-cited/` containing `index.ts`), or you can drop the folder under `.opencode/plugins/`; a bare `file://.../index.ts` URL is V1-only.

Verified against `@opencode/plugin` 2.7.0 (types) and OpenCode 2.6.7 (runtime, local-directory load).

---

## Development

```bash
# Install dependencies
bun install

# Lint + format (Biome) and typecheck (tsgo)
bun run check

# Run tests with coverage (every module must stay >= 80% lines and functions)
bun run test
```

`bun run ci` runs everything CI runs (lint/typecheck without auto-fix, tests + gate, build).
Releases are created automatically by pushing a tag `vX.Y.Z` that equals `package.json` `version`.

`cli.ts` is a manual, unpackaged debugging harness for running a real query against your own `opencode.jsonc` / `auth.json` (`bun cli.ts --query "..."`). It is intentionally not published or tested.

---

## Configure web search

Log in with `opencode auth login` first.

For google support, this plugin is compatible with:
- API Key via opencode auth, or
- [opencode-antigravity-auth](https://github.com/NoeFabris/opencode-antigravity-auth.git)

Set a `websearch_cited` model in your OpenCode config (required, V1 only — on OpenCode 2.x use plugin options instead)

```json
{
  "$schema": "https://opencode.ai/config.json",
  "provider": {
    "openrouter": {
      "options": {
        "websearch_cited": {
          "model": "x-ai/grok-4.1-fast"
        }
      }
    },
    "openai": {
      "options": {
        "websearch_cited": {
          "model": "gpt-5.2"
        }
      }
    },
    "google": {
      "options": {
        "websearch_cited": {
          "model": "gemini-2.5-flash"
        }
      }
    }
  }
}
```

If you specify multiple `websearch_cited.models` fields in your `opencode.json`, the plugin scans `provider` entries in order and uses the first provider that contains `options.websearch_cited.model`. **The order matters**.

If auth or model config is missing, `websearch_cited` throws an error and OpenCode will display the message.

---

## Testing against a local checkout

This repository uses Bun and TypeScript.

```bash
# Install dependencies
bun install

# Run tests after any change
bun test:agent
```

When testing the plugin against a globally installed `opencode` CLI during development, you can point OpenCode at a local checkout using a `file://` URL in your `opencode.jsonc`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": ["file:///path/to/opencode-websearch-cited/index.ts"]
}
```

Contributions and feedback are welcome.
