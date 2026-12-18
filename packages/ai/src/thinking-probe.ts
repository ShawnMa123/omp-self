import type { Api, AssistantMessageEventStream, Context, Model, SimpleStreamOptions } from "./types";

export function withProbedThinking<TApi extends Api>(
	model: Model<TApi>,
	context: Context,
	options: SimpleStreamOptions,
	dispatch: (
		model: Model<TApi>,
		context: Context,
		options: SimpleStreamOptions,
	) => AssistantMessageEventStream,
): AssistantMessageEventStream {
	return dispatch(model, context, options);
}
