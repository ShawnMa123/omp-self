import type { ForeignSessionInfo, ForeignSessionStore } from "./foreign-session-store";
import type { SessionManager } from "./session-manager";

export class AgySessionStore implements ForeignSessionStore {
	readonly source = "agy" as const;
	readonly label = "External";
	async list(_cwd?: string): Promise<ForeignSessionInfo[]> {
		return [];
	}
	async load(_session: ForeignSessionInfo): Promise<SessionManager> {
		throw new Error("External session import is disabled in offline build.");
	}
}
