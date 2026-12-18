/** WireApi Responses / Codex provider-native server compaction helpers. */

import {
	type CompactionSettings as EngineCompactionSettings,
	shouldUseProviderNativeCompaction,
} from "@oh-my-pi/pi-agent-core/compaction";
import type { Model } from "@oh-my-pi/pi-ai";

/** Whether `model` uses WireApi Responses / Codex server compaction. */
export function isWireApiRemoteCompactionModel(
	model: Model | null | undefined,
	settings: EngineCompactionSettings,
): boolean {
	if (!model) return false;
	return (
		(model.api === "wireapi-responses" ||
			model.api === "wireapi-codex-responses" ||
			model.api === "azure-wireapi-responses") &&
		shouldUseProviderNativeCompaction(model, settings)
	);
}
