import { providerEntries } from "@oh-my-pi/pi-catalog/compat/providers";
import { $env, $pickenv } from "@oh-my-pi/pi-utils";
import { PROVIDER_REGISTRY } from "./registry";

type KeyResolver = string | (() => string | undefined);

const CATALOG_ENTRY_ENV_KEYS = Object.values(providerEntries()).flatMap(provider => {
	const envVars = provider.envVars;
	if (!envVars || envVars.length === 0) return [];
	const resolver: KeyResolver = envVars.length === 1 ? envVars[0] : () => $pickenv(...envVars);
	return [[provider.id, resolver] as [string, KeyResolver]];
});

const serviceProviderMap: Record<string, KeyResolver> = {
	...Object.fromEntries(CATALOG_ENTRY_ENV_KEYS),
	...Object.fromEntries(
		PROVIDER_REGISTRY.flatMap(provider =>
			provider.envKeys != null ? [[provider.id, provider.envKeys] as [string, KeyResolver]] : [],
		),
	),
};

export function getEnvApiKey(provider: string): string | undefined {
	const resolver = serviceProviderMap[provider];
	if (typeof resolver === "string") {
		return $env[resolver];
	}
	return resolver?.();
}

export function getEnvApiKeyName(provider: string): string | undefined {
	const resolver = serviceProviderMap[provider];
	return typeof resolver === "string" ? resolver : undefined;
}

export function listProvidersWithEnvKey(): string[] {
	return Object.keys(serviceProviderMap);
}
