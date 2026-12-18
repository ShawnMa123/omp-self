/**
 * Provider-native & custom-endpoint server compaction driver (`remote`).
 *
 * Requires the active model's warm prompt-cache prefix (`requiresWarmPrefix: true`)
 * so idle compaction runs before cache expiry on the idle timer.
 */

import { canUseRemoteCompaction, resolveMethodSettings } from "../registry";
import { isMsgWireRemoteCompactionModel } from "./msgwire";
import { hasConfiguredRemoteEndpoint } from "./endpoint";
import { isWireApiRemoteCompactionModel } from "./wireapi";

export * from "./msgwire";
export * from "./endpoint";
export * from "./wireapi";

/** Active remote compaction backend route for `model` and `settings`. */
export type RemoteCompactionProviderKind = "endpoint" | "msgwire" | "wireapi" | "other" | "none";

/** Identify which server-compaction backend handles `model` under `settings`. */
export function resolveRemoteCompactionProvider(
	model: Parameters<typeof canUseRemoteCompaction>[0],
	settings: Parameters<typeof resolveMethodSettings>[0],
): RemoteCompactionProviderKind {
	const engine = resolveMethodSettings(settings, "remote");
	if (hasConfiguredRemoteEndpoint(engine)) return "endpoint";
	if (isMsgWireRemoteCompactionModel(model, engine)) return "msgwire";
	if (isWireApiRemoteCompactionModel(model, engine)) return "wireapi";
	return canUseRemoteCompaction(model, engine) ? "other" : "none";
}
