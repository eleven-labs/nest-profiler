import { extractHeaders, normalizeBody, redact, toSafeData } from '@eleven-labs/nest-profiler';
import type { SafeDataOptions } from '@eleven-labs/nest-profiler';

/** Body caps shared by every HTTP-client instrumentation. */
export interface HttpBodyCaptureOptions {
  /**
   * Maximum size, in characters of serialized JSON, of a captured request or response body.
   * Default: `65536` (64 KB), as for the bodies of the profiled request itself. A larger body is
   * replaced by a marker carrying its size and a short preview. Set to `0` to capture bodies in
   * full — mind the size of the profiles this writes.
   */
  maxBodySize?: number;

  /**
   * Depth / item / string-length caps applied inside a captured body, forwarded to the core's
   * `toSafeData`. Default: none — a body under `maxBodySize` is stored as received.
   */
  bodyCaptureLimits?: SafeDataOptions;
}

/**
 * Default `maxBodySize`: the core's own default for the profiled request's bodies. Not imported
 * from the core, which does not export it in every release this package supports.
 */
export const DEFAULT_HTTP_MAX_BODY_SIZE = 64 * 1024;

/** Caps under which a captured body is stored verbatim, as before `maxBodySize` existed. */
const NO_INNER_LIMITS: SafeDataOptions = { maxDepth: 0, maxItems: 0, maxStringLength: 0 };

/** Caps of the preview kept for a body too large to store: enough to recognise it. */
const PREVIEW_LIMITS: SafeDataOptions = { maxDepth: 4, maxItems: 20, maxStringLength: 256 };
const PREVIEW_LENGTH = 1024;

const TRUNCATED_NOTE =
  'Body truncated at capture time — the full body is not stored. Raise or disable maxBodySize on HttpCollectorModule to capture it in full.';

function isTruncationMarker(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { _truncated?: unknown })._truncated === true
  );
}

/**
 * The size of a body, when it is known without serializing it: the length of a text or binary
 * body, else the `content-length` the response declared.
 *
 * A compressed response declares its compressed length, smaller than the decoded body: it can
 * only underestimate, so a body it already puts over the cap is over it for sure.
 */
function knownSize(body: unknown, headers: unknown): number | undefined {
  if (typeof body === 'string') return body.length;
  if (body instanceof Uint8Array) return body.byteLength;
  if (body instanceof ArrayBuffer) return body.byteLength;
  if (headers == null) return undefined;
  const record = extractHeaders(headers, []);
  const key = Object.keys(record).find((name) => name.toLowerCase() === 'content-length');
  const length = key === undefined ? NaN : Number.parseInt(record[key] ?? '', 10);
  return Number.isFinite(length) ? length : undefined;
}

function previewOf(body: unknown): string {
  if (typeof body === 'string') return body.slice(0, PREVIEW_LENGTH);
  // `toSafeData` leaves nothing `JSON.stringify` could throw on.
  return (JSON.stringify(toSafeData(body, PREVIEW_LIMITS)) ?? '').slice(0, PREVIEW_LENGTH);
}

/**
 * A JSON-safe, size-bounded, redacted copy of a request or response body, ready to persist.
 *
 * A body whose size is known up front (a string, a buffer, a `content-length` header) and over
 * `maxBodySize` is never walked nor serialized: a multi-megabyte export costs a 1 KB preview, not
 * a copy of itself. Any other body goes through the core's `normalizeBody`, which measures it once
 * serialized. Either way an oversized body becomes the core's truncation marker — `_truncated`,
 * `_bytes`, `_preview`, `_note` — the shape the profiled request's own bodies use, and the one the
 * `large-payload` rule reads the original size from.
 */
export function captureHttpBody(
  body: unknown,
  headers: unknown,
  options: HttpBodyCaptureOptions,
): unknown {
  const maxSize = options.maxBodySize ?? DEFAULT_HTTP_MAX_BODY_SIZE;
  const limits = options.bodyCaptureLimits ?? NO_INNER_LIMITS;

  if (maxSize > 0) {
    const size = knownSize(body, headers);
    if (size !== undefined && size > maxSize) {
      return redact({
        _truncated: true,
        _bytes: size,
        _preview: `${previewOf(body)}…`,
        _note: TRUNCATED_NOTE,
      });
    }
  }
  const normalized = normalizeBody(body, maxSize, limits);
  // The core's marker names the core's option: point at the one that governs this body.
  if (isTruncationMarker(normalized)) return redact({ ...normalized, _note: TRUNCATED_NOTE });
  return redact(normalized);
}
