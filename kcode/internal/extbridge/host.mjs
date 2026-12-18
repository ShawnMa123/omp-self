// Zero-dependency Node.js 25 Extension Host for omp / pi community plugins.
// Communicates with the kcode Go core via newline-delimited JSON-RPC 2.0 on stdio.

import * as readline from "node:readline";
import * as moduleAPI from "node:module";
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";

const stdout = process.stdout;
const stderr = process.stderr;

// --- Minimal JSON-RPC 2.0 transport over stdio ---
let nextHostReqId = 1;
const pendingHostCalls = new Map();

function writeFrame(obj) {
	stdout.write(JSON.stringify(obj) + "\n");
}

function callGoHost(method, params) {
	return new Promise((resolve, reject) => {
		const id = nextHostReqId++;
		pendingHostCalls.set(id, { resolve, reject });
		writeFrame({ jsonrpc: "2.0", id, method, params });
	});
}

// --- Zero-dependency TypeBox / Zod JSON-Schema Shim ---
const OPTIONAL_BRAND = Symbol("kcode.optional");

function makeType(schema, opts) {
	return opts && typeof opts === "object" ? { ...schema, ...opts } : schema;
}

const TypeShim = {
	String: (opts) => makeType({ type: "string" }, opts),
	Number: (opts) => makeType({ type: "number" }, opts),
	Integer: (opts) => makeType({ type: "integer" }, opts),
	Boolean: (opts) => makeType({ type: "boolean" }, opts),
	Null: (opts) => makeType({ type: "null" }, opts),
	Any: (opts) => makeType({}, opts),
	Unknown: (opts) => makeType({}, opts),
	Literal: (val, opts) => makeType({ const: val }, opts),
	Enum: (enumObj, opts) => makeType({ enum: Object.values(enumObj) }, opts),
	Array: (items, opts) => makeType({ type: "array", items: lowerSchema(items) }, opts),
	Record: (_key, val, opts) => makeType({ type: "object", additionalProperties: lowerSchema(val) }, opts),
	Union: (anyOf, opts) => makeType({ anyOf: (anyOf || []).map(lowerSchema) }, opts),
	Intersect: (allOf, opts) => makeType({ allOf: (allOf || []).map(lowerSchema) }, opts),
	Optional: (schema) => ({ ...lowerSchema(schema), [OPTIONAL_BRAND]: true }),
	Unsafe: (raw) => lowerSchema(raw),
	Object: (props = {}, opts = {}) => {
		const properties = {};
		const required = [];
		for (const [k, v] of Object.entries(props)) {
			if (v && typeof v === "object" && v[OPTIONAL_BRAND]) {
				const copy = { ...v };
				delete copy[OPTIONAL_BRAND];
				properties[k] = lowerSchema(copy);
			} else {
				properties[k] = lowerSchema(v);
				required.push(k);
			}
		}
		const res = { type: "object", properties, ...opts };
		if (required.length > 0) res.required = required;
		return res;
	},
};

function StringEnum(values, opts) {
	return makeType({ type: "string", enum: [...values] }, opts);
}

function lowerSchema(s) {
	if (!s || typeof s !== "object") {
		if (typeof s === "function" && typeof s.toJsonSchema === "function") {
			return s.toJsonSchema();
		}
		return { type: "object", properties: {} };
	}
	if (typeof s.toJsonSchema === "function") return s.toJsonSchema();
	if (Array.isArray(s)) return s.map(lowerSchema);
	const out = {};
	for (const [k, v] of Object.entries(s)) {
		out[k] = v && typeof v === "object" ? lowerSchema(v) : v;
	}
	return out;
}

// --- Built-in Compatibility Virtual Modules via Node 25 module.registerHooks ---
const VIRTUAL_MODULES = {
	"@sinclair/typebox": `
		const T = globalThis.__kcodeShims.Type;
		export const Type = T;
		export default { Type: T };
	`,
	"@oh-my-pi/omptype": `
		const T = globalThis.__kcodeShims.Type;
		export const Type = T;
		export const type = (def) => ({ toJsonSchema: () => ({ type: "object", properties: {} }), def });
		export default { Type: T, type };
	`,
	"@oh-my-pi/omptype/typebox": `
		export const Type = globalThis.__kcodeShims.Type;
	`,
	"@mariozechner/pi-ai": `
		export const StringEnum = globalThis.__kcodeShims.StringEnum;
		export const Type = globalThis.__kcodeShims.Type;
	`,
	"@oh-my-pi/pi-ai": `
		export const StringEnum = globalThis.__kcodeShims.StringEnum;
		export const Type = globalThis.__kcodeShims.Type;
	`,
	"@mariozechner/pi-coding-agent": `
		export const defineTool = (t) => t;
		export const parseFrontmatter = globalThis.__kcodeShims.parseFrontmatter;
		export const stripFrontmatter = globalThis.__kcodeShims.stripFrontmatter;
		export const StringEnum = globalThis.__kcodeShims.StringEnum;
		export const Type = globalThis.__kcodeShims.Type;
	`,
	"@oh-my-pi/pi-coding-agent": `
		export const defineTool = (t) => t;
		export const parseFrontmatter = globalThis.__kcodeShims.parseFrontmatter;
		export const stripFrontmatter = globalThis.__kcodeShims.stripFrontmatter;
		export const StringEnum = globalThis.__kcodeShims.StringEnum;
		export const Type = globalThis.__kcodeShims.Type;
	`,
	"@oh-my-pi/pi-utils": `
		export const logger = globalThis.__kcodeShims.logger;
		export const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
	`,
};

function parseFrontmatter(src) {
	const norm = String(src ?? "").replace(/\r\n/g, "\n");
	if (!norm.startsWith("---\n")) return { frontmatter: {}, body: norm };
	const end = norm.indexOf("\n---\n", 4);
	if (end < 0) return { frontmatter: {}, body: norm };
	const header = norm.slice(4, end);
	const body = norm.slice(end + 5);
	const frontmatter = {};
	for (const line of header.split("\n")) {
		const idx = line.indexOf(":");
		if (idx <= 0) continue;
		const k = line.slice(0, idx).trim();
		const v = line.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
		if (k) frontmatter[k] = v;
	}
	return { frontmatter, body };
}

const hostLogger = {
	debug: (...a) => stderr.write("[plugin:debug] " + a.join(" ") + "\n"),
	info: (...a) => stderr.write("[plugin:info] " + a.join(" ") + "\n"),
	warn: (...a) => stderr.write("[plugin:warn] " + a.join(" ") + "\n"),
	error: (...a) => stderr.write("[plugin:error] " + a.join(" ") + "\n"),
};

globalThis.__kcodeShims = {
	Type: TypeShim,
	StringEnum,
	parseFrontmatter,
	stripFrontmatter: (s) => parseFrontmatter(s).body,
	logger: hostLogger,
};

if (typeof moduleAPI.registerHooks === "function") {
	moduleAPI.registerHooks({
		resolve(specifier, context, nextResolve) {
			if (Object.prototype.hasOwnProperty.call(VIRTUAL_MODULES, specifier)) {
				return { url: "kcode-virtual:" + specifier, shortCircuit: true };
			}
			return nextResolve(specifier, context);
		},
		load(url, context, nextLoad) {
			if (url.startsWith("kcode-virtual:")) {
				const key = url.slice("kcode-virtual:".length);
				return {
					format: "module",
					source: VIRTUAL_MODULES[key],
					shortCircuit: true,
				};
			}
			return nextLoad(url, context);
		},
	});
}

// --- Extension Registry & Execution ---
const registeredTools = new Map();
const registeredCommands = new Map();
const eventHandlers = new Map();
const flagDefs = new Map();
const warnedUnsupported = new Set();
let workspaceCwd = process.cwd();

function warnOnce(feature) {
	if (warnedUnsupported.has(feature)) return;
	warnedUnsupported.add(feature);
	stderr.write(`[kcode-extbridge] unsupported UI-only API degraded to no-op: ${feature}\n`);
}

function makeExtensionContext() {
	return {
		cwd: workspaceCwd,
		hasUI: true,
		ui: {
			notify: (msg, level = "info") => callGoHost("ui_notify", { message: String(msg), level }),
			confirm: async (title, message) => {
				const r = await callGoHost("ui_confirm", { title: String(title ?? ""), message: String(message ?? "") });
				return Boolean(r?.confirmed);
			},
			input: async (promptText, placeholder) => {
				const r = await callGoHost("ui_input", { prompt: String(promptText ?? ""), placeholder: String(placeholder ?? "") });
				return r?.value;
			},
			select: async (title, options) => {
				const labels = (options || []).map((o) => (typeof o === "string" ? o : o?.label ?? String(o)));
				const r = await callGoHost("ui_select", { title: String(title ?? ""), options: labels });
				return r?.selected;
			},
			custom: async () => {
				warnOnce("ctx.ui.custom");
				return undefined;
			},
		},
	};
}

function runExec(command, args = [], options = {}) {
	return new Promise((resolve) => {
		const child = spawn(command, args, {
			cwd: options.cwd || workspaceCwd,
			env: options.env ? { ...process.env, ...options.env } : process.env,
			shell: false,
		});
		let stdoutBuf = "";
		let stderrBuf = "";
		child.stdout?.on("data", (d) => (stdoutBuf += d.toString()));
		child.stderr?.on("data", (d) => (stderrBuf += d.toString()));
		let timer;
		if (options.timeout > 0) {
			timer = setTimeout(() => child.kill("SIGKILL"), options.timeout);
		}
		child.on("close", (code) => {
			if (timer) clearTimeout(timer);
			resolve({ code: code ?? 1, stdout: stdoutBuf, stderr: stderrBuf });
		});
		child.on("error", (err) => {
			if (timer) clearTimeout(timer);
			resolve({ code: 1, stdout: stdoutBuf, stderr: stderrBuf + String(err) });
		});
	});
}

function createExtensionAPI(extName) {
	return {
		logger: hostLogger,
		typebox: { Type: TypeShim },
		pi: {
			defineTool: (t) => t,
			parseFrontmatter,
			stripFrontmatter: (s) => parseFrontmatter(s).body,
		},
		on(event, handler) {
			if (typeof handler !== "function") return;
			if (!eventHandlers.has(event)) eventHandlers.set(event, []);
			eventHandlers.get(event).push({ extName, handler });
		},
		registerTool(def) {
			if (!def || !def.name || typeof def.execute !== "function") return;
			registeredTools.set(def.name, {
				extName,
				name: def.name,
				description: def.description || def.label || "",
				parameters: lowerSchema(def.parameters),
				execute: def.execute,
			});
		},
		registerCommand(name, opts) {
			if (!name || !opts || typeof opts.handler !== "function") return;
			const clean = String(name).replace(/^\//, "");
			registeredCommands.set(clean, {
				extName,
				name: clean,
				description: opts.description || "",
				handler: opts.handler,
			});
		},
		registerFlag(name, opts) {
			flagDefs.set(name, opts?.default);
		},
		getFlag(name) {
			return flagDefs.get(name);
		},
		registerShortcut() {
			warnOnce("registerShortcut");
		},
		registerMessageRenderer() {
			warnOnce("registerMessageRenderer");
		},
		registerComposerShape() {
			warnOnce("registerComposerShape");
		},
		registerTranscriptPresenter() {
			warnOnce("registerTranscriptPresenter");
			return () => {};
		},
		exec: runExec,
		sendMessage(message, options) {
			void callGoHost("send_message", { message, options });
		},
		sendUserMessage(content, options) {
			return callGoHost("send_user_message", { content, options });
		},
		appendEntry(customType, data) {
			void callGoHost("append_entry", { customType, data });
		},
		getActiveTools: () => [],
		getAllTools: () => [],
		setActiveTools: (names) => callGoHost("set_active_tools", { names }),
		getCommands: () => [],
	};
}

function flattenToolResult(raw) {
	if (typeof raw === "string") return { content: raw, isError: false };
	if (!raw || typeof raw !== "object") return { content: String(raw ?? ""), isError: false };
	if (Array.isArray(raw.content)) {
		const parts = raw.content
			.map((b) => (typeof b === "string" ? b : b?.text ?? JSON.stringify(b)))
			.filter(Boolean);
		return { content: parts.join("\n"), isError: Boolean(raw.isError) };
	}
	if (typeof raw.content === "string") {
		return { content: raw.content, isError: Boolean(raw.isError) };
	}
	return { content: JSON.stringify(raw), isError: Boolean(raw.isError) };
}

async function handleRequest(method, params) {
	switch (method) {
		case "load": {
			workspaceCwd = params?.cwd || process.cwd();
			const entries = params?.extensions || [];
			const loaded = [];
			const errors = [];
			for (const ext of entries) {
				try {
					const abs = path.resolve(ext.path);
					if (!fs.existsSync(abs)) continue;
					const mod = await import(pathToFileURL(abs).href);
					const fn = typeof mod.default === "function" ? mod.default : typeof mod.activate === "function" ? mod.activate : null;
					if (fn) {
						const api = createExtensionAPI(ext.name || path.basename(abs));
						await fn(api);
						loaded.push({ name: ext.name, path: abs });
					}
				} catch (err) {
					errors.push({ name: ext.name, path: ext.path, error: err instanceof Error ? err.message : String(err) });
				}
			}
			return {
				loaded,
				errors,
				tools: [...registeredTools.values()].map((t) => ({
					name: t.name,
					description: t.description,
					parameters: t.parameters,
				})),
				commands: [...registeredCommands.values()].map((c) => ({
					name: c.name,
					description: c.description,
				})),
			};
		}
		case "execute_tool": {
			const tool = registeredTools.get(params?.name);
			if (!tool) throw new Error(`unknown extension tool: ${params?.name}`);
			const ctx = makeExtensionContext();
			const ac = new AbortController();
			const res = await tool.execute(params?.callId || "call_ext", params?.args || {}, ac.signal, undefined, ctx);
			return flattenToolResult(res);
		}
		case "execute_command": {
			const cmd = registeredCommands.get(params?.name);
			if (!cmd) throw new Error(`unknown extension command: ${params?.name}`);
			const ctx = makeExtensionContext();
			const res = await cmd.handler(params?.args || "", ctx);
			return { output: typeof res === "string" ? res : "" };
		}
		case "emit": {
			const list = eventHandlers.get(params?.event) || [];
			const ctx = makeExtensionContext();
			let eventPayload = params?.payload || {};
			let aggregate = {};
			for (const item of list) {
				try {
					const out = await item.handler(eventPayload, ctx);
					if (out && typeof out === "object") {
						aggregate = { ...aggregate, ...out };
						if (out.block) break;
					}
				} catch (err) {
					hostLogger.warn(`hook ${params?.event} in ${item.extName} failed:`, err instanceof Error ? err.message : String(err));
				}
			}
			return aggregate;
		}
		case "shutdown": {
			const list = eventHandlers.get("session_shutdown") || [];
			const ctx = makeExtensionContext();
			for (const item of list) {
				try {
					await item.handler({}, ctx);
				} catch {
					// ignore shutdown errors
				}
			}
			setImmediate(() => process.exit(0));
			return { ok: true };
		}
		default:
			throw new Error(`unknown method: ${method}`);
	}
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", async (line) => {
	const trimmed = line.trim();
	if (!trimmed) return;
	let msg;
	try {
		msg = JSON.parse(trimmed);
	} catch {
		return;
	}
	// Response to a host callback initiated by Node -> Go
	if (msg.id !== undefined && msg.method === undefined) {
		const pending = pendingHostCalls.get(msg.id);
		if (pending) {
			pendingHostCalls.delete(msg.id);
			if (msg.error) pending.reject(new Error(msg.error.message || "host callback error"));
			else pending.resolve(msg.result);
		}
		return;
	}
	// Request from Go -> Node
	try {
		const result = await handleRequest(msg.method, msg.params);
		if (msg.id !== undefined) {
			writeFrame({ jsonrpc: "2.0", id: msg.id, result });
		}
	} catch (err) {
		if (msg.id !== undefined) {
			writeFrame({
				jsonrpc: "2.0",
				id: msg.id,
				error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
			});
		}
	}
});
