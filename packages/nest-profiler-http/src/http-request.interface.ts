import type {
  ProfilerTag,
  RedactionHeaderOptions,
  RedactionQueryParamOptions,
} from '@eleven-labs/nest-profiler';
import type { HttpPhases } from './http-phases.interface.js';
import type { HttpBodyCaptureOptions } from './http-body-capture.util.js';

/**
 * A single outgoing HTTP request captured during a profile, surfaced in the
 * shared "HTTP Client" panel.
 *
 * Client-agnostic by design: the bundled adapters (axios, fetch) produce these,
 * but any client (undici, got, a custom module…) can record the same shape via
 * {@link HttpProfilerRecorder} or {@link appendHttpRequestEntry}.
 */
export interface HttpRequestEntry {
  method: string;
  url: string;
  statusCode?: number;
  duration: number;
  startedAt: number;
  /**
   * Where the call spent its time — DNS, handshake, waiting for the first byte, download.
   *
   * Present only when a phases provider timed this call (`NodeHttpPhases`, `UndiciPhases`) or the
   * client measured it itself; a partial breakdown is normal and the panel shows whatever is
   * missing as a remainder. See {@link HttpPhases}.
   */
  phases?: HttpPhases;
  /**
   * The trace span open when this entry was captured (see the core's `TaggableEntry`). Stamped by
   * `appendCollectorEntry`; it nests this call under the `tracer.span()` that issued it.
   */
  parentSpanId?: string;
  error?: string;
  requestHeaders?: Record<string, string>;
  requestBody?: unknown;
  responseHeaders?: Record<string, string>;
  responseBody?: unknown;
  /**
   * Value-free key (method + normalized URL) used by the performance-rule engine
   * to group repeated calls (the N+1 signal). Filled by the collector.
   */
  fingerprint?: string;
  /** Performance tags applied by the rule engine (slow, N+1, error, large-payload). */
  tags?: ProfilerTag[];
}

/**
 * Private `profile.collectors` key where instrumentations accumulate raw
 * {@link HttpRequestEntry} items before {@link HttpClientCollector.collect}
 * migrates them to the collector's public `http-client` key.
 */
export const HTTP_CLIENT_REQUESTS_KEY = '__http_client_requests';

/**
 * Raw request/response material handed to {@link HttpProfilerRecorder.capture},
 * which applies the configured {@link HttpCaptureOptions} (capture flags +
 * header masking) and builds the final {@link HttpRequestEntry}. Header bags may
 * be plain records, `fetch` `Headers`, a `Map`, or axios `AxiosHeaders`.
 */
export interface HttpCaptureInput {
  method: string;
  url: string;
  startedAt: number;
  duration: number;
  statusCode?: number;
  error?: string;
  /** Phase breakdown, when the instrumentation could obtain one (see `readHttpPhases`). */
  phases?: HttpPhases;
  requestHeaders?: unknown;
  requestBody?: unknown;
  responseHeaders?: unknown;
  responseBody?: unknown;
}

/**
 * Capture/redaction flags shared by every instrumentation so they expose the
 * same option surface.
 */
export interface HttpCaptureOptions
  extends RedactionHeaderOptions, RedactionQueryParamOptions, HttpBodyCaptureOptions {
  /**
   * Forward the profile's trace id on every instrumented outgoing call, as a request header.
   *
   * Pass `true` for the default header (`x-request-id`), or a header name to use another. Off by
   * default: adding a header to an application's outgoing traffic is a visible change, and some
   * upstreams sign or validate the set of headers they receive.
   *
   * This is **not** distributed tracing — no span tree is shared and nothing is negotiated. It is
   * the same id travelling, which is what lets two services that both run the profiler show the
   * same request under the same id: paste it into either dashboard's search box and you land on
   * that side of the call.
   *
   * A call that already carries the header keeps its own value, so an explicit one always wins.
   */
  propagateTraceId?: boolean | string;

  /**
   * Capture outgoing request headers. Default: `true`.
   * Sensitive headers are masked — see `maskHeaders`.
   */
  captureRequestHeaders?: boolean;

  /**
   * Capture outgoing request body for non-GET/HEAD methods. Default: `false`
   * (symmetry with `captureResponseBody`). Enable with caution — bodies may carry
   * secrets and can be large; captured bodies are passed through redaction and capped at
   * `maxBodySize`.
   */
  captureRequestBody?: boolean;

  /**
   * Capture incoming response headers. Default: `true`.
   * Sensitive headers are masked — see `maskHeaders`.
   */
  captureResponseHeaders?: boolean;

  /**
   * Capture incoming response body. Default: `false`.
   * Enable with caution — response bodies can be large: a body over `maxBodySize` (64 KB by
   * default) is stored as its size and a short preview.
   */
  captureResponseBody?: boolean;
}
