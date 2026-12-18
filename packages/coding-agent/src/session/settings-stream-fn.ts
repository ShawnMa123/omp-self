/**
 * Settings-aware stream wrapper shared by the main agent (sdk.ts) and the
 * advisor agent (AgentSession.#buildAdvisorRuntime).
 *
 * verbosity, stream watchdog budgets, per-provider in-flight caps, and the loop
 * guard out of `Settings`
 * per request, layering them onto whatever options the caller passed. Before
 * this helper existed, advisor turns called bare `streamSimple` while the main
 * turn went through an inline closure that read these settings — so an advisor on
 * OpenRouter never saw `providers.openrouterVariant`, breaking sticky routing
 * and OpenRouter response-cache hits across advisor calls.
 */
import { fitOutputTokensToContextWindow, type StreamFn, Tokenizer } from "@oh-my-pi/pi-agent-core";
import { type Model, providerHasInFlightLimit, type SimpleStreamOptions, streamSimple } from "@oh-my-pi/pi-ai";
import { responsesWireReplaysNativeHistory as wireApiResponsesReplaysNativeHistory } from "@oh-my-pi/pi-ai/providers/wire-responses-state";
import { serverSideFallbackModels } from "@oh-my-pi/pi-catalog/compat/server-side-fallback";
import { cfgOffline } from "../config/auxiliary-model-policy";
import type { Settings } from "../config/settings";
import { type MsgWireSlowModeLanes, msgwireSlowModeLanes } from "./msgwire-slow-mode";

import {
	cfgModelLoopGuardCheckAssistantContent,
	cfgModelLoopGuardToolCallReminder,
	cfgModelLoopGuardEnabled,
	cfgOmitThinking,
	cfgThinkingProgressUpdates,
	cfgProvidersMsgWireServerSideFallback,
	cfgProvidersMsgWireCacheKeepalive,
	cfgProvidersMsgWireDumpRefusals,
	cfgProvidersMsgWireSlowMode,
	cfgProvidersCacheRetention,
	cfgProvidersAuxWireStreamToolArguments,
	cfgProvidersMaxInFlightRequests,
	cfgProvidersMuseCodeStoreResponses,
	cfgProvidersWireApiCodexDaybreak,
	cfgProvidersWireApiLiveSteering,
	cfgProvidersWireApiResponsesWebsockets,
	cfgProvidersWireApiWebsockets,
	cfgProvidersOpenrouterVariant,
	cfgProvidersStreamFirstEventTimeoutSeconds,
	cfgProvidersStreamIdleTimeoutSeconds,
	cfgRetryMaxDelayMs,
	cfgTextVerbosity,
	validateProviderMaxInFlightRequests,
} from "./settings";

/** Apply each API's setting once; standard Responses preferences can only narrow it. */
export function resolveWebsocketPreference(
	settings: Settings,
	model: Model | undefined,
	requestPreference?: boolean,
): boolean | undefined {
	if (model?.api === "wireapi-responses") {
		return (
			cfgProvidersWireApiResponsesWebsockets.get(settings) &&
			model.preferWebsockets !== false &&
			requestPreference !== false
		);
	}
	if (model?.api !== "wireapi-codex-responses") return requestPreference;
	const setting = cfgProvidersWireApiWebsockets.get(settings);
	return requestPreference ?? (setting === "on" ? true : setting === "off" ? false : undefined);
}

function timeoutSecondsToMs(value: number): number | undefined {
	if (!Number.isFinite(value) || value < 0) return undefined;
	if (value === 0) return 0;
	return Math.max(1, Math.trunc(value * 1000));
}

/** Session wiring for MsgWire subscription wrap-up and slow mode (`providers.msgwire.slowMode`), and server-side fallback opt-out. */
export interface SettingsStreamSlowModeContext {
	/** Defaults to the process-wide lane registry. */
	lanes?: MsgWireSlowModeLanes;
	/** Final gate before auto-accepting the lane for `model` (e.g. prefer sibling accounts). */
	canAutoAccept?: (model: Model) => boolean | Promise<boolean>;
	/** Route slow-mode notices to the requesting session. */
	notify?: (level: "info" | "warning" | "error", message: string) => void;
	/** Record which account lane served the session's latest MsgWire request. */
	onLane?: (lane: string) => void;
	/** Never inject the opt-in server-side fallback chain (per-call `model` workers never switch models). */
	disableServerSideFallback?: boolean;
}

/**
 * Build a {@link StreamFn} that reads provider routing/guard settings from
 * `settings` per call and forwards to `base` (defaults to `streamSimple`).
 *
 * Caller-supplied `streamOptions` normally win. Standard Responses WS requires
 * its opt-in setting and honors either explicit false; the output cap is lowered
 * when prompt plus cap would exceed the model's context window (see
 * {@link fitOutputTokensToContextWindow}); every request this session drives,
 * including side turns like `/btw`, goes through here.
 */
export function createSettingsAwareStreamFn(
	settings: Settings,
	base: StreamFn = streamSimple,
	slowModeContext?: SettingsStreamSlowModeContext,
): StreamFn {
	// One tokenizer per reading model and native-history replay state, so
	// per-message counts are reused across requests: its prices (images,
	// replayed thinking and reasoning) belong to that model and request state.
	const tokenizers = new Map<string, Tokenizer>();
	return (model, context, streamOptions) => {
		const openrouterRoutingPreset = cfgProvidersOpenrouterVariant.get(settings);
		const openrouterVariant =
			openrouterRoutingPreset && openrouterRoutingPreset !== "default" ? openrouterRoutingPreset : undefined;
		const textVerbosity =
			model.api === "wireapi-codex-responses" || model.api === "wireapi-responses"
				? cfgTextVerbosity.get(settings)
				: undefined;
		// "auto" leaves the option unset so provider defaults and the
		// PI_CACHE_RETENTION env override keep working; anything else is an
		// explicit per-request retention (long restores 1h MsgWire TTLs and
		// implicitly disables the short-entry keep-alive refresh loop).
		const cacheRetentionSetting = cfgProvidersCacheRetention.get(settings);
		const cacheRetention = cacheRetentionSetting === "auto" ? undefined : cacheRetentionSetting;
		const streamFirstEventTimeoutMs = timeoutSecondsToMs(cfgProvidersStreamFirstEventTimeoutSeconds.get(settings));
		const streamIdleTimeoutMs = timeoutSecondsToMs(cfgProvidersStreamIdleTimeoutSeconds.get(settings));
		// Server-side fallback (opt-in): when the user enables it, inject the
		// catalog-owned `fallbacks` chain (`server-side-fallback-models` axis,
		// authored for Fable/Mythos on first-party MsgWire). The provider
		// layer picks it up, sends the beta header, and honors the response
		// signals. Models without a rule-assigned chain are untouched.
		const serverSideFallbackChain =
			streamOptions?.fallbacks === undefined && cfgProvidersMsgWireServerSideFallback.get(settings)
				? serverSideFallbackModels(model)
				: [];
		const fallbacks =
			streamOptions?.fallbacks ??
			(serverSideFallbackChain.length > 0 ? serverSideFallbackChain.map(id => ({ model: id })) : undefined);
		// MsgWire usage-limit stages: the provider consults these hooks only for
		// first-party OAuth requests, so attaching them per msgwire call is safe.
		// Wrap-up tracking runs for everyone; the setting (`/slow`) gates only the
		// low-priority lane, read per call so a mid-request toggle takes effect.
		const slowModeLanes = slowModeContext?.lanes ?? msgwireSlowModeLanes;
		const canAutoAccept = slowModeContext?.canAutoAccept;
		const slowModeHooks = undefined;
		// Opt-in: storage keeps prompts and outputs on Meta's side. The setting
		// also reads PI_MUSE_STORE_RESPONSES, which overrides it while set.
		const storeResponses =
			streamOptions?.storeResponses ??
			(model.provider === "muse-code" ? cfgProvidersMuseCodeStoreResponses.get(settings) : undefined);
		// Per request from this session's settings: the process-wide default in
		// pi-ai follows whichever session bound effects last.
		const codexAccessPrograms =
			streamOptions?.codexAccessPrograms ??
			(model.api === "wireapi-codex-responses" ? cfgProvidersWireApiCodexDaybreak.get(settings) : undefined);
		const maxInFlightRequests = validateProviderMaxInFlightRequests(
			streamOptions?.maxInFlightRequests ?? cfgProvidersMaxInFlightRequests.get(settings),
		);
		// A cold Responses session rebuilds turns without their encrypted reasoning.
		// A request that may wait for a provider slot is built when it gets one,
		// after a concurrent response may have warmed the session, so it is
		// fitted as replaying.
		const nativeHistoryReplay =
			providerHasInFlightLimit(model.provider, maxInFlightRequests) ||
			wireApiResponsesReplaysNativeHistory(model, streamOptions?.providerSessionState);
		const tokenizerKey = `${model.provider}\0${model.api}\0${model.id}\0${nativeHistoryReplay}`;
		let tokenizer = tokenizers.get(tokenizerKey);
		if (!tokenizer) {
			tokenizer = new Tokenizer(model, { nativeHistoryReplay });
			tokenizers.set(tokenizerKey, tokenizer);
		}
		const maxTokens = fitOutputTokensToContextWindow(model, context, streamOptions?.maxTokens, tokenizer);
		const merged: SimpleStreamOptions = {
			...streamOptions,
			maxTokens,
			preferWebsockets: resolveWebsocketPreference(settings, model, streamOptions?.preferWebsockets),
			openrouterVariant: streamOptions?.openrouterVariant ?? openrouterVariant,
			textVerbosity: streamOptions?.textVerbosity ?? textVerbosity,
			cacheRetention: streamOptions?.cacheRetention ?? cacheRetention,
			streamFirstEventTimeoutMs: streamOptions?.streamFirstEventTimeoutMs ?? streamFirstEventTimeoutMs,
			streamIdleTimeoutMs: streamOptions?.streamIdleTimeoutMs ?? streamIdleTimeoutMs,
			maxRetryDelayMs: streamOptions?.maxRetryDelayMs ?? cfgRetryMaxDelayMs.get(settings),
			maxInFlightRequests,
			loopGuard: {
				enabled: cfgModelLoopGuardEnabled.get(settings),
				checkAssistantContent: cfgModelLoopGuardCheckAssistantContent.get(settings),
				toolCallReminder: cfgModelLoopGuardToolCallReminder.get(settings),
				...streamOptions?.loopGuard,
			},
			hideThinkingSummary: streamOptions?.hideThinkingSummary ?? cfgOmitThinking.get(settings),
			thinkingProgressUpdates: streamOptions?.thinkingProgressUpdates ?? cfgThinkingProgressUpdates.get(settings),
			streamFunctionCallArguments:
				streamOptions?.streamFunctionCallArguments ?? cfgProvidersAuxWireStreamToolArguments.get(settings),
			dumpRefusals: streamOptions?.dumpRefusals ?? cfgProvidersMsgWireDumpRefusals.get(settings),
			msgwireCacheKeepalive:
				streamOptions?.msgwireCacheKeepalive ?? cfgProvidersMsgWireCacheKeepalive.get(settings),
			// An off switch, not a default: the agent loop always offers its queue.
			liveSteering: cfgProvidersWireApiLiveSteering.get(settings) ? streamOptions?.liveSteering : undefined,
			...(fallbacks !== undefined ? { fallbacks } : {}),
			...(storeResponses !== undefined ? { storeResponses } : {}),
			// A per-call worker never switches models: no fallback chain, including a
			// caller-supplied one, and Factory drops its own refusal chain.
			...(slowModeContext?.disableServerSideFallback || cfgOffline.get(settings)
				? { fallbacks: undefined, disableServerSideFallback: true }
				: {}),
			...(codexAccessPrograms !== undefined ? { codexAccessPrograms } : {}),
			...(slowModeHooks !== undefined ? { msgwireSlowMode: slowModeHooks } : {}),
		};
		return base(model, context, merged);
	};
}
