import type {
	ListResetCreditsOptions,
	RedeemResetCreditOptions,
	ResetCreditAccountStatus,
	ResetCreditRedeemOutcome,
	ResetsApi,
} from "./types";

export class ResetCredits implements ResetsApi {
	constructor(_deps?: unknown) {}

	async list(_options?: ListResetCreditsOptions): Promise<ResetCreditAccountStatus[]> {
		return [];
	}

	async redeem(_options: RedeemResetCreditOptions): Promise<ResetCreditRedeemOutcome> {
		return { ok: false, code: "unsupported" };
	}
}

export function createResetsApi(): ResetsApi {
	return new ResetCredits();
}
