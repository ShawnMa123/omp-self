export type Dialect = "xml";

export const FALLBACK_DIALECT: Dialect = "xml";

export function preferredDialect(_modelId: string): Dialect {
	return FALLBACK_DIALECT;
}
