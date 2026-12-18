import type { ReaderResponse } from "@oh-my-pi/pi-natives";

export interface LoadedHtmlPage {
	html: string;
	status: number;
	url: string;
}

export interface BrowseHooks {
	homeUrl?: string;
	ready?: { selector: string; timeoutMs: number };
	afterNavigation?: (page: unknown, signal: AbortSignal) => Promise<void>;
	shouldFallback?: (page: LoadedHtmlPage) => boolean;
	attempts?: number;
	retryDelayMs?: number;
}

/** Headless browser navigation is disabled in kcode offline/intranet builds. */
export async function browse(
	url: string,
	_signal: AbortSignal,
	_timeoutMs = 20_000,
	_hooks?: BrowseHooks,
): Promise<ReaderResponse> {
	return {
		ok: false,
		status: 0,
		url,
		contentType: "text/plain",
		body: new Uint8Array(0),
		error: "Headless browser navigation is disabled in kcode offline/intranet builds.",
	} as unknown as ReaderResponse;
}
