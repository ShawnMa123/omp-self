import type { HostEvalPreludeDefinition } from "../../eval/preludes";
import type { ToolSession } from "../registry";

/** Disabled browser prelude stub in kcode offline/intranet builds. */
export function createBrowserPrelude(_session: ToolSession): HostEvalPreludeDefinition {
	return {
		name: "browser",
		documentation: "Browser automation is disabled in kcode offline/intranet builds.",
		javascript: "",
		python: "",
		exports: [],
		enabled: () => false,
		async invoke() {
			throw new Error("Browser automation is disabled in kcode offline/intranet builds.");
		},
	};
}
