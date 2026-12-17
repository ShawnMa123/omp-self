import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Agent } from "@oh-my-pi/pi-agent-core";
import { type FetchImpl, type Model, streamSimple, wrapFetchWithEgressGuard } from "@oh-my-pi/pi-ai";
import { streamAnthropic, streamGoogle } from "@oh-my-pi/pi-ai/providers/register-builtins";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { litellmModelManagerOptions } from "@oh-my-pi/pi-catalog/provider-models/openai-compat";
import { Settings } from "../src/config/settings";
import { GrepTool } from "../src/tools/grep";
import { ReadTool } from "../src/tools/read";
import type { ToolSession } from "../src/tools/registry";

function sseResponse(frames: readonly string[]): Response {
	return new Response(frames.join(""), {
		status: 200,
		headers: { "content-type": "text/event-stream; charset=utf-8" },
	});
}

function createToolSession(cwd: string): ToolSession {
	return {
		cwd,
		hasUI: false,
		settings: Settings.isolated(),
		getSessionFile: () => null,
		getSessionSpawns: () => "*",
	};
}

describe("LiteLLM offline intranet end-to-end", () => {
	let tempDir: string;
	let fixtureFile: string;
	let server: Bun.Server<undefined>;
	let baseUrl: string;
	let requestedUrls: string[];
	let guardedFetch: FetchImpl;
	let chatCalls: number;
	let responsesCalls: number;

	beforeEach(async () => {
		tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "kcode-litellm-e2e-"));
		fixtureFile = path.join(tempDir, "intranet-secret.txt");
		await Bun.write(fixtureFile, "line1: hello\nline2: KCODE_INTRANET_TOKEN_42\n");

		requestedUrls = [];
		chatCalls = 0;
		responsesCalls = 0;

		server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			async fetch(req) {
				const url = new URL(req.url);
				if (req.method === "GET" && url.pathname === "/v1/models") {
					return Response.json({
						object: "list",
						data: [
							{ id: "deepseek/deepseek-chat", object: "model", owned_by: "deepseek" },
							{ id: "openai/gpt-5", object: "model", owned_by: "openai" },
						],
					});
				}
				if (req.method === "GET" && (url.pathname === "/model/info" || url.pathname === "/v1/model/info")) {
					return Response.json({
						data: [
							{
								model_name: "deepseek/deepseek-chat",
								litellm_params: { model: "deepseek/deepseek-chat" },
								model_info: { max_input_tokens: 128000, max_output_tokens: 8192, mode: "chat" },
							},
							{
								model_name: "openai/gpt-5",
								litellm_params: { model: "openai/gpt-5" },
								model_info: { max_input_tokens: 200000, max_output_tokens: 16384, mode: "responses" },
							},
						],
					});
				}
				if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
					chatCalls += 1;
					const body = (await req.json()) as { messages?: Array<{ role?: string; content?: unknown }> };
					const toolMsg = (body.messages ?? []).find(m => m.role === "tool");
					if (!toolMsg) {
						const toolArgs = JSON.stringify({ path: "intranet-secret.txt" });
						return sseResponse([
							`data: ${JSON.stringify({
								id: "chatcmpl-1",
								object: "chat.completion.chunk",
								created: 1700000000,
								model: "deepseek/deepseek-chat",
								choices: [
									{
										index: 0,
										delta: {
											role: "assistant",
											tool_calls: [
												{
													index: 0,
													id: "call_read_1",
													type: "function",
													function: { name: "read", arguments: "" },
												},
											],
										},
										finish_reason: null,
									},
								],
							})}\n\n`,
							`data: ${JSON.stringify({
								id: "chatcmpl-1",
								object: "chat.completion.chunk",
								created: 1700000000,
								model: "deepseek/deepseek-chat",
								choices: [
									{
										index: 0,
										delta: {
											tool_calls: [{ index: 0, function: { arguments: toolArgs } }],
										},
										finish_reason: null,
									},
								],
							})}\n\n`,
							`data: ${JSON.stringify({
								id: "chatcmpl-1",
								object: "chat.completion.chunk",
								created: 1700000000,
								model: "deepseek/deepseek-chat",
								choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
								usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
							})}\n\n`,
							"data: [DONE]\n\n",
						]);
					}
					const toolText = typeof toolMsg.content === "string" ? toolMsg.content : JSON.stringify(toolMsg.content);
					const found = toolText.includes("KCODE_INTRANET_TOKEN_42");
					const reply = found ? "CHAT_VERIFIED: KCODE_INTRANET_TOKEN_42" : "CHAT_MISSING_TOKEN";
					return sseResponse([
						`data: ${JSON.stringify({
							id: "chatcmpl-2",
							object: "chat.completion.chunk",
							created: 1700000001,
							model: "deepseek/deepseek-chat",
							choices: [{ index: 0, delta: { role: "assistant", content: reply }, finish_reason: null }],
						})}\n\n`,
						`data: ${JSON.stringify({
							id: "chatcmpl-2",
							object: "chat.completion.chunk",
							created: 1700000001,
							model: "deepseek/deepseek-chat",
							choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
							usage: { prompt_tokens: 40, completion_tokens: 12, total_tokens: 52 },
						})}\n\n`,
						"data: [DONE]\n\n",
					]);
				}
				if (req.method === "POST" && url.pathname === "/v1/responses") {
					responsesCalls += 1;
					const body = (await req.json()) as { input?: Array<{ type?: string; output?: unknown }> };
					const toolOutput = (body.input ?? []).find(item => item.type === "function_call_output");
					if (!toolOutput) {
						const args = JSON.stringify({ pattern: "KCODE_INTRANET_TOKEN_42" });
						const fcItem = {
							type: "function_call",
							id: "fc_grep_1",
							call_id: "call_grep_1",
							name: "grep",
							arguments: args,
							status: "completed",
						};
						return sseResponse(
							[
								{ type: "response.created", response: { id: "resp_1" } },
								{
									type: "response.output_item.added",
									output_index: 0,
									item: { ...fcItem, arguments: "", status: "in_progress" },
								},
								{
									type: "response.function_call_arguments.delta",
									output_index: 0,
									item_id: fcItem.id,
									delta: args,
								},
								{ type: "response.output_item.done", output_index: 0, item: fcItem },
								{
									type: "response.completed",
									response: {
										id: "resp_1",
										status: "completed",
										output: [fcItem],
										usage: { input_tokens: 25, output_tokens: 12, total_tokens: 37 },
									},
								},
							].map(evt => `data: ${JSON.stringify(evt)}\n\n`),
						);
					}
					const outText =
						typeof toolOutput.output === "string" ? toolOutput.output : JSON.stringify(toolOutput.output);
					const reply = outText.includes("KCODE_INTRANET_TOKEN_42")
						? "RESPONSES_VERIFIED: KCODE_INTRANET_TOKEN_42"
						: "RESPONSES_MISSING_TOKEN";
					const msgItem = {
						type: "message",
						id: "msg_resp_2",
						role: "assistant",
						status: "completed",
						content: [{ type: "output_text", text: reply, annotations: [] }],
					};
					return sseResponse(
						[
							{ type: "response.created", response: { id: "resp_2" } },
							{
								type: "response.output_item.added",
								output_index: 0,
								item: { ...msgItem, status: "in_progress", content: [] },
							},
							{
								type: "response.content_part.added",
								output_index: 0,
								content_index: 0,
								part: { type: "output_text", text: "", annotations: [] },
							},
							{
								type: "response.output_text.delta",
								output_index: 0,
								content_index: 0,
								delta: reply,
							},
							{ type: "response.output_item.done", output_index: 0, item: msgItem },
							{
								type: "response.completed",
								response: {
									id: "resp_2",
									status: "completed",
									output: [msgItem],
									usage: { input_tokens: 50, output_tokens: 14, total_tokens: 64 },
								},
							},
						].map(evt => `data: ${JSON.stringify(evt)}\n\n`),
					);
				}
				return new Response("Not Found", { status: 404 });
			},
		});

		baseUrl = `http://127.0.0.1:${server.port}/v1`;
		const trackingFetch: FetchImpl = (input, init) => {
			const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			requestedUrls.push(href);
			return fetch(input, init);
		};
		guardedFetch = wrapFetchWithEgressGuard(trackingFetch);
	});

	afterEach(async () => {
		server.stop(true);
		await fs.rm(tempDir, { recursive: true, force: true });
	});

	it("discovers LiteLLM models offline with zero models.dev requests and routes chat vs responses APIs", async () => {
		const opts = litellmModelManagerOptions({
			baseUrl,
			apiKey: "sk-local-litellm",
			fetch: guardedFetch,
		});
		expect(opts.fetchDynamicModels).toBeDefined();
		const discovered = await opts.fetchDynamicModels!();
		expect(discovered).not.toBeNull();

		const byId = new Map((discovered ?? []).map(m => [m.id, m]));
		expect(byId.get("deepseek/deepseek-chat")?.api).toBe("openai-completions");
		expect(byId.get("openai/gpt-5")?.api).toBe("openai-responses");

		// Confirm every single network request stayed on loopback and never touched models.dev / stencil.so
		expect(requestedUrls.length).toBeGreaterThan(0);
		for (const u of requestedUrls) {
			const parsed = new URL(u);
			expect(parsed.hostname).toBe("127.0.0.1");
			expect(u).not.toContain("models.dev");
			expect(u).not.toContain("stencil.so");
		}
	});

	it("completes streaming + real ReadTool loop over LiteLLM /v1/chat/completions", async () => {
		const session = createToolSession(tempDir);
		const readTool = new ReadTool(session);
		const model: Model<"openai-completions"> = buildModel({
			id: "deepseek/deepseek-chat",
			name: "DeepSeek Chat",
			api: "openai-completions",
			provider: "litellm",
			baseUrl,
			reasoning: false,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 128000,
			maxTokens: 8192,
		});

		const agent = new Agent({
			initialState: {
				systemPrompt: ["You are kcode."],
				model,
				tools: [readTool],
			},
			getApiKey: async () => "sk-local-litellm",
			streamFn: (m, ctx, options) => streamSimple(m, ctx, { ...options, fetch: guardedFetch }),
		});

		await agent.prompt("Read intranet-secret.txt and report the token.");
		expect(chatCalls).toBe(2);

		const lastAssistant = [...agent.state.messages].reverse().find(m => m.role === "assistant");
		expect(lastAssistant).toBeDefined();
		const text =
			lastAssistant?.role === "assistant"
				? lastAssistant.content
						.filter(b => b.type === "text")
						.map(b => b.text)
						.join("")
				: "";
		expect(text).toContain("CHAT_VERIFIED: KCODE_INTRANET_TOKEN_42");
	});

	it("completes streaming + real GrepTool loop over LiteLLM /v1/responses", async () => {
		const session = createToolSession(tempDir);
		const grepTool = new GrepTool(session);
		const model: Model<"openai-responses"> = buildModel({
			id: "openai/gpt-5",
			name: "GPT-5 via LiteLLM",
			api: "openai-responses",
			provider: "litellm",
			baseUrl,
			reasoning: false,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 200000,
			maxTokens: 16384,
		});

		const agent = new Agent({
			initialState: {
				systemPrompt: ["You are kcode."],
				model,
				tools: [grepTool],
			},
			getApiKey: async () => "sk-local-litellm",
			streamFn: (m, ctx, options) => streamSimple(m, ctx, { ...options, fetch: guardedFetch }),
		});

		await agent.prompt("Grep for KCODE_INTRANET_TOKEN_42.");
		expect(responsesCalls).toBe(2);

		const lastAssistant = [...agent.state.messages].reverse().find(m => m.role === "assistant");
		expect(lastAssistant).toBeDefined();
		const text =
			lastAssistant?.role === "assistant"
				? lastAssistant.content
						.filter(b => b.type === "text")
						.map(b => b.text)
						.join("")
				: "";
		expect(text).toContain("RESPONSES_VERIFIED: KCODE_INTRANET_TOKEN_42");
	});

	it("rejects disabled cloud providers immediately offline", async () => {
		const dummyAnthropic: Model<"anthropic-messages"> = buildModel({
			id: "claude-sonnet-4-5",
			name: "Claude",
			api: "anthropic-messages",
			provider: "anthropic",
			baseUrl: "https://api.anthropic.com",
			reasoning: false,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 200000,
			maxTokens: 8192,
		});
		const dummyGoogle: Model<"google-generative-ai"> = buildModel({
			id: "gemini-2.5-pro",
			name: "Gemini",
			api: "google-generative-ai",
			provider: "google",
			baseUrl: "https://generativelanguage.googleapis.com",
			reasoning: false,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 200000,
			maxTokens: 8192,
		});

		const anthropicRes = await streamAnthropic(dummyAnthropic, { messages: [] }, {}).result();
		expect(anthropicRes.stopReason).toBe("error");
		expect(anthropicRes.errorMessage).toContain("disabled in kcode offline/intranet build");

		const googleRes = await streamGoogle(dummyGoogle, { messages: [] }, {}).result();
		expect(googleRes.stopReason).toBe("error");
		expect(googleRes.errorMessage).toContain("disabled in kcode offline/intranet build");
		expect(requestedUrls).toHaveLength(0);
	});
});
