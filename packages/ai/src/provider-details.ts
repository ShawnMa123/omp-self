import type { Api, Model, Provider, ProviderSessionState } from "./types";

export interface ProviderDetailField {
	label: string;
	value: string;
}

export interface ProviderDetails {
	provider: Provider;
	api: Api;
	fields: ProviderDetailField[];
}

export interface ProviderDetailsContext {
	model: Model<Api>;
	sessionId?: string;
	authMode?: string;
	credentialSource?: string;
	preferWebsockets?: boolean;
	providerSessionState?: Map<string, ProviderSessionState>;
}

export function getProviderDetails(ctx: ProviderDetailsContext): ProviderDetails {
	const fields: ProviderDetailField[] = [];
	if (ctx.authMode) fields.push({ label: "Auth", value: ctx.authMode });
	if (ctx.credentialSource) fields.push({ label: "Source", value: ctx.credentialSource });
	if (ctx.model.baseUrl) fields.push({ label: "Endpoint", value: ctx.model.baseUrl });
	return { provider: ctx.model.provider, api: ctx.model.api, fields };
}
