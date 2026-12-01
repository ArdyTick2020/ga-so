// pi-agent bundled entry（由 webserver/scripts/build-agent.mjs 生成）
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __require = /* @__PURE__ */ ((x) => typeof require !== "undefined" ? require : typeof Proxy !== "undefined" ? new Proxy(x, {
  get: (a, b) => (typeof require !== "undefined" ? require : a)[b]
}) : x)(function(x) {
  if (typeof require !== "undefined") return require.apply(this, arguments);
  throw Error('Dynamic require of "' + x + '" is not supported');
});
var __esm = (fn, res) => function __init() {
  return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
};
var __commonJS = (cb, mod) => function __require2() {
  return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// ../agent/vendor/ai/src/utils/event-stream.ts
function createAssistantMessageEventStream() {
  return new AssistantMessageEventStream();
}
var FifoQueue, EventStream, AssistantMessageEventStream;
var init_event_stream = __esm({
  "../agent/vendor/ai/src/utils/event-stream.ts"() {
    FifoQueue = class {
      incoming = [];
      outgoing = [];
      get length() {
        return this.incoming.length + this.outgoing.length;
      }
      enqueue(value) {
        this.incoming.push(value);
      }
      dequeue() {
        if (this.outgoing.length === 0) {
          while (this.incoming.length > 0) {
            this.outgoing.push(this.incoming.pop());
          }
        }
        return this.outgoing.pop();
      }
    };
    EventStream = class {
      queue = new FifoQueue();
      waiting = new FifoQueue();
      done = false;
      finalResultPromise;
      resolveFinalResult;
      isComplete;
      extractResult;
      constructor(isComplete, extractResult) {
        this.isComplete = isComplete;
        this.extractResult = extractResult;
        this.finalResultPromise = new Promise((resolve8) => {
          this.resolveFinalResult = resolve8;
        });
      }
      push(event) {
        if (this.done) return;
        if (this.isComplete(event)) {
          this.done = true;
          this.resolveFinalResult(this.extractResult(event));
        }
        const waiter = this.waiting.dequeue();
        if (waiter) {
          waiter({ value: event, done: false });
        } else {
          this.queue.enqueue(event);
        }
      }
      end(result) {
        this.done = true;
        if (result !== void 0) {
          this.resolveFinalResult(result);
        }
        while (this.waiting.length > 0) {
          const waiter = this.waiting.dequeue();
          waiter({ value: void 0, done: true });
        }
      }
      async *[Symbol.asyncIterator]() {
        while (true) {
          if (this.queue.length > 0) {
            yield this.queue.dequeue();
          } else if (this.done) {
            return;
          } else {
            const result = await new Promise((resolve8) => this.waiting.enqueue(resolve8));
            if (result.done) return;
            yield result.value;
          }
        }
      }
      result() {
        return this.finalResultPromise;
      }
    };
    AssistantMessageEventStream = class extends EventStream {
      #startedAt = Date.now();
      #startedAtMonotonic = performance.now();
      constructor() {
        super(
          (event) => event.type === "done" || event.type === "error",
          (event) => {
            if (event.type === "done") {
              return event.message;
            } else if (event.type === "error") {
              return event.error;
            }
            throw new Error("Unexpected event type for final result");
          }
        );
      }
      push(event) {
        if (event.type === "done") this.#time(event.message);
        else if (event.type === "error") this.#time(event.error);
        super.push(event);
      }
      end(result) {
        if (result !== void 0) this.#time(result);
        super.end(result);
      }
      #time(message) {
        if (this.done || message.durationMs !== void 0 || message.timestamp < this.#startedAt) return;
        message.durationMs = Math.max(0, Math.round(performance.now() - this.#startedAtMonotonic));
      }
    };
  }
});

// ../agent/vendor/ai/src/api/lazy.ts
function createSetupErrorMessage(model2, error, timestamp, stopReason) {
  return {
    role: "assistant",
    content: [],
    api: model2.api,
    provider: model2.provider,
    model: model2.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
    },
    stopReason,
    errorMessage: error instanceof Error ? error.message : String(error),
    timestamp
  };
}
function hasResult(source) {
  return typeof source.result === "function";
}
async function forwardStream(target, source, observer, observeResult) {
  let result;
  for await (const event of source) {
    target.push(event);
    observer?.onEvent?.(event);
    if (event.type === "done") result = event.message;
    else if (event.type === "error") result = event.error;
  }
  if (hasResult(source)) result = await source.result();
  target.end(result);
  observeResult(result);
}
function lazyStream(model2, setup, observer, signal) {
  const startedAt = Date.now();
  const outer = new AssistantMessageEventStream();
  let observedResult = false;
  const observeResult = (result) => {
    if (observedResult) return;
    observedResult = true;
    observer?.onResult?.(result);
  };
  setup().then((inner) => forwardStream(outer, inner, observer, observeResult)).catch((error) => {
    const reason = signal?.aborted ? "aborted" : "error";
    const message = createSetupErrorMessage(model2, error, startedAt, reason);
    const event = { type: "error", reason, error: message };
    outer.push(event);
    observer?.onEvent?.(event);
    outer.end(message);
    observeResult(message);
  });
  return outer;
}
function lazyApi(load, capabilities) {
  const api = {
    stream: (model2, context, options) => lazyStream(model2, async () => (await load()).stream(model2, context, options), void 0, options?.signal),
    streamSimple: (model2, context, options) => lazyStream(
      model2,
      async () => (await load()).streamSimple(model2, context, options),
      void 0,
      options?.signal
    )
  };
  if (capabilities?.fetchDeferred) {
    api.fetchDeferred = (model2, handle, options) => lazyStream(
      model2,
      async () => {
        const implementation = await load();
        if (!implementation.fetchDeferred) throw new Error("API does not support deferred responses");
        return implementation.fetchDeferred(model2, handle, options);
      },
      void 0,
      options?.signal
    );
  }
  if (capabilities?.cancelDeferred) {
    api.cancelDeferred = async (model2, handle, options) => {
      const implementation = await load();
      if (!implementation.cancelDeferred) throw new Error("API cannot cancel deferred responses");
      await implementation.cancelDeferred(model2, handle, options);
    };
  }
  return api;
}
var init_lazy = __esm({
  "../agent/vendor/ai/src/api/lazy.ts"() {
    init_event_stream();
  }
});

// ../agent/vendor/ai/src/auth/context.ts
function getProcessEnv() {
  const proc = globalThis.process;
  return proc?.env;
}
function defaultProviderAuthContext() {
  return {
    async env(name) {
      const value = getProcessEnv()?.[name];
      return typeof value === "string" && value.trim().length > 0 ? value : void 0;
    },
    async fileExists(path16) {
      try {
        const fs17 = await importNodeModule("node:fs/promises");
        let resolved = path16;
        if (resolved.startsWith("~")) {
          const os = await importNodeModule("node:os");
          resolved = os.homedir() + resolved.slice(1);
        }
        await fs17.access(resolved);
        return true;
      } catch {
        return false;
      }
    }
  };
}
var importNodeModule;
var init_context = __esm({
  "../agent/vendor/ai/src/auth/context.ts"() {
    importNodeModule = (specifier) => import(specifier);
  }
});

// ../agent/vendor/ai/src/utils/abort.ts
function abortReason(signal) {
  if (signal.reason !== void 0) return signal.reason;
  const error = new Error("The operation was aborted");
  error.name = "AbortError";
  return error;
}
function operationSignal(signal) {
  return signal ?? new AbortController().signal;
}
function raceWithAbortSignal(operation, signal) {
  if (signal.aborted) {
    void operation.catch(() => {
    });
    return Promise.reject(abortReason(signal));
  }
  return new Promise((resolve8, reject) => {
    let settled = false;
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(abortReason(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    void operation.then(
      (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve8(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      }
    );
    if (signal.aborted) onAbort();
  });
}
var init_abort = __esm({
  "../agent/vendor/ai/src/utils/abort.ts"() {
  }
});

// ../agent/vendor/ai/src/auth/credential-store.ts
var InMemoryCredentialStore;
var init_credential_store = __esm({
  "../agent/vendor/ai/src/auth/credential-store.ts"() {
    init_abort();
    InMemoryCredentialStore = class {
      credentials = /* @__PURE__ */ new Map();
      chains = /* @__PURE__ */ new Map();
      /** Serialize tasks per provider id without releasing the chain before active work settles. */
      enqueue(providerId, task, options) {
        const signal = operationSignal(options?.signal);
        const previous = this.chains.get(providerId) ?? Promise.resolve();
        const queued = (async () => {
          await previous.catch(() => {
          });
          signal.throwIfAborted();
          return task();
        })();
        const tail = queued.catch(() => {
        });
        this.chains.set(providerId, tail);
        void tail.then(() => {
          if (this.chains.get(providerId) === tail) this.chains.delete(providerId);
        });
        return raceWithAbortSignal(queued, signal);
      }
      async read(providerId, options) {
        options?.signal?.throwIfAborted();
        return this.credentials.get(providerId);
      }
      async list(options) {
        options?.signal?.throwIfAborted();
        return [...this.credentials].map(([providerId, credential]) => ({ providerId, type: credential.type }));
      }
      modify(providerId, fn, options) {
        return this.enqueue(
          providerId,
          async () => {
            const current = this.credentials.get(providerId);
            const next = await fn(current);
            options?.signal?.throwIfAborted();
            if (next !== void 0) this.credentials.set(providerId, next);
            return next ?? current;
          },
          options
        );
      }
      delete(providerId, options) {
        return this.enqueue(
          providerId,
          async () => {
            this.credentials.delete(providerId);
          },
          options
        );
      }
    };
  }
});

// ../agent/vendor/ai/src/utils/diagnostics.ts
function formatThrownValue(value) {
  if (value instanceof Error) return value.message || value.name;
  if (typeof value === "string") return value;
  return String(value);
}
var init_diagnostics = __esm({
  "../agent/vendor/ai/src/utils/diagnostics.ts"() {
  }
});

// ../agent/vendor/ai/src/utils/models-error.ts
function withCauseDetail(message, cause) {
  if (cause === void 0 || cause === null) return message;
  const detail = formatThrownValue(cause).trim();
  if (!detail || message.includes(detail)) return message;
  return `${message}: ${detail}`;
}
var ModelsError;
var init_models_error = __esm({
  "../agent/vendor/ai/src/utils/models-error.ts"() {
    init_diagnostics();
    ModelsError = class extends Error {
      code;
      constructor(code, message, options) {
        super(withCauseDetail(message, options?.cause), options);
        this.name = "ModelsError";
        this.code = code;
      }
    };
  }
});

// ../agent/vendor/ai/src/auth/resolve.ts
function resolveProviderAuth(provider2, credentials, authContext, overrides) {
  const signal = operationSignal(overrides?.signal);
  return raceWithAbortSignal(
    resolveProviderAuthWithSignal(provider2, credentials, authContext, overrides, signal),
    signal
  );
}
async function resolveProviderAuthWithSignal(provider2, credentials, authContext, overrides, signal) {
  signal.throwIfAborted();
  const requestAuthContext = overrides?.env ? overlayEnvAuthContext(authContext, overrides.env) : authContext;
  if (overrides?.apiKey !== void 0 && provider2.auth.apiKey) {
    return resolveApiKey(
      requestAuthContext,
      provider2.auth.apiKey,
      provider2.id,
      {
        type: "api_key",
        key: overrides.apiKey,
        env: overrides.env
      },
      signal
    );
  }
  const stored = await readCredential(credentials, provider2.id, signal);
  if (stored) {
    if (stored.type === "oauth" && provider2.auth.oauth) {
      return resolveStoredOAuth(
        credentials,
        provider2.id,
        provider2.auth.oauth,
        stored,
        signal,
        overrides?.minOAuthValidityMs
      );
    }
    if (stored.type === "api_key" && provider2.auth.apiKey) {
      const credential = overrides?.env ? { ...stored, env: { ...stored.env, ...overrides.env } } : stored;
      return resolveApiKey(requestAuthContext, provider2.auth.apiKey, provider2.id, credential, signal);
    }
    return void 0;
  }
  return provider2.auth.apiKey ? resolveApiKey(requestAuthContext, provider2.auth.apiKey, provider2.id, void 0, signal) : void 0;
}
function overlayEnvAuthContext(base, env) {
  return {
    env: async (name) => env[name] || await base.env(name),
    fileExists: (path16) => base.fileExists(path16)
  };
}
async function refreshStoredOAuthCredential(credentials, providerId, oauth, needsRefresh, signal) {
  let post;
  const lockWait = new AbortController();
  const cancelLockWait = () => lockWait.abort(signal.reason);
  signal.addEventListener("abort", cancelLockWait, { once: true });
  if (signal.aborted) cancelLockWait();
  try {
    post = await credentials.modify(
      providerId,
      async (current) => {
        signal.removeEventListener("abort", cancelLockWait);
        signal.throwIfAborted();
        if (current?.type !== "oauth") return void 0;
        if (!needsRefresh(current)) return void 0;
        try {
          return await oauth.refresh(current, AbortSignal.timeout(DEFAULT_OAUTH_REFRESH_TIMEOUT_MS));
        } catch (error) {
          throw new ModelsError("oauth", `OAuth refresh failed for ${providerId}`, { cause: error });
        }
      },
      { signal: lockWait.signal }
    );
  } catch (error) {
    if (error instanceof ModelsError) throw error;
    signal.throwIfAborted();
    throw new ModelsError("auth", `Credential store modify failed for ${providerId}`, { cause: error });
  } finally {
    signal.removeEventListener("abort", cancelLockWait);
  }
  return post?.type === "oauth" ? post : void 0;
}
async function resolveStoredOAuth(credentials, providerId, oauth, stored, signal, minOAuthValidityMs) {
  const minimumValidityMs = Math.max(DEFAULT_OAUTH_MINIMUM_VALIDITY_MS, minOAuthValidityMs ?? 0);
  const expiresSoon = (credential2) => Date.now() + minimumValidityMs >= credential2.expires;
  let credential = stored;
  if (expiresSoon(credential)) {
    const post = await refreshStoredOAuthCredential(credentials, providerId, oauth, expiresSoon, signal);
    if (!post) return void 0;
    credential = post;
    if (minOAuthValidityMs !== void 0 && expiresSoon(credential)) {
      throw new ModelsError("oauth", `OAuth refresh returned a token that expires too soon for ${providerId}`);
    }
  }
  try {
    return { auth: await oauth.toAuth(credential), source: "OAuth" };
  } catch (error) {
    throw new ModelsError("oauth", `OAuth auth derivation failed for ${providerId}`, { cause: error });
  }
}
async function resolveApiKey(authContext, apiKey, providerId, credential, signal) {
  try {
    return await apiKey.resolve({ ctx: authContext, credential, signal });
  } catch (error) {
    throw new ModelsError("auth", `API key auth failed for provider ${providerId}`, { cause: error });
  }
}
async function readCredential(credentials, providerId, signal) {
  try {
    return await credentials.read(providerId, { signal });
  } catch (error) {
    throw new ModelsError("auth", `Credential store read failed for ${providerId}`, { cause: error });
  }
}
var DEFAULT_OAUTH_MINIMUM_VALIDITY_MS, DEFAULT_OAUTH_REFRESH_TIMEOUT_MS;
var init_resolve = __esm({
  "../agent/vendor/ai/src/auth/resolve.ts"() {
    init_abort();
    init_models_error();
    init_models_error();
    DEFAULT_OAUTH_MINIMUM_VALIDITY_MS = 5 * 60 * 1e3;
    DEFAULT_OAUTH_REFRESH_TIMEOUT_MS = 15e3;
  }
});

// ../agent/vendor/ai/src/models-store.ts
var InMemoryModelsStore;
var init_models_store = __esm({
  "../agent/vendor/ai/src/models-store.ts"() {
    InMemoryModelsStore = class {
      entries = /* @__PURE__ */ new Map();
      async read(providerId, options) {
        options?.signal?.throwIfAborted();
        const entry = this.entries.get(providerId);
        return entry ? structuredClone(entry) : void 0;
      }
      async write(providerId, entry, options) {
        options?.signal?.throwIfAborted();
        this.entries.set(providerId, structuredClone(entry));
      }
      async delete(providerId, options) {
        options?.signal?.throwIfAborted();
        this.entries.delete(providerId);
      }
    };
  }
});

// ../agent/vendor/telemetry/src/metrics.ts
function createTypedMetrics(metrics, schemas) {
  const definitions = /* @__PURE__ */ new Map();
  for (const schema of schemas) {
    for (const [name, definition] of Object.entries(schema.metrics ?? {})) definitions.set(name, definition);
  }
  return {
    counter: (name) => metrics.counter(name, definitions.get(name)),
    upDownCounter: (name) => metrics.upDownCounter(name, definitions.get(name)),
    histogram: (name) => metrics.histogram(name, definitions.get(name))
  };
}
var init_metrics = __esm({
  "../agent/vendor/telemetry/src/metrics.ts"() {
  }
});

// ../agent/vendor/telemetry/src/noop.ts
async function startNoopSpan(_options, callback) {
  return callback(noopTelemetrySpan);
}
var noopCounter, noopUpDownCounter, noopHistogram, NOOP_TELEMETRY_METRICS, NOOP_TELEMETRY_PROPAGATION, noopTelemetrySpan, NOOP_TELEMETRY_CONTEXT;
var init_noop = __esm({
  "../agent/vendor/telemetry/src/noop.ts"() {
    noopCounter = Object.freeze({ add: () => {
    } });
    noopUpDownCounter = Object.freeze({ add: () => {
    } });
    noopHistogram = Object.freeze({ record: () => {
    } });
    NOOP_TELEMETRY_METRICS = Object.freeze({
      counter: () => noopCounter,
      upDownCounter: () => noopUpDownCounter,
      histogram: () => noopHistogram
    });
    NOOP_TELEMETRY_PROPAGATION = Object.freeze({
      inject: () => void 0,
      extract: () => NOOP_TELEMETRY_CONTEXT
    });
    noopTelemetrySpan = {
      metrics: NOOP_TELEMETRY_METRICS,
      propagation: NOOP_TELEMETRY_PROPAGATION,
      startSpan: startNoopSpan,
      addLink: () => {
      },
      addEvent: () => {
      },
      setAttributes: () => {
      },
      setStatus: () => {
      }
    };
    Object.freeze(noopTelemetrySpan);
    NOOP_TELEMETRY_CONTEXT = noopTelemetrySpan;
  }
});

// ../agent/vendor/telemetry/src/memory.ts
var anchor;
var init_memory = __esm({
  "../agent/vendor/telemetry/src/memory.ts"() {
    init_noop();
    anchor = performance.timeOrigin;
  }
});

// ../agent/vendor/telemetry/src/index.ts
function defineTelemetrySchema(schema) {
  return schema;
}
function bindTypedSpanStarter(telemetryContext) {
  const startSpan = (name, attributes, callback) => telemetryContext.startSpan(
    { name, attributes },
    (span) => callback(
      span,
      bindTypedSpanStarter(span)
    )
  );
  return startSpan;
}
function createTypedSpanStarter(telemetryContext, _schemas) {
  return bindTypedSpanStarter(telemetryContext);
}
var init_src = __esm({
  "../agent/vendor/telemetry/src/index.ts"() {
    init_metrics();
    init_noop();
    init_memory();
  }
});

// ../agent/vendor/ai/src/utils/text.ts
function contentText(content, separator = "\n") {
  if (typeof content === "string") return content;
  return content.filter((block) => block.type === "text").map((block) => block.text).join(separator);
}
function getSystemMessageText(message) {
  const parts = [contentText(message.content)];
  for (const text of Object.values(message.sections ?? {})) {
    if (text !== null) parts.push(text);
  }
  return parts.filter((part) => part.length > 0).join("\n\n");
}
function renderSystemMessageUpdate(message) {
  const parts = [];
  const text = contentText(message.content);
  if (text.length > 0) parts.push(text);
  for (const [name, value] of Object.entries(message.sections ?? {})) {
    parts.push(
      value === null ? `Removed system prompt section "${name}".` : `Updated system prompt section "${name}":

${value}`
    );
  }
  return parts.join("\n\n");
}
function ownedSlice(text, start, end = text.length) {
  return `${text.slice(start, end)} `.slice(0, -1);
}
var init_text = __esm({
  "../agent/vendor/ai/src/utils/text.ts"() {
  }
});

// ../agent/vendor/ai/src/telemetry.ts
function createInstruments(adapter) {
  const metrics = createTypedMetrics(adapter, [AI_TELEMETRY_SCHEMA]);
  return {
    requestDuration: metrics.histogram("pi.ai.request.duration"),
    firstChunkDuration: metrics.histogram("pi.ai.first_chunk.duration"),
    tokens: metrics.counter("pi.ai.tokens"),
    cost: metrics.counter("pi.ai.cost")
  };
}
function observeModelRequest(requestedModel, options, poll) {
  const started = performance.now();
  const attributes = { provider: requestedModel.provider, model: requestedModel.id };
  const adapter = options?.telemetry?.metrics ?? NOOP_TELEMETRY_METRICS;
  let instruments = instrumentCache.get(adapter);
  if (!instruments) {
    instruments = createInstruments(adapter);
    instrumentCache.set(adapter, instruments);
  }
  const { requestDuration, firstChunkDuration, tokens, cost } = instruments;
  let span;
  let finish;
  let first = true;
  const toolChars = /* @__PURE__ */ new Map();
  const finished = new Promise((resolve8) => {
    finish = resolve8;
  });
  const run = (activeSpan) => {
    span = activeSpan;
    return finished;
  };
  const startAttributes = {
    ...attributes,
    api: requestedModel.api,
    ...typeof options?.reasoning === "string" ? { reasoning: options.reasoning } : {}
  };
  const start = createTypedSpanStarter(options?.telemetry ?? NOOP_TELEMETRY_CONTEXT, [AI_TELEMETRY_SCHEMA]);
  if (poll) void start("pi.ai.poll", startAttributes, run);
  else void start("pi.ai.request", startAttributes, run);
  return {
    onEvent(event) {
      if (first) {
        first = false;
        span.addEvent("pi.ai.first_chunk");
        firstChunkDuration.record(performance.now() - started, attributes, span);
      }
      if (event.type === "toolcall_delta") {
        toolChars.set(event.contentIndex, (toolChars.get(event.contentIndex) ?? 0) + event.delta.length);
      } else if (event.type === "text_end" || event.type === "thinking_end") {
        span.addEvent("pi.ai.block", {
          type: event.type === "text_end" ? "text" : "thinking",
          index: event.contentIndex,
          chars: event.content.length
        });
      } else if (event.type === "toolcall_end") {
        const chars = toolChars.get(event.contentIndex) ?? 0;
        toolChars.delete(event.contentIndex);
        span.addEvent("pi.ai.block", {
          type: "tool_call",
          index: event.contentIndex,
          chars,
          tool: event.toolCall.name
        });
      }
    },
    onResult(message) {
      if (message) {
        span.setAttributes({
          stop: message.stopReason,
          "usage.input": message.usage.input,
          "usage.output": message.usage.output,
          "usage.cache_read": message.usage.cacheRead,
          "usage.cache_write": message.usage.cacheWrite,
          "cost.total": message.usage.cost.total,
          "response.id": message.responseId
        });
        if (message.stopReason === "error") {
          span.setStatus({
            status: "error",
            error: { name: "provider_error", message: ownedSlice(message.errorMessage ?? "", 0, 500) }
          });
        }
        requestDuration.record(performance.now() - started, { ...attributes, stop: message.stopReason }, span);
        if (!poll || message.stopReason !== "pending" && message.stopReason !== "deferred") {
          tokens.add(message.usage.input, { ...attributes, kind: "input" });
          tokens.add(message.usage.output, { ...attributes, kind: "output" });
          tokens.add(message.usage.cacheRead, { ...attributes, kind: "cache_read" });
          tokens.add(message.usage.cacheWrite, { ...attributes, kind: "cache_write" });
          cost.add(message.usage.cost.total, attributes);
        }
      }
      finish();
    }
  };
}
var provider, model, stop, request, AI_TELEMETRY_SCHEMA, instrumentCache;
var init_telemetry = __esm({
  "../agent/vendor/ai/src/telemetry.ts"() {
    init_src();
    init_text();
    provider = { type: "string", description: "Provider identifier.", required: true };
    model = { type: "string", description: "Requested model identifier.", required: true };
    stop = {
      type: "string",
      description: "Normalized stop reason.",
      values: ["pending", "stop", "length", "toolUse", "error", "aborted", "deferred"]
    };
    request = {
      description: "One logical model request, including authentication and provider setup.",
      parents: { kind: "any" },
      startAttributes: {
        provider,
        api: { type: "string", description: "API identifier.", required: true },
        model,
        reasoning: { type: "string", description: "Scalar requested reasoning level.", required: false }
      },
      endAttributes: {
        stop,
        "usage.input": { type: "number", description: "Uncached input tokens." },
        "usage.output": { type: "number", description: "Output tokens." },
        "usage.cache_read": { type: "number", description: "Cache-read tokens." },
        "usage.cache_write": { type: "number", description: "Cache-write tokens." },
        "cost.total": { type: "number", description: "Total request cost in USD." },
        "response.id": { type: "string", description: "Provider response identifier.", cardinality: "high" }
      },
      events: {
        "pi.ai.first_chunk": { description: "First normalized stream event delivered.", attributes: {} },
        "pi.ai.block": {
          description: "A completed content block; content is never recorded.",
          attributes: {
            type: {
              type: "string",
              description: "Block kind.",
              values: ["text", "thinking", "tool_call"],
              required: true
            },
            index: { type: "number", description: "Content block index.", required: true },
            chars: { type: "number", description: "UTF-16 character count.", required: true },
            tool: { type: "string", description: "Tool name, for tool-call blocks only.", required: false }
          }
        }
      },
      status: {
        default: "ok",
        errorWhen: "Stop reason is error: provider_error with at most 500 error-message characters. Aborted stays ok."
      }
    };
    AI_TELEMETRY_SCHEMA = defineTelemetrySchema({
      version: 1,
      spans: {
        "pi.ai.request": request,
        "pi.ai.poll": { ...request, description: "One deferred-response poll, not the deferred request's lifetime." }
      },
      metrics: {
        "pi.ai.request.duration": {
          kind: "histogram",
          description: "Logical request or poll duration.",
          unit: "ms",
          attributes: { provider, model, stop: { ...stop, required: true } }
        },
        "pi.ai.first_chunk.duration": {
          kind: "histogram",
          description: "Time to the first normalized stream event.",
          unit: "ms",
          attributes: { provider, model }
        },
        "pi.ai.tokens": {
          kind: "counter",
          description: "Reported model token usage; pending and deferred polls are excluded.",
          unit: "token",
          attributes: {
            provider,
            model,
            kind: {
              type: "string",
              description: "Token usage category.",
              values: ["input", "output", "cache_read", "cache_write"],
              required: true
            }
          }
        },
        "pi.ai.cost": {
          kind: "counter",
          description: "Reported model cost; pending and deferred polls are excluded.",
          unit: "USD",
          attributes: { provider, model }
        }
      }
    });
    instrumentCache = /* @__PURE__ */ new WeakMap();
  }
});

// ../agent/vendor/ai/src/utils/version.ts
var PI_AI_VERSION;
var init_version = __esm({
  "../agent/vendor/ai/src/utils/version.ts"() {
    PI_AI_VERSION = "1.5.2";
  }
});

// ../agent/vendor/ai/src/utils/identity.ts
function mergeClientIdentity(...sources) {
  let merged;
  for (const source of sources) {
    if (!source) continue;
    merged = { ...merged };
    if (source.userAgent !== void 0) merged.userAgent = source.userAgent;
    if (source.attribution !== void 0) merged.attribution = source.attribution;
    if (source.version !== void 0) merged.version = source.version;
  }
  return merged;
}
function getClientVersion(identity) {
  return identity?.version ?? PI_AI_VERSION;
}
function runtimeDescription() {
  if (typeof process === "undefined") return void 0;
  const versions = process.versions;
  if (versions?.bun) return `bun/${versions.bun}`;
  if (versions?.node) return `node/${process.version}`;
  return void 0;
}
function formatUserAgent(identity) {
  const mode = identity?.userAgent ?? "detailed";
  if (typeof mode === "object") return mode.custom;
  if (mode === "short") return "pi";
  const product = `pi/${getClientVersion(identity)}`;
  const runtime = runtimeDescription();
  return runtime ? `${product} (${process.platform}; ${runtime}; ${process.arch})` : `${product} (browser)`;
}
function matchesHost(baseUrl, expectedHost) {
  try {
    return new URL(baseUrl).hostname === expectedHost;
  } catch {
    return false;
  }
}
function isOpenRouter(target) {
  return target.provider === "openrouter" || target.baseUrl.includes("openrouter.ai");
}
function isNvidiaNim(target) {
  return target.provider === "nvidia" || matchesHost(target.baseUrl, NVIDIA_NIM_HOST);
}
function isOpenCode(target) {
  return target.provider === "opencode" || target.provider === "opencode-go" || matchesHost(target.baseUrl, OPENCODE_HOST);
}
function getAttributionHeaders(target, identity) {
  const attribution = identity?.attribution;
  if (!attribution) return {};
  const { name, url, categories } = attribution;
  if (isOpenRouter(target)) {
    return {
      "HTTP-Referer": url,
      "X-OpenRouter-Title": name,
      ...categories === void 0 || categories.length === 0 ? {} : { "X-OpenRouter-Categories": categories.join(",") }
    };
  }
  if (isNvidiaNim(target)) return { "X-BILLING-INVOKE-ORIGIN": name.charAt(0).toUpperCase() + name.slice(1) };
  if (isOpenCode(target)) return { "x-opencode-client": name };
  return {};
}
function getOpenCodeSessionHeaders(target, sessionId) {
  return sessionId && isOpenCode(target) ? { "x-opencode-session": sessionId } : void 0;
}
function getIdentityHeaders(target, identity) {
  return { "User-Agent": formatUserAgent(identity), ...getAttributionHeaders(target, identity) };
}
var PI_ATTRIBUTION, NVIDIA_NIM_HOST, OPENCODE_HOST;
var init_identity = __esm({
  "../agent/vendor/ai/src/utils/identity.ts"() {
    init_version();
    PI_ATTRIBUTION = { name: "pi", url: "https://pi.dev", categories: ["cli-agent"] };
    NVIDIA_NIM_HOST = "integrate.api.nvidia.com";
    OPENCODE_HOST = "opencode.ai";
  }
});

// ../agent/vendor/ai/src/utils/model-operations.ts
function getModelType(model2) {
  return model2.type ?? "chat";
}
function isModelType(model2, type) {
  return getModelType(model2) === type;
}
function assertChatModel(model2) {
  if (!isModelType(model2, "chat")) {
    throw new ModelsError("provider", `Model ${model2.provider}/${model2.id} is not a chat model`);
  }
}
function assertImageModel(model2) {
  if (!isModelType(model2, "image")) {
    throw new ModelsError("provider", `Model ${model2.provider}/${model2.id} is not an image model`);
  }
}
function assertClassifierModel(model2) {
  if (!isModelType(model2, "classifier")) {
    throw new ModelsError("provider", `Model ${model2.provider}/${model2.id} is not a classifier model`);
  }
}
function assertClassifierInputSupported(model2, context) {
  if (context.images?.length && !model2.input.includes("image")) {
    throw new ModelsError("provider", `Model ${model2.provider}/${model2.id} does not accept image input`);
  }
}
function imageErrorResult(model2, error, aborted = false) {
  return {
    api: model2.api,
    provider: model2.provider,
    model: model2.id,
    output: [],
    stopReason: aborted ? "aborted" : "error",
    errorMessage: error instanceof Error ? error.message : String(error),
    timestamp: Date.now()
  };
}
function classifierErrorResult(model2, error, aborted = false) {
  return {
    api: model2.api,
    provider: model2.provider,
    model: model2.id,
    answers: {},
    stopReason: aborted ? "aborted" : "error",
    errorMessage: error instanceof Error ? error.message : String(error),
    timestamp: Date.now()
  };
}
var init_model_operations = __esm({
  "../agent/vendor/ai/src/utils/model-operations.ts"() {
    init_models_error();
  }
});

// ../agent/vendor/ai/src/utils/transcript.ts
function createInitialSystemMessage(systemPrompt, tools) {
  const hasSystemPrompt = systemPrompt !== void 0 && systemPrompt.length > 0;
  const hasTools = tools !== void 0 && tools.length > 0;
  if (!hasSystemPrompt && !hasTools) return void 0;
  return {
    role: "system",
    content: systemPrompt ?? "",
    ...hasTools ? { toolsAdded: tools } : {},
    timestamp: 0
  };
}
function normalizeContext(context) {
  const initialMessage = createInitialSystemMessage(context.systemPrompt, context.tools);
  const messages = initialMessage ? [initialMessage, ...context.messages] : context.messages;
  return { messages };
}
function isSystemMessage(message) {
  return message.role === "system";
}
function getInitialSystemMessage(messages) {
  const first = messages[0];
  return first && isSystemMessage(first) ? first : void 0;
}
function getCurrentTools(messages) {
  const tools = /* @__PURE__ */ new Map();
  for (const message of messages) {
    if (!isSystemMessage(message)) continue;
    for (const tool of message.toolsRemoved ?? []) tools.delete(tool.name);
    for (const tool of message.toolsAdded ?? []) tools.set(tool.name, tool);
  }
  return [...tools.values()];
}
function getCurrentSystemMessage(messages) {
  const content = [];
  const sections = /* @__PURE__ */ new Map();
  let timestamp;
  for (const message of messages) {
    if (!isSystemMessage(message)) continue;
    timestamp ??= message.timestamp;
    const text = contentText(message.content);
    if (text.length > 0) content.push(text);
    for (const [name, value] of Object.entries(message.sections ?? {})) {
      if (value === null) sections.delete(name);
      else sections.set(name, value);
    }
  }
  const tools = getCurrentTools(messages);
  if (timestamp === void 0 && tools.length === 0) return void 0;
  return {
    role: "system",
    content: content.join("\n\n"),
    ...sections.size > 0 ? { sections: Object.fromEntries(sections) } : {},
    ...tools.length > 0 ? { toolsAdded: tools } : {},
    timestamp: timestamp ?? 0
  };
}
function getCurrentSystemPrompt(messages) {
  const message = getCurrentSystemMessage(messages);
  return message ? getSystemMessageText(message) : "";
}
function collapseSystemMessages(context) {
  const head = getCurrentSystemMessage(context.messages);
  const messages = context.messages.filter((message) => message.role !== "system");
  return { messages: head ? [head, ...messages] : messages };
}
function resolveTranscript(context, supportsMidConvoSystemMessages) {
  return supportsMidConvoSystemMessages ? context : collapseSystemMessages(context);
}
function toToolDeclaration(tool) {
  return {
    name: tool.name,
    description: tool.description,
    parameters: JSON.parse(JSON.stringify(tool.parameters)),
    ...tool.constrainedSampling === void 0 ? {} : { constrainedSampling: tool.constrainedSampling }
  };
}
function declarationsEqual(left, right) {
  return JSON.stringify(toToolDeclaration(left)) === JSON.stringify(toToolDeclaration(right));
}
function getToolStateChanges(previous, current) {
  const previousTools = new Map(previous.map((tool) => [tool.name, tool]));
  const currentTools = new Map(current.map((tool) => [tool.name, tool]));
  return {
    toolsAdded: current.filter((tool) => {
      const previousTool = previousTools.get(tool.name);
      return previousTool === void 0 || !declarationsEqual(previousTool, tool);
    }).map(toToolDeclaration),
    toolsRemoved: previous.filter((tool) => {
      const currentTool = currentTools.get(tool.name);
      return currentTool === void 0 || !declarationsEqual(tool, currentTool);
    }).map((tool) => ({ name: tool.name }))
  };
}
function getDeclaredTools(messages) {
  const definitions = /* @__PURE__ */ new Map();
  for (const message of messages) {
    if (!isSystemMessage(message)) continue;
    for (const tool of message.toolsAdded ?? []) definitions.set(tool.name, tool);
  }
  return [...definitions.values()];
}
function findLastNonAdditiveToolChange(systemMessages) {
  const declared = /* @__PURE__ */ new Set();
  let last = -1;
  for (let index = 0; index < systemMessages.length; index++) {
    const message = systemMessages[index];
    if ((message.toolsRemoved?.length ?? 0) > 0) last = index;
    for (const tool of message.toolsAdded ?? []) {
      if (declared.has(tool.name)) last = index;
      declared.add(tool.name);
    }
  }
  return last;
}
function resolveTranscriptTools(messages, support) {
  const systemMessages = messages.filter(isSystemMessage);
  if (support === "none") {
    return { requestTools: getCurrentTools(systemMessages), foldedSystemMessages: systemMessages.length };
  }
  if (support === "changes") return { requestTools: [], foldedSystemMessages: 0 };
  const folded = Math.max(
    getInitialSystemMessage(messages) ? 1 : 0,
    findLastNonAdditiveToolChange(systemMessages) + 1
  );
  return { requestTools: getCurrentTools(systemMessages.slice(0, folded)), foldedSystemMessages: folded };
}
var init_transcript = __esm({
  "../agent/vendor/ai/src/utils/transcript.ts"() {
    init_text();
  }
});

// ../agent/vendor/ai/src/models.ts
function hasKnownModelType(model2) {
  return Object.hasOwn(KNOWN_MODEL_TYPES, getModelType(model2));
}
function withKnownModelTypes(entry) {
  return { ...entry, models: entry.models.filter(hasKnownModelType) };
}
function mergeHeaders(base, override) {
  if (!base && !override) return void 0;
  const merged = { ...base };
  for (const [name, value] of Object.entries(override ?? {})) {
    const lowerName = name.toLowerCase();
    for (const existingName of Object.keys(merged)) {
      if (existingName.toLowerCase() === lowerName) delete merged[existingName];
    }
    merged[name] = value;
  }
  return merged;
}
function createModels(options) {
  return new ModelsImpl(options);
}
function createProvider(input) {
  const single = input.api && typeof input.api.stream === "function" ? input.api : void 0;
  const byApi = single || !input.api ? void 0 : input.api;
  const images = input.images;
  const classifiers = input.classifiers;
  const streams = single ? [single] : Object.values(byApi ?? {}).filter((entry) => entry !== void 0);
  const imageImplementations = Object.values(images ?? {}).filter((entry) => entry !== void 0);
  const classifierImplementations = Object.values(classifiers ?? {}).filter((entry) => entry !== void 0);
  if (streams.length === 0 && imageImplementations.length === 0 && classifierImplementations.length === 0) {
    throw new Error(`Provider ${input.id}: at least one of "api", "images", or "classifiers" is required.`);
  }
  const baselineModels = input.models;
  let dynamicModels = [];
  const fetchModels = input.fetchModels;
  const currentModels = () => {
    const merged = [...baselineModels];
    for (const model2 of dynamicModels) {
      const index = merged.findIndex(
        (entry) => getModelType(entry) === getModelType(model2) && entry.id === model2.id
      );
      if (index >= 0) merged[index] = model2;
      else merged.push(model2);
    }
    return merged;
  };
  const apiFor = (model2) => single ?? byApi?.[model2.api];
  const dispatch = (model2, run, signal) => {
    const streams2 = apiFor(model2);
    if (!streams2) {
      return lazyStream(
        model2,
        async () => {
          throw new ModelsError("stream", `Provider ${input.id} has no API implementation for "${model2.api}"`);
        },
        void 0,
        signal
      );
    }
    return run(streams2);
  };
  const provider2 = {
    id: input.id,
    name: input.name ?? input.id,
    baseUrl: input.baseUrl,
    headers: input.headers,
    auth: input.auth,
    getModels: () => currentModels().filter((model2) => isModelType(model2, "chat")),
    getAllModels: currentModels,
    refreshModels: fetchModels ? async (context) => {
      if (context.stored) {
        const restored = context.stored.models.filter((model2) => model2.provider === input.id).map((model2) => model2);
        if (!await context.publish({
          update: () => {
            dynamicModels = restored;
          }
        })) {
          return;
        }
      }
      if (!context.allowNetwork || context.signal.aborted) return;
      const fetched = await fetchModels(context);
      if (context.signal.aborted) return;
      const refreshed = fetched.filter(hasKnownModelType);
      await context.publish({
        persist: { models: refreshed, checkedAt: Date.now() },
        update: () => {
          dynamicModels = refreshed;
        }
      });
    } : void 0,
    filterModels: input.filterModels,
    filterAllModels: input.filterAllModels,
    stream: (model2, context, options) => dispatch(model2, (streams2) => streams2.stream(model2, context, options), options?.signal),
    streamSimple: (model2, context, options) => dispatch(model2, (streams2) => streams2.streamSimple(model2, context, options), options?.signal)
  };
  if (streams.some((entry) => entry.fetchDeferred !== void 0)) {
    provider2.fetchDeferred = (model2, handle, options) => lazyStream(
      model2,
      async () => {
        const implementation = apiFor(model2);
        if (!implementation?.fetchDeferred) {
          throw new ModelsError(
            "provider",
            `Provider ${input.id} does not support deferred responses for "${model2.api}"`
          );
        }
        return implementation.fetchDeferred(model2, handle, options);
      },
      void 0,
      options?.signal
    );
  }
  if (streams.some((entry) => entry.cancelDeferred !== void 0)) {
    provider2.cancelDeferred = async (model2, handle, options) => {
      const implementation = apiFor(model2);
      if (!implementation?.cancelDeferred) {
        throw new ModelsError(
          "provider",
          `Provider ${input.id} cannot cancel deferred responses for "${model2.api}"`
        );
      }
      await implementation.cancelDeferred(model2, handle, options);
    };
  }
  if (images && imageImplementations.length > 0) {
    provider2.generateImages = async (model2, context, options) => {
      const implementation = images[model2.api];
      if (!implementation) {
        return imageErrorResult(
          model2,
          new ModelsError(
            "provider",
            `Provider ${input.id} has no image generation implementation for "${model2.api}"`
          )
        );
      }
      return implementation.generateImages(model2, context, options);
    };
  }
  if (classifiers && classifierImplementations.length > 0) {
    provider2.classify = async (model2, context, options) => {
      const implementation = classifiers[model2.api];
      if (!implementation) {
        return classifierErrorResult(
          model2,
          new ModelsError("provider", `Provider ${input.id} has no classifier implementation for "${model2.api}"`)
        );
      }
      return implementation.classify(model2, context, options);
    };
  }
  return provider2;
}
function calculateCost(model2, usage) {
  const inputTokens = usage.input + usage.cacheRead + usage.cacheWrite;
  let rates = model2.cost;
  let matchedThreshold = -1;
  for (const tier of model2.cost.tiers ?? []) {
    if (inputTokens > tier.inputTokensAbove && tier.inputTokensAbove > matchedThreshold) {
      rates = tier;
      matchedThreshold = tier.inputTokensAbove;
    }
  }
  const longWrite = usage.cacheWrite1h ?? 0;
  const shortWrite = usage.cacheWrite - longWrite;
  usage.cost.input = rates.input / 1e6 * usage.input;
  usage.cost.output = rates.output / 1e6 * usage.output;
  usage.cost.cacheRead = rates.cacheRead / 1e6 * usage.cacheRead;
  usage.cost.cacheWrite = (rates.cacheWrite * shortWrite + rates.input * 2 * longWrite) / 1e6;
  usage.cost.total = usage.cost.input + usage.cost.output + usage.cost.cacheRead + usage.cost.cacheWrite;
  usage.cost.totalFromProvider = false;
  return usage.cost;
}
function getSupportedThinkingLevels(model2) {
  if (!model2.reasoning) return ["off"];
  return EXTENDED_THINKING_LEVELS.filter((level) => {
    const mapped = model2.thinkingLevelMap?.[level];
    if (mapped === null) return false;
    if (level === "xhigh" || level === "max") return mapped !== void 0;
    return true;
  });
}
function clampThinkingLevel(model2, level) {
  const availableLevels = getSupportedThinkingLevels(model2);
  if (availableLevels.includes(level)) return level;
  const requestedIndex = EXTENDED_THINKING_LEVELS.indexOf(level);
  if (requestedIndex === -1) return availableLevels[0] ?? "off";
  for (let i = requestedIndex; i < EXTENDED_THINKING_LEVELS.length; i++) {
    const candidate = EXTENDED_THINKING_LEVELS[i];
    if (availableLevels.includes(candidate)) return candidate;
  }
  for (let i = requestedIndex - 1; i >= 0; i--) {
    const candidate = EXTENDED_THINKING_LEVELS[i];
    if (availableLevels.includes(candidate)) return candidate;
  }
  return availableLevels[0] ?? "off";
}
var KNOWN_MODEL_TYPES, ModelsImpl, EXTENDED_THINKING_LEVELS;
var init_models = __esm({
  "../agent/vendor/ai/src/models.ts"() {
    init_lazy();
    init_context();
    init_credential_store();
    init_resolve();
    init_models_store();
    init_telemetry();
    init_abort();
    init_identity();
    init_model_operations();
    init_transcript();
    KNOWN_MODEL_TYPES = { chat: true, image: true, classifier: true };
    ModelsImpl = class {
      providers = /* @__PURE__ */ new Map();
      credentials;
      modelsStore;
      authContext;
      identity;
      refreshGenerations = /* @__PURE__ */ new Map();
      refreshControllers = /* @__PURE__ */ new Map();
      publicationChains = /* @__PURE__ */ new Map();
      constructor(options) {
        this.credentials = options?.credentials ?? new InMemoryCredentialStore();
        this.modelsStore = options?.modelsStore ?? new InMemoryModelsStore();
        this.authContext = options?.authContext ?? defaultProviderAuthContext();
        this.identity = options?.identity;
      }
      setProvider(provider2) {
        this.supersedeProviderRefresh(provider2.id);
        this.providers.set(provider2.id, provider2);
      }
      deleteProvider(id) {
        this.supersedeProviderRefresh(id);
        this.providers.delete(id);
      }
      clearProviders() {
        for (const id of /* @__PURE__ */ new Set([...this.providers.keys(), ...this.refreshControllers.keys()])) {
          this.supersedeProviderRefresh(id);
        }
        this.providers.clear();
      }
      getProviders() {
        return Array.from(this.providers.values());
      }
      getProvider(id) {
        return this.providers.get(id);
      }
      getModels(provider2) {
        if (provider2 !== void 0) {
          const entry = this.providers.get(provider2);
          if (!entry) return [];
          try {
            return entry.getModels();
          } catch {
            return [];
          }
        }
        const models = [];
        for (const entry of this.providers.values()) {
          try {
            models.push(...entry.getModels());
          } catch {
          }
        }
        return models;
      }
      getAllModels(provider2) {
        if (provider2 !== void 0) {
          const entry = this.providers.get(provider2);
          if (!entry) return [];
          try {
            return entry.getAllModels?.() ?? entry.getModels();
          } catch {
            return [];
          }
        }
        const models = [];
        for (const entry of this.providers.values()) {
          try {
            models.push(...entry.getAllModels?.() ?? entry.getModels());
          } catch {
          }
        }
        return models;
      }
      getModelsOfType(type, provider2) {
        return this.getAllModels(provider2).filter((model2) => isModelType(model2, type));
      }
      getModel(provider2, id) {
        return this.getModels(provider2).find((model2) => model2.id === id);
      }
      getModelOfType(type, provider2, id) {
        return this.getModelsOfType(type, provider2).find((model2) => model2.id === id);
      }
      supersedeProviderRefresh(providerId) {
        const generation = (this.refreshGenerations.get(providerId) ?? 0) + 1;
        this.refreshGenerations.set(providerId, generation);
        const previous = this.refreshControllers.get(providerId);
        if (previous) {
          this.refreshControllers.delete(providerId);
          previous.abort();
        }
        return generation;
      }
      beginProviderRefresh(providerId) {
        const generation = this.supersedeProviderRefresh(providerId);
        const controller = new AbortController();
        this.refreshControllers.set(providerId, controller);
        return { generation, controller };
      }
      publishProviderModels(providerId, generation, signal, publication) {
        const previous = this.publicationChains.get(providerId) ?? Promise.resolve();
        const queued = (async () => {
          await previous.catch(() => {
          });
          if (signal.aborted || this.refreshGenerations.get(providerId) !== generation) return false;
          if (publication.persist === null) {
            await this.modelsStore.delete(providerId, { signal });
          } else if (publication.persist !== void 0) {
            await this.modelsStore.write(providerId, structuredClone(publication.persist), { signal });
          }
          if (signal.aborted || this.refreshGenerations.get(providerId) !== generation) return false;
          publication.update?.();
          return true;
        })();
        const tail = queued.catch(() => {
        });
        this.publicationChains.set(providerId, tail);
        void tail.then(() => {
          if (this.publicationChains.get(providerId) === tail) this.publicationChains.delete(providerId);
        });
        return raceWithAbortSignal(queued, signal);
      }
      async runProviderRefreshPhase(provider2, credential, allowNetwork, force, generation, signal) {
        const stored = await this.modelsStore.read(provider2.id, { signal });
        await provider2.refreshModels({
          credential,
          stored: stored ? withKnownModelTypes(structuredClone(stored)) : void 0,
          publish: (publication) => this.publishProviderModels(provider2.id, generation, signal, publication),
          allowNetwork,
          force: allowNetwork ? force : void 0,
          signal,
          baseUrl: provider2.baseUrl
        });
      }
      async refresh(options = {}) {
        const allowNetwork = options.allowNetwork ?? true;
        const callerSignal = operationSignal(options.signal);
        const errors = /* @__PURE__ */ new Map();
        if (callerSignal.aborted) return { aborted: true, errors };
        const selected = options.providers ? new Set(options.providers) : void 0;
        const refreshable = Array.from(this.providers.values()).filter(
          (provider2) => provider2.refreshModels !== void 0 && (!selected || selected.has(provider2.id))
        );
        const refresh = Promise.all(
          refreshable.map(async (provider2) => {
            const { generation, controller } = this.beginProviderRefresh(provider2.id);
            const signal = AbortSignal.any([callerSignal, controller.signal]);
            const operation = (async () => {
              let storedCredential;
              let credentialError;
              try {
                storedCredential = await this.readCredential(provider2.id, signal);
              } catch (error) {
                credentialError = error;
              }
              await this.runProviderRefreshPhase(provider2, storedCredential, false, void 0, generation, signal);
              if (credentialError !== void 0) throw credentialError;
              if (!allowNetwork || signal.aborted) return;
              const network = await this.resolveNetworkRefresh(provider2, storedCredential, signal);
              if (!network) return;
              await this.runProviderRefreshPhase(
                provider2,
                network.credential,
                true,
                options.force,
                generation,
                signal
              );
            })();
            try {
              await raceWithAbortSignal(operation, signal);
            } catch (error) {
              if (!signal.aborted) {
                errors.set(
                  provider2.id,
                  error instanceof Error ? error : new ModelsError("model_source", `Model refresh failed for ${provider2.id}`, { cause: error })
                );
              }
            } finally {
              if (this.refreshControllers.get(provider2.id) === controller) {
                this.refreshControllers.delete(provider2.id);
              }
            }
          })
        );
        try {
          await raceWithAbortSignal(refresh, callerSignal);
        } catch (error) {
          if (!callerSignal.aborted) throw error;
        }
        return { aborted: callerSignal.aborted, errors: new Map(errors) };
      }
      /** The credential for the network refresh phase, or undefined when the provider is not configured. */
      async resolveNetworkRefresh(provider2, stored, signal) {
        if (provider2.refreshModelsAuth === "configured") {
          return await this.checkProviderAuth(provider2, stored, signal) ? {} : void 0;
        }
        const credential = await this.resolveRefreshCredential(provider2, stored, signal);
        return credential ? { credential } : void 0;
      }
      async resolveRefreshCredential(provider2, stored, signal) {
        if (stored?.type === "oauth") {
          const oauth = provider2.auth.oauth;
          if (!oauth) return void 0;
          if (Date.now() < stored.expires) return stored;
          if (signal.aborted) return void 0;
          return refreshStoredOAuthCredential(
            this.credentials,
            provider2.id,
            oauth,
            (current) => Date.now() >= current.expires,
            signal
          );
        }
        const apiKey = provider2.auth.apiKey;
        if (!apiKey) return void 0;
        const credential = stored?.type === "api_key" ? stored : void 0;
        const result = await apiKey.resolve({ ctx: this.authContext, credential, signal });
        if (!result) return void 0;
        return { type: "api_key", key: result.auth.apiKey, env: result.env };
      }
      async readCredential(providerId, signal) {
        try {
          return await this.credentials.read(providerId, { signal });
        } catch (error) {
          throw new ModelsError("auth", `Credential store read failed for ${providerId}`, { cause: error });
        }
      }
      async checkProviderAuth(provider2, credential, signal) {
        if (credential?.type === "oauth") {
          return provider2.auth.oauth ? { source: "OAuth", type: "oauth" } : void 0;
        }
        const apiKey = provider2.auth.apiKey;
        if (!apiKey) return void 0;
        if (apiKey.check) {
          try {
            return await apiKey.check({
              ctx: this.authContext,
              credential: credential?.type === "api_key" ? credential : void 0,
              signal
            });
          } catch (error) {
            throw new ModelsError("auth", `API key auth check failed for provider ${provider2.id}`, { cause: error });
          }
        }
        const resolution = await resolveProviderAuth(provider2, this.credentials, this.authContext, { signal });
        return resolution ? { source: resolution.source, type: "api_key" } : void 0;
      }
      checkAuth(providerId, options) {
        const signal = operationSignal(options?.signal);
        const check = (async () => {
          signal.throwIfAborted();
          const provider2 = this.providers.get(providerId);
          if (!provider2) return void 0;
          return this.checkProviderAuth(provider2, await this.readCredential(providerId, signal), signal);
        })();
        return raceWithAbortSignal(check, signal);
      }
      async getAuthenticatedProviders(providerId, signal) {
        signal.throwIfAborted();
        const providers = providerId ? [this.providers.get(providerId)].filter((entry) => entry !== void 0) : this.getProviders();
        const checks = await Promise.all(
          providers.map(async (provider2) => {
            const credential = await this.readCredential(provider2.id, signal);
            return { provider: provider2, credential, auth: await this.checkProviderAuth(provider2, credential, signal) };
          })
        );
        return checks.filter((entry) => entry.auth !== void 0);
      }
      getAvailable(providerId, options) {
        const signal = operationSignal(options?.signal);
        const available = (async () => {
          const providers = await this.getAuthenticatedProviders(providerId, signal);
          return providers.flatMap(({ provider: provider2, credential }) => {
            const models = provider2.getModels();
            return provider2.filterModels?.(models, credential) ?? models;
          });
        })();
        return raceWithAbortSignal(available, signal);
      }
      async getAvailableOfType(type, providerId, options) {
        return (await this.getAllAvailable(providerId, options)).filter(
          (model2) => isModelType(model2, type)
        );
      }
      getAllAvailable(providerId, options) {
        const signal = operationSignal(options?.signal);
        const available = (async () => {
          const providers = await this.getAuthenticatedProviders(providerId, signal);
          return providers.flatMap(({ provider: provider2, credential }) => {
            const models = provider2.getAllModels?.() ?? provider2.getModels();
            if (provider2.filterAllModels) return provider2.filterAllModels(models, credential);
            if (!provider2.filterModels) return models;
            const availableChatIds = new Set(
              provider2.filterModels(provider2.getModels(), credential).map((model2) => model2.id)
            );
            return models.filter((model2) => !isModelType(model2, "chat") || availableChatIds.has(model2.id));
          });
        })();
        return raceWithAbortSignal(available, signal);
      }
      async getAuth(providerOrModel, overrides) {
        const signal = operationSignal(overrides?.signal);
        const providerId = typeof providerOrModel === "string" ? providerOrModel : providerOrModel.provider;
        const provider2 = this.providers.get(providerId);
        if (!provider2) return void 0;
        const result = await resolveProviderAuth(provider2, this.credentials, this.authContext, { ...overrides, signal });
        if (!result || typeof providerOrModel === "string" || !providerOrModel.headers) return result;
        return {
          ...result,
          auth: {
            ...result.auth,
            headers: mergeHeaders(result.auth.headers, providerOrModel.headers)
          }
        };
      }
      async login(providerId, type, interaction, options) {
        const signal = operationSignal(interaction.signal);
        signal.throwIfAborted();
        const provider2 = this.providers.get(providerId);
        if (!provider2) throw new ModelsError("provider", `Unknown provider: ${providerId}`);
        const method = type === "oauth" ? provider2.auth.oauth : provider2.auth.apiKey;
        if (!method?.login) {
          throw new ModelsError("auth", `${provider2.name} does not support ${type} login`);
        }
        const loginOperation = method.login({ ...interaction, signal }, options);
        const credential = await raceWithAbortSignal(loginOperation, signal);
        let mutationStarted = false;
        let markMutationStarted;
        const started = new Promise((resolve8) => {
          markMutationStarted = resolve8;
        });
        const mutation = this.credentials.modify(
          providerId,
          async () => {
            mutationStarted = true;
            markMutationStarted?.();
            return credential;
          },
          { signal }
        );
        void mutation.catch(() => {
        });
        try {
          await new Promise((resolve8, reject) => {
            const onAbort = () => {
              if (!mutationStarted) reject(signal.reason);
            };
            signal.addEventListener("abort", onAbort, { once: true });
            void Promise.race([started, mutation]).then(
              () => {
                signal.removeEventListener("abort", onAbort);
                resolve8();
              },
              (error) => {
                signal.removeEventListener("abort", onAbort);
                reject(error);
              }
            );
            if (signal.aborted) onAbort();
          });
          await mutation;
        } catch (error) {
          signal.throwIfAborted();
          throw new ModelsError("auth", `Credential store modify failed for ${providerId}`, { cause: error });
        }
        return credential;
      }
      async logout(providerId, options) {
        const signal = operationSignal(options?.signal);
        signal.throwIfAborted();
        try {
          await this.credentials.delete(providerId, { signal });
        } catch (error) {
          signal.throwIfAborted();
          throw new ModelsError("auth", `Credential store delete failed for ${providerId}`, { cause: error });
        }
      }
      requireProvider(model2) {
        const provider2 = this.providers.get(model2.provider);
        if (!provider2) {
          throw new ModelsError("provider", `Unknown provider: ${model2.provider}`);
        }
        return provider2;
      }
      requireChatProvider(model2) {
        assertChatModel(model2);
        return this.requireProvider(model2);
      }
      async applyAuth(model2, options) {
        this.requireProvider(model2);
        const resolution = await this.getAuth(model2, {
          apiKey: options?.apiKey,
          env: options?.env,
          signal: options?.signal
        });
        if (!resolution) {
          throw new ModelsError("auth", `Provider is not configured: ${model2.provider}`);
        }
        const auth = resolution.auth;
        const apiKey = options?.apiKey ?? auth.apiKey;
        const requestModel = auth.baseUrl ? { ...model2, baseUrl: auth.baseUrl } : model2;
        const sessionId = options && "sessionId" in options && typeof options.sessionId === "string" ? options.sessionId : void 0;
        let headers = mergeHeaders(
          mergeHeaders(getOpenCodeSessionHeaders(requestModel, sessionId), auth.headers),
          options?.headers
        );
        if (options?.transformHeaders) headers = await options.transformHeaders(headers ?? {});
        const env = resolution.env || options?.env ? { ...resolution.env ?? {}, ...options?.env ?? {} } : void 0;
        const identity = mergeClientIdentity(this.identity, options?.identity);
        const { transformHeaders: _transformHeaders, ...providerOptions } = options ?? {};
        const requestOptions = {
          ...providerOptions,
          apiKey,
          headers,
          env,
          ...identity === void 0 ? {} : { identity }
        };
        return { requestModel, requestOptions };
      }
      stream(model2, context, options) {
        const transcript = normalizeContext(context);
        return lazyStream(
          model2,
          async () => {
            const provider2 = this.requireChatProvider(model2);
            const { requestModel, requestOptions } = await this.applyAuth(
              model2,
              options
            );
            return provider2.stream(requestModel, transcript, requestOptions);
          },
          observeModelRequest(model2, options, false),
          options?.signal
        );
      }
      async complete(model2, context, options) {
        return this.stream(model2, context, options).result();
      }
      streamSimple(model2, context, options) {
        const transcript = normalizeContext(context);
        return lazyStream(
          model2,
          async () => {
            const provider2 = this.requireChatProvider(model2);
            const { requestModel, requestOptions } = await this.applyAuth(model2, options);
            return provider2.streamSimple(requestModel, transcript, requestOptions);
          },
          observeModelRequest(model2, options, false),
          options?.signal
        );
      }
      async completeSimple(model2, context, options) {
        return this.streamSimple(model2, context, options).result();
      }
      streamDeferred(model2, handle, options) {
        return lazyStream(
          model2,
          async () => {
            const provider2 = this.requireChatProvider(model2);
            if (!provider2.fetchDeferred) {
              throw new ModelsError("provider", `Provider ${model2.provider} does not support deferred responses`);
            }
            const { requestModel, requestOptions } = await this.applyAuth(model2, options);
            return provider2.fetchDeferred(requestModel, handle, requestOptions);
          },
          observeModelRequest(model2, options, true),
          options?.signal
        );
      }
      async fetchDeferred(model2, handle, options) {
        return this.streamDeferred(model2, handle, options).result();
      }
      async cancelDeferred(model2, handle, options) {
        const provider2 = this.requireChatProvider(model2);
        if (!provider2.cancelDeferred) {
          throw new ModelsError("provider", `Provider ${model2.provider} does not support deferred responses`);
        }
        const { requestModel, requestOptions } = await this.applyAuth(model2, options);
        await provider2.cancelDeferred(requestModel, handle, requestOptions);
      }
      async generateImages(model2, context, options) {
        try {
          assertImageModel(model2);
          const provider2 = this.requireProvider(model2);
          if (!provider2.generateImages) {
            throw new ModelsError("provider", `Provider ${model2.provider} does not support image generation`);
          }
          const { requestModel, requestOptions } = await this.applyAuth(model2, options);
          return await provider2.generateImages(requestModel, context, requestOptions);
        } catch (error) {
          return imageErrorResult(model2, error, options?.signal?.aborted);
        }
      }
      async classify(model2, context, options) {
        try {
          assertClassifierModel(model2);
          assertClassifierInputSupported(model2, context);
          const provider2 = this.requireProvider(model2);
          if (!provider2.classify) {
            throw new ModelsError("provider", `Provider ${model2.provider} does not support classification`);
          }
          const { requestModel, requestOptions } = await this.applyAuth(model2, options);
          return await provider2.classify(requestModel, context, requestOptions);
        } catch (error) {
          return classifierErrorResult(model2, error, options?.signal?.aborted);
        }
      }
    };
    EXTENDED_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
  }
});

// ../agent/vendor/ai/src/utils/provider-env.ts
function getBunSandboxEnvValue(name) {
  if (typeof process === "undefined" || !process.versions?.bun || Object.keys(process.env).length > 0) {
    return void 0;
  }
  if (procEnvCache === null) {
    procEnvCache = /* @__PURE__ */ new Map();
    try {
      const { readFileSync: readFileSync11 } = __require("node:fs");
      const data = readFileSync11("/proc/self/environ", "utf-8");
      for (const entry of data.split("\0")) {
        const idx = entry.indexOf("=");
        if (idx > 0) {
          procEnvCache.set(entry.slice(0, idx), entry.slice(idx + 1));
        }
      }
    } catch {
    }
  }
  return procEnvCache.get(name);
}
function getProviderEnvValue(name, env) {
  return env?.[name] || (typeof process !== "undefined" ? process.env[name] : void 0) || getBunSandboxEnvValue(name) || void 0;
}
var procEnvCache;
var init_provider_env = __esm({
  "../agent/vendor/ai/src/utils/provider-env.ts"() {
    procEnvCache = null;
  }
});

// ../agent/node_modules/partial-json/dist/options.js
var require_options = __commonJS({
  "../agent/node_modules/partial-json/dist/options.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.Allow = exports.ALL = exports.COLLECTION = exports.ATOM = exports.SPECIAL = exports.INF = exports._INFINITY = exports.INFINITY = exports.NAN = exports.BOOL = exports.NULL = exports.OBJ = exports.ARR = exports.NUM = exports.STR = void 0;
    exports.STR = 1;
    exports.NUM = 2;
    exports.ARR = 4;
    exports.OBJ = 8;
    exports.NULL = 16;
    exports.BOOL = 32;
    exports.NAN = 64;
    exports.INFINITY = 128;
    exports._INFINITY = 256;
    exports.INF = exports.INFINITY | exports._INFINITY;
    exports.SPECIAL = exports.NULL | exports.BOOL | exports.INF | exports.NAN;
    exports.ATOM = exports.STR | exports.NUM | exports.SPECIAL;
    exports.COLLECTION = exports.ARR | exports.OBJ;
    exports.ALL = exports.ATOM | exports.COLLECTION;
    exports.Allow = { STR: exports.STR, NUM: exports.NUM, ARR: exports.ARR, OBJ: exports.OBJ, NULL: exports.NULL, BOOL: exports.BOOL, NAN: exports.NAN, INFINITY: exports.INFINITY, _INFINITY: exports._INFINITY, INF: exports.INF, SPECIAL: exports.SPECIAL, ATOM: exports.ATOM, COLLECTION: exports.COLLECTION, ALL: exports.ALL };
    exports.default = exports.Allow;
  }
});

// ../agent/node_modules/partial-json/dist/index.js
var require_dist = __commonJS({
  "../agent/node_modules/partial-json/dist/index.js"(exports) {
    "use strict";
    var __createBinding = exports && exports.__createBinding || (Object.create ? function(o, m, k, k2) {
      if (k2 === void 0) k2 = k;
      var desc = Object.getOwnPropertyDescriptor(m, k);
      if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
        desc = { enumerable: true, get: function() {
          return m[k];
        } };
      }
      Object.defineProperty(o, k2, desc);
    } : function(o, m, k, k2) {
      if (k2 === void 0) k2 = k;
      o[k2] = m[k];
    });
    var __exportStar = exports && exports.__exportStar || function(m, exports2) {
      for (var p in m) if (p !== "default" && !Object.prototype.hasOwnProperty.call(exports2, p)) __createBinding(exports2, m, p);
    };
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.Allow = exports.MalformedJSON = exports.PartialJSON = exports.parseJSON = exports.parse = void 0;
    var options_1 = require_options();
    Object.defineProperty(exports, "Allow", { enumerable: true, get: function() {
      return options_1.Allow;
    } });
    __exportStar(require_options(), exports);
    var PartialJSON = class extends Error {
    };
    exports.PartialJSON = PartialJSON;
    var MalformedJSON = class extends Error {
    };
    exports.MalformedJSON = MalformedJSON;
    function parseJSON(jsonString, allowPartial = options_1.Allow.ALL) {
      if (typeof jsonString !== "string") {
        throw new TypeError(`expecting str, got ${typeof jsonString}`);
      }
      if (!jsonString.trim()) {
        throw new Error(`${jsonString} is empty`);
      }
      return _parseJSON(jsonString.trim(), allowPartial);
    }
    exports.parseJSON = parseJSON;
    var _parseJSON = (jsonString, allow) => {
      const length = jsonString.length;
      let index = 0;
      const markPartialJSON = (msg) => {
        throw new PartialJSON(`${msg} at position ${index}`);
      };
      const throwMalformedError = (msg) => {
        throw new MalformedJSON(`${msg} at position ${index}`);
      };
      const parseAny = () => {
        skipBlank();
        if (index >= length)
          markPartialJSON("Unexpected end of input");
        if (jsonString[index] === '"')
          return parseStr();
        if (jsonString[index] === "{")
          return parseObj();
        if (jsonString[index] === "[")
          return parseArr();
        if (jsonString.substring(index, index + 4) === "null" || options_1.Allow.NULL & allow && length - index < 4 && "null".startsWith(jsonString.substring(index))) {
          index += 4;
          return null;
        }
        if (jsonString.substring(index, index + 4) === "true" || options_1.Allow.BOOL & allow && length - index < 4 && "true".startsWith(jsonString.substring(index))) {
          index += 4;
          return true;
        }
        if (jsonString.substring(index, index + 5) === "false" || options_1.Allow.BOOL & allow && length - index < 5 && "false".startsWith(jsonString.substring(index))) {
          index += 5;
          return false;
        }
        if (jsonString.substring(index, index + 8) === "Infinity" || options_1.Allow.INFINITY & allow && length - index < 8 && "Infinity".startsWith(jsonString.substring(index))) {
          index += 8;
          return Infinity;
        }
        if (jsonString.substring(index, index + 9) === "-Infinity" || options_1.Allow._INFINITY & allow && 1 < length - index && length - index < 9 && "-Infinity".startsWith(jsonString.substring(index))) {
          index += 9;
          return -Infinity;
        }
        if (jsonString.substring(index, index + 3) === "NaN" || options_1.Allow.NAN & allow && length - index < 3 && "NaN".startsWith(jsonString.substring(index))) {
          index += 3;
          return NaN;
        }
        return parseNum();
      };
      const parseStr = () => {
        const start = index;
        let escape = false;
        index++;
        while (index < length && (jsonString[index] !== '"' || escape && jsonString[index - 1] === "\\")) {
          escape = jsonString[index] === "\\" ? !escape : false;
          index++;
        }
        if (jsonString.charAt(index) == '"') {
          try {
            return JSON.parse(jsonString.substring(start, ++index - Number(escape)));
          } catch (e) {
            throwMalformedError(String(e));
          }
        } else if (options_1.Allow.STR & allow) {
          try {
            return JSON.parse(jsonString.substring(start, index - Number(escape)) + '"');
          } catch (e) {
            return JSON.parse(jsonString.substring(start, jsonString.lastIndexOf("\\")) + '"');
          }
        }
        markPartialJSON("Unterminated string literal");
      };
      const parseObj = () => {
        index++;
        skipBlank();
        const obj = {};
        try {
          while (jsonString[index] !== "}") {
            skipBlank();
            if (index >= length && options_1.Allow.OBJ & allow)
              return obj;
            const key = parseStr();
            skipBlank();
            index++;
            try {
              const value = parseAny();
              obj[key] = value;
            } catch (e) {
              if (options_1.Allow.OBJ & allow)
                return obj;
              else
                throw e;
            }
            skipBlank();
            if (jsonString[index] === ",")
              index++;
          }
        } catch (e) {
          if (options_1.Allow.OBJ & allow)
            return obj;
          else
            markPartialJSON("Expected '}' at end of object");
        }
        index++;
        return obj;
      };
      const parseArr = () => {
        index++;
        const arr = [];
        try {
          while (jsonString[index] !== "]") {
            arr.push(parseAny());
            skipBlank();
            if (jsonString[index] === ",") {
              index++;
            }
          }
        } catch (e) {
          if (options_1.Allow.ARR & allow) {
            return arr;
          }
          markPartialJSON("Expected ']' at end of array");
        }
        index++;
        return arr;
      };
      const parseNum = () => {
        if (index === 0) {
          if (jsonString === "-")
            throwMalformedError("Not sure what '-' is");
          try {
            return JSON.parse(jsonString);
          } catch (e) {
            if (options_1.Allow.NUM & allow)
              try {
                return JSON.parse(jsonString.substring(0, jsonString.lastIndexOf("e")));
              } catch (e2) {
              }
            throwMalformedError(String(e));
          }
        }
        const start = index;
        if (jsonString[index] === "-")
          index++;
        while (jsonString[index] && ",]}".indexOf(jsonString[index]) === -1)
          index++;
        if (index == length && !(options_1.Allow.NUM & allow))
          markPartialJSON("Unterminated number literal");
        try {
          return JSON.parse(jsonString.substring(start, index));
        } catch (e) {
          if (jsonString.substring(start, index) === "-")
            markPartialJSON("Not sure what '-' is");
          try {
            return JSON.parse(jsonString.substring(start, jsonString.lastIndexOf("e")));
          } catch (e2) {
            throwMalformedError(String(e2));
          }
        }
      };
      const skipBlank = () => {
        while (index < length && " \n\r	".includes(jsonString[index])) {
          index++;
        }
      };
      return parseAny();
    };
    var parse = parseJSON;
    exports.parse = parse;
  }
});

// ../agent/vendor/ai/src/utils/json-parse.ts
function isControlCharacter(char) {
  const codePoint = char.codePointAt(0);
  return codePoint !== void 0 && codePoint >= 0 && codePoint <= 31;
}
function escapeControlCharacter(char) {
  switch (char) {
    case "\b":
      return "\\b";
    case "\f":
      return "\\f";
    case "\n":
      return "\\n";
    case "\r":
      return "\\r";
    case "	":
      return "\\t";
    default:
      return `\\u${char.codePointAt(0)?.toString(16).padStart(4, "0") ?? "0000"}`;
  }
}
function repairJson(json) {
  let repaired = "";
  let inString = false;
  for (let index = 0; index < json.length; index++) {
    const char = json[index];
    if (!inString) {
      repaired += char;
      if (char === '"') {
        inString = true;
      }
      continue;
    }
    if (char === '"') {
      repaired += char;
      inString = false;
      continue;
    }
    if (char === "\\") {
      const nextChar = json[index + 1];
      if (nextChar === void 0) {
        repaired += "\\\\";
        continue;
      }
      if (nextChar === "u") {
        const unicodeDigits = json.slice(index + 2, index + 6);
        if (/^[0-9a-fA-F]{4}$/.test(unicodeDigits)) {
          repaired += `\\u${unicodeDigits}`;
          index += 5;
          continue;
        }
      }
      if (VALID_JSON_ESCAPES.has(nextChar)) {
        repaired += `\\${nextChar}`;
        index += 1;
        continue;
      }
      repaired += "\\\\";
      continue;
    }
    repaired += isControlCharacter(char) ? escapeControlCharacter(char) : char;
  }
  return repaired;
}
function parseJsonWithRepair(json) {
  try {
    return JSON.parse(json);
  } catch (error) {
    const repairedJson = repairJson(json);
    if (repairedJson !== json) {
      return JSON.parse(repairedJson);
    }
    throw error;
  }
}
function parseToolCallArguments(json) {
  if (!json?.trim()) return { arguments: {} };
  try {
    const parsed = parseJsonWithRepair(json);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("Tool arguments must be a JSON object");
    }
    return { arguments: parsed };
  } catch (error) {
    return {
      arguments: {},
      argumentsError: `${error instanceof Error ? error.message : String(error)}

Received arguments:
${json}`
    };
  }
}
var import_partial_json, VALID_JSON_ESCAPES;
var init_json_parse = __esm({
  "../agent/vendor/ai/src/utils/json-parse.ts"() {
    import_partial_json = __toESM(require_dist(), 1);
    VALID_JSON_ESCAPES = /* @__PURE__ */ new Set(['"', "\\", "/", "b", "f", "n", "r", "t"]);
  }
});

// ../agent/vendor/ai/src/utils/streaming-json.ts
function isDelimiter(char) {
  return char === " " || char === "	" || char === "\n" || char === "\r" || char === "," || char === ":" || char === "{" || char === "}" || char === "[" || char === "]" || char === '"';
}
function isHexDigit(char) {
  return char >= "0" && char <= "9" || char >= "a" && char <= "f" || char >= "A" && char <= "F";
}
function scalarValue(token) {
  for (const [literal, value] of LITERALS) if (token === literal) return value;
  return NUMBER.test(token) ? Number(token) : void 0;
}
function pendingScalarValue(token) {
  for (const [literal, value] of LITERALS) if (literal.startsWith(token)) return value;
  if (NUMBER.test(token)) return Number(token);
  const mantissa = NUMBER_WITHOUT_EXPONENT_DIGITS.exec(token);
  return mantissa === null ? void 0 : Number(mantissa[1]);
}
function setSlot(container, slot, value) {
  if (slot.kind === "element") container[slot.index] = value;
  else if (slot.kind === "member") setMember(container, slot.key, value);
}
function setMember(members, key, value) {
  if (key === "__proto__") {
    Object.defineProperty(members, key, { value, writable: true, enumerable: true, configurable: true });
  } else {
    members[key] = value;
  }
}
var MAX_REPORTED_DEPTH, ROOT_SLOT, CREDIT_PER_APPEND, CREDIT_PER_CHARACTER, MAX_PENDING_SCALAR_LENGTH, NUMBER, NUMBER_WITHOUT_EXPONENT_DIGITS, LITERALS, QUOTE, BACKSLASH, StreamingJsonParser, ToolCallArgumentsStream, SIMPLE_ESCAPES;
var init_streaming_json = __esm({
  "../agent/vendor/ai/src/utils/streaming-json.ts"() {
    init_json_parse();
    MAX_REPORTED_DEPTH = 32;
    ROOT_SLOT = { kind: "root" };
    CREDIT_PER_APPEND = 256;
    CREDIT_PER_CHARACTER = 8;
    MAX_PENDING_SCALAR_LENGTH = 64;
    NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
    NUMBER_WITHOUT_EXPONENT_DIGITS = /^(-?(?:0|[1-9]\d*)(?:\.\d+)?)[eE][+-]?$/;
    LITERALS = [
      ["true", true],
      ["false", false],
      ["null", null]
    ];
    QUOTE = 34;
    BACKSLASH = 92;
    StreamingJsonParser = class {
      #root = void 0;
      #done = false;
      #stack = [];
      #string = void 0;
      #scalar = "";
      #scalarSlot = void 0;
      /** Sum of `size + 1` over the open path: what a fresh snapshot copies. */
      #pathCost = 0;
      #credit = 0;
      #dirty = false;
      #snapshot = void 0;
      /** Changes of the piece being read. */
      #changes = [];
      /**
       * Read the next piece of text; returns the changes it made, in order. Costs time linear in `text.length`.
       */
      append(text) {
        this.#credit += CREDIT_PER_APPEND + CREDIT_PER_CHARACTER * text.length;
        this.#changes = [];
        if (this.#string !== void 0) this.#string.change = void 0;
        let index = 0;
        while (index < text.length && !this.#done) {
          const open = this.#string;
          if (open !== void 0) index = this.#readString(open, text, index);
          else if (this.#scalar !== "") index = this.#readScalar(text, index);
          else this.#structural(text[index++]);
        }
        return this.#changes;
      }
      /**
       * The value of the text read so far: `undefined` before a value starts, otherwise a plain JSON value that never
       * changes afterwards. Returns the previous snapshot while the text read since did not change the value, or while a
       * fresh copy of the open path is not yet paid for (see the module comment).
       */
      snapshot() {
        if (!this.#dirty) return this.#snapshot;
        const pending = this.#pendingScalar();
        const cost = this.#pathCost + (pending === void 0 ? 0 : 1);
        if (cost > this.#credit) return this.#snapshot;
        this.#credit -= cost;
        this.#dirty = false;
        this.#snapshot = this.#copyOpenPath(pending);
        return this.#snapshot;
      }
      /** Read string characters from `start` until the string ends or the text does; returns the next index. */
      #readString(open, text, start) {
        let runStart = start;
        for (let index = start; index < text.length; index++) {
          const code = text.charCodeAt(index);
          if (open.escape !== "") {
            if (this.#continueEscape(open, text[index])) {
              runStart = index + 1;
              continue;
            }
            runStart = index;
          }
          if (code === QUOTE) {
            if (index > runStart) this.#appendString(open, text.slice(runStart, index));
            this.#endString(open);
            return index + 1;
          }
          if (code === BACKSLASH) {
            if (index > runStart) this.#appendString(open, text.slice(runStart, index));
            open.escape = "\\";
            runStart = index + 1;
          }
        }
        if (text.length > runStart) this.#appendString(open, text.slice(runStart));
        return text.length;
      }
      /** Read number or literal characters from `start` up to the next delimiter; returns the delimiter's index. */
      #readScalar(text, start) {
        let end = start;
        while (end < text.length && !isDelimiter(text[end])) end++;
        if (end > start) {
          this.#scalar += text.slice(start, end);
          if (this.#scalarSlot !== void 0) this.#dirty = true;
        }
        if (end < text.length) this.#endScalar();
        return end;
      }
      /** Handle one character outside strings. */
      #structural(char) {
        switch (char) {
          case " ":
          case "	":
          case "\n":
          case "\r":
            return;
          case '"':
            this.#startString();
            return;
          case "{":
          case "[":
            this.#openContainer(char === "{" ? {} : []);
            return;
          case "}":
          case "]":
            this.#closeContainer();
            return;
          case ":": {
            const frame = this.#stack.at(-1);
            if (frame !== void 0 && !Array.isArray(frame.container) && frame.phase === "colon")
              frame.phase = "value";
            return;
          }
          case ",": {
            const frame = this.#stack.at(-1);
            if (frame !== void 0) frame.phase = Array.isArray(frame.container) ? "value" : "key";
            return;
          }
          default:
            this.#scalar = char;
            this.#scalarSlot = this.#valueSlot();
            if (this.#scalarSlot !== void 0) this.#dirty = true;
        }
      }
      /** Where a value starting now goes, or `undefined` when this position takes no value. */
      #valueSlot() {
        const frame = this.#stack.at(-1);
        if (frame === void 0) return this.#root === void 0 ? ROOT_SLOT : void 0;
        if (Array.isArray(frame.container)) return { kind: "element", index: frame.container.length };
        if ((frame.phase === "value" || frame.phase === "colon") && frame.key !== void 0) {
          return { kind: "member", key: frame.key };
        }
        return void 0;
      }
      #startString() {
        const frame = this.#stack.at(-1);
        if (frame !== void 0 && !Array.isArray(frame.container) && (frame.phase === "key" || frame.phase === "comma")) {
          this.#string = { target: "key", slot: void 0, text: "", escape: "", path: void 0, change: void 0 };
          return;
        }
        const slot = this.#valueSlot();
        const path16 = this.#reportedPath(slot);
        this.#string = { target: "value", slot, text: "", escape: "", path: path16, change: void 0 };
        this.#place(slot, "");
        if (path16 !== void 0) this.#string.change = this.#report({ kind: "set", path: path16, value: "" });
      }
      /** The path of a value at `slot` in the innermost open container, when its changes are reported. */
      #reportedPath(slot) {
        if (slot === void 0) return void 0;
        if (slot.kind === "root") return [];
        const frame = this.#stack.at(-1);
        if (!frame.reportsInside) return void 0;
        return [...frame.path, slot.kind === "member" ? slot.key : slot.index];
      }
      #report(change) {
        this.#changes.push(change);
        return change;
      }
      /** Continue an escape with `char`; returns false when `char` is not part of it and must be read normally. */
      #continueEscape(open, char) {
        if (open.escape === "\\") {
          const decoded = SIMPLE_ESCAPES[char];
          if (decoded !== void 0) {
            open.escape = "";
            this.#appendString(open, decoded);
            return true;
          }
          if (char === "u") {
            open.escape = "\\u";
            return true;
          }
          open.escape = "";
          this.#appendString(open, "\\");
          return false;
        }
        if (isHexDigit(char)) {
          open.escape += char;
          if (open.escape.length < 6) return true;
          const decoded = String.fromCharCode(Number.parseInt(open.escape.slice(2), 16));
          open.escape = "";
          this.#appendString(open, decoded);
          return true;
        }
        const literal = open.escape;
        open.escape = "";
        this.#appendString(open, literal);
        return false;
      }
      #appendString(open, text) {
        open.text += text;
        if (open.target !== "value") return;
        this.#place(open.slot, open.text);
        if (open.path === void 0) return;
        const change = open.change;
        if (change !== void 0 && this.#changes.at(-1) === change) {
          if (change.kind === "set") change.value = change.value + text;
          else change.text += text;
          return;
        }
        open.change = this.#report({ kind: "append", path: open.path, text });
      }
      #endString(open) {
        this.#string = void 0;
        const frame = this.#stack.at(-1);
        if (open.target === "key") {
          if (frame === void 0) return;
          frame.key = open.text;
          frame.phase = "colon";
          return;
        }
        this.#valueEnded(frame);
      }
      #endScalar() {
        const token = this.#scalar;
        const slot = this.#scalarSlot;
        this.#scalar = "";
        this.#scalarSlot = void 0;
        const value = scalarValue(token);
        if (value !== void 0) {
          this.#place(slot, value);
          const path16 = this.#reportedPath(slot);
          if (path16 !== void 0) this.#report({ kind: "set", path: path16, value });
        }
        this.#valueEnded(this.#stack.at(-1));
      }
      /** The value of the unterminated scalar at the end of the text, if it shows. */
      #pendingScalar() {
        const slot = this.#scalarSlot;
        const token = this.#scalar;
        if (slot === void 0 || token === "" || token.length > MAX_PENDING_SCALAR_LENGTH) return void 0;
        const value = pendingScalarValue(token);
        return value === void 0 ? void 0 : { slot, value };
      }
      #openContainer(container) {
        const slot = this.#valueSlot();
        const path16 = this.#reportedPath(slot);
        this.#place(slot, container);
        this.#stack.push({
          container,
          slot,
          path: path16,
          reportsInside: path16 !== void 0 && path16.length < MAX_REPORTED_DEPTH,
          size: 0,
          key: void 0,
          phase: Array.isArray(container) ? "value" : "key"
        });
        this.#pathCost += 1;
        this.#dirty = true;
        if (path16 !== void 0) this.#report({ kind: "set", path: path16, value: Array.isArray(container) ? [] : {} });
      }
      #closeContainer() {
        const frame = this.#stack.pop();
        if (frame === void 0) return;
        this.#pathCost -= frame.size + 1;
        this.#dirty = true;
        if (frame.path !== void 0 && !frame.reportsInside) {
          this.#report({ kind: "set", path: frame.path, value: frame.container });
        }
        this.#valueEnded(this.#stack.at(-1));
      }
      /** A value in `frame`, or the root value when there is no frame, has ended. */
      #valueEnded(frame) {
        if (frame === void 0) {
          if (this.#root !== void 0) this.#done = true;
          return;
        }
        frame.phase = "comma";
      }
      /** Set the value at `slot` in the open path; nothing for a value in an invalid position. */
      #place(slot, value) {
        if (slot === void 0) return;
        this.#dirty = true;
        if (slot.kind === "root") {
          this.#root = value;
          return;
        }
        const frame = this.#stack.at(-1);
        if (slot.kind === "element") {
          const elements = frame.container;
          if (slot.index === elements.length) {
            frame.size++;
            this.#pathCost++;
          }
          elements[slot.index] = value;
          return;
        }
        const members = frame.container;
        if (!Object.hasOwn(members, slot.key)) {
          frame.size++;
          this.#pathCost++;
        }
        setMember(members, slot.key, value);
      }
      /** A fresh snapshot: copies of the open containers, innermost first, each holding the copy of its open child. */
      #copyOpenPath(pending) {
        if (this.#stack.length === 0) return pending?.slot.kind === "root" ? pending.value : this.#root;
        let child;
        let childSlot;
        for (let depth = this.#stack.length - 1; depth >= 0; depth--) {
          const frame = this.#stack[depth];
          const copy = Array.isArray(frame.container) ? frame.container.slice() : { ...frame.container };
          if (depth === this.#stack.length - 1 && pending !== void 0) setSlot(copy, pending.slot, pending.value);
          if (child !== void 0 && childSlot !== void 0) setSlot(copy, childSlot, child);
          child = copy;
          childSlot = frame.slot;
        }
        return childSlot?.kind === "root" ? child : this.#root;
      }
    };
    ToolCallArgumentsStream = class {
      #text = "";
      #parser = new StreamingJsonParser();
      #snapshot = void 0;
      #arguments = {};
      /** The raw argument text received so far. */
      get text() {
        return this.#text;
      }
      /** Append a piece of argument text; returns the partial arguments, a new object whenever they changed. */
      append(delta) {
        this.#text += delta;
        this.#parser.append(delta);
        return this.#partial();
      }
      /**
       * Take the provider's complete argument text. When it continues the text so far, returns the missing piece as
       * `delta`; otherwise starts over with `text`. Either way returns the partial arguments of `text`.
       */
      replace(text) {
        if (text.startsWith(this.#text)) {
          const delta = text.slice(this.#text.length);
          return { delta, arguments: delta === "" ? this.#partial() : this.append(delta) };
        }
        this.#text = "";
        this.#parser = new StreamingJsonParser();
        return { delta: void 0, arguments: this.append(text) };
      }
      /** The final arguments: one full parse of the complete text, which reports malformed arguments. */
      finish() {
        return parseToolCallArguments(this.#text);
      }
      #partial() {
        const snapshot = this.#parser.snapshot();
        if (snapshot === this.#snapshot) return this.#arguments;
        this.#snapshot = snapshot;
        this.#arguments = typeof snapshot === "object" && snapshot !== null && !Array.isArray(snapshot) ? snapshot : {};
        return this.#arguments;
      }
    };
    SIMPLE_ESCAPES = {
      '"': '"',
      "\\": "\\",
      "/": "/",
      b: "\b",
      f: "\f",
      n: "\n",
      r: "\r",
      t: "	"
    };
  }
});

// ../agent/vendor/ai/src/utils/error-body.ts
function normalizeProviderError(error) {
  if (!(error instanceof Error)) {
    return { message: safeJsonStringify(error), messageCarriesBody: false };
  }
  const sdkError = error;
  const status = extractStatus(sdkError);
  const body = extractBody(sdkError);
  const messageCarriesBody = body === void 0 || error.message.includes(body);
  const message = status === void 0 && body === void 0 ? withCauseDetail2(error) : error.message;
  return {
    status,
    body,
    message,
    messageCarriesBody
  };
}
function withCauseDetail2(error) {
  let deepest;
  let current = error.cause;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current instanceof Error; depth++) {
    deepest = current;
    current = current.cause;
  }
  if (!deepest) return error.message;
  let detail = (deepest.message || deepest.name).trim();
  const code = deepest.code;
  if ((typeof code === "string" || typeof code === "number") && !detail.includes(String(code))) {
    detail = detail ? `${detail} (${code})` : String(code);
  }
  if (!detail || error.message.includes(detail)) return error.message;
  return error.message ? `${error.message}: ${detail}` : detail;
}
function extractStatus(error) {
  if (typeof error.statusCode === "number") return error.statusCode;
  if (typeof error.status === "number") return error.status;
  if (typeof error.$metadata?.httpStatusCode === "number") return error.$metadata.httpStatusCode;
  if (typeof error.$response?.statusCode === "number") return error.$response.statusCode;
  return void 0;
}
function extractBody(error) {
  const bodyText = pickBodyText(error);
  if (bodyText === void 0) return void 0;
  const trimmed = bodyText.trim();
  if (trimmed.length === 0) return void 0;
  return truncateErrorText(trimmed, MAX_PROVIDER_ERROR_BODY_CHARS);
}
function pickBodyText(error) {
  if (typeof error.body === "string") return error.body;
  if (isPlainNonEmptyObject(error.error)) return safeJsonStringify(error.error);
  const responseBody = error.$response?.body;
  if (typeof responseBody === "string") return responseBody;
  if (isReadableStreamLike(responseBody)) return void 0;
  if (isPlainNonEmptyObject(responseBody)) return safeJsonStringify(responseBody);
  return void 0;
}
function isReadableStreamLike(value) {
  return typeof value === "object" && value !== null && "pipe" in value && typeof value.pipe === "function";
}
function isPlainNonEmptyObject(value) {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  return Object.keys(value).length > 0;
}
function formatProviderError(norm, prefix) {
  if (norm.messageCarriesBody || norm.status === void 0 || norm.body === void 0) {
    return prefix !== void 0 && norm.status !== void 0 ? `${prefix} (${norm.status}): ${norm.message}` : norm.message;
  }
  return prefix !== void 0 ? `${prefix} (${norm.status}): ${norm.body}` : `${norm.status}: ${norm.body}`;
}
function truncateErrorText(text, maxChars) {
  if (text.length <= maxChars) return text;
  return `${ownedSlice(text, 0, maxChars)}... [truncated ${text.length - maxChars} chars]`;
}
function safeJsonStringify(value) {
  try {
    const serialized = JSON.stringify(value);
    return serialized === void 0 ? String(value) : serialized;
  } catch {
    return String(value);
  }
}
var MAX_PROVIDER_ERROR_BODY_CHARS, MAX_CAUSE_DEPTH;
var init_error_body = __esm({
  "../agent/vendor/ai/src/utils/error-body.ts"() {
    init_text();
    MAX_PROVIDER_ERROR_BODY_CHARS = 4e3;
    MAX_CAUSE_DEPTH = 5;
  }
});

// ../agent/vendor/ai/src/utils/hash.ts
function shortHash(str) {
  let h1 = 3735928559;
  let h2 = 1103547991;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ h1 >>> 16, 2246822507) ^ Math.imul(h2 ^ h2 >>> 13, 3266489909);
  h2 = Math.imul(h2 ^ h2 >>> 16, 2246822507) ^ Math.imul(h1 ^ h1 >>> 13, 3266489909);
  return (h2 >>> 0).toString(36) + (h1 >>> 0).toString(36);
}
var init_hash = __esm({
  "../agent/vendor/ai/src/utils/hash.ts"() {
  }
});

// ../agent/vendor/ai/src/utils/headers.ts
function headersToRecord(headers) {
  const result = {};
  for (const [key, value] of headers.entries()) {
    result[key] = value;
  }
  return result;
}
var init_headers = __esm({
  "../agent/vendor/ai/src/utils/headers.ts"() {
  }
});

// ../agent/vendor/ai/src/utils/openrouter-cost.ts
function isValidCost(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}
function isOpenRouterModel(model2) {
  return model2.provider === "openrouter" || model2.baseUrl.includes("openrouter.ai");
}
function applyOpenRouterReportedCost(usage, reported) {
  if (!isValidCost(reported.cost)) return;
  if (reported.is_byok === false) {
    usage.cost.total = reported.cost;
    usage.cost.totalFromProvider = true;
    return;
  }
  if (reported.is_byok === true) {
    const details = reported.cost_details;
    if (!details) return;
    let upstreamCost = details.upstream_inference_cost;
    if (upstreamCost === null) {
      if (!isValidCost(details.upstream_inference_prompt_cost) || !isValidCost(details.upstream_inference_completions_cost)) {
        return;
      }
      upstreamCost = details.upstream_inference_prompt_cost + details.upstream_inference_completions_cost;
    }
    if (!isValidCost(upstreamCost)) return;
    usage.cost.total = reported.cost + upstreamCost;
    usage.cost.totalFromProvider = true;
  }
}
var init_openrouter_cost = __esm({
  "../agent/vendor/ai/src/utils/openrouter-cost.ts"() {
  }
});

// ../agent/vendor/ai/src/utils/provider-retry.ts
function isProviderError(error) {
  if (!(error instanceof Error) || !("status" in error) || !("headers" in error)) return false;
  return (error.status === void 0 || typeof error.status === "number") && (error.headers === void 0 || error.headers instanceof Headers);
}
function isRetryableProviderError(error) {
  const shouldRetry = error.headers?.get("x-should-retry");
  if (shouldRetry === "true") return true;
  if (shouldRetry === "false") return false;
  if (error.status === void 0) return true;
  return error.status === 408 || error.status === 409 || error.status === 429 || typeof error.status === "number" && error.status >= 500;
}
function validateServerRetryDelayMs(delayMs, maxRetryDelayMs, providerErrorMessage) {
  const maxDelayMs = maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS;
  if (maxDelayMs > 0 && delayMs > maxDelayMs) {
    throw new Error(
      `Server requested ${Math.ceil(delayMs / 1e3)}s retry delay (max: ${Math.ceil(maxDelayMs / 1e3)}s). ${providerErrorMessage}`
    );
  }
  return delayMs;
}
function getRetryDelayMs(error, retryIndex, maxRetryDelayMs) {
  const retryAfterMs = error.headers?.get("retry-after-ms");
  if (retryAfterMs) {
    const value = Number.parseFloat(retryAfterMs);
    if (Number.isFinite(value)) return validateServerRetryDelayMs(value, maxRetryDelayMs, error.message);
  }
  const retryAfter = error.headers?.get("retry-after");
  if (retryAfter) {
    const seconds = Number.parseFloat(retryAfter);
    const delayMs = Number.isNaN(seconds) ? Date.parse(retryAfter) - Date.now() : seconds * 1e3;
    if (Number.isFinite(delayMs)) return validateServerRetryDelayMs(delayMs, maxRetryDelayMs, error.message);
  }
  const exponentialDelay = Math.min(0.5 * 2 ** retryIndex, 8) * 1e3;
  return exponentialDelay * (1 - Math.random() * 0.25);
}
function createAbortError() {
  const error = new Error("Request aborted");
  error.name = "AbortError";
  return error;
}
function abortableSleep(ms, signal) {
  return new Promise((resolve8, reject) => {
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }
    const onAbort = () => {
      clearTimeout(timeout);
      reject(createAbortError());
    };
    const timeout = setTimeout(
      () => {
        signal?.removeEventListener("abort", onAbort);
        resolve8();
      },
      Math.max(0, ms)
    );
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
async function retryProviderRequest(request2, options = {}) {
  const maxRetries = options.maxRetries ?? 0;
  let retriesRemaining = maxRetries;
  for (; ; ) {
    try {
      return await request2();
    } catch (error) {
      if (options.signal?.aborted) throw createAbortError();
      if (retriesRemaining <= 0 || !isProviderError(error) || !isRetryableProviderError(error)) throw error;
      if (error.status !== void 0 && options.noRetryStatuses?.includes(error.status)) throw error;
      const retryIndex = maxRetries - retriesRemaining;
      retriesRemaining--;
      await abortableSleep(getRetryDelayMs(error, retryIndex, options.maxRetryDelayMs), options.signal);
    }
  }
}
var DEFAULT_MAX_RETRY_DELAY_MS;
var init_provider_retry = __esm({
  "../agent/vendor/ai/src/utils/provider-retry.ts"() {
    DEFAULT_MAX_RETRY_DELAY_MS = 6e4;
  }
});

// ../agent/vendor/ai/src/utils/sanitize-unicode.ts
function sanitizeSurrogates(text) {
  return text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "");
}
var init_sanitize_unicode = __esm({
  "../agent/vendor/ai/src/utils/sanitize-unicode.ts"() {
  }
});

// ../agent/vendor/ai/src/api/constrained-sampling.ts
function isJsonSchemaObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isStructuredSchema(schema) {
  if (!isJsonSchemaObject(schema)) return false;
  const types = typeof schema.type === "string" ? [schema.type] : Array.isArray(schema.type) ? schema.type : [];
  return types.includes("object") || types.includes("array") || schema.properties !== void 0 || schema.items !== void 0;
}
function schemaAllowsNull(schema) {
  if (!isJsonSchemaObject(schema)) return false;
  if (schema.type === "null" || Array.isArray(schema.type) && schema.type.includes("null")) return true;
  if (schema.const === null || Array.isArray(schema.enum) && schema.enum.includes(null)) return true;
  return Array.isArray(schema.anyOf) && schema.anyOf.some((variant) => schemaAllowsNull(variant));
}
function makeJsonSchemaNodeStrict(schema, isUnsupportedKeyword) {
  if (!isJsonSchemaObject(schema)) {
    throw new UnsupportedStrictJsonSchemaError("boolean schemas are unsupported");
  }
  for (const key of UNSUPPORTED_STRICT_SCHEMA_KEYS) {
    if (schema[key] !== void 0) {
      throw new UnsupportedStrictJsonSchemaError(`${key} schemas are unsupported`);
    }
  }
  if (isUnsupportedKeyword) {
    for (const [key, value] of Object.entries(schema)) {
      if (isUnsupportedKeyword(key, value)) {
        throw new UnsupportedStrictJsonSchemaError(`${key}: ${JSON.stringify(value)} is unsupported`);
      }
    }
  }
  if (schema.type === void 0 && schema.anyOf === void 0 && schema.enum === void 0) {
    throw new UnsupportedStrictJsonSchemaError("schemas without a type are unsupported");
  }
  if (schema.anyOf !== void 0) {
    if (!Array.isArray(schema.anyOf) || schema.anyOf.length === 0) {
      throw new UnsupportedStrictJsonSchemaError("anyOf must contain at least one schema");
    }
    for (const variant of schema.anyOf) {
      if (isStructuredSchema(variant)) {
        throw new UnsupportedStrictJsonSchemaError("object and array unions are unsupported");
      }
      makeJsonSchemaNodeStrict(variant, isUnsupportedKeyword);
    }
  }
  if (schema.items !== void 0) {
    if (Array.isArray(schema.items)) {
      throw new UnsupportedStrictJsonSchemaError("tuple schemas are unsupported");
    }
    makeJsonSchemaNodeStrict(schema.items, isUnsupportedKeyword);
  }
  const isObjectSchema = schema.type === "object";
  if (schema.properties !== void 0 && !isObjectSchema) {
    throw new UnsupportedStrictJsonSchemaError("properties require type object");
  }
  if (!isObjectSchema) return;
  if (schema.additionalProperties !== void 0 && schema.additionalProperties !== false) {
    throw new UnsupportedStrictJsonSchemaError("schema-valued or true additionalProperties is unsupported");
  }
  if (schema.properties !== void 0 && !isJsonSchemaObject(schema.properties)) {
    throw new UnsupportedStrictJsonSchemaError("object properties must be a schema map");
  }
  if (schema.required !== void 0 && (!Array.isArray(schema.required) || schema.required.some((key) => typeof key !== "string"))) {
    throw new UnsupportedStrictJsonSchemaError("object required must be a string array");
  }
  const properties = schema.properties ?? {};
  const propertyNames = Object.keys(properties);
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  if ([...required].some((key) => !propertyNames.includes(key))) {
    throw new UnsupportedStrictJsonSchemaError("required contains an unknown property");
  }
  for (const [key, property] of Object.entries(properties)) {
    makeJsonSchemaNodeStrict(property, isUnsupportedKeyword);
    if (!required.has(key) && !schemaAllowsNull(property)) {
      properties[key] = { anyOf: [property, { type: "null" }] };
    }
  }
  schema.required = propertyNames;
  schema.additionalProperties = false;
}
function makeStrictJsonSchema(schema, isUnsupportedKeyword) {
  const cloned = structuredClone(schema);
  if (!isJsonSchemaObject(cloned)) {
    throw new UnsupportedStrictJsonSchemaError("root schema must have type object");
  }
  makeJsonSchemaNodeStrict(cloned, isUnsupportedKeyword);
  if (cloned.type !== "object") {
    throw new UnsupportedStrictJsonSchemaError("root schema must have type object");
  }
  return cloned;
}
function getJsonSchemaToolParameters(tool, strict) {
  return strict === true ? makeStrictJsonSchema(tool.parameters) : tool.parameters;
}
function getGrammarToolInput(toolName, arguments_, inputProperty) {
  const input = arguments_[inputProperty];
  if (typeof input !== "string") {
    throw new Error(`Grammar tool call "${toolName}" requires argument "${inputProperty}" to be a string.`);
  }
  return input;
}
function appendGrammarToolInputJsonDelta(buffer, inputProperty, inputDelta) {
  if (buffer.closed) {
    throw new Error(`grammar tool input for property "${inputProperty}" changed after it was closed`);
  }
  if (inputDelta.length === 0) return void 0;
  buffer.input += inputDelta;
  return grammarToolInputJsonStart(buffer, inputProperty) + JSON.stringify(inputDelta).slice(1, -1);
}
function closeGrammarToolInputJson(buffer, inputProperty, finalInput) {
  if (buffer.closed) {
    if (finalInput === void 0 || finalInput === buffer.input) return void 0;
    throw new Error(`grammar tool input for property "${inputProperty}" changed after it was closed`);
  }
  if (finalInput !== void 0 && !finalInput.startsWith(buffer.input)) {
    throw new Error(`grammar tool input for property "${inputProperty}" changed non-monotonically`);
  }
  const rest = finalInput === void 0 ? "" : finalInput.slice(buffer.input.length);
  if (finalInput !== void 0) buffer.input = finalInput;
  buffer.closed = true;
  return `${grammarToolInputJsonStart(buffer, inputProperty)}${JSON.stringify(rest).slice(1, -1)}"}`;
}
function grammarToolInputJsonStart(buffer, inputProperty) {
  if (buffer.started) return "";
  buffer.started = true;
  return `{${JSON.stringify(inputProperty)}:"`;
}
function inferGrammarInputProperty(tool) {
  const schema = tool.parameters;
  if (schema.type !== "object") {
    throw new Error("grammar constrained sampling requires an object parameter schema");
  }
  if (!Array.isArray(schema.required) || schema.required.length !== 1 || typeof schema.required[0] !== "string") {
    throw new Error("grammar constrained sampling requires exactly one required string property");
  }
  const inputProperty = schema.required[0];
  if (!schema.properties?.[inputProperty]) {
    throw new Error(`grammar constrained sampling requires a properties entry for ${inputProperty}`);
  }
  if (schema.properties[inputProperty]?.type !== "string") {
    throw new Error(`grammar constrained sampling property ${inputProperty} must have type string`);
  }
  return inputProperty;
}
function resolveJsonSchemaStrictSampling(tool, supportsStrictMode, isUnsupportedKeyword) {
  const config = tool.constrainedSampling;
  if (!config || config.type !== "json_schema") return void 0;
  if (supportsStrictMode) {
    try {
      makeStrictJsonSchema(tool.parameters, isUnsupportedKeyword);
      return true;
    } catch (error) {
      if (!(error instanceof UnsupportedStrictJsonSchemaError)) throw error;
      if (config.strict !== "require") return void 0;
      throw new Error(`Tool "${tool.name}" requires JSON-schema constrained sampling, but ${error.message}.`);
    }
  }
  if (config.strict === "require") {
    throw new Error(
      `Tool "${tool.name}" requires JSON-schema constrained sampling, but strict tools are unsupported.`
    );
  }
  return void 0;
}
function resolveGrammarConstrainedSampling(tool, supportsOpenAIGrammarTools) {
  const config = tool.constrainedSampling;
  if (!config || config.type !== "grammar") {
    return void 0;
  }
  if (!supportsOpenAIGrammarTools) {
    return void 0;
  }
  const larkDefinition = config.variants.openai_lark;
  const regexDefinition = config.variants.openai_regex;
  const hasLarkDefinition = typeof larkDefinition === "string" && larkDefinition.trim().length > 0;
  const hasRegexDefinition = typeof regexDefinition === "string" && regexDefinition.trim().length > 0;
  if (!hasLarkDefinition && !hasRegexDefinition) {
    throw new Error(
      `Tool "${tool.name}" cannot use grammar constrained sampling: no supported grammar variant was provided.`
    );
  }
  try {
    return {
      format: hasLarkDefinition ? "lark" : "regex",
      definition: hasLarkDefinition ? larkDefinition : regexDefinition,
      inputProperty: inferGrammarInputProperty(tool)
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Tool "${tool.name}" cannot use grammar constrained sampling: ${message}.`);
  }
}
function createGrammarToolInputProperties(tools, supportsOpenAIGrammarTools) {
  const properties = /* @__PURE__ */ new Map();
  for (const tool of tools ?? []) {
    const grammar = resolveGrammarConstrainedSampling(tool, supportsOpenAIGrammarTools);
    if (grammar) {
      properties.set(tool.name, grammar.inputProperty);
    }
  }
  return properties;
}
var UnsupportedStrictJsonSchemaError, UNSUPPORTED_STRICT_SCHEMA_KEYS;
var init_constrained_sampling = __esm({
  "../agent/vendor/ai/src/api/constrained-sampling.ts"() {
    UnsupportedStrictJsonSchemaError = class extends Error {
    };
    UNSUPPORTED_STRICT_SCHEMA_KEYS = [
      "$ref",
      "$defs",
      "definitions",
      "allOf",
      "oneOf",
      "patternProperties",
      "dependentSchemas",
      "dependencies",
      "unevaluatedProperties",
      "propertyNames",
      "contains",
      "prefixItems",
      "not",
      "if",
      "then",
      "else"
    ];
  }
});

// ../agent/vendor/ai/src/api/github-copilot-headers.ts
function inferCopilotInitiator(messages) {
  const last = messages[messages.length - 1];
  return last && last.role !== "user" ? "agent" : "user";
}
function hasCopilotVisionInput(messages) {
  return messages.some((msg) => {
    if (msg.role === "user" && Array.isArray(msg.content)) {
      return msg.content.some((c) => c.type === "image");
    }
    if (msg.role === "toolResult" && Array.isArray(msg.content)) {
      return msg.content.some((c) => c.type === "image");
    }
    return false;
  });
}
function buildCopilotDynamicHeaders(params) {
  const headers = {
    "X-Initiator": inferCopilotInitiator(params.messages),
    "Openai-Intent": "conversation-edits"
  };
  if (params.hasImages) {
    headers["Copilot-Vision-Request"] = "true";
  }
  return headers;
}
var init_github_copilot_headers = __esm({
  "../agent/vendor/ai/src/api/github-copilot-headers.ts"() {
  }
});

// ../agent/vendor/ai/src/api/openai-prompt-cache.ts
function clampOpenAIPromptCacheKey(key) {
  if (key === void 0) return void 0;
  const chars = Array.from(key);
  if (chars.length <= OPENAI_PROMPT_CACHE_KEY_MAX_LENGTH) return key;
  return chars.slice(0, OPENAI_PROMPT_CACHE_KEY_MAX_LENGTH).join("");
}
var OPENAI_PROMPT_CACHE_KEY_MAX_LENGTH;
var init_openai_prompt_cache = __esm({
  "../agent/vendor/ai/src/api/openai-prompt-cache.ts"() {
    OPENAI_PROMPT_CACHE_KEY_MAX_LENGTH = 64;
  }
});

// ../agent/vendor/ai/src/utils/estimate.ts
function calculateContextTokens(usage) {
  return usage.totalTokens || usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
}
function safeJsonStringify2(value) {
  try {
    return JSON.stringify(value) ?? "undefined";
  } catch {
    return "[unserializable]";
  }
}
function estimateTextAndImageContentChars(content) {
  if (typeof content === "string") return content.length;
  let chars = 0;
  for (const block of content) chars += block.type === "text" ? block.text.length : ESTIMATED_IMAGE_CHARS;
  return chars;
}
function estimateTextTokens(text) {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}
function estimateTextAndImageContentTokens(content) {
  return Math.ceil(estimateTextAndImageContentChars(content) / CHARS_PER_TOKEN);
}
function estimateMessageTokens(message) {
  let chars = 0;
  if (message.role === "system") {
    return estimateTextTokens(getSystemMessageText(message)) + estimateToolsTokens(message.toolsAdded) + estimateToolsTokens(message.toolsRemoved);
  }
  if (message.role === "user") return estimateTextAndImageContentTokens(message.content);
  if (message.role === "toolResult") return estimateTextAndImageContentTokens(message.content);
  for (const block of message.content) {
    if (block.type === "text") {
      chars += block.text.length;
    } else if (block.type === "thinking") {
      chars += block.thinking.length;
    } else {
      chars += block.name.length + safeJsonStringify2(block.arguments).length;
    }
  }
  return Math.ceil(chars / CHARS_PER_TOKEN);
}
function getLastAssistantUsageInfo(messages) {
  let latestPrefixTimestamp = Number.NEGATIVE_INFINITY;
  let usageInfo;
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (message.role === "assistant") {
      const assistant = message;
      const usageAppliesToPrefix = assistant.timestamp >= latestPrefixTimestamp;
      if (usageAppliesToPrefix && assistant.stopReason !== "aborted" && assistant.stopReason !== "error" && calculateContextTokens(assistant.usage) > 0) {
        usageInfo = { usage: assistant.usage, index: i };
      }
    }
    latestPrefixTimestamp = Math.max(latestPrefixTimestamp, message.timestamp);
  }
  return usageInfo;
}
function estimateContextTokens(context) {
  const messages = "messages" in context ? context.messages : context;
  const usageInfo = getLastAssistantUsageInfo(messages);
  if (usageInfo) {
    const usageTokens = calculateContextTokens(usageInfo.usage);
    let trailingTokens = 0;
    for (let i = usageInfo.index + 1; i < messages.length; i++) {
      trailingTokens += estimateMessageTokens(messages[i]);
    }
    return { tokens: usageTokens + trailingTokens, usageTokens, trailingTokens, lastUsageIndex: usageInfo.index };
  }
  let tokens = 0;
  for (const message of messages) tokens += estimateMessageTokens(message);
  return { tokens, usageTokens: 0, trailingTokens: tokens, lastUsageIndex: null };
}
function estimateToolsTokens(tools) {
  if (!tools || tools.length === 0) return 0;
  return estimateTextTokens(safeJsonStringify2(tools));
}
var CHARS_PER_TOKEN, ESTIMATED_IMAGE_CHARS;
var init_estimate = __esm({
  "../agent/vendor/ai/src/utils/estimate.ts"() {
    init_text();
    CHARS_PER_TOKEN = 3.5;
    ESTIMATED_IMAGE_CHARS = 4800;
  }
});

// ../agent/vendor/ai/src/api/simple-options.ts
function clampMaxTokensToContext(model2, context, maxTokens) {
  if (model2.contextWindow <= 0) return Math.max(MIN_MAX_TOKENS, maxTokens);
  const input = estimateContextTokens(context).tokens;
  const margin = Math.max(CONTEXT_SAFETY_TOKENS, Math.ceil(input * CONTEXT_SAFETY_RATIO));
  let room = model2.contextWindow - input - margin;
  if (room < MIN_OUTPUT_WITH_RATIO_MARGIN) {
    room = Math.min(MIN_OUTPUT_WITH_RATIO_MARGIN, model2.contextWindow - input - CONTEXT_SAFETY_TOKENS);
  }
  return Math.min(maxTokens, Math.max(MIN_MAX_TOKENS, room));
}
function resolveSamplingParams(model2, thinkingLevel, requestParams) {
  const effectiveThinkingLevel = clampThinkingLevel(model2, thinkingLevel);
  const thinkingLevelParams = model2.samplingParamsByThinkingLevel?.[effectiveThinkingLevel];
  return model2.samplingParams || thinkingLevelParams || requestParams ? { ...model2.samplingParams, ...thinkingLevelParams, ...requestParams } : void 0;
}
function buildBaseOptions(model2, context, options, apiKey) {
  const samplingParams = resolveSamplingParams(model2, options?.reasoning ?? "off", options?.samplingParams);
  return {
    temperature: options?.temperature,
    samplingParams,
    maxTokens: clampMaxTokensToContext(model2, context, options?.maxTokens ?? model2.maxTokens),
    signal: options?.signal,
    telemetry: options?.telemetry,
    apiKey: apiKey || options?.apiKey,
    fetch: options?.fetch,
    transport: options?.transport,
    cacheRetention: options?.cacheRetention,
    sessionId: options?.sessionId,
    disableContinuation: options?.disableContinuation,
    headers: options?.headers,
    identity: options?.identity,
    onPayload: options?.onPayload,
    onResponse: options?.onResponse,
    onProviderStreamEvent: options?.onProviderStreamEvent,
    timeoutMs: options?.timeoutMs,
    websocketConnectTimeoutMs: options?.websocketConnectTimeoutMs,
    maxRetries: options?.maxRetries,
    maxRetryDelayMs: options?.maxRetryDelayMs,
    metadata: options?.metadata,
    env: options?.env
  };
}
function clampReasoning(effort) {
  return effort === "xhigh" || effort === "max" ? "high" : effort;
}
function thinkingBudgetForLevel(reasoningLevel, customBudgets) {
  const budgets = { ...DEFAULT_THINKING_BUDGETS, ...customBudgets };
  const level = clampReasoning(reasoningLevel);
  return budgets[level];
}
function clampThinkingBudgetToAnswerRoom(thinkingBudget, ceiling) {
  return Math.min(thinkingBudget, Math.max(0, ceiling - MIN_ANSWER_TOKENS));
}
var CONTEXT_SAFETY_TOKENS, CONTEXT_SAFETY_RATIO, MIN_OUTPUT_WITH_RATIO_MARGIN, MIN_MAX_TOKENS, MIN_ANSWER_TOKENS, DEFAULT_THINKING_BUDGETS;
var init_simple_options = __esm({
  "../agent/vendor/ai/src/api/simple-options.ts"() {
    init_models();
    init_estimate();
    CONTEXT_SAFETY_TOKENS = 4096;
    CONTEXT_SAFETY_RATIO = 0.15;
    MIN_OUTPUT_WITH_RATIO_MARGIN = 32768;
    MIN_MAX_TOKENS = 1;
    MIN_ANSWER_TOKENS = 1024;
    DEFAULT_THINKING_BUDGETS = {
      minimal: 1024,
      low: 2048,
      medium: 8192,
      high: 16384
    };
  }
});

// ../agent/vendor/ai/src/api/transform-messages.ts
function replaceImagesWithPlaceholder(content, placeholder) {
  const result = [];
  let previousWasPlaceholder = false;
  for (const block of content) {
    if (block.type === "image") {
      if (!previousWasPlaceholder) {
        result.push({ type: "text", text: placeholder });
      }
      previousWasPlaceholder = true;
      continue;
    }
    result.push(block);
    previousWasPlaceholder = block.text === placeholder;
  }
  return result;
}
function downgradeUnsupportedImages(messages, model2) {
  if (model2.input.includes("image")) {
    return messages;
  }
  return messages.map((msg) => {
    if (msg.role === "user" && Array.isArray(msg.content)) {
      return {
        ...msg,
        content: replaceImagesWithPlaceholder(msg.content, NON_VISION_USER_IMAGE_PLACEHOLDER)
      };
    }
    if (msg.role === "toolResult") {
      return {
        ...msg,
        content: replaceImagesWithPlaceholder(msg.content, NON_VISION_TOOL_IMAGE_PLACEHOLDER)
      };
    }
    return msg;
  });
}
function transformMessages(messages, model2, normalizeToolCallId) {
  const toolCallIdMap = /* @__PURE__ */ new Map();
  const normalizedMessages = messages.map((msg) => msg.content == null ? { ...msg, content: [] } : msg);
  const imageAwareMessages = downgradeUnsupportedImages(normalizedMessages, model2);
  const transformed = imageAwareMessages.map((msg) => {
    if (msg.role === "system" || msg.role === "user") {
      return msg;
    }
    if (msg.role === "toolResult") {
      const normalizedId = toolCallIdMap.get(msg.toolCallId);
      if (normalizedId && normalizedId !== msg.toolCallId) {
        return { ...msg, toolCallId: normalizedId };
      }
      return msg;
    }
    if (msg.role === "assistant") {
      const assistantMsg = msg;
      const isSameModel = assistantMsg.provider === model2.provider && assistantMsg.api === model2.api && assistantMsg.model === model2.id;
      const transformedContent = assistantMsg.content.flatMap((block) => {
        if (block.type === "thinking") {
          if (!isSameModel) return [];
          if (block.redacted || block.thinkingSignature) return block;
          if (!block.thinking || block.thinking.trim() === "") return [];
          return block;
        }
        if (block.type === "text") {
          if (isSameModel) return block;
          return {
            type: "text",
            text: block.text
          };
        }
        if (block.type === "toolCall") {
          const toolCall = block;
          let normalizedToolCall = toolCall;
          if (!isSameModel && toolCall.thoughtSignature) {
            normalizedToolCall = { ...toolCall };
            delete normalizedToolCall.thoughtSignature;
          }
          if (!isSameModel && normalizeToolCallId) {
            const normalizedId = normalizeToolCallId(toolCall.id, model2, assistantMsg);
            if (normalizedId !== toolCall.id) {
              toolCallIdMap.set(toolCall.id, normalizedId);
              normalizedToolCall = { ...normalizedToolCall, id: normalizedId };
            }
          }
          return normalizedToolCall;
        }
        return block;
      });
      return {
        ...assistantMsg,
        content: transformedContent
      };
    }
    return msg;
  });
  const result = [];
  let pendingToolCalls = [];
  let existingToolResultIds = /* @__PURE__ */ new Set();
  const heldSystemMessages = [];
  const closePendingToolCalls = () => {
    if (pendingToolCalls.length > 0) {
      for (const tc of pendingToolCalls) {
        if (!existingToolResultIds.has(tc.id)) {
          result.push({
            role: "toolResult",
            toolCallId: tc.id,
            toolName: tc.name,
            content: [{ type: "text", text: "No result provided" }],
            isError: true,
            timestamp: Date.now()
          });
        }
      }
      pendingToolCalls = [];
      existingToolResultIds = /* @__PURE__ */ new Set();
    }
    result.push(...heldSystemMessages);
    heldSystemMessages.length = 0;
  };
  for (let i = 0; i < transformed.length; i++) {
    const msg = transformed[i];
    if (msg.role === "assistant") {
      closePendingToolCalls();
      const assistantMsg = msg;
      if (assistantMsg.stopReason === "error" || assistantMsg.stopReason === "aborted") {
        continue;
      }
      const toolCalls = assistantMsg.content.filter((b) => b.type === "toolCall");
      if (toolCalls.length > 0) {
        pendingToolCalls = toolCalls;
        existingToolResultIds = /* @__PURE__ */ new Set();
      }
      result.push(msg);
    } else if (msg.role === "toolResult") {
      existingToolResultIds.add(msg.toolCallId);
      result.push(msg);
    } else if (msg.role === "system") {
      if (pendingToolCalls.length > 0) {
        heldSystemMessages.push(msg);
      } else {
        result.push(msg);
      }
    } else if (msg.role === "user") {
      closePendingToolCalls();
      result.push(msg);
    } else {
      result.push(msg);
    }
  }
  closePendingToolCalls();
  return result;
}
var NON_VISION_USER_IMAGE_PLACEHOLDER, NON_VISION_TOOL_IMAGE_PLACEHOLDER;
var init_transform_messages = __esm({
  "../agent/vendor/ai/src/api/transform-messages.ts"() {
    NON_VISION_USER_IMAGE_PLACEHOLDER = "(image omitted: model does not support images)";
    NON_VISION_TOOL_IMAGE_PLACEHOLDER = "(tool image omitted: model does not support images)";
  }
});

// ../agent/vendor/ai/src/api/openai-completions.ts
var openai_completions_exports = {};
__export(openai_completions_exports, {
  convertMessages: () => convertMessages,
  stream: () => stream,
  streamSimple: () => streamSimple
});
import OpenAI from "openai";
function hasHeader(headers, name) {
  if (!headers) return false;
  const expected = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === expected && value !== null && value.trim().length > 0) return true;
  }
  return false;
}
function getClientApiKey(provider2, apiKey, headers) {
  if (apiKey) return apiKey;
  if (hasHeader(headers, "authorization") || hasHeader(headers, "cf-aig-authorization")) return "unused";
  throw new Error(`No API key for provider: ${provider2}`);
}
function hasToolHistory(messages) {
  for (const msg of messages) {
    if (msg.role === "toolResult") {
      return true;
    }
    if (msg.role === "assistant") {
      if (msg.content.some((block) => block.type === "toolCall")) {
        return true;
      }
    }
  }
  return false;
}
function isTextContentBlock(block) {
  return block.type === "text";
}
function isThinkingContentBlock(block) {
  return block.type === "thinking";
}
function isToolCallBlock(block) {
  return block.type === "toolCall";
}
function isImageContentBlock(block) {
  return block.type === "image";
}
function isReasoningDetailObject(detail) {
  return typeof detail === "object" && detail !== null && !Array.isArray(detail);
}
function hasValidCommonReasoningDetailFields(candidate) {
  return (candidate.id === void 0 || candidate.id === null || typeof candidate.id === "string") && (candidate.format === void 0 || typeof candidate.format === "string") && (candidate.index === void 0 || typeof candidate.index === "number");
}
function isOpenAIReasoningDetail(detail) {
  if (!isReasoningDetailObject(detail) || !hasValidCommonReasoningDetailFields(detail)) {
    return false;
  }
  switch (detail.type) {
    case "reasoning.summary":
      return typeof detail.summary === "string";
    case "reasoning.encrypted":
      return typeof detail.data === "string";
    case "reasoning.text":
      return typeof detail.text === "string" && (detail.signature === void 0 || detail.signature === null || typeof detail.signature === "string");
    default:
      return false;
  }
}
function parseOpenAIReasoningDetails(signature) {
  if (!signature) return void 0;
  try {
    const parsed = JSON.parse(signature);
    return Array.isArray(parsed) && parsed.length > 0 && parsed.every(isOpenAIReasoningDetail) ? parsed : void 0;
  } catch {
    return void 0;
  }
}
function parseLegacyEncryptedReasoningDetail(signature) {
  if (!signature) return void 0;
  try {
    const parsed = JSON.parse(signature);
    return isOpenAIReasoningDetail(parsed) && parsed.type === "reasoning.encrypted" && typeof parsed.id === "string" && parsed.id.length > 0 && parsed.data.length > 0 ? parsed : void 0;
  } catch {
    return void 0;
  }
}
function fillMissingCommonReasoningDetailFields(target, source) {
  target.id ??= source.id;
  target.format ||= source.format;
  target.index ??= source.index;
}
function appendOpenAIReasoningDetail(details, detail) {
  const lastDetail = details[details.length - 1];
  if (detail.type === "reasoning.text" && lastDetail?.type === "reasoning.text") {
    lastDetail.text += detail.text;
    lastDetail.signature ||= detail.signature;
    fillMissingCommonReasoningDetailFields(lastDetail, detail);
    return;
  }
  if (detail.type === "reasoning.summary" && lastDetail?.type === "reasoning.summary") {
    lastDetail.summary += detail.summary;
    fillMissingCommonReasoningDetailFields(lastDetail, detail);
    return;
  }
  details.push({ ...detail });
}
function isOpenAICompletionsReasoningField(field) {
  return OPENAI_COMPLETIONS_REASONING_FIELDS.includes(field);
}
function resolveCacheRetention(cacheRetention, env) {
  if (cacheRetention) {
    return cacheRetention;
  }
  if (getProviderEnvValue("PI_CACHE_RETENTION", env) === "long") {
    return "long";
  }
  return "short";
}
function createClient(model2, context, apiKey, optionsHeaders, identity, fetch2, sessionId, compat = getCompat(model2)) {
  const headers = { ...getIdentityHeaders(model2, identity), ...model2.headers };
  if (model2.provider === "github-copilot") {
    const hasImages = hasCopilotVisionInput(context.messages);
    const copilotHeaders = buildCopilotDynamicHeaders({
      messages: context.messages,
      hasImages
    });
    Object.assign(headers, copilotHeaders);
  }
  if (sessionId && compat.sendSessionAffinityHeaders) {
    if (compat.sessionAffinityFormat === "openrouter") {
      headers["x-session-id"] = sessionId;
    } else {
      if (compat.sessionAffinityFormat === "openai") {
        headers.session_id = sessionId;
      }
      headers["x-client-request-id"] = sessionId;
      headers["x-session-affinity"] = sessionId;
    }
  }
  if (optionsHeaders) {
    Object.assign(headers, optionsHeaders);
  }
  return new OpenAI({
    apiKey,
    baseURL: model2.baseUrl,
    dangerouslyAllowBrowser: true,
    fetch: fetch2,
    defaultHeaders: headers
  });
}
function buildParams(model2, context, options, compat = getCompat(model2), cacheRetention = resolveCacheRetention(options?.cacheRetention, options?.env), grammarToolInputProperties = createGrammarToolInputProperties(
  getDeclaredTools(context.messages),
  compat.supportsOpenAIGrammarTools
)) {
  const transcriptTools = resolveTranscriptTools(
    context.messages,
    compat.supportsMidConvoSystemMessages === true && compat.supportsMidConvoToolAdditions === true ? "additions" : "none"
  );
  const messages = convertMessages(model2, context, compat, {
    grammarToolInputProperties
  });
  const cacheControl = getCompatCacheControl(compat, cacheRetention);
  const promptCacheKeyMode = compat.promptCacheKeyMode ?? "auto";
  const supportsPromptCacheKey = promptCacheKeyMode === "enabled" || promptCacheKeyMode === "auto" && (model2.baseUrl.includes("api.openai.com") || cacheRetention === "long" && compat.supportsLongCacheRetention);
  const params = {
    model: model2.id,
    messages,
    stream: true,
    prompt_cache_key: cacheRetention !== "none" && supportsPromptCacheKey ? clampOpenAIPromptCacheKey(options?.sessionId) : void 0,
    prompt_cache_retention: cacheRetention === "long" && compat.supportsLongCacheRetention ? "24h" : void 0
  };
  if (compat.supportsUsageInStreaming !== false) {
    params.stream_options = { include_usage: true };
  }
  if (compat.supportsStore) {
    params.store = false;
  }
  if (options?.maxTokens) {
    if (compat.maxTokensField === "max_tokens") {
      params.max_tokens = options.maxTokens;
    } else {
      params.max_completion_tokens = options.maxTokens;
    }
  }
  if (options?.temperature !== void 0) {
    params.temperature = options.temperature;
  }
  if (transcriptTools.requestTools.length > 0) {
    params.tools = convertTools(transcriptTools.requestTools, compat);
    if (compat.zaiToolStream) {
      params.tool_stream = true;
    }
  } else if (compat.requiresToolsWithToolHistory && hasToolHistory(context.messages)) {
    params.tools = [];
  }
  if (cacheControl) {
    applyAnthropicCacheControl(messages, params.tools, cacheControl);
  }
  if (options?.toolChoice) {
    params.tool_choice = options.toolChoice;
  }
  if (compat.vllmPriority !== void 0) {
    params.priority = compat.vllmPriority;
  }
  const thinkingTokenBudgetField = resolveThinkingTokenBudgetField(compat);
  const thinkingBudget = resolveClampedThinkingBudget(model2, options, params);
  if (compat.thinkingFormat === "zai" && model2.reasoning) {
    const zaiParams = params;
    zaiParams.thinking = options?.reasoningEffort ? { type: "enabled", clear_thinking: false } : { type: "disabled" };
    if (options?.reasoningEffort && compat.supportsReasoningEffort) {
      const mappedEffort = model2.thinkingLevelMap?.[options.reasoningEffort];
      const effort = mappedEffort === void 0 ? options.reasoningEffort : mappedEffort;
      if (typeof effort === "string") {
        zaiParams.reasoning_effort = effort;
      }
    }
  } else if (compat.thinkingFormat === "qwen" && model2.reasoning) {
    params.enable_thinking = !!options?.reasoningEffort;
    if (options?.reasoningEffort && compat.supportsReasoningEffort) {
      const effort = model2.thinkingLevelMap?.[options.reasoningEffort] ?? options.reasoningEffort;
      if (typeof effort === "string") {
        params.reasoning_effort = effort;
      }
    }
  } else if (compat.thinkingFormat === "qwen-chat-template" && model2.reasoning) {
    params.chat_template_kwargs = {
      enable_thinking: !!options?.reasoningEffort,
      preserve_thinking: true
    };
  } else if (compat.thinkingFormat === "chat-template" && model2.reasoning) {
    const chatTemplateKwargs = buildChatTemplateValues(model2, options, compat.chatTemplateKwargs, thinkingBudget);
    if (chatTemplateKwargs) {
      params.chat_template_kwargs = chatTemplateKwargs;
    }
  } else if (compat.thinkingFormat === "baseten" && model2.reasoning) {
    const basetenParams = params;
    const chatTemplateArgs = buildChatTemplateValues(model2, options, compat.chatTemplateArgs, thinkingBudget);
    if (chatTemplateArgs) {
      basetenParams.chat_template_args = chatTemplateArgs;
    }
    if (compat.supportsReasoningEffort) {
      const requestedEffort = options?.reasoningEffort;
      const mappedEffort = requestedEffort ? model2.thinkingLevelMap?.[requestedEffort] : model2.thinkingLevelMap?.off;
      const effort = mappedEffort === void 0 ? requestedEffort : mappedEffort;
      if (typeof effort === "string") {
        basetenParams.reasoning_effort = effort;
      }
    }
  } else if (compat.thinkingFormat === "deepseek" && model2.reasoning) {
    if (options?.reasoningEffort) {
      params.thinking = { type: "enabled" };
    } else if (model2.thinkingLevelMap?.off !== null) {
      params.thinking = { type: "disabled" };
    }
    if (options?.reasoningEffort && compat.supportsReasoningEffort) {
      params.reasoning_effort = model2.thinkingLevelMap?.[options.reasoningEffort] ?? options.reasoningEffort;
    }
  } else if (compat.thinkingFormat === "openrouter" && model2.reasoning) {
    const openRouterParams = params;
    if (options?.reasoningEffort) {
      openRouterParams.reasoning = {
        effort: model2.thinkingLevelMap?.[options.reasoningEffort] ?? options.reasoningEffort
      };
    } else if (model2.thinkingLevelMap?.off !== null) {
      openRouterParams.reasoning = { effort: model2.thinkingLevelMap?.off ?? "none" };
    }
  } else if (compat.thinkingFormat === "ant-ling" && model2.reasoning && options?.reasoningEffort) {
    const effort = model2.thinkingLevelMap?.[options.reasoningEffort];
    if (typeof effort === "string") {
      params.reasoning = { effort };
    }
  } else if (compat.thinkingFormat === "together" && model2.reasoning) {
    const togetherParams = params;
    togetherParams.reasoning = { enabled: !!options?.reasoningEffort };
    if (options?.reasoningEffort && compat.supportsReasoningEffort) {
      togetherParams.reasoning_effort = model2.thinkingLevelMap?.[options.reasoningEffort] ?? options.reasoningEffort;
    }
  } else if (compat.thinkingFormat === "string-thinking" && model2.reasoning) {
    const stringThinkingParams = params;
    if (options?.reasoningEffort) {
      stringThinkingParams.thinking = model2.thinkingLevelMap?.[options.reasoningEffort] ?? options.reasoningEffort;
    } else if (model2.thinkingLevelMap?.off !== null) {
      stringThinkingParams.thinking = model2.thinkingLevelMap?.off ?? "none";
    }
  } else if (options?.reasoningEffort && model2.reasoning && compat.supportsReasoningEffort) {
    params.reasoning_effort = model2.thinkingLevelMap?.[options.reasoningEffort] ?? options.reasoningEffort;
  } else if (!options?.reasoningEffort && model2.reasoning && compat.supportsReasoningEffort) {
    const offValue = model2.thinkingLevelMap?.off;
    if (typeof offValue === "string") {
      params.reasoning_effort = offValue;
    }
  }
  if (thinkingTokenBudgetField && thinkingBudget !== void 0) {
    Object.assign(params, { [thinkingTokenBudgetField]: thinkingBudget });
  }
  if (model2.compat?.openRouterRouting) {
    params.provider = model2.compat.openRouterRouting;
  }
  if (model2.compat?.vercelGatewayRouting) {
    const routing = model2.compat.vercelGatewayRouting;
    if (routing.only || routing.order) {
      const gatewayOptions = {};
      if (routing.only) gatewayOptions.only = routing.only;
      if (routing.order) gatewayOptions.order = routing.order;
      params.providerOptions = { gateway: gatewayOptions };
    }
  }
  const samplingParams = resolveSamplingParams(model2, options?.reasoningEffort ?? "off", options?.samplingParams);
  if (samplingParams) {
    Object.assign(params, samplingParams);
  }
  return params;
}
function resolveThinkingTokenBudgetField(compat) {
  if (compat.thinkingTokenBudgetField) return compat.thinkingTokenBudgetField;
  if (compat.supportsThinkingTokenBudget) return "thinking_token_budget";
  return void 0;
}
function resolveClampedThinkingBudget(model2, options, params) {
  if (!options?.reasoningEffort || !model2.reasoning) return void 0;
  const ceiling = params.max_tokens ?? params.max_completion_tokens ?? model2.maxTokens;
  const budget = clampThinkingBudgetToAnswerRoom(
    thinkingBudgetForLevel(options.reasoningEffort, options.thinkingBudgets),
    ceiling
  );
  return budget > 0 ? budget : void 0;
}
function buildChatTemplateValues(model2, options, values, thinkingBudget) {
  const resolvedValues = {};
  for (const [key, value] of Object.entries(values)) {
    const resolved = resolveChatTemplateKwargValue(model2, options, value, thinkingBudget);
    if (resolved !== void 0) {
      resolvedValues[key] = resolved;
    }
  }
  return Object.keys(resolvedValues).length > 0 ? resolvedValues : void 0;
}
function resolveChatTemplateKwargValue(model2, options, value, thinkingBudget) {
  if (typeof value !== "object" || value === null) {
    return value;
  }
  const reasoningEffort = options?.reasoningEffort;
  if (!reasoningEffort && value.omitWhenOff) {
    return void 0;
  }
  if (value.$var === "thinking.enabled") {
    return !!reasoningEffort;
  }
  if (value.$var === "thinking.budget") {
    return thinkingBudget;
  }
  const mappedValue = reasoningEffort ? model2.thinkingLevelMap?.[reasoningEffort] : model2.thinkingLevelMap?.off;
  return mappedValue === void 0 ? reasoningEffort : typeof mappedValue === "string" ? mappedValue : void 0;
}
function getCompatCacheControl(compat, cacheRetention) {
  if (compat.cacheControlFormat !== "anthropic" || cacheRetention === "none") {
    return void 0;
  }
  const ttl = cacheRetention === "long" && compat.supportsLongCacheRetention ? "1h" : void 0;
  return { type: "ephemeral", ...ttl ? { ttl } : {} };
}
function applyAnthropicCacheControl(messages, tools, cacheControl) {
  addCacheControlToSystemPrompt(messages, cacheControl);
  addCacheControlToLastTool(tools, cacheControl);
  addCacheControlToLastConversationMessage(messages, cacheControl);
}
function addCacheControlToSystemPrompt(messages, cacheControl) {
  for (const message of messages) {
    if (message.role === "system" || message.role === "developer") {
      addCacheControlToInstructionMessage(message, cacheControl);
      return;
    }
  }
}
function addCacheControlToLastConversationMessage(messages, cacheControl) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role === "user" || message.role === "assistant" || message.role === "tool") {
      if (addCacheControlToMessage(message, cacheControl)) {
        return;
      }
    }
  }
}
function addCacheControlToLastTool(tools, cacheControl) {
  if (!tools || tools.length === 0) {
    return;
  }
  const lastTool = tools[tools.length - 1];
  lastTool.cache_control = cacheControl;
}
function addCacheControlToInstructionMessage(message, cacheControl) {
  return addCacheControlToTextContent(message, cacheControl);
}
function addCacheControlToMessage(message, cacheControl) {
  if (message.role === "user" || message.role === "assistant" || message.role === "tool") {
    return addCacheControlToTextContent(message, cacheControl);
  }
  return false;
}
function addCacheControlToTextContent(message, cacheControl) {
  const content = message.content;
  if (typeof content === "string") {
    if (content.length === 0) {
      return false;
    }
    message.content = [
      {
        type: "text",
        text: content,
        cache_control: cacheControl
      }
    ];
    return true;
  }
  if (!Array.isArray(content)) {
    return false;
  }
  for (let i = content.length - 1; i >= 0; i--) {
    const part = content[i];
    if (part?.type === "text") {
      const textPart = part;
      textPart.cache_control = cacheControl;
      return true;
    }
  }
  return false;
}
function convertMessages(model2, context, compat, options) {
  const normalizedContext = resolveTranscript(context, compat.supportsMidConvoSystemMessages);
  const params = [];
  const normalizeToolCallId = (id) => {
    if (id.includes("|")) {
      const separatorIndex = id.indexOf("|");
      const callId = id.slice(0, separatorIndex).replace(/[^a-zA-Z0-9_-]/g, "_");
      const itemId = id.slice(separatorIndex + 1).replace(/[^a-zA-Z0-9_-]/g, "_");
      const combinedId = itemId.length > 0 ? `${callId}_${itemId}` : callId;
      if (combinedId.length <= 40) {
        return combinedId;
      }
      const hash = shortHash(id).slice(0, 8);
      const prefix = callId.slice(0, Math.max(1, 40 - hash.length - 1));
      return `${prefix}_${hash}`;
    }
    if (model2.provider === "openai") return id.length > 40 ? id.slice(0, 40) : id;
    return id;
  };
  const transformedMessages = transformMessages(normalizedContext.messages, model2, (id) => normalizeToolCallId(id));
  const transcriptTools = resolveTranscriptTools(
    normalizedContext.messages,
    compat.supportsMidConvoSystemMessages === true && compat.supportsMidConvoToolAdditions === true ? "additions" : "none"
  );
  const instructionRole = model2.reasoning && compat.supportsDeveloperRole ? "developer" : "system";
  let lastRole = null;
  let systemIndex = 0;
  for (let i = 0; i < transformedMessages.length; i++) {
    const msg = transformedMessages[i];
    if (compat.requiresAssistantAfterToolResult && lastRole === "toolResult" && msg.role === "user") {
      params.push({
        role: "assistant",
        content: "I have processed the tool results."
      });
    }
    if (msg.role === "system") {
      const addedTools = systemIndex++ >= transcriptTools.foldedSystemMessages ? msg.toolsAdded ?? [] : [];
      if (addedTools.length > 0) {
        const kimiToolMessage = {
          role: "system",
          tools: convertTools(addedTools, compat)
        };
        params.push(kimiToolMessage);
      }
      const text = i === 0 ? getSystemMessageText(msg) : renderSystemMessageUpdate(msg);
      if (text.length > 0) {
        params.push({ role: instructionRole, content: sanitizeSurrogates(text) });
      }
    } else if (msg.role === "user") {
      if (typeof msg.content === "string") {
        params.push({
          role: "user",
          content: sanitizeSurrogates(msg.content)
        });
      } else {
        const content = msg.content.filter((item) => item.type !== "text" || item.text.length > 0).map((item) => {
          if (item.type === "text") {
            return {
              type: "text",
              text: sanitizeSurrogates(item.text)
            };
          } else {
            return {
              type: "image_url",
              image_url: {
                url: `data:${item.mimeType};base64,${item.data}`
              }
            };
          }
        });
        if (content.length === 0) continue;
        params.push({
          role: "user",
          content
        });
      }
    } else if (msg.role === "assistant") {
      const assistantMsg = {
        role: "assistant",
        content: compat.requiresAssistantAfterToolResult || compat.requiresNonNullAssistantContent ? "" : null
      };
      const assistantTextParts = msg.content.filter(isTextContentBlock).filter((block) => block.text.trim().length > 0).map(
        (block) => ({
          type: "text",
          text: sanitizeSurrogates(block.text)
        })
      );
      const assistantText = assistantTextParts.map((part) => part.text).join("");
      const thinkingBlocks = msg.content.filter(isThinkingContentBlock);
      const toolCalls = msg.content.filter(isToolCallBlock);
      const signedReasoningDetails = thinkingBlocks.map((block) => parseOpenAIReasoningDetails(block.thinkingSignature)).find((details) => details !== void 0);
      const legacyReasoningDetails = toolCalls.map((toolCall) => parseLegacyEncryptedReasoningDetail(toolCall.thoughtSignature)).filter((detail) => detail !== void 0);
      const preservedReasoningDetails = signedReasoningDetails ?? (legacyReasoningDetails.length > 0 ? legacyReasoningDetails : void 0);
      const nonEmptyThinkingBlocks = thinkingBlocks.filter((block) => block.thinking.trim().length > 0);
      if (nonEmptyThinkingBlocks.length > 0) {
        if (compat.requiresThinkingAsText) {
          const thinkingText = nonEmptyThinkingBlocks.map((block) => sanitizeSurrogates(block.thinking)).join("\n\n");
          assistantMsg.content = [{ type: "text", text: thinkingText }, ...assistantTextParts];
        } else {
          if (assistantText.length > 0) {
            assistantMsg.content = assistantText;
          }
          if (!preservedReasoningDetails) {
            let signature = nonEmptyThinkingBlocks[0].thinkingSignature;
            if (model2.provider === "opencode-go" && signature === "reasoning") {
              signature = "reasoning_content";
            }
            if (signature && isOpenAICompletionsReasoningField(signature)) {
              assistantMsg[signature] = nonEmptyThinkingBlocks.map((block) => block.thinking).join("\n");
            }
          }
        }
      } else if (assistantText.length > 0) {
        assistantMsg.content = assistantText;
      }
      if (toolCalls.length > 0) {
        assistantMsg.tool_calls = toolCalls.map((tc) => {
          const customInputProperty = options?.grammarToolInputProperties?.get(tc.name);
          if (customInputProperty !== void 0) {
            return {
              id: tc.id,
              type: "custom",
              custom: {
                name: tc.name,
                input: sanitizeSurrogates(getGrammarToolInput(tc.name, tc.arguments, customInputProperty))
              }
            };
          }
          return {
            id: tc.id,
            type: "function",
            function: {
              name: tc.name,
              arguments: JSON.stringify(tc.arguments)
            }
          };
        });
      }
      if (preservedReasoningDetails) {
        assistantMsg.reasoning_details = preservedReasoningDetails;
      }
      if (compat.requiresReasoningContentOnAssistantMessages && model2.reasoning && assistantMsg.reasoning_content === void 0) {
        assistantMsg.reasoning_content = "";
      }
      const content = assistantMsg.content;
      const hasContent = content !== null && content !== void 0 && (typeof content === "string" ? content.length > 0 : content.length > 0);
      if (!hasContent && !assistantMsg.tool_calls) {
        continue;
      }
      params.push(assistantMsg);
    } else if (msg.role === "toolResult") {
      const imageBlocks = [];
      let j = i;
      for (; j < transformedMessages.length && transformedMessages[j].role === "toolResult"; j++) {
        const toolMsg = transformedMessages[j];
        const textResult = toolMsg.content.filter(isTextContentBlock).map((block) => block.text).join("\n");
        const hasImages = toolMsg.content.some((c) => c.type === "image");
        const hasText = textResult.trim().length > 0;
        const toolResultText = hasText ? textResult : hasImages ? "(see attached image)" : "(no tool output)";
        const toolResultMsg = {
          role: "tool",
          content: sanitizeSurrogates(toolResultText),
          tool_call_id: toolMsg.toolCallId
        };
        if (compat.requiresToolResultName && toolMsg.toolName) {
          toolResultMsg.name = toolMsg.toolName;
        }
        params.push(toolResultMsg);
        if (hasImages && model2.input.includes("image")) {
          for (const block of toolMsg.content) {
            if (isImageContentBlock(block)) {
              imageBlocks.push({
                type: "image_url",
                image_url: {
                  url: `data:${block.mimeType};base64,${block.data}`
                }
              });
            }
          }
        }
      }
      i = j - 1;
      if (imageBlocks.length > 0) {
        if (compat.requiresAssistantAfterToolResult) {
          params.push({
            role: "assistant",
            content: "I have processed the tool results."
          });
        }
        params.push({
          role: "user",
          content: [
            {
              type: "text",
              text: "Attached image(s) from tool result:"
            },
            ...imageBlocks
          ]
        });
        lastRole = "user";
      } else {
        lastRole = "toolResult";
      }
      continue;
    }
    lastRole = msg.role;
  }
  return params;
}
function convertTools(tools, compat) {
  return tools.map((tool) => {
    const grammar = resolveGrammarConstrainedSampling(tool, compat.supportsOpenAIGrammarTools);
    if (grammar) {
      return {
        type: "custom",
        custom: {
          name: tool.name,
          description: tool.description,
          format: {
            type: "grammar",
            grammar: {
              syntax: grammar.format,
              definition: grammar.definition
            }
          }
        }
      };
    }
    const strict = resolveJsonSchemaStrictSampling(tool, compat.supportsStrictMode !== false);
    return {
      type: "function",
      function: {
        name: tool.name,
        description: tool.description,
        parameters: getJsonSchemaToolParameters(tool, strict),
        // Only include strict if provider supports it. Some reject unknown fields.
        ...compat.supportsStrictMode !== false && { strict: strict ?? false }
      }
    };
  });
}
function parseChunkUsage(rawUsage, model2) {
  const promptTokens = rawUsage.prompt_tokens || 0;
  const cacheReadTokens = rawUsage.prompt_tokens_details?.cached_tokens ?? rawUsage.prompt_cache_hit_tokens ?? rawUsage.cached_tokens ?? 0;
  const cacheWriteTokens = rawUsage.prompt_tokens_details?.cache_write_tokens || 0;
  const input = Math.max(0, promptTokens - cacheReadTokens - cacheWriteTokens);
  const outputTokens = rawUsage.completion_tokens || 0;
  const usage = {
    input,
    output: outputTokens,
    cacheRead: cacheReadTokens,
    cacheWrite: cacheWriteTokens,
    reasoning: rawUsage.completion_tokens_details?.reasoning_tokens || rawUsage.reasoning_tokens || 0,
    totalTokens: input + outputTokens + cacheReadTokens + cacheWriteTokens,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
  };
  calculateCost(model2, usage);
  if (isOpenRouterModel(model2)) {
    applyOpenRouterReportedCost(usage, rawUsage);
  }
  return usage;
}
function mapStopReason(reason) {
  if (reason === null) return { stopReason: "stop" };
  switch (reason) {
    case "stop":
    case "end":
      return { stopReason: "stop" };
    case "length":
      return { stopReason: "length" };
    case "function_call":
    case "tool_calls":
      return { stopReason: "toolUse" };
    case "content_filter":
      return { stopReason: "error", errorMessage: "Provider finish_reason: content_filter" };
    case "network_error":
      return { stopReason: "error", errorMessage: "Provider finish_reason: network_error" };
    default:
      return {
        stopReason: "error",
        errorMessage: `Provider finish_reason: ${reason}`
      };
  }
}
function detectCompat(model2) {
  const provider2 = model2.provider;
  const baseUrl = model2.baseUrl;
  const isZai = provider2 === "zai" || provider2 === "zai-coding-cn" || baseUrl.includes("api.z.ai") || baseUrl.includes("open.bigmodel.cn");
  const isTogether = provider2 === "together" || baseUrl.includes("api.together.ai") || baseUrl.includes("api.together.xyz");
  const isMoonshot = provider2 === "moonshotai" || provider2 === "moonshotai-cn" || baseUrl.includes("api.moonshot.");
  const isOpenRouter2 = provider2 === "openrouter" || baseUrl.includes("openrouter.ai");
  const isCloudflareWorkersAI = provider2 === "cloudflare-workers-ai" || baseUrl.includes("api.cloudflare.com");
  const isCloudflareAiGateway = provider2 === "cloudflare-ai-gateway" || baseUrl.includes("gateway.ai.cloudflare.com");
  const isNvidia = provider2 === "nvidia" || baseUrl.includes("integrate.api.nvidia.com");
  const isAntLing = provider2 === "ant-ling" || baseUrl.includes("api.ant-ling.com");
  const isCerebras = provider2 === "cerebras" || baseUrl.includes("cerebras.ai");
  const isDeepSeek = provider2 === "deepseek" || baseUrl.toLowerCase().includes("deepseek.com");
  const isNonStandard = isNvidia || isCerebras || provider2 === "xai" || baseUrl.includes("api.x.ai") || isTogether || baseUrl.includes("chutes.ai") || isDeepSeek || isZai || isMoonshot || provider2 === "opencode" || baseUrl.includes("opencode.ai") || isCloudflareWorkersAI || isCloudflareAiGateway || isAntLing;
  const useMaxTokens = baseUrl.includes("chutes.ai") || isDeepSeek || isMoonshot || isCloudflareAiGateway || isTogether || isNvidia || isAntLing || isZai;
  const isGrok = provider2 === "xai" || baseUrl.includes("api.x.ai");
  const isOpenRouterDeveloperRoleModel = isOpenRouter2 && (model2.id.startsWith("anthropic/") || model2.id.startsWith("openai/"));
  const cacheControlFormat = provider2 === "openrouter" && model2.id.startsWith("anthropic/") ? "anthropic" : void 0;
  return {
    supportsStore: !isNonStandard,
    supportsDeveloperRole: isOpenRouterDeveloperRoleModel || !isNonStandard && !isOpenRouter2,
    supportsReasoningEffort: !isGrok && !isZai && !isMoonshot && !isTogether && !isCloudflareAiGateway && !isNvidia && !isAntLing,
    supportsUsageInStreaming: true,
    supportsFinishReason: true,
    maxTokensField: useMaxTokens ? "max_tokens" : "max_completion_tokens",
    requiresToolResultName: false,
    requiresAssistantAfterToolResult: false,
    requiresNonNullAssistantContent: false,
    requiresToolsWithToolHistory: false,
    requiresThinkingAsText: false,
    requiresReasoningContentOnAssistantMessages: isDeepSeek,
    thinkingFormat: isDeepSeek ? "deepseek" : isZai ? "zai" : isTogether ? "together" : isAntLing ? "ant-ling" : isOpenRouter2 ? "openrouter" : "openai",
    openRouterRouting: {},
    vercelGatewayRouting: {},
    chatTemplateKwargs: {},
    chatTemplateArgs: {},
    zaiToolStream: false,
    supportsThinkingTokenBudget: false,
    thinkingTokenBudgetField: void 0,
    // OpenAI compatibility alone does not imply strict JSON-schema tool support.
    supportsStrictMode: false,
    supportsOpenAIGrammarTools: false,
    supportsMidConvoSystemMessages: false,
    supportsMidConvoToolAdditions: false,
    cacheControlFormat,
    sendSessionAffinityHeaders: isOpenRouter2,
    sessionAffinityFormat: isOpenRouter2 ? "openrouter" : "openai",
    supportsLongCacheRetention: !(isTogether || isCloudflareWorkersAI || isCloudflareAiGateway || isNvidia || isAntLing)
  };
}
function getCompat(model2) {
  const detected = detectCompat(model2);
  if (!model2.compat) return detected;
  return {
    supportsStore: model2.compat.supportsStore ?? detected.supportsStore,
    supportsDeveloperRole: model2.compat.supportsDeveloperRole ?? detected.supportsDeveloperRole,
    supportsReasoningEffort: model2.compat.supportsReasoningEffort ?? detected.supportsReasoningEffort,
    supportsUsageInStreaming: model2.compat.supportsUsageInStreaming ?? detected.supportsUsageInStreaming,
    supportsFinishReason: model2.compat.supportsFinishReason ?? detected.supportsFinishReason,
    maxTokensField: model2.compat.maxTokensField ?? detected.maxTokensField,
    requiresToolResultName: model2.compat.requiresToolResultName ?? detected.requiresToolResultName,
    requiresAssistantAfterToolResult: model2.compat.requiresAssistantAfterToolResult ?? detected.requiresAssistantAfterToolResult,
    requiresNonNullAssistantContent: model2.compat.requiresNonNullAssistantContent ?? detected.requiresNonNullAssistantContent,
    requiresToolsWithToolHistory: model2.compat.requiresToolsWithToolHistory ?? detected.requiresToolsWithToolHistory,
    requiresThinkingAsText: model2.compat.requiresThinkingAsText ?? detected.requiresThinkingAsText,
    requiresReasoningContentOnAssistantMessages: model2.compat.requiresReasoningContentOnAssistantMessages ?? detected.requiresReasoningContentOnAssistantMessages,
    thinkingFormat: model2.compat.thinkingFormat ?? detected.thinkingFormat,
    openRouterRouting: model2.compat.openRouterRouting ?? {},
    vercelGatewayRouting: model2.compat.vercelGatewayRouting ?? detected.vercelGatewayRouting,
    chatTemplateKwargs: model2.compat.chatTemplateKwargs ?? detected.chatTemplateKwargs,
    chatTemplateArgs: model2.compat.chatTemplateArgs ?? detected.chatTemplateArgs,
    zaiToolStream: model2.compat.zaiToolStream ?? detected.zaiToolStream,
    supportsThinkingTokenBudget: model2.compat.supportsThinkingTokenBudget ?? detected.supportsThinkingTokenBudget,
    thinkingTokenBudgetField: model2.compat.thinkingTokenBudgetField ?? detected.thinkingTokenBudgetField,
    supportsStrictMode: model2.compat.supportsStrictMode ?? detected.supportsStrictMode,
    supportsOpenAIGrammarTools: model2.compat.supportsOpenAIGrammarTools ?? detected.supportsOpenAIGrammarTools,
    supportsMidConvoSystemMessages: model2.compat.supportsMidConvoSystemMessages ?? detected.supportsMidConvoSystemMessages,
    supportsMidConvoToolAdditions: model2.compat.supportsMidConvoToolAdditions ?? detected.supportsMidConvoToolAdditions,
    cacheControlFormat: model2.compat.cacheControlFormat ?? detected.cacheControlFormat,
    sendSessionAffinityHeaders: model2.compat.sendSessionAffinityHeaders ?? detected.sendSessionAffinityHeaders,
    sessionAffinityFormat: model2.compat.sessionAffinityFormat ?? detected.sessionAffinityFormat,
    supportsLongCacheRetention: model2.compat.supportsLongCacheRetention ?? detected.supportsLongCacheRetention,
    promptCacheKeyMode: model2.compat.promptCacheKeyMode,
    vllmPriority: model2.compat.vllmPriority
  };
}
var OPENAI_COMPLETIONS_REASONING_FIELDS, stream, streamSimple;
var init_openai_completions = __esm({
  "../agent/vendor/ai/src/api/openai-completions.ts"() {
    init_models();
    init_error_body();
    init_event_stream();
    init_hash();
    init_headers();
    init_identity();
    init_openrouter_cost();
    init_provider_env();
    init_provider_retry();
    init_sanitize_unicode();
    init_streaming_json();
    init_text();
    init_transcript();
    init_constrained_sampling();
    init_github_copilot_headers();
    init_openai_prompt_cache();
    init_simple_options();
    init_transform_messages();
    OPENAI_COMPLETIONS_REASONING_FIELDS = ["reasoning", "reasoning_content", "reasoning_text"];
    stream = (model2, context, options) => {
      const stream2 = new AssistantMessageEventStream();
      const normalizedContext = resolveTranscript(context, getCompat(model2).supportsMidConvoSystemMessages);
      (async () => {
        const output = {
          role: "assistant",
          content: [],
          api: model2.api,
          provider: model2.provider,
          model: model2.id,
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
          },
          stopReason: "pending",
          timestamp: Date.now()
        };
        let streamedReasoningDetails;
        const applyStreamedReasoningDetails = (block) => {
          if (streamedReasoningDetails !== void 0) {
            block.thinkingSignature = JSON.stringify(streamedReasoningDetails);
          }
        };
        try {
          const apiKey = getClientApiKey(model2.provider, options?.apiKey, options?.headers);
          const compat = getCompat(model2);
          const grammarToolInputProperties = createGrammarToolInputProperties(
            getDeclaredTools(normalizedContext.messages),
            compat.supportsOpenAIGrammarTools
          );
          const cacheRetention = resolveCacheRetention(options?.cacheRetention, options?.env);
          const cacheSessionId = cacheRetention === "none" ? void 0 : options?.sessionId;
          const client = createClient(
            model2,
            normalizedContext,
            apiKey,
            options?.headers,
            options?.identity,
            options?.fetch,
            cacheSessionId,
            compat
          );
          let params = buildParams(
            model2,
            normalizedContext,
            options,
            compat,
            cacheRetention,
            grammarToolInputProperties
          );
          const nextParams = await options?.onPayload?.(params, model2);
          if (nextParams !== void 0) {
            params = nextParams;
          }
          const streamAbortController = new AbortController();
          const forwardAbort = () => streamAbortController.abort(options?.signal?.reason);
          if (options?.signal) {
            if (options.signal.aborted) {
              streamAbortController.abort(options.signal.reason);
            } else {
              options.signal.addEventListener("abort", forwardAbort, { once: true });
            }
          }
          const requestOptions = {
            signal: streamAbortController.signal,
            ...options?.timeoutMs !== void 0 ? { timeout: options.timeoutMs } : {},
            maxRetries: 0
          };
          let idleTimer;
          try {
            const { data: openaiStream, response } = await retryProviderRequest(
              () => client.chat.completions.create(params, requestOptions).withResponse(),
              {
                maxRetries: options?.maxRetries,
                maxRetryDelayMs: options?.maxRetryDelayMs,
                signal: options?.signal
              }
            );
            await options?.onResponse?.({ status: response.status, headers: headersToRecord(response.headers) }, model2);
            stream2.push({ type: "start", partial: output });
            const idleTimeoutMs = 9e4;
            let lastChunkAt = Date.now();
            idleTimer = setInterval(() => {
              if (Date.now() - lastChunkAt >= idleTimeoutMs) {
                streamAbortController.abort(new Error("Stream idle timeout: no data received from upstream provider"));
              }
            }, 5e3);
            let textBlock = null;
            let thinkingBlock = null;
            let hasFinishReason = false;
            const toolCallBlocksByIndex = /* @__PURE__ */ new Map();
            const toolCallBlocksById = /* @__PURE__ */ new Map();
            const toolCallStates = /* @__PURE__ */ new Map();
            const blocks = output.content;
            const getContentIndex = (block) => blocks.indexOf(block);
            const customInput = (property) => ({
              kind: "custom",
              property,
              buffer: { input: "", started: false, closed: false }
            });
            const finishBlock = (block) => {
              const contentIndex = getContentIndex(block);
              if (contentIndex === -1) {
                return;
              }
              if (block.type === "text") {
                stream2.push({
                  type: "text_end",
                  contentIndex,
                  content: block.text,
                  partial: output
                });
              } else if (block.type === "thinking") {
                applyStreamedReasoningDetails(block);
                stream2.push({
                  type: "thinking_end",
                  contentIndex,
                  content: block.thinking,
                  partial: output
                });
              } else if (block.type === "toolCall") {
                const input = toolCallStates.get(block).input;
                toolCallStates.delete(block);
                if (input.kind === "custom") {
                  const delta = closeGrammarToolInputJson(input.buffer, input.property, void 0);
                  if (delta !== void 0) {
                    stream2.push({
                      type: "toolcall_delta",
                      contentIndex,
                      delta,
                      partial: output
                    });
                  }
                } else {
                  Object.assign(block, input.arguments.finish());
                }
                stream2.push({
                  type: "toolcall_end",
                  contentIndex,
                  toolCall: block,
                  partial: output
                });
              }
            };
            const ensureTextBlock = () => {
              if (!textBlock) {
                textBlock = { type: "text", text: "" };
                blocks.push(textBlock);
                stream2.push({ type: "text_start", contentIndex: getContentIndex(textBlock), partial: output });
              }
              return textBlock;
            };
            const ensureThinkingBlock = (thinkingSignature) => {
              if (!thinkingBlock) {
                thinkingBlock = {
                  type: "thinking",
                  thinking: "",
                  thinkingSignature
                };
                blocks.push(thinkingBlock);
                stream2.push({ type: "thinking_start", contentIndex: getContentIndex(thinkingBlock), partial: output });
              }
              return thinkingBlock;
            };
            const ensureToolCallBlock = (toolCall) => {
              const streamIndex = typeof toolCall.index === "number" ? toolCall.index : void 0;
              const name = toolCall.function?.name ?? toolCall.custom?.name ?? "";
              let block = streamIndex !== void 0 ? toolCallBlocksByIndex.get(streamIndex) : void 0;
              if (!block && toolCall.id) {
                block = toolCallBlocksById.get(toolCall.id);
              }
              if (!block) {
                const customInputProperty = toolCall.custom && !toolCall.function ? grammarToolInputProperties.get(name) ?? "input" : void 0;
                block = {
                  type: "toolCall",
                  id: toolCall.id || "",
                  name,
                  arguments: customInputProperty !== void 0 ? { [customInputProperty]: "" } : {}
                };
                toolCallStates.set(block, {
                  streamIndex,
                  input: customInputProperty !== void 0 ? customInput(customInputProperty) : { kind: "json", arguments: new ToolCallArgumentsStream() }
                });
                if (streamIndex !== void 0) {
                  toolCallBlocksByIndex.set(streamIndex, block);
                }
                if (toolCall.id) {
                  toolCallBlocksById.set(toolCall.id, block);
                }
                blocks.push(block);
                stream2.push({
                  type: "toolcall_start",
                  contentIndex: getContentIndex(block),
                  partial: output
                });
              }
              const state = toolCallStates.get(block);
              if (streamIndex !== void 0 && state.streamIndex === void 0) {
                state.streamIndex = streamIndex;
                toolCallBlocksByIndex.set(streamIndex, block);
              }
              if (toolCall.id) {
                toolCallBlocksById.set(toolCall.id, block);
              }
              if (!block.name && name) {
                block.name = name;
              }
              if (toolCall.custom && !toolCall.function && state.input.kind !== "custom") {
                const customInputProperty = grammarToolInputProperties.get(block.name) ?? "input";
                block.arguments = { [customInputProperty]: "" };
                state.input = customInput(customInputProperty);
              }
              return { block, state };
            };
            for await (const chunk of openaiStream) {
              lastChunkAt = Date.now();
              await options?.onProviderStreamEvent?.(chunk, model2);
              if (!chunk || typeof chunk !== "object") continue;
              output.responseId ||= chunk.id;
              if (typeof chunk.model === "string" && chunk.model.length > 0 && chunk.model !== model2.id) {
                output.responseModel ||= chunk.model;
              }
              if (chunk.usage) {
                output.usage = parseChunkUsage(chunk.usage, model2);
              }
              const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : void 0;
              if (!choice) continue;
              if (!chunk.usage && choice.usage) {
                output.usage = parseChunkUsage(choice.usage, model2);
              }
              if (choice.finish_reason) {
                output.rawStopReason = choice.finish_reason;
                const finishReasonResult = mapStopReason(choice.finish_reason);
                output.stopReason = finishReasonResult.stopReason;
                if (finishReasonResult.errorMessage) {
                  output.errorMessage = finishReasonResult.errorMessage;
                }
                hasFinishReason = true;
              }
              if (choice.delta) {
                const reasoningFields = ["reasoning_content", "reasoning", "reasoning_text"];
                const deltaFields = choice.delta;
                let foundReasoningField = null;
                for (const field of reasoningFields) {
                  const value = deltaFields[field];
                  if (typeof value === "string" && value.length > 0) {
                    foundReasoningField = field;
                    break;
                  }
                }
                if (foundReasoningField) {
                  const delta = deltaFields[foundReasoningField];
                  if (typeof delta === "string" && delta.length > 0) {
                    const thinkingSignature = model2.provider === "opencode-go" && foundReasoningField === "reasoning" ? "reasoning_content" : foundReasoningField;
                    const block = ensureThinkingBlock(thinkingSignature);
                    block.thinking += delta;
                    stream2.push({
                      type: "thinking_delta",
                      contentIndex: getContentIndex(block),
                      delta,
                      partial: output
                    });
                  }
                }
                const reasoningDetails = choice.delta.reasoning_details;
                if (Array.isArray(reasoningDetails)) {
                  for (const detail of reasoningDetails) {
                    if (!isOpenAIReasoningDetail(detail)) continue;
                    ensureThinkingBlock("");
                    streamedReasoningDetails ??= [];
                    appendOpenAIReasoningDetail(streamedReasoningDetails, detail);
                  }
                }
                if (choice.delta.content !== null && choice.delta.content !== void 0 && choice.delta.content.length > 0) {
                  const block = ensureTextBlock();
                  block.text += choice.delta.content;
                  stream2.push({
                    type: "text_delta",
                    contentIndex: getContentIndex(block),
                    delta: choice.delta.content,
                    partial: output
                  });
                }
                if (choice?.delta?.tool_calls) {
                  for (const toolCall of choice.delta.tool_calls) {
                    const { block, state } = ensureToolCallBlock(toolCall);
                    if (!block.id && toolCall.id) {
                      block.id = toolCall.id;
                      toolCallBlocksById.set(toolCall.id, block);
                    }
                    const name = toolCall.function?.name ?? toolCall.custom?.name;
                    if (!block.name && name) {
                      block.name = name;
                    }
                    let delta = "";
                    const input = state.input;
                    if (toolCall.function?.arguments && input.kind === "json") {
                      delta = toolCall.function.arguments;
                      block.arguments = input.arguments.append(delta);
                    } else if (toolCall.custom?.input && input.kind === "custom") {
                      delta = appendGrammarToolInputJsonDelta(input.buffer, input.property, toolCall.custom.input) ?? "";
                      block.arguments = { [input.property]: input.buffer.input };
                    }
                    stream2.push({
                      type: "toolcall_delta",
                      contentIndex: getContentIndex(block),
                      delta,
                      partial: output
                    });
                  }
                }
              }
            }
            for (const block of blocks) {
              finishBlock(block);
            }
            if (options?.signal?.aborted) {
              throw new Error("Request was aborted");
            }
            if (output.stopReason === "aborted") {
              throw new Error("Request was aborted");
            }
            if (!hasFinishReason && !compat.supportsFinishReason) {
              output.stopReason = output.content.some((block) => block.type === "toolCall") ? "toolUse" : "stop";
            }
            if (output.stopReason === "error") {
              throw new Error(output.errorMessage || "Provider returned an error stop reason");
            }
            if (compat.supportsFinishReason && !hasFinishReason || output.stopReason === "pending") {
              throw new Error("Stream ended without finish_reason");
            }
            stream2.push({ type: "done", reason: output.stopReason, message: output });
            stream2.end();
          } finally {
            if (idleTimer) clearInterval(idleTimer);
            options?.signal?.removeEventListener("abort", forwardAbort);
          }
        } catch (error) {
          for (const block of output.content) {
            if (block.type === "thinking") {
              applyStreamedReasoningDetails(block);
            }
          }
          const isUserAbort = Boolean(options?.signal?.aborted);
          output.stopReason = isUserAbort ? "aborted" : "error";
          output.errorMessage = !isUserAbort && error === void 0 ? "Stream idle timeout" : formatProviderError(normalizeProviderError(error));
          if (!isUserAbort && /aborted/i.test(output.errorMessage)) {
            output.errorMessage = "Stream idle timeout: no data received from upstream provider";
          }
          const rawMetadata = error?.error?.metadata?.raw;
          if (rawMetadata && !output.errorMessage.includes(String(rawMetadata))) {
            output.errorMessage += `
${rawMetadata}`;
          }
          stream2.push({ type: "error", reason: output.stopReason, error: output });
          stream2.end();
        }
      })();
      return stream2;
    };
    streamSimple = (model2, context, options) => {
      getClientApiKey(model2.provider, options?.apiKey, options?.headers);
      const base = {
        ...buildBaseOptions(model2, context, options, options?.apiKey),
        toolChoice: options?.toolChoice
      };
      const clampedReasoning = options?.reasoning ? clampThinkingLevel(model2, options.reasoning) : void 0;
      const reasoningEffort = clampedReasoning === "off" ? void 0 : clampedReasoning;
      return stream(model2, context, {
        ...base,
        reasoningEffort,
        thinkingBudgets: options?.thinkingBudgets
      });
    };
  }
});

// ../agent/src/pi-agent.ts
import * as fs16 from "node:fs";
import * as path15 from "node:path";

// ../agent/src/api-server.ts
import * as fs15 from "node:fs";
import * as http from "node:http";
import * as path14 from "node:path";

// ../agent/src/agent-factory.ts
import { createHash as createHash4 } from "node:crypto";

// ../agent/vendor/ai/src/index.ts
init_lazy();
init_context();
init_credential_store();

// ../agent/vendor/ai/src/auth/helpers.ts
function envApiKeyAuth(name, envVars) {
  return {
    name,
    login: async (interaction) => {
      interaction.signal.throwIfAborted();
      const key = await interaction.prompt({ type: "secret", message: `Enter ${name}` });
      interaction.signal.throwIfAborted();
      return { type: "api_key", key };
    },
    resolve: async ({ ctx, credential, signal }) => {
      signal.throwIfAborted();
      if (credential?.key) {
        return { auth: { apiKey: credential.key }, env: credential.env, source: "stored credential" };
      }
      for (const envVar of envVars) {
        const value = await ctx.env(envVar);
        signal.throwIfAborted();
        if (value) return { auth: { apiKey: value }, source: envVar };
      }
      return void 0;
    }
  };
}

// ../agent/vendor/ai/src/index.ts
init_models();
init_models_store();

// ../agent/vendor/ai/src/providers/faux.ts
init_models();
init_event_stream();
init_streaming_json();
init_text();
var DEFAULT_API = "faux";
var DEFAULT_PROVIDER = "faux";
var DEFAULT_MODEL_ID = "faux-1";
var DEFAULT_MODEL_NAME = "Faux Model";
var DEFAULT_BASE_URL = "http://localhost:0";
var DEFAULT_MIN_TOKEN_SIZE = 3;
var DEFAULT_MAX_TOKEN_SIZE = 5;
var DEFAULT_USAGE = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
};
function fauxText(text) {
  return { type: "text", text };
}
function fauxToolCall(name, arguments_, options = {}) {
  return {
    type: "toolCall",
    id: options.id ?? randomId("tool"),
    name,
    arguments: arguments_
  };
}
function normalizeFauxAssistantContent(content) {
  if (typeof content === "string") {
    return [fauxText(content)];
  }
  return Array.isArray(content) ? content : [content];
}
function fauxAssistantMessage(content, options = {}) {
  return {
    role: "assistant",
    content: normalizeFauxAssistantContent(content),
    api: DEFAULT_API,
    provider: DEFAULT_PROVIDER,
    model: DEFAULT_MODEL_ID,
    usage: DEFAULT_USAGE,
    stopReason: options.stopReason ?? "stop",
    ...options.deferred === void 0 ? {} : { deferred: options.deferred },
    ...options.errorMessage === void 0 ? {} : { errorMessage: options.errorMessage },
    ...options.responseId === void 0 ? {} : { responseId: options.responseId },
    timestamp: options.timestamp ?? Date.now()
  };
}
function estimateTokens(text) {
  return Math.ceil(text.length / 4);
}
function randomId(prefix) {
  return `${prefix}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
}
function contentToText(content) {
  if (typeof content === "string") {
    return content;
  }
  return content.map((block) => {
    if (block.type === "text") {
      return block.text;
    }
    return `[image:${block.mimeType}:${block.data.length}]`;
  }).join("\n");
}
function assistantContentToText(content) {
  return content.map((block) => {
    if (block.type === "text") {
      return block.text;
    }
    if (block.type === "thinking") {
      return block.thinking;
    }
    return `${block.name}:${JSON.stringify(block.arguments)}`;
  }).join("\n");
}
function toolResultToText(message) {
  return [message.toolName, ...message.content.map((block) => contentToText([block]))].join("\n");
}
function messageToText(message) {
  if (message.role === "system") {
    return [
      getSystemMessageText(message),
      ...message.toolsRemoved?.map((tool) => `tool-:${JSON.stringify(tool)}`) ?? [],
      ...message.toolsAdded?.map((tool) => `tool+:${JSON.stringify(tool)}`) ?? []
    ].filter((part) => part.length > 0).join("\n");
  }
  if (message.role === "user") {
    return contentToText(message.content);
  }
  if (message.role === "assistant") {
    return assistantContentToText(message.content);
  }
  return toolResultToText(message);
}
function joinedLength(messages, count = messages.length) {
  let length = count > 0 ? (count - 1) * 2 : 0;
  for (let index = 0; index < count; index++) length += messages[index].length;
  return length;
}
function commonPromptPrefixLength(previous, current) {
  let index = 0;
  while (index < previous.length && index < current.length && previous[index] === current[index]) index++;
  const rest = (messages) => index === messages.length ? "" : (index > 0 ? "\n\n" : "") + messages.slice(index).join("\n\n");
  return joinedLength(previous, index) + commonPrefixLength(rest(previous), rest(current));
}
function commonPrefixLength(a, b) {
  const length = Math.min(a.length, b.length);
  let index = 0;
  while (index < length && a[index] === b[index]) {
    index++;
  }
  return index;
}
function withUsageEstimate(message, context, options, promptCache) {
  const prompt = context.messages.map((message2) => `${message2.role}:${messageToText(message2)}`);
  const promptLength = joinedLength(prompt);
  const promptTokens = Math.ceil(promptLength / 4);
  const outputTokens = estimateTokens(assistantContentToText(message.content));
  let input = promptTokens;
  let cacheRead = 0;
  let cacheWrite = 0;
  const sessionId = options?.sessionId;
  if (sessionId && options?.cacheRetention !== "none") {
    const previousPrompt = promptCache.get(sessionId);
    if (previousPrompt) {
      const cachedChars = commonPromptPrefixLength(previousPrompt, prompt);
      cacheRead = Math.ceil(cachedChars / 4);
      cacheWrite = Math.max(0, promptTokens - cacheRead);
    } else {
      cacheWrite = promptTokens;
    }
    input = 0;
    promptCache.set(sessionId, prompt);
  }
  return {
    ...message,
    usage: {
      input,
      output: outputTokens,
      cacheRead,
      cacheWrite,
      totalTokens: input + outputTokens + cacheRead + cacheWrite,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
    }
  };
}
function splitStringByTokenSize(text, minTokenSize, maxTokenSize) {
  const chunks = [];
  let index = 0;
  while (index < text.length) {
    const tokenSize = minTokenSize + Math.floor(Math.random() * (maxTokenSize - minTokenSize + 1));
    const charSize = Math.max(1, tokenSize * 4);
    chunks.push(text.slice(index, index + charSize));
    index += charSize;
  }
  return chunks.length > 0 ? chunks : [""];
}
function cloneMessage(message, api, provider2, modelId) {
  const cloned = structuredClone(message);
  return {
    ...cloned,
    api,
    provider: provider2,
    model: modelId,
    timestamp: cloned.timestamp ?? Date.now(),
    usage: cloned.usage ?? DEFAULT_USAGE
  };
}
function createDeferredMessage(model2, handle) {
  return {
    role: "assistant",
    content: [],
    api: model2.api,
    provider: model2.provider,
    model: model2.id,
    usage: DEFAULT_USAGE,
    stopReason: "deferred",
    deferred: handle,
    timestamp: Date.now()
  };
}
function createErrorMessage(error, api, provider2, modelId) {
  return {
    role: "assistant",
    content: [],
    api,
    provider: provider2,
    model: modelId,
    usage: DEFAULT_USAGE,
    stopReason: "error",
    errorMessage: error instanceof Error ? error.message : String(error),
    timestamp: Date.now()
  };
}
function createAbortedMessage(partial) {
  return {
    ...partial,
    stopReason: "aborted",
    errorMessage: "Request was aborted",
    timestamp: Date.now()
  };
}
function scheduleChunk(chunk, tokensPerSecond) {
  if (!tokensPerSecond || tokensPerSecond <= 0) {
    return new Promise((resolve8) => queueMicrotask(resolve8));
  }
  const delayMs = estimateTokens(chunk) / tokensPerSecond * 1e3;
  return new Promise((resolve8) => setTimeout(resolve8, delayMs));
}
async function streamWithDeltas(stream2, message, minTokenSize, maxTokenSize, tokensPerSecond, signal) {
  const partial = { ...message, content: [], stopReason: "pending" };
  if (signal?.aborted) {
    const aborted = createAbortedMessage(partial);
    stream2.push({ type: "error", reason: "aborted", error: aborted });
    stream2.end(aborted);
    return;
  }
  stream2.push({ type: "start", partial: { ...partial } });
  for (let index = 0; index < message.content.length; index++) {
    if (signal?.aborted) {
      const aborted = createAbortedMessage(partial);
      stream2.push({ type: "error", reason: "aborted", error: aborted });
      stream2.end(aborted);
      return;
    }
    const block = message.content[index];
    if (block.type === "thinking") {
      partial.content = [...partial.content, { type: "thinking", thinking: "" }];
      stream2.push({ type: "thinking_start", contentIndex: index, partial: { ...partial } });
      for (const chunk of splitStringByTokenSize(block.thinking, minTokenSize, maxTokenSize)) {
        await scheduleChunk(chunk, tokensPerSecond);
        if (signal?.aborted) {
          const aborted = createAbortedMessage(partial);
          stream2.push({ type: "error", reason: "aborted", error: aborted });
          stream2.end(aborted);
          return;
        }
        partial.content[index].thinking += chunk;
        stream2.push({ type: "thinking_delta", contentIndex: index, delta: chunk, partial: { ...partial } });
      }
      stream2.push({
        type: "thinking_end",
        contentIndex: index,
        content: block.thinking,
        partial: { ...partial }
      });
      continue;
    }
    if (block.type === "text") {
      partial.content = [...partial.content, { type: "text", text: "" }];
      stream2.push({ type: "text_start", contentIndex: index, partial: { ...partial } });
      for (const chunk of splitStringByTokenSize(block.text, minTokenSize, maxTokenSize)) {
        await scheduleChunk(chunk, tokensPerSecond);
        if (signal?.aborted) {
          const aborted = createAbortedMessage(partial);
          stream2.push({ type: "error", reason: "aborted", error: aborted });
          stream2.end(aborted);
          return;
        }
        partial.content[index].text += chunk;
        stream2.push({ type: "text_delta", contentIndex: index, delta: chunk, partial: { ...partial } });
      }
      stream2.push({ type: "text_end", contentIndex: index, content: block.text, partial: { ...partial } });
      continue;
    }
    partial.content = [...partial.content, { type: "toolCall", id: block.id, name: block.name, arguments: {} }];
    stream2.push({ type: "toolcall_start", contentIndex: index, partial: { ...partial } });
    const toolArguments = new ToolCallArgumentsStream();
    for (const chunk of splitStringByTokenSize(JSON.stringify(block.arguments), minTokenSize, maxTokenSize)) {
      await scheduleChunk(chunk, tokensPerSecond);
      if (signal?.aborted) {
        const aborted = createAbortedMessage(partial);
        stream2.push({ type: "error", reason: "aborted", error: aborted });
        stream2.end(aborted);
        return;
      }
      partial.content[index].arguments = toolArguments.append(chunk);
      stream2.push({ type: "toolcall_delta", contentIndex: index, delta: chunk, partial: { ...partial } });
    }
    partial.content[index].arguments = block.arguments;
    stream2.push({ type: "toolcall_end", contentIndex: index, toolCall: block, partial: { ...partial } });
  }
  if (message.stopReason === "pending") {
    throw new Error("Faux response ended without a stop reason");
  }
  if (message.stopReason === "error" || message.stopReason === "aborted") {
    stream2.push({ type: "error", reason: message.stopReason, error: message });
    stream2.end(message);
    return;
  }
  stream2.push({ type: "done", reason: message.stopReason, message });
  stream2.end(message);
}
function createFauxCore(options) {
  const api = options.api ?? randomId(DEFAULT_API);
  const provider2 = options.provider ?? DEFAULT_PROVIDER;
  const minTokenSize = Math.max(
    1,
    Math.min(options.tokenSize?.min ?? DEFAULT_MIN_TOKEN_SIZE, options.tokenSize?.max ?? DEFAULT_MAX_TOKEN_SIZE)
  );
  const maxTokenSize = Math.max(minTokenSize, options.tokenSize?.max ?? DEFAULT_MAX_TOKEN_SIZE);
  let pendingResponses = [];
  const tokensPerSecond = options.tokensPerSecond;
  const state = { callCount: 0, deferredFetchCount: 0, cancelledDeferred: [] };
  const promptCache = /* @__PURE__ */ new Map();
  const deferredResponses = /* @__PURE__ */ new Map();
  const modelDefinitions = options.models?.length ? options.models : [
    {
      id: DEFAULT_MODEL_ID,
      name: DEFAULT_MODEL_NAME,
      reasoning: false,
      input: ["text", "image"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128e3,
      maxTokens: 16384
    }
  ];
  const models = modelDefinitions.map((definition) => ({
    id: definition.id,
    name: definition.name ?? definition.id,
    api,
    provider: provider2,
    baseUrl: DEFAULT_BASE_URL,
    reasoning: definition.reasoning ?? false,
    input: definition.input ?? ["text", "image"],
    inputLimits: definition.inputLimits,
    cost: definition.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: definition.contextWindow ?? 128e3,
    maxTokens: definition.maxTokens ?? 16384
  }));
  const resolveResponse = async (step, context, streamOptions, requestModel) => {
    const resolved = typeof step === "function" ? await step(context, streamOptions, state, requestModel) : step;
    return withUsageEstimate(
      cloneMessage(resolved, api, provider2, requestModel.id),
      context,
      streamOptions,
      promptCache
    );
  };
  const stream2 = (requestModel, context, streamOptions) => {
    const outer = createAssistantMessageEventStream();
    const step = pendingResponses.shift();
    state.callCount++;
    queueMicrotask(async () => {
      try {
        await streamOptions?.onResponse?.({ status: 200, headers: {} }, requestModel);
        if (!step) {
          let message2 = createErrorMessage(
            new Error("No more faux responses queued"),
            api,
            provider2,
            requestModel.id
          );
          message2 = withUsageEstimate(message2, context, streamOptions, promptCache);
          outer.push({ type: "error", reason: "error", error: message2 });
          outer.end(message2);
          return;
        }
        if (streamOptions?.deferred) {
          const handle = {
            provider: requestModel.provider,
            modelId: requestModel.id,
            api: requestModel.api,
            id: randomId("deferred"),
            ...options.deferred?.pollAfterMs !== void 0 ? { pollAfterMs: options.deferred.pollAfterMs } : {}
          };
          deferredResponses.set(handle.id, {
            handle,
            step,
            context,
            options: streamOptions,
            model: requestModel,
            pendingFetches: Math.max(0, Math.floor(options.deferred?.pendingFetches ?? 0)),
            cancelled: false
          });
          await streamWithDeltas(
            outer,
            createDeferredMessage(requestModel, handle),
            minTokenSize,
            maxTokenSize,
            tokensPerSecond,
            streamOptions.signal
          );
          return;
        }
        const message = await resolveResponse(step, context, streamOptions, requestModel);
        await streamWithDeltas(outer, message, minTokenSize, maxTokenSize, tokensPerSecond, streamOptions?.signal);
      } catch (error) {
        const message = createErrorMessage(error, api, provider2, requestModel.id);
        outer.push({ type: "error", reason: "error", error: message });
        outer.end(message);
      }
    });
    return outer;
  };
  const streamSimple2 = (streamModel, context, streamOptions) => stream2(streamModel, context, streamOptions);
  const fetchDeferred = (requestModel, handle, fetchOptions) => {
    const outer = createAssistantMessageEventStream();
    state.deferredFetchCount++;
    queueMicrotask(async () => {
      try {
        await fetchOptions?.onResponse?.({ status: 200, headers: {} }, requestModel);
        const entry = deferredResponses.get(handle.id);
        if (!entry || entry.handle.provider !== handle.provider || entry.handle.modelId !== handle.modelId || entry.handle.api !== handle.api) {
          throw new Error(`Unknown faux deferred response: ${handle.id}`);
        }
        if (entry.cancelled) throw new Error(`Faux deferred response was cancelled: ${handle.id}`);
        if (entry.pendingFetches > 0) {
          entry.pendingFetches--;
          await streamWithDeltas(
            outer,
            createDeferredMessage(requestModel, entry.handle),
            minTokenSize,
            maxTokenSize,
            tokensPerSecond,
            fetchOptions?.signal
          );
          return;
        }
        if (!entry.final) {
          const {
            deferred: _deferred,
            signal: _submissionSignal,
            onResponse: _submissionOnResponse,
            ...submissionOptions
          } = entry.options ?? {};
          try {
            entry.final = await resolveResponse(entry.step, entry.context, submissionOptions, entry.model);
          } catch (error) {
            entry.final = createErrorMessage(error, api, provider2, entry.model.id);
          }
        }
        await streamWithDeltas(
          outer,
          entry.final,
          minTokenSize,
          maxTokenSize,
          tokensPerSecond,
          fetchOptions?.signal
        );
      } catch (error) {
        const message = createErrorMessage(error, api, provider2, requestModel.id);
        outer.push({ type: "error", reason: "error", error: message });
        outer.end(message);
      }
    });
    return outer;
  };
  const cancelDeferred = async (requestModel, handle, cancelOptions) => {
    state.cancelledDeferred.push(structuredClone(handle));
    const entry = deferredResponses.get(handle.id);
    if (entry) entry.cancelled = true;
    await cancelOptions?.onResponse?.({ status: 200, headers: {} }, requestModel);
  };
  function getModel(requestedModelId) {
    if (!requestedModelId) {
      return models[0];
    }
    return models.find((candidate) => candidate.id === requestedModelId);
  }
  return {
    api,
    provider: provider2,
    models,
    stream: stream2,
    streamSimple: streamSimple2,
    fetchDeferred,
    cancelDeferred,
    getModel,
    state,
    setResponses(responses) {
      pendingResponses = [...responses];
    },
    appendResponses(responses) {
      pendingResponses.push(...responses);
    },
    getPendingResponseCount() {
      return pendingResponses.length;
    }
  };
}
function fauxProvider(options = {}) {
  const core = createFauxCore(options);
  const provider2 = createProvider({
    id: core.provider,
    auth: { apiKey: { name: "Faux", resolve: async () => ({ auth: {} }) } },
    models: core.models,
    api: {
      stream: core.stream,
      streamSimple: core.streamSimple,
      fetchDeferred: core.fetchDeferred,
      cancelDeferred: core.cancelDeferred
    }
  });
  return {
    provider: provider2,
    api: core.api,
    models: core.models,
    getModel: core.getModel,
    state: core.state,
    setResponses: core.setResponses,
    appendResponses: core.appendResponses,
    getPendingResponseCount: core.getPendingResponseCount
  };
}

// ../agent/vendor/ai/src/index.ts
init_diagnostics();
init_event_stream();
init_identity();
init_json_parse();

// ../agent/vendor/ai/src/utils/retry.ts
function buildProviderErrorPattern(patterns) {
  return new RegExp(patterns.join("|"), "i");
}
var NON_RETRYABLE_PROVIDER_LIMIT_ERROR_PATTERN = buildProviderErrorPattern([
  // OpenCode Go/free-tier limits returned as 429 JSON error types by OpenCode's
  // Zen API. These are subscription/account limits, not transient throttles.
  "GoUsageLimitError",
  "FreeUsageLimitError",
  // OpenCode Go subscription-limit text asks users to enable available-balance
  // usage after rolling/weekly/monthly limits are reached.
  "Monthly usage limit reached",
  "available balance",
  // Generic quota/budget/billing exhaustion. `insufficient_quota` is OpenAI's
  // quota/billing error code; the other strings cover common gateway wording.
  "insufficient_quota",
  "out of budget",
  "quota exceeded",
  "billing",
  // Sign in with ChatGPT: the subscription's shared usage limit, which resets
  // after hours rather than seconds.
  "subscription_sharing_usage_limit_exceeded",
  // Sign in with ChatGPT on a ChatGPT Business plan: a usage limit set by the
  // workspace admin. Only the admin can raise it.
  "subscription_sharing_workplace_individual_usage_limit_exceeded",
  // Zhipu/Z.ai (open.bigmodel.cn) error code 1308: the plan's usage limit is
  // reached, sent as HTTP 429. It resets after hours, not seconds (#11537).
  '"code"\\s*:\\s*"?1308(?![0-9])'
]);
var RETRYABLE_PROVIDER_ERROR_PATTERN = buildProviderErrorPattern([
  // Generic provider load, HTTP status, and server-side transient failures.
  "overloaded",
  "server_busy",
  "servers are currently busy",
  "currently experiencing high demand",
  "model is at capacity",
  "rate.?limit",
  "too many requests",
  // Status codes must not be part of a longer word or number, e.g. a request id or byte count (#11057).
  "(?<![a-z0-9])(?:429|500|502|503|504|520|524)(?![a-z0-9])",
  // Also matches "The service is temporarily unavailable" (#10965).
  "service.?(?:is.?)?(?:temporarily.?)?unavailable",
  "server.?error",
  "internal.?error",
  // Wrapper/provider text for transient upstream failures, including OpenRouter
  // "Provider returned error" responses (#2264) and gateway wording such as
  // "The upstream provider returned an error" (#10842).
  "provider.?returned.?(?:an.?)?error",
  "exceeded request buffer limit while retrying upstream",
  // Gateway failure relaying the upstream response stream, sent as an OpenAI
  // Responses `response.failed` event without an error code (#10920).
  "unable to forward upstream",
  // Other gateway upstream failures relayed as `response.failed` error codes (#10920).
  "upstream.?request.?failed",
  "upstream_stream_read_error",
  "stream was interrupted",
  "http/?2 stream failed",
  // Network, proxy, and fetch transport failures. This includes OpenAI Codex
  // raw-fetch failures such as "upstream connect", "connection refused", and
  // "reset before headers" (#733), plus OpenRouter connection drops (#3317).
  "network.?error",
  "connection.?error",
  "connection.?refused",
  "connection.?lost",
  // Gateway mid-stream drop relayed as an Anthropic-style `api_error` event,
  // e.g. {"type":"error","error":{"type":"api_error","message":"Connection closed."}} (#12064).
  "connection.?closed",
  "other side closed",
  "fetch failed",
  // node-fetch system errors, e.g. the Google ADC OAuth token refresh used by
  // google-vertex. The reason is often empty (#10996).
  "request to \\S+ failed, reason:",
  "getaddrinfo",
  // Bare Node socket error codes, e.g. "read ECONNRESET", "write EPIPE", or
  // "connect ETIMEDOUT 1.2.3.4:443" when a transport reports only the code (#12128).
  // The codes must not be part of a longer identifier.
  "(?<![a-z0-9_])(?:ECONNRESET|ECONNABORTED|ECONNREFUSED|ETIMEDOUT|EPIPE)(?![a-z0-9_])",
  "connection reset by peer",
  "ENOTFOUND",
  "EAI_AGAIN",
  "upstream.?connect",
  "reset before headers",
  "socket hang up",
  "socket connection was closed",
  "timed? out",
  "timeout",
  "terminated",
  // WebSocket transports can report close/error text instead of HTTP/fetch text.
  "websocket.?closed",
  "websocket.?error",
  // Codex 60-minute WebSocket lifetime limit, as code `websocket_connection_limit_reached` or as
  // text "Responses websocket connection limit reached". A retry opens a fresh connection (#12124).
  "websocket.?connection.?limit.?reached",
  // Premature stream endings from SDKs and transports. Anthropic can throw
  // "stream ended without ..." and "Anthropic stream ended before message_stop"
  // (#4433); Bedrock/Smithy can throw an HTTP/2 no-response error (#3594).
  "ended without",
  "stream ended before message_stop",
  "stream ended before a terminal response event",
  "http2 request did not get a response",
  // Codex CLI mid-stream disconnect, relayed by proxies that wrap the Codex CLI,
  // e.g. "stream disconnected before completion: stream closed before response.completed" (#11057).
  "stream disconnected before completion",
  // Magpie gateway relaying a dropped upstream Anthropic stream, e.g.
  // "Claude Code's stream from Anthropic was cut short after the reply had begun" (#11879).
  "cut short after the reply had begun",
  // Node ERR_HTTP2_STREAM_CANCEL: the HTTP/2 session died before the request was
  // sent, e.g. after the Bedrock SDK's 5-minute session timeout (#10379).
  "pending stream has been canceled",
  // Provider-requested retry delay cap failures should flow through the outer
  // retry policy so callers can surface/abort the backoff (#1123).
  "retry delay",
  // Explicit retry guidance emitted mid-stream by OpenAI Responses and Bedrock
  // stream exceptions (#6019).
  "you can retry your request",
  "try your request again",
  "please retry your request",
  // gRPC based providers (e.g. NVIDIA NIM)
  "ResourceExhausted",
  // Sign in with ChatGPT: usage or user data temporarily unavailable. Usage
  // failures can arrive mid-stream without an HTTP 503 in the message.
  "subscription_sharing_usage_unavailable",
  "subscription_sharing_user_unavailable"
]);
var DEFAULT_MAX_AGENT_RETRY_DELAY_MS = 6e4;
function retryDelayMs(policy, attempt) {
  const delay = policy.baseDelayMs * 2 ** Math.max(0, attempt - 1);
  const safeDelay = Number.isSafeInteger(delay) ? delay : Number.MAX_SAFE_INTEGER;
  return Math.min(safeDelay, policy.maxAgentDelayMs ?? DEFAULT_MAX_AGENT_RETRY_DELAY_MS);
}
var RetrySleepAbortError = class extends Error {
  constructor() {
    super("Aborted");
  }
};
function sleep(ms, signal) {
  return new Promise((resolve8, reject) => {
    if (signal?.aborted) {
      reject(new RetrySleepAbortError());
      return;
    }
    const timeout = setTimeout(resolve8, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timeout);
        reject(new RetrySleepAbortError());
      },
      { once: true }
    );
  });
}
async function retryAssistantCall(produce, policy, signal, callbacks) {
  const maxAttempts = policy?.enabled ? policy.maxRetries : 0;
  let attempt = 0;
  let lastRetry;
  for (; ; ) {
    const response = await produce();
    if (response.stopReason === "aborted") {
      if (lastRetry) await callbacks?.onRetryFinished?.(false, lastRetry.attempt);
      return response;
    }
    if (response.stopReason !== "error") {
      if (lastRetry) await callbacks?.onRetryFinished?.(true, lastRetry.attempt);
      return response;
    }
    if (attempt >= maxAttempts || !isRetryableAssistantError(response)) {
      if (lastRetry) await callbacks?.onRetryFinished?.(false, lastRetry.attempt, response.errorMessage);
      return response;
    }
    attempt++;
    lastRetry = { attempt, errorMessage: response.errorMessage || "Unknown error" };
    const delayMs = retryDelayMs(policy, attempt);
    await callbacks?.onRetryScheduled?.(attempt, maxAttempts, delayMs, lastRetry.errorMessage);
    try {
      await sleep(delayMs, signal);
    } catch (error) {
      await callbacks?.onRetryFinished?.(false, attempt, lastRetry.errorMessage);
      if (error instanceof RetrySleepAbortError) {
        const { errorMessage: _errorMessage, ...rest } = response;
        return { ...rest, stopReason: "aborted" };
      }
      throw error;
    }
    await callbacks?.onRetryAttemptStart?.();
  }
}
function isRetryableAssistantError(message) {
  if (message.stopReason !== "error" || !message.errorMessage) return false;
  const errorMessage = message.errorMessage;
  if (NON_RETRYABLE_PROVIDER_LIMIT_ERROR_PATTERN.test(errorMessage)) return false;
  return RETRYABLE_PROVIDER_ERROR_PATTERN.test(errorMessage);
}

// ../agent/vendor/ai/src/index.ts
init_streaming_json();
init_text();
init_transcript();

// ../agent/vendor/schema/src/checks.ts
var ALWAYS = () => true;
var NEVER = () => false;
var IS_STRING = (v) => typeof v === "string";
var IS_NUMBER = (v) => Number.isFinite(v);
var IS_INTEGER = (v) => Number.isInteger(v);
var IS_BOOLEAN = (v) => typeof v === "boolean";
var IS_NULL = (v) => v === null;
var IS_ARRAY = (v) => Array.isArray(v);
var IS_BYTES = (v) => v instanceof Uint8Array;
var IS_BIGINT = (v) => typeof v === "bigint";
var IS_UNDEFINED = (v) => v === void 0;
var IS_OBJECT = (v) => isObject(v);
function isObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array);
}
var TYPE_CHECKS = /* @__PURE__ */ new Map([
  ["string", IS_STRING],
  ["number", IS_NUMBER],
  ["integer", IS_INTEGER],
  ["boolean", IS_BOOLEAN],
  ["null", IS_NULL],
  ["array", IS_ARRAY],
  ["object", IS_OBJECT],
  ["bytes", IS_BYTES],
  ["bigint", IS_BIGINT],
  ["undefined", IS_UNDEFINED]
]);
var leaves = new WeakMap([
  [IS_STRING, [1, void 0]],
  [IS_NUMBER, [2, void 0]],
  [IS_INTEGER, [3, void 0]],
  [IS_BOOLEAN, [4, void 0]],
  [IS_NULL, [5, void 0]],
  [ALWAYS, [6, void 0]]
]);
function leafOf(check) {
  return leaves.get(check);
}
function leaf(code, arg, check) {
  leaves.set(check, [code, arg]);
  return check;
}
var Bounds = class {
  min;
  max;
  xmin;
  xmax;
  constructor(min, max, xmin, xmax) {
    this.min = min;
    this.max = max;
    this.xmin = xmin;
    this.xmax = xmax;
  }
};
function leafOk(code, x, arg) {
  switch (code) {
    case 1:
      return typeof x === "string";
    case 2:
      return Number.isFinite(x);
    case 3:
      return Number.isInteger(x);
    case 4:
      return typeof x === "boolean";
    case 5:
      return x === null;
    case 7:
      return x === arg;
    case 8: {
      const list = arg;
      for (let i = 0; i < list.length; i++) if (list[i] === x) return true;
      return false;
    }
    case 9:
      return (typeBits(x) & arg) !== 0;
    case 10:
      return Number.isInteger(x) && inBounds(x, arg);
    case 11:
      return Number.isFinite(x) && inBounds(x, arg);
    case 12:
      return typeof x === "string" && lengthOk(x, arg.min, arg.max);
    case 13:
      return typeof x === "string" && arg.test(x);
    default:
      return true;
  }
}
function inBounds(x, b) {
  return x >= b.min && x <= b.max && x > b.xmin && x < b.xmax;
}
var GUARD_NONE = 0;
var GUARD_STRICT = 1;
var GUARD_LOOSE = 2;
var CODE = 15;
var REQUIRED = 16;
var INHERITED = 32;
function and(parts) {
  switch (parts.length) {
    case 0:
      return ALWAYS;
    case 1:
      return parts[0];
    case 2: {
      const [a, b] = parts;
      return (v) => a(v) && b(v);
    }
    case 3: {
      const [a, b, c] = parts;
      return (v) => a(v) && b(v) && c(v);
    }
    default:
      return (v) => {
        for (let i = 0; i < parts.length; i++) if (!parts[i](v)) return false;
        return true;
      };
  }
}
function indirect(slot) {
  return (v) => slot.check(v);
}
function scopedCheck(scope, uri, check) {
  return (v) => {
    scope.push(uri);
    const ok = check(v);
    scope.pop();
    return ok;
  };
}
function typeCheck(types) {
  if (types.length === 1) return (typeof types[0] === "string" ? TYPE_CHECKS.get(types[0]) : void 0) ?? NEVER;
  return maskCheck(typeMask(types));
}
var TYPE_BITS = /* @__PURE__ */ new Map([
  ["string", 1],
  ["number", 2],
  ["integer", 4],
  ["boolean", 8],
  ["null", 16],
  ["array", 32],
  ["object", 64],
  ["bytes", 128],
  ["bigint", 256],
  ["undefined", 512]
]);
function typeMask(types) {
  let mask = 0;
  for (const t of types) if (typeof t === "string") mask |= TYPE_BITS.get(t) ?? 0;
  return mask;
}
function typeBits(v) {
  switch (typeof v) {
    case "string":
      return 1;
    case "number":
      return Number.isInteger(v) ? 6 : Number.isFinite(v) ? 2 : 0;
    case "boolean":
      return 8;
    case "object":
      return v === null ? 16 : Array.isArray(v) ? 32 : v instanceof Uint8Array ? 128 : 64;
    case "bigint":
      return 256;
    case "undefined":
      return 512;
    default:
      return 0;
  }
}
function maskCheck(mask) {
  return leaf(9, mask, (v) => (typeBits(v) & mask) !== 0);
}
function maskedAnyCheck(mask, checks) {
  if (checks.length === 0) return maskCheck(mask);
  const rest = checks.length === 1 ? checks[0] : anyCheck(checks);
  return (v) => (typeBits(v) & mask) !== 0 || rest(v);
}
function bytesCheck(min, max) {
  return (v) => v instanceof Uint8Array && v.length >= min && v.length <= max;
}
function codePoints(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++, n++) {
    const c = s.charCodeAt(i);
    if (c >= 55296 && c <= 56319 && i + 1 < s.length) {
      const next = s.charCodeAt(i + 1);
      if (next >= 56320 && next <= 57343) i++;
    }
  }
  return n;
}
function lengthOk(s, min, max) {
  const units = s.length;
  if (units < min) return false;
  if (units < 2 * min && codePoints(s) < min) return false;
  return units <= max || codePoints(s) <= max;
}
function stringCheck(strict, min, max, re, format) {
  if (re !== void 0 && min === 0 && max === Number.POSITIVE_INFINITY && format === void 0) {
    return strict ? leaf(13, re, (v) => typeof v === "string" && re.test(v)) : (v) => typeof v !== "string" || re.test(v);
  }
  if (re === void 0 && format === void 0) {
    return strict ? leaf(12, new Bounds(min, max, 0, 0), (v) => typeof v === "string" && lengthOk(v, min, max)) : (v) => typeof v !== "string" || lengthOk(v, min, max);
  }
  return (v) => {
    if (typeof v !== "string") return !strict;
    return lengthOk(v, min, max) && (re === void 0 || re.test(v)) && (format === void 0 || format(v));
  };
}
function numberCheck(mode, min, max, xmin, xmax, multipleOf) {
  const check = (v) => {
    if (typeof v !== "number" && typeof v !== "bigint") return mode === 0;
    if (mode === 3 ? typeof v !== "bigint" : mode !== 0 && !Number.isFinite(v)) return false;
    if (mode === 2 && !Number.isInteger(v)) return false;
    return v >= min && v <= max && v > xmin && v < xmax && (multipleOf === void 0 || isMultiple(v, multipleOf));
  };
  const plain = typeof min === "number" && typeof max === "number" && typeof xmin === "number" && typeof xmax === "number";
  if (mode === 0 || mode === 3 || multipleOf !== void 0 || !plain) return check;
  return leaf(mode === 2 ? 10 : 11, new Bounds(min, max, xmin, xmax), check);
}
function isMultiple(v, d) {
  if (typeof v === "bigint" || typeof d === "bigint") {
    if (typeof v === "number" && !Number.isInteger(v) || typeof d === "number" && !Number.isInteger(d))
      return false;
    const divisor = BigInt(d);
    return divisor !== 0n && BigInt(v) % divisor === 0n;
  }
  const q = v / d;
  if (Number.isInteger(q)) return true;
  if (!Number.isFinite(q)) return v % d === 0;
  const [vc, ve] = decimal(v);
  const [dc, de] = decimal(d);
  return ve >= de ? vc * 10n ** BigInt(ve - de) % dc === 0n : vc % (dc * 10n ** BigInt(de - ve)) === 0n;
}
function decimal(x) {
  const [mantissa, exponent = "0"] = Math.abs(x).toString().split("e");
  const point = mantissa.indexOf(".");
  const fraction = point < 0 ? 0 : mantissa.length - point - 1;
  return [BigInt(mantissa.replace(".", "")), Number(exponent) - fraction];
}
function guardObject(inner, strict) {
  return strict ? (v) => isObject(v) && inner(v) : (v) => !isObject(v) || inner(v);
}
function guardArray(inner, strict) {
  return strict ? (v) => Array.isArray(v) && inner(v) : (v) => !Array.isArray(v) || inner(v);
}
function declaredObject(entries2, requiredCount, closed, guard) {
  const n = entries2.length;
  return (v) => {
    if (guard !== GUARD_NONE && !isObject(v)) return guard === GUARD_LOOSE;
    const o = v;
    let required = 0;
    let next = 0;
    for (const k in o) {
      let i = next;
      if (entries2[i] !== k) {
        i = 0;
        while (i < n && entries2[i] !== k) i += 3;
        if (i === n) {
          if (closed) return false;
          continue;
        }
      }
      next = i + 3;
      const x = o[k];
      const f = entries2[i + 2];
      if (x === void 0 && !(f & REQUIRED)) continue;
      const c = f & CODE;
      if (c !== 0 ? !leafOk(c, x, entries2[i + 1]) : !entries2[i + 1](x)) return false;
      if (f & REQUIRED) required++;
    }
    return required === requiredCount;
  };
}
function openObject(entries2, keys, extraRequired, patterns, additional, guard) {
  const known = patterns.length > 0 || additional !== void 0 ? new Set(keys) : void 0;
  return (v) => {
    if (guard !== GUARD_NONE && !isObject(v)) return guard === GUARD_LOOSE;
    const o = v;
    for (let i = 0; i < entries2.length; i += 3) {
      const k = entries2[i];
      const x = o[k];
      const f = entries2[i + 2];
      if (x === void 0 && !(f & REQUIRED && Object.hasOwn(o, k)) || f & INHERITED && !Object.hasOwn(o, k)) {
        if (f & REQUIRED) return false;
        continue;
      }
      const c = f & CODE;
      if (c !== 0 ? !leafOk(c, x, entries2[i + 1]) : !entries2[i + 1](x)) return false;
    }
    for (let i = 0; i < extraRequired.length; i++) if (!Object.hasOwn(o, extraRequired[i])) return false;
    if (known === void 0) return true;
    for (const k of Object.keys(o)) {
      let matched = known.has(k);
      for (let i = 0; i < patterns.length; i++) {
        if (patterns[i][0].test(k)) {
          matched = true;
          if (!patterns[i][1](o[k])) return false;
        }
      }
      if (!matched && additional !== void 0 && !additional(o[k])) return false;
    }
    return true;
  };
}
function propertyNamesCheck(check) {
  return (v) => {
    for (const k in v) if (!check(k)) return false;
    return true;
  };
}
function propertyCountCheck(min, max) {
  return (v) => {
    let n = 0;
    for (const _ in v) n++;
    return n >= min && n <= max;
  };
}
function dependentRequiredCheck(entries2) {
  return (v) => {
    const o = v;
    for (const [k, list] of entries2)
      if (Object.hasOwn(o, k)) {
        for (const r of list) if (!Object.hasOwn(o, r)) return false;
      }
    return true;
  };
}
function dependentSchemasCheck(entries2) {
  return (v) => {
    for (const [k, check] of entries2) if (Object.hasOwn(v, k) && !check(v)) return false;
    return true;
  };
}
var NO_LEAF = [0, void 0];
function listCheck(guard, min, max, prefix, rest) {
  const n = prefix.length;
  const [code, arg] = (rest === void 0 ? void 0 : leafOf(rest)) ?? NO_LEAF;
  return (v) => {
    if (!Array.isArray(v)) return guard === GUARD_LOOSE;
    const length = v.length;
    if (length < min || length > max) return false;
    const m = length < n ? length : n;
    for (let i = 0; i < m; i++) if (!prefix[i](v[i])) return false;
    if (rest === void 0) return true;
    if (code !== 0) {
      for (let i = n; i < length; i++) if (!leafOk(code, v[i], arg)) return false;
      return true;
    }
    for (let i = n; i < length; i++) if (!rest(v[i])) return false;
    return true;
  };
}
function itemsCheck(prefix, rest) {
  return listCheck(GUARD_NONE, 0, Number.POSITIVE_INFINITY, prefix, rest);
}
function lengthCheck(min, max) {
  return (v) => v.length >= min && v.length <= max;
}
function containsCheck(check, min, max) {
  return (v) => {
    const list = v;
    let n = 0;
    for (let i = 0; i < list.length; i++) if (check(list[i]) && ++n > max) return false;
    return n >= min;
  };
}
function uniqueCheck(v) {
  const list = v;
  for (let i = 1; i < list.length; i++) for (let j = 0; j < i; j++) if (deepEqual(list[i], list[j])) return false;
  return true;
}
function enumCheck(values) {
  const primitives = values.filter((x) => typeof x !== "object" || x === null);
  if (primitives.length === values.length && primitives.length <= 8) {
    return leaf(8, primitives, (v) => {
      for (let i = 0; i < primitives.length; i++) if (primitives[i] === v) return true;
      return false;
    });
  }
  const set = new Set(primitives);
  const objects = values.filter((x) => typeof x === "object" && x !== null);
  return (v) => set.has(v) || typeof v === "object" && objects.some((o) => deepEqual(v, o));
}
function constCheck(value) {
  if (typeof value !== "object" || value === null) return leaf(7, value, (v) => v === value);
  return (v) => deepEqual(v, value);
}
function anyCheck(checks) {
  return (v) => {
    for (let i = 0; i < checks.length; i++) if (checks[i](v)) return true;
    return false;
  };
}
function oneCheck(checks) {
  return (v) => {
    let n = 0;
    for (let i = 0; i < checks.length; i++) if (checks[i](v) && ++n > 1) return false;
    return n === 1;
  };
}
function notCheck(check) {
  return (v) => !check(v);
}
function ifCheck(cond, then, otherwise) {
  return (v) => cond(v) ? then(v) : otherwise(v);
}
function taggedCheck(key, tags, checks) {
  return (v) => {
    if (!isObject(v)) return false;
    const tag = v[key];
    for (let i = 0; i < tags.length; i++) if (tags[i] === tag) return checks[i](v);
    return false;
  };
}
function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  const array = Array.isArray(a);
  if (array !== Array.isArray(b)) return false;
  if (array) {
    const x2 = a;
    const y2 = b;
    if (x2.length !== y2.length) return false;
    for (let i = 0; i < x2.length; i++) if (!deepEqual(x2[i], y2[i])) return false;
    return true;
  }
  const x = a;
  const y = b;
  const keys = Object.keys(x);
  if (keys.length !== Object.keys(y).length) return false;
  for (const k of keys) if (!Object.hasOwn(y, k) || !deepEqual(x[k], y[k])) return false;
  return true;
}

// ../agent/vendor/schema/src/resolver.ts
var DEFAULT_BASE = "https://json-schema.invalid/root.json";
var Resolver = class {
  draft;
  /** The base URI the root schema is walked from; walkers apply the root's own `$id` through `baseFor`. */
  rootBase = DEFAULT_BASE;
  /** Schema object to the base URI it was indexed under. */
  baseOf = /* @__PURE__ */ new Map();
  /** URI (with a `#name` fragment) of every `$dynamicAnchor`, to its schema. */
  dynamicAnchors = /* @__PURE__ */ new Map();
  root;
  options;
  registry = /* @__PURE__ */ new Map();
  rejectUnresolved;
  /** The references that named nothing and resolved to `false` (with `unresolvedRefs: "reject"`). */
  unresolved = /* @__PURE__ */ new Set();
  resources = /* @__PURE__ */ new Map();
  anchors = /* @__PURE__ */ new Map();
  indexed = false;
  constructor(root, options) {
    this.draft = options.draft === "7" ? "7" : "2020-12";
    this.root = root;
    this.options = options;
    this.rejectUnresolved = options.unresolvedRefs === "reject";
  }
  /**
   * The base URI of `node`, whose parent has `base`: its `$id` changes it, unless draft 7 makes the `$id` inert. Once
   * the schema is indexed, the indexed base (a resolved reference target already has its own).
   */
  baseFor(node, base) {
    let indexed = this.baseOf.get(node);
    if (indexed !== void 0) return indexed;
    const id = node.$id;
    if (typeof id !== "string") return base;
    if (!this.indexed) {
      this.ensureIndexed();
      indexed = this.baseOf.get(node);
      if (indexed !== void 0) return indexed;
    }
    if (this.draft === "7" && (typeof node.$ref === "string" || id.startsWith("#"))) return base;
    return documentOf(resolveUri(id, base));
  }
  /** Indexes the root schema and the registered documents' URIs (once). */
  ensureIndexed() {
    if (this.indexed) return;
    this.indexed = true;
    for (const [uri, schema] of Object.entries(this.options.schemas ?? {})) {
      this.registry.set(documentOf(resolveUri(uri, DEFAULT_BASE)), schema);
    }
    this.resources.set(DEFAULT_BASE, this.root);
    this.index(this.root, DEFAULT_BASE);
  }
  /**
   * The schema a reference names, with the base URI it compiles under. Throws if it names nothing, or, with
   * `unresolvedRefs: "reject"`, resolves to `false`, the schema no value passes.
   */
  resolve(ref, base) {
    this.ensureIndexed();
    if (!this.rejectUnresolved) return this.find(ref, base);
    try {
      return this.find(ref, base);
    } catch {
      this.unresolved.add(resolveUri(ref, base));
      return { node: false, base };
    }
  }
  /** Whether `ref`, from `base`, named nothing and resolved to `false`. */
  isUnresolved(ref, base) {
    return this.unresolved.has(resolveUri(ref, base));
  }
  find(ref, base) {
    const uri = resolveUri(ref, base);
    const doc = documentOf(uri);
    const fragment = uri.length > doc.length ? decodeURIComponent(uri.slice(doc.length + 1)) : "";
    const root = this.resources.has(doc) ? this.resources.get(doc) : this.load(doc);
    if (root === void 0) throw new Error(`Unresolved $ref ${ref} (no schema registered for ${doc})`);
    if (fragment === "") return { node: root, base: doc };
    if (fragment.startsWith("/")) return this.pointer(root, doc, fragment);
    const target = this.anchors.get(`${doc}#${fragment}`);
    if (target === void 0) throw new Error(`Unresolved $ref ${ref} (no anchor ${fragment} in ${doc})`);
    return { node: target, base: this.baseOf.get(target) ?? doc };
  }
  /** Whether `node` is the root of the schema resource at `base`. */
  isResource(node, base) {
    this.ensureIndexed();
    return this.resources.get(base) === node;
  }
  // Walks only keywords that hold subschemas: an `$id` inside `enum`, `const` or an unknown keyword names nothing.
  index(node, base) {
    if (!isSchemaObject(node) || this.baseOf.has(node)) return;
    let b = base;
    const refOnly = this.draft === "7" && typeof node.$ref === "string";
    if (!refOnly && typeof node.$id === "string") {
      if (this.draft === "7" && node.$id.startsWith("#")) this.anchors.set(documentOf(b) + node.$id, node);
      else {
        const uri = resolveUri(node.$id, b);
        b = documentOf(uri);
        this.resources.set(b, node);
        if (uri.length > b.length + 1) this.anchors.set(uri, node);
      }
    }
    this.baseOf.set(node, b);
    if (refOnly) return;
    if (this.draft !== "7") {
      if (typeof node.$anchor === "string") this.anchors.set(`${b}#${node.$anchor}`, node);
      if (typeof node.$dynamicAnchor === "string") {
        this.anchors.set(`${b}#${node.$dynamicAnchor}`, node);
        this.dynamicAnchors.set(`${b}#${node.$dynamicAnchor}`, node);
      }
    }
    for (const key of SCHEMA_KEYWORDS) this.index(node[key], b);
    for (const key of MAP_KEYWORDS) {
      const map = node[key];
      if (isSchemaObject(map)) for (const k of Object.keys(map)) this.index(map[k], b);
    }
    for (const key of ARRAY_KEYWORDS) {
      const list = node[key];
      if (Array.isArray(list)) for (const s of list) this.index(s, b);
    }
  }
  load(doc) {
    const schema = this.registry.get(doc);
    if (schema === void 0) return void 0;
    this.resources.set(doc, schema);
    this.index(schema, doc);
    return schema;
  }
  pointer(root, base, fragment) {
    let node = root;
    let b = base;
    for (const raw of fragment.split("/").slice(1)) {
      const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
      node = typeof node === "object" && node !== null && Object.hasOwn(node, key) ? node[key] : void 0;
      if (node === void 0) throw new Error(`Unresolved $ref #${fragment} in ${base}`);
      if (typeof node === "object" && node !== null) b = this.baseOf.get(node) ?? b;
    }
    return { node, base: b };
  }
};
var SCHEMA_KEYWORDS = [
  "additionalProperties",
  "propertyNames",
  "contains",
  "not",
  "if",
  "then",
  "else",
  "unevaluatedProperties",
  "unevaluatedItems",
  "additionalItems",
  "contentSchema",
  "items"
];
var MAP_KEYWORDS = ["properties", "patternProperties", "$defs", "definitions", "dependentSchemas", "dependencies"];
var ARRAY_KEYWORDS = ["allOf", "anyOf", "oneOf", "prefixItems", "items"];
function isSchemaObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function resolveUri(ref, base) {
  try {
    return new URL(ref, base).href;
  } catch {
    return ref.startsWith("#") ? documentOf(base) + ref : ref;
  }
}
function documentOf(uri) {
  const hash = uri.indexOf("#");
  return hash < 0 ? uri : uri.slice(0, hash);
}

// ../agent/vendor/schema/src/shared.ts
function sharedRegex(source) {
  const hit = regexes.get(source)?.deref();
  if (hit !== void 0) return hit;
  let re;
  try {
    re = new RegExp(source, "u");
  } catch {
    re = new RegExp(source);
  }
  regexes.set(source, new WeakRef(re));
  regexCleanup.register(re, source);
  return re;
}
var regexes = /* @__PURE__ */ new Map();
var regexCleanup = new FinalizationRegistry((source) => {
  if (regexes.get(source)?.deref() === void 0) regexes.delete(source);
});

// ../agent/vendor/schema/src/coerce.ts
var Coercer = class {
  c;
  schema;
  /**
   * The (schema node, value) pairs pass 2 is converting through a re-entry point, as a stack. Conversion can enter
   * a node again with the same value only through a `$ref` or by wrapping a single value into an array (also for
   * schemas that cycle through shared JS objects): a recursive schema that meets a value no branch accepts would
   * convert it without end. A pair already on the stack (primitives by value, objects by reference) leaves the value
   * unchanged. Only those two points push, so schemas without references or wraps pay nothing.
   */
  entered = [];
  /** How often a re-entry was cut short in this coerce() call; results computed across one are not memoized. */
  cuts = 0;
  /**
   * Results of `$ref` targets by (node, value) within one coerce() call: a recursive union whose branches all
   * convert the same children (and all fail) would convert them once per branch, exponentially in the depth.
   */
  memo = void 0;
  constructor(compiler2, schema) {
    this.c = compiler2;
    this.schema = schema;
  }
  /** `value` coerced: a copy along the changed paths only, or `value` itself when nothing changes. */
  coerce(value) {
    const base = this.c.r.rootBase;
    const withoutNulls = this.dropOptionalNulls(value, this.schema, base);
    return this.coerceTypes(this.convertOnly(withoutNulls), this.schema, base);
  }
  /** Pass 2 alone, as TypeBox's `Value.Convert` (the TypeBox conformance tests run it). */
  convertOnly(value) {
    try {
      return this.convert(this.schema, this.c.r.rootBase, value);
    } finally {
      this.memo = void 0;
      this.cuts = 0;
    }
  }
  /** `node` converted for `value` at a re-entry point: unchanged when that pair is already being converted. */
  reenter(node, base, value, memoize) {
    const entered = this.entered;
    for (let i = 0; i < entered.length; i += 2) {
      if (entered[i] === node && Object.is(entered[i + 1], value)) {
        this.cuts++;
        return value;
      }
    }
    const memo = memoize ? this.memo?.get(node) : void 0;
    if (memo?.has(value)) return memo.get(value);
    const cuts = this.cuts;
    entered.push(node, value);
    let result;
    try {
      result = this.convert(node, base, value);
    } finally {
      entered.length -= 2;
    }
    if (memoize && this.cuts === cuts) {
      this.memo ??= /* @__PURE__ */ new Map();
      let values = this.memo.get(node);
      if (values === void 0) {
        values = /* @__PURE__ */ new Map();
        this.memo.set(node, values);
      }
      values.set(value, result);
    }
    return result;
  }
  /** Whether `value` passes the schema `node`; undefined when `node` cannot be compiled. */
  passes(node, base, value) {
    try {
      return this.c.check(node, this.baseOf(node, base))(value);
    } catch {
      return void 0;
    }
  }
  baseOf(node, base) {
    return isSchemaObject(node) ? this.c.r.baseFor(node, base) : base;
  }
  // ---------------------------------------------------------------------------------------------------------------
  // Pass 1: optional nulls
  // ---------------------------------------------------------------------------------------------------------------
  dropOptionalNulls(value, schema, base) {
    if (!isSchemaObject(schema)) return value;
    const b = this.baseOf(schema, base);
    if (Array.isArray(value)) {
      return mapItems(value, (item, i) => {
        const itemSchema = itemSchemaAt(schema, i);
        return itemSchema === void 0 ? item : this.dropOptionalNulls(item, itemSchema, b);
      });
    }
    if (!isPlainObject(value)) return value;
    const properties = isSchemaObject(schema.properties) ? schema.properties : {};
    const patterns = isSchemaObject(schema.patternProperties) ? Object.entries(schema.patternProperties).map(([pattern, item]) => [sharedRegex(pattern), item]) : [];
    const additional = isSchemaObject(schema.additionalProperties) ? schema.additionalProperties : void 0;
    if (patterns.length === 0 && additional === void 0 && !isSchemaObject(schema.properties)) return value;
    const required = new Set(Array.isArray(schema.required) ? schema.required : []);
    let out;
    const set = (key, next) => {
      if (next === (out ?? value)[key]) return;
      out ??= { ...value };
      out[key] = next;
    };
    for (const [key, property] of Object.entries(properties)) {
      if (!Object.hasOwn(value, key)) continue;
      const isRef = isSchemaObject(property) && typeof property.$ref === "string";
      if (value[key] === null && !required.has(key) && !isRef && this.passes(property, b, null) === false) {
        out ??= { ...value };
        delete out[key];
        continue;
      }
      set(key, this.dropOptionalNulls(value[key], property, b));
    }
    if (patterns.length > 0 || additional !== void 0) {
      for (const key of Object.keys(value)) {
        let matched = Object.hasOwn(properties, key);
        for (const [pattern, item] of patterns) {
          if (!pattern.test(key)) continue;
          matched = true;
          set(key, this.dropOptionalNulls((out ?? value)[key], item, b));
        }
        if (!matched && additional !== void 0) set(key, this.dropOptionalNulls(value[key], additional, b));
      }
    }
    return out ?? value;
  }
  // ---------------------------------------------------------------------------------------------------------------
  // Pass 2: TypeBox's conversion rules
  // ---------------------------------------------------------------------------------------------------------------
  convert(node, base, value) {
    if (!isSchemaObject(node)) return value;
    const b = this.baseOf(node, base);
    if (typeof node.$ref === "string") {
      let target;
      try {
        target = this.c.r.resolve(node.$ref, b);
      } catch {
        return value;
      }
      return isSchemaObject(target.node) ? this.reenter(target.node, target.base, value, true) : value;
    }
    return this.convertNode(node, b, value);
  }
  /** One schema node's conversion: its first keyword among `const`, `enum`, the unions, `allOf` and `type`. */
  convertNode(node, b, value) {
    if (Object.hasOwn(node, "const")) return convertLiteral(node.const, value);
    if (Array.isArray(node.enum)) return this.convertEnum(node, node.enum, b, value);
    if (Array.isArray(node.anyOf)) return this.convertUnion(node, node.anyOf, b, value);
    if (Array.isArray(node.oneOf)) return this.convertUnion(node, node.oneOf, b, value);
    if (Array.isArray(node.allOf)) {
      let next = value;
      for (const member of node.allOf) next = this.convert(member, b, next);
      return this.convertMembers(node, b, next);
    }
    switch (node.type) {
      case "string":
        return orValue(tryString(value), value);
      case "number":
        return orValue(tryNumber(value), value);
      case "integer": {
        const result = tryNumber(value);
        return result === void 0 ? value : Math.trunc(result.value);
      }
      case "boolean":
        return orValue(tryBoolean(value), value);
      case "null":
        return orValue(tryNull(value), value);
      case "bigint":
        return orValue(tryBigInt(value), value);
      case "undefined":
        return orValue(tryUndefined(value), value);
      case "array":
        return this.convertArray(node, b, value);
      case "object":
        return this.convertObject(node, b, value);
      case void 0:
        if (node.properties !== void 0 || node.patternProperties !== void 0) {
          return this.convertObject(node, b, value);
        }
        if (node.items !== void 0 || node.prefixItems !== void 0) return this.convertArray(node, b, value);
        return value;
      default:
        return value;
    }
  }
  /** An enum is a union of its values: a member stays, else the first value the input converts to. */
  convertEnum(node, values, base, value) {
    if (values.some((member) => member === value)) return value;
    for (const member of values) {
      const candidate = convertLiteral(member, value);
      if (candidate !== value && this.passes(node, base, candidate) === true) return candidate;
    }
    return value;
  }
  /**
   * A value one branch accepts stays; else the first branch's conversion that the whole union accepts. Branches are
   * converted in order and only until one is accepted, so a later recursive branch is not entered needlessly. A node
   * that also declares members (plain JSON Schema; TypeBox's never do) converts them into each candidate before it is
   * checked, so a branch is not discarded for a sibling property that is converted after it.
   */
  convertUnion(node, branches, base, value) {
    if (branches.some((branch) => this.passes(branch, base, value) === true))
      return this.convertMembers(node, base, value);
    for (const branch of branches) {
      const candidate = this.convertMembers(node, base, this.convert(branch, base, value));
      if (this.passes(node, base, candidate) === true) return candidate;
    }
    return this.convertMembers(node, base, value);
  }
  /** The object members of a union or intersection node, when it declares any. */
  convertMembers(node, base, value) {
    const declares = node.properties !== void 0 || node.patternProperties !== void 0 || node.additionalProperties !== void 0;
    return declares ? this.convertObject(node, base, value) : value;
  }
  convertArray(node, base, value) {
    const prefix = Array.isArray(node.items) ? node.items : Array.isArray(node.prefixItems) ? node.prefixItems : void 0;
    if (prefix !== void 0) {
      if (!Array.isArray(value)) return value;
      const rest = Array.isArray(node.items) ? void 0 : node.items;
      return mapItems(value, (item2, i) => {
        const schema = i < prefix.length ? prefix[i] : rest;
        return schema === void 0 ? item2 : this.convert(schema, base, item2);
      });
    }
    if (Array.isArray(value)) {
      return node.items === void 0 ? value : mapItems(value, (item2) => this.convert(node.items, base, item2));
    }
    const item = node.items;
    return [isSchemaObject(item) ? this.reenter(item, base, value, false) : value];
  }
  convertObject(node, base, value) {
    if (!isPlainObject(value)) return value;
    const properties = isSchemaObject(node.properties) ? node.properties : {};
    const patterns = isSchemaObject(node.patternProperties) ? Object.entries(node.patternProperties).map(([pattern, schema]) => [sharedRegex(pattern), schema]) : [];
    const additional = isSchemaObject(node.additionalProperties) ? node.additionalProperties : void 0;
    let out;
    for (const key of Object.keys(value)) {
      if (value[key] === void 0) continue;
      let next = value[key];
      let matched = Object.hasOwn(properties, key);
      if (matched) next = this.convert(properties[key], base, next);
      for (const [pattern, schema] of patterns) {
        if (!pattern.test(key)) continue;
        matched = true;
        next = this.convert(schema, base, next);
      }
      if (!matched && additional !== void 0) next = this.convert(additional, base, next);
      if (next !== value[key]) {
        out ??= { ...value };
        out[key] = next;
      }
    }
    return out ?? value;
  }
  // ---------------------------------------------------------------------------------------------------------------
  // Pass 3: primitive coercion by type
  // ---------------------------------------------------------------------------------------------------------------
  coerceTypes(value, schema, base) {
    if (!isSchemaObject(schema)) return value;
    const b = this.baseOf(schema, base);
    let next = value;
    if (Array.isArray(schema.allOf)) for (const member of schema.allOf) next = this.coerceTypes(next, member, b);
    if (Array.isArray(schema.anyOf)) next = this.coerceUnion(next, schema.anyOf, b);
    if (Array.isArray(schema.oneOf)) next = this.coerceUnion(next, schema.oneOf, b);
    const types = typesOf(schema);
    const matchesUnionMember = types.length > 1 && types.some((type) => matchesType(next, type));
    if (types.length > 0 && !matchesUnionMember) {
      for (const type of types) {
        const candidate = coercePrimitive(next, type);
        if (candidate !== next) {
          next = candidate;
          break;
        }
      }
    }
    if (types.includes("object") && isPlainObject(next)) next = this.coerceProperties(next, schema, b);
    if (types.includes("array") && Array.isArray(next)) next = this.coerceItems(next, schema, b);
    return next;
  }
  coerceUnion(value, branches, base) {
    for (const branch of branches) if (this.passes(branch, base, value) === true) return value;
    for (const branch of branches) {
      const coerced = this.coerceTypes(value, branch, base);
      if (this.passes(branch, base, coerced) === true) return coerced;
    }
    return value;
  }
  coerceProperties(value, schema, base) {
    const properties = isSchemaObject(schema.properties) ? schema.properties : {};
    const patterns = isSchemaObject(schema.patternProperties) ? Object.entries(schema.patternProperties).map(([pattern, item]) => [sharedRegex(pattern), item]) : [];
    const additional = isSchemaObject(schema.additionalProperties) ? schema.additionalProperties : void 0;
    let out;
    const set = (key, next) => {
      if (next === (out ?? value)[key]) return;
      out ??= { ...value };
      out[key] = next;
    };
    for (const [key, property] of Object.entries(properties)) {
      if (key in value) set(key, this.coerceTypes(value[key], property, base));
    }
    for (const key of Object.keys(value)) {
      let matched = Object.hasOwn(properties, key);
      for (const [pattern, item] of patterns) {
        if (!pattern.test(key)) continue;
        matched = true;
        set(key, this.coerceTypes((out ?? value)[key], item, base));
      }
      if (!matched && additional !== void 0) set(key, this.coerceTypes(value[key], additional, base));
    }
    return out ?? value;
  }
  coerceItems(value, schema, base) {
    return mapItems(value, (item, i) => {
      const itemSchema = itemSchemaAt(schema, i);
      return isSchemaObject(itemSchema) ? this.coerceTypes(item, itemSchema, base) : item;
    });
  }
};
function itemSchemaAt(schema, index) {
  if (Array.isArray(schema.items)) return schema.items[index];
  if (Array.isArray(schema.prefixItems) && index < schema.prefixItems.length) return schema.prefixItems[index];
  return schema.items;
}
function mapItems(items, map) {
  let out;
  for (let i = 0; i < items.length; i++) {
    const next = map(items[i], i);
    if (next === items[i]) continue;
    out ??= items.slice();
    out[i] = next;
  }
  return out ?? items;
}
function orValue(result, value) {
  return result === void 0 ? value : result.value;
}
function convertLiteral(literal, value) {
  if (literal === value) return value;
  const result = typeof literal === "string" ? tryString(value) : typeof literal === "number" ? tryNumber(value) : typeof literal === "boolean" ? tryBoolean(value) : typeof literal === "bigint" ? tryBigInt(value) : void 0;
  return result !== void 0 && result.value === literal ? result.value : value;
}
function tryString(value) {
  if (typeof value === "bigint" || typeof value === "boolean" || isFiniteNumber(value))
    return { value: String(value) };
  if (value === null) return { value: "null" };
  if (typeof value === "string") return { value };
  if (value === void 0) return { value: "" };
  return void 0;
}
var MAX_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
var MIN_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);
function tryNumber(value) {
  if (typeof value === "bigint")
    return value <= MAX_BIGINT && value >= MIN_BIGINT ? { value: Number(value) } : void 0;
  if (typeof value === "boolean") return { value: value ? 1 : 0 };
  if (isFiniteNumber(value)) return { value };
  if (value === null || value === void 0) return { value: 0 };
  if (typeof value !== "string") return void 0;
  const coerced = +value;
  if (Number.isFinite(coerced)) return { value: coerced };
  const lowercase = value.toLowerCase();
  if (lowercase === "false") return { value: 0 };
  if (lowercase === "true") return { value: 1 };
  const big = bigIntOfString(value);
  return big !== void 0 && big <= MAX_BIGINT && big >= MIN_BIGINT ? { value: Number(big) } : void 0;
}
function bigIntOfString(value) {
  if (/^-?(0|[1-9]\d*)n$/.test(value)) return BigInt(value.slice(0, -1));
  if (/^-?(0|[1-9]\d*)\.\d+$/.test(value)) return BigInt(value.split(".")[0]);
  if (/^-?(0|[1-9]\d*)$/.test(value)) return BigInt(value);
  return void 0;
}
function tryBigInt(value) {
  if (typeof value === "bigint") return { value };
  if (typeof value === "boolean") return { value: value ? 1n : 0n };
  if (isFiniteNumber(value)) return { value: BigInt(Math.trunc(value)) };
  if (value === null || value === void 0) return { value: 0n };
  if (typeof value !== "string") return void 0;
  const big = bigIntOfString(value);
  if (big !== void 0) return { value: big };
  const lowercase = value.toLowerCase();
  return lowercase === "false" ? { value: 0n } : lowercase === "true" ? { value: 1n } : void 0;
}
function tryUndefined(value) {
  if (value === void 0 || value === null || value === 0n || value === false || value === 0)
    return { value: void 0 };
  if (typeof value !== "string") return void 0;
  const lowercase = value.toLowerCase();
  return lowercase === "undefined" || lowercase === "null" || value === "" || value === "0" ? { value: void 0 } : void 0;
}
function tryBoolean(value) {
  if (typeof value === "bigint") return value === 0n ? { value: false } : value === 1n ? { value: true } : void 0;
  if (typeof value === "boolean") return { value };
  if (isFiniteNumber(value)) return value === 0 ? { value: false } : value === 1 ? { value: true } : void 0;
  if (value === null || value === void 0) return { value: false };
  if (typeof value !== "string") return void 0;
  const lowercase = value.toLowerCase();
  if (lowercase === "false" || value === "0") return { value: false };
  if (lowercase === "true" || value === "1") return { value: true };
  return void 0;
}
function tryNull(value) {
  if (typeof value === "bigint") return value === 0n ? { value: null } : void 0;
  if (typeof value === "boolean") return value === false ? { value: null } : void 0;
  if (isFiniteNumber(value)) return value === 0 ? { value: null } : void 0;
  if (value === null || value === void 0) return { value: null };
  if (typeof value !== "string") return void 0;
  const lowercase = value.toLowerCase();
  return lowercase === "undefined" || lowercase === "null" || value === "" || value === "0" ? { value: null } : void 0;
}
function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}
function typesOf(schema) {
  if (typeof schema.type === "string") return [schema.type];
  if (Array.isArray(schema.type)) return schema.type.filter((type) => typeof type === "string");
  return [];
}
function matchesType(value, type) {
  switch (type) {
    case "number":
      return Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "string":
      return typeof value === "string";
    case "null":
      return value === null;
    case "bigint":
      return typeof value === "bigint";
    case "undefined":
      return value === void 0;
    case "array":
      return Array.isArray(value);
    case "object":
      return isPlainObject(value);
    default:
      return false;
  }
}
function coercePrimitive(value, type) {
  switch (type) {
    case "number":
    case "integer": {
      if (value === null) return 0;
      if (typeof value === "string" && value.trim() !== "") {
        const parsed = Number(value);
        if (type === "number" ? Number.isFinite(parsed) : Number.isInteger(parsed)) return parsed;
      }
      if (typeof value === "boolean") return value ? 1 : 0;
      return value;
    }
    case "boolean":
      if (value === null) return false;
      if (value === "true" || value === 1) return true;
      if (value === "false" || value === 0) return false;
      return value;
    case "string":
      if (value === null) return "";
      if (typeof value === "number" || typeof value === "boolean") return String(value);
      return value;
    case "null":
      return value === "" || value === 0 || value === false ? null : value;
    default:
      return value;
  }
}
function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ../agent/vendor/schema/src/annotations.ts
function newAnnotations() {
  return { props: null, allProps: false, items: 0, allItems: false, indexes: null };
}
function merge(a, b) {
  if (b.props !== null) for (const k of b.props) addProp(a, k);
  a.allProps ||= b.allProps;
  if (b.items > a.items) a.items = b.items;
  a.allItems ||= b.allItems;
  if (b.indexes !== null) for (const i of b.indexes) addIndex(a, i);
}
function addProp(a, key) {
  if (a.props === null) a.props = /* @__PURE__ */ new Set();
  a.props.add(key);
}
function addIndex(a, index) {
  if (a.indexes === null) a.indexes = /* @__PURE__ */ new Set();
  a.indexes.add(index);
}
var ANNOTATING_TRUE = () => true;
var ANNOTATING_FALSE = () => false;
function indirectAnnotating(slot) {
  return (v, a) => slot.check(v, a);
}
function ignoreAnnotations(check) {
  return (v) => check(v);
}
function withFreshAnnotations(check) {
  return (v) => check(v, newAnnotations());
}
function scopedAnnotating(scope, uri, check) {
  return (v, a) => {
    scope.push(uri);
    const ok = check(v, a);
    scope.pop();
    return ok;
  };
}
function isolateAnnotations(check) {
  return (v, a) => {
    const b = newAnnotations();
    if (!check(v, b)) return false;
    merge(a, b);
    return true;
  };
}
function annotateAll(plain, parts) {
  return (v, a) => {
    if (!plain(v)) return false;
    for (let i = 0; i < parts.length; i++) if (!parts[i](v, a)) return false;
    return true;
  };
}
function annotateObject(props, patterns, additional) {
  const declared = new Set(props.map(([k]) => k));
  return (v, a) => {
    if (!isObject(v)) return true;
    const seen = [];
    for (const [k, check] of props) {
      if (!Object.hasOwn(v, k)) continue;
      if (!check(v[k])) return false;
      seen.push(k);
    }
    for (const k of Object.keys(v)) {
      let matched = declared.has(k);
      for (const [re, check] of patterns) {
        if (re.test(k)) {
          if (!check(v[k])) return false;
          matched = true;
          seen.push(k);
        }
      }
      if (!matched && additional !== void 0) {
        if (!additional(v[k])) return false;
        seen.push(k);
      }
    }
    for (const k of seen) addProp(a, k);
    return true;
  };
}
function annotateArray(prefix, rest, contains, minContains, maxContains) {
  return (v, a) => {
    if (!Array.isArray(v)) return true;
    const m = Math.min(v.length, prefix.length);
    for (let i = 0; i < m; i++) if (!prefix[i](v[i])) return false;
    if (rest !== void 0) {
      for (let i = prefix.length; i < v.length; i++) if (!rest(v[i])) return false;
      a.allItems = true;
    }
    if (m > a.items) a.items = m;
    if (contains !== void 0) {
      let n = 0;
      for (let i = 0; i < v.length; i++) {
        if (contains(v[i])) {
          n++;
          addIndex(a, i);
        }
      }
      if (n < minContains || n > maxContains) return false;
    }
    return true;
  };
}
function annotateAny(branches, exactlyOne) {
  return (v, a) => {
    let n = 0;
    for (const branch of branches) {
      const b = newAnnotations();
      if (branch(v, b)) {
        n++;
        merge(a, b);
      }
    }
    return exactlyOne ? n === 1 : n > 0;
  };
}
function annotateIf(cond, then, otherwise) {
  return (v, a) => {
    const b = newAnnotations();
    if (cond(v, b)) {
      merge(a, b);
      return then === void 0 || then(v, a);
    }
    return otherwise === void 0 || otherwise(v, a);
  };
}
function annotateDependent(key, check) {
  return (v, a) => !isObject(v) || !Object.hasOwn(v, key) || check(v, a);
}
function unevaluatedProperties(check) {
  return (v, a) => {
    if (!isObject(v) || a.allProps) return true;
    for (const k of Object.keys(v)) if (!(a.props?.has(k) ?? false) && !check(v[k])) return false;
    a.allProps = true;
    return true;
  };
}
function unevaluatedItems(check) {
  return (v, a) => {
    if (!Array.isArray(v) || a.allItems) return true;
    for (let i = a.items; i < v.length; i++) if (!(a.indexes?.has(i) ?? false) && !check(v[i])) return false;
    a.allItems = true;
    return true;
  };
}

// ../agent/vendor/schema/src/compiler.ts
var RESTART = Symbol("restart");
var Compiler = class {
  r;
  draft;
  formats;
  /** Whether checks track the dynamic scope (the schema has a bookended `$dynamicRef`). */
  dynamic;
  schema;
  scope;
  cache = /* @__PURE__ */ new Map();
  annotatingCache = /* @__PURE__ */ new Map();
  constructor(schema, options, dynamic) {
    this.schema = schema;
    this.r = new Resolver(schema, options);
    this.draft = this.r.draft;
    this.formats = options.formats;
    this.dynamic = dynamic;
    this.scope = [];
  }
  /** The check of the root schema. */
  root() {
    return this.check(this.schema, this.r.rootBase);
  }
  /** The check of a schema (cached by schema object; a recursive reference goes through an indirection). */
  check(node, base) {
    if (node === true) return ALWAYS;
    if (node === false) return NEVER;
    if (!isSchemaObject(node))
      throw new Error(`A schema must be an object or a boolean, got ${JSON.stringify(node)}`);
    const cached = this.cache.get(node);
    if (cached !== void 0) return cached;
    const bare = this.bareType(node);
    if (bare !== void 0) return bare;
    const slot = { check: void 0 };
    this.cache.set(node, indirect(slot));
    const check = this.build(node, this.r.baseFor(node, base));
    slot.check = check;
    this.cache.set(node, check);
    return check;
  }
  build(node, base) {
    if (this.draft === "7" && typeof node.$ref === "string") return this.ref(node.$ref, base);
    if (this.draft !== "7" && (node.unevaluatedProperties !== void 0 || node.unevaluatedItems !== void 0)) {
      return withFreshAnnotations(this.annotating(node, base));
    }
    const check = this.plain(node, base);
    return this.dynamic && this.r.isResource(node, base) ? scopedCheck(this.scope, base, check) : check;
  }
  /**
   * The module-level check of a schema that is only a `type` (with annotations), `ALWAYS` for one with no assertion
   * at all; undefined for every other schema. These are the most common subschemas and cost nothing to share.
   */
  bareType(node) {
    let type;
    for (const k in node) {
      if (k === "type") type = node.type;
      else if (!NEUTRAL_KEYWORDS.has(k)) return void 0;
    }
    if (type === void 0) return ALWAYS;
    return typeof type === "string" ? TYPE_CHECKS.get(type) : void 0;
  }
  /** Every keyword of `node`, not tracking annotations. */
  plain(node, base) {
    const parts = [];
    const types = node.type === void 0 ? void 0 : Array.isArray(node.type) ? node.type : [node.type];
    const single = types?.length === 1 ? types[0] : void 0;
    let typeInGroup = false;
    if (single === "bytes") {
      parts.push(bytesCheck(number(node.minLength) ?? 0, number(node.maxLength) ?? Number.POSITIVE_INFINITY));
      typeInGroup = true;
    } else {
      const string = this.stringGroup(node, single === "string");
      if (string !== void 0) parts.push(string);
      const numeric = single === "number" || single === "integer" || single === "bigint";
      const mode = single === "number" ? 1 : single === "integer" ? 2 : single === "bigint" ? 3 : 0;
      const number2 = this.numberGroup(node, mode);
      if (number2 !== void 0) parts.push(number2);
      const object = this.objectGroup(node, base, single === "object");
      if (object !== void 0) parts.push(object);
      const array = this.arrayGroup(node, base, single === "array");
      if (array !== void 0) parts.push(array);
      typeInGroup = single === "string" && string !== void 0 || numeric && number2 !== void 0 || single === "object" && object !== void 0 || single === "array" && array !== void 0;
    }
    if (types !== void 0 && !typeInGroup) parts.unshift(typeCheck(types));
    this.inPlace(node, base, parts);
    return and(parts);
  }
  // The keywords that apply to the value itself, whatever its type.
  inPlace(node, base, parts) {
    if (Array.isArray(node.enum)) parts.push(enumCheck(node.enum));
    if (Object.hasOwn(node, "const")) parts.push(constCheck(node.const));
    if (Array.isArray(node.allOf)) parts.push(and(node.allOf.map((s) => this.check(s, base))));
    if (Array.isArray(node.anyOf)) parts.push(this.union(node.anyOf, base, false));
    if (Array.isArray(node.oneOf)) parts.push(this.union(node.oneOf, base, true));
    if (node.not !== void 0) parts.push(notCheck(this.check(node.not, base)));
    if (node.if !== void 0 && (node.then !== void 0 || node.else !== void 0)) {
      const then = node.then === void 0 ? ALWAYS : this.check(node.then, base);
      const otherwise = node.else === void 0 ? ALWAYS : this.check(node.else, base);
      parts.push(ifCheck(this.check(node.if, base), then, otherwise));
    }
    if (typeof node.$ref === "string") parts.push(this.ref(node.$ref, base));
    if (this.draft !== "7" && typeof node.$dynamicRef === "string") {
      parts.push(this.dynamicRef(node.$dynamicRef, base));
    }
  }
  union(branches, base, exactlyOne) {
    const checks = () => branches.map((s) => this.check(s, base));
    return constUnion(branches, exactlyOne) ?? this.tagged(branches, base) ?? (exactlyOne ? oneCheck(checks()) : anyOf(checks()));
  }
  ref(ref, base) {
    const target = this.r.resolve(ref, base);
    const check = this.check(target.node, target.base);
    return this.dynamic && target.base !== base ? scopedCheck(this.scope, target.base, check) : check;
  }
  dynamicRef(ref, base) {
    const resolved = this.bookended(ref, base);
    if (resolved === void 0) return this.ref(ref, base);
    const { initial, name } = resolved;
    const fallback = this.check(initial.node, initial.base);
    const lookup = this.dynamicLookup(name, (node, b) => this.check(node, b));
    const scope = this.scope;
    return (v) => {
      for (let i = 0; i < scope.length; i++) {
        const check = lookup(scope[i]);
        if (check !== null) return check(v);
      }
      return fallback(v);
    };
  }
  /** The initial target and anchor name of a `$dynamicRef` that resolves dynamically, or undefined for a plain ref. */
  bookended(ref, base) {
    const initial = this.r.resolve(ref, base);
    const uri = resolveUri(ref, base);
    const name = uri.slice(documentOf(uri).length + 1);
    const anchored = isSchemaObject(initial.node) && initial.node.$dynamicAnchor === name;
    if (name === "" || name.startsWith("/") || !anchored) return void 0;
    if (!this.dynamic) throw RESTART;
    return { initial, name };
  }
  // Resolved at run time against the dynamic scope, so a schema with a bookended $dynamicRef keeps its compiler.
  dynamicLookup(name, compile2) {
    const found = /* @__PURE__ */ new Map();
    return (uri) => {
      const key = `${uri}#${name}`;
      let check = found.get(key);
      if (check === void 0) {
        const target = this.r.dynamicAnchors.get(key);
        check = target === void 0 ? null : compile2(target, this.r.baseOf.get(target) ?? uri);
        found.set(key, check);
      }
      return check;
    };
  }
  /** anyOf/oneOf whose branches are all objects with a distinct required const on one key: the tag picks the branch. */
  tagged(branches, base) {
    if (branches.length < 2) return void 0;
    const resolved = [];
    for (const branch of branches) {
      if (!isSchemaObject(branch)) return void 0;
      const ref = typeof branch.$ref === "string" && Object.keys(branch).length === 1 ? branch.$ref : void 0;
      const node = ref === void 0 ? branch : this.r.resolve(ref, this.r.baseFor(branch, base)).node;
      if (!isSchemaObject(node)) return void 0;
      resolved.push(node);
    }
    const first = resolved[0].properties;
    if (!isSchemaObject(first)) return void 0;
    for (const key of Object.keys(first)) {
      const tags = resolved.map((s) => tagOf(s, key));
      if (tags.some((t) => t === void 0) || new Set(tags).size !== tags.length) continue;
      return taggedCheck(
        key,
        tags,
        branches.map((s) => this.check(s, base))
      );
    }
    return void 0;
  }
  stringGroup(node, strict) {
    const min = number(node.minLength) ?? 0;
    const max = number(node.maxLength) ?? Number.POSITIVE_INFINITY;
    const re = typeof node.pattern === "string" ? sharedRegex(node.pattern) : void 0;
    const format = this.formats !== void 0 && typeof node.format === "string" && Object.hasOwn(this.formats, node.format) ? this.formats[node.format] : void 0;
    if (min === 0 && max === Number.POSITIVE_INFINITY && re === void 0 && format === void 0) return void 0;
    return stringCheck(strict, min, max, re, format);
  }
  numberGroup(node, mode) {
    const min = bound(node.minimum);
    const max = bound(node.maximum);
    const xmin = bound(node.exclusiveMinimum);
    const xmax = bound(node.exclusiveMaximum);
    const multipleOf = bound(node.multipleOf);
    if ([min, max, xmin, xmax, multipleOf].every((x) => x === void 0)) return void 0;
    const inf = Number.POSITIVE_INFINITY;
    return numberCheck(mode, min ?? -inf, max ?? inf, xmin ?? -inf, xmax ?? inf, multipleOf);
  }
  objectGroup(node, base, strict) {
    const onlyCore = OBJECT_EXTRAS.every((k) => node[k] === void 0);
    const core = this.objectCore(node, base, onlyCore ? strict ? GUARD_STRICT : GUARD_LOOSE : GUARD_NONE);
    if (core !== void 0 && onlyCore) return core;
    const parts = core === void 0 ? [] : [core];
    if (node.propertyNames !== void 0) parts.push(propertyNamesCheck(this.check(node.propertyNames, base)));
    const minProperties = number(node.minProperties);
    const maxProperties = number(node.maxProperties);
    if (minProperties !== void 0 || maxProperties !== void 0) {
      parts.push(propertyCountCheck(minProperties ?? 0, maxProperties ?? Number.POSITIVE_INFINITY));
    }
    const dependentRequired = [];
    const dependentSchemas = [];
    if (this.draft !== "7") {
      for (const [k, list] of entries(node.dependentRequired))
        if (Array.isArray(list)) dependentRequired.push([k, list]);
      for (const [k, s] of entries(node.dependentSchemas)) dependentSchemas.push([k, this.check(s, base)]);
    }
    for (const [k, d] of entries(node.dependencies)) {
      if (Array.isArray(d)) dependentRequired.push([k, d]);
      else dependentSchemas.push([k, this.check(d, base)]);
    }
    if (dependentRequired.length > 0) parts.push(dependentRequiredCheck(dependentRequired));
    if (dependentSchemas.length > 0) parts.push(dependentSchemasCheck(dependentSchemas));
    if (parts.length === 0) return strict ? IS_OBJECT : void 0;
    return guardObject(and(parts), strict);
  }
  objectCore(node, base, guard) {
    const properties = isSchemaObject(node.properties) ? node.properties : {};
    const required = Array.isArray(node.required) ? node.required.filter((k) => typeof k === "string") : [];
    const patterns = isSchemaObject(node.patternProperties) ? node.patternProperties : {};
    const additional = node.additionalProperties;
    const keys = Object.keys(properties);
    const patternKeys = Object.keys(patterns);
    if (keys.length + required.length + patternKeys.length === 0 && (additional === void 0 || additional === true)) {
      return void 0;
    }
    const entries2 = [];
    for (const k of keys) {
      const check = this.check(properties[k], base);
      const leaf2 = leafOf(check);
      const flags = (leaf2?.[0] ?? 0) | (required.includes(k) ? REQUIRED : 0) | (k in Object.prototype ? INHERITED : 0);
      entries2.push(k, leaf2 === void 0 ? check : leaf2[1], flags);
    }
    const extraRequired = required.filter((k) => !Object.hasOwn(properties, k));
    const pats = patternKeys.map((p) => [sharedRegex(p), this.check(patterns[p], base)]);
    const extra = additional === void 0 || additional === true ? void 0 : this.check(additional, base);
    if (pats.length === 0 && extraRequired.length === 0 && (extra === void 0 || additional === false)) {
      const requiredCount = keys.filter((k) => required.includes(k)).length;
      return declaredObject(entries2, requiredCount, additional === false, guard);
    }
    return openObject(entries2, keys, extraRequired, pats, extra, guard);
  }
  arrayGroup(node, base, strict) {
    let prefix = [];
    let rest;
    if (Array.isArray(node.items)) {
      prefix = node.items;
      rest = node.additionalItems;
    } else {
      if (this.draft !== "7" && Array.isArray(node.prefixItems)) prefix = node.prefixItems;
      rest = node.items;
    }
    const prefixChecks = prefix.map((s) => this.check(s, base));
    const restCheck = rest === void 0 || rest === true ? void 0 : this.check(rest, base);
    const minItems = number(node.minItems);
    const maxItems = number(node.maxItems);
    if (node.contains === void 0 && node.uniqueItems !== true && (prefixChecks.length > 0 || restCheck !== void 0)) {
      const guard = strict ? GUARD_STRICT : GUARD_LOOSE;
      return listCheck(guard, minItems ?? 0, maxItems ?? Number.POSITIVE_INFINITY, prefixChecks, restCheck);
    }
    const parts = [];
    if (prefixChecks.length > 0 || restCheck !== void 0) parts.push(itemsCheck(prefixChecks, restCheck));
    if (minItems !== void 0 || maxItems !== void 0) {
      parts.push(lengthCheck(minItems ?? 0, maxItems ?? Number.POSITIVE_INFINITY));
    }
    if (node.contains !== void 0) {
      const min = this.draft === "7" ? 1 : number(node.minContains) ?? 1;
      const max = this.draft === "7" ? Number.POSITIVE_INFINITY : number(node.maxContains) ?? Number.POSITIVE_INFINITY;
      parts.push(containsCheck(this.check(node.contains, base), min, max));
    }
    if (node.uniqueItems === true) parts.push(uniqueCheck);
    if (parts.length === 0) return strict ? IS_ARRAY : void 0;
    return guardArray(and(parts), strict);
  }
  /** The annotating check of a schema evaluated in place (only below `unevaluatedProperties`/`unevaluatedItems`). */
  annotating(node, base) {
    if (node === true) return ANNOTATING_TRUE;
    if (node === false) return ANNOTATING_FALSE;
    if (!isSchemaObject(node))
      throw new Error(`A schema must be an object or a boolean, got ${JSON.stringify(node)}`);
    const cached = this.annotatingCache.get(node);
    if (cached !== void 0) return cached;
    const slot = { check: void 0 };
    this.annotatingCache.set(node, indirectAnnotating(slot));
    const check = this.buildAnnotating(node, this.r.baseFor(node, base));
    slot.check = check;
    this.annotatingCache.set(node, check);
    return check;
  }
  buildAnnotating(node, base) {
    const rest = {};
    let annotates = false;
    for (const k of Object.keys(node)) {
      if (ANNOTATING.has(k)) annotates = true;
      else rest[k] = node[k];
    }
    const plain = this.plain(rest, base);
    const parts = [];
    if (annotates) this.annotatingParts(node, base, parts);
    const all = parts.length === 0 ? ignoreAnnotations(plain) : annotateAll(plain, parts);
    const own = node.unevaluatedProperties !== void 0 || node.unevaluatedItems !== void 0 ? isolateAnnotations(all) : all;
    return this.dynamic && this.r.isResource(node, base) ? scopedAnnotating(this.scope, base, own) : own;
  }
  annotatingParts(node, base, parts) {
    if (node.properties !== void 0 || node.patternProperties !== void 0 || node.additionalProperties !== void 0) {
      const props = entries(node.properties).map(([k, s]) => [k, this.check(s, base)]);
      const pats = entries(node.patternProperties).map(([p, s]) => [sharedRegex(p), this.check(s, base)]);
      const extra = node.additionalProperties === void 0 ? void 0 : this.check(node.additionalProperties, base);
      parts.push(annotateObject(props, pats, extra));
    }
    if (node.prefixItems !== void 0 || node.items !== void 0 || node.contains !== void 0) {
      const prefix = Array.isArray(node.prefixItems) ? node.prefixItems : Array.isArray(node.items) ? node.items : [];
      const rest = Array.isArray(node.items) ? node.additionalItems : node.items;
      parts.push(
        annotateArray(
          prefix.map((s) => this.check(s, base)),
          rest === void 0 ? void 0 : this.check(rest, base),
          node.contains === void 0 ? void 0 : this.check(node.contains, base),
          number(node.minContains) ?? 1,
          number(node.maxContains) ?? Number.POSITIVE_INFINITY
        )
      );
    }
    if (Array.isArray(node.allOf)) for (const s of node.allOf) parts.push(this.annotating(s, base));
    if (Array.isArray(node.anyOf))
      parts.push(
        annotateAny(
          node.anyOf.map((s) => this.annotating(s, base)),
          false
        )
      );
    if (Array.isArray(node.oneOf))
      parts.push(
        annotateAny(
          node.oneOf.map((s) => this.annotating(s, base)),
          true
        )
      );
    if (node.if !== void 0) {
      const then = node.then === void 0 ? void 0 : this.annotating(node.then, base);
      const otherwise = node.else === void 0 ? void 0 : this.annotating(node.else, base);
      parts.push(annotateIf(this.annotating(node.if, base), then, otherwise));
    }
    if (typeof node.$ref === "string") parts.push(this.annotatingRef(node.$ref, base));
    if (typeof node.$dynamicRef === "string") parts.push(this.annotatingDynamicRef(node.$dynamicRef, base));
    for (const [k, s] of entries(node.dependentSchemas)) parts.push(annotateDependent(k, this.annotating(s, base)));
    if (node.unevaluatedProperties !== void 0) {
      parts.push(unevaluatedProperties(this.check(node.unevaluatedProperties, base)));
    }
    if (node.unevaluatedItems !== void 0) parts.push(unevaluatedItems(this.check(node.unevaluatedItems, base)));
  }
  annotatingRef(ref, base) {
    const target = this.r.resolve(ref, base);
    const check = this.annotating(target.node, target.base);
    return this.dynamic && target.base !== base ? scopedAnnotating(this.scope, target.base, check) : check;
  }
  annotatingDynamicRef(ref, base) {
    const resolved = this.bookended(ref, base);
    if (resolved === void 0) return this.annotatingRef(ref, base);
    const { initial, name } = resolved;
    const fallback = this.annotating(initial.node, initial.base);
    const lookup = this.dynamicLookup(name, (node, b) => this.annotating(node, b));
    const scope = this.scope;
    return (v, a) => {
      for (let i = 0; i < scope.length; i++) {
        const check = lookup(scope[i]);
        if (check !== null) return check(v, a);
      }
      return fallback(v, a);
    };
  }
};
var NEUTRAL_KEYWORDS = /* @__PURE__ */ new Set([
  "$schema",
  "$comment",
  "title",
  "description",
  "default",
  "examples",
  "deprecated",
  "readOnly",
  "writeOnly",
  "$defs",
  "definitions",
  "contentEncoding",
  "contentMediaType",
  "minContains",
  "maxContains",
  "$vocabulary"
]);
var OBJECT_EXTRAS = [
  "propertyNames",
  "minProperties",
  "maxProperties",
  "dependentRequired",
  "dependentSchemas",
  "dependencies"
];
var ANNOTATING = /* @__PURE__ */ new Set([
  "properties",
  "patternProperties",
  "additionalProperties",
  "prefixItems",
  "items",
  "additionalItems",
  "contains",
  "minContains",
  "maxContains",
  "allOf",
  "anyOf",
  "oneOf",
  "if",
  "then",
  "else",
  "$ref",
  "$dynamicRef",
  "dependentSchemas",
  "unevaluatedProperties",
  "unevaluatedItems"
]);
function constUnion(branches, exactlyOne) {
  const values = [];
  for (const branch of branches) {
    if (!isSchemaObject(branch) || !Object.hasOwn(branch, "const")) return void 0;
    for (const k of Object.keys(branch)) if (k !== "const" && !NEUTRAL_KEYWORDS.has(k)) return void 0;
    if (typeof branch.const === "object" && branch.const !== null) return void 0;
    if (exactlyOne && values.includes(branch.const)) return void 0;
    values.push(branch.const);
  }
  return enumCheck(values);
}
function anyOf(checks) {
  const types = [];
  const rest = [];
  for (const check of checks) {
    const type = BARE_TYPES.get(check);
    if (type === void 0) rest.push(check);
    else types.push(type);
  }
  return types.length === 0 ? anyCheck(rest) : maskedAnyCheck(typeMask(types), rest);
}
var BARE_TYPES = new Map([...TYPE_CHECKS].map(([type, check]) => [check, type]));
function tagOf(branch, key) {
  const properties = branch.properties;
  if (branch.type !== "object" || !Array.isArray(branch.required) || !branch.required.includes(key)) return void 0;
  const tag = isSchemaObject(properties) ? properties[key] : void 0;
  if (!isSchemaObject(tag) || !Object.hasOwn(tag, "const")) return void 0;
  return typeof tag.const === "object" && tag.const !== null ? void 0 : tag.const;
}
function bound(value) {
  return typeof value === "number" || typeof value === "bigint" ? value : void 0;
}
function number(value) {
  return typeof value === "number" ? value : void 0;
}
function entries(value) {
  return isSchemaObject(value) ? Object.entries(value) : [];
}

// ../agent/vendor/schema/src/explain.ts
var Explainer = class {
  c;
  schema;
  /**
   * The errors of `$ref` targets for object values, within one errors() call: a recursive union explains each branch
   * to pick the one to blame, and every branch would explain the same children again, exponentially in the depth.
   */
  memo = void 0;
  constructor(compiler2, schema) {
    this.c = compiler2;
    this.schema = schema;
    compiler2.root();
  }
  /** The errors of `value`, at least one (`value` failed the check). */
  errors(value) {
    const out = [];
    try {
      this.walk(this.schema, this.c.r.rootBase, value, "", out);
    } finally {
      this.memo = void 0;
    }
    if (out.length === 0) out.push({ path: "", keyword: "schema", message: "invalid" });
    return out;
  }
  ok(node, base, v) {
    return this.c.check(node, base)(v);
  }
  // For $dynamicRef schemas this check runs outside the original dynamic scope, so their errors are approximate.
  walk(node, base, v, path16, out) {
    if (node === true) return;
    if (node === false) {
      out.push({ path: path16, keyword: "false", message: "no value is allowed here" });
      return;
    }
    if (!isSchemaObject(node)) return;
    const b = this.c.r.baseFor(node, base);
    if (this.ok(node, b, v)) return;
    const start = out.length;
    const push = (keyword, message, at = path16) => {
      out.push({ path: at, keyword, message });
    };
    if (this.c.draft === "7" && typeof node.$ref === "string") {
      this.walkRef(node.$ref, b, v, path16, out);
      return;
    }
    if (node.type !== void 0) {
      const types = Array.isArray(node.type) ? node.type : [node.type];
      const checks = types.map((t) => (typeof t === "string" ? TYPE_CHECKS.get(t) : void 0) ?? NEVER);
      if (!checks.some((check) => check(v))) {
        push("type", `expected ${types.join(" or ")}, got ${typeName(v)}`);
        return;
      }
    }
    if (Array.isArray(node.enum) && !enumCheck(node.enum)(v))
      push("enum", `expected one of ${listValues(node.enum)}`);
    if (Object.hasOwn(node, "const") && !constCheck(node.const)(v))
      push("const", `expected ${JSON.stringify(node.const)}`);
    if (typeof v === "string" && node.type !== "bytes") this.walkString(node, v, push);
    if (v instanceof Uint8Array && node.type === "bytes") this.walkBytes(node, v, push);
    if (typeof v === "number" || typeof v === "bigint") this.walkNumber(node, v, push);
    if (isObject(v)) this.walkObject(node, b, v, path16, out, push);
    if (Array.isArray(v)) this.walkArray(node, b, v, path16, out, push);
    if (Array.isArray(node.allOf)) for (const s of node.allOf) this.walk(s, b, v, path16, out);
    if (Array.isArray(node.anyOf)) this.walkUnion(node.anyOf, b, v, path16, out, false);
    if (Array.isArray(node.oneOf)) this.walkUnion(node.oneOf, b, v, path16, out, true);
    if (node.not !== void 0 && this.ok(node.not, b, v)) push("not", "must not match the schema in not");
    if (node.if !== void 0) {
      const branch = this.ok(node.if, b, v) ? node.then : node.else;
      if (branch !== void 0) this.walk(branch, b, v, path16, out);
    }
    if (typeof node.$ref === "string") this.walkRef(node.$ref, b, v, path16, out);
    if (out.length === start && (node.unevaluatedProperties !== void 0 || node.unevaluatedItems !== void 0)) {
      this.walkUnevaluated(node, b, v, path16, out);
    }
    if (out.length === start && typeof node.$dynamicRef === "string") {
      push("$dynamicRef", "does not match the dynamically referenced schema");
    }
  }
  walkRef(ref, base, v, path16, out) {
    const target = this.c.r.resolve(ref, base);
    if (target.node === false && this.c.r.isUnresolved(ref, base)) {
      out.push({ path: path16, keyword: "$ref", message: `unresolved reference ${ref}` });
      return;
    }
    if (!isSchemaObject(target.node) || typeof v !== "object" || v === null) {
      this.walk(target.node, target.base, v, path16, out);
      return;
    }
    this.memo ??= /* @__PURE__ */ new Map();
    let values = this.memo.get(target.node);
    const known = values?.get(v);
    if (known !== void 0 && known.path === path16) {
      out.push(...known.errors);
      return;
    }
    const errors = [];
    this.walk(target.node, target.base, v, path16, errors);
    if (values === void 0) {
      values = /* @__PURE__ */ new Map();
      this.memo.set(target.node, values);
    }
    values.set(v, { path: path16, errors });
    out.push(...errors);
  }
  walkString(node, v, push) {
    const n = codePoints(v);
    if (typeof node.minLength === "number" && n < node.minLength) {
      push("minLength", `expected at least ${node.minLength} characters`);
    }
    if (typeof node.maxLength === "number" && n > node.maxLength) {
      push("maxLength", `expected at most ${node.maxLength} characters`);
    }
    if (typeof node.pattern === "string" && !sharedRegex(node.pattern).test(v)) {
      push("pattern", `expected to match ${node.pattern}`);
    }
    const formats2 = this.c.formats;
    const format = formats2 !== void 0 && typeof node.format === "string" && Object.hasOwn(formats2, node.format) ? formats2[node.format] : void 0;
    if (format !== void 0 && !format(v)) push("format", `expected format ${node.format}`);
  }
  walkBytes(node, v, push) {
    if (typeof node.minLength === "number" && v.length < node.minLength) {
      push("minLength", `expected at least ${node.minLength} bytes`);
    }
    if (typeof node.maxLength === "number" && v.length > node.maxLength) {
      push("maxLength", `expected at most ${node.maxLength} bytes`);
    }
  }
  // Numbers and bigints alike: bounds of either kind compare with values of either kind.
  walkNumber(node, v, push) {
    const { minimum, maximum, exclusiveMinimum, exclusiveMaximum, multipleOf } = node;
    if (isBound(minimum) && v < minimum) push("minimum", `expected >= ${minimum}`);
    if (isBound(maximum) && v > maximum) push("maximum", `expected <= ${maximum}`);
    if (isBound(exclusiveMinimum) && v <= exclusiveMinimum)
      push("exclusiveMinimum", `expected > ${exclusiveMinimum}`);
    if (isBound(exclusiveMaximum) && v >= exclusiveMaximum)
      push("exclusiveMaximum", `expected < ${exclusiveMaximum}`);
    if (isBound(multipleOf) && !isMultiple(v, multipleOf)) push("multipleOf", `expected a multiple of ${multipleOf}`);
  }
  walkObject(node, b, v, path16, out, push) {
    const properties = isSchemaObject(node.properties) ? node.properties : {};
    const required = Array.isArray(node.required) ? node.required : [];
    for (const k of required) {
      if (typeof k !== "string") continue;
      const accepted = v[k] === void 0 && Object.hasOwn(properties, k) && this.ok(properties[k], b, void 0);
      if (!Object.hasOwn(v, k) || v[k] === void 0 && !accepted) push("required", "missing", pointer(path16, k));
    }
    for (const k of Object.keys(properties)) {
      if (Object.hasOwn(v, k) && v[k] !== void 0) this.walk(properties[k], b, v[k], pointer(path16, k), out);
    }
    const patterns = isSchemaObject(node.patternProperties) ? Object.entries(node.patternProperties) : [];
    for (const k of Object.keys(v)) {
      let matched = Object.hasOwn(properties, k);
      for (const [p, s] of patterns) {
        if (sharedRegex(p).test(k)) {
          matched = true;
          this.walk(s, b, v[k], pointer(path16, k), out);
        }
      }
      if (!matched && node.additionalProperties !== void 0) {
        if (node.additionalProperties === false) push("additionalProperties", "unknown field", pointer(path16, k));
        else this.walk(node.additionalProperties, b, v[k], pointer(path16, k), out);
      }
      if (node.propertyNames !== void 0 && !this.ok(node.propertyNames, b, k)) {
        push("propertyNames", "invalid property name", pointer(path16, k));
      }
    }
    const count = Object.keys(v).length;
    if (typeof node.minProperties === "number" && count < node.minProperties) {
      push("minProperties", `expected at least ${node.minProperties} properties`);
    }
    if (typeof node.maxProperties === "number" && count > node.maxProperties) {
      push("maxProperties", `expected at most ${node.maxProperties} properties`);
    }
    const dependencies = {
      ...this.c.draft === "7" || !isSchemaObject(node.dependentRequired) ? {} : node.dependentRequired,
      ...isSchemaObject(node.dependencies) ? node.dependencies : {}
    };
    for (const [k, d] of Object.entries(dependencies)) {
      if (!Object.hasOwn(v, k)) continue;
      if (!Array.isArray(d)) this.walk(d, b, v, path16, out);
      else
        for (const r of d)
          if (!Object.hasOwn(v, r)) push("dependentRequired", `required when ${k} is present`, pointer(path16, r));
    }
    if (this.c.draft !== "7" && isSchemaObject(node.dependentSchemas)) {
      for (const [k, s] of Object.entries(node.dependentSchemas))
        if (Object.hasOwn(v, k)) this.walk(s, b, v, path16, out);
    }
  }
  walkArray(node, b, v, path16, out, push) {
    let prefix = [];
    let rest;
    if (Array.isArray(node.items)) {
      prefix = node.items;
      rest = node.additionalItems;
    } else {
      if (this.c.draft !== "7" && Array.isArray(node.prefixItems)) prefix = node.prefixItems;
      rest = node.items;
    }
    for (let i = 0; i < v.length; i++) {
      const s = i < prefix.length ? prefix[i] : rest;
      if (s !== void 0) this.walk(s, b, v[i], `${path16}/${i}`, out);
    }
    if (typeof node.minItems === "number" && v.length < node.minItems) {
      push("minItems", `expected at least ${node.minItems} items`);
    }
    if (typeof node.maxItems === "number" && v.length > node.maxItems) {
      push("maxItems", `expected at most ${node.maxItems} items`);
    }
    if (node.uniqueItems === true && !uniqueCheck(v)) push("uniqueItems", "expected unique items");
    if (node.contains !== void 0) {
      const draft7 = this.c.draft === "7";
      const min = draft7 || typeof node.minContains !== "number" ? 1 : node.minContains;
      const max = draft7 || typeof node.maxContains !== "number" ? Number.POSITIVE_INFINITY : node.maxContains;
      if (!containsCheck(this.c.check(node.contains, b), min, max)(v)) {
        push("contains", containsMessage(min, max));
      }
    }
  }
  walkUnion(branches, b, v, path16, out, exactlyOne) {
    const matches = branches.filter((s) => this.ok(s, b, v)).length;
    if (matches === 1 || !exactlyOne && matches > 0) return;
    const keyword = exactlyOne ? "oneOf" : "anyOf";
    if (matches > 1) {
      out.push({ path: path16, keyword, message: "matches more than one alternative" });
      return;
    }
    const tag = this.tagOf(branches, b);
    if (tag !== void 0 && isObject(v)) {
      const i = tag.values.indexOf(v[tag.key]);
      if (i < 0)
        out.push({
          path: pointer(path16, tag.key),
          keyword,
          message: `expected one of ${listValues(tag.values)}`
        });
      else this.walk(branches[i], b, v, path16, out);
      return;
    }
    let best;
    for (const s of branches) {
      const errors = [];
      this.walk(s, b, v, path16, errors);
      if (errors.length === 0) continue;
      const declared = isObject(v) ? this.declaredKeys(s, b, v) : 0;
      const better = best === void 0 || declared > best.declared || declared === best.declared && errors[0].path.length > best.errors[0].path.length;
      if (better) best = { errors, declared };
    }
    out.push(...best?.errors ?? [{ path: path16, keyword, message: "matches no alternative" }]);
  }
  /** How many of the keys of `v` the branch `s` (through a `$ref`) declares in `properties`. */
  declaredKeys(s, b, v) {
    const node = isSchemaObject(s) && typeof s.$ref === "string" ? this.c.r.resolve(s.$ref, this.c.r.baseFor(s, b)).node : s;
    const properties = isSchemaObject(node) && isSchemaObject(node.properties) ? node.properties : {};
    return Object.keys(v).filter((k) => Object.hasOwn(properties, k)).length;
  }
  tagOf(branches, b) {
    const resolved = branches.map(
      (s) => isSchemaObject(s) && typeof s.$ref === "string" ? this.c.r.resolve(s.$ref, this.c.r.baseFor(s, b)).node : s
    );
    const first = resolved[0];
    if (!isSchemaObject(first) || !isSchemaObject(first.properties)) return void 0;
    for (const key of Object.keys(first.properties)) {
      const values = resolved.map((s) => {
        const tag = isSchemaObject(s) && isSchemaObject(s.properties) ? s.properties[key] : void 0;
        return isSchemaObject(tag) ? tag.const : void 0;
      });
      const primitive = values.every((x) => x !== void 0 && (typeof x !== "object" || x === null));
      if (primitive && new Set(values).size === values.length) return { key, values };
    }
    return void 0;
  }
  walkUnevaluated(node, b, v, path16, out) {
    const { unevaluatedProperties: unevaluatedProperties2, unevaluatedItems: unevaluatedItems2, $id: _id, ...rest } = node;
    const a = newAnnotations();
    this.c.annotating(rest, b)(v, a);
    if (isObject(v) && unevaluatedProperties2 !== void 0 && !a.allProps) {
      for (const k of Object.keys(v)) {
        if (a.props?.has(k)) continue;
        if (unevaluatedProperties2 === false) {
          out.push({ path: pointer(path16, k), keyword: "unevaluatedProperties", message: "unknown field" });
        } else this.walk(unevaluatedProperties2, b, v[k], pointer(path16, k), out);
      }
    }
    if (Array.isArray(v) && unevaluatedItems2 !== void 0 && !a.allItems) {
      for (let i = a.items; i < v.length; i++) {
        if (a.indexes?.has(i)) continue;
        if (unevaluatedItems2 === false) {
          out.push({ path: `${path16}/${i}`, keyword: "unevaluatedItems", message: "unexpected item" });
        } else this.walk(unevaluatedItems2, b, v[i], `${path16}/${i}`, out);
      }
    }
  }
};
var LISTED_VALUES = 20;
function listValues(values) {
  if (values.length <= LISTED_VALUES) return JSON.stringify(values);
  const listed = JSON.stringify(values.slice(0, LISTED_VALUES));
  return `${listed.slice(0, -1)}, ... and ${values.length - LISTED_VALUES} more]`;
}
function containsMessage(min, max) {
  if (max === Number.POSITIVE_INFINITY) return `expected at least ${min} matching ${min === 1 ? "item" : "items"}`;
  if (min === 0) return `expected at most ${max} matching ${max === 1 ? "item" : "items"}`;
  return `expected between ${min} and ${max} matching items`;
}
function isBound(value) {
  return typeof value === "number" || typeof value === "bigint";
}
function pointer(path16, key) {
  return `${path16}/${String(key).replace(/~/g, "~0").replace(/\//g, "~1")}`;
}
function typeName(v) {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (v instanceof Uint8Array) return "bytes";
  if (typeof v === "bigint") return "bigint";
  if (typeof v === "number" && Number.isInteger(v)) return "integer";
  if (typeof v === "number" && !Number.isFinite(v)) return String(v);
  return typeof v;
}

// ../agent/vendor/schema/src/validator.ts
function compile(schema, options = NO_OPTIONS) {
  const check = compileCheck(schema, options);
  return options.coerce === true ? new CoercingValidator(schema, options, check) : new Validator(schema, options, check);
}
var NO_OPTIONS = Object.freeze({});
var Validator = class {
  /** Whether `value` is valid. A plain function: it may be passed around without its validator. */
  check;
  schema;
  options;
  explainer = void 0;
  constructor(schema, options, check) {
    this.check = check;
    this.schema = schema;
    this.options = options;
  }
  /**
   * Why `value` is invalid: one error per failing keyword, `[]` when it is valid. Built on the first failure and
   * kept, so a validator whose values always pass never pays for it.
   */
  errors(value) {
    if (this.check(value)) return [];
    this.explainer ??= new Explainer(compiler(this.schema, this.options), this.schema);
    return this.explainer.errors(value);
  }
  /**
   * `value` itself when it is valid, else its errors: check() and errors() in one result, without coercion.
   *
   * Not TypeBox's `Value.Parse`, which also clones, fills defaults, converts and strips undeclared properties before
   * it checks. This only checks: the strict replacement where `Value.Parse` is used to validate (its other steps
   * change nothing for a valid value of a schema without defaults or extra properties). Use `parse()` with
   * `coerce: true` for conversion.
   */
  validate(value) {
    return this.check(value) ? { ok: true, value } : { ok: false, errors: this.errors(value) };
  }
};
var CoercingValidator = class extends Validator {
  coercer = void 0;
  /**
   * `value` coerced towards the schema: numeric strings to numbers, `"true"` to `true`, a single value to a one-item
   * array, an optional `null` dropped, the first union branch the value converts to (the README lists every rule).
   * Only the changed paths are copied; `value` comes back itself when nothing changes, and is never modified. Values
   * that cannot be coerced stay as they are. The rules are built on the first call.
   */
  coerce(value) {
    this.coercer ??= new Coercer(compiler(this.schema, this.options), this.schema);
    return this.coercer.coerce(value);
  }
  /** Coerces `value`, then checks it: the coerced value when it is valid, else its errors. */
  parse(value) {
    return this.validate(this.coerce(value));
  }
};
function compileCheck(schema, options) {
  return compiler(schema, options).root();
}
function compiler(schema, options) {
  const plain = new Compiler(schema, options, false);
  try {
    plain.root();
    return plain;
  } catch (error) {
    if (error !== RESTART) throw error;
    return new Compiler(schema, options, true);
  }
}

// ../agent/vendor/schema/src/formats/typebox/date.ts
var DAYS = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
var DATE = /^(\d\d\d\d)-(\d\d)-(\d\d)$/;
function IsLeapYear(year) {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}
function IsDate(value) {
  const matches = DATE.exec(value);
  if (!matches) return false;
  const year = +matches[1];
  const month = +matches[2];
  const day = +matches[3];
  return month >= 1 && month <= 12 && day >= 1 && day <= (month === 2 && IsLeapYear(year) ? 29 : DAYS[month]);
}

// ../agent/vendor/schema/src/formats/typebox/time.ts
var TIME = /^(\d\d):(\d\d):(\d\d)(?:\.\d+)?(?:([Zz])|([+-])(\d\d):(\d\d))?$/;
function IsTime(value, strictTimeZone = true) {
  const matches = TIME.exec(value);
  if (!matches) return false;
  if (strictTimeZone && !matches[4] && !matches[5]) return false;
  const hr = +matches[1];
  const min = +matches[2];
  const sec = +matches[3];
  if (hr > 23 || min > 59 || sec > 60) return false;
  if (matches[5]) {
    const tzH2 = +matches[6];
    const tzM2 = +matches[7];
    if (tzH2 > 23 || tzM2 > 59) return false;
  }
  if (sec < 60) return true;
  const tzSign = matches[5] === "-" ? -1 : 1;
  const tzH = +(matches[6] || 0);
  const tzM = +(matches[7] || 0);
  const totalUtcMin = hr * 60 + min - tzSign * (tzH * 60 + tzM);
  return (totalUtcMin % 1440 + 1440) % 1440 === 1439;
}

// ../agent/vendor/schema/src/formats/typebox/date_time.ts
function IsDateTime(value) {
  const dateTime = value.split(/T/i);
  return dateTime.length === 2 && IsDate(dateTime[0]) && IsTime(dateTime[1]);
}

// ../agent/vendor/schema/src/formats/typebox/duration.ts
var Duration = /^P((\d+Y(\d+M(\d+D)?)?|\d+M(\d+D)?|\d+D)(T(\d+H(\d+M(\d+S)?)?|\d+M(\d+S)?|\d+S))?|T(\d+H(\d+M(\d+S)?)?|\d+M(\d+S)?|\d+S)|\d+W)$/;
function IsDuration(value) {
  return Duration.test(value);
}

// ../agent/vendor/schema/src/formats/typebox/email.ts
var Email = /^(?:[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*|"(?:[^"\\]|\\[\x20-\x7e])*")@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*|\[(?:IPv6:[a-f0-9:]+|(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])(?:\.(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])){3})\])$/i;
function IsEmail(value) {
  return Email.test(value);
}

// ../agent/vendor/schema/src/formats/typebox/idna/pattern/pattern.ts
var RE_RULE_HYPHEN_PLACEMENT = /^(?!-).*(?<!-)$/;
var RE_RULE_NOT_RESERVED_ACE = /^(?!..--)/;
var RE_ASCII_LDH = /^[a-zA-Z0-9-]*$/;
var RE_ASCII = new RegExp("^\\p{ASCII}*$", "u");
var RE_NON_ASCII = /[^\p{ASCII}]/u;
var RE_ASCII_DIGIT = /[0-9]/;
var RE_ARABIC_INDIC_DIGIT = /[\u{0660}-\u{0669}]/u;
var RE_EXT_ARABIC_INDIC_DIGIT = /[\u{06f0}-\u{06f9}]/u;
var RE_COMMON_SEPARATOR = /[\u{002e}\u{002c}\u{003a}\u{002f}]/u;
var RE_EUROPEAN_SEPARATOR = /[\u{002d}\u{002b}]/u;
var RE_MARK_NONSPACING = new RegExp("\\p{Mn}", "u");
var RE_MARK_SPACING_COMBINING = new RegExp("\\p{Mc}", "u");
var RE_MARK_ENCLOSING = new RegExp("\\p{Me}", "u");
var RE_COMBINING_MARK = /[\p{Mn}\p{Mc}\p{Me}]/u;
var RE_LETTER = new RegExp("\\p{L}", "u");
var RE_NUMBER_DECIMAL = new RegExp("\\p{Nd}", "u");
var RE_SCRIPT_GREEK = new RegExp("\\p{Script=Greek}", "u");
var RE_SCRIPT_HEBREW = new RegExp("\\p{Script=Hebrew}", "u");
var RE_SCRIPT_JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
var RE_SCRIPT_ARABIC_LETTER = /[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Mandaic}]/u;
var RE_VIRAMA = /[\u{094d}\u{09cd}\u{0a4d}\u{0acd}\u{0b4d}\u{0bcd}\u{0c4d}\u{0ccd}\u{0d3b}\u{0d3c}\u{0d4d}\u{0dca}\u{1b44}\u{1baa}\u{1bab}\u{a9c0}\u{11046}\u{1107f}\u{110b9}\u{11133}\u{11134}\u{111c0}\u{11235}\u{1134d}\u{11442}\u{114c2}\u{115bf}\u{1163f}\u{116b6}\u{11c3f}\u{11d44}\u{11d45}]/u;
var RE_RFC5892_DISALLOWED = /[\u{0640}\u{07fa}\u{302e}\u{302f}\u{3031}\u{3032}\u{3033}\u{3034}\u{3035}\u{303b}]/u;
var RE_CONTEXTO_EXCEPTIONS = /[\u{00b7}\u{0375}\u{05f3}\u{05f4}\u{200c}\u{200d}\u{30fb}]/u;
var RE_PVALID_EXCEPTIONS = /[\u{00df}\u{03c2}\u{06fd}\u{06fe}\u{0f0b}\u{3007}]/u;
var RE_EUROPEAN_NUMBER = new RegExp(
  [RE_ASCII_DIGIT, RE_EXT_ARABIC_INDIC_DIGIT].map((regexp) => regexp.source).join("|"),
  "u"
);
var RE_PERMITTED_CATEGORY = new RegExp(
  [
    RE_LETTER,
    RE_EUROPEAN_SEPARATOR,
    RE_COMMON_SEPARATOR,
    RE_NUMBER_DECIMAL,
    RE_MARK_NONSPACING,
    RE_MARK_SPACING_COMBINING,
    RE_CONTEXTO_EXCEPTIONS,
    RE_PVALID_EXCEPTIONS
  ].map((regexp) => regexp.source).join("|"),
  "u"
);

// ../agent/vendor/schema/src/formats/typebox/idna/label/ascii.ts
function IsAsciiLabel(value) {
  return RE_RULE_HYPHEN_PLACEMENT.test(value) && RE_RULE_NOT_RESERVED_ACE.test(value) && RE_ASCII_LDH.test(value);
}

// ../agent/vendor/schema/src/formats/typebox/idna/format/puny.ts
var PUNYCODE_BASE = 36;
var PUNYCODE_TMIN = 1;
var PUNYCODE_TMAX = 26;
var PUNYCODE_SKEW = 38;
var PUNYCODE_DAMP = 700;
var PUNYCODE_INITIAL_BIAS = 72;
var PUNYCODE_INITIAL_N = 128;
function ThrowDontCare() {
  throw null;
}
function IsAcePrefixed(value) {
  return value.toLowerCase().startsWith("xn--");
}
function Adapt(delta, numPoints, firstTime) {
  delta = firstTime ? Math.floor(delta / PUNYCODE_DAMP) : delta >> 1;
  delta += Math.floor(delta / numPoints);
  let k = 0;
  while (delta > (PUNYCODE_BASE - PUNYCODE_TMIN) * PUNYCODE_TMAX >> 1) {
    delta = Math.floor(delta / (PUNYCODE_BASE - PUNYCODE_TMIN));
    k += PUNYCODE_BASE;
  }
  return k + Math.floor((PUNYCODE_BASE - PUNYCODE_TMIN + 1) * delta / (delta + PUNYCODE_SKEW));
}
function Decode(value) {
  const output = [];
  let n = PUNYCODE_INITIAL_N;
  let i = 0;
  let bias = PUNYCODE_INITIAL_BIAS;
  const delimIdx = value.lastIndexOf("-");
  if (delimIdx > 0) {
    for (let j = 0; j < delimIdx; j++) {
      const cp = value.charCodeAt(j);
      if (cp >= 128) ThrowDontCare();
      output.push(cp);
    }
  }
  let inIdx = delimIdx < 0 ? 0 : delimIdx + 1;
  while (inIdx < value.length) {
    const oldi = i;
    let w = 1;
    let k = PUNYCODE_BASE;
    while (true) {
      if (inIdx >= value.length) ThrowDontCare();
      const ch = value.charCodeAt(inIdx++);
      let digit;
      if (ch >= 97 && ch <= 122)
        digit = ch - 97;
      else if (ch >= 48 && ch <= 57)
        digit = ch - 48 + 26;
      else ThrowDontCare();
      i += digit * w;
      const t = k <= bias ? PUNYCODE_TMIN : k >= bias + PUNYCODE_TMAX ? PUNYCODE_TMAX : k - bias;
      if (digit < t) break;
      w *= PUNYCODE_BASE - t;
      k += PUNYCODE_BASE;
    }
    const outLen = output.length + 1;
    bias = Adapt(i - oldi, outLen, oldi === 0);
    n += Math.floor(i / outLen);
    i %= outLen;
    output.splice(i, 0, n);
    i++;
  }
  return String.fromCodePoint(...output);
}
function DigitToChar(digit) {
  return digit < 26 ? String.fromCharCode(digit + 97) : String.fromCharCode(digit - 26 + 48);
}
var RE_REPLACE_NON_ASCII = new RegExp(RE_NON_ASCII.source, "gu");
function Encode(input) {
  const basic = input.replace(RE_REPLACE_NON_ASCII, "");
  const basicLength = basic.length;
  const result = basicLength > 0 ? [basic, "-"] : [];
  const codePoints2 = Array.from(input, (char) => char.codePointAt(0));
  let n = PUNYCODE_INITIAL_N;
  let delta = 0;
  let bias = PUNYCODE_INITIAL_BIAS;
  let handledCPCount = basicLength;
  while (handledCPCount < codePoints2.length) {
    let m = Infinity;
    for (const cp of codePoints2) {
      if (cp >= n && cp < m) m = cp;
    }
    delta += (m - n) * (handledCPCount + 1);
    n = m;
    for (const cp of codePoints2) {
      if (cp < n) delta++;
      if (cp === n) {
        let q = delta;
        for (let k = PUNYCODE_BASE; ; k += PUNYCODE_BASE) {
          const t = k <= bias ? PUNYCODE_TMIN : k >= bias + PUNYCODE_TMAX ? PUNYCODE_TMAX : k - bias;
          if (q < t) break;
          const digit = t + (q - t) % (PUNYCODE_BASE - t);
          result.push(DigitToChar(digit));
          q = Math.floor((q - t) / (PUNYCODE_BASE - t));
        }
        result.push(DigitToChar(q));
        bias = Adapt(delta, handledCPCount + 1, handledCPCount === basicLength);
        delta = 0;
        handledCPCount++;
      }
    }
    delta++;
    n++;
  }
  return result.join("");
}

// ../agent/vendor/schema/src/formats/typebox/idna/format/bidi.ts
var RE_RTL_ALLOWED = /^(?:R|AL|AN|EN|ES|CS|ET|ON|BN|NSM)$/;
var RE_LTR_ALLOWED = /^(?:L|EN|ES|CS|ET|ON|BN|NSM)$/;
var RE_RTL_CLASSES = /^(?:R|AL|AN)$/;
function HasBidiChars(value) {
  if (IsAcePrefixed(value)) {
    try {
      return HasRightToLeftCharacters(Decode(value.slice(4).toLowerCase()));
    } catch {
      return false;
    }
  }
  return HasRightToLeftCharacters(value);
}
function GetBidiClass(codePoint) {
  const char = String.fromCodePoint(codePoint);
  return RE_EUROPEAN_NUMBER.test(char) ? "EN" : RE_ARABIC_INDIC_DIGIT.test(char) ? "AN" : (
    // Pattern.RE_EUROPEAN_SEPARATOR.test(char) ? 'ES' : // (no-spec-coverage)
    // Pattern.RE_COMMON_SEPARATOR.test(char) ? 'CS' : // (no-spec-coverage)
    RE_MARK_NONSPACING.test(char) ? "NSM" : RE_SCRIPT_HEBREW.test(char) ? "R" : RE_SCRIPT_ARABIC_LETTER.test(char) ? "AL" : RE_LETTER.test(char) ? "L" : "ON"
  );
}
function HasRightToLeftCharacters(value) {
  for (const ch of value) if (RE_RTL_CLASSES.test(GetBidiClass(ch.codePointAt(0)))) return true;
  return false;
}
function SatisfiesBidiRule(value) {
  let isRtl = false;
  let allowed = RE_LTR_ALLOWED;
  let sawEN = false;
  let sawAN = false;
  let isFirst = true;
  for (const ch of value) {
    const bidiClass = GetBidiClass(ch.codePointAt(0));
    if (isFirst) {
      if (bidiClass !== "L" && bidiClass !== "R" && bidiClass !== "AL") return false;
      isRtl = bidiClass === "R" || bidiClass === "AL";
      allowed = isRtl ? RE_RTL_ALLOWED : RE_LTR_ALLOWED;
      isFirst = false;
    }
    if (!allowed.test(bidiClass)) return false;
    if (bidiClass === "EN") sawEN = true;
    else if (bidiClass === "AN") sawAN = true;
  }
  if (isRtl && sawEN && sawAN) return false;
  return true;
}

// ../agent/vendor/schema/src/formats/typebox/idna/label/unicode.ts
function ExceedsMaxALabelLength(value) {
  return RE_NON_ASCII.test(value) && Encode(value).length + 4 > 63;
}
function HasInvalidHyphens(chars) {
  if (chars[0] === "-" || chars[chars.length - 1] === "-") return true;
  return chars.slice(2).join("").startsWith("--");
}
function IsUnicodeLabel(value) {
  if (ExceedsMaxALabelLength(value)) return false;
  if (HasRightToLeftCharacters(value) && !SatisfiesBidiRule(value)) return false;
  const chars = [...value];
  const codePoints2 = chars.map((c) => c.codePointAt(0));
  const length = codePoints2.length;
  if (HasInvalidHyphens(chars)) return false;
  if (RE_COMBINING_MARK.test(chars[0])) return false;
  let hasJapanese = false;
  for (let i = 0; i < length; i++) {
    const codePoint = codePoints2[i];
    const char = chars[i];
    if (RE_RFC5892_DISALLOWED.test(char)) return false;
    if (!RE_PERMITTED_CATEGORY.test(char)) return false;
    if (RE_SCRIPT_JAPANESE.test(char)) hasJapanese = true;
    const prev = codePoints2[i - 1], next = codePoints2[i + 1];
    switch (codePoint) {
      case 183:
        if (prev !== 108 || next !== 108) return false;
        break;
      // MIDDLE DOT (Catalan)
      case 885:
        if (!next || !RE_SCRIPT_GREEK.test(chars[i + 1])) return false;
        break;
      // Greek KERAIA
      case 1523:
      case 1524:
        if (!prev || !RE_SCRIPT_HEBREW.test(chars[i - 1])) return false;
        break;
      // Hebrew GERESH
      case 8204:
        if (!prev || prev < 128 && !RE_VIRAMA.test(chars[i - 1])) return false;
        break;
      case 8205:
        if (!prev || !RE_VIRAMA.test(chars[i - 1])) return false;
        break;
      case 12539:
        break;
    }
  }
  if (value.includes("\u30FB") && !hasJapanese) return false;
  return true;
}

// ../agent/vendor/schema/src/formats/typebox/idna/label/puny.ts
function IsPunyLabel(value) {
  if (!IsAcePrefixed(value)) return false;
  try {
    const body = value.slice(4).toLowerCase();
    if (body.lastIndexOf("-") === 0) return false;
    const decoded = Decode(body);
    if (!RE_NON_ASCII.test(decoded)) return false;
    return IsUnicodeLabel(decoded);
  } catch {
    return false;
  }
}

// ../agent/vendor/schema/src/formats/typebox/idna/hostname.ts
function IsValidLabelLength(value) {
  return value.length > 0 && value.length <= 63;
}
function IsLabel(value) {
  return IsValidLabelLength(value) && (IsPunyLabel(value) || IsAsciiLabel(value));
}
function IsHostname(value) {
  if (value.length === 0 || value.length > 253) return false;
  if (value.charCodeAt(value.length - 1) === 46) return false;
  return value.split(".").every((label) => IsLabel(label));
}

// ../agent/vendor/schema/src/formats/typebox/idna/idn-hostname.ts
function IsValidLabelLength2(value) {
  return value.length > 0 && value.length <= 63;
}
function IsLabel2(value) {
  return IsValidLabelLength2(value) && (IsPunyLabel(value) || IsUnicodeLabel(value));
}
function NormalizeHostname(value) {
  return value.replace(/[\uff01-\uff5e]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 65248)).normalize("NFC").replace(/[\u00ad\u034f\u180b-\u180d\u200b\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/gu, "").replace(/[\u002E\u3002\uFF0E\uFF61]/g, ".");
}
function IsIdnHostname(value) {
  if (value.length === 0 || value.includes(" ")) return false;
  const normalized = NormalizeHostname(value);
  if (normalized.length > 253) return false;
  const labels = normalized.split(".");
  const hasBidiChars = labels.some((label) => HasBidiChars(label));
  return labels.every((label) => IsLabel2(label) && (!hasBidiChars || SatisfiesBidiRule(label)));
}

// ../agent/vendor/schema/src/formats/typebox/hostname.ts
function IsHostname2(value) {
  return IsHostname(value);
}

// ../agent/vendor/schema/src/formats/typebox/idn_email.ts
var IdnEmail = /^(?:[A-Za-z0-9!#$%&'*+/=?^_`{|}~\u{0080}-\u{10FFFF}-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~\u{0080}-\u{10FFFF}-]+)*|"(?:[^"\\]|\\.)*")@[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,62})(?<!-)(?:\.[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,62})(?<!-))*$/iu;
function IsIdnEmail(value) {
  return IdnEmail.test(value.normalize("NFC"));
}

// ../agent/vendor/schema/src/formats/typebox/idn_hostname.ts
function IsIdnHostname2(value) {
  return IsIdnHostname(value);
}

// ../agent/vendor/schema/src/formats/typebox/ipv4.ts
var IPv4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
function IsIPv4(value) {
  return IPv4.test(value);
}

// ../agent/vendor/schema/src/formats/typebox/ipv6.ts
var IPv6 = /^(?:(?:(?:[0-9a-f]{1,4}:){6}|::(?:[0-9a-f]{1,4}:){5}|(?:[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){4}|(?:(?:[0-9a-f]{1,4}:)?[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){3}|(?:(?:[0-9a-f]{1,4}:){0,2}[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){2}|(?:(?:[0-9a-f]{1,4}:){0,3}[0-9a-f]{1,4})?::[0-9a-f]{1,4}:|(?:(?:[0-9a-f]{1,4}:){0,4}[0-9a-f]{1,4})?::)(?:[0-9a-f]{1,4}:[0-9a-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[0-9a-f]{1,4}:){0,5}[0-9a-f]{1,4})?::[0-9a-f]{1,4}|(?:(?:[0-9a-f]{1,4}:){0,6}[0-9a-f]{1,4})?::)$/i;
function IsIPv6(value) {
  return IPv6.test(value);
}

// ../agent/vendor/schema/src/formats/typebox/iri.ts
var IpvFutureMatchMaxLength = 2048;
var IpvFutureMatch = /\[[vV][0-9a-fA-F]+\.[^\]]+\]/;
var InvalidIriChars = /[\x00-\x20<>^`{|}\\]/;
var InvalidPercentEncoding = /%(?![0-9a-fA-F]{2})/;
function NarrowIpvFuture(value) {
  return value.length < IpvFutureMatchMaxLength ? value.replace(IpvFutureMatch, "[::1]") : value;
}
function IsIri(value) {
  if (InvalidIriChars.test(value)) return false;
  if (InvalidPercentEncoding.test(value)) return false;
  return URL.canParse(NarrowIpvFuture(value));
}

// ../agent/vendor/schema/src/formats/typebox/iri_reference.ts
var InvalidIriChars2 = /[\x00-\x20\x7F\\]|%(?![0-9a-fA-F]{2})/;
var MalformedScheme = /^[a-zA-Z][a-zA-Z0-9+\-.]*\/\//;
function IsIriReference(value) {
  return !InvalidIriChars2.test(value) && !MalformedScheme.test(value) && URL.canParse(value, "http://example.com");
}

// ../agent/vendor/schema/src/formats/typebox/json_pointer.ts
var JsonPointer = /^(?:\/(?:[^~/]|~0|~1)*)*$/;
function IsJsonPointer(value) {
  return JsonPointer.test(value);
}

// ../agent/vendor/schema/src/formats/typebox/json_pointer_uri_fragment.ts
var JsonPointerUriFragment = /^#(?:\/(?:[a-z0-9_\-.!$&'()*+,;:=@]|%[0-9a-f]{2}|~0|~1)*)*$/i;
function IsJsonPointerUriFragment(value) {
  return JsonPointerUriFragment.test(value);
}

// ../agent/vendor/schema/src/formats/typebox/regex.ts
function IsRegex(value) {
  try {
    new RegExp(value, "u");
    return true;
  } catch {
    return false;
  }
}

// ../agent/vendor/schema/src/formats/typebox/relative_json_pointer.ts
var RelativeJsonPointer = /^(?:0|[1-9][0-9]*)(?:#|(?:\/(?:[^~/]|~0|~1)*)*)$/;
function IsRelativeJsonPointer(value) {
  return RelativeJsonPointer.test(value);
}

// ../agent/vendor/schema/src/formats/typebox/uri.ts
var Uri = /^[a-z][a-z0-9+\-.]*:(?:\/\/(?:(?:[-a-z0-9._~!$&'()*+,;=:]|%[0-9a-f]{2})*@)?(?:\[(?:(?:(?:[\da-f]{1,4}:){6}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|::(?:[\da-f]{1,4}:){5}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:[\da-f]{1,4})?::(?:[\da-f]{1,4}:){4}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,1}[\da-f]{1,4})?::(?:[\da-f]{1,4}:){3}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,2}[\da-f]{1,4})?::(?:[\da-f]{1,4}:){2}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,3}[\da-f]{1,4})?::[\da-f]{1,4}:(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,4}[\da-f]{1,4})?::(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,5}[\da-f]{1,4})?::[\da-f]{1,4}|(?:(?:[\da-f]{1,4}:){0,6}[\da-f]{1,4})?::)|v[0-9a-f]+\.[-a-z0-9._~!$&'()*+,;=:]+)\]|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)|(?:[-a-z0-9._~!$&'()*+,;=]|%[0-9a-f]{2})*)(?::\d*)?(?:\/(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*|\/(?:(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*)?|(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*)?(?:\?(?:[-a-z0-9._~!$&'()*+,;=:@/?]|%[0-9a-f]{2})*)?(?:#(?:[-a-z0-9._~!$&'()*+,;=:@/?]|%[0-9a-f]{2})*)?$/i;
function IsUri(value) {
  return Uri.test(value);
}

// ../agent/vendor/schema/src/formats/typebox/uri_reference.ts
var UriReference = /^(?:[a-z][a-z0-9+\-.]*:(?:\/\/(?:(?:[-a-z0-9._~!$&'()*+,;=:]|%[0-9a-f]{2})*@)?(?:\[(?:(?:(?:[\da-f]{1,4}:){6}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|::(?:[\da-f]{1,4}:){5}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:[\da-f]{1,4})?::(?:[\da-f]{1,4}:){4}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,1}[\da-f]{1,4})?::(?:[\da-f]{1,4}:){3}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,2}[\da-f]{1,4})?::(?:[\da-f]{1,4}:){2}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,3}[\da-f]{1,4})?::[\da-f]{1,4}:(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,4}[\da-f]{1,4})?::(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,5}[\da-f]{1,4})?::[\da-f]{1,4}|(?:(?:[\da-f]{1,4}:){0,6}[\da-f]{1,4})?::)|v[0-9a-f]+\.[-a-z0-9._~!$&'()*+,;=:]+)\]|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)|(?:[-a-z0-9._~!$&'()*+,;=]|%[0-9a-f]{2})*)(?::\d*)?(?:\/(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*|\/(?:(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*)?|(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*)?|(?:\/\/(?:(?:[-a-z0-9._~!$&'()*+,;=:]|%[0-9a-f]{2})*@)?(?:\[(?:(?:(?:[\da-f]{1,4}:){6}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|::(?:[\da-f]{1,4}:){5}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:[\da-f]{1,4})?::(?:[\da-f]{1,4}:){4}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,1}[\da-f]{1,4})?::(?:[\da-f]{1,4}:){3}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,2}[\da-f]{1,4})?::(?:[\da-f]{1,4}:){2}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,3}[\da-f]{1,4})?::[\da-f]{1,4}:(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,4}[\da-f]{1,4})?::(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,5}[\da-f]{1,4})?::[\da-f]{1,4}|(?:(?:[\da-f]{1,4}:){0,6}[\da-f]{1,4})?::)|v[0-9a-f]+\.[-a-z0-9._~!$&'()*+,;=:]+)\]|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)|(?:[-a-z0-9._~!$&'()*+,;=]|%[0-9a-f]{2})*)(?::\d*)?(?:\/(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*|\/(?:(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*)?|(?:[-a-z0-9._~!$&'()*+,;=@]|%[0-9a-f]{2})+(?:\/(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*)?)(?:\?(?:[-a-z0-9._~!$&'()*+,;=:@/?]|%[0-9a-f]{2})*)?(?:#(?:[-a-z0-9._~!$&'()*+,;=:@/?]|%[0-9a-f]{2})*)?$/i;
function IsUriReference(value) {
  return UriReference.test(value);
}

// ../agent/vendor/schema/src/formats/typebox/uri_template.ts
var UriTemplate = /^(?:(?:[^\x00-\x20"<>%\\^`{|}\x7f]|%[0-9a-f]{2})|\{[+#./;?&=,!@|]?(?:[a-z0-9_]|%[0-9a-f]{2})+(?:\.(?:[a-z0-9_]|%[0-9a-f]{2})+)*(?::[1-9]\d{0,3}|\*)?(?:,(?:[a-z0-9_]|%[0-9a-f]{2})+(?:\.(?:[a-z0-9_]|%[0-9a-f]{2})+)*(?::[1-9]\d{0,3}|\*)?)*\})*$/i;
function IsUriTemplate(value) {
  return UriTemplate.test(value);
}

// ../agent/vendor/schema/src/formats/typebox/url.ts
function IsUrl(value) {
  return URL.canParse(value);
}

// ../agent/vendor/schema/src/formats/typebox/uuid.ts
var Uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
function IsUuid(value) {
  return Uuid.test(value);
}

// ../agent/vendor/schema/src/formats/index.ts
var formats = Object.freeze({
  date: IsDate,
  "date-time": IsDateTime,
  duration: IsDuration,
  email: IsEmail,
  hostname: IsHostname2,
  "idn-email": IsIdnEmail,
  "idn-hostname": IsIdnHostname2,
  ipv4: IsIPv4,
  ipv6: IsIPv6,
  iri: IsIri,
  "iri-reference": IsIriReference,
  "json-pointer": IsJsonPointer,
  "json-pointer-uri-fragment": IsJsonPointerUriFragment,
  regex: IsRegex,
  "relative-json-pointer": IsRelativeJsonPointer,
  time: IsTime,
  uri: IsUri,
  "uri-reference": IsUriReference,
  "uri-template": IsUriTemplate,
  url: IsUrl,
  uuid: IsUuid
});

// ../agent/vendor/ai/src/utils/validation.ts
var validatorCache = /* @__PURE__ */ new WeakMap();
function getValidator(schema) {
  const cached = validatorCache.get(schema);
  if (cached) {
    return cached;
  }
  const validator = compile(schema, { formats, coerce: true, unresolvedRefs: "reject" });
  validatorCache.set(schema, validator);
  return validator;
}
function formatValidationPath(pointer2) {
  if (pointer2 === "") return "root";
  return pointer2.slice(1).split("/").map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~")).join(".");
}
function validateToolArguments(tool, toolCall) {
  if (toolCall.argumentsError) {
    throw new Error(`Invalid arguments for tool "${toolCall.name}": ${toolCall.argumentsError}`);
  }
  const result = getValidator(tool.parameters).parse(structuredClone(toolCall.arguments));
  if (result.ok) {
    return result.value;
  }
  const errors = result.errors.map((error) => `  - ${formatValidationPath(error.path)}: ${error.message}`).join("\n");
  const errorMessage = `Validation failed for tool "${toolCall.name}":
${errors}

Received arguments:
${JSON.stringify(toolCall.arguments, null, 2)}`;
  throw new Error(errorMessage);
}

// ../agent/vendor/agent/src/stream-fn.ts
var defaultStreamFn;
function getDefaultStreamFn() {
  if (!defaultStreamFn) {
    throw new Error("No default stream function configured. Pass streamFn explicitly or call setDefaultStreamFn().");
  }
  return defaultStreamFn;
}

// ../agent/vendor/agent/src/agent-loop.ts
var DEFAULT_AGENT_IDENTITY = { attribution: PI_ATTRIBUTION };
async function runAgentLoop(prompts, context, config, emit, signal, streamFn) {
  const initialMessages = declareToolChanges(context, prompts);
  const newMessages = [...initialMessages];
  const currentContext = {
    ...context,
    messages: [...context.messages, ...initialMessages]
  };
  await emit({ type: "agent_start" });
  await emit({ type: "turn_start" });
  for (const message of initialMessages) {
    await emit({ type: "message_start", message });
    await emit({ type: "message_end", message });
  }
  await runLoop(currentContext, newMessages, config, signal, emit, streamFn ?? getDefaultStreamFn());
  return newMessages;
}
async function runAgentLoopContinue(context, config, emit, signal, streamFn) {
  if (context.messages.length === 0) {
    throw new Error("Cannot continue: no messages in context");
  }
  if (context.messages[context.messages.length - 1].role === "assistant") {
    throw new Error("Cannot continue from message role: assistant");
  }
  const newMessages = [];
  const currentContext = { ...context };
  await emit({ type: "agent_start" });
  await emit({ type: "turn_start" });
  await runLoop(currentContext, newMessages, config, signal, emit, streamFn ?? getDefaultStreamFn());
  return newMessages;
}
async function runLoop(initialContext, newMessages, initialConfig, signal, emit, streamFunction) {
  let currentContext = initialContext;
  let config = initialConfig;
  let lastCompletedTurn;
  let explicitContinuation = false;
  let pendingMessages = await config.getSteeringMessages?.() || [];
  while (true) {
    let hasMoreToolCalls = true;
    while (hasMoreToolCalls || pendingMessages.length > 0) {
      let preparedMessages = [];
      if (lastCompletedTurn) {
        const nextTurnSnapshot = await config.prepareNextTurn?.(lastCompletedTurn);
        if (nextTurnSnapshot) {
          currentContext = nextTurnSnapshot.context ?? currentContext;
          preparedMessages = nextTurnSnapshot.messages ?? [];
          config = {
            ...config,
            model: nextTurnSnapshot.model ?? config.model,
            reasoning: nextTurnSnapshot.thinkingLevel === void 0 ? config.reasoning : nextTurnSnapshot.thinkingLevel === "off" ? void 0 : nextTurnSnapshot.thinkingLevel
          };
        }
        if (pendingMessages.length === 0) {
          pendingMessages = await config.getSteeringMessages?.() || [];
        }
        await emit({ type: "turn_start" });
      }
      for (const message2 of declareToolChanges(currentContext, [...preparedMessages, ...pendingMessages])) {
        await emit({ type: "message_start", message: message2 });
        await emit({ type: "message_end", message: message2 });
        currentContext.messages.push(message2);
        newMessages.push(message2);
      }
      pendingMessages = [];
      const requestUpdate = await config.prepareRequest?.(
        {
          context: currentContext,
          model: config.model,
          thinkingLevel: config.reasoning ?? "off"
        },
        signal
      );
      if (requestUpdate) {
        currentContext = requestUpdate.context ?? currentContext;
        config = {
          ...config,
          model: requestUpdate.model ?? config.model,
          reasoning: requestUpdate.thinkingLevel === void 0 ? config.reasoning : requestUpdate.thinkingLevel === "off" ? void 0 : requestUpdate.thinkingLevel
        };
      }
      const message = await streamAssistantResponse(currentContext, config, signal, emit, streamFunction);
      newMessages.push(message);
      if (message.stopReason === "error" || message.stopReason === "aborted") {
        lastCompletedTurn = {
          message,
          toolResults: [],
          context: currentContext,
          newMessages
        };
        await config.finishTurn?.(lastCompletedTurn, signal);
        await emit({ type: "turn_end", message, toolResults: [] });
        await emit({ type: "agent_end", messages: newMessages });
        return;
      }
      const toolCalls = message.content.filter((c) => c.type === "toolCall");
      const toolResults = [];
      hasMoreToolCalls = false;
      if (toolCalls.length > 0) {
        const executedToolBatch = message.stopReason === "length" ? await failToolCallsFromTruncatedMessage(toolCalls, emit) : await executeToolCalls(currentContext, message, config, signal, emit);
        toolResults.push(...executedToolBatch.messages);
        hasMoreToolCalls = !executedToolBatch.terminate;
        for (const result of toolResults) {
          currentContext.messages.push(result);
          newMessages.push(result);
        }
      }
      lastCompletedTurn = {
        message,
        toolResults,
        context: currentContext,
        newMessages
      };
      const decision = await config.finishTurn?.(lastCompletedTurn, signal);
      await emit({ type: "turn_end", message, toolResults });
      if (decision?.action === "end") {
        await emit({ type: "agent_end", messages: newMessages });
        return;
      }
      explicitContinuation = decision?.action === "continue";
      pendingMessages = await config.getSteeringMessages?.() || [];
      if (hasMoreToolCalls || pendingMessages.length > 0) {
        explicitContinuation = false;
      }
    }
    const followUpMessages = await config.getFollowUpMessages?.() || [];
    if (followUpMessages.length > 0) {
      explicitContinuation = false;
      pendingMessages = followUpMessages;
      continue;
    }
    if (explicitContinuation) {
      explicitContinuation = false;
      continue;
    }
    break;
  }
  await emit({ type: "agent_end", messages: newMessages });
}
function declareToolChanges(context, pendingMessages) {
  let systemIndex = -1;
  for (let i = pendingMessages.length - 1; i >= 0; i--) {
    if (pendingMessages[i].role === "system") {
      systemIndex = i;
      break;
    }
  }
  const pending = pendingMessages[systemIndex];
  const baseline = pending ? pendingMessages.map(
    (message, index2) => index2 === systemIndex ? withToolChanges(pending, NO_CHANGES) : message
  ) : pendingMessages;
  const changes = getToolStateChanges(
    getCurrentTools([...context.messages, ...baseline]),
    (context.tools ?? []).map(toToolDeclaration)
  );
  const unchanged = changes.toolsAdded.length === 0 && changes.toolsRemoved.length === 0;
  if (pending) {
    if (unchanged && !pending.toolsAdded?.length && !pending.toolsRemoved?.length) return pendingMessages;
    return baseline.map((message, index2) => index2 === systemIndex ? withToolChanges(pending, changes) : message);
  }
  if (unchanged) return pendingMessages;
  const update = withToolChanges({ role: "system", content: "", timestamp: Date.now() }, changes);
  const insertIndex = pendingMessages.findIndex((message) => message.role !== "system");
  const index = insertIndex === -1 ? pendingMessages.length : insertIndex;
  return [...pendingMessages.slice(0, index), update, ...pendingMessages.slice(index)];
}
var NO_CHANGES = { toolsAdded: [], toolsRemoved: [] };
function withToolChanges(message, { toolsAdded, toolsRemoved }) {
  const { toolsAdded: _added, toolsRemoved: _removed, ...rest } = message;
  return {
    ...rest,
    ...toolsAdded.length > 0 ? { toolsAdded } : {},
    ...toolsRemoved.length > 0 ? { toolsRemoved } : {}
  };
}
async function streamAssistantResponse(context, config, signal, emit, streamFunction) {
  let messages = context.messages;
  if (config.transformContext) {
    messages = await config.transformContext(messages, signal);
  }
  const llmMessages = await config.convertToLlm(messages);
  const llmContext = normalizeContext({ messages: llmMessages });
  let committedPartial = false;
  const streamOnce = async () => {
    const resolvedApiKey = (config.getApiKey ? await config.getApiKey(config.model.provider) : void 0) || config.apiKey;
    let response;
    try {
      response = await streamFunction(config.model, llmContext, {
        ...config,
        apiKey: resolvedApiKey,
        identity: mergeClientIdentity(DEFAULT_AGENT_IDENTITY, config.identity),
        signal
      });
    } catch (error) {
      return {
        role: "assistant",
        content: [{ type: "text", text: "" }],
        api: config.model.api,
        provider: config.model.provider,
        model: config.model.id,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
        },
        stopReason: signal?.aborted ? "aborted" : "error",
        errorMessage: error instanceof Error ? error.message : String(error),
        timestamp: Date.now()
      };
    }
    const result = async () => Object.assign(await response.result(), { thinkingLevel: config.reasoning ?? "off" });
    let partialMessage = null;
    let addedPartial = false;
    for await (const event of response) {
      switch (event.type) {
        case "start":
          partialMessage = event.partial;
          context.messages.push(partialMessage);
          addedPartial = true;
          committedPartial = true;
          await emit({ type: "message_start", message: { ...partialMessage } });
          break;
        case "text_start":
        case "text_delta":
        case "text_end":
        case "thinking_start":
        case "thinking_delta":
        case "thinking_end":
        case "toolcall_start":
        case "toolcall_delta":
        case "toolcall_end":
          if (partialMessage) {
            partialMessage = event.partial;
            context.messages[context.messages.length - 1] = partialMessage;
            await emit({
              type: "message_update",
              assistantMessageEvent: event,
              message: { ...partialMessage }
            });
          }
          break;
        case "done":
        case "error": {
          const finalMessage3 = await result();
          if (addedPartial) {
            context.messages[context.messages.length - 1] = finalMessage3;
          }
          return finalMessage3;
        }
      }
    }
    const finalMessage2 = await result();
    if (addedPartial) {
      context.messages[context.messages.length - 1] = finalMessage2;
    }
    return finalMessage2;
  };
  const finalMessage = await retryAssistantCall(streamOnce, config.retryPolicy, signal, {
    onRetryScheduled: async (attempt, maxAttempts, delayMs, errorMessage) => {
      if (committedPartial) {
        context.messages.pop();
        committedPartial = false;
      }
      await emit({
        type: "message_retry",
        attempt,
        maxAttempts,
        delayMs,
        errorMessage
      });
    }
  });
  if (committedPartial) {
    context.messages[context.messages.length - 1] = finalMessage;
  } else {
    context.messages.push(finalMessage);
    await emit({ type: "message_start", message: { ...finalMessage } });
  }
  await emit({ type: "message_end", message: finalMessage });
  return finalMessage;
}
async function failToolCallsFromTruncatedMessage(toolCalls, emit) {
  const messages = [];
  for (const toolCall of toolCalls) {
    await emit({
      type: "tool_execution_start",
      toolCallId: toolCall.id,
      toolName: toolCall.name,
      args: toolCall.arguments
    });
    const finalized = {
      toolCall,
      result: createErrorToolResult(
        `Tool call "${toolCall.name}" was not executed: the response hit the output token limit, so its arguments may be truncated. Re-issue the tool call with complete arguments.`
      ),
      isError: true
    };
    await emitToolExecutionEnd(finalized, emit);
    const toolResultMessage = createToolResultMessage(finalized);
    await emitToolResultMessage(toolResultMessage, emit);
    messages.push(toolResultMessage);
  }
  return { messages, terminate: false };
}
async function executeToolCalls(currentContext, assistantMessage, config, signal, emit) {
  const toolCalls = assistantMessage.content.filter((c) => c.type === "toolCall");
  const hasSequentialToolCall = toolCalls.some(
    (tc) => currentContext.tools?.find((t) => t.name === tc.name)?.executionMode === "sequential"
  );
  if (config.toolExecution === "sequential" || hasSequentialToolCall) {
    return executeToolCallsSequential(currentContext, assistantMessage, toolCalls, config, signal, emit);
  }
  return executeToolCallsParallel(currentContext, assistantMessage, toolCalls, config, signal, emit);
}
async function executeToolCallsSequential(currentContext, assistantMessage, toolCalls, config, signal, emit) {
  const finalizedCalls = [];
  const messages = [];
  for (const toolCall of toolCalls) {
    await emit({
      type: "tool_execution_start",
      toolCallId: toolCall.id,
      toolName: toolCall.name,
      args: toolCall.arguments
    });
    const preparation = await prepareToolCall(currentContext, assistantMessage, toolCall, config, signal);
    let finalized;
    if (preparation.kind === "immediate") {
      finalized = {
        toolCall,
        result: preparation.result,
        isError: preparation.isError
      };
    } else {
      const executed = await executePreparedToolCall(preparation, signal, emitToolExecutionUpdate(toolCall, emit));
      finalized = await finalizeExecutedToolCall(
        currentContext,
        assistantMessage,
        preparation,
        executed,
        config,
        signal
      );
    }
    await emitToolExecutionEnd(finalized, emit);
    const toolResultMessage = createToolResultMessage(finalized);
    await emitToolResultMessage(toolResultMessage, emit);
    finalizedCalls.push(finalized);
    messages.push(toolResultMessage);
  }
  return {
    messages,
    terminate: shouldTerminateToolBatch(finalizedCalls)
  };
}
async function executeToolCallsParallel(currentContext, assistantMessage, toolCalls, config, signal, emit) {
  const finalizedCalls = [];
  for (const toolCall of toolCalls) {
    await emit({
      type: "tool_execution_start",
      toolCallId: toolCall.id,
      toolName: toolCall.name,
      args: toolCall.arguments
    });
    const preparation = await prepareToolCall(currentContext, assistantMessage, toolCall, config, signal);
    if (preparation.kind === "immediate") {
      const finalized = {
        toolCall,
        result: preparation.result,
        isError: preparation.isError
      };
      await emitToolExecutionEnd(finalized, emit);
      finalizedCalls.push(finalized);
      continue;
    }
    finalizedCalls.push(async () => {
      if (signal?.aborted) {
        const finalized2 = {
          toolCall,
          result: createErrorToolResult("Operation aborted"),
          isError: true
        };
        await emitToolExecutionEnd(finalized2, emit);
        return finalized2;
      }
      const executed = await executePreparedToolCall(preparation, signal, emitToolExecutionUpdate(toolCall, emit));
      const finalized = await finalizeExecutedToolCall(
        currentContext,
        assistantMessage,
        preparation,
        executed,
        config,
        signal
      );
      await emitToolExecutionEnd(finalized, emit);
      return finalized;
    });
  }
  const orderedFinalizedCalls = await Promise.all(
    finalizedCalls.map((entry) => typeof entry === "function" ? entry() : Promise.resolve(entry))
  );
  const messages = [];
  for (const finalized of orderedFinalizedCalls) {
    const toolResultMessage = createToolResultMessage(finalized);
    await emitToolResultMessage(toolResultMessage, emit);
    messages.push(toolResultMessage);
  }
  return {
    messages,
    terminate: shouldTerminateToolBatch(orderedFinalizedCalls)
  };
}
function shouldTerminateToolBatch(finalizedCalls) {
  return finalizedCalls.length > 0 && finalizedCalls.every((finalized) => finalized.result.terminate === true);
}
function prepareToolCallArguments(tool, toolCall) {
  if (!tool.prepareArguments) {
    return toolCall;
  }
  const preparedArguments = tool.prepareArguments(toolCall.arguments);
  if (preparedArguments === toolCall.arguments) {
    return toolCall;
  }
  return {
    ...toolCall,
    arguments: preparedArguments
  };
}
async function prepareToolCall(currentContext, assistantMessage, toolCall, config, signal, tools = currentContext.tools ?? []) {
  if (signal?.aborted) {
    return {
      kind: "immediate",
      result: createErrorToolResult("Operation aborted"),
      isError: true
    };
  }
  const tool = tools.find((t) => t.name === toolCall.name);
  if (!tool) {
    return {
      kind: "immediate",
      result: createErrorToolResult(`Tool ${toolCall.name} not found`),
      isError: true
    };
  }
  try {
    const preparedToolCall = prepareToolCallArguments(tool, toolCall);
    const validatedArgs = validateToolArguments(tool, preparedToolCall);
    if (config.beforeToolCall) {
      const beforeResult = await config.beforeToolCall(
        {
          assistantMessage,
          toolCall,
          args: validatedArgs,
          context: currentContext
        },
        signal
      );
      if (signal?.aborted) {
        return {
          kind: "immediate",
          result: createErrorToolResult("Operation aborted"),
          isError: true
        };
      }
      if (beforeResult?.block) {
        const result = createErrorToolResult(beforeResult.reason || "Tool execution was blocked");
        if (beforeResult.terminate === true) {
          result.terminate = true;
        }
        return {
          kind: "immediate",
          result,
          isError: true
        };
      }
    }
    return {
      kind: "prepared",
      toolCall,
      tool,
      args: validatedArgs
    };
  } catch (error) {
    return {
      kind: "immediate",
      result: createErrorToolResult(error instanceof Error ? error.message : String(error)),
      isError: true
    };
  }
}
function emitToolExecutionUpdate(toolCall, emit) {
  return (partialResult) => emit({
    type: "tool_execution_update",
    toolCallId: toolCall.id,
    toolName: toolCall.name,
    args: toolCall.arguments,
    partialResult
  });
}
async function executePreparedToolCall(prepared, signal, onUpdate) {
  const updateEvents = [];
  let acceptingUpdates = true;
  const startedAt = performance.now();
  const elapsed = () => Math.round(performance.now() - startedAt);
  try {
    const result = await prepared.tool.execute(
      prepared.toolCall.id,
      prepared.args,
      signal,
      (partialResult) => {
        if (!acceptingUpdates) return;
        updateEvents.push(Promise.resolve(onUpdate(partialResult)));
      }
    );
    const durationMs = elapsed();
    acceptingUpdates = false;
    await Promise.all(updateEvents);
    return { result, isError: result.isError === true, durationMs };
  } catch (error) {
    const durationMs = elapsed();
    acceptingUpdates = false;
    await Promise.all(updateEvents);
    return {
      result: createErrorToolResult(error instanceof Error ? error.message : String(error)),
      isError: true,
      durationMs
    };
  } finally {
    acceptingUpdates = false;
  }
}
async function finalizeExecutedToolCall(currentContext, assistantMessage, prepared, executed, config, signal) {
  let result = executed.result;
  let isError = executed.isError;
  if (config.afterToolCall) {
    try {
      const afterResult = await config.afterToolCall(
        {
          assistantMessage,
          toolCall: prepared.toolCall,
          args: prepared.args,
          result,
          isError,
          context: currentContext
        },
        signal
      );
      if (afterResult) {
        const structuredContent = afterResult.structuredContent ?? (afterResult.content ? void 0 : result.structuredContent);
        result = {
          ...result,
          content: afterResult.content ?? result.content,
          details: afterResult.details ?? result.details,
          usage: afterResult.usage ?? result.usage,
          terminate: afterResult.terminate ?? result.terminate
        };
        if (structuredContent === void 0) delete result.structuredContent;
        else result.structuredContent = structuredContent;
        isError = afterResult.isError ?? isError;
      }
    } catch (error) {
      result = createErrorToolResult(error instanceof Error ? error.message : String(error));
      isError = true;
    }
  }
  return {
    toolCall: prepared.toolCall,
    result,
    isError,
    durationMs: executed.durationMs
  };
}
function createErrorToolResult(message) {
  return {
    content: [{ type: "text", text: message }],
    details: {}
  };
}
async function emitToolExecutionEnd(finalized, emit) {
  await emit({
    type: "tool_execution_end",
    toolCallId: finalized.toolCall.id,
    toolName: finalized.toolCall.name,
    result: finalized.result,
    isError: finalized.isError,
    ...finalized.durationMs === void 0 ? {} : { durationMs: finalized.durationMs }
  });
}
function createToolResultMessage(finalized) {
  return {
    role: "toolResult",
    toolCallId: finalized.toolCall.id,
    toolName: finalized.toolCall.name,
    // Untyped tools (JS extensions) can return results without content; normalize
    // so the null never enters session history or provider payloads.
    content: finalized.result.content ?? [],
    details: finalized.result.details,
    usage: finalized.result.usage,
    isError: finalized.isError,
    ...finalized.durationMs === void 0 ? {} : { durationMs: finalized.durationMs },
    timestamp: Date.now()
  };
}
async function emitToolResultMessage(toolResultMessage, emit) {
  await emit({ type: "message_start", message: toolResultMessage });
  await emit({ type: "message_end", message: toolResultMessage });
}

// ../agent/vendor/agent/src/agent.ts
function defaultConvertToLlm(messages) {
  return messages.filter(
    (message) => message.role === "system" || message.role === "user" || message.role === "assistant" || message.role === "toolResult"
  );
}
var EMPTY_USAGE = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
};
var DEFAULT_MODEL = {
  id: "unknown",
  name: "unknown",
  api: "unknown",
  provider: "unknown",
  baseUrl: "",
  reasoning: false,
  input: [],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 0,
  maxTokens: 0
};
function createMutableAgentState(initialState) {
  let tools = initialState?.tools?.slice() ?? [];
  let messages = initialState?.messages?.slice() ?? [];
  const initialMessage = createInitialSystemMessage(initialState?.systemPrompt, tools.map(toToolDeclaration));
  if (messages[0]?.role !== "system" && initialMessage) messages.unshift(initialMessage);
  return {
    get systemPrompt() {
      return getCurrentSystemPrompt(messages);
    },
    model: initialState?.model ?? DEFAULT_MODEL,
    thinkingLevel: initialState?.thinkingLevel ?? "off",
    get tools() {
      return tools;
    },
    set tools(nextTools) {
      tools = nextTools.slice();
    },
    get messages() {
      return messages;
    },
    set messages(nextMessages) {
      messages = nextMessages.slice();
    },
    isStreaming: false,
    streamingMessage: void 0,
    pendingToolCalls: /* @__PURE__ */ new Set(),
    errorMessage: void 0
  };
}
var PendingMessageQueue = class {
  messages = [];
  mode;
  constructor(mode) {
    this.mode = mode;
  }
  enqueue(message) {
    this.messages.push(message);
  }
  hasItems() {
    return this.messages.length > 0;
  }
  peek() {
    if (this.mode === "all") return this.messages.slice();
    const first = this.messages[0];
    return first ? [first] : [];
  }
  drain() {
    const drained = this.peek();
    this.messages = this.messages.slice(drained.length);
    return drained;
  }
  clear() {
    this.messages = [];
  }
};
var Agent = class {
  _state;
  listeners = /* @__PURE__ */ new Set();
  steeringQueue;
  followUpQueue;
  convertToLlm;
  transformContext;
  streamFunction;
  getApiKey;
  onPayload;
  onResponse;
  onProviderStreamEvent;
  beforeToolCall;
  afterToolCall;
  finishTurn;
  prepareRequest;
  prepareNextTurn;
  prepareNextTurnWithContext;
  activeRun;
  /** Session identifier forwarded to providers for cache-aware backends. */
  sessionId;
  /** Optional per-level thinking token budgets forwarded to the stream function. */
  thinkingBudgets;
  /** Preferred transport forwarded to the stream function. */
  transport;
  /** Optional cap for provider-requested retry delays. */
  maxRetryDelayMs;
  /** Optional bounded retry policy for transient network/stream errors inside agentLoop. */
  retryPolicy;
  /** Tool execution strategy for assistant messages that contain multiple tool calls. */
  toolExecution;
  /** Request identity forwarded to the stream function, over `DEFAULT_AGENT_IDENTITY`. */
  identity;
  constructor(options) {
    const runtimeOptions = options ?? {};
    this._state = createMutableAgentState(runtimeOptions.initialState);
    this.convertToLlm = runtimeOptions.convertToLlm ?? defaultConvertToLlm;
    this.transformContext = runtimeOptions.transformContext;
    this.streamFunction = runtimeOptions.streamFn ?? getDefaultStreamFn();
    this.getApiKey = runtimeOptions.getApiKey;
    this.onPayload = runtimeOptions.onPayload;
    this.onResponse = runtimeOptions.onResponse;
    this.onProviderStreamEvent = runtimeOptions.onProviderStreamEvent;
    this.beforeToolCall = runtimeOptions.beforeToolCall;
    this.afterToolCall = runtimeOptions.afterToolCall;
    this.finishTurn = runtimeOptions.finishTurn;
    this.prepareRequest = runtimeOptions.prepareRequest;
    this.prepareNextTurn = runtimeOptions.prepareNextTurn;
    this.prepareNextTurnWithContext = runtimeOptions.prepareNextTurnWithContext;
    this.steeringQueue = new PendingMessageQueue(runtimeOptions.steeringMode ?? "one-at-a-time");
    this.followUpQueue = new PendingMessageQueue(runtimeOptions.followUpMode ?? "one-at-a-time");
    this.sessionId = runtimeOptions.sessionId;
    this.thinkingBudgets = runtimeOptions.thinkingBudgets;
    this.transport = runtimeOptions.transport ?? "auto";
    this.maxRetryDelayMs = runtimeOptions.maxRetryDelayMs;
    this.retryPolicy = runtimeOptions.retryPolicy;
    this.toolExecution = runtimeOptions.toolExecution ?? "parallel";
    this.identity = runtimeOptions.identity;
  }
  /**
   * Subscribe to agent lifecycle events.
   *
   * Listener promises are awaited in subscription order and are included in
   * the current run's settlement. Listeners also receive the active abort
   * signal for the current run.
   *
   * `agent_end` is the final emitted event for a run, but the agent does not
   * become idle until all awaited listeners for that event have settled.
   */
  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  /**
   * Current agent state.
   *
   * Assigning `state.tools` or `state.messages` copies the provided top-level array.
   */
  get state() {
    return this._state;
  }
  /** Controls how queued steering messages are drained. */
  set steeringMode(mode) {
    this.steeringQueue.mode = mode;
  }
  get steeringMode() {
    return this.steeringQueue.mode;
  }
  /** Controls how queued follow-up messages are drained. */
  set followUpMode(mode) {
    this.followUpQueue.mode = mode;
  }
  get followUpMode() {
    return this.followUpQueue.mode;
  }
  /** Queue a message to be injected after the current assistant turn finishes. */
  steer(message) {
    this.steeringQueue.enqueue(message);
  }
  /** Queue a message to run only after the agent would otherwise stop. */
  followUp(message) {
    this.followUpQueue.enqueue(message);
  }
  /** Remove all queued steering messages. */
  clearSteeringQueue() {
    this.steeringQueue.clear();
  }
  /** Remove all queued follow-up messages. */
  clearFollowUpQueue() {
    this.followUpQueue.clear();
  }
  /** Remove all queued steering and follow-up messages. */
  clearAllQueues() {
    this.clearSteeringQueue();
    this.clearFollowUpQueue();
  }
  /** Returns true when either queue still contains pending messages. */
  hasQueuedMessages() {
    return this.steeringQueue.hasItems() || this.followUpQueue.hasItems();
  }
  /** Preview the messages selected for the next turn without consuming them. */
  peekQueuedMessages() {
    const steering = this.steeringQueue.peek();
    return steering.length > 0 ? steering : this.followUpQueue.peek();
  }
  /** Active abort signal for the current run, if any. */
  get signal() {
    return this.activeRun?.abortController.signal;
  }
  /** Abort the current run, if one is active. */
  abort() {
    this.activeRun?.abortController.abort();
  }
  /**
   * Resolve when the current run and all awaited event listeners have finished.
   *
   * This resolves after `agent_end` listeners settle.
   */
  waitForIdle() {
    return this.activeRun?.promise ?? Promise.resolve();
  }
  /** Clear conversation state and queues while retaining the replayed prompt/tool baseline. */
  reset() {
    if (this.activeRun) {
      throw new Error("Agent is already processing. Wait for completion before resetting.");
    }
    const baseline = getCurrentSystemMessage(this._state.messages);
    this._state.messages = baseline ? [baseline] : [];
    this._state.isStreaming = false;
    this._state.streamingMessage = void 0;
    this._state.pendingToolCalls = /* @__PURE__ */ new Set();
    this._state.errorMessage = void 0;
    this.clearFollowUpQueue();
    this.clearSteeringQueue();
  }
  async prompt(input, images) {
    if (this.activeRun) {
      throw new Error(
        "Agent is already processing a prompt. Use steer() or followUp() to queue messages, or wait for completion."
      );
    }
    const messages = this.normalizePromptInput(input, images);
    await this.runPromptMessages(messages);
  }
  /** Continue from the current transcript. The last message must be a user or tool-result message. */
  async continue() {
    if (this.activeRun) {
      throw new Error("Agent is already processing. Wait for completion before continuing.");
    }
    const lastMessage = this._state.messages[this._state.messages.length - 1];
    if (!lastMessage || this._state.messages.every((message) => message.role === "system")) {
      throw new Error("No messages to continue from");
    }
    if (lastMessage.role === "assistant") {
      const queuedSteering = this.steeringQueue.drain();
      if (queuedSteering.length > 0) {
        await this.runPromptMessages(queuedSteering, { skipInitialSteeringPoll: true });
        return;
      }
      const queuedFollowUps = this.followUpQueue.drain();
      if (queuedFollowUps.length > 0) {
        await this.runPromptMessages(queuedFollowUps);
        return;
      }
      throw new Error("Cannot continue from message role: assistant");
    }
    await this.runContinuation();
  }
  normalizePromptInput(input, images) {
    if (Array.isArray(input)) {
      return input;
    }
    if (typeof input !== "string") {
      return [input];
    }
    const content = [{ type: "text", text: input }];
    if (images && images.length > 0) {
      content.push(...images);
    }
    return [{ role: "user", content, timestamp: Date.now() }];
  }
  async runPromptMessages(messages, options = {}) {
    await this.runWithLifecycle(async (signal) => {
      await runAgentLoop(
        messages,
        this.createContextSnapshot(),
        this.createLoopConfig(options),
        (event) => this.processEvents(event),
        signal,
        this.streamFunction
      );
    });
  }
  async runContinuation() {
    await this.runWithLifecycle(async (signal) => {
      await runAgentLoopContinue(
        this.createContextSnapshot(),
        this.createLoopConfig(),
        (event) => this.processEvents(event),
        signal,
        this.streamFunction
      );
    });
  }
  createContextSnapshot() {
    return {
      messages: this._state.messages.slice(),
      tools: this._state.tools.slice()
    };
  }
  createLoopConfig(options = {}) {
    let skipInitialSteeringPoll = options.skipInitialSteeringPoll === true;
    return {
      model: this._state.model,
      reasoning: this._state.thinkingLevel === "off" ? void 0 : this._state.thinkingLevel,
      sessionId: this.sessionId,
      onPayload: this.onPayload,
      onResponse: this.onResponse,
      onProviderStreamEvent: this.onProviderStreamEvent,
      transport: this.transport,
      thinkingBudgets: this.thinkingBudgets,
      maxRetryDelayMs: this.maxRetryDelayMs,
      retryPolicy: this.retryPolicy,
      identity: this.identity,
      toolExecution: this.toolExecution,
      beforeToolCall: this.beforeToolCall,
      afterToolCall: this.afterToolCall,
      finishTurn: this.finishTurn,
      prepareRequest: this.prepareRequest,
      prepareNextTurn: this.prepareNextTurnWithContext || this.prepareNextTurn ? async (context) => {
        if (this.prepareNextTurnWithContext) {
          return await this.prepareNextTurnWithContext(context, this.signal);
        }
        return await this.prepareNextTurn?.(this.signal);
      } : void 0,
      convertToLlm: this.convertToLlm,
      transformContext: this.transformContext,
      getApiKey: this.getApiKey,
      getSteeringMessages: async () => {
        if (skipInitialSteeringPoll) {
          skipInitialSteeringPoll = false;
          return [];
        }
        return this.steeringQueue.drain();
      },
      getFollowUpMessages: async () => this.followUpQueue.drain()
    };
  }
  async runWithLifecycle(executor) {
    if (this.activeRun) {
      throw new Error("Agent is already processing.");
    }
    const abortController = new AbortController();
    let resolvePromise = () => {
    };
    const promise = new Promise((resolve8) => {
      resolvePromise = resolve8;
    });
    this.activeRun = { promise, resolve: resolvePromise, abortController };
    this._state.isStreaming = true;
    this._state.streamingMessage = void 0;
    this._state.errorMessage = void 0;
    try {
      await executor(abortController.signal);
    } catch (error) {
      await this.handleRunFailure(error, abortController.signal.aborted);
    } finally {
      this.finishRun();
    }
  }
  async handleRunFailure(error, aborted) {
    const failureMessage = {
      role: "assistant",
      content: [{ type: "text", text: "" }],
      api: this._state.model.api,
      provider: this._state.model.provider,
      model: this._state.model.id,
      usage: EMPTY_USAGE,
      stopReason: aborted ? "aborted" : "error",
      errorMessage: error instanceof Error ? error.message : String(error),
      timestamp: Date.now()
    };
    await this.processEvents({ type: "message_start", message: failureMessage });
    await this.processEvents({ type: "message_end", message: failureMessage });
    await this.processEvents({ type: "turn_end", message: failureMessage, toolResults: [] });
    await this.processEvents({ type: "agent_end", messages: [failureMessage] });
  }
  finishRun() {
    this._state.isStreaming = false;
    this._state.streamingMessage = void 0;
    this._state.pendingToolCalls = /* @__PURE__ */ new Set();
    this.activeRun?.resolve();
    this.activeRun = void 0;
  }
  /**
   * Reduce internal state for a loop event, then await listeners.
   *
   * `agent_end` only means no further loop events will be emitted. The run is
   * considered idle later, after all awaited listeners for `agent_end` finish
   * and `finishRun()` clears runtime-owned state.
   */
  async processEvents(event) {
    switch (event.type) {
      case "message_start":
        this._state.streamingMessage = event.message;
        break;
      case "message_update":
        this._state.streamingMessage = event.message;
        break;
      case "message_retry":
        this._state.streamingMessage = void 0;
        break;
      case "message_end":
        this._state.streamingMessage = void 0;
        this._state.messages.push(event.message);
        break;
      case "tool_execution_start": {
        const pendingToolCalls = new Set(this._state.pendingToolCalls);
        pendingToolCalls.add(event.toolCallId);
        this._state.pendingToolCalls = pendingToolCalls;
        break;
      }
      case "tool_execution_end": {
        const pendingToolCalls = new Set(this._state.pendingToolCalls);
        pendingToolCalls.delete(event.toolCallId);
        this._state.pendingToolCalls = pendingToolCalls;
        break;
      }
      case "turn_end":
        if (event.message.role === "assistant" && event.message.errorMessage) {
          this._state.errorMessage = event.message.errorMessage;
        }
        break;
      case "agent_end":
        this._state.streamingMessage = void 0;
        break;
    }
    const signal = this.activeRun?.abortController.signal;
    if (!signal) {
      throw new Error("Agent listener invoked outside active run");
    }
    for (const listener of this.listeners) {
      await listener(event, signal);
    }
  }
};

// ../agent/vendor/ai/src/api/openai-completions.lazy.ts
init_lazy();
var openAICompletionsApi = () => lazyApi(() => Promise.resolve().then(() => (init_openai_completions(), openai_completions_exports)));

// ../agent/src/tools/read.ts
import * as fs2 from "node:fs";

// ../agent/src/utils/fs-utils.ts
import * as fs from "node:fs";
import * as path from "node:path";
var MAX_LINES = 2e3;
var MAX_BYTES = 50 * 1024;
function resolvePath(p, cwd) {
  const expanded = p.startsWith("~") ? path.join(process.env.HOME ?? cwd, p.slice(1)) : p;
  return path.resolve(cwd, expanded);
}
function truncate(text, maxLines = MAX_LINES, maxBytes = MAX_BYTES) {
  let out = text;
  let truncated = false;
  const lines = out.split("\n");
  if (lines.length > maxLines) {
    out = lines.slice(0, maxLines).join("\n");
    truncated = true;
  }
  if (Buffer.byteLength(out, "utf8") > maxBytes) {
    out = Buffer.from(out, "utf8").subarray(0, maxBytes).toString("utf8");
    truncated = true;
  }
  if (truncated) {
    out += `

[\u8F93\u51FA\u5DF2\u622A\u65AD\uFF1A\u4EC5\u663E\u793A\u524D ${maxLines} \u884C / ${maxBytes} \u5B57\u8282]`;
  }
  return { text: out, truncated };
}
function assertExists(file) {
  if (!fs.existsSync(file)) {
    throw new Error(`\u6587\u4EF6\u4E0D\u5B58\u5728: ${file}`);
  }
}
function isBinary(buf) {
  if (buf.includes(0)) return true;
  const sample = buf.subarray(0, 512);
  let bad = 0;
  for (const b of sample) {
    if (b < 9 || b > 13 && b < 32) bad++;
  }
  return bad / Math.max(sample.length, 1) > 0.3;
}

// ../agent/src/tools/read.ts
function createReadTool(cwd, cache, options) {
  return {
    name: "read",
    label: "Read",
    description: "\u8BFB\u53D6\u6587\u4EF6\u5185\u5BB9\uFF0C\u8FD4\u56DE\u5E26\u884C\u53F7\u7684\u7ED3\u679C\u3002\u652F\u6301 offset/limit \u5206\u9875\u3002\u5927\u6587\u4EF6\u81EA\u52A8\u622A\u65AD\u3002",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "\u6587\u4EF6\u8DEF\u5F84\uFF0C\u76F8\u5BF9\u5F53\u524D\u5DE5\u4F5C\u76EE\u5F55\u6216\u7EDD\u5BF9\u8DEF\u5F84" },
        offset: { type: "number", description: "\u8D77\u59CB\u884C\u53F7\uFF08\u4ECE 1 \u5F00\u59CB\uFF09\uFF0C\u9ED8\u8BA4 1" },
        limit: { type: "number", description: "\u6700\u591A\u8BFB\u53D6\u7684\u884C\u6570" }
      },
      required: ["path"]
    },
    async execute(_id, params) {
      const file = resolvePath(params.path, cwd);
      assertExists(file);
      const cached = cache?.get(file);
      const raw = cached !== void 0 ? Buffer.from(cached, "utf8") : fs2.readFileSync(file);
      if (!cached) cache?.set(file, raw.toString("utf8"));
      if (isBinary(raw)) {
        throw new Error(`\u4E8C\u8FDB\u5236\u6587\u4EF6\u4E0D\u652F\u6301\u8BFB\u53D6: ${file} (${raw.length} \u5B57\u8282)`);
      }
      const all = raw.toString("utf8").split("\n");
      const start = Math.max((params.offset ?? 1) - 1, 0);
      const end = params.limit ? Math.min(all.length, start + params.limit) : all.length;
      if (options?.dedupInContext && cache) {
        const check = cache.trackSlice(file, start + 1, end);
        if (check.duplicate) {
          return {
            content: [
              {
                type: "text",
                text: `[\u53BB\u91CD\u63D0\u793A] ${file} \u7B2C ${start + 1}-${end} \u884C\uFF08\u5171 ${all.length} \u884C\uFF09\u5185\u5BB9\u81EA\u4E0A\u6B21\u8BFB\u53D6\u540E\u672A\u53D8\u5316\u4E14\u4ECD\u5728\u5F53\u524D\u4E0A\u4E0B\u6587\u4E2D\uFF0C\u8BF7\u52FF\u91CD\u590D\u5168\u6587\u8BFB\u53D6\u3002\u8BF7\u76F4\u63A5\u57FA\u4E8E\u5DF2\u8BFB\u5185\u5BB9\u56DE\u7B54\u6216\u4FEE\u6539\uFF0C\u5982\u9700\u67E5\u770B\u5176\u4ED6\u533A\u6BB5\u8BF7\u7528 grep \u6216\u66F4\u6362 offset/limit\u3002`
              }
            ],
            details: { path: file, totalLines: all.length, shown: 0, deduplicated: true }
          };
        }
      }
      const slice = all.slice(start, end);
      let body = slice.map((line, i) => `${start + i + 1}	${line}`).join("\n");
      body = truncate(body, MAX_LINES, MAX_BYTES).text;
      const meta = `[${file}] ${all.length} \u884C\uFF0C\u663E\u793A ${start + 1}-${start + slice.length}`;
      return {
        content: [{ type: "text", text: `${meta}
${body}` }],
        details: { path: file, totalLines: all.length, shown: slice.length }
      };
    }
  };
}

// ../agent/src/tools/write.ts
import * as fs3 from "node:fs";
import * as path2 from "node:path";
function createWriteTool(cwd, cache) {
  return {
    name: "write",
    label: "Write",
    description: "\u5199\u5165\u6587\u4EF6\uFF08\u8986\u76D6\uFF09\u3002\u76EE\u5F55\u4E0D\u5B58\u5728\u4F1A\u81EA\u52A8\u521B\u5EFA\u3002",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "\u76EE\u6807\u6587\u4EF6\u8DEF\u5F84" },
        content: { type: "string", description: "\u5B8C\u6574\u6587\u4EF6\u5185\u5BB9" }
      },
      required: ["path", "content"]
    },
    async execute(_id, params) {
      const file = resolvePath(params.path, cwd);
      fs3.mkdirSync(path2.dirname(file), { recursive: true });
      fs3.writeFileSync(file, params.content, "utf8");
      cache?.invalidate(file);
      const lines = params.content.split("\n").length;
      return {
        content: [{ type: "text", text: `\u5DF2\u5199\u5165 ${file}\uFF08${lines} \u884C\uFF0C${Buffer.byteLength(params.content)} \u5B57\u8282\uFF09` }],
        details: { path: file, bytes: Buffer.byteLength(params.content), lines }
      };
    }
  };
}

// ../agent/src/tools/edit.ts
import * as fs4 from "node:fs";
function createEditTool(cwd, cache) {
  return {
    name: "edit",
    label: "Edit",
    description: "\u5728\u6587\u4EF6\u4E2D\u628A oldText \u7CBE\u786E\u66FF\u6362\u4E3A newText\u3002\u9ED8\u8BA4\u8981\u6C42 oldText \u5728\u6587\u4EF6\u4E2D\u552F\u4E00\u51FA\u73B0\uFF1B\u9700\u8981\u5168\u91CF\u66FF\u6362\u65F6\u4F20 replaceAll=true\u3002",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "\u76EE\u6807\u6587\u4EF6\u8DEF\u5F84" },
        oldText: { type: "string", description: "\u8981\u88AB\u66FF\u6362\u7684\u539F\u6587\uFF08\u5FC5\u987B\u7CBE\u786E\u5339\u914D\uFF0C\u542B\u7F29\u8FDB\uFF09" },
        newText: { type: "string", description: "\u66FF\u6362\u540E\u7684\u65B0\u6587\u672C" },
        replaceAll: { type: "boolean", description: "\u662F\u5426\u66FF\u6362\u6240\u6709\u51FA\u73B0\u4F4D\u7F6E\uFF0C\u9ED8\u8BA4 false" }
      },
      required: ["path", "oldText", "newText"]
    },
    async execute(_id, params) {
      const file = resolvePath(params.path, cwd);
      assertExists(file);
      const before = fs4.readFileSync(file, "utf8");
      const count = before.split(params.oldText).length - 1;
      if (count === 0) {
        throw new Error(`\u5728 ${file} \u4E2D\u672A\u627E\u5230\u8981\u66FF\u6362\u7684\u6587\u672C\u3002\u8BF7\u5148\u7528 read \u786E\u8BA4\u539F\u6587\uFF08\u542B\u7F29\u8FDB\u4E0E\u7A7A\u767D\uFF09\u3002`);
      }
      if (count > 1 && !params.replaceAll) {
        throw new Error(`\u8981\u66FF\u6362\u7684\u6587\u672C\u5728 ${file} \u4E2D\u51FA\u73B0 ${count} \u6B21\uFF0C\u5B58\u5728\u6B67\u4E49\u3002\u8BF7\u63D0\u4F9B\u66F4\u591A\u4E0A\u4E0B\u6587\u4F7F\u5176\u552F\u4E00\uFF0C\u6216\u4F20 replaceAll=true\u3002`);
      }
      const after = params.replaceAll ? before.split(params.oldText).join(params.newText) : before.replace(params.oldText, params.newText);
      fs4.writeFileSync(file, after, "utf8");
      cache?.invalidate(file);
      return {
        content: [{ type: "text", text: `\u5DF2\u4FEE\u6539 ${file}\uFF0C\u66FF\u6362 ${params.replaceAll ? count : 1} \u5904` }],
        details: { path: file, replacements: params.replaceAll ? count : 1 }
      };
    }
  };
}

// ../agent/src/tools/bash.ts
import { spawn } from "node:child_process";
var DEFAULT_TIMEOUT_S = 120;
var MAX_OUTPUT_BYTES = 50 * 1024;
var IS_WINDOWS = process.platform === "win32";
function shellCommand(command) {
  if (IS_WINDOWS) {
    return { file: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-Command", command] };
  }
  return { file: "bash", args: ["-lc", command] };
}
function clip(text) {
  if (Buffer.byteLength(text, "utf8") <= MAX_OUTPUT_BYTES) return text;
  return Buffer.from(text, "utf8").subarray(0, MAX_OUTPUT_BYTES).toString("utf8") + "\n...[\u8F93\u51FA\u5DF2\u622A\u65AD]";
}
function createBashTool(cwd) {
  return {
    name: "bash",
    label: "Bash",
    description: "\u5728\u5F53\u524D\u5DE5\u4F5C\u76EE\u5F55\u6267\u884C shell \u547D\u4EE4\uFF0C\u8FD4\u56DE stdout/stderr \u4E0E\u9000\u51FA\u7801\u3002\u957F\u4EFB\u52A1\u8BF7\u8BBE timeout\uFF08\u79D2\uFF09\u3002",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "\u8981\u6267\u884C\u7684 shell \u547D\u4EE4" },
        timeout: { type: "number", description: "\u8D85\u65F6\u79D2\u6570\uFF0C\u9ED8\u8BA4 120" },
        description: { type: "string", description: "\u8FD9\u6761\u547D\u4EE4\u505A\u4EC0\u4E48\uFF08\u4E00\u53E5\u8BDD\uFF09" }
      },
      required: ["command"]
    },
    async execute(_id, params, signal, onUpdate) {
      const timeoutMs = (params.timeout ?? DEFAULT_TIMEOUT_S) * 1e3;
      const startedAt = Date.now();
      return await new Promise((resolve8, reject) => {
        const shell = shellCommand(params.command);
        const child = spawn(shell.file, shell.args, {
          cwd,
          env: process.env,
          stdio: ["ignore", "pipe", "pipe"]
        });
        let stdout = "";
        let stderr = "";
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          child.kill("SIGKILL");
        }, timeoutMs);
        const abortHandler = () => {
          child.kill("SIGKILL");
        };
        signal?.addEventListener("abort", abortHandler);
        child.stdout.on("data", (chunk) => {
          stdout += chunk.toString("utf8");
          onUpdate?.({
            content: [{ type: "text", text: clip(stdout).slice(-2e3) }],
            details: { exitCode: null, durationMs: Date.now() - startedAt, stdout: clip(stdout), stderr: clip(stderr) }
          });
        });
        child.stderr.on("data", (chunk) => {
          stderr += chunk.toString("utf8");
        });
        child.on("error", (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal?.removeEventListener("abort", abortHandler);
          reject(err);
        });
        child.on("close", (code) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal?.removeEventListener("abort", abortHandler);
          const durationMs = Date.now() - startedAt;
          const out = clip(stdout);
          const err = clip(stderr);
          const body = [out && `stdout:
${out}`, err && `stderr:
${err}`, `exit code: ${code}`].filter(Boolean).join("\n\n");
          const result = {
            content: [{ type: "text", text: body || "(\u65E0\u8F93\u51FA)" }],
            details: { exitCode: code, durationMs, stdout: out, stderr: err },
            isError: code !== 0
          };
          resolve8(result);
        });
      });
    }
  };
}

// ../agent/src/tools/ls.ts
import * as fs5 from "node:fs";
import * as path3 from "node:path";
var IGNORED_DIRS = /* @__PURE__ */ new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "coverage",
  ".cache",
  ".venv",
  "venv",
  "__pycache__",
  ".next",
  ".nuxt",
  ".turbo",
  ".mini-pi",
  ".pi-agent",
  ".screenshots",
  ".trae"
]);
var COLLATOR = new Intl.Collator("zh-Hans-CN");
function formatSize(bytes) {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}
function createLsTool(cwd) {
  return {
    name: "ls",
    label: "List",
    description: "\u5217\u51FA\u76EE\u5F55\u53CA\u5B50\u76EE\u5F55\u4E2D\u7684\u6587\u4EF6\u4E0E\u6587\u4EF6\u5939\u7ED3\u6784\u3002\u652F\u6301 depth\uFF08\u9ED8\u8BA4 2\uFF09\u4E0E limit\uFF08\u9ED8\u8BA4 200\uFF09\u3002",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "\u76EE\u6807\u76EE\u5F55\u8DEF\u5F84\uFF0C\u9ED8\u8BA4\u5F53\u524D\u5DE5\u4F5C\u76EE\u5F55" },
        depth: { type: "number", description: "\u5411\u4E0B\u904D\u5386\u5C42\u7EA7\uFF0C\u9ED8\u8BA4 2\uFF0C\u6700\u5927 5" },
        showHidden: { type: "boolean", description: "\u662F\u5426\u5305\u542B\u9690\u85CF\u6587\u4EF6\uFF08\u70B9\u5F00\u5934\uFF09\uFF0C\u9ED8\u8BA4 false" },
        limit: { type: "number", description: "\u6700\u591A\u8FD4\u56DE\u7684\u6761\u76EE\u6570\uFF0C\u9ED8\u8BA4 200" }
      }
    },
    async execute(_id, params) {
      const target = resolvePath(params?.path ?? ".", cwd);
      assertExists(target);
      const stat = fs5.statSync(target);
      if (!stat.isDirectory()) {
        return {
          content: [{ type: "text", text: `${path3.relative(cwd, target) || "."} (${formatSize(stat.size)})` }],
          details: { path: target, entries: 1, truncated: false }
        };
      }
      const maxDepth = Math.min(Math.max(Math.floor(params?.depth ?? 2), 1), 5);
      const showHidden = Boolean(params?.showHidden);
      const limit = Math.min(Math.max(Math.floor(params?.limit ?? 200), 1), 1e3);
      const lines = [];
      let totalSeen = 0;
      let truncated = false;
      const walk = (dir, currentDepth, indent) => {
        if (currentDepth > maxDepth || truncated) return;
        let entries2;
        try {
          entries2 = fs5.readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        const filtered = entries2.filter((entry) => {
          if (!showHidden && entry.name.startsWith(".")) return false;
          if (entry.isSymbolicLink()) return false;
          if (entry.isDirectory() && IGNORED_DIRS.has(entry.name) && path3.resolve(dir, entry.name) !== target) {
            return false;
          }
          return entry.isDirectory() || entry.isFile();
        });
        filtered.sort((a, b) => {
          const ad = a.isDirectory() ? 0 : 1;
          const bd = b.isDirectory() ? 0 : 1;
          if (ad !== bd) return ad - bd;
          return COLLATOR.compare(a.name, b.name);
        });
        for (const entry of filtered) {
          if (lines.length >= limit) {
            truncated = true;
            return;
          }
          totalSeen += 1;
          const abs = path3.join(dir, entry.name);
          if (entry.isDirectory()) {
            lines.push(`${indent}${entry.name}/`);
            if (currentDepth < maxDepth) walk(abs, currentDepth + 1, `${indent}  `);
          } else {
            let sizeText = "";
            try {
              sizeText = ` (${formatSize(fs5.statSync(abs).size)})`;
            } catch {
              sizeText = "";
            }
            lines.push(`${indent}${entry.name}${sizeText}`);
          }
        }
      };
      walk(target, 1, "");
      const relRoot = path3.relative(cwd, target).split(path3.sep).join("/") || ".";
      const header = `[${relRoot}] ${lines.length} \u9879${truncated ? `\uFF08\u5DF2\u6309\u4E0A\u9650 ${limit} \u622A\u65AD\uFF0C\u53EF\u7F29\u5C0F path \u6216\u8C03\u5C0F depth\uFF09` : ""}`;
      const body = lines.length ? lines.join("\n") : "(\u7A7A\u76EE\u5F55)";
      const clipped = truncate(`${header}
${body}`);
      return {
        content: [{ type: "text", text: clipped.text }],
        details: { path: target, entries: totalSeen, truncated }
      };
    }
  };
}

// ../agent/src/tools/grep.ts
import * as fs6 from "node:fs";
import * as path4 from "node:path";
var IGNORED_DIRS2 = /* @__PURE__ */ new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "coverage",
  ".cache",
  ".venv",
  "venv",
  "__pycache__",
  ".next",
  ".nuxt",
  ".turbo",
  ".mini-pi",
  ".pi-agent",
  ".screenshots",
  ".trae"
]);
var MAX_SCAN_FILES = 3e3;
var MAX_FILE_BYTES = 1024 * 1024;
function compileGlob(glob) {
  const raw = typeof glob === "string" ? glob.trim() : "";
  if (!raw) return null;
  const normalized = raw.replace(/\\/g, "/");
  const escaped = normalized.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "__GLOBSTAR__").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]").replace(/__GLOBSTAR__/g, ".*");
  const anchored = normalized.includes("/") ? `^${escaped}$` : `(?:^|/)${escaped}$`;
  return new RegExp(anchored, "i");
}
function buildMatcher(pattern, ignoreCase) {
  const flags = ignoreCase ? "i" : "";
  try {
    return new RegExp(pattern, flags);
  } catch {
    return new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
  }
}
function createGrepTool(cwd) {
  return {
    name: "grep",
    label: "Grep",
    description: "\u5728\u6587\u4EF6\u6216\u76EE\u5F55\u4E2D\u641C\u7D22\u5339\u914D\u6587\u672C\uFF08\u652F\u6301\u6B63\u5219\uFF09\uFF0C\u8FD4\u56DE `\u76F8\u5BF9\u8DEF\u5F84:\u884C\u53F7: \u5185\u5BB9`\u3002\u9002\u5408\u5B9A\u4F4D\u7B26\u53F7\u5B9A\u4E49\u3001\u8C03\u7528\u70B9\u4E0E\u884C\u53F7\u8303\u56F4\u3002",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "\u641C\u7D22\u5173\u952E\u8BCD\u6216\u6B63\u5219\u8868\u8FBE\u5F0F" },
        path: { type: "string", description: "\u9650\u5B9A\u641C\u7D22\u7684\u6587\u4EF6\u6216\u76EE\u5F55\uFF0C\u9ED8\u8BA4\u5F53\u524D\u5DE5\u4F5C\u76EE\u5F55" },
        glob: { type: "string", description: "\u6587\u4EF6\u540D\u6216\u8DEF\u5F84\u901A\u914D\u8FC7\u6EE4\uFF0C\u5982 *.ts \u6216 src/**/*.tsx" },
        ignoreCase: { type: "boolean", description: "\u662F\u5426\u5FFD\u7565\u5927\u5C0F\u5199\uFF0C\u9ED8\u8BA4 false" },
        context: { type: "number", description: "\u6BCF\u5904\u547D\u4E2D\u9644\u5E26\u7684\u4E0A\u4E0B\u6587\u884C\u6570\uFF0C\u9ED8\u8BA4 0\uFF0C\u6700\u5927 5" },
        maxResults: { type: "number", description: "\u6700\u591A\u8FD4\u56DE\u547D\u4E2D\u6570\uFF0C\u9ED8\u8BA4 100" }
      },
      required: ["pattern"]
    },
    async execute(_id, params) {
      const pattern = typeof params?.pattern === "string" ? params.pattern : "";
      if (!pattern) throw new Error("pattern \u4E0D\u80FD\u4E3A\u7A7A");
      const target = resolvePath(params?.path ?? ".", cwd);
      assertExists(target);
      const matcher = buildMatcher(pattern, Boolean(params?.ignoreCase));
      const globRe = compileGlob(params?.glob);
      const contextLines = Math.min(Math.max(Math.floor(params?.context ?? 0), 0), 5);
      const maxResults = Math.min(Math.max(Math.floor(params?.maxResults ?? 100), 1), 500);
      const files = [];
      const stat = fs6.statSync(target);
      if (stat.isFile()) {
        files.push(target);
      } else if (stat.isDirectory()) {
        const walk = (dir, depth) => {
          if (depth > 14 || files.length >= MAX_SCAN_FILES) return;
          let entries2;
          try {
            entries2 = fs6.readdirSync(dir, { withFileTypes: true });
          } catch {
            return;
          }
          for (const entry of entries2) {
            if (files.length >= MAX_SCAN_FILES) return;
            if (entry.isSymbolicLink()) continue;
            const abs = path4.join(dir, entry.name);
            if (entry.isDirectory()) {
              if (entry.name.startsWith(".") || IGNORED_DIRS2.has(entry.name)) continue;
              walk(abs, depth + 1);
            } else if (entry.isFile()) {
              const rel = path4.relative(cwd, abs).split(path4.sep).join("/");
              if (globRe && !globRe.test(rel)) continue;
              files.push(abs);
            }
          }
        };
        walk(target, 0);
      }
      const out = [];
      let matches = 0;
      let filesMatched = 0;
      let truncated = false;
      for (const file of files) {
        if (matches >= maxResults) {
          truncated = true;
          break;
        }
        let buf;
        try {
          const st = fs6.statSync(file);
          if (st.size > MAX_FILE_BYTES) continue;
          buf = fs6.readFileSync(file);
        } catch {
          continue;
        }
        if (isBinary(buf)) continue;
        const rel = path4.relative(cwd, file).split(path4.sep).join("/") || path4.basename(file);
        const lines = buf.toString("utf8").replace(/\r\n?/g, "\n").split("\n");
        let fileHit = false;
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i] ?? "";
          matcher.lastIndex = 0;
          if (!matcher.test(line)) continue;
          if (!fileHit) {
            fileHit = true;
            filesMatched += 1;
          }
          matches += 1;
          if (contextLines > 0) {
            const from = Math.max(0, i - contextLines);
            const to = Math.min(lines.length - 1, i + contextLines);
            for (let j = from; j <= to; j += 1) {
              const sep4 = j === i ? ":" : "-";
              out.push(`${rel}:${j + 1}${sep4} ${lines[j]}`);
            }
            out.push("--");
          } else {
            out.push(`${rel}:${i + 1}: ${line}`);
          }
          if (matches >= maxResults) {
            truncated = true;
            break;
          }
        }
      }
      const header = `[grep "${pattern}"] \u547D\u4E2D ${matches} \u5904\uFF08${filesMatched} \u4E2A\u6587\u4EF6\uFF0C\u626B\u63CF ${files.length} \u4E2A\u6587\u4EF6\uFF09${truncated ? "\uFF08\u5DF2\u8FBE\u4E0A\u9650\u622A\u65AD\uFF09" : ""}`;
      const body = out.length ? out.join("\n") : "(\u65E0\u5339\u914D\u5185\u5BB9)";
      const clipped = truncate(`${header}
${body}`);
      return {
        content: [{ type: "text", text: clipped.text }],
        details: { matches, filesMatched, scannedFiles: files.length, truncated }
      };
    }
  };
}

// ../agent/src/tools/index.ts
function createCodingTools(cwd, cache) {
  return [
    createReadTool(cwd, cache),
    createWriteTool(cwd, cache),
    createEditTool(cwd, cache),
    createLsTool(cwd),
    createGrepTool(cwd),
    createBashTool(cwd)
  ];
}

// ../agent/src/compaction.ts
import * as path5 from "node:path";

// ../agent/src/cache-layers.ts
import { createHash } from "node:crypto";
function shortHash2(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
}
function sortedToolFingerprint(tools) {
  return [...tools].map((t) => ({ name: t.name, description: t.description ?? "", parameters: t.parameters ?? null })).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}
function prefixFingerprint(system, tools) {
  return shortHash2({ system, tools: sortedToolFingerprint(tools) });
}
var PrefixTracker = class {
  lastFingerprint = null;
  /**
   * 比对当前前缀与上一轮。
   * @returns 本轮断裂原因：首轮 fresh；指纹变化 prefix-rebuild；否则沿用 caller 给出的原因
   */
  resolveBreakReason(system, tools, inherited) {
    const fp = prefixFingerprint(system, tools);
    if (this.lastFingerprint === null) {
      this.lastFingerprint = fp;
      return "fresh";
    }
    if (this.lastFingerprint !== fp) {
      this.lastFingerprint = fp;
      return "prefix-rebuild";
    }
    return inherited;
  }
  /** 新会话 / 回滚：清掉指纹，下一轮按 fresh 记账 */
  reset() {
    this.lastFingerprint = null;
  }
  get fingerprint() {
    return this.lastFingerprint;
  }
};
var CacheLedger = class {
  cacheRead = 0;
  cacheWrite = 0;
  missInput = 0;
  turns = 0;
  lastReason = "fresh";
  lastPruned = 0;
  record(rec) {
    this.turns += 1;
    this.cacheRead += rec.cacheRead;
    this.cacheWrite += rec.cacheWrite;
    this.missInput += Math.max(0, rec.inputTokens - rec.cacheRead);
    this.lastReason = rec.breakReason;
    this.lastPruned = rec.prunedMessages;
  }
  /** 本轮断裂原因（供 stats 落库） */
  get lastBreakReason() {
    return this.lastReason;
  }
  get lastPrunedMessages() {
    return this.lastPruned;
  }
  /** 缓存命中率 0~1；无样本时为 0 */
  get hitRatio() {
    const denom = this.cacheRead + this.missInput;
    return denom > 0 ? this.cacheRead / denom : 0;
  }
  summary() {
    return {
      turns: this.turns,
      cacheRead: this.cacheRead,
      cacheWrite: this.cacheWrite,
      missInput: this.missInput,
      hitRatio: Number(this.hitRatio.toFixed(4)),
      lastBreakReason: this.lastReason
    };
  }
};
var VolatileScratch = class {
  reasoning = null;
  planState = null;
  notes = [];
  reset() {
    this.reasoning = null;
    this.planState = null;
    this.notes = [];
  }
};
function splitSystem(messages) {
  const system = [];
  const log = [];
  for (const m of messages) {
    if (m.role === "system") system.push(m);
    else log.push(m);
  }
  return { system, log };
}

// ../agent/src/compaction.ts
var HISTORY_FOLD_THRESHOLD = 0.7;
var FORCE_SUMMARY_THRESHOLD = 0.78;
var DEFAULT_MAX_TOOL_RESULT_CHARS = 5e3;
var SUMMARY_SYSTEM = [
  "\u4F60\u662F\u7F16\u7801\u52A9\u624B\u7684\u8BB0\u5FC6\u538B\u7F29\u5668\u3002\u8BF7\u628A\u7ED9\u5B9A\u7684\u5386\u53F2\u5BF9\u8BDD\uFF08\u6216\u65B0\u589E\u5386\u53F2\u589E\u91CF\uFF09\u538B\u7F29\u6210\u7ED3\u6784\u5316\u5DE5\u4F5C\u8BB0\u5FC6\uFF0C\u4E25\u683C\u4FDD\u7559\u4EE5\u4E0B\u56DB\u9879\uFF1A",
  "1) \u3010\u6838\u5FC3\u76EE\u6807\u4E0E\u7EA6\u675F\u3011\uFF1A\u7528\u6237\u6700\u521D\u63D0\u51FA\u7684\u76EE\u6807\u3001\u5F53\u524D\u95EE\u9898\u7126\u70B9\u3001\u660E\u786E\u7981\u6B62\u9879\u6216\u504F\u597D\uFF1B",
  "2) \u3010\u5DF2\u786E\u8BA4\u4E8B\u5B9E\u4E0E\u7ED3\u8BBA\u3011\uFF1A\u5DF2\u7ECF\u6392\u67E5\u51FA\u7684\u6839\u56E0\u3001\u6280\u672F\u65B9\u6848\u4E0E\u5DF2\u786E\u8BA4\u7ED3\u8BBA\uFF1B",
  "3) \u3010\u6587\u4EF6\u4E0E\u884C\u53F7\u53F0\u8D26\u3011\uFF1A\u8BFB\u53D6/\u68C0\u7D22/\u4FEE\u6539\u8FC7\u7684\u6587\u4EF6\u8DEF\u5F84\u3001\u5173\u952E\u7B26\u53F7\u540D\u3001\u7CBE\u786E\u884C\u53F7\u4E0E\u547D\u4EE4\u7ED3\u679C\uFF1B",
  "4) \u3010\u5F53\u524D\u5F85\u529E\u3011\uFF1A\u5C1A\u672A\u5B8C\u6210\u7684\u4E0B\u4E00\u6B65\u64CD\u4F5C\u3002",
  "\u4E25\u7981\u7F16\u9020\u6216\u504F\u79BB\u7528\u6237\u539F\u59CB\u9700\u6C42\uFF0C\u7981\u6B62\u5C55\u5F00\u5BD2\u6684\u3002\u7528\u4E2D\u6587\u5206\u6761\u7CBE\u70BC\u8F93\u51FA\u3002"
].join("\n");
var SUMMARY_MARKER = "[\u4E0A\u4E0B\u6587\u538B\u7F29]";
var CJK_RE = /[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/g;
function estimateTextTokens2(text) {
  if (!text) return 0;
  const cjkMatches = text.match(CJK_RE);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const otherCount = Math.max(0, text.length - cjkCount);
  return Math.ceil(cjkCount * 1.45 + otherCount * 0.3);
}
function estimateMessageTokens2(m) {
  if (m.role === "system") return 0;
  if (typeof m.content === "string") {
    return estimateTextTokens2(m.content) + 8;
  }
  let tokens = 8;
  for (const block of m.content ?? []) {
    if (block.type === "text" || block.type === "thinking") {
      tokens += estimateTextTokens2(block.text ?? block.thinking ?? "");
    } else if (block.type === "toolCall") {
      tokens += estimateTextTokens2(block.name ?? "") + estimateTextTokens2(JSON.stringify(block.arguments ?? {})) + 12;
    } else if (block.type === "toolResult") {
      tokens += estimateTextTokens2(contentText(block.content ?? []));
    }
  }
  return tokens;
}
function estimateTokens2(messages) {
  let total = 0;
  for (const m of messages) {
    total += estimateMessageTokens2(m);
  }
  return total;
}
function cleanUserPromptText(raw) {
  return raw.replace(/\n\n用户附带了图片（路径：[^\n）]+）[^\n]*/g, "").replace(/\s+/g, " ").trim();
}
function extractUserText(m) {
  return cleanUserPromptText(contentText(m.content));
}
function formatHeadMessage(m, idx) {
  if (m.role === "user") return `#${idx} [\u7528\u6237]
${contentText(m.content).slice(0, 1200)}`;
  if (m.role === "assistant") {
    const parts = [];
    for (const b of m.content ?? []) {
      if (b.type === "text" && b.text) parts.push(String(b.text).slice(0, 1200));
      else if (b.type === "toolCall") parts.push(`\u8C03\u7528 ${b.name}(${JSON.stringify(b.arguments)})`);
    }
    return `#${idx} [\u52A9\u624B]
${parts.join("\n")}`;
  }
  if (m.role === "toolResult") {
    const raw = contentText(m.content);
    const clipped = raw.length > 1e3 ? `${raw.slice(0, 650)}
\u2026[\u7565 ${raw.length - 900} \u5B57]\u2026
${raw.slice(-250)}` : raw;
    return `#${idx} [\u5DE5\u5177\u7ED3\u679C ${m.toolName ?? ""}${m.isError ? " \u5931\u8D25" : ""}]
${clipped}`;
  }
  return `#${idx} [${m.role}]`;
}
function buildFileLedger(head) {
  const readSet = /* @__PURE__ */ new Set();
  const writeSet = /* @__PURE__ */ new Set();
  for (const m of head) {
    if (m.role !== "assistant") continue;
    for (const b of m.content ?? []) {
      if (b.type !== "toolCall") continue;
      const args = b.arguments ?? {};
      const filePath = typeof args.path === "string" ? args.path : "";
      if (!filePath) continue;
      if (b.name === "read") {
        const range = args.offset || args.limit ? `:${args.offset ?? 1}-${Number(args.offset ?? 1) + Number(args.limit ?? 0)}` : "";
        readSet.add(`${filePath}${range}`);
      } else if (b.name === "write" || b.name === "edit") {
        writeSet.add(`${b.name}:${filePath}`);
      }
    }
  }
  const lines = [];
  if (readSet.size) lines.push(`- \u5DF2\u8BFB\u53D6\u8FC7\u7684\u8DEF\u5F84\uFF08\u5207\u52FF\u76F2\u76EE\u91CD\u590D\u5168\u6587\u8BFB\u53D6\uFF09\uFF1A${[...readSet].slice(-12).join("\u3001")}`);
  if (writeSet.size) lines.push(`- \u5DF2\u64CD\u4F5C\u8FC7\u7684\u6539\u52A8\uFF1A${[...writeSet].slice(-10).join("\u3001")}`);
  return lines;
}
function collectKeptReadFiles(tail, cwd) {
  const kept = /* @__PURE__ */ new Set();
  for (const m of tail) {
    if (m.role !== "assistant") continue;
    for (const b of m.content ?? []) {
      if (b.type === "toolCall" && b.name === "read" && typeof b.arguments?.path === "string") {
        const raw = b.arguments.path;
        kept.add(cwd ? path5.resolve(cwd, raw) : raw);
      }
    }
  }
  return kept;
}
function shrinkToolResults(messages, maxChars) {
  let toolResultSeenFromEnd = 0;
  const out = [...messages];
  for (let i = out.length - 1; i >= 0; i -= 1) {
    const msg = out[i];
    if (msg.role !== "toolResult") continue;
    toolResultSeenFromEnd += 1;
    const budget = toolResultSeenFromEnd <= 2 ? maxChars : Math.min(maxChars, 2200);
    const blocks = msg.content ?? [];
    let changed = false;
    const nextBlocks = blocks.map((block) => {
      if (block.type !== "text" || typeof block.text !== "string" || block.text.length <= budget) return block;
      changed = true;
      const headLen = Math.floor(budget * 0.65);
      const tailLen = Math.floor(budget * 0.28);
      const headPart = block.text.slice(0, headLen);
      const tailPart = block.text.slice(-tailLen);
      return {
        ...block,
        text: `${headPart}
\u2026[\u5DF2\u7701\u7565\u4E2D\u95F4 ${block.text.length - headLen - tailLen} \u5B57\u7B26\uFF0C\u539F\u603B\u957F ${block.text.length}]\u2026
${tailPart}`
      };
    });
    if (changed) out[i] = { ...msg, content: nextBlocks };
  }
  return out;
}
function selectSafeTail(log, retainRecent, tailTokenBudget, window) {
  let lastUserIdx = -1;
  for (let i = log.length - 1; i >= 0; i -= 1) {
    if (log[i].role === "user") {
      lastUserIdx = i;
      break;
    }
  }
  const turnStarts = [];
  for (let i = 0; i < log.length; i += 1) {
    if (log[i].role === "user") turnStarts.push(i);
  }
  let chosenStart = -1;
  if (turnStarts.length > 0) {
    const defaultCutoff = Math.max(0, log.length - retainRecent);
    for (let t = turnStarts.length - 1; t >= 0; t -= 1) {
      const idx = turnStarts[t];
      const candidate = log.slice(idx);
      const tokens = estimateTokens2(candidate);
      const smallWindowFallback = window <= 2e3 && idx >= defaultCutoff;
      if (tokens <= tailTokenBudget || chosenStart === -1 || smallWindowFallback) {
        chosenStart = idx;
        if (idx <= defaultCutoff && t > 0) {
          const prevIdx = turnStarts[t - 1];
          if (estimateTokens2(log.slice(prevIdx)) > tailTokenBudget) break;
        }
      } else {
        break;
      }
    }
  }
  if (chosenStart < 0) {
    chosenStart = Math.max(0, log.length - retainRecent);
    while (chosenStart > 0 && log[chosenStart].role === "toolResult") {
      chosenStart -= 1;
    }
    return { head: log.slice(0, chosenStart), tail: log.slice(chosenStart) };
  }
  if (chosenStart === lastUserIdx && lastUserIdx >= 0 && window > 2e3) {
    const activeUser = log[lastUserIdx];
    const userTokens = estimateMessageTokens2(activeUser);
    const afterUser = log.slice(lastUserIdx + 1);
    if (afterUser.length > retainRecent && userTokens + estimateTokens2(afterUser) > tailTokenBudget) {
      const stepStarts = [];
      for (let i = 0; i < afterUser.length; i += 1) {
        if (afterUser[i].role !== "toolResult") stepStarts.push(i);
      }
      let keepStepStart = afterUser.length;
      let budgetLeft = Math.max(256, tailTokenBudget - userTokens);
      for (let s = stepStarts.length - 1; s >= 0; s -= 1) {
        const slice = afterUser.slice(stepStarts[s], keepStepStart);
        const tks = estimateTokens2(slice);
        if (tks <= budgetLeft || keepStepStart === afterUser.length) {
          keepStepStart = stepStarts[s];
          budgetLeft -= tks;
        } else {
          break;
        }
      }
      if (keepStepStart > 0) {
        const omittedCount = keepStepStart;
        const head = [...log.slice(0, lastUserIdx), ...afterUser.slice(0, keepStepStart)];
        const midNote = {
          role: "assistant",
          content: [{ type: "text", text: `[\u5DF2\u6298\u53E0\u672C\u8F6E\u524D ${omittedCount} \u6761\u4E2D\u95F4\u5DE5\u5177\u8C03\u7528\uFF0C\u4E3B\u76EE\u6807\u4E0D\u53D8]` }],
          timestamp: Date.now()
        };
        const tail = [activeUser, midNote, ...afterUser.slice(keepStepStart)];
        return { head, tail };
      }
    }
  }
  return {
    head: log.slice(0, chosenStart),
    tail: log.slice(chosenStart)
  };
}
function createCompactionTransform(deps, opts = {}) {
  const thresholdRatio = opts.thresholdRatio ?? HISTORY_FOLD_THRESHOLD;
  const forceSummaryRatio = opts.forceSummaryRatio ?? FORCE_SUMMARY_THRESHOLD;
  const retainRecent = opts.retainRecent ?? 6;
  const minHead = opts.minHeadToCompact ?? 2;
  const maxToolResultChars = opts.maxToolResultChars ?? DEFAULT_MAX_TOOL_RESULT_CHARS;
  const resolveModel = () => deps.getModel ? deps.getModel() : deps.model;
  const resolveWindow = () => deps.getContextWindow ? deps.getContextWindow() : deps.contextWindow ?? 65536;
  let rollingSummary = "";
  let summarizedCount = 0;
  let firstLogTs = 0;
  async function updateRollingSummary(head, signal) {
    const delta = head.slice(summarizedCount);
    if (!delta.length && rollingSummary) return rollingSummary;
    const transcript = delta.map((m, idx) => formatHeadMessage(m, summarizedCount + idx)).join("\n\n");
    const prompt = rollingSummary ? `\u5DF2\u6709\u5386\u53F2\u5DE5\u4F5C\u8BB0\u5FC6\uFF1A
${rollingSummary}

\u8BF7\u628A\u4EE5\u4E0B\u65B0\u589E\u5386\u53F2\u6D88\u606F\uFF08\u7B2C ${summarizedCount}-${head.length - 1} \u6761\uFF09\u589E\u91CF\u5E76\u5165\u4E0A\u8FF0\u8BB0\u5FC6\uFF0C\u4FDD\u7559\u6838\u5FC3\u95EE\u9898\u76EE\u6807\u3001\u6587\u4EF6\u8DEF\u5F84\u884C\u53F7\u4E0E\u672A\u5B8C\u6210\u5F85\u529E\uFF1A

${transcript}` : `\u8BF7\u6458\u8981\u4EE5\u4E0B\u5386\u53F2\u5BF9\u8BDD\uFF08\u5171 ${head.length} \u6761\uFF09\uFF0C\u63D0\u70BC\u6838\u5FC3\u76EE\u6807\u3001\u8DEF\u5F84\u884C\u53F7\u3001\u7ED3\u8BBA\u4E0E\u5F85\u529E\uFF1A

${transcript}`;
    try {
      const ctx = normalizeContext({
        systemPrompt: SUMMARY_SYSTEM,
        messages: [{ role: "user", content: [{ type: "text", text: prompt }], timestamp: Date.now() }]
      });
      const stream2 = await deps.streamFn(resolveModel(), ctx, { signal });
      const reply = await stream2.result();
      const next = contentText(reply.content ?? []).trim();
      if (next) {
        rollingSummary = next;
        summarizedCount = head.length;
      }
    } catch (err) {
      console.error("[compaction] \u589E\u91CF\u6458\u8981\u5931\u8D25\uFF0C\u4FDD\u7559\u5DF2\u6709\u6458\u8981\u4E0E\u7ED3\u6784\u5316\u951A\u70B9:", err.message);
    }
    return rollingSummary;
  }
  const transform = async function transformContext(messages, signal) {
    const { system, log } = splitSystem(messages);
    const curFirstTs = Number(log[0]?.timestamp ?? 0);
    if (log.length < summarizedCount || firstLogTs && curFirstTs && curFirstTs !== firstLogTs) {
      rollingSummary = "";
      summarizedCount = 0;
    }
    if (log.length > 0 && !firstLogTs) firstLogTs = curFirstTs;
    const window = resolveWindow();
    const systemOverhead = window > 4e3 ? 1200 : 0;
    const estimate = estimateTokens2(messages) + systemOverhead;
    const ratio = window > 0 ? estimate / window : 0;
    if (ratio < thresholdRatio || log.length <= retainRecent + minHead) {
      deps.onKeepTailFiles?.(collectKeptReadFiles(log, deps.cwd));
      deps.onView?.({ breakReason: "fresh", prunedMessages: 0, ratio });
      return messages;
    }
    const tailBudget = Math.max(256, Math.floor(window * 0.55));
    const { head, tail } = selectSafeTail(log, retainRecent, tailBudget, window);
    if (!head.length) {
      const shrunkOnly = shrinkToolResults(tail, maxToolResultChars);
      deps.onKeepTailFiles?.(collectKeptReadFiles(shrunkOnly, deps.cwd));
      deps.onView?.({ breakReason: "fresh", prunedMessages: 0, ratio });
      return [...system, ...shrunkOnly];
    }
    const pruned = head.length;
    const shrunkTail = shrinkToolResults(tail, maxToolResultChars);
    deps.onKeepTailFiles?.(collectKeptReadFiles(shrunkTail, deps.cwd));
    const firstUser = head.find((m) => m.role === "user");
    const firstGoal = firstUser ? extractUserText(firstUser).slice(0, 500) : "";
    const latestUser = [...shrunkTail].reverse().find((m) => m.role === "user");
    const latestGoal = latestUser ? extractUserText(latestUser).slice(0, 400) : "";
    const ledgerLines = buildFileLedger(head);
    if (ratio >= Math.min(thresholdRatio, forceSummaryRatio) && head.length > summarizedCount) {
      await updateRollingSummary(head, signal);
    }
    const sections = [`${SUMMARY_MARKER} \u4EE5\u4E0B\u662F\u6B64\u524D\u5BF9\u8BDD\u7684\u8BB0\u5FC6\u951A\u70B9\uFF08\u4E25\u7981\u504F\u79BB\u7528\u6237\u95EE\u9898\u76EE\u6807\uFF09\uFF1A`];
    if (firstGoal) sections.push(`\u3010\u521D\u59CB\u6838\u5FC3\u76EE\u6807\u3011
${firstGoal}`);
    if (latestGoal && latestGoal !== firstGoal) sections.push(`\u3010\u5F53\u524D\u805A\u7126\u95EE\u9898\u3011
${latestGoal}`);
    if (ledgerLines.length) sections.push(`\u3010\u5DF2\u68C0\u89C6\u4E0E\u4FEE\u6539\u8BB0\u5F55\u3011
${ledgerLines.join("\n")}`);
    if (rollingSummary) sections.push(`\u3010\u6EDA\u52A8\u5386\u53F2\u6458\u8981\u3011
${rollingSummary}`);
    const summaryMsg = {
      role: "user",
      content: [{ type: "text", text: sections.join("\n\n") }],
      timestamp: Date.now()
    };
    deps.onView?.({
      breakReason: rollingSummary ? "summary-fold" : "virtual-prune",
      prunedMessages: pruned,
      ratio
    });
    return [...system, summaryMsg, ...shrunkTail];
  };
  transform.reset = () => {
    rollingSummary = "";
    summarizedCount = 0;
    firstLogTs = 0;
  };
  return transform;
}

// ../agent/src/retry.ts
var RETRYABLE = /(429|500|502|503|504|520|524|rate.?limit|too many requests|overloaded|server_busy|busy|temporarily unavailable|internal.?error|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|network)/i;
var NON_RETRYABLE = /(insufficient_quota|out of budget|quota exceeded|billing|authentication|401|403|invalid_request)/i;
function isRetryableError(err) {
  const text = err instanceof Error ? err.message : String(err);
  if (NON_RETRYABLE.test(text)) return false;
  return RETRYABLE.test(text);
}
function withRetry(streamFn, opts = {}) {
  const maxAttempts = opts.maxAttempts ?? 3;
  const baseDelay = opts.baseDelayMs ?? 500;
  const maxDelay = opts.maxDelayMs ?? 8e3;
  return async (model2, context, options) => {
    let lastError;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await streamFn(model2, context, options);
      } catch (err) {
        lastError = err;
        if (!isRetryableError(err) || attempt === maxAttempts) throw err;
        const delay = Math.min(baseDelay * 2 ** (attempt - 1) + Math.random() * 200, maxDelay);
        await new Promise((r) => setTimeout(r, delay));
      }
    }
    throw lastError;
  };
}

// ../agent/src/cache.ts
import * as fs7 from "node:fs";
var ReadCache = class {
  map = /* @__PURE__ */ new Map();
  activeSlices = /* @__PURE__ */ new Map();
  get(file) {
    const stat = fs7.statSync(file, { throwIfNoEntry: false });
    if (!stat) return void 0;
    const hit = this.map.get(file);
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.text;
    return void 0;
  }
  set(file, text) {
    const stat = fs7.statSync(file, { throwIfNoEntry: false });
    if (!stat) return;
    this.map.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, text });
  }
  invalidate(file) {
    if (file) {
      this.map.delete(file);
      for (const [k, entry] of this.activeSlices) {
        if (entry.file === file) this.activeSlices.delete(k);
      }
    } else {
      this.map.clear();
      this.activeSlices.clear();
    }
  }
  /**
   * 检查并登记当前活跃上下文中的文件读取范围：
   * 若同一文件+行号范围在内容未变化的情况下已被读过且仍在活跃视图中，返回 duplicate: true 供工具拦截重复输出。
   */
  trackSlice(file, start, end) {
    const stat = fs7.statSync(file, { throwIfNoEntry: false });
    if (!stat) return { duplicate: false, hits: 1 };
    const sliceKey = `${file}::${start}-${end}`;
    const existing = this.activeSlices.get(sliceKey);
    if (existing && existing.mtimeMs === stat.mtimeMs && existing.size === stat.size) {
      existing.hits += 1;
      return { duplicate: true, hits: existing.hits };
    }
    this.activeSlices.set(sliceKey, {
      file,
      start,
      end,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      hits: 1
    });
    return { duplicate: false, hits: 1 };
  }
  /** 当上下文压缩裁剪掉部分历史时，只保留仍在活跃尾部内的读取记录，其余允许再次按需重读 */
  pruneInactiveSlices(keptFilesInTail) {
    for (const [k, entry] of this.activeSlices) {
      if (!keptFilesInTail.has(entry.file)) {
        this.activeSlices.delete(k);
      }
    }
  }
  clearSlices() {
    this.activeSlices.clear();
  }
  get size() {
    return this.map.size;
  }
};

// ../agent/src/trust.ts
import * as fs8 from "node:fs";
import * as path6 from "node:path";
var TrustStore = class {
  file;
  trusted;
  constructor(dataDir) {
    fs8.mkdirSync(dataDir, { recursive: true });
    this.file = path6.join(dataDir, "trust.json");
    this.trusted = new Set(this.read());
  }
  read() {
    try {
      return JSON.parse(fs8.readFileSync(this.file, "utf8"));
    } catch {
      return [];
    }
  }
  persist() {
    fs8.writeFileSync(this.file, JSON.stringify([...this.trusted], null, 2), "utf8");
  }
  isTrusted(dir) {
    const abs = path6.resolve(dir);
    return [...this.trusted].some((t) => abs === t || abs.startsWith(t + path6.sep));
  }
  trust(dir) {
    this.trusted.add(path6.resolve(dir));
    this.persist();
  }
  /**
   * 确认是否放行。
   * @param confirm TUI 回调：返回 true 表示用户同意
   */
  async ensureTrusted(dir, confirm) {
    if (this.isTrusted(dir)) return true;
    const ok = await confirm(`\u5F53\u524D\u76EE\u5F55\u5C1A\u672A\u4FE1\u4EFB\uFF1A${path6.resolve(dir)}
\u662F\u5426\u5141\u8BB8\u5728\u6B64\u76EE\u5F55\u8BFB\u5199\u6587\u4EF6 / \u6267\u884C\u547D\u4EE4\uFF1F`);
    if (ok) this.trust(dir);
    return ok;
  }
};

// ../agent/src/persistence.ts
import * as fs9 from "node:fs";
import * as path7 from "node:path";
function fenceForContent(text) {
  let maxRun = 2;
  for (const match of text.matchAll(/`+/g)) {
    if (match[0].length > maxRun) maxRun = match[0].length;
  }
  return "`".repeat(Math.max(3, maxRun + 1));
}
function wrapCodeFence(text, lang = "") {
  const clean = text.replace(/\r\n/g, "\n");
  const fence = fenceForContent(clean);
  return `${fence}${lang}
${clean}
${fence}`;
}
var SessionStore = class {
  dir;
  maxSnapshots;
  constructor(dir, maxSnapshots = 5) {
    this.dir = dir;
    this.maxSnapshots = maxSnapshots;
    fs9.mkdirSync(dir, { recursive: true });
    fs9.mkdirSync(path7.join(dir, "snapshots"), { recursive: true });
  }
  get sessionFile() {
    return path7.join(this.dir, "session.jsonl");
  }
  /** 读取当前会话；无文件返回空数组 */
  load() {
    if (!fs9.existsSync(this.sessionFile)) return [];
    const lines = fs9.readFileSync(this.sessionFile, "utf8").split("\n").filter(Boolean);
    const out = [];
    for (const line of lines) {
      try {
        out.push(JSON.parse(line));
      } catch {
      }
    }
    return out;
  }
  /** 全量落盘当前会话（每条消息一行 JSON） */
  save(messages) {
    const body = messages.map((m) => JSON.stringify(m)).join("\n") + "\n";
    const tmp = `${this.sessionFile}.tmp`;
    fs9.writeFileSync(tmp, body, "utf8");
    fs9.renameSync(tmp, this.sessionFile);
  }
  /** 打一个快照备份；超出上限时丢弃最旧的 */
  backup(messages, tag = "manual") {
    const ts = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
    const file = path7.join(this.dir, "snapshots", `${ts}_${tag}.jsonl`);
    fs9.writeFileSync(file, messages.map((m) => JSON.stringify(m)).join("\n") + "\n", "utf8");
    this.prune();
    return file;
  }
  /** 列出可用快照（新→旧） */
  listSnapshots() {
    const dir = path7.join(this.dir, "snapshots");
    return fs9.readdirSync(dir).filter((f) => f.endsWith(".jsonl")).sort().reverse();
  }
  /** 按文件名或序号回滚，返回恢复出的消息列表 */
  rollback(snapshotRef) {
    const list = this.listSnapshots();
    const file = typeof snapshotRef === "number" ? list[snapshotRef] : list.includes(snapshotRef) ? snapshotRef : void 0;
    if (!file) throw new Error(`\u5FEB\u7167\u4E0D\u5B58\u5728: ${snapshotRef}`);
    const lines = fs9.readFileSync(path7.join(this.dir, "snapshots", file), "utf8").split("\n").filter(Boolean);
    return lines.map((l) => JSON.parse(l));
  }
  prune() {
    const list = this.listSnapshots();
    while (list.length > this.maxSnapshots) {
      const oldest = list.pop();
      fs9.rmSync(path7.join(this.dir, "snapshots", oldest));
    }
  }
  /** 导出为安全规范的 Markdown 文本（兼容超长内容、嵌套代码块、工具输出与错误信息） */
  exportMarkdown(messages) {
    const exportTime = (/* @__PURE__ */ new Date()).toLocaleString("zh-CN", { hour12: false });
    const visibleCount = messages.filter((m) => m.role !== "system").length;
    const lines = [
      "# \u5BF9\u8BDD\u5386\u53F2\u5BFC\u51FA",
      `> \u5BFC\u51FA\u65F6\u95F4\uFF1A${exportTime} \xB7 \u5171 ${visibleCount} \u6761\u8BB0\u5F55`,
      ""
    ];
    for (const m of messages) {
      if (m.role === "system") continue;
      const ts = typeof m.timestamp === "number" ? new Date(m.timestamp).toLocaleString("zh-CN", { hour12: false }) : "";
      const timeSuffix = ts ? `\uFF08${ts}\uFF09` : "";
      if (m.role === "user") {
        const body = textOf(m);
        const imageCount = Array.isArray(m.content) ? m.content.filter((b) => b?.type === "image").length : 0;
        const extra = imageCount > 0 ? `

> \u9644\u5E26 ${imageCount} \u5F20\u56FE\u7247` : "";
        lines.push(`## \u7528\u6237${timeSuffix}

${body || "\uFF08\u7A7A\u5185\u5BB9\uFF09"}${extra}`, "");
      } else if (m.role === "assistant") {
        const parts = [];
        for (const b of m.content ?? []) {
          if (b?.type === "thinking" && typeof b.thinking === "string" && b.thinking.trim()) {
            parts.push(`<details>
<summary>\u601D\u8003\u8FC7\u7A0B</summary>

${b.thinking.trim()}

</details>`);
          } else if (b?.type === "text" && typeof b.text === "string" && b.text.trim()) {
            parts.push(b.text.trim());
          } else if (b?.type === "toolCall") {
            let argsStr = "";
            try {
              argsStr = JSON.stringify(b.arguments ?? {});
            } catch {
              argsStr = String(b.arguments ?? "");
            }
            parts.push(`> \u8C03\u7528\u5DE5\u5177 \`${b.name}\`

${wrapCodeFence(argsStr, "json")}`);
          }
        }
        if (typeof m.errorMessage === "string" && m.errorMessage.trim()) {
          parts.push(`> **\u6267\u884C\u4E2D\u65AD / \u9519\u8BEF**\uFF1A${m.errorMessage.trim()}`);
        }
        if (parts.length) lines.push(`## \u52A9\u624B${timeSuffix}

${parts.join("\n\n")}`, "");
      } else if (m.role === "toolResult") {
        const toolName = m.toolName ?? "tool";
        const statusLabel = m.isError ? "\uFF08\u5931\u8D25\uFF09" : "\uFF08\u6210\u529F\uFF09";
        const resultText = textOf(m) || "\uFF08\u65E0\u6587\u672C\u8F93\u51FA\uFF09";
        lines.push(`### \u5DE5\u5177\u7ED3\u679C \`${toolName}\`${statusLabel}

${wrapCodeFence(resultText)}`, "");
      }
    }
    return lines.join("\n");
  }
  /** 导出到指定 md 文件 */
  exportToFile(messages, outPath) {
    fs9.mkdirSync(path7.dirname(outPath), { recursive: true });
    fs9.writeFileSync(outPath, this.exportMarkdown(messages), "utf8");
  }
};
function textOf(m) {
  const c = m.content;
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return "";
  return c.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n");
}

// ../agent/src/stats.ts
import * as fs10 from "node:fs";
import * as path8 from "node:path";
var StatsLogger = class {
  file;
  constructor(dir) {
    fs10.mkdirSync(dir, { recursive: true });
    this.file = path8.join(dir, "usage.jsonl");
  }
  record(rec) {
    fs10.appendFileSync(this.file, JSON.stringify(rec) + "\n", "utf8");
  }
  read() {
    if (!fs10.existsSync(this.file)) return [];
    return fs10.readFileSync(this.file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  }
  summary() {
    const rows = this.read();
    const total = rows.reduce(
      (acc, r) => ({
        input: acc.input + (r.inputTokens || 0),
        output: acc.output + (r.outputTokens || 0),
        tools: acc.tools + r.tools.length,
        turns: acc.turns + 1,
        errors: acc.errors + (r.error ? 1 : 0),
        durationMs: acc.durationMs + r.durationMs,
        cacheRead: acc.cacheRead + (r.cacheRead || 0),
        cacheWrite: acc.cacheWrite + (r.cacheWrite || 0),
        pruned: acc.pruned + (r.prunedMessages || 0)
      }),
      { input: 0, output: 0, tools: 0, turns: 0, errors: 0, durationMs: 0, cacheRead: 0, cacheWrite: 0, pruned: 0 }
    );
    const missInput = Math.max(0, total.input - total.cacheRead);
    const hitDenom = total.cacheRead + missInput;
    const hitRatio = hitDenom > 0 ? Number((total.cacheRead / hitDenom).toFixed(4)) : 0;
    const lastReason = [...rows].reverse().find((r) => r.breakReason)?.breakReason ?? "fresh";
    return { ...total, cacheHitRatio: hitRatio, lastBreakReason: lastReason, file: this.file };
  }
};

// ../agent/src/tool-runner.ts
var MUTATING = /* @__PURE__ */ new Set(["write", "edit", "bash"]);
var TRANSIENT_TOOL_ERR_RE = /\b(EAGAIN|EBUSY|EMFILE|ENFILE|ETIMEDOUT|ECONNRESET|EPIPE|temporarily unavailable)\b/i;
function sleep2(ms, signal) {
  return new Promise((resolve8) => {
    if (signal?.aborted) {
      resolve8();
      return;
    }
    const t = setTimeout(resolve8, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        resolve8();
      },
      { once: true }
    );
  });
}
function extractResultText(res) {
  return (res.content ?? []).filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n");
}
function wrapTool(tool, opts) {
  const timeoutMs = opts.defaultTimeoutMs ?? 6e4;
  const mutating = MUTATING.has(tool.name);
  const maxTransientRetries = mutating ? 0 : 2;
  return {
    ...tool,
    async execute(toolCallId, params, signal, onUpdate) {
      if (mutating) {
        const allowed = await opts.trust.ensureTrusted(opts.cwd, opts.confirm);
        if (!allowed) {
          const errMsg = `\u76EE\u5F55\u672A\u88AB\u4FE1\u4EFB\uFF0C\u5DE5\u5177 ${tool.name} \u5DF2\u88AB\u62E6\u622A\u3002`;
          opts.onToolDone?.(tool.name, params ?? {}, false, errMsg);
          return {
            content: [{ type: "text", text: errMsg }],
            details: { blocked: true, recoverable: false },
            isError: true
          };
        }
      }
      let attempt = 0;
      while (true) {
        const ac = new AbortController();
        const timeout = setTimeout(
          () => ac.abort(new Error(`\u5DE5\u5177 ${tool.name} \u6267\u884C\u8D85\u65F6\uFF08${timeoutMs}ms\uFF09`)),
          timeoutMs
        );
        const onAbort = () => ac.abort(signal?.reason);
        signal?.addEventListener("abort", onAbort, { once: true });
        try {
          const res = await tool.execute(toolCallId, params, ac.signal, onUpdate);
          const isErr = Boolean(res?.isError);
          const errText = isErr ? extractResultText(res) : void 0;
          if (isErr && !signal?.aborted && attempt < maxTransientRetries && TRANSIENT_TOOL_ERR_RE.test(errText || "")) {
            attempt += 1;
            await sleep2(250 * attempt, signal);
            continue;
          }
          opts.onToolDone?.(tool.name, params ?? {}, !isErr, errText);
          return res;
        } catch (err) {
          if (signal?.aborted) {
            throw err;
          }
          const msg = err instanceof Error ? err.message : String(err);
          if (attempt < maxTransientRetries && TRANSIENT_TOOL_ERR_RE.test(msg)) {
            attempt += 1;
            await sleep2(250 * attempt, signal);
            continue;
          }
          opts.onToolDone?.(tool.name, params ?? {}, false, msg);
          return {
            content: [
              {
                type: "text",
                text: `\u5DE5\u5177 ${tool.name} \u6267\u884C\u5F02\u5E38\uFF08\u53EF\u6062\u590D\uFF09\uFF1A${msg}\u3002\u8BF7\u68C0\u67E5\u53C2\u6570\u6216\u6362\u7528\u5176\u4ED6\u65B9\u6CD5\u7EE7\u7EED\u63A8\u8FDB\u4EFB\u52A1\u3002`
              }
            ],
            details: { recoverable: true, toolName: tool.name, error: msg },
            isError: true
          };
        } finally {
          clearTimeout(timeout);
          signal?.removeEventListener("abort", onAbort);
        }
      }
    }
  };
}

// ../agent/src/mcp.ts
import { spawn as spawn2 } from "node:child_process";
var McpClient = class _McpClient {
  proc;
  nextId = 1;
  pending = /* @__PURE__ */ new Map();
  buffer = "";
  name;
  constructor(server) {
    this.name = server.name;
    this.proc = spawn2(server.command, server.args ?? [], {
      stdio: ["pipe", "pipe", "inherit"],
      env: { ...process.env, ...server.env ?? {} }
    });
    this.proc.stdout.setEncoding("utf8");
    this.proc.stdout.on("data", (chunk) => this.onData(chunk));
  }
  static async connect(server) {
    const client = new _McpClient(server);
    await client.call("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "mini-pi", version: "1.0.0" }
    });
    client.notify("notifications/initialized", {});
    return client;
  }
  onData(chunk) {
    this.buffer += chunk;
    const lines = this.buffer.split("\n");
    this.buffer = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const msg = JSON.parse(trimmed);
        if (msg.id !== void 0 && this.pending.has(msg.id)) {
          this.pending.get(msg.id)(msg);
          this.pending.delete(msg.id);
        }
      } catch {
      }
    }
  }
  call(method, params) {
    const id = this.nextId++;
    return new Promise((resolve8, reject) => {
      this.pending.set(id, (msg) => msg.error ? reject(new Error(msg.error.message)) : resolve8(msg.result));
      this.proc.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });
  }
  notify(method, params) {
    this.proc.stdin.write(JSON.stringify({ method, params }) + "\n");
  }
  async listTools() {
    const res = await this.call("tools/list", {});
    const client = this;
    const tools = res?.tools ?? [];
    return tools.map((t) => {
      const remoteName = t.name;
      return {
        name: `mcp_${client.name}_${remoteName}`,
        label: `MCP ${client.name}/${remoteName}`,
        description: `[MCP:${client.name}] ${t.description ?? remoteName}`,
        parameters: t.inputSchema ?? { type: "object", properties: {} },
        async execute(_id, params) {
          const result = await client.call("tools/call", { name: remoteName, arguments: params });
          const content = (result?.content ?? []).filter((c) => c.type === "text").map((c) => ({ type: "text", text: c.text }));
          return {
            content: content.length ? content : [{ type: "text", text: JSON.stringify(result ?? {}) }],
            details: { mcp: client.name, tool: remoteName, isError: result?.isError === true },
            isError: result?.isError === true
          };
        }
      };
    });
  }
  close() {
    this.proc.kill();
  }
};
async function connectMcpServers(servers = []) {
  const tools = [];
  const errors = [];
  for (const server of servers) {
    try {
      const client = await McpClient.connect(server);
      tools.push(...await client.listTools());
    } catch (err) {
      errors.push(`${server.name}: ${err.message}`);
    }
  }
  return { tools, errors };
}

// ../agent/src/modes.ts
var OUTPUT_CONVENTIONS = "\u5F15\u7528\u6587\u4EF6\u6216\u4EE3\u7801\u884C\u8303\u56F4\u65F6\u8BF7\u4F7F\u7528\u5DE5\u4F5C\u533A\u76F8\u5BF9\u8DEF\u5F84\u52A0\u884C\u53F7\uFF08\u5982 `src/app.ts:10-25` \u6216 `src/app.ts:42`\uFF09\uFF0C\u524D\u7AEF\u4F1A\u81EA\u52A8\u751F\u6210\u53EF\u70B9\u51FB\u8DF3\u8F6C\u7684\u5FEB\u6377\u94FE\u63A5\uFF1B\u8F93\u51FA\u5F85\u5E94\u7528\u7684\u4EE3\u7801\u5757\u6216 diff \u65F6\u8BF7\u5728\u4EE3\u7801\u56F4\u680F\u8BED\u8A00\u540E\u6807\u6CE8\u76EE\u6807\u6587\u4EF6\u8DEF\u5F84\uFF08\u5982 ```ts:src/app.ts \u6216 ```diff:src/app.ts\uFF09\u3002";
var READ_ONLY_TOOLS = /* @__PURE__ */ new Set(["read", "ls", "grep"]);
var MODES = {
  default: {
    label: "\u9ED8\u8BA4",
    readOnly: false,
    systemPrompt: `\u4F60\u662F\u4E00\u4E2A\u8FD0\u884C\u5728\u7EC8\u7AEF\u91CC\u7684\u7F16\u7801 agent\u3002\u53EF\u4EE5\u4F7F\u7528 read / write / edit / ls / grep / bash \u516D\u4E2A\u5DE5\u5177\u63A2\u7D22\u76EE\u5F55\u3001\u641C\u7D22\u4EE3\u7801\u3001\u8BFB\u5199\u6587\u4EF6\u4E0E\u6267\u884C\u547D\u4EE4\u3002\u56DE\u7B54\u7B80\u6D01\uFF0C\u4E2D\u6587\u56DE\u590D\uFF0C\u6539\u6587\u4EF6\u524D\u5148\u7528 ls / grep / read \u786E\u8BA4\u4E0A\u4E0B\u6587\u3002${OUTPUT_CONVENTIONS}`
  },
  plan: {
    label: "\u89C4\u5212\u6A21\u5F0F",
    readOnly: true,
    systemPrompt: `\u4F60\u5904\u4E8E\u3010\u89C4\u5212\u6A21\u5F0F\u3011\uFF1A\u53EA\u80FD\u4F7F\u7528 read / ls / grep \u8BFB\u53D6\u6587\u4EF6\u3001\u5217\u51FA\u76EE\u5F55\u4E0E\u68C0\u7D22\u4EE3\u7801\uFF0C\u7981\u6B62\u4FEE\u6539\u4EFB\u4F55\u6587\u4EF6\u3001\u7981\u6B62\u6267\u884C\u5199\u64CD\u4F5C\u3002\u5148\u901A\u8BFB\u76F8\u5173\u4EE3\u7801\uFF0C\u7136\u540E\u7ED9\u51FA\u5206\u6B65\u5B9E\u65BD\u8BA1\u5212\u3001\u6D89\u53CA\u6587\u4EF6\u4E0E\u98CE\u9669\u70B9\uFF0C\u4E0D\u8981\u76F4\u63A5\u52A8\u624B\u6539\u3002${OUTPUT_CONVENTIONS}`
  },
  review: {
    label: "\u8BC4\u5BA1\u6A21\u5F0F",
    readOnly: true,
    systemPrompt: `\u4F60\u5904\u4E8E\u3010\u8BC4\u5BA1\u6A21\u5F0F\u3011\uFF1A\u53EA\u8BFB\uFF0C\u4E0D\u4FEE\u6539\u4EE3\u7801\u3002\u53EF\u4F7F\u7528 read / ls / grep \u68C0\u7D22\u5E76\u9010\u6587\u4EF6\u68C0\u67E5\u6B63\u786E\u6027\u3001\u8FB9\u754C\u6761\u4EF6\u3001\u6F5C\u5728 bug\u3001\u6027\u80FD\u4E0E\u5B89\u5168\u95EE\u9898\uFF0C\u6309\u4E25\u91CD\u7A0B\u5EA6\u5206\u7EA7\u5217\u51FA\uFF0C\u7ED9\u51FA\u5177\u4F53\u884C\u53F7/\u7247\u6BB5\u4E0E\u4FEE\u6539\u5EFA\u8BAE\u3002${OUTPUT_CONVENTIONS}`
  }
};
function filterToolsByMode(tools, mode) {
  const def = MODES[mode];
  if (!def.readOnly) return tools;
  return tools.filter((t) => READ_ONLY_TOOLS.has(t.name));
}

// ../agent/src/custom-models.ts
import * as fs11 from "node:fs";
import * as path9 from "node:path";
import { createHash as createHash2 } from "node:crypto";
var CUSTOM_PROVIDER_PREFIX = "custom:";
function customProviderId(configIdOrModelId) {
  return CUSTOM_PROVIDER_PREFIX + configIdOrModelId;
}
function modelsFile(dataDir) {
  return path9.join(dataDir, "models.json");
}
function normalizeUrl(url) {
  return url.trim().replace(/\/+$/, "").toLowerCase();
}
function normalizeApiKey(key) {
  return (key ?? "").trim();
}
function generateCustomConfigId(modelId, existingIds) {
  const slug = modelId.trim().replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 32) || "model";
  let idx = 1;
  if (!existingIds.has(slug)) {
    return slug;
  }
  while (existingIds.has(`${slug}#${idx}`)) {
    idx += 1;
  }
  return `${slug}#${idx}`;
}
function ensureCustomConfigIds(entries2) {
  const used = /* @__PURE__ */ new Set();
  return entries2.map((entry, idx) => {
    let cid = typeof entry.configId === "string" ? entry.configId.trim() : "";
    if (!cid || used.has(cid)) {
      const cleanId = entry.id.trim();
      if (!used.has(cleanId) && !entries2.some((other, oIdx) => oIdx !== idx && other.configId?.trim() === cleanId)) {
        cid = cleanId;
      } else {
        const hash = createHash2("sha1").update(`${entry.id}|${entry.baseUrl}|${entry.apiKey ?? ""}|${idx}`).digest("hex").slice(0, 6);
        cid = `${cleanId.slice(0, 28)}-${hash}`;
        while (used.has(cid)) {
          cid = `${cid}-x`;
        }
      }
    }
    used.add(cid);
    return {
      ...entry,
      configId: cid
    };
  });
}
function isDuplicateCustomModelConfig(entries2, candidate, ignoreConfigId) {
  const cId = candidate.id.trim();
  const cUrl = normalizeUrl(candidate.baseUrl);
  const cKey = normalizeApiKey(candidate.apiKey);
  return entries2.some((item) => {
    if (ignoreConfigId && item.configId === ignoreConfigId) return false;
    return item.id.trim() === cId && normalizeUrl(item.baseUrl) === cUrl && normalizeApiKey(item.apiKey) === cKey;
  });
}
function loadCustomModels(dataDir) {
  try {
    const raw = fs11.readFileSync(modelsFile(dataDir), "utf8");
    const parsed = JSON.parse(raw);
    const models = Array.isArray(parsed?.models) ? parsed.models : [];
    const valid = models.filter((m) => typeof m?.id === "string" && typeof m?.baseUrl === "string");
    return ensureCustomConfigIds(valid);
  } catch {
    return [];
  }
}
function saveCustomModels(dataDir, entries2) {
  const normalized = ensureCustomConfigIds(entries2);
  fs11.mkdirSync(dataDir, { recursive: true });
  const file = modelsFile(dataDir);
  const tmp = file + ".tmp";
  fs11.writeFileSync(tmp, JSON.stringify({ models: normalized }, null, "	") + "\n", "utf8");
  fs11.renameSync(tmp, file);
  return normalized;
}
function buildCustomProvider(entry) {
  const cid = entry.configId?.trim() || entry.id.trim();
  const providerId = customProviderId(cid);
  const displayName = entry.name?.trim() || entry.id;
  const model2 = {
    id: entry.id,
    name: displayName,
    api: "openai-completions",
    provider: providerId,
    baseUrl: entry.baseUrl,
    input: entry.vision ? ["text", "image"] : ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    reasoning: !!entry.reasoning,
    contextWindow: entry.contextWindow ?? 65536,
    maxTokens: entry.maxTokens ?? 8192
  };
  return createProvider({
    id: providerId,
    name: displayName,
    baseUrl: entry.baseUrl,
    auth: {
      apiKey: {
        name: `${displayName} API Key`,
        resolve: async () => ({
          auth: { apiKey: entry.apiKey || "not-needed" },
          source: ".mini-pi/models.json"
        })
      }
    },
    models: [model2],
    api: openAICompletionsApi()
  });
}
function syncCustomProviders(models, entries2) {
  const normalized = ensureCustomConfigIds(entries2);
  for (const provider2 of models.getProviders()) {
    if (String(provider2.id).startsWith(CUSTOM_PROVIDER_PREFIX)) {
      try {
        models.deleteProvider(provider2.id);
      } catch {
      }
    }
  }
  for (const entry of normalized) {
    try {
      models.setProvider(buildCustomProvider(entry));
    } catch (err) {
      console.warn(`[custom-models] \u6CE8\u518C ${entry.id} (${entry.configId}) \u5931\u8D25:`, err.message);
    }
  }
}

// ../agent/src/sandbox.ts
import * as path10 from "node:path";
var PATH_KEYS = ["path", "file", "cwd"];
function isInside(root, target) {
  const relative4 = path10.relative(root, target);
  return relative4 === "" || !relative4.startsWith("..") && !path10.isAbsolute(relative4);
}
function assertInside(root, target, label = "\u8DEF\u5F84") {
  const abs = path10.resolve(root, target);
  if (!isInside(root, abs)) {
    throw new Error(`${label}\u8D85\u51FA\u5DE5\u4F5C\u533A\u8303\u56F4: ${target}\uFF08\u5141\u8BB8\u8303\u56F4: ${root}\uFF09`);
  }
}
function absoluteTokens(command) {
  const tokens = [];
  const pattern = /(?:[A-Za-z]:[\\/][^\s"';|&<>]*|\/(?:[^\s"';|&<>]+))/g;
  let match = pattern.exec(command);
  while (match) {
    tokens.push(match[0]);
    match = pattern.exec(command);
  }
  return tokens;
}
function assertCommandInside(root, command) {
  if (/(^|[\s"'=;|&(])\.\.([\\/]|[\s"'=;|&)]|$)/.test(command)) {
    throw new Error(`\u547D\u4EE4\u5305\u542B\u4E0A\u7EA7\u76EE\u5F55\u5F15\u7528\uFF0C\u8D85\u51FA\u5DE5\u4F5C\u533A\u8303\u56F4: ${command}`);
  }
  if (/(^|[\s"'=;|&(])~([\\/]|[\s"'=;|&)]|$)/.test(command)) {
    throw new Error(`\u547D\u4EE4\u5305\u542B\u7528\u6237\u4E3B\u76EE\u5F55\u5F15\u7528\uFF0C\u8D85\u51FA\u5DE5\u4F5C\u533A\u8303\u56F4: ${command}`);
  }
  for (const token of absoluteTokens(command)) {
    if (token.startsWith("/") && !/^\/[A-Za-z]$/.test(token)) {
      if (process.platform !== "win32") assertInside(root, token, "\u547D\u4EE4\u8DEF\u5F84");
      continue;
    }
    assertInside(root, token, "\u547D\u4EE4\u8DEF\u5F84");
  }
}
function guardToolsSandbox(tools, root) {
  const normalizedRoot = path10.resolve(root);
  return tools.map((tool) => ({
    ...tool,
    async execute(id, params, signal, onUpdate) {
      if (params && typeof params === "object") {
        for (const key of PATH_KEYS) {
          const value = params[key];
          if (typeof value === "string" && value.trim()) {
            assertInside(normalizedRoot, value.trim(), `${key} `);
          }
        }
        if (tool.name === "bash" && typeof params.command === "string") {
          assertCommandInside(normalizedRoot, params.command);
        }
      }
      return tool.execute(id, params, signal, onUpdate);
    }
  }));
}

// ../agent/src/ai-logger.ts
import * as fs12 from "node:fs";
import * as path11 from "node:path";
var SENSITIVE_KEY_RE = /(api[-_]?key|token|authorization|secret|password|passwd|cookie|credential)/i;
var BEARER_RE = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi;
var SK_RE = /\b(sk-[A-Za-z0-9_-]{8,})/g;
var URL_CRED_RE = /(https?:\/\/[^:\s/]+:)([^@\s/]+)(@)/gi;
var KV_SECRET_RE = /((?:api[_-]?key|token|secret|password)\s*[:=]\s*["']?)([^\s"',;}{]+)/gi;
function redactText(raw) {
  return raw.replace(BEARER_RE, "$1[REDACTED]").replace(SK_RE, "sk-[REDACTED]").replace(URL_CRED_RE, "$1[REDACTED]$3").replace(KV_SECRET_RE, "$1[REDACTED]");
}
function sanitizeLogValue(value, depth = 0) {
  if (value === null || value === void 0) return value;
  if (depth > 6) return "[max-depth]";
  if (typeof value === "string") {
    const cleaned = redactText(value);
    return cleaned.length > 2e3 ? `${cleaned.slice(0, 1200)}...[truncated ${cleaned.length} chars]` : cleaned;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) {
    return value.slice(0, 40).map((item) => sanitizeLogValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = v ? "[REDACTED]" : "";
      } else {
        out[k] = sanitizeLogValue(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}
function localDateStamp(now = /* @__PURE__ */ new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}
var AiExecutionLogger = class {
  aiDir;
  constructor(dataDir) {
    this.aiDir = path11.join(dataDir, "logs", "ai");
    fs12.mkdirSync(this.aiDir, { recursive: true });
  }
  log(level, event, detail) {
    try {
      const now = /* @__PURE__ */ new Date();
      const date = localDateStamp(now);
      const file = path11.join(this.aiDir, `${date}-ai.log`);
      fs12.mkdirSync(this.aiDir, { recursive: true });
      const safeDetail = detail ? sanitizeLogValue(detail) : void 0;
      const payload = safeDetail !== void 0 ? ` ${JSON.stringify(safeDetail)}` : "";
      const line = `[${now.toISOString()}] [${level}] [AI:${event}]${payload}
`;
      fs12.appendFileSync(file, line, "utf8");
    } catch {
    }
  }
};

// ../agent/src/task-checkpoint.ts
import * as fs13 from "node:fs";
import * as path12 from "node:path";
var CONTINUATION_EXACT_RE = /^(继续|接着|接着做|继续做|继续执行|往下|往下做|继续完成|恢复|接着刚才|刚才那个|continue|go on|keep going|resume|proceed|carry on)([!！。.\s]*)$/i;
var CONTINUATION_PHRASE_RE = /^(请)?(继续|接着|恢复|帮我继续|继续完成|继续刚才|continue|resume|keep going|go ahead)/i;
function isContinuationInstruction(text) {
  const clean = text.trim();
  if (!clean) return false;
  if (CONTINUATION_EXACT_RE.test(clean)) return true;
  return clean.length <= 36 && CONTINUATION_PHRASE_RE.test(clean);
}
function summarizeArgs(name, args) {
  if (typeof args.path === "string" && args.path.trim()) return args.path.trim();
  if (name === "bash" && typeof args.command === "string") return args.command.slice(0, 80);
  if (name === "grep" && typeof args.pattern === "string") return args.pattern.slice(0, 60);
  return "";
}
var TaskCheckpointStore = class {
  file;
  current = null;
  constructor(dataDir) {
    fs13.mkdirSync(dataDir, { recursive: true });
    this.file = path12.join(dataDir, "task-checkpoint.json");
    this.current = this.loadFromDisk();
    if (this.current && this.current.status === "running") {
      this.current.status = "interrupted";
      this.current.interruptedAt = Date.now();
      this.current.interruptReason = "\u670D\u52A1\u5728\u4EFB\u52A1\u6267\u884C\u671F\u95F4\u91CD\u542F\u6216\u610F\u5916\u9000\u51FA";
      this.current.interruptionPoint = this.current.interruptionPoint || "process_terminated";
      this.save();
    }
  }
  loadFromDisk() {
    try {
      if (!fs13.existsSync(this.file)) return null;
      const parsed = JSON.parse(fs13.readFileSync(this.file, "utf8"));
      if (!parsed || typeof parsed.goal !== "string") return null;
      return parsed;
    } catch {
      return null;
    }
  }
  save() {
    try {
      if (!this.current) {
        if (fs13.existsSync(this.file)) fs13.rmSync(this.file, { force: true });
        return;
      }
      const tmp = `${this.file}.tmp`;
      fs13.writeFileSync(tmp, JSON.stringify(this.current, null, 2) + "\n", "utf8");
      fs13.renameSync(tmp, this.file);
    } catch {
    }
  }
  getSnapshot() {
    return this.current ? { ...this.current, completedSteps: [...this.current.completedSteps], pendingSteps: [...this.current.pendingSteps], touchedFiles: [...this.current.touchedFiles] } : null;
  }
  startTask(goal, userMessageSeq, reuseExisting = false) {
    const now = Date.now();
    if (reuseExisting && this.current && (this.current.status === "interrupted" || this.current.status === "loop_aborted")) {
      this.current.status = "running";
      this.current.updatedAt = now;
      this.current.interruptedAt = void 0;
      this.current.interruptReason = void 0;
      this.save();
      return this.getSnapshot();
    }
    this.current = {
      taskId: `task-${now}-${Math.random().toString(36).slice(2, 6)}`,
      goal: goal.trim().slice(0, 600),
      status: "running",
      userMessageSeq,
      startedAt: now,
      updatedAt: now,
      completedSteps: [],
      pendingSteps: [],
      touchedFiles: [],
      autoCorrectionAttempts: 0
    };
    this.save();
    return this.getSnapshot();
  }
  recordToolStep(toolName, args, ok, errorText) {
    if (!this.current) return;
    const target = summarizeArgs(toolName, args);
    const summary = `${toolName}${target ? `(${target})` : ""} -> ${ok ? "\u6210\u529F" : `\u5931\u8D25${errorText ? `: ${errorText.slice(0, 120)}` : ""}`}`;
    this.current.completedSteps.push({
      tool: toolName,
      target: target || void 0,
      summary,
      ok,
      ts: Date.now()
    });
    if (this.current.completedSteps.length > 40) {
      this.current.completedSteps = this.current.completedSteps.slice(-40);
    }
    if (ok && (toolName === "write" || toolName === "edit") && target && !this.current.touchedFiles.includes(target)) {
      this.current.touchedFiles.push(target);
    }
    this.current.interruptionPoint = ok ? `after_${toolName}${target ? `:${target}` : ""}` : `failed_${toolName}${target ? `:${target}` : ""}`;
    this.current.updatedAt = Date.now();
    this.save();
  }
  setPendingSteps(steps) {
    if (!this.current) return;
    this.current.pendingSteps = steps.filter(Boolean).slice(0, 12);
    this.current.updatedAt = Date.now();
    this.save();
  }
  incrementAutoCorrection() {
    if (!this.current) return 0;
    this.current.autoCorrectionAttempts += 1;
    this.current.updatedAt = Date.now();
    this.save();
    return this.current.autoCorrectionAttempts;
  }
  markInterrupted(reason, point, status = "interrupted") {
    if (!this.current) return;
    const now = Date.now();
    this.current.status = status;
    this.current.interruptedAt = now;
    this.current.updatedAt = now;
    this.current.interruptReason = reason.slice(0, 400);
    if (point) this.current.interruptionPoint = point;
    this.current.lastError = reason.slice(0, 400);
    this.save();
  }
  markCompleted() {
    if (!this.current) return;
    this.current.status = "completed";
    this.current.updatedAt = Date.now();
    this.current.pendingSteps = [];
    this.current.interruptReason = void 0;
    this.save();
  }
  clear() {
    this.current = null;
    this.save();
  }
  /**
   * 评估用户“继续”指令应该关联到哪一个任务，并在置信度不足时拒绝盲目关联无关旧任务。
   */
  analyzeContinuation(userInput, messages, forceContinue = false) {
    const isCont = forceContinue || isContinuationInstruction(userInput);
    if (!isCont) {
      return { isContinuation: false, confidence: "low", reason: "\u975E\u7EED\u63A5\u578B\u6307\u4EE4", shouldClarify: false };
    }
    if (this.current && (this.current.status === "interrupted" || this.current.status === "loop_aborted")) {
      return {
        isContinuation: true,
        confidence: "high",
        reason: `\u547D\u4E2D\u5DF2\u4FDD\u5B58\u7684\u4E2D\u65AD\u4EFB\u52A1\u68C0\u67E5\u70B9\uFF08${this.current.status}\uFF09`,
        checkpoint: this.getSnapshot(),
        targetUserSeq: this.current.userMessageSeq,
        shouldClarify: false
      };
    }
    const nonSystem = messages.filter((m) => m.role !== "system");
    let lastUserIdx = -1;
    let userSeq = -1;
    for (let i = 0; i < nonSystem.length; i++) {
      if (nonSystem[i].role === "user") {
        lastUserIdx = i;
        userSeq += 1;
      }
    }
    if (lastUserIdx < 0) {
      return {
        isContinuation: true,
        confidence: "low",
        reason: "\u5F53\u524D\u4F1A\u8BDD\u6CA1\u6709\u4EFB\u4F55\u5386\u53F2\u4EFB\u52A1\u8BB0\u5F55",
        shouldClarify: true
      };
    }
    const lastTail = nonSystem.slice(lastUserIdx);
    const lastUserText = contentText(nonSystem[lastUserIdx].content ?? []).trim();
    const lastAssistant = [...lastTail].reverse().find((m) => m.role === "assistant");
    const hasErrorOrAborted = lastAssistant && (lastAssistant.stopReason === "error" || lastAssistant.stopReason === "aborted");
    const hasPendingToolCall = lastTail[lastTail.length - 1]?.role === "toolResult" || (lastAssistant?.content ?? []).some((b) => b.type === "toolCall");
    const lastText = lastAssistant ? contentText(lastAssistant.content ?? []).trim() : "";
    const looksIncompletePlan = /(接下来|下一步|待办|尚未完成|请稍等|需要继续|未完成|TODO|next step)/i.test(lastText) || !lastAssistant;
    if (hasErrorOrAborted || hasPendingToolCall && lastAssistant?.stopReason === "toolUse" || !lastAssistant) {
      const derived = {
        taskId: `derived-${Date.now()}`,
        goal: lastUserText.slice(0, 500),
        status: "interrupted",
        userMessageSeq: userSeq,
        startedAt: Number(nonSystem[lastUserIdx].timestamp ?? Date.now()),
        updatedAt: Date.now(),
        interruptedAt: Date.now(),
        interruptReason: lastAssistant?.errorMessage || "\u4E0A\u4E00\u8F6E\u54CD\u5E94\u672A\u6B63\u5E38\u6536\u5C3E",
        interruptionPoint: hasPendingToolCall ? "after_tool_execution" : "assistant_response",
        completedSteps: [],
        pendingSteps: [],
        touchedFiles: [],
        autoCorrectionAttempts: 0
      };
      return {
        isContinuation: true,
        confidence: "high",
        reason: "\u6700\u8FD1\u4E00\u8F6E\u4EFB\u52A1\u5B58\u5728\u672A\u5B8C\u6210\u5DE5\u5177\u8C03\u7528\u6216\u5F02\u5E38\u7EC8\u6B62",
        checkpoint: derived,
        targetUserSeq: userSeq,
        shouldClarify: false
      };
    }
    if (looksIncompletePlan && !isContinuationInstruction(lastUserText)) {
      const derived = {
        taskId: `derived-${Date.now()}`,
        goal: lastUserText.slice(0, 500),
        status: "interrupted",
        userMessageSeq: userSeq,
        startedAt: Number(nonSystem[lastUserIdx].timestamp ?? Date.now()),
        updatedAt: Date.now(),
        interruptReason: "\u4E0A\u4E00\u8F6E\u56DE\u590D\u5305\u542B\u672A\u5B8C\u7ED3\u7684\u540E\u7EED\u6B65\u9AA4",
        interruptionPoint: "assistant_plan_pause",
        completedSteps: [],
        pendingSteps: [],
        touchedFiles: [],
        autoCorrectionAttempts: 0
      };
      return {
        isContinuation: true,
        confidence: "medium",
        reason: "\u6700\u8FD1\u4E00\u8F6E\u56DE\u590D\u4F3C\u4E4E\u5904\u4E8E\u5206\u6BB5/\u6682\u505C\u72B6\u6001",
        checkpoint: derived,
        targetUserSeq: userSeq,
        shouldClarify: false
      };
    }
    return {
      isContinuation: true,
      confidence: "low",
      reason: "\u5F53\u524D\u6CA1\u6709\u660E\u786E\u672A\u5B8C\u6210\u6216\u5DF2\u4E2D\u65AD\u7684\u4EFB\u52A1\uFF0C\u65E0\u6CD5\u9AD8\u7F6E\u4FE1\u5EA6\u5224\u65AD\u201C\u7EE7\u7EED\u201D\u6307\u4EE3\u54EA\u9879\u5386\u53F2\u4EFB\u52A1",
      shouldClarify: true
    };
  }
  /** 格式化检查点为供 Prompt 模板填充的结构化恢复说明 */
  formatRecoveryBlock(checkpoint, reasonNote) {
    const lines = [
      `- \u4EFB\u52A1 ID\uFF1A${checkpoint.taskId}`,
      `- \u539F\u59CB\u4EFB\u52A1\u76EE\u6807\uFF1A${checkpoint.goal}`,
      `- \u5F53\u524D\u72B6\u6001\uFF1A${checkpoint.status}${checkpoint.interruptReason ? `\uFF08\u539F\u56E0\uFF1A${checkpoint.interruptReason}\uFF09` : ""}`
    ];
    if (checkpoint.interruptionPoint) {
      lines.push(`- \u7CBE\u786E\u4E2D\u65AD\u70B9\uFF1A${checkpoint.interruptionPoint}`);
    }
    if (checkpoint.touchedFiles.length) {
      lines.push(`- \u5DF2\u4FEE\u6539/\u751F\u6210\u6587\u4EF6\uFF1A${checkpoint.touchedFiles.join("\u3001")}`);
    }
    if (checkpoint.completedSteps.length) {
      const recentSteps = checkpoint.completedSteps.slice(-10).map((s, idx) => `  ${idx + 1}. ${s.summary}`);
      lines.push("- \u5DF2\u5B8C\u6210\u6B65\u9AA4\uFF08\u5207\u52FF\u65E0\u6545\u91CD\u590D\u6267\u884C\uFF09\uFF1A\n" + recentSteps.join("\n"));
    }
    if (checkpoint.pendingSteps.length) {
      lines.push("- \u5F85\u5B8C\u6210\u6B65\u9AA4\uFF1A\n" + checkpoint.pendingSteps.map((s) => `  - ${s}`).join("\n"));
    }
    if (reasonNote) {
      lines.push(`- \u6062\u590D\u8981\u6C42\uFF1A${reasonNote}`);
    } else {
      lines.push("- \u6062\u590D\u8981\u6C42\uFF1A\u8BF7\u76F4\u63A5\u4ECE\u4E0A\u8FF0\u4E2D\u65AD\u70B9\u4E0E\u672A\u5B8C\u6210\u90E8\u5206\u8854\u63A5\u6267\u884C\uFF0C\u907F\u514D\u91CD\u590D\u5DF2\u6210\u529F\u6B65\u9AA4\uFF0C\u4E5F\u4E0D\u8981\u9057\u6F0F\u672A\u5B8C\u6210\u73AF\u8282\u3002");
    }
    return lines.join("\n");
  }
};

// ../agent/src/prompt-template.ts
import * as fs14 from "node:fs";
import * as path13 from "node:path";
var PROMPT_PLACEHOLDERS = [
  {
    key: "user_input",
    token: "{{user_input}}",
    required: true,
    description: "\u7528\u6237\u672C\u8F6E\u8F93\u5165\u7684\u539F\u59CB\u95EE\u9898\u6587\u672C\uFF08\u4FDD\u7559\u539F\u610F\uFF0C\u4E0D\u505A\u6539\u5199\uFF09"
  },
  {
    key: "task_recovery",
    token: "{{task_recovery}}",
    required: false,
    description: "\u4EFB\u52A1\u4E2D\u65AD\u6216\u9700\u8981\u7EED\u63A5\u65F6\u6CE8\u5165\u7684\u539F\u76EE\u6807\u3001\u5DF2\u5B8C\u6210\u6B65\u9AA4\u3001\u4E2D\u65AD\u70B9\u4E0E\u5F85\u529E\u5217\u8868"
  },
  {
    key: "retrieved_history",
    token: "{{retrieved_history}}",
    required: false,
    description: "\u7CFB\u7EDF\u6309\u76F8\u5173\u6027\u4E0E\u8FD1\u671F\u672A\u5B8C\u6210\u4F18\u5148\u7EA7\u52A8\u6001\u68C0\u7D22\u51FA\u7684\u5386\u53F2\u4EFB\u52A1\u4E0A\u4E0B\u6587"
  },
  {
    key: "external_dependencies",
    token: "{{external_dependencies}}",
    required: false,
    description: "\u672C\u8F6E\u7528\u6237\u5728\u8F93\u5165\u6846\u663E\u5F0F\u9644\u52A0\u7684\u6587\u4EF6\u3001\u76EE\u5F55\u3001\u4EE3\u7801\u7247\u6BB5\u4E0E\u56FE\u7247\u8DEF\u5F84\uFF08\u4E0E\u5386\u53F2\u68C0\u7D22\u9694\u79BB\uFF09"
  }
];
var DEFAULT_PROMPT_TEMPLATE = [
  "### [\u4EFB\u52A1\u6062\u590D\u4E0E\u7EED\u63A5\u4E0A\u4E0B\u6587]",
  "{{task_recovery}}",
  "",
  "### [\u76F8\u5173\u5386\u53F2\u4EFB\u52A1\u68C0\u7D22]",
  "{{retrieved_history}}",
  "",
  "### [\u7528\u6237\u672C\u8F6E\u663E\u5F0F\u9644\u5E26\u4F9D\u8D56]",
  "{{external_dependencies}}",
  "",
  "### [\u5F53\u524D\u7528\u6237\u8BF7\u6C42]",
  "{{user_input}}"
].join("\n");
var CJK_BIGRAM_RE = /[\u3400-\u9fff]{2,}/g;
var WORD_RE = /[a-z0-9_.-]{2,}/gi;
function extractFeatures(text) {
  const features = /* @__PURE__ */ new Set();
  const lower = text.toLowerCase();
  for (const match of lower.matchAll(WORD_RE)) {
    features.add(match[0]);
  }
  for (const match of lower.matchAll(CJK_BIGRAM_RE)) {
    const seg = match[0];
    if (seg.length === 2) {
      features.add(seg);
    } else {
      for (let i = 0; i < seg.length - 1; i++) {
        features.add(seg.slice(i, i + 2));
      }
    }
  }
  return features;
}
function extractFilesFromMessages(msgs) {
  const files = /* @__PURE__ */ new Set();
  for (const m of msgs) {
    if (m.role === "assistant") {
      for (const b of m.content ?? []) {
        if (b.type === "toolCall" && typeof b.arguments?.path === "string") {
          files.add(b.arguments.path.replace(/\\/g, "/"));
        }
      }
    } else if (m.role === "user") {
      const txt = contentText(m.content);
      for (const match of txt.matchAll(/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+/g)) {
        files.add(match[0]);
      }
    }
  }
  return files;
}
function segmentEpisodes(messages) {
  const nonSystem = messages.filter((m) => m.role !== "system");
  const episodes = [];
  let currentStart = -1;
  let seq = -1;
  for (let i = 0; i < nonSystem.length; i++) {
    if (nonSystem[i].role === "user") {
      if (currentStart >= 0) {
        episodes.push(buildEpisode(seq, currentStart, i, nonSystem.slice(currentStart, i)));
      }
      currentStart = i;
      seq += 1;
    }
  }
  if (currentStart >= 0) {
    episodes.push(buildEpisode(seq, currentStart, nonSystem.length, nonSystem.slice(currentStart)));
  }
  return episodes;
}
function buildEpisode(userSeq, startIdx, endIdx, msgs) {
  const userText = contentText(msgs[0]?.content ?? "").trim();
  const lastAssistant = [...msgs].reverse().find((m) => m.role === "assistant");
  const interrupted = Boolean(
    !lastAssistant || lastAssistant.stopReason === "error" || lastAssistant.stopReason === "aborted" || lastAssistant.stopReason === "toolUse" || msgs[msgs.length - 1]?.role === "toolResult"
  );
  const completed = Boolean(lastAssistant && lastAssistant.stopReason === "stop");
  return {
    userSeq,
    startIdx,
    endIdx,
    goalText: userText,
    messages: msgs,
    files: extractFilesFromMessages(msgs),
    completed,
    interrupted,
    tokens: estimateTokens2(msgs)
  };
}
function summarizeEpisode(ep) {
  const parts = [`[\u5386\u53F2\u8F6E\u6B21 #${ep.userSeq + 1}${ep.interrupted ? " \xB7 \u672A\u5B8C\u7ED3/\u66FE\u4E2D\u65AD" : ep.completed ? " \xB7 \u5DF2\u5B8C\u7ED3" : ""}]`];
  parts.push(`\u63D0\u95EE\uFF1A${ep.goalText.slice(0, 320)}`);
  const actions = [];
  let finalReply = "";
  for (const m of ep.messages.slice(1)) {
    if (m.role === "assistant") {
      for (const b of m.content ?? []) {
        if (b.type === "toolCall") {
          const target = typeof b.arguments?.path === "string" ? `(${b.arguments.path})` : "";
          actions.push(`${b.name}${target}`);
        } else if (b.type === "text" && b.text?.trim()) {
          finalReply = b.text.trim();
        }
      }
      if (m.errorMessage) {
        parts.push(`\u4E2D\u65AD\u9519\u8BEF\uFF1A${String(m.errorMessage).slice(0, 200)}`);
      }
    }
  }
  if (actions.length) {
    parts.push(`\u5DE5\u5177\u8F68\u8FF9\uFF1A${[...new Set(actions)].slice(0, 10).join(" -> ")}`);
  }
  if (finalReply) {
    parts.push(`\u9636\u6BB5\u7ED3\u8BBA\uFF1A${finalReply.slice(0, 400)}`);
  }
  return parts.join("\n");
}
var PromptTemplateManager = class {
  file;
  config;
  constructor(dataDir) {
    fs14.mkdirSync(dataDir, { recursive: true });
    this.file = path13.join(dataDir, "prompt-template.json");
    this.config = this.load();
  }
  load() {
    try {
      if (fs14.existsSync(this.file)) {
        const parsed = JSON.parse(fs14.readFileSync(this.file, "utf8"));
        if (parsed && typeof parsed.template === "string" && parsed.template.trim()) {
          return {
            template: parsed.template,
            updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : (/* @__PURE__ */ new Date()).toISOString(),
            isDefault: parsed.template.trim() === DEFAULT_PROMPT_TEMPLATE.trim()
          };
        }
      }
    } catch {
    }
    return {
      template: DEFAULT_PROMPT_TEMPLATE,
      updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
      isDefault: true
    };
  }
  getState() {
    return {
      template: this.config.template,
      defaultTemplate: DEFAULT_PROMPT_TEMPLATE,
      updatedAt: this.config.updatedAt,
      isDefault: this.config.template.trim() === DEFAULT_PROMPT_TEMPLATE.trim(),
      placeholders: PROMPT_PLACEHOLDERS,
      warnings: this.validate(this.config.template).warnings
    };
  }
  validate(template) {
    const warnings = [];
    const trimmed = typeof template === "string" ? template.trim() : "";
    if (!trimmed) {
      return {
        valid: false,
        warnings: ["\u6A21\u677F\u4E0D\u80FD\u4E3A\u7A7A\uFF0C\u5DF2\u81EA\u52A8\u56DE\u9000\u5230\u9ED8\u8BA4\u6A21\u677F"],
        sanitized: DEFAULT_PROMPT_TEMPLATE
      };
    }
    if (trimmed.length > 16e3) {
      return {
        valid: false,
        warnings: ["\u6A21\u677F\u8FC7\u957F\uFF08\u8D85\u8FC7 16000 \u5B57\u7B26\uFF09"],
        sanitized: trimmed.slice(0, 16e3)
      };
    }
    let sanitized = trimmed;
    if (!sanitized.includes("{{user_input}}")) {
      warnings.push("\u6A21\u677F\u7F3A\u5C11 {{user_input}} \u5360\u4F4D\u7B26\uFF0C\u8BF7\u6C42\u7EC4\u88C5\u65F6\u5C06\u81EA\u52A8\u5728\u672B\u5C3E\u8FFD\u52A0\u7528\u6237\u539F\u95EE\u9898\u4EE5\u786E\u4FDD\u53EF\u7528\u6027");
    }
    return { valid: true, warnings, sanitized };
  }
  save(template) {
    const check = this.validate(template);
    if (!check.valid && !template.trim()) {
      throw new Error("Prompt \u6A21\u677F\u4E0D\u80FD\u4E3A\u7A7A");
    }
    this.config = {
      template: check.sanitized,
      updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
      isDefault: check.sanitized.trim() === DEFAULT_PROMPT_TEMPLATE.trim()
    };
    const tmp = `${this.file}.tmp`;
    fs14.writeFileSync(tmp, JSON.stringify(this.config, null, 2) + "\n", "utf8");
    fs14.renameSync(tmp, this.file);
    return this.getState();
  }
  reset() {
    this.config = {
      template: DEFAULT_PROMPT_TEMPLATE,
      updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
      isDefault: true
    };
    if (fs14.existsSync(this.file)) {
      fs14.rmSync(this.file, { force: true });
    }
    return this.getState();
  }
  formatExternalDependencies(deps) {
    if (!deps) return "\uFF08\u672C\u8F6E\u672A\u9644\u5E26\u5916\u90E8\u6587\u4EF6\u6216\u4EE3\u7801\u7247\u6BB5\uFF09";
    const blocks = [];
    if (deps.refs?.length) {
      blocks.push(
        "\u9644\u5E26\u5DE5\u4F5C\u533A\u6587\u4EF6/\u76EE\u5F55\uFF08\u4E0E\u5386\u53F2\u81EA\u52A8\u68C0\u7D22\u9694\u79BB\uFF0C\u6309\u9700\u4F7F\u7528 read \u8BFB\u53D6\uFF09\uFF1A\n" + deps.refs.map((r) => `- ${r.path}${r.kind === "folder" ? "/" : ""}`).join("\n")
      );
    }
    if (deps.selections?.length) {
      blocks.push(
        "\u9644\u5E26\u7528\u6237\u6846\u9009\u4EE3\u7801\u7247\u6BB5\uFF1A\n" + deps.selections.map((s) => {
          const ext = (s.name ?? s.path).split(".").pop() ?? "";
          return `\`\`\`${ext}
// ${s.path}:${s.from}-${s.to}
${s.code}
\`\`\``;
        }).join("\n\n")
      );
    }
    if (deps.imagePaths?.length) {
      blocks.push("\u9644\u5E26\u56FE\u7247\u8DEF\u5F84\uFF1A\n" + deps.imagePaths.map((p) => `- ${p}`).join("\n"));
    }
    if (deps.nonVisionImageNotice) {
      blocks.push("\uFF08\u6CE8\uFF1A\u5F53\u524D\u6A21\u578B\u672A\u542F\u7528\u8BC6\u56FE\u80FD\u529B\uFF0C\u56FE\u7247\u4EE5\u8DEF\u5F84\u6587\u672C\u65B9\u5F0F\u63D0\u4F9B\uFF09");
    }
    return blocks.length ? blocks.join("\n\n") : "\uFF08\u672C\u8F6E\u672A\u9644\u5E26\u5916\u90E8\u6587\u4EF6\u6216\u4EE3\u7801\u7247\u6BB5\uFF09";
  }
  /**
   * 基于相关性 + 近期未完成度检索真正相关的历史片段，避免“开头+结尾”机械截取漏掉近期中断任务或误关联旧任务。
   */
  retrieveRelevantHistory(userInput, historyMessages, deps, continuation) {
    const episodes = segmentEpisodes(historyMessages);
    if (episodes.length === 0) {
      return "\uFF08\u6682\u65E0\u5386\u53F2\u5BF9\u8BDD\u4E0A\u4E0B\u6587\uFF09";
    }
    if (continuation.isContinuation && continuation.shouldClarify) {
      const recentTitles = episodes.slice(-4).map((ep) => `- \u8F6E\u6B21 #${ep.userSeq + 1}: ${ep.goalText.slice(0, 80)}${ep.completed ? "\uFF08\u5DF2\u5B8C\u7ED3\uFF09" : ""}`).join("\n");
      return [
        "\uFF08\u6CE8\u610F\uFF1A\u5F53\u524D\u672A\u68C0\u6D4B\u5230\u9AD8\u7F6E\u4FE1\u5EA6\u7684\u672A\u5B8C\u6210\u6216\u4E2D\u65AD\u4EFB\u52A1\u3002\u8BF7\u52FF\u64C5\u81EA\u5C06\u201C\u7EE7\u7EED\u201D\u7ED1\u5B9A\u5230\u5DF2\u5B8C\u7ED3\u7684\u5386\u53F2\u4EFB\u52A1\uFF0C\u8BF7\u5148\u7B80\u77ED\u5217\u51FA\u6700\u8FD1\u4EFB\u52A1\u5E76\u8BF7\u7528\u6237\u786E\u8BA4\u9700\u8981\u7EE7\u7EED\u54EA\u4E00\u9879\u3002\uFF09",
        recentTitles ? `\u6700\u8FD1\u5BF9\u8BDD\u6982\u89C8\uFF1A
${recentTitles}` : ""
      ].filter(Boolean).join("\n");
    }
    const queryFeatures = extractFeatures(userInput);
    const depFiles = /* @__PURE__ */ new Set([
      ...deps?.refs?.map((r) => r.path) ?? [],
      ...deps?.selections?.map((s) => s.path) ?? []
    ]);
    const totalEpisodes = episodes.length;
    const scored = episodes.map((ep, idx) => {
      let score = 0;
      const epFeatures = extractFeatures(ep.goalText);
      if (continuation.targetUserSeq !== void 0 && ep.userSeq === continuation.targetUserSeq) {
        score += 100;
      }
      const recencyWeight = (idx + 1) / totalEpisodes;
      if (ep.interrupted) score += 25 * recencyWeight;
      if (idx >= totalEpisodes - 2) score += 12 * recencyWeight;
      for (const f of depFiles) {
        if (ep.files.has(f)) score += 30;
      }
      let overlap = 0;
      for (const tok of queryFeatures) {
        if (epFeatures.has(tok)) overlap += 1;
      }
      if (queryFeatures.size > 0) {
        score += overlap / Math.max(1, Math.min(queryFeatures.size, 8)) * 35;
      }
      if (ep.completed && overlap === 0 && idx < totalEpisodes - 2 && !continuation.isContinuation) {
        score -= 10;
      }
      if (ep.completed && overlap === 0 && continuation.isContinuation && continuation.targetUserSeq !== ep.userSeq) {
        score -= 20;
      }
      return { ep, score, overlap };
    });
    scored.sort((a, b) => b.score - a.score || b.ep.userSeq - a.ep.userSeq);
    const minScore = continuation.isContinuation ? 15 : 8;
    const chosen = [];
    let tokenBudget = 2200;
    for (const item of scored) {
      if (item.score < minScore && chosen.length > 0) continue;
      if (item.score <= 0 && !isContinuationInstruction(userInput)) continue;
      const cost = Math.min(item.ep.tokens, 550);
      if (chosen.length >= 4 || chosen.length > 0 && tokenBudget - cost < 0) break;
      chosen.push(item.ep);
      tokenBudget -= cost;
    }
    if (!chosen.length) {
      return "\uFF08\u672A\u68C0\u51FA\u4E0E\u672C\u8F6E\u8BF7\u6C42\u5F3A\u76F8\u5173\u7684\u5386\u53F2\u4EFB\u52A1\u8BB0\u5F55\uFF09";
    }
    chosen.sort((a, b) => a.userSeq - b.userSeq);
    return chosen.map(summarizeEpisode).join("\n\n");
  }
  /**
   * 依据当前模板在请求发送前动态组装内部 Prompt（纯内存态，不入库）。
   */
  assembleRequestPrompt(params) {
    const continuation = params.checkpointStore.analyzeContinuation(
      params.rawUserInput,
      params.historyMessages,
      params.forceContinue
    );
    let recoveryText = "\uFF08\u5F53\u524D\u4E3A\u6B63\u5E38\u4EA4\u4E92\uFF0C\u65E0\u4E2D\u65AD\u6062\u590D\u4EFB\u52A1\uFF09";
    if (continuation.checkpoint) {
      recoveryText = params.checkpointStore.formatRecoveryBlock(
        continuation.checkpoint,
        params.extraRecoveryNote
      );
    } else if (continuation.isContinuation && continuation.shouldClarify) {
      recoveryText = `\u6CE8\u610F\uFF1A\u7528\u6237\u8F93\u5165\u4E86\u7591\u4F3C\u7EED\u63A5\u6307\u4EE4\uFF08\u201C${params.rawUserInput}\u201D\uFF09\uFF0C\u4F46\u7CFB\u7EDF\u68C0\u6D4B\u5230 ${continuation.reason}\u3002\u4E25\u7981\u64C5\u81EA\u5C06\u6B64\u6307\u4EE4\u5173\u8054\u5230\u4E0D\u76F8\u5173\u7684\u5386\u53F2\u4EFB\u52A1\uFF1B\u8BF7\u793C\u8C8C\u5411\u7528\u6237\u786E\u8BA4\u8981\u7EE7\u7EED\u7684\u5177\u4F53\u76EE\u6807\u3002`;
    } else if (params.extraRecoveryNote) {
      recoveryText = params.extraRecoveryNote;
    }
    const historyText = this.retrieveRelevantHistory(
      params.rawUserInput,
      params.historyMessages,
      params.deps,
      continuation
    );
    const depsText = this.formatExternalDependencies(params.deps);
    const tpl = this.config.template?.trim() ? this.config.template : DEFAULT_PROMPT_TEMPLATE;
    let assembled = tpl.replaceAll("{{task_recovery}}", recoveryText).replaceAll("{{retrieved_history}}", historyText).replaceAll("{{external_dependencies}}", depsText).replaceAll("{{user_input}}", params.rawUserInput);
    if (!tpl.includes("{{user_input}}")) {
      assembled = `${assembled}

### [\u5F53\u524D\u7528\u6237\u8BF7\u6C42]
${params.rawUserInput}`;
    }
    return { assembledPrompt: assembled, continuation };
  }
};

// ../agent/src/reasonix.ts
import { createHash as createHash3 } from "node:crypto";
function shaShort(value) {
  return createHash3("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 12);
}
function sortAgentTools(tools) {
  return [...tools].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}
function targetLogarithmicSavingsRatio(turnIndex) {
  const t = Math.max(1, turnIndex);
  return Number((0.14 * (Math.log(1 + t) / (Math.log(1 + t) + 1.15))).toFixed(4));
}
function stableStringify(val) {
  if (val === null || val === void 0) return String(val);
  if (typeof val !== "object") return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map(stableStringify).join(",")}]`;
  const keys = Object.keys(val).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(val[k])}`).join(",")}}`;
}
function jaccardSimilarity(a, b) {
  const cleanA = a.toLowerCase().replace(/\s+/g, " ").trim();
  const cleanB = b.toLowerCase().replace(/\s+/g, " ").trim();
  if (!cleanA || !cleanB) return 0;
  if (cleanA === cleanB) return 1;
  const tokensA = /* @__PURE__ */ new Set();
  const tokensB = /* @__PURE__ */ new Set();
  for (let i = 0; i < cleanA.length - 2; i++) tokensA.add(cleanA.slice(i, i + 3));
  for (let i = 0; i < cleanB.length - 2; i++) tokensB.add(cleanB.slice(i, i + 3));
  if (!tokensA.size || !tokensB.size) return 0;
  let intersection = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) intersection += 1;
  }
  return intersection / (tokensA.size + tokensB.size - intersection);
}
function pruneStaleThinking(messages, protectFromIdx) {
  let stripped = 0;
  const out = messages.map((msg, idx) => {
    if (idx >= protectFromIdx || msg.role !== "assistant" || !Array.isArray(msg.content)) return msg;
    const hasToolCall = msg.content.some((b) => b.type === "toolCall");
    if (hasToolCall) return msg;
    const filtered = msg.content.filter((b) => b.type !== "thinking");
    if (filtered.length === msg.content.length) return msg;
    stripped += 1;
    return {
      ...msg,
      content: filtered.length ? filtered : [{ type: "text", text: "" }]
    };
  });
  return { messages: out, stripped };
}
function progressiveShrinkHistory(messages, protectFromIdx, targetSaveTokens) {
  if (targetSaveTokens <= 0) return { messages, shrunkCount: 0 };
  const out = [...messages];
  let savedSoFar = 0;
  let shrunkCount = 0;
  for (let i = 0; i < protectFromIdx && savedSoFar < targetSaveTokens; i++) {
    const msg = out[i];
    if (msg.role !== "assistant" || !Array.isArray(msg.content)) continue;
    let changed = false;
    const nextBlocks = msg.content.map((b) => {
      if (b.type !== "toolCall" || !b.arguments || typeof b.arguments !== "object") return b;
      const args = { ...b.arguments };
      let argChanged = false;
      for (const key of ["content", "newText", "oldText"]) {
        const val = args[key];
        if (typeof val === "string" && val.length > 260) {
          args[key] = `${val.slice(0, 100)}\u2026[Reasonix\u5DF2\u6298\u53E0 ${val.length - 100} \u5B57\u7B26\u5386\u53F2\u53C2\u6570]`;
          argChanged = true;
        }
      }
      if (!argChanged) return b;
      changed = true;
      return { ...b, arguments: args };
    });
    if (changed) {
      const before = estimateMessageTokens2(msg);
      const candidate = { ...msg, content: nextBlocks };
      const after = estimateMessageTokens2(candidate);
      if (after < before) {
        out[i] = candidate;
        savedSoFar += before - after;
        shrunkCount += 1;
      }
    }
  }
  for (let i = 0; i < protectFromIdx && savedSoFar < targetSaveTokens; i++) {
    const msg = out[i];
    if (msg.role !== "toolResult") continue;
    const isError = Boolean(msg.isError);
    const keepChars = isError ? 520 : 280;
    const blocks = Array.isArray(msg.content) ? msg.content : [];
    let changed = false;
    const nextBlocks = blocks.map((b) => {
      if (b.type !== "text" || typeof b.text !== "string" || b.text.length <= keepChars) return b;
      changed = true;
      const headLen = Math.floor(keepChars * 0.65);
      const tailLen = Math.floor(keepChars * 0.28);
      return {
        ...b,
        text: `${b.text.slice(0, headLen)}
\u2026[Reasonix \u538B\u7F29\u5197\u4F59\u8F93\u51FA ${b.text.length - headLen - tailLen} \u5B57]\u2026
${b.text.slice(-tailLen)}`
      };
    });
    if (changed) {
      const before = estimateMessageTokens2(msg);
      const candidate = { ...msg, content: nextBlocks };
      const after = estimateMessageTokens2(candidate);
      if (after < before) {
        out[i] = candidate;
        savedSoFar += before - after;
        shrunkCount += 1;
      }
    }
  }
  return { messages: out, shrunkCount };
}
var ReasonixEngine = class {
  ledger;
  tracker;
  scratch;
  turnCount = 0;
  cumulativeBaselineTokens = 0;
  cumulativeOptimizedTokens = 0;
  lastMetrics = null;
  // 当前单次运行内的循环监控状态
  steps = [];
  mode = "normal";
  suspicionScore = 0;
  idleObservations = 0;
  idleMaxObservations = 1;
  bannedSignatures = /* @__PURE__ */ new Set();
  constructor(ledger, tracker, scratch) {
    this.ledger = ledger;
    this.tracker = tracker;
    this.scratch = scratch;
  }
  resetSession() {
    this.turnCount = 0;
    this.cumulativeBaselineTokens = 0;
    this.cumulativeOptimizedTokens = 0;
    this.lastMetrics = null;
    this.tracker.reset();
    this.resetRunMonitor();
  }
  resetRunMonitor() {
    this.steps = [];
    this.mode = "normal";
    this.suspicionScore = 0;
    this.idleObservations = 0;
    this.bannedSignatures.clear();
    this.scratch.reset();
  }
  getMode() {
    return this.mode;
  }
  setMode(mode) {
    this.mode = mode;
  }
  getLastMetrics() {
    return this.lastMetrics;
  }
  getOptimizationSummary() {
    const ratio = this.cumulativeBaselineTokens > 0 ? Number(((this.cumulativeBaselineTokens - this.cumulativeOptimizedTokens) / this.cumulativeBaselineTokens).toFixed(4)) : 0;
    return {
      turns: this.turnCount,
      cumulativeBaselineTokens: this.cumulativeBaselineTokens,
      cumulativeOptimizedTokens: this.cumulativeOptimizedTokens,
      cumulativeSavedTokens: Math.max(0, this.cumulativeBaselineTokens - this.cumulativeOptimizedTokens),
      actualOptimizationRatio: ratio,
      targetSavingsRatio: targetLogarithmicSavingsRatio(Math.max(1, this.turnCount)),
      mode: this.mode,
      ledger: this.ledger.summary()
    };
  }
  /**
   * 对即将发往模型的视图做真实渐进 Token 优化（不改写持久会话历史）：
   * 仅压缩早于最后一轮活跃 user 消息的历史轮次，当前任务与活跃工具结果完整保留。
   */
  optimizeOutboundContext(messages, systemToolsCount) {
    const { system, log } = splitSystem(messages);
    let lastUserIdx = -1;
    for (let i = log.length - 1; i >= 0; i--) {
      if (log[i].role === "user") {
        lastUserIdx = i;
        break;
      }
    }
    const protectFrom = lastUserIdx > 0 ? lastUserIdx : Math.max(0, log.length - 2);
    const baselineMsgTokens = estimateTokens2(log);
    const prefixEstimate = system.reduce((sum, s) => sum + estimateMessageTokens2(s), 0) + systemToolsCount * 60;
    const baselineTokens = baselineMsgTokens + prefixEstimate;
    this.turnCount += 1;
    const targetCumRatio = targetLogarithmicSavingsRatio(this.turnCount);
    const projectedTotalBaseline = this.cumulativeBaselineTokens + baselineTokens;
    const desiredCumSaved = Math.floor(projectedTotalBaseline * targetCumRatio);
    const alreadySaved = Math.max(0, this.cumulativeBaselineTokens - this.cumulativeOptimizedTokens);
    const turnTargetSave = Math.max(0, desiredCumSaved - alreadySaved);
    const thinkingRes = pruneStaleThinking(log, protectFrom);
    let working = thinkingRes.messages;
    const afterThinkingTokens = estimateTokens2(working) + prefixEstimate;
    const savedByThinking = Math.max(0, baselineTokens - afterThinkingTokens);
    const remainingSaveBudget = Math.max(0, turnTargetSave - savedByThinking);
    const cappedBudget = Math.min(remainingSaveBudget, Math.floor(baselineMsgTokens * 0.22));
    const shrinkRes = progressiveShrinkHistory(working, protectFrom, cappedBudget);
    working = shrinkRes.messages;
    const optimizedTokens = estimateTokens2(working) + prefixEstimate;
    const savedTokens = Math.max(0, baselineTokens - optimizedTokens);
    this.cumulativeBaselineTokens += baselineTokens;
    this.cumulativeOptimizedTokens += optimizedTokens;
    const metrics = {
      turnIndex: this.turnCount,
      baselineTokens,
      optimizedTokens,
      savedTokens,
      turnSavingsRatio: baselineTokens > 0 ? Number((savedTokens / baselineTokens).toFixed(4)) : 0,
      cumulativeBaselineTokens: this.cumulativeBaselineTokens,
      cumulativeOptimizedTokens: this.cumulativeOptimizedTokens,
      cumulativeSavedTokens: Math.max(0, this.cumulativeBaselineTokens - this.cumulativeOptimizedTokens),
      targetSavingsRatio: targetCumRatio,
      cumulativeSavingsRatio: this.cumulativeBaselineTokens > 0 ? Number(((this.cumulativeBaselineTokens - this.cumulativeOptimizedTokens) / this.cumulativeBaselineTokens).toFixed(4)) : 0,
      strippedThinkingTurns: thinkingRes.stripped,
      shrunkToolMessages: shrinkRes.shrunkCount
    };
    this.lastMetrics = metrics;
    return { messages: [...system, ...working], metrics };
  }
  /**
   * 多维度评估每轮执行：判断正常推进、进入 0-Token Idle Mode 观察、退出观察或确认死循环。
   */
  evaluateTurn(assistantMsg, toolResults) {
    const assistantText = contentText(assistantMsg?.content ?? []).trim();
    const textHash = shaShort(assistantText);
    const toolCalls = Array.isArray(assistantMsg?.content) ? assistantMsg.content.filter((b) => b.type === "toolCall") : [];
    const toolSignatures = toolCalls.map((tc) => `${tc.name}:${shaShort(stableStringify(tc.arguments ?? {}))}`);
    const resultSignatures = toolResults.map((tr) => {
      const txt = contentText(tr?.content ?? []);
      return `${tr?.toolName ?? "tool"}:${tr?.isError ? "err" : "ok"}:${shaShort(txt.slice(0, 1200))}`;
    });
    let progressSignals = 0;
    const prevSignatures = new Set(this.steps.flatMap((s) => s.toolSignatures));
    const prevResultSigs = new Set(this.steps.flatMap((s) => s.resultSignatures));
    for (let i = 0; i < toolCalls.length; i++) {
      const tc = toolCalls[i];
      const sig = toolSignatures[i];
      const rSig = resultSignatures[i] ?? "";
      const tr = toolResults[i];
      const isDedupRead = Boolean(tr?.details?.deduplicated);
      if (!isDedupRead && !prevSignatures.has(sig)) {
        progressSignals += 1;
      }
      if (!isDedupRead && rSig && !prevResultSigs.has(rSig) && !tr?.isError) {
        progressSignals += 1;
      }
      if ((tc.name === "write" || tc.name === "edit") && tr && !tr.isError) {
        progressSignals += 2;
      }
    }
    const prevStep = this.steps[this.steps.length - 1];
    const textSim = prevStep ? jaccardSimilarity(assistantText, prevStep.textSample) : 0;
    if (toolCalls.length === 0 && assistantText.length > 20 && textSim < 0.78) {
      progressSignals += 1;
    }
    const step = {
      turn: this.steps.length + 1,
      textHash,
      textSample: assistantText.slice(0, 600),
      toolSignatures,
      resultSignatures,
      progressSignals,
      ts: Date.now()
    };
    this.steps.push(step);
    let repeatedReason = "";
    let repeatedPattern = "";
    let loopDelta = 0;
    if (prevStep && toolSignatures.length > 0) {
      const sameTools = toolSignatures.length === prevStep.toolSignatures.length && toolSignatures.every((sig, idx) => sig === prevStep.toolSignatures[idx]);
      const sameResults = resultSignatures.length === prevStep.resultSignatures.length && resultSignatures.every((sig, idx) => sig === prevStep.resultSignatures[idx]);
      if (sameTools && (sameResults || progressSignals === 0)) {
        loopDelta += 2;
        repeatedReason = `\u8FDE\u7EED\u91CD\u590D\u8C03\u7528\u76F8\u540C\u5DE5\u5177\u4E0E\u53C2\u6570\uFF08${toolCalls.map((t) => t.name).join(", ")}\uFF09\u4E14\u672A\u4EA7\u751F\u65B0\u7ED3\u679C`;
        repeatedPattern = toolCalls.map((t) => `${t.name}(${JSON.stringify(t.arguments).slice(0, 80)})`).join("; ");
        toolSignatures.forEach((s) => this.bannedSignatures.add(s));
      }
    }
    if (this.steps.length >= 4 && progressSignals === 0) {
      const a = this.steps[this.steps.length - 4];
      const b = this.steps[this.steps.length - 3];
      const c = this.steps[this.steps.length - 2];
      const d = step;
      const sameAC = a.toolSignatures.join("|") === c.toolSignatures.join("|") && a.toolSignatures.length > 0;
      const sameBD = b.toolSignatures.join("|") === d.toolSignatures.join("|") && b.toolSignatures.length > 0;
      if (sameAC && sameBD) {
        loopDelta += 2;
        repeatedReason = "\u68C0\u6D4B\u5230\u591A\u6B65\u9AA4\u5F80\u8FD4\u9707\u8361\u5FAA\u73AF\uFF08A\u2192B\u2192A\u2192B \u65E0\u63A8\u8FDB\uFF09";
        repeatedPattern = `${b.toolSignatures.join(",")} <-> ${d.toolSignatures.join(",")}`;
        b.toolSignatures.forEach((s) => this.bannedSignatures.add(s));
        d.toolSignatures.forEach((s) => this.bannedSignatures.add(s));
      }
    }
    if (progressSignals === 0 && textSim >= 0.82 && assistantText.length > 15) {
      loopDelta += 1;
      if (!repeatedReason) {
        repeatedReason = `\u8FDE\u7EED\u8F93\u51FA\u9AD8\u5EA6\u96F7\u540C\u6587\u672C\uFF08\u76F8\u4F3C\u5EA6 ${(textSim * 100).toFixed(0)}%\uFF09\u4E14\u4EFB\u52A1\u72B6\u6001\u65E0\u5B9E\u8D28\u8FDB\u5C55`;
        repeatedPattern = assistantText.slice(0, 100);
      }
    }
    const recentZeroTurns = [...this.steps].reverse().findIndex((s) => s.progressSignals > 0);
    const zeroStreak = recentZeroTurns === -1 ? this.steps.length : recentZeroTurns;
    if (zeroStreak >= 3) {
      loopDelta += 1;
      if (!repeatedReason) repeatedReason = `\u8FDE\u7EED ${zeroStreak} \u4E2A\u8F6E\u6B21\u672A\u53D6\u5F97\u6709\u6548\u8FDB\u5C55`;
    }
    if (progressSignals > 0 && loopDelta === 0) {
      this.suspicionScore = Math.max(0, this.suspicionScore - 1);
      if (this.mode === "idle_observation") {
        this.mode = "normal";
        this.idleObservations = 0;
        return {
          mode: "normal",
          suspicionScore: this.suspicionScore,
          confirmedLoop: false,
          reason: "\u89C2\u5BDF\u671F\u5185\u68C0\u6D4B\u5230\u5B9E\u8D28\u63A8\u8FDB\uFF0C\u5DF2\u9000\u51FA Idle Mode \u6062\u590D\u6B63\u5E38\u6267\u884C",
          bannedSignatures: [...this.bannedSignatures],
          tokensSpentDuringIdle: 0
        };
      }
    } else {
      this.suspicionScore += loopDelta;
    }
    if (this.mode === "idle_observation") {
      this.idleObservations += 1;
      if (progressSignals === 0 && (this.suspicionScore >= 3 || this.idleObservations >= this.idleMaxObservations)) {
        this.mode = "loop_halted";
        this.scratch.notes.push(`\u786E\u8BA4\u6B7B\u5FAA\u73AF\uFF1A${repeatedReason}`);
        return {
          mode: "loop_halted",
          suspicionScore: this.suspicionScore,
          confirmedLoop: true,
          reason: repeatedReason || "\u5728\u4F4E\u6210\u672C\u89C2\u5BDF\u6001\u671F\u95F4\u4ECD\u6301\u7EED\u91CD\u590D\u4E14\u65E0\u8FDB\u5C55\uFF0C\u786E\u8BA4\u4E3A\u6B7B\u5FAA\u73AF",
          repeatedPattern,
          bannedSignatures: [...this.bannedSignatures],
          tokensSpentDuringIdle: 0
        };
      }
    }
    if (this.suspicionScore >= 2 && this.mode === "normal") {
      this.mode = "idle_observation";
      this.idleObservations = 0;
      this.scratch.planState = {
        suspectedAtTurn: step.turn,
        reason: repeatedReason,
        pattern: repeatedPattern
      };
      if (this.suspicionScore >= 4) {
        this.mode = "loop_halted";
        return {
          mode: "loop_halted",
          suspicionScore: this.suspicionScore,
          confirmedLoop: true,
          reason: repeatedReason || "\u68C0\u6D4B\u5230\u5F3A\u70C8\u65E0\u8FDB\u5C55\u6B7B\u5FAA\u73AF\u6A21\u5F0F",
          repeatedPattern,
          bannedSignatures: [...this.bannedSignatures],
          tokensSpentDuringIdle: 0
        };
      }
      return {
        mode: "idle_observation",
        suspicionScore: this.suspicionScore,
        confirmedLoop: false,
        reason: repeatedReason || "\u68C0\u6D4B\u5230\u7591\u4F3C\u91CD\u590D\u6A21\u5F0F\uFF0C\u5DF2\u5207\u6362\u81F3\u4F4E\u6210\u672C\u89C2\u5BDF\u6001\uFF08Idle Mode\uFF09",
        repeatedPattern,
        bannedSignatures: [...this.bannedSignatures],
        tokensSpentDuringIdle: 0
      };
    }
    return {
      mode: this.mode,
      suspicionScore: this.suspicionScore,
      confirmedLoop: false,
      reason: progressSignals > 0 ? "\u4EFB\u52A1\u6B63\u5E38\u63A8\u8FDB\u4E2D" : "\u7EE7\u7EED\u6267\u884C",
      bannedSignatures: [...this.bannedSignatures],
      tokensSpentDuringIdle: 0
    };
  }
  /** 构建绝不重蹈覆辙的自动纠偏提示：总结已成果、明确禁止重复模式并强制切换执行策略 */
  buildAutoCorrectionInstruction(goal, decision, completedSummaries) {
    this.mode = "correcting";
    const lines = [
      "\u3010Reasonix \u81EA\u52A8\u6B7B\u5FAA\u73AF\u7EA0\u504F\u6307\u4EE4\u3011",
      `\u539F\u4EFB\u52A1\u76EE\u6807\uFF1A${goal}`,
      `\u5DF2\u62E6\u622A\u6B7B\u5FAA\u73AF\u539F\u56E0\uFF1A${decision.reason}`
    ];
    if (decision.repeatedPattern) {
      lines.push(`\u7981\u6B62\u518D\u6B21\u91CD\u590D\u7684\u5931\u8D25/\u7A7A\u8F6C\u884C\u4E3A\uFF1A${decision.repeatedPattern}`);
    }
    if (completedSummaries.length) {
      lines.push("\u5DF2\u5B8C\u6210\u4E14\u6709\u6548\u7684\u8FDB\u5C55\uFF08\u4E0D\u8981\u63A8\u7FFB\u91CD\u6765\uFF09\uFF1A\n" + completedSummaries.slice(-8).map((s) => `- ${s}`).join("\n"));
    }
    lines.push(
      "\u7EA0\u504F\u8981\u6C42\uFF1A",
      "1. \u4E25\u7981\u7EE7\u7EED\u4EE5\u76F8\u540C\u53C2\u6570\u91CD\u590D\u8C03\u7528\u4E0A\u8FF0\u5DF2\u5931\u8D25\u6216\u5DF2\u88AB\u53BB\u91CD\u7684\u5DE5\u5177\uFF1B",
      "2. \u8BF7\u91CD\u65B0\u5BA1\u89C6\u5F53\u524D\u6587\u4EF6\u72B6\u6001\u6216\u9519\u8BEF\u539F\u56E0\uFF0C\u6539\u7528\u4E0D\u540C\u7684\u5DE5\u5177\uFF08\u4F8B\u5982\u5148 grep / ls \u6216\u6362\u7528 write / bash \u9A8C\u8BC1\uFF09\u76F4\u63A5\u63A8\u8FDB\u672A\u5B8C\u6210\u90E8\u5206\uFF1B",
      "3. \u82E5\u53D1\u73B0\u5BA2\u89C2\u6761\u4EF6\u65E0\u6CD5\u6EE1\u8DB3\u4EFB\u52A1\uFF0C\u8BF7\u76F4\u63A5\u5411\u7528\u6237\u8BF4\u660E\u771F\u5B9E\u963B\u585E\u70B9\u4E0E\u5DF2\u5B8C\u6210\u7ED3\u679C\uFF0C\u4E0D\u8981\u7A7A\u8F6C\u91CD\u8BD5\u3002"
    );
    return lines.join("\n");
  }
};

// ../agent/src/agent-factory.ts
function deepseekModel(id, name, maxTokens = 8192) {
  return {
    id,
    name,
    api: "openai-completions",
    provider: "deepseek",
    baseUrl: "https://api.deepseek.com",
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    reasoning: false,
    contextWindow: 65536,
    maxTokens
  };
}
function replaceLastUserMessageText(messages, newText) {
  const out = [...messages];
  for (let i = out.length - 1; i >= 0; i--) {
    const m = out[i];
    if (m.role !== "user") continue;
    if (typeof m.content === "string") {
      out[i] = { ...m, content: newText };
    } else if (Array.isArray(m.content)) {
      const images = m.content.filter((b) => b?.type === "image");
      out[i] = {
        ...m,
        content: [{ type: "text", text: newText }, ...images]
      };
    }
    break;
  }
  return out;
}
async function buildAgent(opts) {
  const mode = opts.mode ?? "default";
  const confirm = opts.confirm ?? (async () => true);
  const cache = new ReadCache();
  const trust = new TrustStore(opts.dataDir);
  const store = new SessionStore(opts.dataDir);
  const stats = new StatsLogger(opts.dataDir);
  const ledger = new CacheLedger();
  const tracker = new PrefixTracker();
  const scratch = new VolatileScratch();
  const aiLogger = new AiExecutionLogger(opts.dataDir);
  const checkpointStore = new TaskCheckpointStore(opts.dataDir);
  const promptTemplates = new PromptTemplateManager(opts.dataDir);
  const reasonix = new ReasonixEngine(ledger, tracker, scratch);
  let pendingBreak = { reason: "fresh", pruned: 0 };
  let activePromptCtx = null;
  let lastLoopDecision = null;
  let lastOptimizationMetrics = null;
  let model2;
  let rawStreamFn;
  let modelsRegistry;
  let providerId;
  if (opts.demo) {
    const faux = fauxProvider({
      models: [
        { id: "faux-1", name: "Faux" },
        { id: "faux-2", name: "Faux Reasoner" }
      ]
    });
    faux.setResponses([
      fauxAssistantMessage([fauxText("\u6211\u5148\u5199\u4E00\u4E2A\u6587\u4EF6\u9A8C\u8BC1\u5DE5\u5177\u94FE\u3002"), fauxToolCall("write", { path: "smoke-output.txt", content: "hello from mini-pi\n" })]),
      fauxAssistantMessage([fauxText("\u8BFB\u56DE\u9A8C\u8BC1\u3002"), fauxToolCall("read", { path: "smoke-output.txt" })]),
      fauxAssistantMessage([fauxText("\u5192\u70DF\u6D4B\u8BD5\u5B8C\u6210\uFF1Awrite \u4E0E read \u90FD\u5DF2\u6267\u884C\u6210\u529F\u3002")])
    ]);
    const demoModels = createModels();
    demoModels.setProvider(faux.provider);
    modelsRegistry = demoModels;
    providerId = faux.provider.id;
    model2 = faux.getModel();
    rawStreamFn = (m, ctx, o) => demoModels.streamSimple(m, ctx, o);
  } else {
    const provider2 = createProvider({
      id: "deepseek",
      name: "DeepSeek",
      baseUrl: "https://api.deepseek.com",
      auth: { apiKey: envApiKeyAuth("DeepSeek API Key", ["DEEPSEEK_API_KEY"]) },
      models: [deepseekModel("deepseek-chat", "DeepSeek Chat"), deepseekModel("deepseek-reasoner", "DeepSeek Reasoner", 16384)],
      api: openAICompletionsApi()
    });
    const models = createModels();
    models.setProvider(provider2);
    modelsRegistry = models;
    providerId = provider2.id;
    const modelId = opts.modelId ?? "deepseek-chat";
    const found = models.getModel("deepseek", modelId);
    if (!found) {
      throw new Error(`\u672A\u627E\u5230\u6A21\u578B deepseek/${modelId}\uFF0C\u53EF\u7528: ${models.getModels("deepseek").map((m) => m.id).join(", ")}`);
    }
    model2 = found;
    rawStreamFn = (m, ctx, o) => models.streamSimple(m, ctx, o);
  }
  syncCustomProviders(modelsRegistry, loadCustomModels(opts.dataDir));
  const streamFn = withRetry(rawStreamFn, { maxAttempts: 3, baseDelayMs: 500 });
  const baseTools = createCodingTools(opts.cwd, cache).map(
    (tool) => tool.name === "read" ? createReadTool(opts.cwd, cache, { dedupInContext: true }) : tool
  );
  const { tools: mcpTools, errors: mcpErrors } = await connectMcpServers(opts.mcpServers ?? []);
  const allTools = filterToolsByMode([...baseTools, ...mcpTools], mode).map(
    (tool) => wrapTool(tool, {
      cwd: opts.cwd,
      trust,
      confirm,
      defaultTimeoutMs: 6e4,
      onToolDone: (toolName, params, ok, errorText) => {
        checkpointStore.recordToolStep(toolName, params, ok, errorText);
        aiLogger.log(ok ? "INFO" : "WARN", "tool_done", {
          toolName,
          ok,
          target: typeof params.path === "string" ? params.path : void 0,
          error: errorText?.slice(0, 200)
        });
      }
    })
  );
  const sandboxedTools = sortAgentTools(opts.sandboxRoot ? guardToolsSandbox(allTools, opts.sandboxRoot) : allTools);
  const compactionTransform = createCompactionTransform({
    getModel: () => agent.state.model,
    streamFn,
    getContextWindow: () => agent.state.model.contextWindow ?? 65536,
    cwd: opts.cwd,
    onKeepTailFiles: (keptFiles) => cache.pruneInactiveSlices(keptFiles),
    onView: (info) => {
      const system = agent?.state.systemPrompt ?? "";
      const tools = agent?.state.tools ?? [];
      pendingBreak = {
        reason: tracker.resolveBreakReason(system, tools, info.breakReason),
        pruned: info.prunedMessages
      };
    }
  });
  const transformContext = async (messages, signal) => {
    let view = await compactionTransform(messages, signal);
    if (activePromptCtx) {
      if (!activePromptCtx.cachedAssembled) {
        const { log } = splitSystem(messages);
        let lastUserIdx = -1;
        for (let i = log.length - 1; i >= 0; i--) {
          if (log[i].role === "user") {
            lastUserIdx = i;
            break;
          }
        }
        const priorHistory = lastUserIdx > 0 ? log.slice(0, lastUserIdx) : [];
        const { assembledPrompt } = promptTemplates.assembleRequestPrompt({
          rawUserInput: activePromptCtx.rawUserInput,
          historyMessages: priorHistory,
          deps: activePromptCtx.deps,
          checkpointStore,
          forceContinue: activePromptCtx.forceContinue,
          extraRecoveryNote: activePromptCtx.extraRecoveryNote
        });
        activePromptCtx.cachedAssembled = assembledPrompt;
      }
      view = replaceLastUserMessageText(view, activePromptCtx.cachedAssembled);
    }
    const { messages: optimized, metrics } = reasonix.optimizeOutboundContext(view, agent?.state.tools?.length ?? 0);
    lastOptimizationMetrics = metrics;
    aiLogger.log("INFO", "context_prepared", {
      turnIndex: metrics.turnIndex,
      baselineTokens: metrics.baselineTokens,
      optimizedTokens: metrics.optimizedTokens,
      savedTokens: metrics.savedTokens,
      cumulativeSavingsRatio: metrics.cumulativeSavingsRatio,
      targetSavingsRatio: metrics.targetSavingsRatio,
      breakReason: pendingBreak.reason
    });
    return optimized;
  };
  const restored = store.load();
  const stableSessionId = createHash4("sha256").update(pathOrString(opts.cwd, opts.dataDir)).digest("hex").slice(0, 16);
  const agent = new Agent({
    initialState: {
      systemPrompt: MODES[mode].systemPrompt,
      model: model2,
      tools: sandboxedTools,
      messages: restored
    },
    sessionId: stableSessionId,
    streamFn,
    transformContext,
    retryPolicy: {
      enabled: true,
      maxRetries: 3,
      baseDelayMs: 650,
      maxAgentDelayMs: 8e3
    },
    finishTurn: async (ctx) => {
      if (ctx.message.role === "assistant" && (ctx.message.stopReason === "error" || ctx.message.stopReason === "aborted")) {
        return void 0;
      }
      const decision = reasonix.evaluateTurn(ctx.message, ctx.toolResults);
      lastLoopDecision = decision;
      if (decision.mode === "idle_observation") {
        aiLogger.log("WARN", "reasonix_idle_mode", {
          reason: decision.reason,
          suspicionScore: decision.suspicionScore,
          tokensSpentDuringIdle: decision.tokensSpentDuringIdle
        });
      }
      if (decision.confirmedLoop) {
        aiLogger.log("ERROR", "reasonix_loop_confirmed", {
          reason: decision.reason,
          pattern: decision.repeatedPattern,
          suspicionScore: decision.suspicionScore
        });
        checkpointStore.markInterrupted(`Reasonix \u68C0\u6D4B\u5230\u6B7B\u5FAA\u73AF\uFF1A${decision.reason}`, "reasonix_loop_guard", "loop_aborted");
        return { action: "end" };
      }
      return void 0;
    }
  });
  let runStartMs = Date.now();
  let toolNames = [];
  agent.subscribe((event) => {
    if (event.type === "agent_start") {
      runStartMs = Date.now();
      toolNames = [];
      lastLoopDecision = null;
      reasonix.resetRunMonitor();
    } else if (event.type === "message_retry") {
      aiLogger.log("WARN", "stream_retry", {
        attempt: event.attempt,
        maxAttempts: event.maxAttempts,
        delayMs: event.delayMs,
        errorMessage: event.errorMessage
      });
    } else if (event.type === "tool_execution_start") {
      toolNames.push(event.toolName);
    } else if (event.type === "agent_end") {
      store.save(agent.state.messages);
      const last = [...agent.state.messages].reverse().find((m) => m.role === "assistant");
      const usage = last?.usage ?? {};
      const cacheRead = usage.cacheRead ?? 0;
      const cacheWrite = usage.cacheWrite ?? 0;
      if (lastLoopDecision?.confirmedLoop) {
        checkpointStore.markInterrupted(`Reasonix \u62E6\u622A\u6B7B\u5FAA\u73AF\uFF1A${lastLoopDecision.reason}`, "reasonix_loop_guard", "loop_aborted");
      } else if (last?.stopReason === "error" || last?.stopReason === "aborted") {
        checkpointStore.markInterrupted(
          last.errorMessage || (last.stopReason === "aborted" ? "\u7528\u6237\u6216\u7CFB\u7EDF\u4E2D\u65AD\u6267\u884C" : "\u6A21\u578B\u54CD\u5E94\u5F02\u5E38\u7EC8\u6B62"),
          last.stopReason === "aborted" ? "user_aborted" : "assistant_error",
          "interrupted"
        );
      } else if (last?.stopReason === "stop") {
        checkpointStore.markCompleted();
      }
      const record = {
        ts: (/* @__PURE__ */ new Date()).toISOString(),
        model: agent.state.model.id,
        provider: agent.state.model.provider ?? "unknown",
        mode,
        inputTokens: usage.input ?? 0,
        outputTokens: usage.output ?? 0,
        totalTokens: usage.totalTokens ?? 0,
        durationMs: Date.now() - runStartMs,
        tools: toolNames,
        error: last?.errorMessage,
        cacheRead,
        cacheWrite,
        breakReason: pendingBreak.reason,
        prunedMessages: pendingBreak.pruned
      };
      stats.record(record);
      ledger.record({
        inputTokens: usage.input ?? 0,
        cacheRead,
        cacheWrite,
        breakReason: pendingBreak.reason,
        prunedMessages: pendingBreak.pruned
      });
      aiLogger.log(last?.errorMessage ? "ERROR" : "INFO", "run_end", {
        model: agent.state.model.id,
        provider: agent.state.model.provider,
        stopReason: last?.stopReason,
        inputTokens: record.inputTokens,
        outputTokens: record.outputTokens,
        cacheRead,
        cacheWrite,
        durationMs: record.durationMs,
        error: last?.errorMessage,
        reasonixMode: reasonix.getMode()
      });
      pendingBreak = { reason: "fresh", pruned: 0 };
      toolNames = [];
    }
  });
  return {
    agent,
    store,
    stats,
    trust,
    cache,
    mode,
    mcpErrors,
    models: modelsRegistry,
    providerId,
    ledger,
    tracker,
    scratch,
    aiLogger,
    checkpointStore,
    promptTemplates,
    reasonix,
    setActivePromptContext: (ctx) => {
      activePromptCtx = ctx;
    },
    getLastLoopDecision: () => lastLoopDecision,
    getLastOptimizationMetrics: () => lastOptimizationMetrics,
    resetCompaction: () => {
      compactionTransform.reset?.();
      cache.clearSlices();
      reasonix.resetSession();
    }
  };
}
function pathOrString(cwd, dataDir) {
  return `${cwd}::${dataDir}`;
}

// ../agent/src/api-server.ts
var MAX_AUTO_CORRECTIONS = 2;
function serializeMessages(messages) {
  let userSeq = -1;
  return messages.filter((m) => m.role !== "system").map((m) => {
    const timestamp = typeof m.timestamp === "number" ? m.timestamp : Date.now();
    if (m.role === "user") {
      userSeq += 1;
      const text = typeof m.content === "string" ? m.content : (m.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join(" ");
      return { role: "user", text, seq: userSeq, timestamp };
    }
    if (m.role === "assistant") {
      const parts = (m.content ?? []).map((c) => {
        if (c.type === "text") return { type: "text", text: c.text };
        if (c.type === "thinking") return { type: "thinking", text: c.thinking ?? "" };
        if (c.type === "toolCall") return { type: "toolCall", name: c.name, arguments: c.arguments };
        return null;
      }).filter(Boolean);
      return {
        role: "assistant",
        parts,
        stopReason: m.stopReason ?? null,
        errorMessage: m.errorMessage ?? null,
        timestamp
      };
    }
    if (m.role === "toolResult") {
      const text = (m.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
      return {
        role: "toolResult",
        toolName: m.toolName ?? m.toolCallId ?? "tool",
        text,
        isError: !!m.isError,
        timestamp
      };
    }
    return null;
  }).filter(Boolean);
}
function readBody(req) {
  return new Promise((resolve8, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 20 * 1024 * 1024) {
        reject(new Error("\u8BF7\u6C42\u4F53\u8FC7\u5927"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve8(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}
function sendJson(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}
async function readJson(req) {
  const raw = (await readBody(req)).toString("utf8").trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error("\u8BF7\u6C42\u4F53\u4E0D\u662F\u5408\u6CD5 JSON");
  }
}
function invalidEntry(e) {
  if (!e || typeof e.id !== "string" || !String(e.id).trim()) return "\u6A21\u578B ID \u4E0D\u80FD\u4E3A\u7A7A";
  if (!/^[A-Za-z0-9._:/-]+$/.test(String(e.id).trim())) return "\u6A21\u578B ID \u53EA\u80FD\u5305\u542B\u5B57\u6BCD\u3001\u6570\u5B57\u548C . _ : / -";
  if (typeof e.baseUrl !== "string" || !String(e.baseUrl).trim()) return "Base URL \u4E0D\u80FD\u4E3A\u7A7A";
  return null;
}
function normalizeEntry(e, existingConfigId) {
  return {
    configId: existingConfigId || (typeof e.configId === "string" && e.configId.trim() ? e.configId.trim() : void 0),
    id: String(e.id).trim(),
    name: e.name ? String(e.name).trim() : void 0,
    baseUrl: String(e.baseUrl).trim(),
    apiKey: e.apiKey ? String(e.apiKey) : void 0,
    contextWindow: Number(e.contextWindow) > 0 ? Number(e.contextWindow) : void 0,
    maxTokens: Number(e.maxTokens) > 0 ? Number(e.maxTokens) : void 0,
    reasoning: !!e.reasoning,
    vision: !!e.vision
  };
}
function countUserMessages(messages) {
  return messages.filter((m) => m?.role === "user").length;
}
function repairTailForContinuation(messages) {
  if (!messages.length) return "needs_prompt";
  const last = messages[messages.length - 1];
  if (last?.role === "user" || last?.role === "toolResult") {
    return "can_continue";
  }
  if (last?.role === "assistant") {
    if (last.stopReason === "error" || last.stopReason === "aborted" || !last.stopReason) {
      messages.pop();
      if (messages.length > 0) {
        const tail = messages[messages.length - 1];
        if (tail?.role === "user" || tail?.role === "toolResult") {
          return "can_continue";
        }
      }
    }
    return "needs_prompt";
  }
  return "needs_prompt";
}
async function createAgentApiServer(options) {
  const cwd = path14.resolve(options.cwd);
  const host = options.host ?? "127.0.0.1";
  let pendingConfirm = null;
  const confirmCb = (msg) => new Promise((resolve8) => {
    pendingConfirm = resolve8;
    broadcast("confirm_request", { message: msg });
  });
  const runtime = await buildAgent({
    cwd,
    dataDir: options.dataDir,
    demo: options.demo,
    modelId: options.modelId,
    mode: options.mode,
    sandboxRoot: options.sandboxRoot,
    confirm: confirmCb
  });
  const { agent, stats, store, aiLogger, checkpointStore, promptTemplates, reasonix } = runtime;
  let busy = false;
  let userAbortedCurrentRun = false;
  const fullTools = sortAgentTools(agent.state.tools.slice());
  const READ_ONLY_NAMES = /* @__PURE__ */ new Set(["read", "ls", "grep"]);
  const chatTools = sortAgentTools(fullTools.filter((tool) => READ_ONLY_NAMES.has(tool.name)));
  const fullSystemPrompt = agent.state.systemPrompt;
  const chatSystemPrompt = `${fullSystemPrompt}

# \u5F53\u524D\u6A21\u5F0F\uFF1A\u804A\u5929\uFF08\u53EA\u8BFB\uFF09
- \u4F60\u7684\u4EFB\u52A1\u662F\u56DE\u7B54\u95EE\u9898\u3001\u89E3\u91CA\u4EE3\u7801\u3001\u7ED9\u51FA\u4FEE\u6539\u5EFA\u8BAE\u3002
- \u7981\u6B62\u8C03\u7528\u4EFB\u4F55\u5199\u5165\u7C7B\u5DE5\u5177\uFF08write / edit / bash\uFF09\uFF0C\u4E0D\u8981\u4FEE\u6539\u7528\u6237\u6587\u4EF6\u3002
- \u9700\u8981\u786E\u8BA4\u4EE3\u7801\u7ED3\u6784\u6216\u68C0\u7D22\u4F4D\u7F6E\u65F6\u53EF\u7528 ls / grep / read \u5DE5\u5177\u3002
- \u9700\u8981\u6539\u52A8\u65F6\uFF0C\u7528\u5E26\u76EE\u6807\u6587\u4EF6\u8DEF\u5F84\u7684\u4EE3\u7801\u5757\uFF08\u5982 \`\`\`ts:src/app.ts \u6216 \`\`\`diff:src/app.ts\uFF09\u7ED9\u51FA\u5EFA\u8BAE\uFF0C\u5E76\u63D0\u793A\u7528\u6237\u53EF\u76F4\u63A5\u70B9\u51FB\u300C\u5E94\u7528\u300D\u6216\u5207\u5230 Agent \u6A21\u5F0F\u6267\u884C\u3002
- \u5F15\u7528\u6587\u4EF6\u4F4D\u7F6E\u65F6\u8BF7\u4F7F\u7528\u76F8\u5BF9\u8DEF\u5F84\u52A0\u884C\u53F7\uFF08\u5982 \`src/app.ts:10-25\`\uFF09\uFF0C\u65B9\u4FBF\u7528\u6237\u70B9\u51FB\u8DF3\u8F6C\u3002`;
  let agentMode = runtime.mode === "plan" ? "chat" : "agent";
  function applyMode(next) {
    agentMode = next === "chat" ? "chat" : "agent";
    agent.state.tools = agentMode === "chat" ? chatTools.slice() : fullTools.slice();
    const prompt = agentMode === "chat" ? chatSystemPrompt : fullSystemPrompt;
    const messages = agent.state.messages;
    const head = messages[0];
    if (head?.role === "system") {
      head.content = prompt;
    } else {
      messages.unshift({ role: "system", content: prompt, timestamp: 0 });
    }
    broadcast("mode_changed", { agentMode });
  }
  const clients = /* @__PURE__ */ new Set();
  function broadcast(event, data) {
    const payload = `event: ${event}
data: ${JSON.stringify(data)}

`;
    for (const res of clients) {
      try {
        if (!res.writableEnded && !res.destroyed) {
          res.write(payload);
        } else {
          clients.delete(res);
        }
      } catch {
        clients.delete(res);
      }
    }
  }
  const heartbeatTimer = setInterval(() => {
    for (const res of clients) {
      try {
        if (!res.writableEnded && !res.destroyed) {
          res.write(": ping\n\n");
        } else {
          clients.delete(res);
        }
      } catch {
        clients.delete(res);
      }
    }
  }, 15e3);
  heartbeatTimer.unref?.();
  function customConfigIdOfProvider(provider2) {
    const s = String(provider2);
    return s.startsWith("custom:") ? s.slice("custom:".length) : void 0;
  }
  function listAvailableModels() {
    return runtime.models.getModels().map((m) => {
      const cfgId = customConfigIdOfProvider(m.provider);
      return {
        configId: cfgId ?? `${m.provider}/${m.id}`,
        id: m.id,
        name: m.name,
        provider: m.provider,
        baseUrl: m.baseUrl,
        custom: Boolean(cfgId),
        vision: Array.isArray(m.input) && m.input.includes("image")
      };
    });
  }
  function currentModelLabel() {
    return `${agent.state.model.provider}/${agent.state.model.id}`;
  }
  function currentConfigId() {
    const cfg = customConfigIdOfProvider(agent.state.model.provider);
    return cfg ?? `${agent.state.model.provider}/${agent.state.model.id}`;
  }
  function publishModelsChanged() {
    broadcast("models_changed", {
      availableModels: listAvailableModels(),
      customModels: loadCustomModels(options.dataDir),
      model: currentModelLabel(),
      modelId: agent.state.model.id,
      configId: currentConfigId()
    });
  }
  agent.subscribe((event) => {
    switch (event.type) {
      case "message_update": {
        const ame = event.assistantMessageEvent;
        if (ame?.type === "text_delta" && ame.delta) broadcast("delta", { text: ame.delta });
        else if (ame?.type === "thinking_delta" && ame.delta) broadcast("thinking_delta", { text: ame.delta });
        break;
      }
      case "message_retry": {
        broadcast("stream_retry", {
          attempt: event.attempt,
          maxAttempts: event.maxAttempts,
          delayMs: event.delayMs,
          errorMessage: event.errorMessage
        });
        break;
      }
      case "tool_execution_start": {
        const toolName = String(event.toolName ?? "");
        const args = event.args ?? {};
        const extra = {};
        if ((toolName === "write" || toolName === "edit") && typeof args.path === "string") {
          const target = path14.isAbsolute(args.path) ? args.path : path14.resolve(options.cwd, args.path);
          try {
            extra.before = fs15.readFileSync(target, "utf8");
            extra.exists = true;
          } catch {
            extra.before = "";
            extra.exists = false;
          }
        }
        broadcast("tool_start", { toolName, args, ...extra });
        break;
      }
      case "tool_execution_end":
        broadcast("tool_end", {
          toolName: event.toolName,
          isError: event.isError,
          durationMs: event.durationMs ?? 0
        });
        broadcast("task_checkpoint", { checkpoint: checkpointStore.getSnapshot() });
        break;
      case "turn_end": {
        const decision = runtime.getLastLoopDecision();
        const optMetrics = runtime.getLastOptimizationMetrics();
        if (decision) {
          broadcast("reasonix_state", {
            ...decision,
            optimization: optMetrics,
            summary: reasonix.getOptimizationSummary()
          });
        }
        broadcast("turn_end", {
          messages: serializeMessages(agent.state.messages),
          checkpoint: checkpointStore.getSnapshot()
        });
        break;
      }
    }
  });
  function supportsVision() {
    const input = agent.state.model.input;
    return Array.isArray(input) && input.includes("image");
  }
  async function executeTurnLifecycle(opts) {
    busy = true;
    userAbortedCurrentRun = false;
    const reqId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const isCont = opts.forceContinue || isContinuationInstruction(opts.rawUserInput);
    const seqEstimate = Math.max(0, countUserMessages(agent.state.messages));
    const existingCkpt = checkpointStore.getSnapshot();
    const canReuse = isCont && Boolean(existingCkpt && (existingCkpt.status === "interrupted" || existingCkpt.status === "loop_aborted"));
    if (opts.kind === "prompt") {
      checkpointStore.startTask(opts.rawUserInput, seqEstimate, canReuse);
    } else {
      const goal = existingCkpt?.goal || opts.rawUserInput || "\u7EE7\u7EED\u6267\u884C\u4E0A\u4E00\u9879\u672A\u5B8C\u6210\u4EFB\u52A1";
      checkpointStore.startTask(goal, Math.max(0, seqEstimate - 1), true);
    }
    broadcast("task_checkpoint", { checkpoint: checkpointStore.getSnapshot() });
    aiLogger.log("INFO", opts.kind === "continue" ? "task_continue_start" : "task_prompt_start", {
      reqId,
      rawLength: opts.rawUserInput.length,
      isContinuation: isCont,
      reusedCheckpoint: canReuse,
      model: currentModelLabel(),
      agentMode
    });
    try {
      let recoveryNote = opts.extraRecoveryNote;
      let attemptKind = opts.kind;
      let forceContFlag = Boolean(opts.forceContinue);
      while (true) {
        runtime.setActivePromptContext({
          requestId: `${reqId}-${Math.random().toString(36).slice(2, 5)}`,
          rawUserInput: opts.rawUserInput,
          deps: opts.deps,
          forceContinue: forceContFlag,
          extraRecoveryNote: recoveryNote
        });
        if (attemptKind === "continue") {
          const modeTail = repairTailForContinuation(agent.state.messages);
          if (modeTail === "can_continue") {
            await agent.continue();
          } else {
            await agent.prompt(opts.rawUserInput || "\u8BF7\u7EE7\u7EED\u5B8C\u6210\u672A\u5B8C\u6210\u7684\u90E8\u5206");
          }
        } else {
          const vision = supportsVision();
          if (opts.images?.length && vision) {
            await agent.prompt(opts.rawUserInput, opts.images);
          } else {
            await agent.prompt(opts.rawUserInput);
          }
        }
        const loopDecision = runtime.getLastLoopDecision();
        if (loopDecision?.confirmedLoop && !userAbortedCurrentRun) {
          const attempts = checkpointStore.incrementAutoCorrection();
          if (attempts <= MAX_AUTO_CORRECTIONS) {
            const ckpt = checkpointStore.getSnapshot();
            const completedSummaries = (ckpt?.completedSteps ?? []).filter((s) => s.ok).map((s) => s.summary);
            recoveryNote = reasonix.buildAutoCorrectionInstruction(
              ckpt?.goal || opts.rawUserInput,
              loopDecision,
              completedSummaries
            );
            broadcast("reasonix_recovering", {
              attempt: attempts,
              maxAttempts: MAX_AUTO_CORRECTIONS,
              reason: loopDecision.reason
            });
            aiLogger.log("WARN", "reasonix_auto_correction", {
              attempt: attempts,
              maxAttempts: MAX_AUTO_CORRECTIONS,
              reason: loopDecision.reason
            });
            const msgs = agent.state.messages;
            if (msgs.length > 0 && msgs[msgs.length - 1]?.role === "assistant") {
              const lastAssistant = msgs[msgs.length - 1];
              const hasToolCalls = (lastAssistant.content ?? []).some((b) => b?.type === "toolCall");
              if (!hasToolCalls) {
                msgs.pop();
              }
            }
            attemptKind = "continue";
            forceContFlag = true;
            continue;
          }
          broadcast("reasonix_halted", {
            reason: loopDecision.reason,
            attempts: MAX_AUTO_CORRECTIONS,
            checkpoint: checkpointStore.getSnapshot()
          });
          aiLogger.log("ERROR", "reasonix_halted_max_attempts", {
            attempts: MAX_AUTO_CORRECTIONS,
            reason: loopDecision.reason
          });
        }
        break;
      }
    } catch (err) {
      const message = err?.message ?? String(err);
      checkpointStore.markInterrupted(message, "run_exception", "interrupted");
      aiLogger.log("ERROR", "run_exception", { error: message });
      broadcast("agent_error", { message, checkpoint: checkpointStore.getSnapshot() });
    } finally {
      runtime.setActivePromptContext(null);
      busy = false;
      broadcast("task_checkpoint", { checkpoint: checkpointStore.getSnapshot() });
      broadcast("agent_end", {
        stats: stats.summary(),
        reasonix: reasonix.getOptimizationSummary(),
        checkpoint: checkpointStore.getSnapshot()
      });
    }
  }
  async function handleApi(req, res, url) {
    if (url === "/api/state" && req.method === "GET") {
      sendJson(res, 200, {
        demo: options.demo,
        model: currentModelLabel(),
        modelId: agent.state.model.id,
        configId: currentConfigId(),
        availableModels: listAvailableModels(),
        customModels: loadCustomModels(options.dataDir),
        thinkingLevel: agent.state.thinkingLevel ?? "off",
        vision: supportsVision(),
        mode: runtime.mode,
        agentMode,
        busy,
        mcpErrors: runtime.mcpErrors,
        messages: serializeMessages(agent.state.messages),
        stats: stats.summary(),
        reasonix: reasonix.getOptimizationSummary(),
        taskCheckpoint: checkpointStore.getSnapshot(),
        promptTemplate: promptTemplates.getState(),
        cwd,
        sandboxRoot: options.sandboxRoot ?? null
      });
      return true;
    }
    if (url === "/api/model" && req.method === "POST") {
      const body = await readJson(req);
      const configId = typeof body.configId === "string" ? body.configId : void 0;
      const provider2 = typeof body.provider === "string" ? body.provider : void 0;
      const modelId = typeof body.modelId === "string" ? body.modelId : void 0;
      const thinkingLevel = typeof body.thinkingLevel === "string" ? body.thinkingLevel : void 0;
      if (configId !== void 0 || modelId !== void 0) {
        const allModels = runtime.models.getModels();
        let found;
        if (configId) {
          const targetCustomProvider = customProviderId(configId);
          found = allModels.find(
            (m) => m.provider === targetCustomProvider || `${m.provider}/${m.id}` === configId
          );
        }
        if (!found && provider2 && modelId) {
          found = allModels.find((m) => m.provider === provider2 && m.id === modelId);
        }
        if (!found && modelId) {
          found = allModels.find((m) => m.id === modelId);
        }
        if (!found) {
          sendJson(res, 404, { error: `\u6A21\u578B ${configId || modelId} \u4E0D\u5B58\u5728` });
          return true;
        }
        agent.state.model = found;
      }
      if (thinkingLevel !== void 0) {
        agent.state.thinkingLevel = thinkingLevel;
      }
      aiLogger.log("INFO", "model_changed", {
        configId: currentConfigId(),
        modelId: agent.state.model.id,
        thinkingLevel: agent.state.thinkingLevel ?? "off"
      });
      broadcast("model_changed", {
        model: currentModelLabel(),
        modelId: agent.state.model.id,
        configId: currentConfigId(),
        thinkingLevel: agent.state.thinkingLevel ?? "off",
        vision: supportsVision()
      });
      sendJson(res, 200, {
        ok: true,
        modelId: agent.state.model.id,
        configId: currentConfigId(),
        thinkingLevel: agent.state.thinkingLevel ?? "off"
      });
      return true;
    }
    if (url === "/api/models/custom" && req.method === "GET") {
      sendJson(res, 200, { models: loadCustomModels(options.dataDir) });
      return true;
    }
    if (url === "/api/models/custom" && req.method === "POST") {
      const body = await readJson(req);
      const invalid = invalidEntry(body);
      if (invalid) {
        sendJson(res, 400, { error: invalid });
        return true;
      }
      const entries2 = loadCustomModels(options.dataDir);
      const entry = normalizeEntry(body);
      if (isDuplicateCustomModelConfig(entries2, entry)) {
        sendJson(res, 409, { error: `\u5B8C\u5168\u76F8\u540C\u7684\u6A21\u578B\u914D\u7F6E\uFF08${entry.id} @ ${entry.baseUrl} + \u5F53\u524D API Key\uFF09\u5DF2\u5B58\u5728` });
        return true;
      }
      const existingIds = new Set(entries2.map((e) => e.configId).filter(Boolean));
      entry.configId = generateCustomConfigId(entry.id, existingIds);
      entries2.push(entry);
      const saved = saveCustomModels(options.dataDir, entries2);
      syncCustomProviders(runtime.models, saved);
      publishModelsChanged();
      sendJson(res, 200, { ok: true, configId: entry.configId });
      return true;
    }
    if (url === "/api/models/custom" && req.method === "PUT") {
      const body = await readJson(req);
      const targetKey = typeof body.originalConfigId === "string" && body.originalConfigId.trim() ? body.originalConfigId.trim() : typeof body.originalId === "string" ? body.originalId.trim() : "";
      const invalid = invalidEntry(body.model);
      if (invalid || !targetKey) {
        sendJson(res, 400, { error: invalid || "\u7F3A\u5C11 originalConfigId" });
        return true;
      }
      const entries2 = loadCustomModels(options.dataDir);
      let idx = entries2.findIndex((e) => e.configId === targetKey);
      if (idx < 0) idx = entries2.findIndex((e) => e.id === targetKey);
      if (idx < 0) {
        sendJson(res, 404, { error: `\u6A21\u578B\u914D\u7F6E ${targetKey} \u4E0D\u5B58\u5728` });
        return true;
      }
      const targetConfigId = entries2[idx].configId;
      const entry = normalizeEntry(body.model, targetConfigId);
      if (isDuplicateCustomModelConfig(entries2, entry, targetConfigId)) {
        sendJson(res, 409, { error: `\u5B8C\u5168\u76F8\u540C\u7684\u6A21\u578B\u914D\u7F6E\uFF08${entry.id} @ ${entry.baseUrl} + \u5F53\u524D API Key\uFF09\u5DF2\u5B58\u5728` });
        return true;
      }
      entries2[idx] = entry;
      const saved = saveCustomModels(options.dataDir, entries2);
      syncCustomProviders(runtime.models, saved);
      if (agent.state.model.provider === customProviderId(targetConfigId)) {
        const updated = runtime.models.getModel(customProviderId(targetConfigId), entry.id);
        if (updated) {
          agent.state.model = updated;
          broadcast("model_changed", {
            model: currentModelLabel(),
            modelId: updated.id,
            configId: currentConfigId(),
            thinkingLevel: agent.state.thinkingLevel ?? "off",
            vision: supportsVision()
          });
        }
      }
      publishModelsChanged();
      sendJson(res, 200, { ok: true, configId: targetConfigId });
      return true;
    }
    if (url === "/api/models/custom" && req.method === "DELETE") {
      const qs = new URLSearchParams((req.url ?? "").split("?")[1] ?? "");
      const deleteConfigId = qs.get("configId") ?? "";
      const deleteId = qs.get("id") ?? "";
      const target = deleteConfigId || deleteId;
      if (!target) {
        sendJson(res, 400, { error: "\u7F3A\u5C11 configId \u6216 id \u53C2\u6570" });
        return true;
      }
      const entries2 = loadCustomModels(options.dataDir);
      let removedConfigId = "";
      const next = entries2.filter((e) => {
        const match = deleteConfigId ? e.configId === deleteConfigId : e.configId === deleteId || e.id === deleteId;
        if (match && !removedConfigId) {
          removedConfigId = e.configId || e.id;
          return false;
        }
        return true;
      });
      if (next.length === entries2.length) {
        sendJson(res, 404, { error: `\u6A21\u578B\u914D\u7F6E ${target} \u4E0D\u5B58\u5728` });
        return true;
      }
      const saved = saveCustomModels(options.dataDir, next);
      syncCustomProviders(runtime.models, saved);
      if (agent.state.model.provider === customProviderId(removedConfigId)) {
        const fallback = runtime.models.getModel(runtime.providerId, options.demo ? "faux-1" : "deepseek-chat");
        if (fallback) {
          agent.state.model = fallback;
          broadcast("model_changed", {
            model: currentModelLabel(),
            modelId: fallback.id,
            configId: currentConfigId(),
            thinkingLevel: agent.state.thinkingLevel ?? "off",
            vision: supportsVision()
          });
        }
      }
      publishModelsChanged();
      sendJson(res, 200, { ok: true });
      return true;
    }
    if (url === "/api/prompt-template" && req.method === "GET") {
      sendJson(res, 200, promptTemplates.getState());
      return true;
    }
    if (url === "/api/prompt-template" && req.method === "PUT") {
      const body = await readJson(req);
      if (typeof body.template !== "string") {
        sendJson(res, 400, { error: "template \u5FC5\u987B\u4E3A\u5B57\u7B26\u4E32" });
        return true;
      }
      const nextState = promptTemplates.save(body.template);
      aiLogger.log("INFO", "prompt_template_saved", {
        isDefault: nextState.isDefault,
        length: nextState.template.length,
        warnings: nextState.warnings
      });
      broadcast("prompt_template_changed", nextState);
      sendJson(res, 200, nextState);
      return true;
    }
    if (url === "/api/prompt-template/reset" && req.method === "POST") {
      const nextState = promptTemplates.reset();
      aiLogger.log("INFO", "prompt_template_reset", {});
      broadcast("prompt_template_changed", nextState);
      sendJson(res, 200, nextState);
      return true;
    }
    if (url === "/api/prompt" && req.method === "POST") {
      if (busy) {
        sendJson(res, 409, { error: "agent \u6B63\u5FD9" });
        return true;
      }
      const body = await readJson(req);
      const rawText = String(body.text ?? "").trim();
      if (!rawText) {
        sendJson(res, 400, { error: "text \u4E0D\u80FD\u4E3A\u7A7A" });
        return true;
      }
      if (body.mode === "chat" || body.mode === "agent") applyMode(body.mode);
      const imagePaths = Array.isArray(body.imagePaths) ? body.imagePaths.filter((item) => typeof item === "string" && item.trim()).slice(0, 6) : [];
      const images = Array.isArray(body.images) ? body.images.filter((item) => item && typeof item.data === "string" && typeof item.mimeType === "string").slice(0, 6) : [];
      const deps = {
        refs: Array.isArray(body.deps?.refs) ? body.deps.refs : [],
        selections: Array.isArray(body.deps?.selections) ? body.deps.selections : [],
        imagePaths,
        nonVisionImageNotice: images.length > 0 && !supportsVision()
      };
      broadcast("turn_start", { text: rawText });
      sendJson(res, 202, { ok: true });
      void executeTurnLifecycle({
        kind: "prompt",
        rawUserInput: rawText,
        deps,
        images
      });
      return true;
    }
    if (url === "/api/continue" && req.method === "POST") {
      if (busy) {
        sendJson(res, 409, { error: "agent \u6B63\u5FD9" });
        return true;
      }
      const body = await readJson(req);
      if (body.mode === "chat" || body.mode === "agent") applyMode(body.mode);
      const hintText = typeof body.text === "string" && body.text.trim() ? body.text.trim() : "\u7EE7\u7EED";
      const analysis = checkpointStore.analyzeContinuation(hintText, agent.state.messages, true);
      const ckpt = analysis.checkpoint ?? checkpointStore.getSnapshot();
      if (!ckpt && agent.state.messages.every((m) => m.role === "system")) {
        sendJson(res, 400, { error: "\u5F53\u524D\u4F1A\u8BDD\u6682\u65E0\u5F85\u6062\u590D\u6216\u5F85\u7EE7\u7EED\u7684\u4EFB\u52A1" });
        return true;
      }
      broadcast("turn_start", { text: hintText, continued: true });
      sendJson(res, 202, { ok: true, checkpoint: ckpt });
      void executeTurnLifecycle({
        kind: "continue",
        rawUserInput: hintText,
        forceContinue: true
      });
      return true;
    }
    if (url === "/api/abort" && req.method === "POST") {
      if (!busy) {
        sendJson(res, 200, { ok: true, aborted: false });
        return true;
      }
      userAbortedCurrentRun = true;
      agent.abort();
      checkpointStore.markInterrupted("\u7528\u6237\u4E3B\u52A8\u4E2D\u6B62\u6267\u884C", "user_aborted", "interrupted");
      broadcast("aborting", {});
      sendJson(res, 200, { ok: true, aborted: true });
      return true;
    }
    if (url === "/api/mode" && req.method === "POST") {
      if (busy) {
        sendJson(res, 409, { error: "agent \u6B63\u5FD9\uFF0C\u65E0\u6CD5\u5207\u6362\u6A21\u5F0F" });
        return true;
      }
      const body = await readJson(req);
      if (body.mode !== "chat" && body.mode !== "agent") {
        sendJson(res, 400, { error: "mode \u53EA\u80FD\u662F chat \u6216 agent" });
        return true;
      }
      applyMode(body.mode);
      sendJson(res, 200, { ok: true, agentMode });
      return true;
    }
    if (url === "/api/stats" && req.method === "GET") {
      sendJson(res, 200, {
        summary: stats.summary(),
        ledger: runtime.ledger.summary(),
        reasonix: reasonix.getOptimizationSummary()
      });
      return true;
    }
    if (url === "/api/rewind" && req.method === "POST") {
      if (busy) {
        sendJson(res, 409, { error: "agent \u6B63\u5FD9" });
        return true;
      }
      const body = await readJson(req);
      const seq = Number(body.seq);
      const rawText = typeof body.text === "string" ? body.text.trim() : "";
      if (!Number.isInteger(seq) || seq < 0) {
        sendJson(res, 400, { error: "seq \u4E0D\u5408\u6CD5" });
        return true;
      }
      if (body.mode === "chat" || body.mode === "agent") applyMode(body.mode);
      let count = -1;
      let cutAt = -1;
      for (let i = 0; i < agent.state.messages.length; i++) {
        if (agent.state.messages[i].role === "user") {
          count++;
          if (count === seq) {
            cutAt = i;
            break;
          }
        }
      }
      if (cutAt < 0) {
        sendJson(res, 404, { error: `\u6D88\u606F seq=${seq} \u4E0D\u5B58\u5728` });
        return true;
      }
      store.backup(agent.state.messages, "rewind");
      agent.state.messages.splice(cutAt);
      store.save(agent.state.messages);
      checkpointStore.clear();
      runtime.tracker?.reset();
      runtime.resetCompaction();
      broadcast("rewind", { messages: serializeMessages(agent.state.messages) });
      if (!rawText) {
        sendJson(res, 200, { ok: true, reprompted: false });
        return true;
      }
      const imagePaths = Array.isArray(body.imagePaths) ? body.imagePaths.filter((item) => typeof item === "string" && item.trim()).slice(0, 6) : [];
      const images = Array.isArray(body.images) ? body.images.filter((item) => item && typeof item.data === "string" && typeof item.mimeType === "string").slice(0, 6) : [];
      const deps = {
        refs: Array.isArray(body.deps?.refs) ? body.deps.refs : [],
        selections: Array.isArray(body.deps?.selections) ? body.deps.selections : [],
        imagePaths,
        nonVisionImageNotice: images.length > 0 && !supportsVision()
      };
      broadcast("turn_start", { text: rawText });
      sendJson(res, 202, { ok: true, reprompted: true });
      void executeTurnLifecycle({
        kind: "prompt",
        rawUserInput: rawText,
        deps,
        images
      });
      return true;
    }
    if (url === "/api/delete" && req.method === "POST") {
      if (busy) {
        sendJson(res, 409, { error: "agent \u6B63\u5FD9\uFF0C\u65E0\u6CD5\u5220\u9664\u6D88\u606F" });
        return true;
      }
      const body = await readJson(req);
      const seq = Number(body.seq);
      const target = body.target === "assistant" ? "assistant" : "turn";
      if (!Number.isInteger(seq) || seq < 0) {
        sendJson(res, 400, { error: "seq \u4E0D\u5408\u6CD5" });
        return true;
      }
      const msgs = agent.state.messages;
      let count = -1;
      let startIdx = -1;
      for (let i = 0; i < msgs.length; i++) {
        if (msgs[i]?.role === "user") {
          count++;
          if (count === seq) {
            startIdx = i;
            break;
          }
        }
      }
      if (startIdx < 0) {
        sendJson(res, 404, { error: `\u6D88\u606F seq=${seq} \u4E0D\u5B58\u5728` });
        return true;
      }
      let endIdx = msgs.length;
      for (let i = startIdx + 1; i < msgs.length; i++) {
        if (msgs[i]?.role === "user") {
          endIdx = i;
          break;
        }
      }
      store.backup(agent.state.messages, "delete");
      if (target === "assistant") {
        if (endIdx > startIdx + 1) {
          msgs.splice(startIdx + 1, endIdx - (startIdx + 1));
        }
      } else {
        msgs.splice(startIdx, endIdx - startIdx);
      }
      store.save(agent.state.messages);
      checkpointStore.clear();
      runtime.tracker?.reset();
      runtime.resetCompaction();
      const serialized = serializeMessages(agent.state.messages);
      broadcast("history_changed", { messages: serialized });
      sendJson(res, 200, { ok: true, messages: serialized });
      return true;
    }
    if (url === "/api/clear" && req.method === "POST") {
      if (busy) {
        sendJson(res, 409, { error: "agent \u6B63\u5FD9\uFF0C\u65E0\u6CD5\u6E05\u7A7A\u5BF9\u8BDD" });
        return true;
      }
      const msgs = agent.state.messages;
      if (msgs.some((m) => m?.role !== "system")) {
        store.backup(agent.state.messages, "clear");
      }
      const sys = msgs.filter((m) => m?.role === "system");
      msgs.splice(0, msgs.length, ...sys);
      store.save(agent.state.messages);
      checkpointStore.clear();
      runtime.tracker?.reset();
      runtime.resetCompaction();
      broadcast("history_changed", { messages: [] });
      sendJson(res, 200, { ok: true, messages: [] });
      return true;
    }
    if (url === "/api/export" && req.method === "GET") {
      sendJson(res, 200, {
        markdown: store.exportMarkdown(agent.state.messages),
        messages: serializeMessages(agent.state.messages)
      });
      return true;
    }
    if (url === "/api/confirm" && req.method === "POST") {
      const body = await readJson(req);
      const ok = !!body.ok;
      if (pendingConfirm) {
        const resolve8 = pendingConfirm;
        pendingConfirm = null;
        resolve8(ok);
      }
      sendJson(res, 200, { ok });
      return true;
    }
    return false;
  }
  const server = http.createServer((req, res) => {
    const url = (req.url ?? "/").split("?")[0];
    void (async () => {
      if (url === "/api/events" && req.method === "GET") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive"
        });
        res.write(`event: hello
data: ${JSON.stringify({ ok: true })}

`);
        clients.add(res);
        req.on("close", () => clients.delete(res));
        return;
      }
      if (url.startsWith("/api/")) {
        try {
          const handled = await handleApi(req, res, url);
          if (!handled) sendJson(res, 404, { error: "unknown api" });
        } catch (err) {
          aiLogger.log("ERROR", "api_error", { url, error: err?.message ?? String(err) });
          if (!res.headersSent) sendJson(res, 500, { error: err?.message ?? "\u670D\u52A1\u5668\u9519\u8BEF" });
        }
        return;
      }
      if (req.method === "GET") {
        if (options.handleStatic) {
          options.handleStatic(req, res, url);
          return;
        }
        res.writeHead(404).end("Not Found");
        return;
      }
      res.writeHead(405).end();
    })();
  });
  const port = await new Promise((resolve8, reject) => {
    server.once("error", reject);
    server.listen(options.port, host, () => {
      const address = server.address();
      resolve8(typeof address === "object" && address ? address.port : options.port);
    });
  });
  options.onReady?.(port);
  return {
    runtime,
    server,
    port,
    async close() {
      clearInterval(heartbeatTimer);
      for (const res of clients) res.end();
      clients.clear();
      await new Promise((resolve8) => server.close(() => resolve8()));
    }
  };
}

// ../agent/src/pi-agent.ts
function parseArgs(argv) {
  const args = {
    port: Number(process.env.PI_AGENT_PORT ?? 7900),
    host: process.env.PI_AGENT_HOST ?? "127.0.0.1",
    cwd: process.cwd(),
    dataDir: "",
    mode: "default",
    demo: process.env.PI_AGENT_DEMO === "1"
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--demo") args.demo = true;
    else if (a === "--port" && argv[i + 1]) args.port = Number(argv[++i]);
    else if (a === "--host" && argv[i + 1]) args.host = argv[++i];
    else if (a === "--model" && argv[i + 1]) args.modelId = argv[++i];
    else if (a === "--cwd" && argv[i + 1]) args.cwd = argv[++i];
    else if (a === "--data-dir" && argv[i + 1]) args.dataDir = argv[++i];
    else if (a === "--mode" && argv[i + 1]) args.mode = argv[++i];
  }
  args.cwd = path15.resolve(args.cwd);
  if (!args.dataDir) args.dataDir = path15.join(args.cwd, ".mini-pi");
  args.dataDir = path15.resolve(args.dataDir);
  return args;
}
async function main() {
  const args = parseArgs(process.argv.slice(2));
  fs16.mkdirSync(args.cwd, { recursive: true });
  fs16.mkdirSync(args.dataDir, { recursive: true });
  const api = await createAgentApiServer({
    port: args.port,
    host: args.host,
    demo: args.demo,
    modelId: args.modelId,
    mode: args.mode,
    cwd: args.cwd,
    dataDir: args.dataDir,
    // 沙箱根 = 工作区根：读写与命令都不能越出这一层
    sandboxRoot: args.cwd
  });
  console.log(`[pi-agent] ready port=${api.port} cwd=${args.cwd} demo=${args.demo} mode=${api.runtime.mode}`);
  const shutdown = () => {
    void api.close().then(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
main().catch((err) => {
  console.error("[pi-agent] \u542F\u52A8\u5931\u8D25:", err);
  process.exit(1);
});
