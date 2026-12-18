/**
 * Remote HuggingFace weight downloads are disabled in kcode offline/intranet builds.
 */

/** One file previously fetched from a remote model hub. */
export interface PinnedHubFile {
	repo: string;
	revision: string;
	source: string;
	target: string;
	size: number;
	sha256: string;
}

/** Progress shape preserved for API compatibility. */
export interface PinnedHubFileProgress {
	target: string;
	loaded: number;
	size: number;
	totalLoaded: number;
}

/** Options for {@link installPinnedHubFiles}. */
export interface InstallPinnedHubFilesOptions {
	signal?: AbortSignal;
	onProgress?: (progress: PinnedHubFileProgress) => void;
}

/** Always returns false in offline builds. */
export async function pinnedHubFilesReady(_dir: string, _files: readonly PinnedHubFile[]): Promise<boolean> {
	return false;
}

/** Always rejects in offline builds so remote model assets are never downloaded. */
export async function installPinnedHubFiles(
	_dir: string,
	_files: readonly PinnedHubFile[],
	_options: InstallPinnedHubFilesOptions = {},
): Promise<void> {
	throw new Error("Remote model asset downloads are disabled in kcode offline/intranet build.");
}
