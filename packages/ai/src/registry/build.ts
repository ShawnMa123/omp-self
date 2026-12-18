import type { CompiledAuthProvider } from "@oh-my-pi/pi-catalog/compat/types";
import type { ProviderDefinition } from "./types";

export type ProviderTransport = Partial<
	Pick<
		ProviderDefinition,
		"prepareModel" | "prepareRequest" | "mapSimpleOptions" | "getApiKey" | "refreshToken" | "allowsMissingApiKey"
	>
>;

export function buildProviderDefinition(
	policy: CompiledAuthProvider,
	transport?: ProviderTransport,
): ProviderDefinition {
	const raw = policy as unknown as Record<string, unknown>;
	const envKeys = Array.isArray(raw.envKeys) ? (raw.envKeys as string[]) : undefined;
	const storeCredentialsAs = typeof raw.storeCredentialsAs === "string" ? raw.storeCredentialsAs : undefined;
	return {
		id: policy.id,
		name: policy.name,
		envKeys: envKeys?.length === 1 ? envKeys[0] : undefined,
		available: true,
		showInLoginList: policy.showInLoginList,
		storeCredentialsAs,
		...transport,
	};
}
