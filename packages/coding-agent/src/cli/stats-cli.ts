export interface StatsCommandArgs {
	port: number;
	host: string;
	json: boolean;
	summary: boolean;
}

export async function runStatsCommand(_cmd: StatsCommandArgs): Promise<void> {
	process.stderr.write("Stats dashboard is disabled in kcode offline/intranet builds.\n");
	process.exitCode = 1;
}
