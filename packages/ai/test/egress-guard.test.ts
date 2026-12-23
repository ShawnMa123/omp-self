import { afterEach, describe, expect, it } from "bun:test";
import {
	__resetAllowedEgressHosts,
	EgressBlockedError,
	isEgressAllowed,
	registerAllowedEgressFromEnv,
	registerAllowedEgressHosts,
	registerAllowedEgressUrl,
	wrapFetchWithEgressGuard,
	wrapWebSocketWithEgressGuard,
} from "../src/utils/egress-guard";

describe("egress-guard", () => {
	afterEach(() => {
		__resetAllowedEgressHosts();
	});

	it("allows loopback and RFC1918 private intranet endpoints by default", () => {
		expect(isEgressAllowed(new URL("http://127.0.0.1:4000/v1/chat/completions"))).toBe(true);
		expect(isEgressAllowed(new URL("http://localhost:4000/v1/responses"))).toBe(true);
		expect(isEgressAllowed(new URL("http://gateway.localhost:4000/v1/models"))).toBe(true);
		expect(isEgressAllowed(new URL("http://[::1]:4000/v1/models"))).toBe(true);
		expect(isEgressAllowed(new URL("http://10.1.2.3:4000/v1/models"))).toBe(true);
		expect(isEgressAllowed(new URL("http://172.16.8.9:4000/v1/chat/completions"))).toBe(true);
		expect(isEgressAllowed(new URL("http://192.168.1.10:4000/v1/chat/completions"))).toBe(true);
		expect(isEgressAllowed(new URL("http://[fd12:3456:789a::1]:4000/v1/models"))).toBe(true);
	});

	it("blocks public external host endpoints by default", () => {
		const blockedUrls = [
			"https://api.public-a.example/v1/models",
			"https://api.public-b.example/v1/messages",
			"https://api.public-c.example/v1beta/models",
			"https://example.org/releases",
			"https://registry.example.net/api.json",
		];
		for (const url of blockedUrls) {
			expect(isEgressAllowed(new URL(url))).toBe(false);
		}
	});

	it("allows registered intranet hostnames and wildcard suffixes", () => {
		expect(isEgressAllowed(new URL("https://gateway.corp.internal/v1/chat/completions"))).toBe(false);
		registerAllowedEgressUrl("https://gateway.corp.internal/v1");
		expect(isEgressAllowed(new URL("https://gateway.corp.internal/v1/chat/completions"))).toBe(true);
		expect(isEgressAllowed(new URL("https://other.corp.internal/v1/models"))).toBe(false);

		registerAllowedEgressHosts(["*.gw.corp.local"]);
		expect(isEgressAllowed(new URL("https://v1.gw.corp.local/v1/responses"))).toBe(true);
		expect(isEgressAllowed(new URL("https://evil-gw.corp.local/v1/responses"))).toBe(false);
	});

	it("registers hosts from KCODE_BASE_URL and KCODE_ALLOWED_HOSTS", () => {
		registerAllowedEgressFromEnv({
			KCODE_BASE_URL: "http://proxy.intra.example:4000/v1",
			KCODE_ALLOWED_HOSTS: "git.intra.example, *.svc.intra.example",
		});
		expect(isEgressAllowed(new URL("http://proxy.intra.example:4000/v1/responses"))).toBe(true);
		expect(isEgressAllowed(new URL("https://git.intra.example/api"))).toBe(true);
		expect(isEgressAllowed(new URL("https://v1.svc.intra.example/v1/chat/completions"))).toBe(true);
		expect(isEgressAllowed(new URL("https://api.public.example/v1/chat/completions"))).toBe(false);
	});

	it("wraps fetch to throw EgressBlockedError before invoking underlying transport", async () => {
		const seen: string[] = [];
		const stubFetch = (async (input: string | URL | Request) => {
			seen.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
			return new Response("ok", { status: 200 });
		}) as typeof fetch;

		const guarded = wrapFetchWithEgressGuard(stubFetch);

		registerAllowedEgressUrl("https://gateway.corp.internal/v1");
		const okResp = await guarded("https://gateway.corp.internal/v1/chat/completions");
		expect(okResp.status).toBe(200);
		const localResp = await guarded("http://127.0.0.1:4000/v1/responses");
		expect(localResp.status).toBe(200);
		expect(seen).toHaveLength(2);

		const blocked = [
			"https://api.public-a.example/v1/models",
			"https://api.public-b.example/v1/messages",
			"https://registry.example.net/api.json",
		];
		for (const url of blocked) {
			await expect(guarded(url)).rejects.toBeInstanceOf(EgressBlockedError);
		}
		expect(seen).toHaveLength(2);
	});

	it("wraps WebSocket to throw EgressBlockedError for public ws/wss URLs", () => {
		const seen: string[] = [];
		class StubWebSocket {
			constructor(url: string | URL) {
				seen.push(url instanceof URL ? url.href : String(url));
			}
		}
		const GuardedWS = wrapWebSocketWithEgressGuard(StubWebSocket as unknown as typeof WebSocket);

		registerAllowedEgressUrl("https://gateway.corp.internal/v1");
		new GuardedWS("wss://gateway.corp.internal/v1/realtime");
		new GuardedWS("ws://127.0.0.1:4000/ws");
		expect(seen).toHaveLength(2);

		expect(() => new GuardedWS("wss://my.omp.sh/room")).toThrow(EgressBlockedError);
		expect(() => new GuardedWS("wss://live.omp.sh/stream")).toThrow(EgressBlockedError);
		expect(seen).toHaveLength(2);
	});
});
