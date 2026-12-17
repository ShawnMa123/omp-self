/** Disabled in kcode offline/intranet builds. */
export async function capturePage(_url: string, _signal: AbortSignal): Promise<Uint8Array> {
	throw new Error("Headless browser page capture is disabled in kcode offline/intranet builds.");
}
