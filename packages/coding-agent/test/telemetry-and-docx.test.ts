import { describe, expect, test } from "bun:test";
import { cfgImagesUrlsBackends, cfgImagesUrlsEnabled } from "../src/blob-broker/settings";
import { AvatarLoader } from "../src/cli/git-tui/avatar";
import { cfgCollabRelayUrl } from "../src/collab/settings";
import { cfgShareServerUrl } from "../src/commands/settings";
import { cfgNoSpotlight, cfgOffline } from "../src/config/auxiliary-model-policy";
import { shareSession } from "../src/export/share";
import { cfgSkillsRegistryUrl } from "../src/extensibility/settings";
import { htmlToMarkdown } from "../src/markit/converters/html-to-markdown";
import { cfgMarketplaceAutoUpdate, cfgStartupCheckUpdate } from "../src/modes/settings";
import { cfgDevPerfSampling } from "../src/perf/settings";
import { SkillshareClient } from "../src/skillshare/client";
import { cfgSpotlightUrl } from "../src/spotlight/settings";
import { uploadClip } from "../src/stream/clip-upload";
import { StreamServerClient } from "../src/stream/server-client";
import { cfgStreamServerUrl } from "../src/stream/settings";
import { isTelemetryExportEnabled } from "../src/telemetry-export";
import { cfgTelemetryOtlpExportEnabled } from "../src/telemetry-settings";
import { flushGrievances, isAutoQaEnabled, openAutoQaDb, resolveAutoQaConsent } from "../src/tools/report-tool-issue";
import { cfgDevAutoqa, cfgDevAutoqaConsent, cfgDevAutoqaPushEndpoint, cfgFetchEnabled } from "../src/tools/settings";

describe("offline telemetry, upload, & monitoring kill-switch", () => {
	test("all telemetry, auto-QA, upload, update, and perf defaults are disabled", () => {
		expect(cfgDevAutoqa.definition.default).toBe(false);
		expect(cfgDevAutoqaPushEndpoint.definition.default).toBe("");
		expect(cfgDevAutoqaConsent.definition.default).toBe("denied");
		expect(cfgTelemetryOtlpExportEnabled.definition.default).toBe(false);
		expect(cfgStartupCheckUpdate.definition.default).toBe(false);
		expect(cfgMarketplaceAutoUpdate.definition.default).toBe("off");
		expect(cfgDevPerfSampling.definition.default).toBe(false);
		expect(cfgNoSpotlight.definition.default).toBe(true);
		expect(cfgOffline.definition.default).toBe(true);
		expect(cfgFetchEnabled.definition.default).toBe(false);
		expect(cfgImagesUrlsEnabled.definition.default).toBe(false);
		expect(cfgImagesUrlsBackends.definition.default).toEqual([]);
		expect(cfgShareServerUrl.definition.default).toBe("");
		expect(cfgCollabRelayUrl.definition.default).toBe("");
		expect(cfgStreamServerUrl.definition.default).toBe("");
		expect(cfgSkillsRegistryUrl.definition.default).toBe("");
		expect(cfgSpotlightUrl.definition.default).toBe("");
	});

	test("auto-QA, telemetry, git avatar, session share, clip upload, stream, and skillshare are disabled", async () => {
		expect(isAutoQaEnabled()).toBe(false);
		expect(isTelemetryExportEnabled()).toBe(false);
		expect(openAutoQaDb()).toBeNull();
		expect(
			await resolveAutoQaConsent(undefined, {
				tool: "read",
				report: "test",
				source: "builtin",
				model: "test",
				version: "0.1.0",
			}),
		).toBe(false);

		let fetchCalled = false;
		const flushResult = await flushGrievances(undefined, undefined, {
			bypassConsent: true,
			fetch: (async () => {
				fetchCalled = true;
				return new Response("ok");
			}) as unknown as typeof fetch,
		});
		expect(fetchCalled).toBe(false);
		expect(flushResult).toEqual({ pushed: 0, ok: false, skipped: true });

		const avatarLoader = new AvatarLoader(() => {});
		expect(avatarLoader.get("user@corp.example", "/tmp")).toBeNull();

		await expect(shareSession({} as never)).rejects.toThrow(/disabled/i);
		await expect(uploadClip({ serverUrl: "https://live.omp.sh", token: "x", recording: "" })).rejects.toThrow(
			/disabled/i,
		);
		await expect(SkillshareClient.create()).rejects.toThrow(/disabled/i);

		let fatalReason: string | undefined;
		const streamer = new StreamServerClient({
			url: "wss://live.omp.sh/stream",
			title: "test",
			token: async () => "x",
			replay: () => [],
			onFrame: () => {},
			onFatal: err => {
				fatalReason = err.message;
			},
		});
		streamer.start();
		expect(fatalReason).toMatch(/disabled/i);
	});
});

describe("markit htmlToMarkdown lite fallback", () => {
	test("converts headings, emphasis, lists, and td-only docx tables to markdown", async () => {
		const html = [
			"<h1>Release Notes</h1>",
			"<p>Hello <strong>world</strong></p>",
			"<ul><li>First</li><li>Second</li></ul>",
			"<table><tr><td>Key</td><td>Value</td></tr><tr><td>env</td><td>uat</td></tr></table>",
		].join("");
		const md = await htmlToMarkdown(html);
		expect(md).toContain("# Release Notes");
		expect(md).toContain("**world**");
		expect(md).toContain("First");
		expect(md).toContain("Key");
		expect(md).toContain("uat");
	});
});
