import type { CredentialRankingStrategy, UsageFetchContext, UsageProvider, UsageReport } from "../usage";

export type RankingStrategyResolver = (provider: string) => CredentialRankingStrategy | undefined;

export const DEFAULT_USAGE_PROVIDERS: readonly UsageProvider[] = [];

export function getUsageProvider(_id: string): UsageProvider | undefined {
	return undefined;
}

export function defaultUsageProvider(_id: string): UsageProvider | undefined {
	return undefined;
}

export function defaultRankingStrategy(_provider: string): CredentialRankingStrategy | undefined {
	return undefined;
}

export async function fetchUsageReport(_provider: string, _ctx: UsageFetchContext): Promise<UsageReport | null> {
	return null;
}
