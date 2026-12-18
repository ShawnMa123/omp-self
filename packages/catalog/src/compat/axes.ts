import { isRecord } from "@oh-my-pi/pi-utils/type-guards";
import { STANDARD_EFFORTS, type StandardEffort, THINKING_EFFORTS } from "../effort";
import { MODEL_KINDS, SAMPLING_PARAMETER_NAMES, type ThinkingControlMode } from "../types";

export type AxisShape = "scalar" | "array" | "object";
export type AxisSet = "wire" | "thinking" | "catalog";
export type CompatRecordName = "chat-wire" | "responses-wire" | "request";

export interface AxisDef {
	key: string;
	set: AxisSet;
	shape: AxisShape;
	records?: readonly CompatRecordName[];
	values?: readonly (string | boolean)[];
	emptyArray?: boolean;
	verbatimKeys?: boolean;
	numericKeys?: boolean;
	description?: string;
}

export const EFFORT_TIERS: readonly string[] = [...STANDARD_EFFORTS, "off"];
export const DELEGATION_BIASES = ["eager", "balanced", "restrained", "gated"] as const;

export function isEffortTier(value: string): value is StandardEffort | "off" {
	return EFFORT_TIERS.includes(value);
}

export function isThinkingMode(value: string): value is ThinkingControlMode {
	return value === "effort" || value === "budget";
}

const ALL_WIRE_RECORDS: readonly CompatRecordName[] = ["chat-wire", "responses-wire"];

export const AXES: Readonly<Record<string, AxisDef>> = {
	"supports-store": {
		key: "supportsStore",
		set: "wire",
		shape: "scalar",
		records: ["chat-wire"],
		values: [true, false],
	},
	"supports-developer-role": {
		key: "supportsDeveloperRole",
		set: "wire",
		shape: "scalar",
		records: ALL_WIRE_RECORDS,
		values: [true, false],
	},
	"supports-multiple-system-messages": {
		key: "supportsMultipleSystemMessages",
		set: "wire",
		shape: "scalar",
		records: ["chat-wire"],
		values: [true, false],
	},
	"supports-reasoning-effort": {
		key: "supportsReasoningEffort",
		set: "wire",
		shape: "scalar",
		records: ALL_WIRE_RECORDS,
		values: [true, false],
	},
	"supports-usage-in-streaming": {
		key: "supportsUsageInStreaming",
		set: "wire",
		shape: "scalar",
		records: ["chat-wire"],
		values: [true, false],
	},
	"max-tokens-field": {
		key: "maxTokensField",
		set: "wire",
		shape: "scalar",
		records: ["chat-wire"],
		values: ["max_completion_tokens", "max_tokens"],
	},
	"thinking-format": {
		key: "thinkingFormat",
		set: "wire",
		shape: "scalar",
		records: ALL_WIRE_RECORDS,
		values: ["standard", "chat-template"],
	},
	"reasoning-disable-mode": {
		key: "reasoningDisableMode",
		set: "wire",
		shape: "scalar",
		records: ALL_WIRE_RECORDS,
		values: ["omit", "lowest-effort", "none-effort", "chat-template-thinking-false"],
	},
	"sampling-parameters": {
		key: "samplingParameters",
		set: "wire",
		shape: "array",
		records: ALL_WIRE_RECORDS,
		values: [...SAMPLING_PARAMETER_NAMES],
	},
	"supports-sampling-params": {
		key: "supportsSamplingParams",
		set: "wire",
		shape: "scalar",
		records: ALL_WIRE_RECORDS,
		values: [true, false],
	},
	"supports-strict-mode": {
		key: "supportsStrictMode",
		set: "wire",
		shape: "scalar",
		records: ALL_WIRE_RECORDS,
		values: [true, false],
	},
	"session-header": { key: "sessionHeader", set: "wire", shape: "scalar", records: ALL_WIRE_RECORDS },
	"extra-body": { key: "extraBody", set: "wire", shape: "object", records: ["chat-wire"], verbatimKeys: true },
	"max-input-bytes": { key: "maxInputBytes", set: "wire", shape: "scalar", records: ["request"] },
	"image-max-edge": { key: "imageMaxEdge", set: "wire", shape: "scalar", records: ["request"] },
	"image-count-budget": { key: "imageCountBudget", set: "wire", shape: "scalar", records: ["request"] },
	"thinking-mode": { key: "mode", set: "thinking", shape: "scalar", values: ["effort", "budget"] },
	efforts: { key: "efforts", set: "thinking", shape: "array", values: [...THINKING_EFFORTS] },
	"default-effort": { key: "defaultLevel", set: "thinking", shape: "scalar", values: [...THINKING_EFFORTS] },
	kind: { key: "kind", set: "catalog", shape: "scalar", values: [...MODEL_KINDS] },
	"discovery-api": { key: "discoveryApi", set: "catalog", shape: "scalar" },
	"delegation-bias": { key: "delegationBias", set: "catalog", shape: "scalar", values: [...DELEGATION_BIASES] },
	"thinking-replay-tokens": {
		key: "thinkingReplayTokens",
		set: "catalog",
		shape: "scalar",
		values: ["signature", "output"],
	},
	"image-tokenization": { key: "imageTokenization", set: "catalog", shape: "object" },
	"snapcompact-variant": { key: "snapcompactVariant", set: "catalog", shape: "scalar" },
	"snapcompact-frame-size": { key: "snapcompactFrameSize", set: "catalog", shape: "scalar" },
	"snapcompact-dense-max-frame-size": { key: "snapcompactDenseMaxFrameSize", set: "catalog", shape: "scalar" },
	"remote-image-urls": { key: "remoteImageUrls", set: "catalog", shape: "scalar", values: [true, false] },
	"request-compression": { key: "requestCompression", set: "catalog", shape: "scalar", values: ["gzip", "none"] },
	"prompt-cache-lookback": { key: "promptCacheLookback", set: "catalog", shape: "scalar" },
	"prompt-cache-persistent": { key: "promptCachePersistent", set: "catalog", shape: "scalar", values: [true, false] },
	"prompt-cache-refresh": { key: "promptCacheRefresh", set: "catalog", shape: "scalar" },
	"output-stops-at-context": { key: "outputStopsAtContext", set: "catalog", shape: "scalar", values: [true, false] },
	"context-window-floor": { key: "contextWindowFloor", set: "catalog", shape: "scalar" },
	"limits-patch": { key: "limitsPatch", set: "catalog", shape: "object" },
	"cost-patch": { key: "costPatch", set: "catalog", shape: "object" },
	"cost-fallback": { key: "costFallback", set: "catalog", shape: "object" },
	"input-modalities": { key: "inputModalities", set: "catalog", shape: "array", values: ["text", "image", "audio"] },
};

export const API_COMPAT_RECORDS: Readonly<Record<string, readonly CompatRecordName[]>> = {
	"chat-wire": ["chat-wire", "request"],
	"responses-wire": ["responses-wire", "request"],
};

export interface RuleAxes {
	wire: Record<string, unknown>;
	thinking: Record<string, unknown>;
	catalog: Record<string, unknown>;
}

export function axisPayloadKey(name: string): string {
	return name.replace(/-([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
}

export function axisAcceptsValue(axis: AxisDef, value: unknown): boolean {
	if (axis.shape === "array") {
		if (!Array.isArray(value)) return false;
		if (!axis.values) return true;
		return value.every(item => axis.values!.includes(item as string | boolean));
	}
	if (axis.shape === "object") {
		return isRecord(value);
	}
	if (axis.values) {
		return axis.values.includes(value as string | boolean);
	}
	return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

export function compileRuleDirectives(directives: Readonly<Record<string, unknown>>): RuleAxes {
	const out: RuleAxes = { wire: {}, thinking: {}, catalog: {} };
	for (const [name, value] of Object.entries(directives)) {
		const axis = AXES[name];
		if (!axis) continue;
		out[axis.set][axis.key] = value;
	}
	return out;
}
