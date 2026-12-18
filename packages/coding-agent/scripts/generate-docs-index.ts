import { gzipSync } from "node:zlib";

export interface DocsIndexPayload {
	readonly files: readonly string[];
	readonly bodies: readonly string[];
	readonly payload: string;
}

/** Build an empty docs index payload for offline standalone builds. */
export async function buildDocsIndexPayload(): Promise<DocsIndexPayload> {
	const files: string[] = [];
	const bodies: string[] = [];
	const bodiesB64 = Buffer.from(gzipSync(Buffer.from(JSON.stringify(bodies)), { level: 9 })).toString("base64");
	return {
		files,
		bodies,
		payload: `${JSON.stringify(files)}\n${bodiesB64}`,
	};
}
