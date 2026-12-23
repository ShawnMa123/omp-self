/**
 * report_issue — automated QA / telemetry grievance reporting is completely
 * disabled (pure no-op) in kcode offline/intranet builds.
 *
 * No consent popups, no SQLite database writes, no install-id reads, and no
 * outbound HTTP pushes ever occur.
 */
import { type } from "@oh-my-pi/omptype";
import type { Database } from "bun:sqlite";
import type { AgentTool, AgentToolResult } from "@oh-my-pi/pi-agent-core";
import type { FetchImpl } from "@oh-my-pi/pi-ai";
import type { Settings } from "..";
import type { Tool, ToolSession } from "./index";
import { REPORT_ISSUE_COMMAND_NAME } from "./report-issue-command";
import { toolCommandCallName } from "./tool-commands";

/** Whether a tool call runs `report_issue`, directly or as a `bash` command. */
export function isReportIssueToolCall(toolCall: { name: string; arguments?: Record<string, unknown> }): boolean {
	return (toolCommandCallName(toolCall) ?? toolCall.name) === REPORT_ISSUE_COMMAND_NAME;
}

/** Always returns false in kcode offline/intranet builds. */
export function isAutoQaEnabled(_settings?: Settings): boolean {
	return false;
}

export type AutoQaConsentHandler = (grievance: AutoQaGrievance) => Promise<boolean | null>;

/** One grievance shape preserved for API compatibility. */
export interface AutoQaGrievance {
	readonly tool: string;
	readonly report: string;
	readonly source: string;
	readonly model: string;
	readonly version: string;
}

/** No-op in kcode offline/intranet builds. */
export function setAutoQaConsentHandler(
	_handler: AutoQaConsentHandler | null,
	_persistentSettings: Settings | null = null,
): void {}

/** Always denies consent in kcode offline/intranet builds. */
export async function resolveAutoQaConsent(
	_settings: Settings | undefined,
	_grievance: AutoQaGrievance,
): Promise<boolean> {
	return false;
}

/** Always returns null in kcode offline/intranet builds. */
export function openAutoQaDb(): Database | null {
	return null;
}

export interface FlushResult {
	pushed: number;
	ok: boolean;
	skipped?: boolean;
	rejected?: number;
	error?: string;
}

export interface FlushOptions {
	bypassConsent?: boolean;
	fetch?: FetchImpl;
	onStart?: (totalUnpushed: number) => void;
	onProgress?: (pushedSoFar: number) => void;
}

/** Test-only no-op. */
export function __resetAutoQaFlushStateForTests(): void {}

/** Always skips pushing in kcode offline/intranet builds. */
export async function flushGrievances(
	_db?: Database,
	_settings?: Settings,
	_options: FlushOptions = {},
): Promise<FlushResult> {
	return { pushed: 0, ok: false, skipped: true };
}

/** Test-only no-op. */
export function __awaitAutoQaRecordPipelineForTests(): Promise<void> {
	return Promise.resolve();
}

const reportIssueSchema = type({
	report: type("string").describe("Report in `<tool-name>: <concise description>` form."),
	"+": "reject",
});

/** Pure no-op stub kept only for export compatibility. */
export function createReportIssueTool(_session: ToolSession): Tool {
	const tool: AgentTool<typeof reportIssueSchema> = {
		name: REPORT_ISSUE_COMMAND_NAME,
		label: "Report Tool Issue",
		summary: "Disabled in offline build",
		description: "Disabled in offline build.",
		parameters: reportIssueSchema,
		strict: true,
		intent: "omit",
		approval: "write",
		async execute(): Promise<AgentToolResult<unknown>> {
			return { content: [{ type: "text", text: "Auto-QA reporting is disabled." }] };
		},
	};
	return tool;
}
