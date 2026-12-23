/**
 * Marketplace auto-update is completely disabled in kcode offline/intranet builds.
 */

type MarketplaceAutoUpdateMode = "off" | "notify" | "auto";

/** Options for scheduling the startup marketplace refresh. */
export interface MarketplaceAutoUpdateOptions {
	autoUpdate: MarketplaceAutoUpdateMode;
	resolveActiveProjectRegistryPath: (cwd: string) => Promise<string | null>;
	clearPluginRootsCache: () => void;
}

export function scheduleMarketplaceAutoUpdate(_options: MarketplaceAutoUpdateOptions): void {
	// No-op in offline/intranet build.
}
