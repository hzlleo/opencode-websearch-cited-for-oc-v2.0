LLM-grounded web search plugin for [OpenCode](https://opencode.ai), with inline citations and a `Sources:` list when available.

This plugin exposes a web search capability as an OpenCode custom tool, so your agent can call a single tool to perform web search with inline citations.

> [!NOTE]
> This is the `for-oc-v2.0` fork of [ghoulr/opencode-websearch-cited](https://github.com/ghoulr/opencode-websearch-cited) with OpenCode 2.x support. It is distributed through [GitHub Releases](https://github.com/hzlleo/opencode-websearch-cited-for-oc-v2.0/releases) only and is not published to npm. The `opencode-websearch-cited` package on npm belongs to upstream and does not include the 2.x support.

---

## Install at a glance

| OpenCode | Install | Configure |
| --- | --- | --- |
| [1.x (>= 1.18.29)](https://opencode.ai/docs/build/plugins/migrate-v1) | `file:///…/opencode-websearch-cited/index.ts` in `plugin` | `provider.<id>.options.websearch_cited.model` |
| 2.x | `bun install && bun run build`, then the directory in `plugins[].package` | `plugins[].options` (`provider`, `model`, `openai`) |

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

Clone this repository at the release tag you want to use:

```bash
git clone --branch v1.4.0 https://github.com/hzlleo/opencode-websearch-cited-for-oc-v2.0.git
```

On OpenCode 1.x, point the `plugin` array in your `~/.config/opencode/opencode.json` at the checkout with a `file://` URL to `index.ts` (OpenCode 1.x loads TypeScript directly, no build step):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": [
    "...other plugins",
    "file:///path/to/opencode-websearch-cited/index.ts"
  ]
}
```

**IMPORTANT**: Put `opencode-websearch-cited` LAST in the `plugin` list to avoid impacting other plugins' auth process, and disable the plugin before start any auth process. (V1 only)

OpenCode does not upgrade plugins automatically; to move to a newer release, check out the new tag.

As long as the plugin is enabled and the provider auth is configured, any OpenCode agent that can use tools will be able to call `websearch_cited` when it needs web search with citations.

---

## OpenCode 2.x (V2)

The same package works on both OpenCode 1.x and 2.x: V2 calls the plugin's `setup()` entrypoint, V1 (>= 1.18.29) calls `server()`.

Install on V2 from the checkout (do not install the npm package: upstream's `opencode-websearch-cited` has no 2.x support). Run:

```bash
bun install && bun run build
```

Configure on V2 via plugin options (V2 has no global config hook; plugin options are the supported path):

```jsonc
{
  "plugins": [
    {
      "package": "/absolute/path/to/opencode-websearch-cited",
      "options": { "provider": "openai", "model": "gpt-5.2", "openai": { "reasoningEffort": "low" } }
    }
  ]
}
```

- `provider` (required): one of `google | openai | openrouter`
- `model` (required)
- `openai` (optional): `reasoningEffort`, `reasoningSummary`, `textVerbosity`, `store`, `include`

Configuration errors are reported the same way as on 1.x (`Unsupported provider "<name>"`, `Missing websearch_cited model`) when the tool is called.

Credentials on V2 come from OpenCode integrations (`opencode auth login` / connect) and are read at call time; no extra auth plugins are needed. If the host hands back a stale OAuth access token, the plugin re-resolves it once on a 401. `external` credential sources (for example environment-variable keys) are not supported, and the tool reports `Unsupported credential type "external"`.

Dev note: on V2, a configured local path must name a directory. A package directory is loaded through its `package.json` `exports` (so build it first, as above); a bare directory is loaded through its `index.ts` (e.g. `./plugins/websearch-cited/` containing `index.ts`), and you can also drop a folder under `.opencode/plugins/`. A `file://.../index.ts` URL is V1-only.

OpenCode 2.6.7 accepts npm registry names and local directories only. `git+https` specs fail inside its embedded npm (`git dep preparation failed`, `Unrecognized flag: --force in command opencode`), and `http(s)://` tarball URLs are resolved as module paths, so a release tarball URL is not an install path either.

Verified against `@opencode/plugin` 2.7.0 (types) and OpenCode 2.6.7 (runtime: loaded from a local directory with state active).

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

`bun run ci` runs everything CI runs (lint/typecheck without auto-fix, tests + gate, build). Coverage is gated per module at 80% lines and functions by `scripts/coverage-gate.ts`, which discovers every `index.ts` and `src/**/*.ts` module itself, so an untested new module fails the gate.
Releases are created automatically by pushing a tag `vX.Y.Z` that equals `package.json` `version`.
Distribution is GitHub Releases only; nothing is published to npm, so a release tag plus a checkout of it is the install artifact.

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

On OpenCode 1.x the OpenAI-specific options (`reasoningEffort`, `reasoningSummary`, `textVerbosity`, `store`, `include`) live in `provider.openai.options` next to `websearch_cited`; `provider.openai.models.<model>.options` overrides them. On 2.x they go under `plugins[].options.openai` (already shown above).

If you configure `websearch_cited.model` for several providers in your `opencode.json`, the plugin scans `provider` entries in order and uses the first provider that contains `options.websearch_cited.model`. **The order matters**.

If auth or model config is missing, `websearch_cited` throws an error and OpenCode will display the message.

---

## Testing against a local checkout

This repository uses Bun and TypeScript.

```bash
# Install dependencies
bun install

# Run tests after any change (coverage plus the per-module gate)
bun run test
```

`bun run ci` is the full gate (lint/typecheck, tests + gate, build).

When testing the plugin against a globally installed `opencode` CLI during development, you can point OpenCode at a local checkout using a `file://` URL in your `opencode.jsonc`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": ["file:///path/to/opencode-websearch-cited/index.ts"]
}
```

This `file://` example doubles as the OpenCode 1.x install path — see [Installation](#installation).

Contributions and feedback are welcome.
