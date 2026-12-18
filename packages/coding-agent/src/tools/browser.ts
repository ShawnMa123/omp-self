export { createBrowserPrelude } from "./browser/host-prelude";
export { type TernKind, resolveTernKind } from "./browser/tern/kind";

/** Disabled in kcode offline/intranet builds. */
export async function applyBrowserModeChange(_headless: boolean): Promise<void> {}
