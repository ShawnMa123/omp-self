import type { SearchResponse } from "../types";
import type { SearchParams } from "./base";
import { SearchProvider } from "./base";

/** Mojeek web search is disabled in kcode offline/intranet builds. */
export class MojeekProvider extends SearchProvider {
	readonly id = "mojeek" as const;
	readonly label = "Mojeek";

	async isAvailable(): Promise<boolean> {
		return false;
	}

	async search(_params: SearchParams): Promise<SearchResponse> {
		throw new Error("Web search is disabled in kcode offline/intranet builds.");
	}
}
