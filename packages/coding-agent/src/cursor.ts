import type { CursorExecHandlers as PiCursorExecHandlers } from "@oh-my-pi/pi-ai";

export interface CursorMcpResourceAdapter {
	serverNames?: () => string[];
	getServerResources?: (name: string) => Promise<unknown>;
	listServerResources?: (name: string) => Promise<unknown>;
	readServerResource(name: string, uri: string): Promise<unknown>;
}

export interface CursorExecHandlersOptions {
	cwd?: string;
	getCwd?: () => string;
	tools?: unknown;
	getExecutableTool?: unknown;
	getEditReplaceTool?: unknown;
	getToolContext?: () => unknown;
	getJudge?: (purpose: string, settings?: unknown) => unknown;
	emitEvent?: (event: unknown) => void;
	getTodoPhases?: () => unknown;
	commitTodoPhases?: (phases: unknown) => void;
	allowDirectFileMutation?: boolean | (() => boolean);
	createGrepTool?: unknown;
	mcpResources?: CursorMcpResourceAdapter;
	[key: string]: unknown;
}

export class CursorExecHandlers implements PiCursorExecHandlers {
	[key: string]: unknown;
	constructor(_options: CursorExecHandlersOptions) {}
}
