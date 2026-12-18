import type { OAuthBrowserSessionRequest } from "@oh-my-pi/pi-ai/oauth/types";

/** Interactive browser sign-in is disabled in kcode offline/intranet builds. */
export async function captureBrowserSession(
	_request: OAuthBrowserSessionRequest,
	_signal?: AbortSignal,
): Promise<string> {
	throw new Error("Browser OAuth sign-in is disabled in kcode offline/intranet builds.");
}
