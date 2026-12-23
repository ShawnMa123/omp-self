import * as logger from "@oh-my-pi/pi-utils/logger";
import type { FetchImpl } from "../types";

export class EgressBlockedError extends Error {
	readonly url: string;

	constructor(url: string) {
		super(
			`Egress blocked by kcode intranet firewall: "${url}". ` +
				`Only loopback, RFC1918 private IPs, and hosts registered via ` +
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

export function registerAllowedEgressUrl(url: string): void {
	const trimmed = url.trim();
	if (!trimmed) return;
	try {
		const parsed = new URL(trimmed);
		const host = normalizeHost(parsed.hostname);
		if (host) allowedHosts.add(host);
	} catch {
		// Ignore malformed or template URLs.
	}
}

export function registerAllowedEgressHosts(hosts: readonly string[]): void {
	for (const entry of hosts) {
		for (const part of entry.split(",")) {
			const trimmed = part.trim();
			if (!trimmed) continue;
			if (trimmed.includes("://")) {
				registerAllowedEgressUrl(trimmed);
				continue;
			}
			const hostOnly = trimmed.startsWith("[")
				? trimmed.slice(0, trimmed.indexOf("]") + 1)
				: trimmed.replace(/:\d+$/, "");
			const normalized = normalizeHost(hostOnly);
			if (normalized) allowedHosts.add(normalized);
		}
	}
}

export function registerAllowedEgressFromEnv(env: Record<string, string | undefined> = process.env): void {
	if (env.KCODE_BASE_URL) registerAllowedEgressUrl(env.KCODE_BASE_URL);
	if (env.KCODE_ALLOWED_HOSTS) registerAllowedEgressHosts([env.KCODE_ALLOWED_HOSTS]);
}

export function __resetAllowedEgressHosts(): void {
	allowedHosts.clear();
}

function isLoopbackOrPrivateIp(host: string): boolean {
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
	if (host === "::1" || host === "0:0:0:0:0:0:0:1") return true;
	if (/^f[cd][0-9a-f]{2}:/i.test(host)) return true;
	return false;
}

function isExplicitlyAllowedHost(host: string): boolean {
	if (allowedHosts.has(host)) return true;
	for (const pattern of allowedHosts) {
		if (pattern.startsWith("*.") && pattern.length > 2) {
			const suffix = pattern.slice(1);
			if (host.endsWith(suffix) && host.length > suffix.length) {
				return true;
			}
		}
	}
	return false;
}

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

export function wrapFetchWithEgressGuard(fetchImpl: FetchImpl): FetchImpl {
	const guarded = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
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

export function wrapWebSocketWithEgressGuard(WebSocketCtor: typeof WebSocket): typeof WebSocket {
	class GuardedWebSocket extends WebSocketCtor {
		constructor(url: string | URL, protocols?: string | string[] | Bun.WebSocketOptions) {
			const rawUrl = url instanceof URL ? url.href : String(url);
			let parsed: URL;
			try {
				parsed = url instanceof URL ? url : new URL(rawUrl);
			} catch {
				logger.warn("WebSocket egress blocked: unparseable URL", { url: rawUrl });
				throw new EgressBlockedError(rawUrl);
			}
			if (!isEgressAllowed(parsed)) {
				logger.warn("WebSocket egress blocked by intranet firewall", { url: parsed.href, host: parsed.hostname });
				throw new EgressBlockedError(parsed.href);
			}
			super(url, protocols as string | string[] | undefined);
		}
	}
	return GuardedWebSocket;
}
