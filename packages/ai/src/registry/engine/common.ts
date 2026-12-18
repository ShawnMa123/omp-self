export const NEVER_EXPIRES = Number.MAX_SAFE_INTEGER;

export function decodeJwtPayload(token: string): Record<string, unknown> | null {
	const parts = token.split(".");
	if (parts.length !== 3 || !parts[1]) return null;
	try {
		const payload: unknown = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf-8"));
		return typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

export function jwtExpiryMs(token: string, skewMs = 0): number | undefined {
	const payload = decodeJwtPayload(token);
	if (!payload) return undefined;
	const exp = Reflect.get(payload, "exp");
	if (typeof exp !== "number" || !Number.isFinite(exp)) return undefined;
	return Math.max(0, exp * 1000 - skewMs);
}
