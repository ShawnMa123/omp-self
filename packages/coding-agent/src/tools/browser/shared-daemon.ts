import type { UnitSnapshot } from "../../daemon/protocol";

/** Shared browser daemon is disabled in kcode offline/intranet builds. */
export function isSharedBrowserUnit(_unit: UnitSnapshot): boolean {
	return false;
}

export async function restartSharedBrowser(_unit: UnitSnapshot): Promise<UnitSnapshot> {
	throw new Error("Shared browser daemon is disabled in kcode offline/intranet builds.");
}
