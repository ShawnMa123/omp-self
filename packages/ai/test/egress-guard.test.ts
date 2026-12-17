import { afterEach, describe, expect, it } from "bun:test";
import {
	__resetAllowedEgressHosts,
	EgressBlockedError,
	isEgressAllowed,
	registerAllowedEgressFromEnv,
	registerAllowedEgressHosts,
	registerAllowedEgressUrl,
	wrapFetchWithEgressGuard,
} from "../src/utils/egress-guard";

describe("egress-guard", () => {
	afterEach(() => {
		__resetAllowedEgressHosts();
	});

	it("allows loopback and RFC1918 private intranet endpoints by default", () => {
		expect(isEgressAllowed(new URL("http://127.0.0.1:4000/v1/chat/completions"))).toBe(true);
		expect(isEgressAllowed(new URL("http://localhost:4000/v1/responses"))).toBe(true);
		expect(isEgressAllowed(new URL("http://litellm.localhost:4000/v1/models"))).toBe(true);
		expect(isEgressAllowed(new URL("http://[::1]:4000/v1/models"))).toBe(true);
		expect(isEgressAllowed(new URL("http://10.1.2.3:4000/v1/models"))).toBe(true);
		expect(isEgressAllowed(new URL("http://172.16.8.9:4000/v1/chat/completions"))).toBe(true);
		expect(isEgressAllowed(new URL("http://192.168.1.10:4000/v1/chat/completions"))).toBe(true);
		expect(isEgressAllowed(new URL("http://[fd12:3456:789a::1]:4000/v1/models"))).toBe(true);
	});

	it("blocks public cloud LLM, GitHub, models.dev, and build service endpoints", () => {
		const blockedUrls = [
			"https://api.openai.com/v1/models",
			"https://api.anthropic.com/v1/messages",
			"https://generativelanguage.googleapis.com/v1beta/models",
			"https://github.com/can1357/oh-my-pi/releases",
			"https://models.dev/api.json",
			"https://huggingface.co/models",
			"https://registry.npmjs.org/@shawnma123/kcode",
		];
		for (const url of blockedUrls) {
			expect(isEgressAllowed(new URL(url))).toBe(false);
		}
	});

	it("allows registered intranet hostnames and wildcard suffixes", () => {
		expect(isEgressAllowed(new URL("https://litellm.corp.internal/v1/chat/completions"))).toBe(false);
		registerAllowedEgressUrl("https://litellm.corp.internal/v1");
		expect(isEgressAllowed(new URL("https://litellm.corp.internal/v1/chat/completions"))).toBe(true);
		expect(isEgressAllowed(new URL("https://other.corp.internal/v1/models"))).toBe(false);

		registerAllowedEgressHosts(["*.ai.corp.local"]);
		expect(isEgressAllowed(new URL("https://gw.ai.corp.local/v1/responses"))).toBe(true);
		expect(isEgressAllowed(new URL("https://evil-ai.corp.local/v1/responses"))).toBe(false);
	});

	it("registers hosts from LITELLM_BASE_URL, KCODE_BASE_URL, and KCODE_ALLOWED_HOSTS", () => {
		registerAllowedEgressFromEnv({
			LITELLM_BASE_URL: "https://litellm-gw.intra.example:8443/v1",
			KCODE_BASE_URL: "http://proxy.intra.example:4000/v1",
			KCODE_ALLOWED_HOSTS: "git.intra.example, *.llm.intra.example",
		});
		expect(isEgressAllowed(new URL("https://litellm-gw.intra.example:8443/v1/models"))).toBe(true);
		expect(isEgressAllowed(new URL("http://proxy.intra.example:4000/v1/responses"))).toBe(true);
		expect(isEgressAllowed(new URL("https://git.intra.example/api"))).toBe(true);
		expect(isEgressAllowed(new URL("https://v1.llm.intra.example/v1/chat/completions"))).toBe(true);
		expect(isEgressAllowed(new URL("https://api.openai.com/v1/chat/completions"))).toBe(false);
	});

	it("wraps fetch to throw EgressBlockedError before invoking underlying transport", async () => {
		const seen: string[] = [];
		const stubFetch = (async (input: string | URL | Request) => {
			seen.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
			return new Response("ok", { status: 200 });
		}) as typeof fetch;

		const guarded = wrapFetchWithEgressGuard(stubFetch);

		registerAllowedEgressUrl("https://litellm.corp.internal/v1");
		const okResp = await guarded("https://litellm.corp.internal/v1/chat/completions");
		expect(okResp.status).toBe(200);
		const localResp = await guarded("http://127.0.0.1:4000/v1/responses");
		expect(localResp.status).toBe(200);
		expect(seen).toHaveLength(2);

		const blocked = [
			"https://api.openai.com/v1/models",
			"https://api.anthropic.com/v1/messages",
			"https://generativelanguage.googleapis.com/v1/models",
			"https://github.com/org/repo",
			"https://models.dev/api.json",
		];
		for (const url of blocked) {
			await expect(guarded(url)).rejects.toBeInstanceOf(EgressBlockedError);
		}
		expect(seen).toHaveLength(2);
	});
});
