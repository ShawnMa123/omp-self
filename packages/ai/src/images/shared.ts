import type { ImageContent } from "../types";

export const PROVIDER_IMAGE_OMISSION_TEXT = "[Image omitted: unsupported or over request budget]";

export function formatProviderImageOmission(count: number): string {
	return count === 1
		? PROVIDER_IMAGE_OMISSION_TEXT
		: `[${count} images omitted: unsupported or over request budget]`;
}

export function isEmbeddedImageContent(block: unknown): block is ImageContent {
	return (
		typeof block === "object" &&
		block !== null &&
		(block as { type?: unknown }).type === "image" &&
		typeof (block as { data?: unknown }).data === "string"
	);
}
