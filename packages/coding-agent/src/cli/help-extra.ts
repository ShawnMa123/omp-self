import "@oh-my-pi/pi-utils/env";
import chalk from "@oh-my-pi/pi-utils/chalk";
import { APP_NAME, CONFIG_DIR_NAME } from "@oh-my-pi/pi-utils/dirs";
import { BUILTIN_TOOL_HELP, type BuiltinToolHelp } from "../tools/builtin-names";

function renderBuiltinToolSummary(help: BuiltinToolHelp): string {
	return help.defaultState === "detected" ? `${help.summary} (when ${help.detectedWhen})` : help.summary;
}

/** Lists tools in `BUILTIN_TOOL_HELP` entry order, which ranks them by how often they are used. */
function renderBuiltinTools(group: "default" | "optional"): string {
	return Object.entries(BUILTIN_TOOL_HELP)
		.filter(([, help]) => (help.defaultState === "off") === (group === "optional"))
		.map(([name, help]) => `  ${name.padEnd(14)}- ${renderBuiltinToolSummary(help)}`)
		.join("\n");
}

export function getExtraHelpText(): string {
	return `${chalk.bold("Environment Variables:")}
  ${chalk.dim("# ProxyGw / Intranet Gateway")}
  PROXYGW_BASE_URL           - ProxyGw proxy base URL (default: http://127.0.0.1:4000/v1)
  PROXYGW_API_KEY            - ProxyGw proxy API key
  KCODE_BASE_URL             - Alias for ProxyGw / WireApi-compatible gateway base URL
  KCODE_ALLOWED_HOSTS        - Comma-separated intranet hostnames allowed by egress guard
  NODE_EXTRA_CA_CERTS        - CA bundle path (or inline PEM) for intranet TLS certificates

  ${chalk.dim("# Configuration")}
  KCODE_PROFILE              - Named profile for isolated agent state (same as --profile)
  Use \`${APP_NAME} --profile <name> --alias <command>\` to create a shell shortcut for a profile
  PI_CODING_AGENT_DIR        - Session storage directory (default: ~/${CONFIG_DIR_NAME}/agent)
  PI_SMOL_MODEL              - Override smol/fast model (see --smol)
  PI_SLOW_MODEL              - Override slow/reasoning model (see --slow)
  PI_PLAN_MODEL              - Override planning model (see --plan)
  PI_NO_PTY                  - Disable PTY-based interactive bash execution

${chalk.bold("Built-in Tools (names accepted by --tools):")}
  ${chalk.dim("# Enabled by default")}
${renderBuiltinTools("default")}

  ${chalk.dim("# Optional (off by default; enable in settings)")}
${renderBuiltinTools("optional")}

${chalk.bold("Useful Commands:")}
  ${APP_NAME} agents unpack           - Export bundled subagents to ~/${CONFIG_DIR_NAME}/agent/agents (default)
  ${APP_NAME} agents unpack --project - Export bundled subagents to ./${CONFIG_DIR_NAME}/agents`;
}
