import type { AuthStorage } from "./auth-storage";

export function buildSessionMetadata(
	sessionId: string,
	_provider: string,
	_authStorage: AuthStorage | undefined,
): Record<string, unknown> {
	return { user_id: JSON.stringify({ session_id: sessionId }) };
}
