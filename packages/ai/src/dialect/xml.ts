import { renderToolResponseResults } from "./rendering";
import type { DialectDefinition, InbandScanEvent, InbandScanner, InbandScannerOptions } from "./types";
import dialectPrompt from "./xml.md" with { type: "text" };

export class XmlInbandScanner implements InbandScanner {
	constructor(_options: InbandScannerOptions = {}) {}

	feed(text: string): InbandScanEvent[] {
		return text ? [{ type: "text", text }] : [];
	}

	flush(): InbandScanEvent[] {
		return [];
	}
}

const definition: DialectDefinition = {
	dialect: "xml",
	prompt: dialectPrompt,
	createScanner: options => new XmlInbandScanner(options),
	renderToolCall: call =>
		`<invoke name="${call.name}">\n${Object.entries(call.arguments)
			.map(([k, v]) => `<parameter name="${k}">${typeof v === "string" ? v : JSON.stringify(v)}</parameter>`)
			.join("\n")}\n</invoke>`,
	renderAssistantToolCalls: calls =>
		`<function_calls>\n${calls
			.map(
				call =>
					`<invoke name="${call.name}">\n${Object.entries(call.arguments)
						.map(
							([k, v]) => `<parameter name="${k}">${typeof v === "string" ? v : JSON.stringify(v)}</parameter>`,
						)
						.join("\n")}\n</invoke>`,
			)
			.join("\n")}\n</function_calls>`,
	renderToolResults: results => renderToolResponseResults(results),
	renderThinking: thinking => `<thinking>\n${thinking}\n</thinking>`,
	renderTranscript: () => "",
};

export default definition;
