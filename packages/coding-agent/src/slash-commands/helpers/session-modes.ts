import type { AgentSession } from "../../session/agent-session";
import {
	cfgComputerDisplay,
	cfgComputerEnabled,
	cfgComputerMaxHeight,
	cfgComputerMaxWidth,
	cfgComputerTakeover,
} from "../../tools/settings";

/** Slow-mode value: the flex tier, or the MsgWire low-priority window state. */
function describeSlowMode(session: AgentSession): string {
	if (!session.isSlowModeEnabled()) return "off";
	if (session.model?.provider !== "msgwire") return "flex tier";
	return session.getMsgWireSlowModeLabel() ?? "low priority at the AltCli session limit";
}

/** Speed-tier selection and effective computer-use settings shown by `/session info`. */
export function sessionModeRows(session: AgentSession): [label: string, value: string][] {
	const settings = session.settings;
	const fast = session.isUltrafastModeEnabled()
		? "Ultrafast"
		: session.isFastModeEnabled()
			? "Fast (priority)"
			: "off";
	const slow = describeSlowMode(session);
	const computerEnabled = cfgComputerEnabled.get(settings);
	const computerActive = session.getEvalPreludes().some(definition => definition.name === "computer");
	return [
		["Fast tier", fast],
		["Slow mode", slow],
		["Computer use", computerEnabled ? "enabled" : "disabled"],
		["Computer prelude", computerActive ? "active" : "inactive"],
		[
			"Computer settings",
			`display=${cfgComputerDisplay.get(settings)}, maxWidth=${cfgComputerMaxWidth.get(settings)}, maxHeight=${cfgComputerMaxHeight.get(settings)}, takeover=${cfgComputerTakeover.get(settings)}`,
		],
	];
}
