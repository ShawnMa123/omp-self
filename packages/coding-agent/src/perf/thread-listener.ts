/**
 * Worker-thread CPU sampling listener is disabled (pure no-op) in kcode
 * offline/intranet builds.
 */

/** No-op in kcode offline/intranet builds. */
export function listenForPerfWindows(_selector: string): void {}
