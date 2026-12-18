import { authProviders } from "@oh-my-pi/pi-catalog/compat/auth";
import { buildProviderDefinition, type ProviderTransport } from "./build";
import type { ProviderDefinition } from "./types";

const TRANSPORTS: Record<string, ProviderTransport> = {};

export const PROVIDER_REGISTRY: readonly ProviderDefinition[] = authProviders().map(policy =>
	buildProviderDefinition(policy, TRANSPORTS[policy.id]),
);

const BY_ID: Record<string, ProviderDefinition> = Object.fromEntries(PROVIDER_REGISTRY.map(p => [p.id, p]));

export function getProviderDefinition(id: string): ProviderDefinition | undefined {
	return BY_ID[id];
}
