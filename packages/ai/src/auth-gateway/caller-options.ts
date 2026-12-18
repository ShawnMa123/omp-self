import type { SimpleStreamOptions } from "../types";

export type OptionTier = "forward" | "drop";

export function filterCallerOptions<T extends Partial<SimpleStreamOptions>>(options: T): T {
	return options;
}
