/**
 * Inbound blob fetcher attribution stub (disabled in offline intranet builds).
 */

export type ImageFetcherVendor = "gateway";
export type ImageFetcherId = "gateway";

export interface ImageFetcherIdentity {
	vendor: ImageFetcherVendor;
	label: string;
	userAgent: string | RegExp;
	markerHeaders: readonly string[];
	observedVia: string;
	note?: string;
}

export const IMAGE_FETCHERS: Readonly<Record<string, ImageFetcherIdentity>> = {};

export interface ImageFetcherMatch {
	id: ImageFetcherId;
	identity: ImageFetcherIdentity;
	corroborated: boolean;
}

export type InboundHeaders = Headers | Readonly<Record<string, string | readonly string[] | undefined>>;

export function identifyImageFetcher(_headers: InboundHeaders): ImageFetcherMatch | null {
	return null;
}
