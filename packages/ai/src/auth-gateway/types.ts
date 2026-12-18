import type { Effort } from "@oh-my-pi/pi-catalog/effort";
import type { AuthGatewayClient } from "./clients";
import type {
	AssistantMessage,
	AssistantMessageEventStream,
	CacheRetention,
	Context,
	WireApiResponseInclude,
	ReasoningSummary,
	ServiceTier,
	TokenTaskBudget,
} from "../types";

/**
 * Wire types for the omp auth-gateway.
 *
 * The gateway sits between unauthenticated clients (containerized omp,
 * llm-git, …) and the broker. It accepts provider-format HTTP requests
 * (WireApi chat-completions / MsgWire messages / WireApi Responses),
 * dispatches them through pi-ai's `streamSimple()`, and translates the
 * canonical event stream back to the matching wire format. The gateway
 * injects `Authorization` server-side so clients never see access tokens.
 */

/** Default bind. Loopback-only — front with reverse proxy for remote access. */
export const DEFAULT_AUTH_GATEWAY_BIND = "127.0.0.1:4000";

export type AuthGatewayToolChoice = "auto" | "none" | "required" | { name: string } | { type: "computer" };

export interface AuthGatewayParsedRequestOptions {
	// ── Sampling ──────────────────────────────────────────────────────────
	maxOutputTokens?: number;
	temperature?: number;
	topP?: number;
	topK?: number;
	/** WireApi nucleus-min sampling (`min_p`). */
	minP?: number;
	/** MsgWire `stop_sequences` / WireApi `stop`. */
	stopSequences?: string[];
	/** WireApi `presence_penalty`. */
	presencePenalty?: number;
	/** WireApi `frequency_penalty`. */
	frequencyPenalty?: number;
	/** OpenRouter / vLLM `repetition_penalty`. */
	repetitionPenalty?: number;
	/** WireApi deterministic-sampling `seed`. */
	seed?: number;
	/** WireApi `logit_bias` map (token id → bias). */
	logitBias?: Record<string, number>;
	/** WireApi `response_format` (text | json_object | json_schema). Opaque passthrough. */
	responseFormat?: unknown;

	// ── Tools ─────────────────────────────────────────────────────────────
	toolChoice?: AuthGatewayToolChoice;
	/** WireApi `parallel_tool_calls`. */
	parallelToolCalls?: boolean;
	/** WireApi Responses fields requested in the response payload. */
	include?: WireApiResponseInclude[];
	// ── Reasoning ─────────────────────────────────────────────────────────
	/** Effort-level reasoning request (WireApi Responses / Chat `reasoning_effort`). */
	reasoning?: Effort;
	/** Force-disable reasoning (MsgWire `thinking: { type: "disabled" }`). */
	disableReasoning?: boolean;
	/**
	 * Preserve an explicit wire-level reasoning-off request through providers
	 * that distinguish it from the generic disable hint.
	 */
	forceReasoningOff?: boolean;
	/**
	 * Explicit MsgWire `thinking.budget_tokens`. Mirrors Rust's
	 * `resolve_thinking_budget`: pins onto whichever effort the client
	 * requested (defaulting to High when unspecified). Preferred over the
	 * removed legacy single-number `thinkingBudget` for new code.
	 */
	explicitThinkingBudgetTokens?: number;
	/** Per-effort thinking budget map. */
	thinkingBudgets?: Partial<Record<Effort, number>>;
	/** Suppress the provider's reasoning summary stream. */
	hideThinkingSummary?: boolean;
	/** Explicit WireApi Responses summary preference, even without an effort. */
	reasoningSummary?: ReasoningSummary;
	/** MsgWire `output_config.task_budget` advisory loop budget. */
	taskBudget?: TokenTaskBudget;
	/** MsgWire preserved-thinking behavior for a changed conversation prefix. */
	msgwirePrefixMismatchBehavior?: "drop_block" | "error";

	// ── Service / routing ─────────────────────────────────────────────────
	/** WireApi service tier (auto|default|flex|scale|priority). */
	serviceTier?: ServiceTier;
	/** Cache retention hint derived from inbound `cache_control` markers. */
	cacheRetention?: CacheRetention;
	/** WireApi Responses `prompt_cache_key`; also seeds provider routing when no separate session id exists. */
	promptCacheKey?: string;
	/** WireApi Responses `previous_response_id` for response chaining. */
	previousResponseId?: string;
	/** WireApi / abuse-tracking `user` field. */
	user?: string;

	// ── Passthrough ───────────────────────────────────────────────────────
	/**
	 * Provider-specific metadata. MsgWire uses `metadata.user_id`; OpenRouter
	 * carries routing hints; xAI uses `search_parameters`; WireApi accepts a
	 * free-form bag. The gateway forwards as-is.
	 */
	metadata?: Record<string, unknown>;
	/** MsgWire User Profile attribution from the inbound request header. */
	userProfileId?: string;
	/**
	 * Captured allow-listed passthrough headers (msgwire-beta,
	 * msgwire-version, wireapi-organization, wireapi-project, wireapi-beta,
	 * x-stainless-*). Keys are lowercased.
	 */
	headers?: Record<string, string>;
	/**
	 * Escape hatch for provider-specific request controls that don't yet have a
	 * first-class field. Prefer adding a typed field over widening this.
	 */
	extra?: Record<string, unknown>;
}

export interface AuthGatewayParsedRequest {
	modelId: string;
	context: Context;
	stream: boolean;
	options: AuthGatewayParsedRequestOptions;
}

export interface AuthGatewayStreamControl {
	/** Gateway request signal. Encoders stop producing frames when it aborts. */
	signal?: AbortSignal;
	/** Called when the HTTP response body is cancelled by the client. */
	onCancel?: (reason?: unknown) => void;
}

export interface AuthGatewayFormatModule {
	parseRequest(body: unknown, headers?: Headers): AuthGatewayParsedRequest;
	encodeResponse(message: AssistantMessage, requestedModelId: string): Record<string, unknown>;
	encodeStream(
		events: AssistantMessageEventStream,
		requestedModelId: string,
		options?: AuthGatewayParsedRequestOptions,
		control?: AuthGatewayStreamControl,
	): ReadableStream<Uint8Array>;
	/**
	 * Emit a protocol-specific error envelope. WireApi returns
	 * `{ error: { message, type } }`; MsgWire returns
	 * `{ type: "error", error: { type, message } }`.
	 */
	formatError(status: number, type: string, message: string): Response;
}

export interface AuthGatewayServerOptions {
	/** Listen address. Default `127.0.0.1:4000`. */
	bind?: string;
	/** Accept any of these bearer tokens. Empty allows unauthenticated calls unless `clients` is set. */
	bearerTokens: string[];
	/**
	 * Scoped clients, each admitted by its own bearer and limited to its models
	 * and accounts (see `clients.ts`). Any table, even an empty one, requires a
	 * bearer on every request. Throws at startup when invalid.
	 */
	clients?: readonly AuthGatewayClient[];
	/** Honor forwarded peer headers only when the connecting proxy is trusted. Default false. */
	trustProxyHeaders?: boolean;
	/** Version surfaced on `/healthz`. */
	version?: string;
}

export interface AuthGatewayServerHandle {
	url: string;
	port: number;
	hostname: string;
	close(): Promise<void>;
	/**
	 * Replace the scoped clients. A removed or changed token is refused from
	 * the next request on; a request already in flight keeps the models and
	 * accounts it was admitted with, retries included, until it finishes.
	 * Throws, changing nothing, when the table is invalid. Turns bearer auth on.
	 */
	setClients(clients: readonly AuthGatewayClient[]): void;
}
