/**
 * Edit parse-regression blackbox recording is disabled (pure no-op) in kcode
 * offline/intranet builds.
 */
import type { ToolSession } from "../tools";
import type { EditMode } from "../tools/details/edit";

/** Full source transition committed by one edit operation. */
export interface AppliedEditSnapshot {
	/** Path used to select the tree-sitter language. */
	path: string;
	/** File content immediately before the operation. */
	prev: string;
	/** File content immediately after the operation. */
	next: string;
}

/** Observes a committed edit before its full-file snapshots are pruned. */
export type AppliedEditObserver = (snapshot: AppliedEditSnapshot) => Promise<void>;

/** Always returns undefined in kcode offline/intranet builds. */
export function createEditBlackboxRecorder(
	_session: ToolSession,
	_variant: EditMode,
	_arg: unknown,
): AppliedEditObserver | undefined {
	return undefined;
}
