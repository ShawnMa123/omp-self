/** MsgWire and Bedrock provider-native server compaction eligibility helpers. */

import {
	type CompactionSettings as EngineCompactionSettings,
	shouldUseProviderNativeCompaction,
} from "@oh-my-pi/pi-agent-core/compaction";
import type { Model } from "@oh-my-pi/pi-ai";

/** Whether `model` uses MsgWire Messages / Bedrock server compaction beta. */
export function isMsgWireRemoteCompactionModel(
	model: Model | null | undefined,
	settings: EngineCompactionSettings,
): boolean {
	if (!model) return false;
	return (
		(model.api === "msgwire-messages" || model.api === "bedrock-converse-stream") &&
		shouldUseProviderNativeCompaction(model, settings)
	);
}
