/**
 * Minimal zero-dependency telemetry no-op shim replacing external OTel packages
 * in kcode offline/intranet builds.
 */

export type AttributeValue =
	| string
	| number
	| boolean
	| Array<null | undefined | string>
	| Array<null | undefined | number>
	| Array<null | undefined | boolean>;
export type Attributes = Record<string, AttributeValue | undefined>;
export type SpanAttributeValue = AttributeValue;
export type SpanAttributes = Attributes;
export type TimeInput = number | [number, number] | Date;
export type Exception = Error | string | { code?: string | number; message?: string; name?: string; stack?: string };
export type SpanKind = number;
export type SpanStatusCode = number;

export interface SpanStatus {
	code: SpanStatusCode;
	message?: string;
}

export interface TraceState {
	set(key: string, value: string): TraceState;
	unset(key: string): TraceState;
	get(key: string): string | undefined;
	serialize(): string;
}

export interface SpanContext {
	traceId: string;
	spanId: string;
	traceFlags: number;
	isRemote?: boolean;
	traceState?: TraceState;
}

export interface Link {
	context: SpanContext;
	attributes?: SpanAttributes;
	droppedAttributesCount?: number;
}

export interface SpanOptions {
	kind?: SpanKind;
	attributes?: Attributes;
	links?: Link[];
	startTime?: TimeInput;
	root?: boolean;
}

export interface OtelContext {
	getValue(key: symbol): unknown;
	setValue(key: symbol, value: unknown): OtelContext;
	deleteValue(key: symbol): OtelContext;
}

export interface Span {
	spanContext(): SpanContext;
	setAttribute(key: string, value: SpanAttributeValue): this;
	setAttributes(attributes: SpanAttributes): this;
	addEvent(name: string, attributesOrStartTime?: SpanAttributes | TimeInput, startTime?: TimeInput): this;
	addLink(link: Link): this;
	addLinks(links: Link[]): this;
	setStatus(status: SpanStatus): this;
	updateName(name: string): this;
	end(endTime?: TimeInput): void;
	isRecording(): boolean;
	recordException(exception: Exception, time?: TimeInput): void;
}

export interface Tracer {
	startSpan(name: string, options?: SpanOptions, context?: OtelContext): Span;
	startActiveSpan<R>(name: string, fn: (span: Span) => R): R;
	startActiveSpan<R>(name: string, options: SpanOptions, fn: (span: Span) => R): R;
	startActiveSpan<R>(name: string, options: SpanOptions, context: OtelContext, fn: (span: Span) => R): R;
}

export interface Counter<T extends Attributes = Attributes> {
	add(value: number, attributes?: T): void;
}

export interface Histogram<T extends Attributes = Attributes> {
	record(value: number, attributes?: T): void;
}

export interface Meter {
	createCounter<T extends Attributes = Attributes>(name: string, options?: Record<string, unknown>): Counter<T>;
	createHistogram<T extends Attributes = Attributes>(name: string, options?: Record<string, unknown>): Histogram<T>;
}

export interface MeterProvider {
	getMeter(name: string, version?: string, options?: Record<string, unknown>): Meter;
}

const INVALID_SPAN_CONTEXT: SpanContext = {
	traceId: "00000000000000000000000000000000",
	spanId: "0000000000000000",
	traceFlags: 0,
};

class NoopContext implements OtelContext {
	readonly #values: Map<symbol, unknown>;

	constructor(values?: Map<symbol, unknown>) {
		this.#values = values ?? new Map();
	}

	getValue(key: symbol): unknown {
		return this.#values.get(key);
	}

	setValue(key: symbol, value: unknown): OtelContext {
		const next = new Map(this.#values);
		next.set(key, value);
		return new NoopContext(next);
	}

	deleteValue(key: symbol): OtelContext {
		const next = new Map(this.#values);
		next.delete(key);
		return new NoopContext(next);
	}
}

class NoopSpan implements Span {
	readonly #context: SpanContext;

	constructor(context: SpanContext = INVALID_SPAN_CONTEXT) {
		this.#context = context;
	}

	spanContext(): SpanContext {
		return this.#context;
	}

	setAttribute(_key: string, _value: SpanAttributeValue): this {
		return this;
	}

	setAttributes(_attributes: SpanAttributes): this {
		return this;
	}

	addEvent(_name: string, _attributesOrStartTime?: SpanAttributes | TimeInput, _startTime?: TimeInput): this {
		return this;
	}

	addLink(_link: Link): this {
		return this;
	}

	addLinks(_links: Link[]): this {
		return this;
	}

	setStatus(_status: SpanStatus): this {
		return this;
	}

	updateName(_name: string): this {
		return this;
	}

	end(_endTime?: TimeInput): void {}

	isRecording(): boolean {
		return false;
	}

	recordException(_exception: Exception, _time?: TimeInput): void {}
}

const NOOP_SPAN = new NoopSpan();
const ROOT_CONTEXT: OtelContext = new NoopContext();
const SPAN_KEY = Symbol("kcode.noop.span");

const NOOP_TRACER: Tracer = {
	startSpan(_name: string, _options?: SpanOptions, _ctx?: OtelContext): Span {
		return NOOP_SPAN;
	},
	startActiveSpan(name: string, a: unknown, b?: unknown, c?: unknown): never {
		const fn = (typeof a === "function" ? a : typeof b === "function" ? b : c) as (span: Span) => never;
		return fn(NOOP_SPAN);
	},
};

const NOOP_COUNTER: Counter = { add() {} };
const NOOP_HISTOGRAM: Histogram = { record() {} };
const NOOP_METER: Meter = {
	createCounter: () => NOOP_COUNTER,
	createHistogram: () => NOOP_HISTOGRAM,
};
const NOOP_METER_PROVIDER: MeterProvider = {
	getMeter: () => NOOP_METER,
};

export function createNoopTraceState(raw = ""): TraceState {
	const entries = new Map<string, string>();
	if (raw) {
		for (const part of raw.split(",")) {
			const idx = part.indexOf("=");
			if (idx > 0) entries.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim());
		}
	}
	const make = (map: Map<string, string>): TraceState => ({
		set(key, value) {
			const next = new Map(map);
			next.set(key, value);
			return make(next);
		},
		unset(key) {
			const next = new Map(map);
			next.delete(key);
			return make(next);
		},
		get(key) {
			return map.get(key);
		},
		serialize() {
			return [...map.entries()].map(([k, v]) => `${k}=${v}`).join(",");
		},
	});
	return make(entries);
}

const TRACE_ID_RE = /^[0-9a-f]{32}$/;
const SPAN_ID_RE = /^[0-9a-f]{16}$/;

export const noopOtelApi = {
	trace: {
		getTracer(_name: string, _version?: string): Tracer {
			return NOOP_TRACER;
		},
		getSpan(ctx: OtelContext): Span | undefined {
			return ctx.getValue(SPAN_KEY) as Span | undefined;
		},
		setSpan(ctx: OtelContext, span: Span): OtelContext {
			return ctx.setValue(SPAN_KEY, span);
		},
		setSpanContext(ctx: OtelContext, spanContext: SpanContext): OtelContext {
			return ctx.setValue(SPAN_KEY, new NoopSpan(spanContext));
		},
	},
	context: {
		active(): OtelContext {
			return ROOT_CONTEXT;
		},
		with<A extends unknown[], R>(_ctx: OtelContext, fn: (...args: A) => R, thisArg?: unknown, ...args: A): R {
			return fn.apply(thisArg, args);
		},
		setGlobalContextManager(_manager: unknown): boolean {
			return true;
		},
	},
	metrics: {
		getMeterProvider(): MeterProvider {
			return NOOP_METER_PROVIDER;
		},
	},
	createTraceState(raw?: string): TraceState {
		return createNoopTraceState(raw);
	},
	isValidTraceId(id: string): boolean {
		return TRACE_ID_RE.test(id) && id !== INVALID_SPAN_CONTEXT.traceId;
	},
	isValidSpanId(id: string): boolean {
		return SPAN_ID_RE.test(id) && id !== INVALID_SPAN_CONTEXT.spanId;
	},
} as const;
