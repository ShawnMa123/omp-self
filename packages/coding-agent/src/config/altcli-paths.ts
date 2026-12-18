import * as os from "node:os";
import * as path from "node:path";

/** Paths to AltCli Code's user data and configuration file. */
export interface AltCliPaths {
	configDir: string;
	configFile: string;
}

/** Resolves AltCli Code's user paths, honoring `ALTCLI_CONFIG_DIR` in `env`. */
export function resolveAltCliPaths(
	home: string = os.homedir(),
	env: Readonly<Record<string, string | undefined>> = process.env,
): AltCliPaths {
	const override = env.ALTCLI_CONFIG_DIR?.trim();
	if (override) {
		const configDir = path.resolve(override);
		return { configDir, configFile: path.join(configDir, ".altcli.json") };
	}
	return { configDir: path.join(home, ".altcli"), configFile: path.join(home, ".altcli.json") };
}
