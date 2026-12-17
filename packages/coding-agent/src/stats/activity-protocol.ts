/**
 * Local type for daily activity points (stats dashboard is disabled in kcode lite builds).
 */
export interface DailyActivityPoint {
	day: string;
	cost: number;
	requests: number;
	totalTokens: number;
}

export { STATS_ACTIVITY_WORKER_ARG } from "../cli/worker-selectors";

export type StatsActivityWorkerInbound = { type: "load"; id: string };

export type StatsActivityWorkerLog = {
	type: "log";
	level: "debug" | "warn" | "error";
	msg: string;
	meta?: Record<string, unknown>;
};

export type StatsActivityWorkerOutbound =
	| { type: "activity"; id: string; points: DailyActivityPoint[] }
	| { type: "done"; id: string }
	| { type: "error"; id: string; error: string }
	| StatsActivityWorkerLog;
