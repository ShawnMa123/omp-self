import { providerEntry } from "../compat/providers";

export interface ModelCacheProviderIdOptions {
	apiKey?: string;
	baseUrl?: string;
}

const CREDENTIAL_SCOPED_MODEL_CACHE_PROVIDERS: Readonly<Record<string, true>> = {
	gateway: true,
};

export function resolvePiNativeModelCacheProviderId(
	providerId: string,
	scope: { baseUrl: string; apiKey?: string },
): string {
	const baseUrl = scope.baseUrl.trim().replace(/\/+$/, "");
	return `${providerId}:pi-native-v1:${Bun.hash(`${scope.apiKey ?? ""}\u0000${baseUrl}`).toString(36)}`;
}

export function isCredentialScopedModelCacheProvider(providerId: string): boolean {
	return CREDENTIAL_SCOPED_MODEL_CACHE_PROVIDERS[providerId] === true;
}

export function getDefaultModelDiscoveryBaseUrl(providerId: string): string | undefined {
	switch (providerId) {
		case "gateway":
			return Bun.env.KCODE_BASE_URL?.trim() || "http://127.0.0.1:4000/v1";
		default:
			return providerEntry(providerId)?.baseUrl;
	}
}

export function resolveModelCacheProviderId(providerId: string, options: ModelCacheProviderIdOptions = {}): string {
	if (providerId === "gateway") {
		const baseUrl = (options.baseUrl ?? getDefaultModelDiscoveryBaseUrl(providerId)!).trim().replace(/\/+$/, "");
		const scope = `${options.apiKey ?? ""}\u0000${baseUrl}`;
		return `gateway:scoped-v1:${Bun.hash(scope).toString(36)}`;
	}
	return providerId;
}
