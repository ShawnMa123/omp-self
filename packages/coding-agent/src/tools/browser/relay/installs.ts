/** Browser relay extension sync is disabled in kcode offline/intranet builds. */
export function syncRelayInstallsOnStartup(): void {}
export async function syncRelayInstalls(): Promise<void> {}
export async function installRelayExtension(): Promise<string> {
	throw new Error("Browser relay is disabled in kcode offline/intranet builds.");
}
export async function registeredRelayExtensionIds(): Promise<string[]> {
	return [];
}
