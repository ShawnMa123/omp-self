/**
 * Telemetry export is completely disabled (pure no-op) in kcode offline/intranet builds.
 */
import type { AgentTelemetryConfig } from "@oh-my-pi/pi-agent-core";

/** Whether the model registered under a provider id and requested model id has known pricing. */
export type TelemetryModelPricingResolver = (providerId: string, modelId: string) => boolean;

/** Per-signal export toggles (always false in offline builds). */
export interface TelemetrySignalConfig {
	readonly trace: boolean;
	readonly log: boolean;
	readonly metric: boolean;
}

/** Always returns false in kcode offline/intranet builds. */
export function isTelemetryExportEnabled(): boolean {
	return false;
}

/** Passthrough in kcode offline/intranet builds. */
export function createTelemetryExportConfig(
	config: AgentTelemetryConfig | undefined,
	_modelPricingResolver?: TelemetryModelPricingResolver,
): AgentTelemetryConfig | undefined {
	return config;
}

/** No-op in kcode offline/intranet builds. */
export async function initTelemetryExport(_exportEnabled: boolean): Promise<void> {}

/** No-op in kcode offline/intranet builds. */
export async function flushTelemetryExport(): Promise<void> {}
