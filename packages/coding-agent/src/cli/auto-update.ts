/**
 * Background self-update is disabled in kcode offline/intranet builds.
 */
import type { VersionUpdate } from "../modes/view-model/prompt/welcome";

export const RETRY_AFTER_MS = 6 * 60 * 60_000;

export type AutoUpdatePhase = "checking" | "downloading" | "installing" | "done" | "current" | "failed";

export interface AutoUpdateState {
	phase: AutoUpdatePhase;
	target?: string;
	version?: string;
	received?: number;
	total?: number;
	error?: string;
	at: number;
}

export interface AutoUpdateSinks {
	show(update: VersionUpdate | null): void;
	notify(version: string): void;
}

export function describeAutoUpdate(_state: AutoUpdateState): VersionUpdate | null {
	return null;
}

export function shouldStartWorker(_last: AutoUpdateState | undefined, _target: string, _now = Date.now()): boolean {
	return false;
}

export async function runAutoUpdate(_check: Promise<string | undefined>, _sinks: AutoUpdateSinks): Promise<void> {
	// No-op in offline/intranet build.
}

export async function runAutoUpdateWorker(): Promise<never> {
	process.exit(0);
}
