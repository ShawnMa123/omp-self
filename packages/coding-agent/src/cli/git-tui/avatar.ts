/**
 * Remote commit-author avatar loading (Gravatar / GitHub API) is completely
 * disabled in kcode offline/intranet builds so commit author emails and
 * repository identities never leave the machine.
 */
export class AvatarLoader {
	constructor(_onReady: () => void) {}

	/** Always returns `null` (use local identicon; never query external avatar hosts). */
	get(_email: string, _cwd: string): string | null | undefined {
		return null;
	}
}
