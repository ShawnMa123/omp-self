import * as crypto from "node:crypto";
import { Effort, type StandardEffort } from "@oh-my-pi/pi-catalog/effort";
import {
	defaultSupportedEffort,
	requireSupportedEffort,
	withoutUnverifiedThinking,
} from "@oh-my-pi/pi-catalog/model-thinking";
import { authPolicyFor } from "@oh-my-pi/pi-catalog/compat/auth";
import { resolveSamplingParameters } from "@oh-my-pi/pi-catalog/compat/resolve";
import { logger } from "@oh-my-pi/pi-utils";
import { getCustomApi } from "./api-registry";
import {
	type ApiKey,
	type ApiKeyResolution,
	createAuthRetryKeyState,
	isApiKeyResolver,
	preferAuthRetryError,
	resolvedApiKeyBearer,
	resolveNextAuthRetryKey,
	SERVICE_TIER_UNAVAILABLE_FEATURE,
	withRequestServiceTier,
} from "./auth-retry";
import { withProbedThinking } from "./thinking-probe";
import { getEnvApiKey } from "./env-api-key";
import * as AIError from "./error";
import { ProviderHttpError } from "./error";
import { assertProviderEnabled } from "./registry/oauth";
import { isConcurrencyCapExclusion, isUsageLimitOutcome } from "./error/rate-limit";
import type { ChatWireOptions } from "./providers/chat-wire";
import { streamChatWire, streamResponsesWire } from "./providers/register-builtins";
import { getProviderHooks } from "./provider-hooks";
import { getProviderDefinition } from "./registry";
import type { PreparedProviderRequest } from "./registry/types";
import type {
	Api,
	AssistantMessage,
	AssistantMessageEvent,
	Context,
	Model,
	OptionsForApi,
	SimpleStreamOptions,
	StreamOptions,
	ToolChoice,
} from "./types";
import { resolveCacheRetention } from "./utils";
import { AssistantMessageEventStream } from "./utils/event-stream";
import { applyGlyphCodec } from "./utils/glyph-codec";
import { wrapLeakedThinkingStream } from "./utils/leaked-thinking-stream";
import { withResolvedHeaders } from "./utils/model-headers";
import { withThinkingLoopGuard } from "./utils/thinking-loop";
import { withTransportFetch } from "./utils/transport-fetch";

function mergeHeaders(
	...sources: Array<Record<string, string> | undefined>
): Record<string, string> | undefined {
	const merged: Record<string, string> = {};
	let hasAny = false;
	for (const source of sources) {
		if (!source) continue;
		for (const [key, value] of Object.entries(source)) {
			merged[key] = value;
			hasAny = true;
		}
	}
	return hasAny ? merged : undefined;
}

function healLeakedThinking(_model: Model<Api>, inner: AssistantMessageEventStream): AssistantMessageEventStream {
	return wrapLeakedThinkingStream(inner);
}

/**
 * Admits a request to a provider against the requests of other processes
 * that share its limit (`maxInFlightRequests`). pi-ai bounds each process on
 * its own; a host running several processes installs one with
 * {@link configureProviderSlotBroker} (coding-agent: through its daemon).
 */
export interface ProviderSlotAcquireOptions {
	/**
	 * Lane to queue in instead of the provider: requests sharing one scope
	 * share one limit, other scopes of the same provider run independently.
	 * Omit to queue by provider. A broker may ignore it; the request still
	 * dispatches and this process's own lane bounds it.
	 */
	scope?: string;
}

export interface ProviderSlotBroker {
	/**
	 * Resolve with the slot's release once fewer than `limit` requests to
	 * `provider` (or `options.scope` when given) run across processes.
	 * Rejects with the abort reason when `signal` aborts first. The release
	 * never throws. Brokers are best-effort: a broker that cannot be reached
	 * resolves immediately instead of refusing the request.
	 */
	acquire(
		provider: string,
		limit: number,
		signal?: AbortSignal,
		options?: ProviderSlotAcquireOptions,
	): Promise<() => void>;
}

/** One lane's requests in this process: how many run, and who waits, in arrival order. */
interface LocalSlots {
	running: number;
	waiting: { limit: number; grant: () => void }[];
}

let configuredProviderMaxInFlightRequests: Record<string, number> = {};
let providerSlotBroker: ProviderSlotBroker | undefined;
let providerInFlightWaitObserver: ((provider: string) => void) | undefined;
const localSlots = new Map<string, LocalSlots>();

export function configureProviderMaxInFlightRequests(limits: Record<string, number> | undefined): void {
	configuredProviderMaxInFlightRequests = limits ?? {};
}

/** Share in-flight limits across processes through `broker`; `undefined` keeps them per process. */
export function configureProviderSlotBroker(broker: ProviderSlotBroker | undefined): void {
	providerSlotBroker = broker;
}

/** Whether a host has installed a cross-process broker with {@link configureProviderSlotBroker}. */
export function hasProviderSlotBroker(): boolean {
	return providerSlotBroker !== undefined;
}

function normalizeInFlightLimit(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.max(1, Math.floor(value)) : undefined;
}

/** The settings entry for `provider`, capped by its auth rule's plan ceiling when one is declared. */
function resolveProviderInFlightLimit(
	provider: string,
	plan: number | undefined,
	options?: Pick<StreamOptions, "maxInFlightRequests">,
): number | undefined {
	const configured = normalizeInFlightLimit(
		(options?.maxInFlightRequests ?? configuredProviderMaxInFlightRequests)[provider],
	);
	if (configured === undefined) return plan;
	return plan === undefined ? configured : Math.min(configured, plan);
}

/**
 * Whether requests to `provider` wait for an in-flight slot under `limits`
 * (`providers.maxInFlightRequests`) or its auth rule's plan cap.
 */
export function providerHasInFlightLimit(provider: string, limits: Record<string, number>): boolean {
	return (
		resolveProviderInFlightLimit(provider, authPolicyFor(provider)?.maxInFlight, { maxInFlightRequests: limits }) !==
		undefined
	);
}

/** The bearer an explicit `Authorization` header carries, without the scheme; undefined when absent or empty. */
function authorizationBearer(headers: Record<string, string> | undefined): string | undefined {
	if (!headers) return undefined;
	for (const [key, value] of Object.entries(headers)) {
		if (key.toLowerCase() !== "authorization") continue;
		const trimmed = value.trim();
		if (!trimmed) return undefined;
		return /^bearer\s+/i.test(trimmed) ? trimmed.replace(/^bearer\s+/i, "") : trimmed;
	}
	return undefined;
}

/**
 * Credential-scoped lane name: one plan slot per credential across the
 * processes that share a slot broker (one config root through the daemon;
 * separate roots, machines, or scripts do not meet). The credential is the
 * effective outbound bearer: the merged
 * `Authorization` header (model headers, then options `headers` and
 * `extraHeaders`, later winning as on the wire) over the API key.
 */
function providerSlotScope(
	provider: string,
	apiKey: ApiKey | undefined,
	model: Model<Api>,
	options: { headers?: Record<string, string>; extraHeaders?: Record<string, string> } | undefined,
): string {
	const credential =
		authorizationBearer(mergeHeaders(model.headers, options?.headers, options?.extraHeaders)) ??
		(typeof apiKey === "string" && apiKey ? apiKey : undefined) ??
		getEnvApiKey(provider);
	const fingerprint = credential ? Bun.SHA256.hash(credential, "base64url").slice(0, 22) : "anonymous";
	return `shared:${provider}:${fingerprint}`;
}

/**
 * Take one of this process's slots in `lane`, waiting in arrival order
 * while `limit` of its requests run; a waiter with a higher limit passes one
 * with a lower. Rejects with the abort reason when `signal` aborts first.
 * `provider` only labels wait observers and logs.
 */
function acquireLocalSlot(lane: string, provider: string, limit: number, signal?: AbortSignal): Promise<() => void> {
	let slots = localSlots.get(lane);
	if (!slots) {
		slots = { running: 0, waiting: [] };
		localSlots.set(lane, slots);
	}
	const owned = slots;
	let released = false;
	const release = () => {
		if (released) return;
		released = true;
		owned.running--;
		grantLocalSlots(lane, owned);
	};
	if (owned.running < limit) {
		owned.running++;
		return Promise.resolve(release);
	}
	if (signal?.aborted)
		return Promise.reject(signal.reason ?? new AIError.AbortError("Provider request aborted before dispatch"));
	providerInFlightWaitObserver?.(provider);
	logger.debug("Provider in-flight limit blocked request", { provider, lane, limit });
	const { promise, resolve, reject } = Promise.withResolvers<() => void>();
	const waiter = {
		limit,
		grant: () => {
			signal?.removeEventListener("abort", onAbort);
			resolve(release);
		},
	};
	const onAbort = () => {
		owned.waiting.splice(owned.waiting.indexOf(waiter), 1);
		reject(signal?.reason ?? new AIError.AbortError("Provider request aborted before dispatch"));
	};
	owned.waiting.push(waiter);
	signal?.addEventListener("abort", onAbort, { once: true });
	return promise;
}

/** Start every waiting request of `lane` that fits under its own limit, in arrival order. */
function grantLocalSlots(lane: string, slots: LocalSlots): void {
	const waiting: LocalSlots["waiting"] = [];
	for (const waiter of slots.waiting) {
		if (slots.running < waiter.limit) {
			slots.running++;
			waiter.grant();
		} else {
			waiting.push(waiter);
		}
	}
	slots.waiting = waiting;
	if (slots.running === 0 && waiting.length === 0) localSlots.delete(lane);
}

/**
 * Take a slot for a request to `provider`: one of this process's first, in
 * the credential-scoped lane when `sharedScope` names one, then the
 * broker's when one is installed. Best-effort across processes: with no
 * broker the local lane alone bounds the request, and a broker that goes
 * away mid-wait lets it go ahead rather than refusing dispatch. The plan
 * cap is the default limit on this path; a gateway that rejects over-limit
 * concurrency is the backstop, not this lease.
 * A request takes this process's slot before asking the broker, so
 * cross-process order is arrival at the broker, not global arrival.
 */
async function acquireProviderSlot(
	provider: string,
	limit: number,
	signal?: AbortSignal,
	sharedScope?: string,
): Promise<() => void> {
	const releaseLocal = await acquireLocalSlot(sharedScope ?? provider, provider, limit, signal);
	try {
		const releaseShared = await providerSlotBroker?.acquire(
			provider,
			limit,
			signal,
			sharedScope ? { scope: sharedScope } : undefined,
		);
		return () => {
			releaseShared?.();
			releaseLocal();
		};
	} catch (error) {
		releaseLocal();
		throw error;
	}
}

export const __providerInFlightForTesting = {
	/** Observe each request that has to wait for one of this process's slots. */
	setWaitObserver(observer: ((provider: string) => void) | undefined): void {
		providerInFlightWaitObserver = observer;
	},
	/** The installed broker, so a test can put back the exact instance it replaced. */
	getBroker(): ProviderSlotBroker | undefined {
		return providerSlotBroker;
	},
};

function withProviderInFlightLimit<
	TOptions extends Pick<StreamOptions, "signal" | "maxInFlightRequests" | "beforeDispatch" | "headers"> & {
		apiKey?: ApiKey;
		extraHeaders?: Record<string, string>;
	},
>(
	model: Model<Api>,
	options: TOptions | undefined,
	dispatch: (limited: boolean) => AssistantMessageEventStream,
	planCapExempt = false,
): AssistantMessageEventStream {
	// Leaked-thinking healing folds in here — the one shared provider-dispatch
	// chokepoint — so the loop guard (which wraps this) sees healed events and all
	// provider exits are covered by one wrap. Official first-party providers are
	// exempt (see `healLeakedThinking`); healing is otherwise idempotent.
	// `planCapExempt` is set only by the actual pi-native dispatch: it rides
	// the gateway bearer, not the upstream credential the auth policy caps,
	// and the gateway enforces that lane server-side, so only a
	// user-configured limit applies client-side there. Keying the exemption
	// on the model flag instead would also exempt raw `stream()` calls that
	// dispatch upstream directly.
	const policy = planCapExempt ? undefined : authPolicyFor(model.provider);
	const limit = resolveProviderInFlightLimit(model.provider, policy?.maxInFlight, options);
	if (limit === undefined) {
		options?.beforeDispatch?.();
		return healLeakedThinking(model, dispatch(false));
	}
	const sharedScope =
		policy?.maxInFlight !== undefined
			? providerSlotScope(model.provider, options?.apiKey, model, options)
			: undefined;

	const outer = new AssistantMessageEventStream();
	void (async () => {
		let release: (() => void) | undefined;
		const releaseOnce = () => {
			release?.();
			release = undefined;
		};
		try {
			release = await acquireProviderSlot(model.provider, limit, options?.signal, sharedScope);
			if (options?.signal?.aborted) {
				throw options.signal.reason ?? new AIError.AbortError("Provider request aborted before dispatch");
			}
			options?.beforeDispatch?.();
			const inner = healLeakedThinking(model, dispatch(true));
			let terminalEvent: AssistantMessageEvent | undefined;
			for await (const event of inner) {
				if (event.type === "done" || event.type === "error") {
					terminalEvent = event;
					break;
				}
				outer.push(event);
				if (outer.done) {
					releaseOnce();
					return;
				}
			}
			const result = await inner.result();
			// Releasing the slot is part of request completion: publishing the
			// result first would let an immediate follow-up turn queue behind
			// its own finished request.
			releaseOnce();
			if (!outer.done) {
				if (terminalEvent) outer.push(terminalEvent);
				else outer.end(result);
			}
		} catch (error) {
			releaseOnce();
			if (!outer.done) outer.fail(error);
		}
	})();
	return outer;
}

function disabledProviderError(name: string): never {
	throw new AIError.ConfigurationError(
		`Provider "${name}" is disabled in kcode offline build. Use gateway (chat-wire or responses-wire).`,
	);
}

function withResolvedModelHeaders<TApi extends Api>(
	model: Model<TApi>,
	signal: AbortSignal | undefined,
	run: (resolvedModel: Model<TApi>) => AssistantMessageEventStream,
): AssistantMessageEventStream {
	if (!model.resolveHeaders) return run(model);

	const outer = new AssistantMessageEventStream();
	void (async () => {
		try {
			const inner = run(await withResolvedHeaders(model, signal));
			for await (const event of inner) {
				outer.push(event);
				if (outer.done) return;
			}
			if (!outer.done) outer.end(await inner.result());
		} catch (error) {
			outer.fail(error);
		}
	})();
	return outer;
}

export function stream<TApi extends Api>(
	model: Model<TApi>,
	context: Context,
	options?: OptionsForApi<TApi>,
): AssistantMessageEventStream {
	return withThinkingLoopGuard(model, context, options, (ctx, opts) => streamUnguarded(model, ctx, opts));
}

/** {@link stream} without the loop guard; {@link streamSimple} guards the whole request itself. */
function streamUnguarded<TApi extends Api>(
	model: Model<TApi>,
	context: Context,
	options: OptionsForApi<TApi> | undefined,
): AssistantMessageEventStream {
	if (model.resolveHeaders) {
		return withResolvedModelHeaders(model, options?.signal, resolvedModel =>
			streamUnguarded(resolvedModel, context, options),
		);
	}
	if (!model.requiresGlyphTokenization) {
		return withProviderInFlightLimit(model, options, limited => streamDispatch(model, context, options, limited));
	}
	const codec = applyGlyphCodec(context);
	const execHandlers = options?.execHandlers;
	const wireOptions: OptionsForApi<TApi> | undefined =
		execHandlers === undefined ? options : { ...options, execHandlers: codec.wrapCursorExecHandlers(execHandlers) };
	return codec.wrap(
		withProviderInFlightLimit(model, wireOptions, limited =>
			streamDispatch(model, codec.context, wireOptions, limited),
		),
	);
}

/** Applies the provider's own model normalization and request shaping ahead of its api adapter. */
function prepareProviderRequest(model: Model<Api>, options: StreamOptions): PreparedProviderRequest {
	const definition = getProviderDefinition(model.provider);
	const requestModel = definition?.prepareModel?.(model) ?? model;
	return definition?.prepareRequest?.(requestModel, options) ?? { model: requestModel, options };
}

function streamDispatch<TApi extends Api>(
	model: Model<TApi>,
	context: Context,
	options: OptionsForApi<TApi> | undefined,
	limited: boolean,
): AssistantMessageEventStream {
	// A provider turned off in its auth rules is never called, even with a key passed in directly.
	assertProviderEnabled(model.provider);
	const requestOptions = withSupportedSamplingParams(
		model,
		withTransportFetch(model, (options || {}) as StreamOptions),
	) as OptionsForApi<TApi>;
	assertExplicitWireApiResponsesPromptCacheSupport(model, requestOptions);

	// A provider hook owns every request to the provider, ahead of api-level dispatch.
	const hooks = getProviderHooks(model.provider);
	if (hooks?.stream) {
		const prepared = prepareProviderRequest(model, requestOptions as StreamOptions);
		return hooks.stream(prepared.model, context, {
			...prepared.options,
			apiKey: prepared.options.apiKey || getEnvApiKey(prepared.model.provider),
			waitForTerminalDrain: limited,
		});
	}

	// Check custom API registry first (extension-provided APIs like "vertex-altcli-api")
	const customApiProvider = getCustomApi(model.api);
	if (customApiProvider) {
		return customApiProvider.stream(model, context, { ...requestOptions, waitForTerminalDrain: limited });
	}

	const { model: providerModel, options: preparedOptions } = prepareProviderRequest(
		model,
		requestOptions as StreamOptions,
	);
	const apiKey = preparedOptions.apiKey || getEnvApiKey(providerModel.provider);
	if (!apiKey) {
		throw new AIError.MissingApiKeyError(providerModel.provider);
	}
	const providerOptions = { ...preparedOptions, apiKey };

	const api: Api = providerModel.api;
	switch (api) {
		case "chat-wire":
			return streamChatWire(providerModel as Model<"chat-wire">, context, {
				...(providerOptions as ChatWireOptions),
				waitForTerminalDrain: limited,
			});

		case "responses-wire":
			return streamResponsesWire(
				providerModel as Model<"responses-wire">,
				context,
				providerOptions as OptionsForApi<"responses-wire">,
			);

		default:
			throw new AIError.ConfigurationError(`Unhandled API: ${api}`);
	}
}

/**
 * The final message of a stream whose deltas the caller does not read. Draining
 * them as they arrive keeps the event queue from retaining the whole response.
 */
async function finalMessage(response: AssistantMessageEventStream): Promise<AssistantMessage> {
	for await (const _event of response) {
	}
	return response.result();
}

export async function complete<TApi extends Api>(
	model: Model<TApi>,
	context: Context,
	options?: OptionsForApi<TApi>,
): Promise<AssistantMessage> {
	return finalMessage(stream(model, context, options));
}

type AuthRetryFailure = {
	error: unknown;
	bufferedEvents: AssistantMessageEvent[];
	terminalEvent?: Extract<AssistantMessageEvent, { type: "error" }>;
};

function extractStatusFromAssistantError(message: AssistantMessage): number | undefined {
	if (message.errorStatus !== undefined) return message.errorStatus;
	if (!message.errorMessage) return undefined;
	return AIError.status({ message: message.errorMessage });
}

function isRetryableUpstreamError(
	model: Model<Api>,
	error: unknown,
	status: number | undefined,
	message: string | undefined,
): boolean {
	// A signed-content rejection replays identically on any credential, whatever quota wording rides along.
	if (AIError.isSignedContentRejection(model.api, { errorStatus: status, errorMessage: message })) return false;
	if (AIError.isAuthRetryableError(error)) return true;
	if (AIError.isClientAccessDisabledMessage(message)) return false;
	// Zen's free tier serves only the OpenCode app: every key 403s identically (#12306).
	if (AIError.isOpenCodeFreeTierGateMessage(message)) return false;
	// 401 means the credential is bad; 403 is its valid-token twin (access
	// denied by plan, model policy, or org restriction — a sibling account may
	// not share it). Explicit account-scoped policy errors such as Codex
	// `cyber_policy` are likewise rotatable. A denial of only the requested
	// model (Codex ChatGPT account, Cursor plan, MsgWire model-not-found 404,
	// agy `Unknown model ID`, AuxWire per-user quota model refusal) is rotatable
	// when its provider and requested model match.
	// Usage-limit phrasing (Codex's
	// "You have hit your ChatGPT usage limit", MsgWire's "usage_limit_reached",
	// Google's "resource_exhausted", WireApi's "insufficient_quota") and 429s
	// without transient rate-limit wording mean this account is parked but a
	// sibling credential can usually pick the request up. Both are rotatable
	// via `onAuthError`, whose resolver hands the error to `limits.rotate` to
	// choose between a credential block and invalidation. Transient 429s
	// ("Too many requests", per-minute caps) classify as RATE_LIMIT_EXCEEDED in
	// `parseRateLimitReason` and stay in the provider's own backoff layer
	// instead of burning siblings.
	if (AIError.isModelEntitlementDenial(error, model.provider, model.id)) return true;
	if (status === 401 || (status === 403 && !isConcurrencyCapExclusion(status, message))) return true;
	return isUsageLimitOutcome(status, message);
}

function createAssistantAuthError(message: AssistantMessage): Error {
	const text = message.errorMessage ?? "Provider authentication failed";
	const status = extractStatusFromAssistantError(message);
	const error =
		status === undefined
			? new AIError.ProviderResponseError(text, { kind: "runtime" })
			: new ProviderHttpError(text, status);
	if (AIError.isModelScopedLimit(message)) AIError.markModelScopedLimit(error);
	return typeof message.errorId === "number" ? AIError.attach(error, message.errorId) : error;
}

function contextualizeAuthRetryError(model: Model<Api>, error: unknown): unknown {
	if (!error || typeof error !== "object" || AIError.isAccountPolicyError(error)) return error;
	const kinds = AIError.modelEntitlementDenialKinds(error, model.provider, model.id);
	return kinds === 0 ? error : AIError.attach(error, AIError.create(kinds));
}

function emitBufferedEvents(stream: AssistantMessageEventStream, events: AssistantMessageEvent[]): void {
	for (const event of events) {
		stream.push(event);
	}
}
function withInferenceSessionId(options?: SimpleStreamOptions): SimpleStreamOptions {
	if (options?.sessionId) return options;
	return { ...options, sessionId: crypto.randomUUID() };
}

type SamplingOptions = Pick<
	StreamOptions,
	"temperature" | "topP" | "topK" | "minP" | "presencePenalty" | "repetitionPenalty" | "frequencyPenalty"
>;

/**
 * Strip unsupported sampling options before dispatching to an adapter or gateway.
 * The model can reject all sampling overrides, or its route can allow only particular knobs.
 */
function withSupportedSamplingParams<T extends SamplingOptions>(model: Model<Api>, options: T): T {
	if (
		options.temperature === undefined &&
		options.topP === undefined &&
		options.topK === undefined &&
		options.minP === undefined &&
		options.presencePenalty === undefined &&
		options.repetitionPenalty === undefined &&
		options.frequencyPenalty === undefined
	) {
		return options;
	}
	const compat = model.compat;
	if (!compat) return options;
	if ("supportsSamplingParams" in compat && compat.supportsSamplingParams === false) {
		const supported = { ...options };
		delete supported.temperature;
		delete supported.topP;
		delete supported.topK;
		delete supported.minP;
		delete supported.presencePenalty;
		delete supported.repetitionPenalty;
		delete supported.frequencyPenalty;
		return supported;
	}

	if (options.temperature === undefined && options.topP === undefined && options.topK === undefined) return options;
	const allowed = resolveSamplingParameters(model);
	if (!allowed) return options;
	const dropTemperature = options.temperature !== undefined && !allowed.includes("temperature");
	const dropTopP = options.topP !== undefined && !allowed.includes("top_p");
	const dropTopK = options.topK !== undefined && !allowed.includes("top_k");
	if (!dropTemperature && !dropTopP && !dropTopK) return options;
	const supported = { ...options };
	if (dropTemperature) delete supported.temperature;
	if (dropTopP) delete supported.topP;
	if (dropTopK) delete supported.topK;
	return supported;
}

export function streamSimple<TApi extends Api>(
	model: Model<TApi>,
	context: Context,
	options?: SimpleStreamOptions,
): AssistantMessageEventStream {
	return withThinkingLoopGuard(model, context, withInferenceSessionId(options), (ctx, opts) =>
		streamSimpleAttempt(model, ctx, opts),
	);
}

/** One {@link streamSimple} request, inside the loop guard that wraps it. */
function streamSimpleAttempt<TApi extends Api>(
	model: Model<TApi>,
	context: Context,
	options: SimpleStreamOptions,
): AssistantMessageEventStream {
	// Requests without an effort keep unknown thinking controls off the wire.
	const effortRequested = options.reasoning !== undefined && !options.disableReasoning && !options.forceReasoningOff;
	if (!effortRequested) model = withoutUnverifiedThinking(model);
	if (!model.requiresGlyphTokenization) {
		return streamSimpleRequest(model, context, options);
	}
	const codec = applyGlyphCodec(context);
	const execHandlers = options.cursorExecHandlers ?? options.execHandlers;
	const wrappedExecHandlers = execHandlers === undefined ? undefined : codec.wrapCursorExecHandlers(execHandlers);
	const wireOptions =
		wrappedExecHandlers === undefined
			? options
			: {
					...options,
					execHandlers: wrappedExecHandlers,
					cursorExecHandlers: wrappedExecHandlers,
				};
	return codec.wrap(streamSimpleRequest(model, codec.context, wireOptions));
}

function streamSimpleRequest<TApi extends Api>(
	model: Model<TApi>,
	context: Context,
	options?: SimpleStreamOptions,
): AssistantMessageEventStream {
	const requestOptions = withSupportedSamplingParams(
		model,
		withTransportFetch(model, (options || {}) as SimpleStreamOptions),
	);

	// Every resolve carries the tier the request will ask for, so the credential is chosen for it.
	const apiKeyResolver = isApiKeyResolver(requestOptions?.apiKey)
		? withRequestServiceTier(requestOptions.apiKey, requestOptions.serviceTier)
		: undefined;
	if (apiKeyResolver) {
		const outer = new AssistantMessageEventStream();
		const signal = requestOptions?.signal;
		// One inner attempt against a resolved key, or against the Bedrock AWS
		// credential chain when its optional resolver has no stored bearer key.
		// Retryable auth failures are buffered until replay is safe.
		const runAttempt = async (resolved?: ApiKeyResolution): Promise<AuthRetryFailure | undefined> => {
			const bufferedEvents: AssistantMessageEvent[] = [];
			let emittedReplayUnsafeEvent = false;
			const flushBuffered = (): void => {
				emitBufferedEvents(outer, bufferedEvents);
				bufferedEvents.length = 0;
			};
			const credential = typeof resolved === "object" ? resolved : undefined;
			const credentialId = credential?.credentialId;
			// A credential known not to offer the requested tier serves at standard
			// speed; sending the tier anyway would only buy a rejected round trip.
			const withheldTier = credential?.serviceTierUnavailable === true && requestOptions.serviceTier !== undefined;
			const tagWithheldTier = (message: AssistantMessage): void => {
				if (!withheldTier || message.disabledFeatures?.includes(SERVICE_TIER_UNAVAILABLE_FEATURE)) return;
				message.disabledFeatures = [...(message.disabledFeatures ?? []), SERVICE_TIER_UNAVAILABLE_FEATURE];
			};

			try {
				const attemptOptions = {
					...requestOptions,
					apiKey: resolvedApiKeyBearer(resolved),
					credentialId,
					oauthIdentity: credential?.oauthIdentity,
					...(withheldTier ? { serviceTier: undefined } : {}),
				};
				const inner = streamSimpleRequest(model, context, attemptOptions);
				for await (const event of inner) {
					if (credentialId !== undefined) {
						if ("partial" in event) event.partial.credentialId = credentialId;
						else if (event.type === "done") event.message.credentialId = credentialId;
						else event.error.credentialId = credentialId;
					}
					if (event.type === "done") tagWithheldTier(event.message);
					if (!emittedReplayUnsafeEvent && event.type === "start") {
						bufferedEvents.push(event);
						continue;
					}
					if (
						!emittedReplayUnsafeEvent &&
						event.type === "error" &&
						isRetryableUpstreamError(
							model,
							event.error,
							extractStatusFromAssistantError(event.error),
							event.error.errorMessage,
						)
					) {
						return {
							error: contextualizeAuthRetryError(model, createAssistantAuthError(event.error)),
							bufferedEvents,
							terminalEvent: event,
						};
					}
					flushBuffered();
					emittedReplayUnsafeEvent = true;
					outer.push(event);
					if (outer.done) return undefined;
				}
				flushBuffered();
				if (!outer.done) {
					const result = await inner.result();
					if (credentialId !== undefined) result.credentialId = credentialId;
					tagWithheldTier(result);
					outer.end(result);
				}
			} catch (error) {
				if (
					!emittedReplayUnsafeEvent &&
					isRetryableUpstreamError(
						model,
						error,
						AIError.status(error),
						error instanceof Error ? error.message : undefined,
					)
				) {
					return { error: contextualizeAuthRetryError(model, error), bufferedEvents };
				}
				flushBuffered();
				outer.fail(error);
			}
			return undefined;
		};
		const emitFailure = (failure: AuthRetryFailure): void => {
			emitBufferedEvents(outer, failure.bufferedEvents);
			if (failure.terminalEvent) {
				outer.push(failure.terminalEvent);
			} else {
				outer.fail(failure.error);
			}
		};

		void (async () => {
			let lastKey: string | undefined;
			let initial: ApiKeyResolution;
			try {
				initial = await apiKeyResolver({ lastChance: false, error: undefined, signal });
				lastKey = resolvedApiKeyBearer(initial);
			} catch (error) {
				// A thrown resolver is a broker/OAuth/network failure, not a missing
				// key — surface the cause instead of masking it as "No API key".
				outer.fail(
					new AIError.ConfigurationError(
						`Failed to resolve API key for provider ${model.provider}: ${error instanceof Error ? error.message : String(error)}`,
						{ cause: error },
					),
				);
				return;
			}
			if (lastKey === undefined) {
				if (getProviderDefinition(model.provider)?.allowsMissingApiKey) {
					const failure = await runAttempt();
					if (failure) emitFailure(failure);
					return;
				}
				outer.fail(new AIError.MissingApiKeyError(model.provider));
				return;
			}
			const retryState = createAuthRetryKeyState(lastKey);
			let failure = await runAttempt(initial);
			if (!failure) return;
			let reportedFailure = failure;
			while (true) {
				// Caller aborted between attempts: don't mint a fresh token or fire
				// another doomed request — emit the captured failure instead.
				if (signal?.aborted) break;
				let nextResolved: ApiKeyResolution;
				const nextKey = await resolveNextAuthRetryKey(
					retryState,
					apiKeyResolver,
					failure.error,
					signal,
					resolved => {
						nextResolved = resolved;
					},
				);
				if (nextKey === undefined) break;
				const next = await runAttempt(nextResolved);
				if (!next) return;
				reportedFailure =
					preferAuthRetryError(reportedFailure.error, next.error) === reportedFailure.error
						? reportedFailure
						: next;
				failure = next;
			}
			emitFailure(reportedFailure);
		})();
		return outer;
	}

	if (model.resolveHeaders) {
		return withResolvedModelHeaders(model, requestOptions.signal, resolvedModel =>
			streamSimpleRequest(resolvedModel, context, requestOptions),
		);
	}

	if (requestOptions.reasoning === Effort.Persistent) {
		requireSupportedEffort(model, requestOptions.reasoning);
		standardEffort(requestOptions.reasoning);
	}
	return withProbedThinking(model, context, requestOptions, streamSimpleDispatch);
}

function streamSimpleDispatch<TApi extends Api>(
	model: Model<TApi>,
	context: Context,
	requestOptions: SimpleStreamOptions,
): AssistantMessageEventStream {
	if (model.transport === "pi-native") {
		return withProviderInFlightLimit(
			model,
			requestOptions,
			() => {
				return disabledProviderError("pi-native");
			},
			true,
		);
	}

	if (getProviderHooks(model.provider)?.stream) {
		const providerModel = getProviderDefinition(model.provider)?.prepareModel?.(model) ?? model;
		const apiKey = typeof requestOptions.apiKey === "string" ? requestOptions.apiKey : getEnvApiKey(model.provider);
		return streamUnguarded(providerModel, context, mapOptionsForApi(providerModel, requestOptions, apiKey));
	}

	const customApiProvider = getCustomApi(model.api);
	if (customApiProvider) {
		return withProviderInFlightLimit(model, requestOptions, limited =>
			customApiProvider.streamSimple(model, context, { ...requestOptions, waitForTerminalDrain: limited }),
		);
	}

	if (getProviderDefinition(model.provider)?.allowsMissingApiKey) {
		const providerOptions = mapOptionsForApi(
			model,
			requestOptions,
			typeof requestOptions.apiKey === "string" ? requestOptions.apiKey : getEnvApiKey(model.provider),
		);
		return streamUnguarded(model, context, providerOptions);
	}

	const apiKey =
		(typeof requestOptions?.apiKey === "string" ? requestOptions.apiKey : undefined) || getEnvApiKey(model.provider);
	if (!apiKey) {
		throw new AIError.MissingApiKeyError(model.provider);
	}

	const providerModel = getProviderDefinition(model.provider)?.prepareModel?.(model) ?? model;
	const providerOptions = mapOptionsForApi(providerModel, requestOptions, apiKey);
	return streamUnguarded(providerModel, context, providerOptions);
}

export async function completeSimple<TApi extends Api>(
	model: Model<TApi>,
	context: Context,
	options?: SimpleStreamOptions,
): Promise<AssistantMessage> {
	return finalMessage(streamSimple(model, context, options));
}

export const OUTPUT_FALLBACK_BUFFER = 4000;

function mapWireToolChoice(choice?: ToolChoice): ChatWireOptions["toolChoice"] {
	if (!choice) return undefined;
	if (typeof choice === "string") {
		if (choice === "any") return "required";
		if (choice === "auto" || choice === "none" || choice === "required") return choice;
		return undefined;
	}
	if (choice.type === "tool") {
		return choice.name ? { type: "function", function: { name: choice.name } } : undefined;
	}
	if (choice.type === "function") {
		const name = "function" in choice ? choice.function?.name : choice.name;
		return name ? { type: "function", function: { name } } : undefined;
	}
	return undefined;
}

type ReasoningEffortMapCompat = {
	reasoningEffortMap?: Partial<Record<Effort, string>>;
};

function getCompatReasoningEffortMap<TApi extends Api>(
	model: Model<TApi>,
): Partial<Record<Effort, string>> | undefined {
	const compat = model.compat;
	if (compat === undefined || typeof compat !== "object" || !("reasoningEffortMap" in compat)) {
		return undefined;
	}
	return (compat as ReasoningEffortMapCompat).reasoningEffortMap;
}

function resolveSupportedMappedReasoningEffort<TApi extends Api>(
	model: Model<TApi>,
	reasoning: Effort,
): Effort | undefined {
	const mapped = getCompatReasoningEffortMap(model)?.[reasoning];
	if (!mapped) return undefined;
	const mappedEffort = mapped as Effort;
	return model.thinking?.efforts.includes(mappedEffort) ? mappedEffort : undefined;
}

export function standardEffort(effort: Effort): StandardEffort;
export function standardEffort(effort: Effort | undefined): StandardEffort | undefined;
export function standardEffort(effort: Effort | undefined): StandardEffort | undefined {
	if (effort === Effort.Persistent) throw new Error("Persistent reasoning is not supported on this wire");
	return effort;
}

function resolveWireReasoningEffort<TApi extends Api>(
	model: Model<TApi>,
	options?: SimpleStreamOptions,
): StandardEffort | undefined {
	return standardEffort(resolveMappedReasoningEffort(model, options));
}

function resolveMappedReasoningEffort<TApi extends Api>(
	model: Model<TApi>,
	options?: SimpleStreamOptions,
): Effort | undefined {
	const reasoning = options?.reasoning;
	if (!reasoning || !model.reasoning) return undefined;
	if (!model.thinking) return undefined;
	if (model.thinking.efforts.includes(reasoning)) return reasoning;
	const mappedReasoning = resolveSupportedMappedReasoningEffort(model, reasoning);
	if (mappedReasoning) return mappedReasoning;
	if (getCompatReasoningEffortMap(model)?.[reasoning] !== undefined) return reasoning;
	if (model.thinking.effortMap?.[reasoning] !== undefined) return reasoning;
	return requireSupportedEffort(model, reasoning);
}

const castApi = <TApi extends Api>(api: OptionsForApi<TApi>): OptionsForApi<Api> => api as OptionsForApi<Api>;

function normalizeMandatoryReasoningOptions<TApi extends Api>(
	model: Model<TApi>,
	options?: SimpleStreamOptions,
): SimpleStreamOptions | undefined {
	if (
		!model.reasoning ||
		!model.thinking?.requiresEffort ||
		model.thinking.suppressWhenOff ||
		(options?.reasoning !== undefined && !options.disableReasoning && !options.forceReasoningOff)
	) {
		return options;
	}
	const floor = defaultSupportedEffort(model);
	if (floor === undefined) return options;
	return { ...options, reasoning: floor, disableReasoning: undefined, forceReasoningOff: undefined };
}

function supportsExplicitResponsesPromptCache(compat: unknown): boolean {
	return (
		typeof compat === "object" &&
		compat !== null &&
		"supportsPromptCacheBreakpoints" in compat &&
		compat.supportsPromptCacheBreakpoints === true
	);
}

function assertExplicitWireApiResponsesPromptCacheSupport<TApi extends Api>(
	model: Model<TApi>,
	options?: StreamOptions,
): void {
	if (
		model.transport === "pi-native" ||
		resolveCacheRetention(options?.cacheRetention) === "none" ||
		options?.promptCache?.mode !== "explicit" ||
		model.api !== "responses-wire" ||
		supportsExplicitResponsesPromptCache(model.compat)
	) {
		return;
	}
	throw new AIError.ConfigurationError(
		`Explicit prompt caching is unsupported for ${model.provider}/${model.id}; enable compat.supportsPromptCacheBreakpoints only for a compatible endpoint.`,
	);
}

function mapOptionsForApi<TApi extends Api>(
	model: Model<TApi>,
	rawOptions?: SimpleStreamOptions,
	apiKey?: string,
): OptionsForApi<TApi> {
	const options = normalizeMandatoryReasoningOptions(model, rawOptions);
	const reasoningSummary = options?.hideThinkingSummary ? null : options?.reasoningSummary;
	const simpleProviderOptions = getProviderDefinition(model.provider)?.mapSimpleOptions?.(options ?? {});
	const base = {
		temperature: options?.temperature,
		topP: options?.topP,
		topK: options?.topK,
		minP: options?.minP,
		presencePenalty: options?.presencePenalty,
		repetitionPenalty: options?.repetitionPenalty,
		stopSequences: options?.stopSequences,
		frequencyPenalty: options?.frequencyPenalty,
		maxTokens: options?.maxTokens ?? model.maxTokens ?? undefined,
		signal: options?.signal,
		maxHttpAttempts: options?.maxHttpAttempts,
		apiKey: apiKey ?? (typeof options?.apiKey === "string" ? options.apiKey : undefined),
		credentialId: options?.credentialId,
		oauthIdentity: options?.oauthIdentity,
		cacheRetention: options?.cacheRetention,
		headers: options?.headers,
		initiatorOverride: options?.initiatorOverride,
		maxRetryDelayMs: options?.maxRetryDelayMs,
		metadata: options?.metadata,
		taskBudget: options?.taskBudget,
		sessionId: options?.sessionId,
		promptCacheKey: options?.promptCacheKey,
		streamFirstEventTimeoutMs: options?.streamFirstEventTimeoutMs,
		streamIdleTimeoutMs: options?.streamIdleTimeoutMs,
		providerSessionState: options?.providerSessionState,
		parentSessionId: options?.parentSessionId,
		parentProviderSessionState: options?.parentProviderSessionState,
		statefulResponses: options?.statefulResponses,
		minimizeEffort: options?.minimizeEffort,
		liveSteering: options?.liveSteering,
		maxInFlightRequests: options?.maxInFlightRequests,
		beforeDispatch: options?.beforeDispatch,
		onPayload: options?.onPayload,
		onResponse: options?.onResponse,
		onSseEvent: options?.onSseEvent,
		onProviderRetry: options?.onProviderRetry,
		onProviderLatch: options?.onProviderLatch,
		stallSignal: options?.stallSignal,
		execHandlers: options?.execHandlers,
		fetch: options?.fetch,
		fallbacks: options?.fallbacks,
		acceptEmptyResponse: options?.acceptEmptyResponse,
		onDiscardedAttempt: options?.onDiscardedAttempt,
		omitDemotedReasoning: options?.omitDemotedReasoning,
		dumpRefusals: options?.dumpRefusals,
		streamFunctionCallArguments: options?.streamFunctionCallArguments,
		userProfileId: options?.userProfileId,
		prewarm: options?.prewarm,
		...simpleProviderOptions,
	};

	switch (model.api) {
		case "chat-wire":
			return castApi<"chat-wire">({
				...base,
				reasoning: resolveWireReasoningEffort(model, options),
				disableReasoning: options?.disableReasoning || options?.forceReasoningOff,
				toolChoice: mapWireToolChoice(options?.toolChoice),
				serviceTier: options?.serviceTier,
				maxTokensExplicit: rawOptions?.maxTokens !== undefined,
				promptCache: options?.promptCache,
			});

		case "responses-wire":
			return castApi<"responses-wire">({
				...base,
				reasoning: resolveWireReasoningEffort(model, options),
				toolChoice: mapWireToolChoice(options?.toolChoice),
				serviceTier: options?.serviceTier,
				reasoningSummary,
				maxTokensExplicit: rawOptions?.maxTokens !== undefined,
				disableReasoning: options?.disableReasoning,
				forceReasoningOff: options?.forceReasoningOff,
				textVerbosity: options?.textVerbosity,
				promptCache: options?.promptCache,
				storeResponses: options?.storeResponses,
				preferWebsockets: options?.preferWebsockets,
			});

		default:
			throw new AIError.ConfigurationError(`Unhandled API in mapOptionsForApi: ${model.api}`);
	}
}
