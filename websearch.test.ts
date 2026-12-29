import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import type { Plugin as V2PluginModule } from "@opencode/plugin";
import type { Plugin, PluginInput } from "@opencode-ai/plugin";
import type { Config, Provider, Auth as ProviderAuth } from "@opencode-ai/sdk";

import * as indexModule from "./index.ts";
import { formatWebSearchResponse } from "./src/google.ts";
import { createOpenAIWebsearchClient } from "./src/openai.ts";
import { createOpenRouterWebsearchClient } from "./src/openrouter.ts";
import { truncateForError } from "./src/truncate.ts";
import type { GetAuth } from "./src/types.ts";

const WEBSEARCH_CONFIG: Config = {
	provider: {
		google: {
			options: {
				websearch_cited: {
					model: "gemini-2.5-flash",
				},
			},
		},
	},
};

type WebSearchGenerateContentResponse = Parameters<typeof formatWebSearchResponse>[0];

describe("formatWebSearchResponse", () => {
	it("returns fallback when response has no text", () => {
		const response = createResponse({
			content: {
				role: "model",
				parts: [{ text: "" }],
			},
		});

		const result = formatWebSearchResponse(response, "no results query");

		expect(result).toBe('No search results or information found for query: "no results query"');
	});

	it("formats results without sources", () => {
		const response = createResponse({
			content: {
				role: "model",
				parts: [{ text: "Here are your results." }],
			},
		});

		const result = formatWebSearchResponse(response, "successful query");

		expect(result).toBe("Here are your results.");
	});

	it("inserts citations and sources for grounding metadata", () => {
		const response = createResponse({
			content: {
				role: "model",
				parts: [{ text: "This is a test response." }],
			},
			groundingMetadata: {
				groundingChunks: [
					{ web: { uri: "https://example.com", title: "Example Site" } },
					{ web: { uri: "https://google.com", title: "Google" } },
				],
				groundingSupports: [
					{
						segment: { startIndex: 5, endIndex: 14 },
						groundingChunkIndices: [0],
					},
					{
						segment: { startIndex: 15, endIndex: 24 },
						groundingChunkIndices: [0, 1],
					},
				],
			},
		});

		const result = formatWebSearchResponse(response, "grounding query");

		expect(result).toBe(
			"This is a test[1] response.[1][2]\n\nSources:\n[1] Example Site (https://example.com)\n[2] Google (https://google.com)"
		);
	});

	it("respects UTF-8 byte indices for citation insertion", () => {
		const response = createResponse({
			content: {
				role: "model",
				parts: [{ text: "こんにちは! Web Search✨️" }],
			},
			groundingMetadata: {
				groundingChunks: [
					{
						web: {
							title: "Japanese Greeting",
							uri: "https://example.test/japanese-greeting",
						},
					},
					{
						web: {
							title: "Example Repo",
							uri: "https://example.test/repo",
						},
					},
					{
						web: {
							title: "Example Article",
							uri: "https://example.test/article",
						},
					},
				],
				groundingSupports: [
					{
						segment: { startIndex: 0, endIndex: 16 },
						groundingChunkIndices: [0],
					},
					{
						segment: { startIndex: 17, endIndex: 33 },
						groundingChunkIndices: [1, 2],
					},
				],
			},
		});

		const result = formatWebSearchResponse(response, "multibyte query");

		expect(result).toBe(
			"こんにちは![1] Web Search✨️[2][3]\n\nSources:\n[1] Japanese Greeting (https://example.test/japanese-greeting)\n[2] Example Repo (https://example.test/repo)\n[3] Example Article (https://example.test/article)"
		);
	});
});

describe("WebsearchCitedPlugin", () => {
	let fetchMock: ReturnType<typeof vi.spyOn<typeof globalThis, "fetch">>;

	beforeEach(() => {
		fetchMock = vi.spyOn(globalThis, "fetch");
		fetchMock.mockRejectedValue(new Error("fetch mock not configured"));
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("returns configuration error when API key is missing", async () => {
		const { tool } = await createEnv(WEBSEARCH_CONFIG);

		const context = createToolContext();

		await expectThrowMessage(() => tool.execute({ query: "opencode" }, context), 'Missing auth for provider "google"');
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("returns invalid model when websearch model is not configured", async () => {
		const { tool } = await createEnv();
		const context = createToolContext();

		await expectThrowMessage(
			() => tool.execute({ query: "opencode" }, context),
			"Missing web search model configuration"
		);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("returns invalid model when configured model is blank", async () => {
		const { tool } = await createEnv({
			provider: {
				google: {
					options: {
						websearch_cited: { model: "" },
					},
				},
			},
		} as Config);
		const context = createToolContext();

		await expectThrowMessage(
			() => tool.execute({ query: "opencode" }, context),
			'Missing websearch_cited model for provider "google"'
		);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("does not fail init when config has no websearch model", async () => {
		const { tool } = await createEnv({
			provider: {
				google: {},
			},
		} as Config);
		const context = createToolContext();

		await expectThrowMessage(
			() => tool.execute({ query: "opencode" }, context),
			"Missing web search model configuration"
		);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("skips invalid provider configs and uses the first valid one", async () => {
		const { tool } = await createEnv({
			provider: {
				openai: {
					options: {
						websearch_cited: { model: "" },
					},
				},
				google: {
					options: {
						websearch_cited: { model: "gemini-2.5-flash" },
					},
				},
			},
		} as Config);
		const context = createToolContext();

		await expectThrowMessage(() => tool.execute({ query: "opencode" }, context), 'Missing auth for provider "google"');
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("rejects extra arguments", async () => {
		const { tool } = await createEnv();
		const context = createToolContext();

		await expectThrowMessage(
			() => tool.execute({ query: "sample", format: "markdown" } as never, context),
			"Unknown argument(s): format, only 'query' supported"
		);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("returns successful search results", async () => {
		fetchMock.mockResolvedValueOnce(
			createFetchResponse(
				createResponse({
					content: {
						role: "model",
						parts: [{ text: "Search body" }],
					},
					groundingMetadata: {
						groundingChunks: [{ web: { title: "Example", uri: "https://example.com" } }],
						groundingSupports: [
							{
								segment: { startIndex: 0, endIndex: 6 },
								groundingChunkIndices: [0],
							},
						],
					},
				})
			)
		);

		const { hooks, tool } = await createEnv(WEBSEARCH_CONFIG);
		await invokeAuthLoader(hooks, "google", { type: "api", key: "stored-key" });
		const context = createToolContext();

		const result = await tool.execute({ query: "sample" }, context);

		expect(result).toContain("Search");
		expect(result).toContain("Sources:\n[1] Example (https://example.com)");
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("propagates fetch rejections", async () => {
		const failure = new Error("API Failure");
		fetchMock.mockRejectedValueOnce(failure);

		const { hooks, tool } = await createEnv(WEBSEARCH_CONFIG);
		await invokeAuthLoader(hooks, "google", { type: "api", key: "stored-key" });
		const context = createToolContext();

		try {
			await tool.execute({ query: "sample" }, context);
			throw new Error("Expected execute to throw");
		} catch (error) {
			expect(error).toBe(failure);
		}
	});

	it("uses the API key from provider auth", async () => {
		fetchMock.mockResolvedValueOnce(
			createFetchResponse(
				createResponse({
					content: {
						role: "model",
						parts: [{ text: "Stored key response" }],
					},
				})
			)
		);

		const { hooks, tool } = await createEnv(WEBSEARCH_CONFIG);
		await invokeAuthLoader(hooks, "google", { type: "api", key: "stored-key" });
		const context = createToolContext();

		await tool.execute({ query: "stored key query" }, context);

		const [, init] = fetchMock.mock.calls[0] ?? [];
		const headers = (init?.headers ?? {}) as Record<string, string>;
		expect(headers["x-goog-api-key"]).toBe("stored-key");
	});

	it("uses the configured model", async () => {
		fetchMock.mockResolvedValueOnce(
			createFetchResponse(
				createResponse({
					content: {
						role: "model",
						parts: [{ text: "Default model response" }],
					},
				})
			)
		);

		const { hooks, tool } = await createEnv({
			provider: {
				google: {
					options: {
						websearch_cited: { model: "gemini-custom-model" },
					},
				},
			},
		} as Config);
		await invokeAuthLoader(hooks, "google", { type: "api", key: "stored-key" });
		const context = createToolContext();

		await tool.execute({ query: "model query" }, context);

		const [url] = fetchMock.mock.calls[0] ?? [];
		expect(typeof url === "string" ? url : "").toContain("gemini-custom-model");
	});

	it("uses Code Assist endpoint and project when Google OAuth is present", async () => {
		fetchMock.mockResolvedValueOnce(
			createFetchResponse({
				response: createResponse({
					content: {
						role: "model",
						parts: [{ text: "OAuth response" }],
					},
				}),
			})
		);

		const { hooks, tool } = await createEnv(WEBSEARCH_CONFIG);
		await invokeAuthLoader(hooks, "google", {
			type: "oauth",
			access: "test-access-token",
			refresh: "test-refresh|user-project|managed-project",
			expires: Date.now() + 120_000,
		});
		const context = createToolContext();

		const result = await tool.execute({ query: "oauth query" }, context);

		expect(result).toContain("OAuth response");
		expect(fetchMock).toHaveBeenCalledTimes(1);

		const [url, init] = fetchMock.mock.calls[0] ?? [];
		expect(typeof url === "string" ? url : "").toContain(
			"https://daily-cloudcode-pa.sandbox.googleapis.com/v1internal:generateContent"
		);

		const headers = (init?.headers ?? {}) as Record<string, string>;
		expect(headers.Authorization).toBe("Bearer test-access-token");

		const bodyText = typeof init?.body === "string" ? init.body : "";
		const parsed = JSON.parse(bodyText) as Record<string, unknown>;
		expect(parsed.project).toBe("managed-project");
		expect(parsed.model).toBe("gemini-2.5-flash");
	});

	it("prefers managedProjectId over projectId for Google OAuth", async () => {
		fetchMock.mockResolvedValueOnce(
			createFetchResponse({
				response: createResponse({
					content: {
						role: "model",
						parts: [{ text: "OAuth project preference" }],
					},
				}),
			})
		);

		const { hooks, tool } = await createEnv(WEBSEARCH_CONFIG);
		await invokeAuthLoader(hooks, "google", {
			type: "oauth",
			access: "test-access-token",
			refresh: "refresh-token-project|user-project|managed-project",
			expires: Date.now() + 120_000,
		});
		const context = createToolContext();

		await tool.execute({ query: "oauth query" }, context);

		const [, init] = fetchMock.mock.calls[0] ?? [];
		const bodyText = typeof init?.body === "string" ? init.body : "";
		const parsed = JSON.parse(bodyText) as Record<string, unknown>;
		expect(parsed.project).toBe("managed-project");
	});

	it("uses managedProjectId when projectId is empty for Google OAuth", async () => {
		fetchMock.mockResolvedValueOnce(
			createFetchResponse({
				response: createResponse({
					content: {
						role: "model",
						parts: [{ text: "OAuth managed project fallback" }],
					},
				}),
			})
		);

		const { hooks, tool } = await createEnv(WEBSEARCH_CONFIG);
		await invokeAuthLoader(hooks, "google", {
			type: "oauth",
			access: "test-access-token",
			refresh: "refresh-token-managed||managed-project",
			expires: Date.now() + 120_000,
		});
		const context = createToolContext();

		await tool.execute({ query: "oauth query" }, context);

		const [, init] = fetchMock.mock.calls[0] ?? [];
		const bodyText = typeof init?.body === "string" ? init.body : "";
		const parsed = JSON.parse(bodyText) as Record<string, unknown>;
		expect(parsed.project).toBe("managed-project");
	});

	it("falls back to loadCodeAssist when project metadata is missing", async () => {
		fetchMock
			.mockResolvedValueOnce(createFetchResponse({ cloudaicompanionProject: "load-project" }))
			.mockResolvedValueOnce(
				createFetchResponse({
					response: createResponse({
						content: {
							role: "model",
							parts: [{ text: "Fallback project response" }],
						},
					}),
				})
			);

		const { hooks, tool } = await createEnv(WEBSEARCH_CONFIG);
		await invokeAuthLoader(hooks, "google", {
			type: "oauth",
			access: "test-access-token",
			refresh: "refresh-token-load",
			expires: Date.now() + 120_000,
		});

		const context = createToolContext();

		const result = await tool.execute({ query: "oauth query" }, context);

		expect(result).toContain("Fallback project response");
		expect(fetchMock).toHaveBeenCalledTimes(2);
		const [loadUrl, loadInit] = fetchMock.mock.calls[0] ?? [];
		expect(typeof loadUrl === "string" ? loadUrl : "").toContain(
			"https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist"
		);
		const loadHeaders = (loadInit?.headers ?? {}) as Record<string, string>;
		expect(loadHeaders.Authorization).toBe("Bearer test-access-token");

		const [url, init] = fetchMock.mock.calls[1] ?? [];
		expect(typeof url === "string" ? url : "").toContain(
			"https://daily-cloudcode-pa.sandbox.googleapis.com/v1internal:generateContent"
		);
		const bodyText = typeof init?.body === "string" ? init.body : "";
		const parsed = JSON.parse(bodyText) as Record<string, unknown>;
		expect(parsed.project).toBe("load-project");
	});

	it("refreshes expired OAuth access token and uses it", async () => {
		fetchMock
			.mockResolvedValueOnce(createFetchResponse({ access_token: "new-access", expires_in: 3600 }))
			.mockResolvedValueOnce(createFetchResponse({}))
			.mockResolvedValueOnce(
				createFetchResponse({
					response: createResponse({
						content: { role: "model", parts: [{ text: "Refreshed response" }] },
					}),
				})
			);

		const { hooks, tool } = await createEnv(WEBSEARCH_CONFIG);
		await invokeAuthLoader(hooks, "google", {
			type: "oauth",
			access: "stale-access",
			refresh: "refresh-token-expired|project-id|",
			expires: Date.now() - 1,
		});

		const context = createToolContext();

		const result = await tool.execute({ query: "oauth query" }, context);

		expect(result).toContain("Refreshed response");
		expect(fetchMock).toHaveBeenCalledTimes(3);
		const [tokenUrl, tokenInit] = fetchMock.mock.calls[0] ?? [];
		expect(typeof tokenUrl === "string" ? tokenUrl : "").toContain("https://oauth2.googleapis.com/token");
		const tokenBodyValue = tokenInit?.body;
		const tokenBody =
			tokenBodyValue instanceof URLSearchParams ? tokenBodyValue : new URLSearchParams(tokenBodyValue as string);
		expect(tokenBody.get("refresh_token")).toBe("refresh-token-expired");

		const [loadUrl] = fetchMock.mock.calls[1] ?? [];
		expect(typeof loadUrl === "string" ? loadUrl : "").toContain(
			"https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist"
		);

		const [, generateInit] = fetchMock.mock.calls[2] ?? [];
		const headers = (generateInit?.headers ?? {}) as Record<string, string>;
		expect(headers.Authorization).toBe("Bearer new-access");
	});

	it("refreshes when expires is missing", async () => {
		fetchMock
			.mockResolvedValueOnce(createFetchResponse({ access_token: "new-access", expires_in: 3600 }))
			.mockResolvedValueOnce(createFetchResponse({}))
			.mockResolvedValueOnce(
				createFetchResponse({
					response: createResponse({
						content: { role: "model", parts: [{ text: "Refreshed response" }] },
					}),
				})
			);

		const { hooks, tool } = await createEnv(WEBSEARCH_CONFIG);
		await invokeAuthLoader(hooks, "google", {
			type: "oauth",
			access: "stale-access",
			refresh: "refresh-token-retry|project-id|",
			expires: Number.NaN,
		});

		const context = createToolContext();

		const result = await tool.execute({ query: "oauth query" }, context);

		expect(result).toContain("Refreshed response");
		expect(fetchMock).toHaveBeenCalledTimes(3);
		const tokenCall = fetchMock.mock.calls[0];
		const tokenUrl = tokenCall?.[0];
		expect(typeof tokenUrl === "string" ? tokenUrl : "").toContain("https://oauth2.googleapis.com/token");
		const [loadUrl] = fetchMock.mock.calls[1] ?? [];
		expect(typeof loadUrl === "string" ? loadUrl : "").toContain(
			"https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist"
		);
		const retryHeaders = (fetchMock.mock.calls[2]?.[1]?.headers ?? {}) as Record<string, string>;
		expect(retryHeaders.Authorization).toBe("Bearer new-access");
	});

	it("passes the aborted signal to the token refresh request", async () => {
		const controller = new AbortController();
		controller.abort();

		fetchMock
			.mockResolvedValueOnce(createFetchResponse({ access_token: "new-access", expires_in: 3600 }))
			.mockResolvedValueOnce(createFetchResponse({}))
			.mockResolvedValueOnce(
				createFetchResponse({
					response: createResponse({
						content: { role: "model", parts: [{ text: "Aborted refresh response" }] },
					}),
				})
			);

		const { hooks, tool } = await createEnv(WEBSEARCH_CONFIG);
		await invokeAuthLoader(hooks, "google", {
			type: "oauth",
			access: "stale-access",
			refresh: "refresh-token-abort|project-id|",
			expires: Date.now() - 1,
		});

		const context = createToolContext(controller.signal);

		const result = await tool.execute({ query: "oauth query" }, context);

		expect(result).toContain("Aborted refresh response");
		expect(fetchMock).toHaveBeenCalledTimes(3);
		const [, tokenInit] = fetchMock.mock.calls[0] ?? [];
		expect(tokenInit?.signal).toBe(controller.signal);
	});

	it("throws when refresh fails", async () => {
		fetchMock.mockResolvedValueOnce(
			createFetchResponse(
				{ error: { message: "invalid_client" } },
				{ ok: false, status: 400, statusText: "Bad Request" }
			)
		);

		const { hooks, tool } = await createEnv(WEBSEARCH_CONFIG);
		await invokeAuthLoader(hooks, "google", {
			type: "oauth",
			access: "",
			refresh: "refresh-token-fail|project-id|",
			expires: Date.now() + 120_000,
		});

		const context = createToolContext();

		await expectThrowMessage(() => tool.execute({ query: "oauth query" }, context), "invalid_client");

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [callUrl] = fetchMock.mock.calls[0] ?? [];
		expect(typeof callUrl === "string" ? callUrl : "").toContain("https://oauth2.googleapis.com/token");
	});

	it("reuses cached refreshed token within same module instance", async () => {
		fetchMock
			.mockResolvedValueOnce(createFetchResponse({ access_token: "cached-access", expires_in: 3600 }))
			.mockResolvedValueOnce(createFetchResponse({ cloudaicompanionProject: "managed-project" }))
			.mockResolvedValueOnce(
				createFetchResponse({
					response: createResponse({
						content: { role: "model", parts: [{ text: "First call" }] },
					}),
				})
			)
			.mockResolvedValueOnce(
				createFetchResponse({
					response: createResponse({
						content: { role: "model", parts: [{ text: "Second call" }] },
					}),
				})
			);

		const { hooks, tool } = await createEnv(WEBSEARCH_CONFIG);
		await invokeAuthLoader(hooks, "google", {
			type: "oauth",
			access: "expired-access",
			refresh: "refresh-token-cache|project-id|",
			expires: Date.now() - 1,
		});

		const context = createToolContext();

		const first = await tool.execute({ query: "oauth query" }, context);
		const second = await tool.execute({ query: "oauth query" }, context);

		expect(first).toContain("First call");
		expect(second).toContain("Second call");
		expect(fetchMock).toHaveBeenCalledTimes(4);
		const generateHeaders = (fetchMock.mock.calls[2]?.[1]?.headers ?? {}) as Record<string, string>;
		const secondHeaders = (fetchMock.mock.calls[3]?.[1]?.headers ?? {}) as Record<string, string>;
		expect(generateHeaders.Authorization).toBe("Bearer cached-access");
		expect(secondHeaders.Authorization).toBe("Bearer cached-access");
	});

	it("returns invalid auth when OpenAI websearch is configured but auth is missing", async () => {
		const { tool } = await createEnv({
			provider: {
				openai: {
					options: {
						websearch_cited: { model: "gpt-4o-search-preview" },
					},
				},
			},
		} as Config);
		const context = createToolContext();

		await expectThrowMessage(() => tool.execute({ query: "openai" }, context), 'Missing auth for provider "openai"');
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("returns invalid auth when OpenRouter websearch is configured but auth is missing", async () => {
		const { tool } = await createEnv({
			provider: {
				openrouter: {
					options: {
						websearch_cited: { model: "openrouter/auto" },
					},
				},
			},
		} as Config);
		const context = createToolContext();

		await expectThrowMessage(
			() => tool.execute({ query: "openrouter" }, context),
			'Missing auth for provider "openrouter"'
		);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("uses the OpenAI responses endpoint when configured and auth is present", async () => {
		fetchMock.mockResolvedValueOnce(createFetchResponse(createOpenAIResponseBody("Search result body")));

		const { hooks, tool } = await createEnv({
			provider: {
				openai: {
					options: {
						websearch_cited: { model: "gpt-4o-search-preview" },
					},
				},
			},
		} as Config);

		await invokeAuthLoader(hooks, "openai", {
			type: "oauth",
			access: "test-access-token",
			refresh: "test-refresh-token",
			expires: Date.now() + 60_000,
		});

		const context = createToolContext();

		const result = await tool.execute({ query: "openai web search" }, context);

		expect(result).toContain("Search result body");
		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, init] = fetchMock.mock.calls[0] ?? [];
		expect(typeof url === "string" ? url : "").toContain("/codex/responses");
		const headers = (init?.headers ?? {}) as Record<string, string>;
		expect(headers.Authorization).toBe("Bearer test-access-token");
	});

	it("uses the OpenAI API endpoint when API key auth is present", async () => {
		fetchMock.mockResolvedValueOnce(createFetchResponse(createOpenAIResponseBody("Search result body")));

		const { hooks, tool } = await createEnv({
			provider: {
				openai: {
					options: {
						websearch_cited: { model: "gpt-4o-search-preview" },
					},
				},
			},
		} as Config);

		await invokeAuthLoader(hooks, "openai", {
			type: "api",
			key: "test-api-key",
		});

		const context = createToolContext();

		const result = await tool.execute({ query: "openai web search" }, context);

		expect(result).toContain("Search result body");
		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, init] = fetchMock.mock.calls[0] ?? [];
		expect(typeof url === "string" ? url : "").toContain("https://api.openai.com/v1/responses");
		const headers = (init?.headers ?? {}) as Record<string, string>;
		expect(headers.Authorization).toBe("Bearer test-api-key");
	});

	it("uses the OpenRouter responses endpoint when configured and auth is present", async () => {
		fetchMock.mockResolvedValueOnce(createFetchResponse(createOpenRouterResponseBody("Search result body")));

		const { hooks, tool } = await createEnv({
			provider: {
				openrouter: {
					options: {
						websearch_cited: { model: "openrouter/auto" },
					},
				},
			},
		} as Config);

		await invokeAuthLoader(hooks, "openrouter", {
			type: "api",
			key: "test-openrouter-key",
		});

		const context = createToolContext();

		const result = await tool.execute({ query: "openrouter web search" }, context);

		expect(result).toContain("Search result body");
		expect(fetchMock).toHaveBeenCalledTimes(1);

		const [url, init] = fetchMock.mock.calls[0] ?? [];
		expect(typeof url === "string" ? url : "").toContain("https://openrouter.ai/api/v1/responses");

		const headers = (init?.headers ?? {}) as Record<string, string>;
		expect(headers.Authorization).toBe("Bearer test-openrouter-key");

		const bodyText = typeof init?.body === "string" ? init.body : "";
		const parsed = JSON.parse(bodyText) as Record<string, unknown>;
		expect(parsed.model).toBe("openrouter/auto");
		expect(parsed.store).toBe(false);
		expect(parsed.stream).toBe(false);

		const plugins = parsed.plugins;
		expect(Array.isArray(plugins)).toBe(true);
		const plugin0 =
			Array.isArray(plugins) && plugins[0] && typeof plugins[0] === "object"
				? (plugins[0] as Record<string, unknown>)
				: undefined;
		expect(plugin0?.id).toBe("web");

		const searchPromptValue = plugin0?.search_prompt;
		expect(typeof searchPromptValue === "string" ? searchPromptValue : "").toContain(
			'perform web search on "openrouter web search"'
		);
	});

	it("selects the first configured provider in order", async () => {
		fetchMock.mockResolvedValueOnce(createFetchResponse(createOpenAIResponseBody("Search result body")));

		const { hooks, tool } = await createEnv({
			provider: {
				openai: {
					options: {
						websearch_cited: { model: "gpt-4o-search-preview" },
					},
				},
				google: {
					options: {
						websearch_cited: { model: "gemini-2.5-flash" },
					},
				},
			},
		} as Config);

		await invokeAuthLoader(hooks, "openai", {
			type: "oauth",
			access: "test-access-token",
			refresh: "test-refresh-token",
			expires: Date.now() + 60_000,
		});

		const context = createToolContext();

		const result = await tool.execute({ query: "openai web search" }, context);

		expect(result).toContain("Search result body");
		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url] = fetchMock.mock.calls[0] ?? [];
		expect(typeof url === "string" ? url : "").toContain("/codex/responses");
	});

	it("rejects non-object websearch_cited configurations", async () => {
		for (const cited of [[], "str"]) {
			const { tool } = await createEnv({
				provider: {
					google: {
						options: { websearch_cited: cited },
					},
				},
			} as Config);
			await expectThrowMessage(
				() => tool.execute({ query: "opencode" }, createToolContext()),
				'Invalid websearch_cited configuration for provider "google"'
			);
		}
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("handles provider configs that yield no selection", async () => {
		const emptyConfig = await createEnv({} as Config);
		await expectThrowMessage(
			() => emptyConfig.tool.execute({ query: "opencode" }, createToolContext()),
			"Missing web search model configuration"
		);

		const nullProvider = await createEnv({ provider: { google: null } } as unknown as Config);
		await expectThrowMessage(
			() => nullProvider.tool.execute({ query: "opencode" }, createToolContext()),
			"Missing web search model configuration"
		);

		const bananaProvider = await createEnv({
			provider: {
				banana: {
					options: { websearch_cited: { model: "m" } },
				},
			},
		} as Config);
		await expectThrowMessage(
			() => bananaProvider.tool.execute({ query: "opencode" }, createToolContext()),
			'Unsupported provider "banana" for websearch_cited.'
		);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("applies V1 OpenAI options from provider options", async () => {
		fetchMock.mockResolvedValueOnce(createFetchResponse(createOpenAIResponseBody("Config options answer")));

		const { hooks, tool } = await createEnv({
			provider: {
				openai: {
					options: {
						websearch_cited: {
							model: "gpt-x",
						},
						reasoningEffort: " low ",
						reasoningSummary: " auto ",
						textVerbosity: "low",
						store: true,
						include: ["a", "", 7],
					},
				},
			},
		} as unknown as Config);

		await invokeAuthLoader(hooks, "openai", { type: "api", key: "key" });
		await tool.execute({ query: "options query" }, createToolContext());

		const [, init] = fetchMock.mock.calls[0] ?? [];
		const bodyText = typeof init?.body === "string" ? init.body : "";
		const parsed = JSON.parse(bodyText) as Record<string, unknown>;
		expect(parsed.reasoning).toEqual({ effort: "low", summary: "auto" });
		expect(parsed.text).toEqual({ verbosity: "low" });
		expect(parsed.include).toEqual(["a"]);
		expect(parsed.store).toBe(false);
	});

	it("merges model-level OpenAI options over provider options", async () => {
		fetchMock.mockResolvedValueOnce(createFetchResponse(createOpenAIResponseBody("Merged options answer")));

		const { hooks, tool } = await createEnv({
			provider: {
				openai: {
					options: {
						websearch_cited: { model: "gpt-x" },
						reasoningEffort: "high",
					},
					models: {
						"gpt-x": {
							options: {
								reasoningEffort: "minimal",
								textVerbosity: "low",
							},
						},
					},
				},
			},
		} as unknown as Config);

		await invokeAuthLoader(hooks, "openai", { type: "api", key: "key" });
		await tool.execute({ query: "merged query" }, createToolContext());

		const [, init] = fetchMock.mock.calls[0] ?? [];
		const bodyText = typeof init?.body === "string" ? init.body : "";
		const parsed = JSON.parse(bodyText) as Record<string, unknown>;
		expect(parsed.reasoning).toEqual({ effort: "minimal" });
		expect(parsed.text).toEqual({ verbosity: "low" });
	});

	it("uses default OpenAI options when the provider config has none", async () => {
		fetchMock.mockResolvedValueOnce(createFetchResponse(createOpenAIResponseBody("Minimal options answer")));

		const { hooks, tool } = await createEnv({
			provider: {
				openai: {
					options: {
						websearch_cited: { model: "gpt-x" },
					},
				},
			},
		} as Config);

		await invokeAuthLoader(hooks, "openai", { type: "api", key: "key" });
		await tool.execute({ query: "minimal query" }, createToolContext());

		const [, init] = fetchMock.mock.calls[0] ?? [];
		const bodyText = typeof init?.body === "string" ? init.body : "";
		const parsed = JSON.parse(bodyText) as Record<string, unknown>;
		expect(parsed.reasoning).toBeUndefined();
		expect(parsed.text).toBeUndefined();
		expect(parsed.include).toEqual(["web_search_call.action.sources"]);
	});

	it("resets selection state when the config hook runs twice", async () => {
		fetchMock.mockResolvedValueOnce(
			createFetchResponse(
				createResponse({
					content: { role: "model", parts: [{ text: "Google reset response" }] },
				})
			)
		);

		const set = indexModule.createWebsearchCitedPlugins();
		const input = createPluginInput();
		const hooks: Hooks[] = [await set.plugin(input), await set.googlePlugin(input), await set.openPlugin(input)];

		await applyConfig(hooks, {
			provider: {
				openai: {
					options: {
						websearch_cited: { model: "gpt-x" },
						reasoningEffort: "high",
					},
				},
			},
		} as unknown as Config);
		await applyConfig(hooks, {
			provider: {
				google: {
					options: {
						websearch_cited: { model: "gemini-2.5-flash" },
					},
				},
			},
		} as Config);

		await invokeAuthLoader(hooks, "google", { type: "api", key: "stored-key" });

		const tool = findTool(hooks, "websearch_cited");
		if (!tool) {
			throw new Error('Tool "websearch_cited" not registered');
		}

		const result = await tool.execute({ query: "reset query" }, createToolContext());

		expect(result).toContain("Google reset response");
		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, init] = fetchMock.mock.calls[0] ?? [];
		expect(typeof url === "string" ? url : "").toContain("generativelanguage.googleapis.com");
		const bodyText = typeof init?.body === "string" ? init.body : "";
		const parsed = JSON.parse(bodyText) as Record<string, unknown>;
		expect(parsed.reasoning).toBeUndefined();
	});

	it("rejects non-object args and non-string queries on V1", async () => {
		const { tool } = await createEnv(WEBSEARCH_CONFIG);
		const context = createToolContext();

		await expectThrowMessage(() => tool.execute(42, context), "Invalid input: expected { query: string }.");
		await expectThrowMessage(() => tool.execute({ query: 123 }, context), "Invalid input: expected { query: string }.");
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("rejects missing or empty V1 queries", async () => {
		const { tool } = await createEnv(WEBSEARCH_CONFIG);
		const context = createToolContext();

		await expectThrowMessage(() => tool.execute(undefined, context), "Invalid input: expected { query: string }.");
		await expectThrowMessage(() => tool.execute({}, context), "Invalid input: expected { query: string }.");
		await expectThrowMessage(() => tool.execute({ query: "  " }, context), "The 'query' parameter cannot be empty.");
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("initializes every function export as a host-faithful plugin", async () => {
		const input = createPluginInput();

		const set = indexModule.createWebsearchCitedPlugins();
		expect(Object.keys(set).sort()).toEqual(["googlePlugin", "openPlugin", "plugin"]);
		for (const [key, value] of Object.entries(set)) {
			expect(HOOKS_KEYS.has(key)).toBe(false);
			expect(typeof value).toBe("function");
		}

		for (const [name, value] of Object.entries(indexModule)) {
			if (name === "createWebsearchCitedPlugins" || typeof value !== "function") {
				continue;
			}
			const hooks = await (value as Plugin)(input);
			expect(isHooksShaped(hooks)).toBe(true);
		}

		expect(indexModule.default.id).toBe("websearch-cited");
		expect(typeof indexModule.default.server).toBe("function");
		expect(typeof indexModule.default.setup).toBe("function");
	});

	describe("createWebsearchCitedPlugins", () => {
		it("returns a plugin set whose auth registries are independent per call", async () => {
			const setA = indexModule.createWebsearchCitedPlugins();
			const setB = indexModule.createWebsearchCitedPlugins();

			expect(typeof setA.plugin).toBe("function");
			expect(typeof setA.googlePlugin).toBe("function");
			expect(typeof setA.openPlugin).toBe("function");

			const hooksA: Hooks[] = [await setA.googlePlugin(createPluginInput())];
			await invokeAuthLoader(hooksA, "google", { type: "api", key: "key-a" });

			const hooksB: Hooks[] = [await setB.plugin(createPluginInput())];
			await applyConfig(hooksB, WEBSEARCH_CONFIG);
			const tool = findTool(hooksB, "websearch_cited");
			if (!tool) {
				throw new Error('Tool "websearch_cited" not registered');
			}

			await expectThrowMessage(
				() => tool.execute({ query: "opencode" }, createToolContext()),
				'Missing auth for provider "google"'
			);
		});
	});

	describe("WebsearchCitedV2Plugin", () => {
		it("registers websearch_cited with the same description and schema as V1", async () => {
			const { plugin, tool } = await createV2Env({ options: { provider: "google", model: "gemini-2.5-flash" } });
			const v1 = await createEnv(WEBSEARCH_CONFIG);

			expect(plugin.id).toBe("websearch-cited");
			expect(tool.name).toBe("websearch_cited");
			expect(tool.description).toBe(v1.tool.description);

			expect(tool.input.type).toBe("object");
			expect(tool.input.properties.query.type).toBe("string");
			expect(tool.input.required).toEqual(["query"]);
			expect(tool.input.additionalProperties).toBe(false);
		});

		it("throws when plugin options lack provider or model", async () => {
			const { tool } = await createV2Env({});

			await expectThrowMessage(
				() => tool.execute({ query: "opencode" }, createV2ToolContext()),
				"Missing web search model configuration"
			);
			expect(fetchMock).not.toHaveBeenCalled();
		});

		it("throws when provider has no active connection", async () => {
			const { tool } = await createV2Env({ options: { provider: "google", model: "gemini-2.5-flash" } });

			await expectThrowMessage(
				() => tool.execute({ query: "opencode" }, createV2ToolContext()),
				'Missing auth for provider "google"'
			);
			expect(fetchMock).not.toHaveBeenCalled();
		});

		it("throws when connection resolves to no credential", async () => {
			const { tool } = await createV2Env({
				options: { provider: "openrouter", model: "x-ai/grok-4.1-fast" },
				connections: { openrouter: { type: "credential", id: "cred-1", label: "k", method: "key" } },
				credentials: { "cred-1": undefined },
			});

			await expectThrowMessage(
				() => tool.execute({ query: "opencode" }, createV2ToolContext()),
				'Missing auth for provider "openrouter"'
			);
			expect(fetchMock).not.toHaveBeenCalled();
		});

		it("maps a key credential to an api key and forwards the abort signal", async () => {
			fetchMock.mockResolvedValueOnce(
				createFetchResponse(
					createResponse({
						content: { role: "model", parts: [{ text: "Search body" }] },
						groundingMetadata: {
							groundingChunks: [{ web: { title: "Example", uri: "https://example.com" } }],
							groundingSupports: [{ segment: { startIndex: 0, endIndex: 6 }, groundingChunkIndices: [0] }],
						},
					})
				)
			);

			const { tool } = await createV2Env({
				options: { provider: "google", model: "gemini-2.5-flash" },
				connections: { google: { type: "credential", id: "cred-1", label: "k", method: "key" } },
				credentials: { "cred-1": toV2Credential({ type: "key", key: "stored-key" }) },
			});

			const controller = new AbortController();
			const result = await tool.execute({ query: "sample" }, createV2ToolContext(controller.signal));

			expect(result.content).toContain("Search");
			expect(result.content).toContain("Sources:\n[1] Example (https://example.com)");
			expect(fetchMock).toHaveBeenCalledTimes(1);
			expect(fetchMock.mock.calls[0]?.[1]?.signal).toBe(controller.signal);
		});

		it("re-reads the credential for every getAuth call", async () => {
			let access = "stale";
			const credentials = {
				get "cred-o"() {
					const current = access;
					access = "fresh";
					return toV2Credential({
						type: "oauth",
						methodID: "oauth",
						access: current,
						refresh: "ref",
						expires: 9999999999,
					});
				},
			};

			fetchMock
				.mockResolvedValueOnce(
					createFetchResponse({ error: { message: "expired" } }, { ok: false, status: 401, statusText: "Unauthorized" })
				)
				.mockResolvedValueOnce(createFetchResponse(createOpenAIResponseBody("Fresh answer")));

			const { tool } = await createV2Env({
				options: { provider: "openai", model: "gpt-5.2" },
				connections: { openai: { type: "credential", id: "cred-o", label: "k", method: "oauth" } },
				credentials,
			});

			const result = await tool.execute({ query: "v2 retry query" }, createV2ToolContext());

			expect(result.content).toContain("Fresh answer");
			expect(fetchMock).toHaveBeenCalledTimes(2);
			const firstHeaders = (fetchMock.mock.calls[0]?.[1]?.headers ?? {}) as Record<string, string>;
			expect(firstHeaders.Authorization).toBe("Bearer stale");
			const secondHeaders = (fetchMock.mock.calls[1]?.[1]?.headers ?? {}) as Record<string, string>;
			expect(secondHeaders.Authorization).toBe("Bearer fresh");
		});

		it("maps an oauth credential for openai", async () => {
			fetchMock.mockResolvedValueOnce(createFetchResponse(createOpenAIResponseBody("OpenAI answer")));

			const { tool } = await createV2Env({
				options: { provider: "openai", model: "gpt-5.2", openai: { reasoningEffort: "low" } },
				connections: { openai: { type: "credential", id: "cred-o", label: "k", method: "oauth" } },
				credentials: {
					"cred-o": toV2Credential({
						type: "oauth",
						methodID: "oauth",
						access: "acc",
						refresh: "ref",
						expires: 9999999999,
					}),
				},
			});

			const result = await tool.execute({ query: "sample" }, createV2ToolContext());

			expect(result.content).toContain("OpenAI answer");
			expect(fetchMock).toHaveBeenCalledTimes(1);
			const [url, init] = fetchMock.mock.calls[0] ?? [];
			expect(typeof url === "string" ? url : "").toContain("chatgpt.com/backend-api/codex/responses");
			expect(typeof init?.body === "string" ? init.body : "").toContain('"effort":"low"');
		});

		it("rejects external credentials", async () => {
			const { tool } = await createV2Env({
				options: { provider: "google", model: "gemini-2.5-flash" },
				connections: { google: { type: "credential", id: "cred-1", label: "k", method: "external" } },
				credentials: { "cred-1": toV2Credential({ type: "external", methodID: "ext" }) },
			});

			await expectThrowMessage(
				() => tool.execute({ query: "opencode" }, createV2ToolContext()),
				'Unsupported credential type "external"'
			);
			expect(fetchMock).not.toHaveBeenCalled();
		});

		it("rejects an empty query", async () => {
			const { tool } = await createV2Env({
				options: { provider: "google", model: "gemini-2.5-flash" },
				connections: { google: { type: "credential", id: "cred-1", label: "k", method: "key" } },
				credentials: { "cred-1": toV2Credential({ type: "key", key: "stored-key" }) },
			});

			await expectThrowMessage(
				() => tool.execute({ query: "   " }, createV2ToolContext()),
				"The 'query' parameter cannot be empty."
			);
			expect(fetchMock).not.toHaveBeenCalled();
		});

		it("ignores non-object V2 options", async () => {
			const { tool } = await createV2Env({ options: ["x"] as unknown as Record<string, unknown> });

			await expectThrowMessage(
				() => tool.execute({ query: "opencode" }, createV2ToolContext()),
				"Missing web search model configuration"
			);
			expect(fetchMock).not.toHaveBeenCalled();
		});

		it("treats unknown V2 providers as unsupported and rejects invalid V2 input", async () => {
			const bananaEnv = await createV2Env({ options: { provider: "banana", model: "m" } });
			await expectThrowMessage(
				() => bananaEnv.tool.execute({ query: "opencode" }, createV2ToolContext()),
				'Unsupported provider "banana" for websearch_cited.'
			);

			const { tool } = await createV2Env({ options: { provider: "google", model: "gemini-2.5-flash" } });
			await expectThrowMessage(
				() => tool.execute("nope", createV2ToolContext()),
				"Invalid input: expected { query: string }."
			);
			await expectThrowMessage(
				() => tool.execute({}, createV2ToolContext()),
				"Invalid input: expected { query: string }."
			);
			await expectThrowMessage(
				() => tool.execute({ query: 123 }, createV2ToolContext()),
				"Invalid input: expected { query: string }."
			);
			expect(fetchMock).not.toHaveBeenCalled();
		});

		it("reports a missing model for a supported provider without one", async () => {
			const { tool } = await createV2Env({ options: { provider: "google", model: "  " } });

			await expectThrowMessage(
				() => tool.execute({ query: "opencode" }, createV2ToolContext()),
				"Missing websearch_cited model"
			);
			expect(fetchMock).not.toHaveBeenCalled();
		});

		it("rejects extra arguments like V1", async () => {
			const { tool } = await createV2Env({
				options: { provider: "google", model: "gemini-2.5-flash" },
				connections: { google: { type: "credential", id: "cred-1", label: "k", method: "key" } },
				credentials: { "cred-1": toV2Credential({ type: "key", key: "stored-key" }) },
			});

			await expectThrowMessage(
				() => tool.execute({ query: "sample", format: "markdown" }, createV2ToolContext()),
				"Unknown argument(s): format, only 'query' supported"
			);
			expect(fetchMock).not.toHaveBeenCalled();
		});

		it("performs an OpenRouter search with a key credential", async () => {
			fetchMock.mockResolvedValueOnce(createFetchResponse(createOpenRouterResponseBody("Router answer")));

			const { tool } = await createV2Env({
				options: { provider: "openrouter", model: "x-ai/grok-4.1-fast" },
				connections: { openrouter: { type: "credential", id: "cred-r", label: "k", method: "key" } },
				credentials: { "cred-r": toV2Credential({ type: "key", key: "router-key" }) },
			});

			const result = await tool.execute({ query: "router query" }, createV2ToolContext());

			expect(result.content).toContain("Router answer");
			expect(fetchMock).toHaveBeenCalledTimes(1);
			const headers = (fetchMock.mock.calls[0]?.[1]?.headers ?? {}) as Record<string, string>;
			expect(headers.Authorization).toBe("Bearer router-key");
		});

		it("applies V2 openai options to the request body", async () => {
			fetchMock.mockResolvedValueOnce(createFetchResponse(createOpenAIResponseBody("V2 options answer")));

			const { tool } = await createV2Env({
				options: { provider: "openai", model: "gpt-5.2", openai: { textVerbosity: "low", include: ["  ", "x"] } },
				connections: { openai: { type: "credential", id: "cred-o", label: "k", method: "oauth" } },
				credentials: {
					"cred-o": toV2Credential({
						type: "oauth",
						methodID: "oauth",
						access: "acc",
						refresh: "ref",
						expires: 9999999999,
					}),
				},
			});

			await tool.execute({ query: "v2 options query" }, createV2ToolContext());

			const [, init] = fetchMock.mock.calls[0] ?? [];
			const bodyText = typeof init?.body === "string" ? init.body : "";
			const parsed = JSON.parse(bodyText) as Record<string, unknown>;
			expect(parsed.text).toEqual({ verbosity: "low" });
			expect(parsed.include).toEqual(["x"]);
		});
	});
});

describe("truncateForError", () => {
	it("returns short text unchanged", () => {
		expect(truncateForError("boom")).toBe("boom");
		expect(truncateForError("x".repeat(8192))).toBe("x".repeat(8192));
	});

	it("truncates oversized error bodies with a suffix", () => {
		const body = "y".repeat(20 * 1024);
		const truncated = truncateForError(body);
		expect(truncated.length).toBeLessThan(9000);
		expect(truncated).toContain("...[truncated ");
		expect(truncated.startsWith("y".repeat(8192))).toBe(true);
	});
});

describe("OpenAIWebsearchClient", () => {
	let fetchMock: ReturnType<typeof vi.spyOn<typeof globalThis, "fetch">>;

	beforeEach(() => {
		fetchMock = vi.spyOn(globalThis, "fetch");
		fetchMock.mockRejectedValue(new Error("fetch mock not configured"));
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("throws when OAuth access token is blank", async () => {
		const client = createOpenAIWebsearchClient("gpt-4o-search-preview", {});

		await expectThrowMessage(
			() =>
				client.search("query", new AbortController().signal, async () => ({
					type: "oauth",
					access: "  ",
					refresh: "r",
					expires: 1,
				})),
			"Missing OpenAI OAuth access token"
		);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("throws when API key is blank", async () => {
		const client = createOpenAIWebsearchClient("gpt-4o-search-preview", {});

		await expectThrowMessage(
			() => client.search("query", new AbortController().signal, async () => ({ type: "api", key: "  " })),
			"Missing OpenAI API key"
		);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("uses the wellknown token as bearer and throws when it is blank", async () => {
		const client = createOpenAIWebsearchClient("gpt-4o-search-preview", {});

		await expectThrowMessage(
			() =>
				client.search("query", new AbortController().signal, async () => ({
					type: "wellknown",
					key: "k",
					token: "  ",
				})),
			"Missing OpenAI token"
		);
		expect(fetchMock).not.toHaveBeenCalled();

		fetchMock.mockResolvedValueOnce(createFetchResponse(createOpenAIResponseBody("Wellknown answer")));

		const result = await client.search("query", new AbortController().signal, async () => ({
			type: "wellknown",
			key: "k",
			token: "tok",
		}));

		expect(result).toContain("Wellknown answer");
		const headers = (fetchMock.mock.calls[0]?.[1]?.headers ?? {}) as Record<string, string>;
		expect(headers.Authorization).toBe("Bearer tok");
	});

	it("extracts the trimmed chatgpt account id from an OAuth access JWT", async () => {
		fetchMock.mockResolvedValueOnce(createFetchResponse(createOpenAIResponseBody("JWT answer")));

		const payload = JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "  acc-123  " } });
		const access = `header.${toBase64Url(payload)}.signature`;

		const client = createOpenAIWebsearchClient("gpt-4o-search-preview", {});
		await client.search("jwt query", new AbortController().signal, async () => ({
			type: "oauth",
			access,
			refresh: "r",
			expires: 1,
		}));

		const [url, init] = fetchMock.mock.calls[0] ?? [];
		expect(typeof url === "string" ? url : "").toContain("https://chatgpt.com/backend-api/codex/responses");
		const headers = (init?.headers ?? {}) as Record<string, string>;
		expect(headers["chatgpt-account-id"]).toBe("acc-123");
		expect(headers.originator).toBe("codex_cli_rs");
	});

	it("ignores malformed or missing account id claims", async () => {
		const claims = [
			"abc",
			"a..b",
			`header.${toBase64Url("null")}.signature`,
			`header.${toBase64Url("{}")}.signature`,
			`header.${toBase64Url(JSON.stringify({ "https://api.openai.com/auth": {} }))}.signature`,
			`header.${toBase64Url(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "   " } }))}.signature`,
			"a.!!!.b",
		];

		fetchMock.mockResolvedValue(createFetchResponse(createOpenAIResponseBody("ok")));

		const client = createOpenAIWebsearchClient("gpt-4o-search-preview", {});
		for (const access of claims) {
			fetchMock.mockClear();
			await client.search("claim query", new AbortController().signal, async () => ({
				type: "oauth",
				access,
				refresh: "r",
				expires: 1,
			}));

			const headers = (fetchMock.mock.calls[0]?.[1]?.headers ?? {}) as Record<string, string>;
			expect(headers["chatgpt-account-id"]).toBeUndefined();
			expect(headers.originator).toBe("codex_cli_rs");
		}
	});

	it("applies textVerbosity and filters include entries in the request body", async () => {
		fetchMock.mockResolvedValueOnce(createFetchResponse(createOpenAIResponseBody("Options answer")));

		const client = createOpenAIWebsearchClient("gpt-4o-search-preview", { textVerbosity: "low", include: ["  ", "x"] });
		await client.search("options query", new AbortController().signal, async () => ({ type: "api", key: "key" }));

		const [, init] = fetchMock.mock.calls[0] ?? [];
		const bodyText = typeof init?.body === "string" ? init.body : "";
		const parsed = JSON.parse(bodyText) as Record<string, unknown>;
		expect(parsed.text).toEqual({ verbosity: "low" });
		expect(parsed.include).toEqual(["x"]);
	});

	it("includes the parsed error message with a truncated request body on non-OK responses", async () => {
		fetchMock.mockResolvedValueOnce(
			createFetchResponse({ error: { message: "boom" } }, { ok: false, status: 429, statusText: "Too Many Requests" })
		);

		const client = createOpenAIWebsearchClient("gpt-4o-search-preview", {});
		try {
			await client.search("error query", new AbortController().signal, async () => ({
				type: "oauth",
				access: "acc",
				refresh: "r",
				expires: 1,
			}));
			throw new Error("Expected execute to throw");
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			expect(message).toContain("status=429");
			expect(message).toContain("error=boom");
			expect(message.length).toBeLessThan(2000);
		}
	});

	it("keeps oversized provider error bodies under the error-size limit", async () => {
		const body = "z".repeat(20 * 1024);
		fetchMock.mockResolvedValueOnce(createFetchResponse(body, { ok: false, status: 500, statusText: "Server Error" }));

		const client = createOpenAIWebsearchClient("gpt-4o-search-preview", {});
		try {
			await client.search("huge error query", new AbortController().signal, async () => ({ type: "api", key: "key" }));
			throw new Error("Expected execute to throw");
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			expect(message.length).toBeLessThan(9000);
			expect(message).toContain("...[truncated ");
			expect(message).toContain("status=500");
		}
	});

	it("retries once with a refreshed OAuth token after a 401", async () => {
		const stalePayload = JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "acc-old" } });
		const freshPayload = JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "acc-new" } });
		const stale = `header.${toBase64Url(stalePayload)}.signature`;
		const fresh = `header.${toBase64Url(freshPayload)}.signature`;

		let access = stale;
		const getAuth: GetAuth = async () => {
			const current = access;
			access = fresh;
			return { type: "oauth", access: current, refresh: "r", expires: 1 };
		};

		fetchMock
			.mockResolvedValueOnce(
				createFetchResponse(
					{ error: { message: "expired token" } },
					{ ok: false, status: 401, statusText: "Unauthorized" }
				)
			)
			.mockResolvedValueOnce(createFetchResponse(createOpenAIResponseBody("Fresh answer")));

		const client = createOpenAIWebsearchClient("gpt-4o-search-preview", {});
		const result = await client.search("retry query", new AbortController().signal, getAuth);

		expect(result).toContain("Fresh answer");
		expect(fetchMock).toHaveBeenCalledTimes(2);

		const firstHeaders = (fetchMock.mock.calls[0]?.[1]?.headers ?? {}) as Record<string, string>;
		expect(firstHeaders.Authorization).toBe(`Bearer ${stale}`);
		expect(firstHeaders["chatgpt-account-id"]).toBe("acc-old");

		const secondHeaders = (fetchMock.mock.calls[1]?.[1]?.headers ?? {}) as Record<string, string>;
		expect(secondHeaders.Authorization).toBe(`Bearer ${fresh}`);
		expect(secondHeaders["chatgpt-account-id"]).toBe("acc-new");
	});

	it("throws the 401 details when the retried OAuth request fails again", async () => {
		let access = "tok-a";
		const getAuth: GetAuth = async () => {
			const current = access;
			access = "tok-b";
			return { type: "oauth", access: current, refresh: "r", expires: 1 };
		};

		fetchMock.mockResolvedValue(
			createFetchResponse(
				{ error: { message: "still unauthorized" } },
				{ ok: false, status: 401, statusText: "Unauthorized" }
			)
		);

		const client = createOpenAIWebsearchClient("gpt-4o-search-preview", {});
		await expectThrowMessage(
			() => client.search("double 401 query", new AbortController().signal, getAuth),
			"status=401"
		);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("does not retry API key auth on a 401", async () => {
		fetchMock.mockResolvedValueOnce(
			createFetchResponse({ error: { message: "bad key" } }, { ok: false, status: 401, statusText: "Unauthorized" })
		);

		const client = createOpenAIWebsearchClient("gpt-4o-search-preview", {});
		await expectThrowMessage(
			() => client.search("api 401 query", new AbortController().signal, async () => ({ type: "api", key: "key" })),
			"status=401"
		);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("reports status and url when the error body cannot be read", async () => {
		fetchMock.mockResolvedValueOnce({
			ok: false,
			status: 500,
			statusText: "Server Error",
			headers: new Headers(),
			text: async () => {
				throw new Error("read failed");
			},
			json: async () => {
				throw new Error("read failed");
			},
		} as unknown as Response);

		const client = createOpenAIWebsearchClient("gpt-4o-search-preview", {});
		try {
			await client.search("unreadable query", new AbortController().signal, async () => ({ type: "api", key: "key" }));
			throw new Error("Expected execute to throw");
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			expect(message).toContain("status=500");
			expect(message).toContain("url=https://api.openai.com/v1/responses");
			expect(message).not.toContain("responseBody=");
		}
	});

	it("parses SSE responses", async () => {
		const sse = [
			'data: {"type":"response.created","response":{}}',
			'data: {"type":"response.completed","response":{"output":[{"type":"message","content":[{"type":"output_text","text":"Streamed answer"}]}]}}',
			"data: [DONE]",
			"event: junk",
			"data: {not json",
		].join("\n");

		fetchMock.mockResolvedValueOnce(createTextResponse(sse));

		const client = createOpenAIWebsearchClient("gpt-4o-search-preview", {});
		const result = await client.search("sse query", new AbortController().signal, async () => ({
			type: "api",
			key: "key",
		}));

		expect(result).toBe("Streamed answer");
	});

	it("surfaces the error event when the stream ends without a completed response", async () => {
		const sse = [
			'data: {"type":"response.created","response":{}}',
			'data: {"type":"error","code":"server_error","message":"boom"}',
			"data: [DONE]",
		].join("\n");

		fetchMock.mockResolvedValueOnce(createTextResponse(sse));

		const client = createOpenAIWebsearchClient("gpt-4o-search-preview", {});
		await expectThrowMessage(
			() => client.search("sse error query", new AbortController().signal, async () => ({ type: "api", key: "key" })),
			"boom"
		);
	});

	it("surfaces response.failed details when the stream fails", async () => {
		const sse = ['data: {"type":"response.failed","response":{"error":{"message":"policy"}}}'].join("\n");

		fetchMock.mockResolvedValueOnce(createTextResponse(sse));

		const client = createOpenAIWebsearchClient("gpt-4o-search-preview", {});
		await expectThrowMessage(
			() => client.search("sse failed query", new AbortController().signal, async () => ({ type: "api", key: "key" })),
			"policy"
		);
	});

	it("throws when the body text is not JSON or SSE", async () => {
		fetchMock.mockResolvedValueOnce(createTextResponse("{not json"));

		const client = createOpenAIWebsearchClient("gpt-4o-search-preview", {});
		await expectThrowMessage(
			() => client.search("garbage query", new AbortController().signal, async () => ({ type: "api", key: "key" })),
			"Failed to parse JSON"
		);
	});

	it("returns the fallback message for an empty body", async () => {
		fetchMock.mockResolvedValueOnce(createTextResponse(""));

		const client = createOpenAIWebsearchClient("gpt-4o-search-preview", {});
		const result = await client.search("empty query", new AbortController().signal, async () => ({
			type: "api",
			key: "key",
		}));

		expect(result).toBe('Web search completed for "empty query", but no results were returned.');
	});

	it("concatenates plain string and value-wrapped output text parts", async () => {
		fetchMock.mockResolvedValueOnce(
			createFetchResponse({
				output: [
					{
						role: "assistant",
						content: [
							{ type: "output_text", text: "A" },
							{ type: "output_text", text: { value: "B" } },
						],
					},
				],
			})
		);

		const client = createOpenAIWebsearchClient("gpt-4o-search-preview", {});
		const result = await client.search("parts query", new AbortController().signal, async () => ({
			type: "api",
			key: "key",
		}));

		expect(result).toBe("AB");
	});

	it("validates model, query, and auth", async () => {
		await expectThrowMessage(async () => createOpenAIWebsearchClient("  ", {}), "Invalid OpenAI web search model");

		const client = createOpenAIWebsearchClient("gpt-4o-search-preview", {});
		const signal = new AbortController().signal;
		await expectThrowMessage(
			() => client.search("   ", signal, async () => ({ type: "api", key: "key" })),
			"Query must not be empty"
		);
		await expectThrowMessage(
			() => client.search("query", signal, async () => undefined),
			'Missing auth for provider "openai"'
		);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("forwards the abort signal and propagates abort rejections", async () => {
		const controller = new AbortController();
		fetchMock.mockResolvedValueOnce(createFetchResponse(createOpenAIResponseBody("Abort answer")));

		const client = createOpenAIWebsearchClient("gpt-4o-search-preview", {});
		await client.search("abort query", controller.signal, async () => ({ type: "api", key: "key" }));

		expect(fetchMock.mock.calls[0]?.[1]?.signal).toBe(controller.signal);

		const abortError = new Error("The operation was aborted");
		abortError.name = "AbortError";
		fetchMock.mockRejectedValueOnce(abortError);

		try {
			await client.search("abort query", controller.signal, async () => ({ type: "api", key: "key" }));
			throw new Error("Expected execute to throw");
		} catch (error) {
			expect(error).toBe(abortError);
		}
	});
});

describe("OpenRouterWebsearchClient", () => {
	let fetchMock: ReturnType<typeof vi.spyOn<typeof globalThis, "fetch">>;

	beforeEach(() => {
		fetchMock = vi.spyOn(globalThis, "fetch");
		fetchMock.mockRejectedValue(new Error("fetch mock not configured"));
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("throws when auth is not an API key", async () => {
		const client = createOpenRouterWebsearchClient("openrouter/auto");

		await expectThrowMessage(
			() =>
				client.search("query", new AbortController().signal, async () => ({
					type: "oauth",
					access: "acc",
					refresh: "r",
					expires: 1,
				})),
			"OpenRouter only supports API key authentication"
		);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("throws when API key is blank", async () => {
		const client = createOpenRouterWebsearchClient("openrouter/auto");

		await expectThrowMessage(
			() => client.search("query", new AbortController().signal, async () => ({ type: "api", key: "  " })),
			"Missing OpenRouter API key"
		);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("returns the fallback message when the payload has no usable text", async () => {
		const client = createOpenRouterWebsearchClient("openrouter/auto");
		const getAuth: GetAuth = async () => ({ type: "api", key: "key" });

		fetchMock.mockResolvedValueOnce(createFetchResponse(null));
		expect(await client.search("null query", new AbortController().signal, getAuth)).toBe(
			'Web search completed for "null query", but no results were returned.'
		);

		fetchMock.mockResolvedValueOnce(createFetchResponse(42));
		expect(await client.search("number query", new AbortController().signal, getAuth)).toBe(
			'Web search completed for "number query", but no results were returned.'
		);

		fetchMock.mockResolvedValueOnce(createFetchResponse({ output_text: "   " }));
		expect(await client.search("blank query", new AbortController().signal, getAuth)).toBe(
			'Web search completed for "blank query", but no results were returned.'
		);
	});

	it("walks the output array for message output_text parts", async () => {
		const client = createOpenRouterWebsearchClient("openrouter/auto");
		const getAuth: GetAuth = async () => ({ type: "api", key: "key" });

		fetchMock.mockResolvedValueOnce(
			createFetchResponse({
				output: [{ type: "message", content: [{ type: "output_text", text: "A" }] }],
			})
		);
		expect(await client.search("walk query", new AbortController().signal, getAuth)).toBe("A");

		fetchMock.mockResolvedValueOnce(
			createFetchResponse({
				output: [
					{ type: "reasoning", content: [{ type: "output_text", text: "ignored" }] },
					{ type: "message", content: "not-an-array" },
					{ type: "message", content: [{ type: "summary", text: "ignored" }] },
					{ type: "message", content: [{ type: "output_text" }] },
				],
			})
		);
		expect(await client.search("invalid parts query", new AbortController().signal, getAuth)).toBe(
			'Web search completed for "invalid parts query", but no results were returned.'
		);
	});

	it("reports status, url, request, and response body on non-OK responses", async () => {
		fetchMock.mockResolvedValueOnce(
			createFetchResponse({ error: "payment required" }, { ok: false, status: 402, statusText: "Payment Required" })
		);

		const client = createOpenRouterWebsearchClient("openrouter/auto");
		try {
			await client.search("error query", new AbortController().signal, async () => ({ type: "api", key: "key" }));
			throw new Error("Expected execute to throw");
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			expect(message).toContain("status=402");
			expect(message).toContain("url=https://openrouter.ai/api/v1/responses");
			expect(message).toContain("requestBody=");
			expect(message).toContain("responseBody=");
		}

		fetchMock.mockResolvedValueOnce({
			ok: false,
			status: 402,
			statusText: "Payment Required",
			headers: new Headers(),
			text: async () => {
				throw new Error("read failed");
			},
			json: async () => {
				throw new Error("read failed");
			},
		} as unknown as Response);

		try {
			await client.search("unreadable query", new AbortController().signal, async () => ({ type: "api", key: "key" }));
			throw new Error("Expected execute to throw");
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			expect(message).toContain("status=402");
			expect(message).not.toContain("responseBody=");
		}
	});

	it("validates model, query, and auth", async () => {
		await expectThrowMessage(async () => createOpenRouterWebsearchClient("  "), "Invalid OpenRouter web search model");

		const client = createOpenRouterWebsearchClient("openrouter/auto");
		const signal = new AbortController().signal;
		await expectThrowMessage(
			() => client.search("   ", signal, async () => ({ type: "api", key: "key" })),
			"Query must not be empty"
		);
		await expectThrowMessage(
			() => client.search("query", signal, async () => undefined),
			'Missing auth for provider "openrouter"'
		);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("forwards the abort signal and propagates abort rejections", async () => {
		const controller = new AbortController();
		fetchMock.mockResolvedValueOnce(createFetchResponse({ output_text: "Router abort answer" }));

		const client = createOpenRouterWebsearchClient("openrouter/auto");
		await client.search("abort query", controller.signal, async () => ({ type: "api", key: "key" }));

		expect(fetchMock.mock.calls[0]?.[1]?.signal).toBe(controller.signal);

		const abortError = new Error("The operation was aborted");
		abortError.name = "AbortError";
		fetchMock.mockRejectedValueOnce(abortError);

		try {
			await client.search("abort query", controller.signal, async () => ({ type: "api", key: "key" }));
			throw new Error("Expected execute to throw");
		} catch (error) {
			expect(error).toBe(abortError);
		}
	});
});

type CandidateInput = NonNullable<WebSearchGenerateContentResponse["candidates"]>[number];

async function expectThrowMessage(fn: () => Promise<unknown>, match: string) {
	try {
		await fn();
		throw new Error("Expected function to throw");
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		expect(message).toContain(match);
	}
}

type Hooks = Awaited<ReturnType<Plugin>>;

type Tool = {
	description: string;
	execute: (args: unknown, context: unknown) => Promise<string>;
};

function isTool(value: unknown): value is Tool {
	if (!value || typeof value !== "object") {
		return false;
	}
	const execute = (value as Record<string, unknown>).execute;
	return typeof execute === "function";
}

function createPluginInput(): PluginInput {
	return {} as PluginInput;
}

async function createEnv(config?: Config): Promise<{ hooks: Hooks[]; tool: Tool }> {
	const set = indexModule.createWebsearchCitedPlugins();
	const input = createPluginInput();
	const hooks: Hooks[] = [await set.plugin(input), await set.googlePlugin(input), await set.openPlugin(input)];

	if (config) {
		await applyConfig(hooks, config);
	}

	const tool = findTool(hooks, "websearch_cited");
	if (!tool) {
		throw new Error('Tool "websearch_cited" not registered');
	}

	return { hooks, tool };
}

async function applyConfig(hooks: Hooks[], config: Config): Promise<void> {
	for (const hook of hooks) {
		const configHook = (hook as Record<string, unknown>).config;
		if (typeof configHook === "function") {
			await (configHook as (c: Config) => Promise<unknown>)(config);
		}
	}
}

type V2Context = V2PluginModule.Context;
type V2Plugin = V2PluginModule.Plugin;
type ConnectionInfo = Parameters<V2Context["integration"]["connection"]["resolve"]>[0];
type CredentialValue = NonNullable<Awaited<ReturnType<V2Context["integration"]["connection"]["resolve"]>>>;

type V2ToolInput = {
	type: string;
	properties: { query: { type: string; description?: string } };
	required: string[];
	additionalProperties: boolean;
};

type V2Tool = {
	name: string;
	description: string;
	input: V2ToolInput;
	execute: (input: unknown, context: unknown) => Promise<{ content: string }>;
};

function isV2Entry(value: unknown): value is V2Plugin {
	return Boolean(value && typeof value === "object" && typeof (value as Record<string, unknown>).setup === "function");
}

const HOOKS_KEYS: ReadonlySet<string> = new Set([
	"event",
	"config",
	"tool",
	"auth",
	"chat.message",
	"chat.params",
	"permission.ask",
	"tool.execute.before",
	"tool.execute.after",
	"experimental.text.complete",
]);

function isHooksShaped(value: unknown): boolean {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return false;
	}
	const keys = Object.keys(value);
	return keys.length > 0 && keys.every((key) => HOOKS_KEYS.has(key));
}

function toV2Credential(value: Record<string, unknown>): CredentialValue {
	return value as CredentialValue;
}

type V2EnvInput = {
	options?: Record<string, unknown>;
	connections?: Record<string, ConnectionInfo | undefined>;
	credentials?: Record<string, CredentialValue | undefined>;
};

type V2EditorStub = {
	list: () => (V2Tool & { id: string })[];
	get: () => undefined;
	namespace: () => void;
	update: () => void;
	remove: () => void;
	add: (tool: V2Tool) => void;
};

function createV2Context(input: V2EnvInput): { context: V2Context; tools: Map<string, V2Tool> } {
	const tools = new Map<string, V2Tool>();
	const editor: V2EditorStub = {
		list: () => [],
		get: () => undefined,
		namespace: () => {},
		update: () => {},
		remove: () => {},
		add: (tool: V2Tool) => {
			tools.set(tool.name, tool);
		},
	};
	const context = {
		options: input.options ?? {},
		tool: {
			transform: async (cb: (editor: V2EditorStub) => void) => {
				cb(editor);
				return { dispose: async () => {} };
			},
		},
		integration: {
			connection: {
				active: async (id: string) => input.connections?.[id],
				resolve: async (connection: ConnectionInfo) => {
					const credentialId = connection.type === "credential" ? connection.id : undefined;
					return credentialId ? input.credentials?.[credentialId] : undefined;
				},
			},
		},
	} as unknown as V2Context;
	return { context, tools };
}

async function createV2Env(input: V2EnvInput): Promise<{ plugin: V2Plugin; tool: V2Tool }> {
	const { context, tools } = createV2Context(input);
	const v2Entry = indexModule.default;
	if (!isV2Entry(v2Entry)) {
		throw new Error("Default export has no V2 setup function");
	}
	await v2Entry.setup(context);
	const tool = tools.get("websearch_cited");
	if (!tool) {
		throw new Error('Tool "websearch_cited" not registered');
	}
	return { plugin: v2Entry, tool };
}

function createV2ToolContext(signal?: AbortSignal) {
	const controller = new AbortController();
	return {
		sessionID: "session",
		messageID: "message",
		agent: "agent",
		id: "call",
		signal: signal ?? controller.signal,
		progress: async () => {},
	};
}

function findAuthHook(hooks: Hooks[], providerID: string): Hooks | undefined {
	for (const hook of hooks) {
		const auth = (hook as Record<string, unknown>).auth;
		if (!auth || typeof auth !== "object") {
			continue;
		}
		if ((auth as Record<string, unknown>).provider === providerID) {
			return hook;
		}
	}
	return undefined;
}

async function invokeAuthLoader(hooks: Hooks[], providerID: string, auth: ProviderAuth): Promise<void> {
	const hook = findAuthHook(hooks, providerID);
	const authRecord = (hook as Record<string, unknown> | undefined)?.auth;
	const loader = (authRecord as Record<string, unknown> | undefined)?.loader;
	if (typeof loader !== "function") {
		return;
	}

	await (loader as (g: () => Promise<ProviderAuth>, p: Provider) => Promise<unknown>)(
		() => Promise.resolve(auth),
		{} as Provider
	);
}

function findTool(hooks: Hooks[], name: string): Tool | undefined {
	let found: unknown;
	for (const hook of hooks) {
		const tool = (hook as Record<string, unknown>).tool;
		if (!tool || typeof tool !== "object") {
			continue;
		}

		const candidate = (tool as Record<string, unknown>)[name];
		if (!candidate) {
			continue;
		}

		if (found) {
			throw new Error(`Tool "${name}" registered multiple times`);
		}

		found = candidate;
	}

	if (!isTool(found)) {
		return undefined;
	}

	return found;
}

function createResponse(candidate: CandidateInput): WebSearchGenerateContentResponse {
	return {
		candidates: [candidate],
	};
}

function createFetchResponse(body: unknown, init?: Partial<Pick<Response, "ok" | "status" | "statusText">>): Response {
	return {
		ok: init?.ok ?? true,
		status: init?.status ?? 200,
		statusText: init?.statusText ?? "OK",
		json: () => Promise.resolve(body),
		text: () => Promise.resolve(JSON.stringify(body)),
	} as Response;
}

function createTextResponse(text: string, init?: Partial<Pick<Response, "ok" | "status" | "statusText">>): Response {
	return {
		ok: init?.ok ?? true,
		status: init?.status ?? 200,
		statusText: init?.statusText ?? "OK",
		headers: new Headers({ "content-type": "text/plain" }),
		text: async () => text,
		json: async () => JSON.parse(text),
	} as Response;
}

function toBase64Url(value: string): string {
	return Buffer.from(value, "utf8").toString("base64url");
}

function createOpenAIResponseBody(text: string): unknown {
	return {
		output: [
			{
				role: "assistant",
				content: [
					{
						type: "output_text",
						text: {
							value: text,
						},
					},
				],
			},
		],
	};
}

function createOpenRouterResponseBody(text: string): unknown {
	return {
		output_text: text,
	};
}

function createToolContext(signal?: AbortSignal) {
	const controller = new AbortController();
	return {
		sessionID: "session",
		messageID: "message",
		agent: "agent",
		abort: signal ?? controller.signal,
	};
}
