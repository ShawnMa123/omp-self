import type { ClipUploadResponse } from "@oh-my-pi/pi-wire";

export interface ClipUploadOptions {
	/** Stream server base URL (`stream.serverUrl`). */
	serverUrl: string;
	/** Stencil bearer token. */
	token: string;
	/** `.ompcast` file contents. */
	recording: string;
	/** Replaces the recording's title. */
	title?: string;
	description?: string;
}

/** Clip upload is disabled in kcode offline/intranet builds. */
export async function uploadClip(_options: ClipUploadOptions): Promise<ClipUploadResponse> {
	throw new Error("Clip upload is disabled in kcode offline/intranet builds.");
}
