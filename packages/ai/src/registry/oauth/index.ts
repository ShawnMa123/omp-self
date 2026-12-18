import {
	authPolicyFor,
	providerDisabledReason,
	providerListedFrom,
	providerLoginWarning,
	scheduledDisablesInEffect,
} from "@oh-my-pi/pi-catalog/compat/auth";
import type { CredentialsApi, OAuthRefreshReason } from "../../auth/types";
import * as AIError from "../../error";
import { jwtExpiryMs, NEVER_EXPIRES } from "../engine/common";
import { getProviderDefinition, PROVIDER_REGISTRY } from "../registry";
import type { OAuthCredentials, OAuthProviderId, OAuthProviderInfo, OAuthProviderInterface } from "./types";

export type * from "./types";

const builtInOAuthProviders: OAuthProviderInfo[] = PROVIDER_REGISTRY.filter(
	provider => provider.login && provider.showInLoginList !== false,
).map(provider => {
	const policy = authPolicyFor(provider.id);
	return {
		id: provider.id,
		name: policy?.loginWarning === undefined ? provider.name : `${provider.name} (at your own risk)`,
		available: provider.available ?? true,
		storeCredentialsAs: provider.storeCredentialsAs,
		...(policy?.loginGroup ? { loginGroup: policy.loginGroup } : {}),
	};
});

const customOAuthProviders = new Map<string, OAuthProviderInterface>();
let unpausedProviders: ReadonlySet<string> = new Set();
let pauseRevision = 0;

export function providerPauseRevision(): number {
	return pauseRevision + scheduledDisablesInEffect();
}

function notePauseOverride(provider: string): void {
	if (providerDisabledReason(provider) !== undefined) pauseRevision++;
}

export function setUnpausedProviders(providers: Iterable<string>): void {
	const next = new Set(providers);
	if (next.size === unpausedProviders.size && [...next].every(provider => unpausedProviders.has(provider))) return;
	unpausedProviders = next;
	pauseRevision++;
}

export function registerOAuthProvider(provider: OAuthProviderInterface): void {
	customOAuthProviders.set(provider.id, provider);
	notePauseOverride(provider.id);
}

export function unregisterOAuthProvider(id: string): void {
	if (customOAuthProviders.delete(id)) notePauseOverride(id);
}

export function getOAuthProvider(id: OAuthProviderId): OAuthProviderInterface | undefined {
	return customOAuthProviders.get(id);
}

export function providerPauseReason(provider: string): string | undefined {
	if (customOAuthProviders.has(provider) || unpausedProviders.has(provider)) return undefined;
	return providerDisabledReason(provider);
}

export function assertProviderEnabled(provider: string): void {
	const reason = providerPauseReason(provider);
	if (reason !== undefined) throw new AIError.ProviderDisabledError(provider, reason);
}

export function loginRiskWarning(provider: string): string | undefined {
	return customOAuthProviders.has(provider) ? undefined : providerLoginWarning(provider);
}

export function isLoginListed(provider: OAuthProviderInfo, credentials?: Pick<CredentialsApi, "has">): boolean {
	if (customOAuthProviders.has(provider.id)) return true;
	const listedFrom = providerListedFrom(provider.id);
	return (
		listedFrom === undefined ||
		listedFrom <= Date.now() ||
		credentials?.has(provider.storeCredentialsAs ?? provider.id) === true
	);
}

export function unregisterOAuthProviders(sourceId: string): void {
	for (const [id, provider] of customOAuthProviders.entries()) {
		if (provider.sourceId === sourceId) {
			customOAuthProviders.delete(id);
			notePauseOverride(id);
		}
	}
}

export async function refreshOAuthToken(
	provider: OAuthProviderId,
	credentials: OAuthCredentials,
	signal?: AbortSignal,
	reason?: OAuthRefreshReason,
): Promise<OAuthCredentials> {
	if (!credentials) {
		throw new AIError.OAuthError(`No credentials found for ${provider}`, { kind: "validation", provider });
	}
	assertProviderEnabled(provider);
	const def = getProviderDefinition(provider);
	if (!def?.login) {
		throw new AIError.OAuthError(`Unknown auth provider: ${provider}`, { kind: "validation", provider });
	}
	return def.refreshToken ? def.refreshToken(credentials, signal, reason) : credentials;
}

export async function refreshProviderOAuthToken(
	provider: OAuthProviderId,
	credentials: OAuthCredentials,
	signal?: AbortSignal,
	reason?: OAuthRefreshReason,
): Promise<OAuthCredentials> {
	const custom = customOAuthProviders.get(provider);
	if (!custom) return refreshOAuthToken(provider, credentials, signal, reason);
	if (!custom.refreshToken) {
		throw new AIError.OAuthError(`Auth provider "${provider}" does not support token refresh`, {
			kind: "configuration",
			provider,
		});
	}
	return custom.refreshToken(credentials, signal, reason);
}

const JWT_EXPIRY_SKEW_MS = 5 * 60_000;
export function normalizeOAuthCredentialExpiry<T extends OAuthCredentials>(provider: string, credentials: T): T {
	if (authPolicyFor(provider)?.expiry !== "jwt-or-never") return credentials;
	const normalizedExpires =
		credentials.expires > 0 && credentials.expires < 10_000_000_000
			? credentials.expires * 1000
			: credentials.expires;
	const expires = jwtExpiryMs(credentials.access, JWT_EXPIRY_SKEW_MS) ?? Math.max(normalizedExpires, NEVER_EXPIRES);
	return expires === credentials.expires ? credentials : ({ ...credentials, expires } as T);
}

export async function getOAuthApiKey(
	provider: OAuthProviderId,
	credentials: Record<string, OAuthCredentials>,
): Promise<{ newCredentials: OAuthCredentials; apiKey: string } | null> {
	let creds = credentials[provider];
	if (!creds) return null;
	const policy = authPolicyFor(provider);
	creds = normalizeOAuthCredentialExpiry(provider, creds);
	if (Date.now() >= creds.expires) {
		throw new AIError.OAuthError(
			`Credential for ${provider} is expired and must be refreshed before getOAuthApiKey is called`,
			{ kind: "validation", provider },
		);
	}
	const getApiKey = getProviderDefinition(provider)?.getApiKey;
	const apiKey = getApiKey
		? getApiKey(creds)
		: policy?.apiKeyFormat === "structured"
			? JSON.stringify({
					apiEndpoint: creds.apiEndpoint,
					token: creds.access,
					enterpriseUrl: creds.enterpriseUrl,
					projectId: creds.projectId,
					refreshToken: creds.refresh,
					expiresAt: creds.expires,
					email: creds.email,
					accountId: creds.accountId,
					tokenBasedBilling: creds.tokenBasedBilling,
				})
			: creds.access;
	return { newCredentials: creds, apiKey };
}

export function getOAuthProviders(): OAuthProviderInfo[] {
	const customProviders = Array.from(customOAuthProviders.values(), provider => ({
		id: provider.id,
		name: provider.name,
		available: true,
		storeCredentialsAs: provider.storeCredentialsAs,
	}));
	const builtIns = builtInOAuthProviders.filter(
		provider => !customOAuthProviders.has(provider.id) && providerPauseReason(provider.id) === undefined,
	);
	return [...builtIns, ...customProviders];
}

export function getOAuthCredentialProvider(providerId: string): string {
	return getOAuthProviders().find(provider => provider.id === providerId)?.storeCredentialsAs ?? providerId;
}
