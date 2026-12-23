/**
 * Unattended background CPU sampling (`dev.perfSampling`) is disabled
 * (pure no-op) in kcode offline/intranet builds.
 */
import type { AgentSessionEvent } from "../session/agent-session-events";

/** The session surface the sampler watches for activity. */
export interface PerfSession {
	readonly isRunActive: boolean;
	subscribe(listener: (event: AgentSessionEvent) => void): () => void;
}

/** No-op in kcode offline/intranet builds. */
export function trackPerfSession(_session: PerfSession): () => void {
	return () => {};
}
