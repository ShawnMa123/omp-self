/**
 * Local endpoint host classification utilities.
 */

export interface HostClassSpec {
	readonly providers?: readonly string[];
	readonly providerPrefixes?: readonly string[];
	readonly urlMarkers: readonly string[];
}

export const KNOWN_HOSTS = {} as const satisfies Record<string, HostClassSpec>;

export type KnownHost = keyof typeof KNOWN_HOSTS;

export function hostMatchesUrl(_baseUrl: string | undefined, _host: KnownHost): boolean {
	return false;
}

export function modelMatchesHost(_model: { provider: string; baseUrl: string }, _host: KnownHost): boolean {
	return false;
}

export function classifyEndpointHosts(
	_provider: string,
	_baseUrl: string,
): {
	url: Record<string, boolean>;
	model: Record<string, boolean>;
} {
	return { url: Object.create(null), model: Object.create(null) };
}

/**
 * True when `baseUrl` resolves to a loopback, RFC1918, or `.local` host.
 */
export function hasLocalLoopbackBaseUrl(
	baseUrl: string | undefined,
	options?: { stripTrailingDot?: boolean },
): boolean {
	if (!baseUrl) return false;
	let hostname: string;
	try {
		hostname = new URL(baseUrl).hostname.toLowerCase();
		if (options?.stripTrailingDot !== false && hostname.endsWith(".")) hostname = hostname.slice(0, -1);
	} catch {
		return false;
	}
	if (
		hostname === "localhost" ||
		hostname === "127.0.0.1" ||
		hostname === "0.0.0.0" ||
		hostname === "::1" ||
		hostname === "[::1]"
	) {
		return true;
	}
	if (hostname.startsWith("10.")) return true;
	if (hostname.startsWith("192.168.")) return true;
	if (/^172\.(1[6-9]|2[0-9]|3[01])\./.test(hostname)) return true;
	if (hostname.endsWith(".local")) return true;
	return false;
}
