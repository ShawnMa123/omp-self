/** No-op browser tab supervisor stub in kcode offline/intranet builds. */
export function armIdleCloseForOwner(_ownerId: string, _idleMs: number): void {}
export function cancelIdleCloseForOwner(_ownerId: string): void {}
export function demotePersistTabsForOwner(_ownerId: string): number {
	return 0;
}
export async function freezeTabsForOwner(_ownerId: string): Promise<number> {
	return 0;
}
export async function releaseIdleTabsForOwner(_ownerId: string, _options?: { idleMs?: number }): Promise<number> {
	return 0;
}
export async function releaseTabsForOwner(_ownerId: string, _options?: { kill?: boolean }): Promise<number> {
	return 0;
}
export async function dropHeadlessTabs(): Promise<void> {}
export async function setWebKitTabsShown(_shown: boolean): Promise<void> {}
