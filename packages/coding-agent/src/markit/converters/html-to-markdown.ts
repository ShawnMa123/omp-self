import { renderHtml } from "@oh-my-pi/pi-natives";
import TurndownService, { gfm, type TurndownNode } from "@oh-my-pi/pi-utils/turndown";

function collectRows(node: TurndownNode): TurndownNode[] {
	const rows: TurndownNode[] = [];
	const stack: TurndownNode[] = [];
	const pushChildren = (parent: TurndownNode): void => {
		const children = parent.children;
		for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]!);
	};
	pushChildren(node);
	while (stack.length > 0) {
		const child = stack.pop()!;
		if (child.nodeName === "TR") {
			rows.push(child);
		} else if (child.nodeName !== "TABLE") {
			pushChildren(child);
		}
	}
	return rows;
}

let cachedTurndown: TurndownService | undefined;

function getFallbackTurndown(): TurndownService {
	if (cachedTurndown) return cachedTurndown;
	const service = new TurndownService({
		headingStyle: "atx",
		codeBlockStyle: "fenced",
		bulletListMarker: "-",
	});
	service.use(gfm);
	// GFM's default table rule skips tables whose first row uses `<td>` instead of `<th>`,
	// which is common in Word (`.docx`) documents converted by mammoth.
	service.addRule("docxFallbackTable", {
		skipContent: true,
		filter: "table",
		replacement(_content, node) {
			const rows = collectRows(node);
			if (rows.length === 0) return "";
			const lines: string[] = [];
			for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
				const row = rows[rowIndex]!;
				const cells = Array.from(row.children).filter(c => c.nodeName === "TH" || c.nodeName === "TD");
				if (cells.length === 0) continue;
				const values = cells.map(cell =>
					service
						.convertChildren(cell)
						.trim()
						.replace(/\r?\n+/g, " ")
						.replace(/\|/g, "\\|"),
				);
				lines.push(`| ${values.join(" | ")} |`);
				if (lines.length === 1) {
					lines.push(`| ${cells.map(() => "---").join(" | ")} |`);
				}
			}
			return lines.length > 0 ? `\n\n${lines.join("\n")}\n\n` : "";
		},
	});
	cachedTurndown = service;
	return service;
}

/**
 * Convert HTML to Markdown using the native `renderHtml` addon when compiled in
 * (`full` feature), falling back to the pure-JS Turndown converter in `lite` builds.
 */
export async function htmlToMarkdown(html: string): Promise<string> {
	if (typeof renderHtml === "function") {
		return (await renderHtml(html, { mode: "full" })).trim();
	}
	return getFallbackTurndown().turndown(html).trim();
}
