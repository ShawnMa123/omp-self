export const DEFAULT_STATS_DASHBOARD_PORT = 3847;

export interface StatsDashboardArgs {
	port: number;
	host: string;
}

export interface StatsDashboardLaunchResult {
	url: string;
	message: string;
}

export function parseStatsDashboardArgs(_args: string): StatsDashboardArgs | { error: string } {
	return { error: "Stats dashboard is disabled in kcode offline/intranet builds." };
}

export async function launchStatsDashboard(
	_args: StatsDashboardArgs,
	_judge?: unknown,
): Promise<StatsDashboardLaunchResult> {
	throw new Error("Stats dashboard is disabled in kcode offline/intranet builds.");
}
