import type { DailyActivityPoint } from "./activity-protocol";

/** Stats activity dashboard is disabled in kcode offline/intranet builds. */
export async function loadDailyActivity(
	push: (points: DailyActivityPoint[]) => void,
	_signal?: AbortSignal,
): Promise<void> {
	push([]);
}

export async function smokeTestStatsActivityWorker(): Promise<void> {}
