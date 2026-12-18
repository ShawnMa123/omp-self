import type * as MnemopiNs from "@oh-my-pi/pi-mnemopi";
import type * as MnemopiCoreNs from "@oh-my-pi/pi-mnemopi/core";

/** Mnemopi memory backend is disabled in kcode offline/intranet builds. */
export async function loadMnemopi(): Promise<typeof MnemopiNs> {
	throw new Error("Mnemopi is disabled in kcode offline/intranet builds.");
}

export async function loadMnemopiCore(): Promise<typeof MnemopiCoreNs> {
	throw new Error("Mnemopi is disabled in kcode offline/intranet builds.");
}

export function requireMnemopi(): typeof MnemopiNs {
	throw new Error("Mnemopi is disabled in kcode offline/intranet builds.");
}

export function requireMnemopiCore(): typeof MnemopiCoreNs {
	throw new Error("Mnemopi is disabled in kcode offline/intranet builds.");
}
