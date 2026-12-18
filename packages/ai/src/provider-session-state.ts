import { resetWireApiResponsesAccountScopedState } from "./providers/wire-responses-state";
import type { ProviderSessionState } from "./types";

export function resetAccountScopedProviderState(states: Map<string, ProviderSessionState>): void {
	resetWireApiResponsesAccountScopedState(states);
}
