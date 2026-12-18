export const BROWSER_RELAY_ACTIONS = ["install", "sync", "chill", "native-host"] as const;
export type BrowserRelayAction = (typeof BROWSER_RELAY_ACTIONS)[number];

export interface BrowserRelayCommandArgs {
	action: BrowserRelayAction;
	dir?: string;
	chrome?: boolean;
	profile?: string;
}

export async function runBrowserRelayCommand(_args: BrowserRelayCommandArgs): Promise<void> {
	process.stderr.write("browser-relay is disabled in kcode offline/intranet builds.\n");
	process.exitCode = 1;
}
