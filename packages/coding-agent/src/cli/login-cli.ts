import { APP_NAME, CONFIG_DIR_NAME } from "@oh-my-pi/pi-utils";
import chalk from "@oh-my-pi/pi-utils/chalk";

/**
 * Cloud OAuth login is disabled in kcode offline/intranet builds.
 * Configure LiteLLM via LITELLM_BASE_URL / LITELLM_API_KEY or ~/.kcode/agent/models.yml.
 */
export async function runLoginCommand(_provider: string | undefined): Promise<void> {
	process.stderr.write(
		chalk.yellow(
			`Cloud OAuth login is disabled in ${APP_NAME} offline/intranet build.\n` +
				`Configure your local/intranet LiteLLM gateway via LITELLM_BASE_URL / LITELLM_API_KEY ` +
				`or ~/${CONFIG_DIR_NAME}/agent/models.yml.\n`,
		),
	);
	process.exitCode = 1;
}
