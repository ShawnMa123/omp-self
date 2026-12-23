/**
 * Background CPU perf WAL aggregation is disabled (pure no-op) in kcode
 * offline/intranet builds.
 */
import type { DaemonModule } from "../module";

/** Module kind and `caps` key. */
export const PERF_KIND = "perf";
/** Bumped on incompatible changes to {@link PERF_PING_METHOD}'s params. */
export const PERF_VERSION = 1;
/** Call method: params `{ dir }`, the WAL directory to drain; result `{}`. */
export const PERF_PING_METHOD = "ping";

function noUnits(): never {
	throw new Error("the perf module serves calls only");
}

/** Disabled no-op perf module. */
export const perfModule: DaemonModule = {
	kind: PERF_KIND,
	version: PERF_VERSION,
	policy: noUnits,
	open: noUnits,
	init() {},
	async call() {
		return {};
	},
	async dispose() {},
};

/** No-op in kcode offline/intranet builds. */
export async function pingPerfDaemon(_dir: string): Promise<void> {}
