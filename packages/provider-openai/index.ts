import { readEnv } from "@stella/provider-http/env.ts";
import { buildHeaders, type HeadersLike, type NullableHeaders } from "@stella/provider-http/headers.ts";
import { iterSSEMessages } from "@stella/provider-http/sse.ts";
import {
  APIPromise,
  StainlessClient,
  type ErrorFactory,
  type Fetch,
  type FinalRequestOptions,
  type QueryValue,
  type RawResponse,
  type RequestOptions,
} from "@stella/provider-http/stainless.ts";
import {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
  APIUserAbortError,
  AuthenticationError,
  BadRequestError,
  ConflictError,
  InternalServerError,
  NotFoundError,
  OpenAIError,
  PermissionDeniedError,
  RateLimitError,
  UnprocessableEntityError,
} from "./errors.ts";
import type * as ChatCompletionsAPI from "./resources/chat/completions.ts";
import type * as ResponsesAPI from "./resources/responses/responses.ts";

export const VERSION = "7.59.0";
const DEFAULT_TIMEOUT = 600_000;

export type ClientOptions = {
  apiKey?: string | null | undefined;
  adminAPIKey?: string | null | undefined;
  organization?: string | null | undefined;
  project?: string | null | undefined;
  baseURL?: string | null | undefined;
  timeout?: number | undefined;
  maxRetries?: number | undefined;
  fetch?: Fetch | undefined;
  fetchOptions?: RequestInit | undefined;
  defaultHeaders?: HeadersLike;
  defaultQuery?: Record<string, QueryValue> | undefined;
  dangerouslyAllowBrowser?: boolean | undefined;
  webhookSecret?: string | null | undefined;
};

const isRunningInBrowser = () => {
  const scope = globalThis as { window?: { document?: unknown }; navigator?: unknown };
  return typeof scope.window !== "undefined" && typeof scope.window.document !== "undefined" && typeof scope.navigator !== "undefined";
};

const isAbortError = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  (("name" in error && (error as { name?: unknown }).name === "AbortError") ||
    ("message" in error && String((error as { message?: unknown }).message).includes("FetchRequestCanceledException")));

const errors: ErrorFactory = {
  userAbort: () => new APIUserAbortError(),
  connection: (cause) => new APIConnectionError({ cause }),
  timeout: (cause) => Object.assign(new APIConnectionTimeoutError(), { cause }),
  status: (status, body, message, headers) => {
    const normalized = body && typeof body === "object" && (body as { error?: unknown }).error == null ? { error: body } : body;
    return APIError.generate(status, normalized, message, headers);
  },
};

/** The JSON records of an SSE response, the way the SDK's `Stream` yields them. */
export class Stream<Item = unknown> implements AsyncIterable<Item> {
  constructor(
    private readonly iterator: () => AsyncIterator<Item>,
    readonly controller: AbortController,
  ) {}

  static fromSSEResponse<Item>(response: Response, controller: AbortController, release: () => void = () => {}): Stream<Item> {
    let consumed = false;
    async function* iterate(): AsyncGenerator<Item> {
      if (consumed) throw new OpenAIError("Cannot iterate over a consumed stream, use `.tee()` to split the stream.");
      consumed = true;
      if (!response.body) {
        release();
        controller.abort();
        throw new OpenAIError("Attempted to iterate over a response with no body");
      }
      let done = false;
      let sawSentinel = false;
      try {
        for await (const sse of iterSSEMessages(response.body, controller.signal)) {
          if (sse.data === "[DONE]") {
            sawSentinel = true;
            break;
          }
          let data: any;
          try {
            data = JSON.parse(sse.data);
          } catch {
            console.error("Could not parse message into JSON:");
            console.error("From chunk:");
            throw new SyntaxError("Error reading response: malformed server-sent event JSON.");
          }
          if (sse.event?.startsWith("thread.")) {
            yield { event: sse.event, data } as Item;
            continue;
          }
          if (sse.event === "error") throw new APIError(undefined, data?.error ?? data, undefined, response.headers);
          if (data && data.error) throw new APIError(undefined, data.error, undefined, response.headers);
          yield data as Item;
        }
        done = true;
      } catch (error) {
        if (
          sawSentinel ||
          (!(error instanceof APIError) && isAbortError(error)) ||
          (controller.signal.aborted && error === controller.signal.reason)
        ) {
          return;
        }
        throw error;
      } finally {
        if (!done && !sawSentinel) controller.abort();
        release();
      }
    }
    return new Stream(iterate, controller);
  }

  [Symbol.asyncIterator](): AsyncIterator<Item> {
    return this.iterator();
  }
}

const normalizeChatCompletionStream = (stream: Stream<any>): Stream<any> => {
  const source = stream[Symbol.asyncIterator].bind(stream);
  (stream as { [Symbol.asyncIterator]: () => AsyncIterator<unknown> })[Symbol.asyncIterator] = async function* () {
    for await (const chunk of { [Symbol.asyncIterator]: source }) {
      yield Array.isArray(chunk?.choices)
        ? { ...chunk, choices: chunk.choices.map((choice: any) => ({ ...choice, finish_reason: choice.finish_reason ?? null })) }
        : chunk;
    }
  };
  return stream;
};

const addOutputText = (response: any) => {
  const texts: string[] = [];
  for (const output of response.output) {
    if (output.type !== "message") continue;
    for (const content of output.content) {
      if (content.type === "output_text") texts.push(content.text);
    }
  }
  response.output_text = texts.join("");
};

const withRequestID = <T>(value: T, response: Response): T => {
  if (value && typeof value === "object" && !Array.isArray(value) && !(value instanceof Stream)) {
    Object.defineProperty(value, "_request_id", { value: response.headers.get("x-request-id"), enumerable: false });
  }
  return value;
};

class Completions {
  constructor(private readonly client: OpenAI) {}

  create(body: ChatCompletionsAPI.ChatCompletionCreateParamsStreaming, options?: RequestOptions): APIPromise<Stream<ChatCompletionsAPI.ChatCompletionChunk>>;
  create(body: ChatCompletionsAPI.ChatCompletionCreateParamsNonStreaming, options?: RequestOptions): APIPromise<ChatCompletionsAPI.ChatCompletion>;
  create(body: ChatCompletionsAPI.ChatCompletionCreateParams, options?: RequestOptions): APIPromise<unknown>;
  create(body: ChatCompletionsAPI.ChatCompletionCreateParams, options?: RequestOptions): APIPromise<unknown> {
    return this.client.request(
      { body, ...options, method: "post", path: "/chat/completions", stream: body.stream ?? false },
      async (raw) => {
        const parsed = await this.client.parse(raw);
        return withRequestID(raw.options.stream ? normalizeChatCompletionStream(parsed as Stream) : parsed, raw.response);
      },
    );
  }
}

class Responses {
  constructor(private readonly client: OpenAI) {}

  create(body: ResponsesAPI.ResponseCreateParamsStreaming, options?: RequestOptions): APIPromise<Stream<ResponsesAPI.ResponseStreamEvent>>;
  create(body: ResponsesAPI.ResponseCreateParamsNonStreaming, options?: RequestOptions): APIPromise<ResponsesAPI.Response>;
  create(body: ResponsesAPI.ResponseCreateParams, options?: RequestOptions): APIPromise<unknown>;
  create(body: ResponsesAPI.ResponseCreateParams, options?: RequestOptions): APIPromise<unknown> {
    return this.client.request(
      { body, ...options, method: "post", path: "/responses", stream: body.stream ?? false },
      async (raw) => {
        const parsed: any = await this.client.parse(raw);
        if (parsed && typeof parsed === "object" && "object" in parsed && parsed.object === "response") addOutputText(parsed);
        return withRequestID(parsed, raw.response);
      },
    );
  }
}

export class OpenAI extends StainlessClient {
  static OpenAI = this;
  static DEFAULT_TIMEOUT = DEFAULT_TIMEOUT;
  static OpenAIError = OpenAIError;
  static APIError = APIError;
  static APIConnectionError = APIConnectionError;
  static APIConnectionTimeoutError = APIConnectionTimeoutError;
  static APIUserAbortError = APIUserAbortError;
  static NotFoundError = NotFoundError;
  static ConflictError = ConflictError;
  static RateLimitError = RateLimitError;
  static BadRequestError = BadRequestError;
  static AuthenticationError = AuthenticationError;
  static InternalServerError = InternalServerError;
  static PermissionDeniedError = PermissionDeniedError;
  static UnprocessableEntityError = UnprocessableEntityError;

  /** The client name in `User-Agent`; the SDK takes it from `constructor.name`, which bundling can rename. */
  protected static readonly userAgentName: string = "OpenAI";

  apiKey: string | null;
  adminAPIKey: string | null;
  organization: string | null;
  project: string | null;
  readonly options: ClientOptions;
  protected readonly sdkVersion = VERSION;
  protected readonly errors = errors;

  readonly chat = { completions: new Completions(this) };
  readonly responses = new Responses(this);

  constructor({
    baseURL = readEnv("OPENAI_BASE_URL"),
    apiKey = readEnv("OPENAI_API_KEY") ?? null,
    adminAPIKey = readEnv("OPENAI_ADMIN_KEY") ?? null,
    organization = readEnv("OPENAI_ORG_ID") ?? null,
    project = readEnv("OPENAI_PROJECT_ID") ?? null,
    ...opts
  }: ClientOptions = {}) {
    if (!apiKey && !adminAPIKey) {
      throw new OpenAIError(
        "Missing credentials. Please pass an `apiKey`, `workloadIdentity`, `adminAPIKey`, or set the `OPENAI_API_KEY` or `OPENAI_ADMIN_KEY` environment variable.",
      );
    }
    if (!opts.dangerouslyAllowBrowser && isRunningInBrowser()) {
      throw new OpenAIError(
        "It looks like you're running in a browser-like environment.\n\nThis is disabled by default, as it risks exposing your secret API credentials to attackers.\nIf you understand the risks and have appropriate mitigations in place,\nyou can set the `dangerouslyAllowBrowser` option to `true`, e.g.,\n\nnew OpenAI({ apiKey, dangerouslyAllowBrowser: true });\n\nhttps://help.openai.com/en/articles/5112595-best-practices-for-api-key-safety\n",
      );
    }
    const options: ClientOptions = {
      apiKey,
      adminAPIKey,
      organization,
      project,
      ...opts,
      baseURL: baseURL || "https://api.openai.com/v1",
    };
    const maxRetries = options.maxRetries ?? 2;
    if (!Number.isInteger(maxRetries) || maxRetries < 0) throw new OpenAIError("maxRetries must be a non-negative integer");
    super({
      baseURL: options.baseURL as string,
      timeout: options.timeout ?? DEFAULT_TIMEOUT,
      maxRetries,
      fetch: options.fetch,
      fetchOptions: options.fetchOptions,
      defaultHeaders: options.defaultHeaders,
      defaultQuery: options.defaultQuery,
    });
    this.options = options;
    this.apiKey = typeof apiKey === "string" ? apiKey : null;
    this.adminAPIKey = adminAPIKey ?? null;
    this.organization = organization ?? null;
    this.project = project ?? null;
  }

  getUserAgent(): string {
    return `${(this.constructor as typeof OpenAI).userAgentName}/JS ${VERSION}`;
  }

  withOptions(options: Partial<ClientOptions>): this {
    const Constructor = this.constructor as new (options: ClientOptions) => this;
    return new Constructor({
      ...this.options,
      baseURL: this.baseURL,
      maxRetries: this.maxRetries,
      timeout: this.timeout,
      fetch: this.fetch,
      fetchOptions: this.fetchOptions,
      apiKey: this.apiKey,
      adminAPIKey: this.adminAPIKey,
      organization: this.organization,
      project: this.project,
      ...options,
    });
  }

  parse(raw: RawResponse): Promise<unknown> {
    return this.parseResponse(raw);
  }

  protected override baseURLOverridden(): boolean {
    return this.baseURL !== "https://api.openai.com/v1";
  }

  protected override readonly liftsBaseURLQuery = true;

  /** X-Stainless-Timeout reflects only a per-request timeout, as in the SDK. */
  protected baseHeaders(options: FinalRequestOptions, _timeout: number, retryCount: number): HeadersLike {
    const timeout = options.timeout;
    return {
      Accept: "application/json",
      ...(!isRunningInBrowser() ? { "User-Agent": this.getUserAgent() } : undefined),
      "X-Stainless-Retry-Count": String(retryCount),
      ...(timeout ? { "X-Stainless-Timeout": String(Math.trunc(timeout / 1000)) } : {}),
      ...this.platformHeaders(),
      "OpenAI-Organization": this.organization,
      "OpenAI-Project": this.project,
    };
  }

  protected async authHeaders(_options: FinalRequestOptions): Promise<HeadersLike> {
    if (this.apiKey == null) return undefined;
    return { Authorization: `Bearer ${this.apiKey}` };
  }

  protected validateHeaders({ values, nulls }: NullableHeaders): void {
    if (values.get("authorization") || values.get("api-key")) return;
    if (nulls.has("authorization") || nulls.has("api-key")) return;
    throw new Error(
      'Could not resolve authentication method. Expected either apiKey or adminAPIKey to be set. Or for one of the "Authorization" or "api-key" headers to be explicitly omitted',
    );
  }

  protected streamFrom(raw: RawResponse): unknown {
    return Stream.fromSSEResponse(raw.response, raw.controller, raw.release);
  }
}

const DEPLOYMENT_PATHS = new Set([
  "/completions",
  "/chat/completions",
  "/embeddings",
  "/audio/transcriptions",
  "/audio/translations",
  "/audio/speech",
  "/images/generations",
  "/batches",
  "/images/edits",
]);

const hasDeploymentPathSegment = (baseURL: string) => {
  try {
    return new URL(baseURL).pathname.split("/").includes("deployments");
  } catch {
    return false;
  }
};

export type AzureClientOptions = ClientOptions & {
  apiVersion?: string | undefined;
  endpoint?: string | undefined;
  deployment?: string | undefined;
};

export class AzureOpenAI extends OpenAI {
  protected static override readonly userAgentName: string = "AzureOpenAI";
  apiVersion: string;
  deploymentName: string | undefined;

  constructor({
    baseURL = readEnv("OPENAI_BASE_URL"),
    apiKey = readEnv("AZURE_OPENAI_API_KEY"),
    apiVersion = readEnv("OPENAI_API_VERSION"),
    endpoint,
    deployment,
    ...opts
  }: AzureClientOptions = {}) {
    if (!apiVersion) {
      throw new OpenAIError(
        "The OPENAI_API_VERSION environment variable is missing or empty; either provide it, or instantiate the AzureOpenAI client with an apiVersion option, like new AzureOpenAI({ apiVersion: 'My API Version' }).",
      );
    }
    if (!apiKey) {
      throw new OpenAIError(
        "Missing credentials. Please pass one of `apiKey` and `azureADTokenProvider`, or set the `AZURE_OPENAI_API_KEY` environment variable.",
      );
    }
    opts.defaultQuery = { ...opts.defaultQuery, "api-version": apiVersion };
    let resolvedBaseURL = baseURL;
    if (!resolvedBaseURL) {
      const resolvedEndpoint = endpoint ?? readEnv("AZURE_OPENAI_ENDPOINT");
      if (!resolvedEndpoint) {
        throw new OpenAIError(
          "Must provide one of the `baseURL` or `endpoint` arguments, or the `AZURE_OPENAI_ENDPOINT` environment variable",
        );
      }
      resolvedBaseURL = `${resolvedEndpoint.replace(/\/+$/, "")}/openai`;
    } else if (endpoint) {
      throw new OpenAIError("baseURL and endpoint are mutually exclusive");
    }
    super({ apiKey, baseURL: resolvedBaseURL, ...opts });
    this.apiVersion = apiVersion;
    this.deploymentName = deployment;
  }

  protected override async buildRequest(options: FinalRequestOptions, retryCount: number) {
    let request = options;
    if (DEPLOYMENT_PATHS.has(options.path) && options.method === "post" && options.body !== undefined) {
      if (typeof options.body !== "object" || options.body === null || Array.isArray(options.body)) {
        throw new Error("Expected request body to be an object");
      }
      const model = this.deploymentName || (options.body as { model?: string }).model;
      if (model !== undefined && !hasDeploymentPathSegment(this.baseURL)) {
        request = { ...options, path: `/deployments/${encodeURIComponent(model)}${options.path}` };
      }
    }
    const built = await super.buildRequest(request, retryCount);
    if ((built.init.headers as Headers).has("api-key")) built.init.redirect = "manual";
    return built;
  }

  protected override async authHeaders(_options: FinalRequestOptions): Promise<HeadersLike> {
    if (typeof this.apiKey === "string") return buildHeaders([{ "api-key": this.apiKey }]);
    return super.authHeaders(_options);
  }
}

export declare namespace OpenAI {
  export type RequestOptions = import("@stella/provider-http/stainless.ts").RequestOptions;
  export namespace Chat {
    export namespace Completions {
      export type ChatCompletionToolChoiceOption = ChatCompletionsAPI.ChatCompletionToolChoiceOption;
      export type ChatCompletionMessageParam = ChatCompletionsAPI.ChatCompletionMessageParam;
      export type ChatCompletionChunk = ChatCompletionsAPI.ChatCompletionChunk;
      export type ChatCompletionCreateParamsStreaming = ChatCompletionsAPI.ChatCompletionCreateParamsStreaming;
      export type ChatCompletionTool = ChatCompletionsAPI.ChatCompletionTool;
    }
    export type ChatCompletionToolChoiceOption = ChatCompletionsAPI.ChatCompletionToolChoiceOption;
    export type ChatCompletionMessageParam = ChatCompletionsAPI.ChatCompletionMessageParam;
  }
  export namespace Responses {
    export type ResponseCreateParamsStreaming = ResponsesAPI.ResponseCreateParamsStreaming;
    export type ResponseStreamEvent = ResponsesAPI.ResponseStreamEvent;
    export type ResponseInput = ResponsesAPI.ResponseInput;
    export type Tool = ResponsesAPI.Tool;
  }
}

export default OpenAI;
export {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
  APIPromise,
  APIUserAbortError,
  AuthenticationError,
  BadRequestError,
  ConflictError,
  InternalServerError,
  NotFoundError,
  OpenAIError,
  PermissionDeniedError,
  RateLimitError,
  UnprocessableEntityError,
};
