import * as logger from "@oh-my-pi/pi-utils/logger";
import type { FetchImpl } from "../types";

/**
 * Thrown when outbound HTTP/HTTPS/WS traffic targets a host outside the
 * intranet / LiteLLM allowlist.
 */
export class EgressBlockedError extends Error {
	readonly url: string;

	constructor(url: string) {
		super(
			`Egress blocked by kcode intranet firewall: "${url}". ` +
				`Only loopback, RFC1918 private IPs, and hosts registered via LITELLM_BASE_URL, ` +
				`KCODE_BASE_URL, KCODE_ALLOWED_HOSTS, or models.yml are permitted.`,
		);
		this.name = "EgressBlockedError";
		this.url = url;
	}
}

const allowedHosts = new Set<string>();

function normalizeHost(raw: string): string {
	return raw
		.trim()
		.toLowerCase()
		.replace(/^\[|\]$/g, "")
		.replace(/\.+$/, "");
}

/** Register the hostname of a URL (e.g. a LiteLLM or corporate intranet endpoint) as allowed. */
export function registerAllowedEgressUrl(url: string): void {
	const trimmed = url.trim();
	if (!trimmed) return;
	try {
		const parsed = new URL(trimmed);
		const host = normalizeHost(parsed.hostname);
		if (host) allowedHosts.add(host);
	} catch {
		// Ignore malformed or template URLs; callers may pass bare hostnames via registerAllowedEgressHosts.
	}
}

/** Register one or more hostnames (or `*.domain` suffixes) as allowed egress targets. */
export function registerAllowedEgressHosts(hosts: readonly string[]): void {
	for (const entry of hosts) {
		for (const part of entry.split(",")) {
			const trimmed = part.trim();
			if (!trimmed) continue;
			if (trimmed.includes("://")) {
				registerAllowedEgressUrl(trimmed);
				continue;
			}
			// Strip optional `:port` on non-IPv6 hostnames.
			const hostOnly = trimmed.startsWith("[")
				? trimmed.slice(0, trimmed.indexOf("]") + 1)
				: trimmed.replace(/:\d+$/, "");
			const normalized = normalizeHost(hostOnly);
			if (normalized) allowedHosts.add(normalized);
		}
	}
}

/** Register allowed egress hosts from standard kcode/LiteLLM environment variables. */
export function registerAllowedEgressFromEnv(env: Record<string, string | undefined> = process.env): void {
	if (env.LITELLM_BASE_URL) registerAllowedEgressUrl(env.LITELLM_BASE_URL);
	if (env.KCODE_BASE_URL) registerAllowedEgressUrl(env.KCODE_BASE_URL);
	if (env.KCODE_ALLOWED_HOSTS) registerAllowedEgressHosts([env.KCODE_ALLOWED_HOSTS]);
}

/** Test seam: clears all dynamically registered allowed hosts. */
export function __resetAllowedEgressHosts(): void {
	allowedHosts.clear();
}

function isLoopbackOrPrivateIp(host: string): boolean {
	// IPv4: loopback 127.0.0.0/8, RFC1918 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16
	const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
	if (v4) {
		const a = Number(v4[1]);
		const b = Number(v4[2]);
		const c = Number(v4[3]);
		const d = Number(v4[4]);
		if (a > 255 || b > 255 || c > 255 || d > 255) return false;
		if (a === 127) return true;
		if (a === 10) return true;
		if (a === 172 && b >= 16 && b <= 31) return true;
		if (a === 192 && b === 168) return true;
		return false;
	}

	// IPv6 loopback (::1) and Unique Local Address (fc00::/7 => fc.. / fd..)
	if (host === "::1" || host === "0:0:0:0:0:0:0:1") return true;
	if (/^f[cd][0-9a-f]{2}:/i.test(host)) return true;

	return false;
}

function isExplicitlyAllowedHost(host: string): boolean {
	if (allowedHosts.has(host)) return true;
	for (const pattern of allowedHosts) {
		if (pattern.startsWith("*.") && pattern.length > 2) {
			const suffix = pattern.slice(1); // ".corp.internal"
			if (host.endsWith(suffix) && host.length > suffix.length) {
				return true;
			}
		}
	}
	return false;
}

/**
 * Returns true if `url` is permitted by the intranet egress policy:
 * loopback, RFC1918 / IPv6 ULA private networks, or explicitly registered hosts.
 */
export function isEgressAllowed(url: URL): boolean {
	const protocol = url.protocol.toLowerCase();
	if (protocol === "data:" || protocol === "blob:" || protocol === "file:") {
		return true;
	}
	if (protocol !== "http:" && protocol !== "https:" && protocol !== "ws:" && protocol !== "wss:") {
		return false;
	}

	const host = normalizeHost(url.hostname);
	if (!host) return false;

	if (host === "localhost" || host.endsWith(".localhost")) {
		return true;
	}
	if (isLoopbackOrPrivateIp(host)) {
		return true;
	}
	return isExplicitlyAllowedHost(host);
}

/**
 * Wraps `fetchImpl` so any request targeting a host outside the intranet
 * allowlist throws {@link EgressBlockedError} before DNS/TCP I/O.
 */
export function wrapFetchWithEgressGuard(fetchImpl: FetchImpl): FetchImpl {
	const guarded = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
		// Local Unix domain socket IPC (e.g. daemon) never leaves the host.
		if (init && "unix" in init && (init as { unix?: unknown }).unix) {
			return fetchImpl(input, init);
		}
		const rawUrl = input instanceof URL ? input.href : input instanceof Request ? input.url : String(input);
		let parsed: URL;
		try {
			parsed = input instanceof URL ? input : new URL(rawUrl);
		} catch {
			logger.warn("Egress blocked: unparseable URL", { url: rawUrl });
			return Promise.reject(new EgressBlockedError(rawUrl));
		}
		if (!isEgressAllowed(parsed)) {
			logger.warn("Egress blocked by intranet firewall", { url: parsed.href, host: parsed.hostname });
			return Promise.reject(new EgressBlockedError(parsed.href));
		}
		return fetchImpl(input, init);
	};

	if (fetchImpl.preconnect) {
		guarded.preconnect = fetchImpl.preconnect;
	}
	return guarded;
}
