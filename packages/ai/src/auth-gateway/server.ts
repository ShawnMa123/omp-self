import type { AuthGatewayBootOptions, AuthGatewayRouteOptions } from "./dispatch";
import type { AuthGatewayServerHandle } from "./types";

export type AuthGatewayHandle = AuthGatewayServerHandle;

export function createAuthGatewayRouter(_options: AuthGatewayRouteOptions): {
	route(req: Request, peer?: string): Promise<Response>;
	close(): Promise<void>;
} {
	return {
		route: async () => new Response(JSON.stringify({ error: "auth-gateway disabled" }), { status: 503 }),
		close: async () => {},
	};
}

export function startAuthGateway(_options: AuthGatewayBootOptions): AuthGatewayServerHandle {
	throw new Error("auth-gateway is disabled in kcode offline build.");
}
