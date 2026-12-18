import type { Dialect, DialectDefinition, InbandScanner, InbandScannerOptions } from "./types";
import xmlDefinition from "./xml";

const DIALECT_DEFINITIONS: Record<Dialect, DialectDefinition> = {
	xml: xmlDefinition,
};

export function getDialectDefinition(dialect: Dialect): DialectDefinition {
	return DIALECT_DEFINITIONS[dialect] ?? xmlDefinition;
}

export function createInbandScanner(dialect: Dialect, options: InbandScannerOptions): InbandScanner {
	return getDialectDefinition(dialect).createScanner(options);
}
