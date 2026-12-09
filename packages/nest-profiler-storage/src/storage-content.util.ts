/**
 * Content helpers shared by the recorder and the instrumentations.
 *
 * Exported for unit testing; not part of the package's public API.
 */

/** Size in bytes of a written or read body, or `undefined` when it is a stream or unknown. */
export function contentSize(content: unknown): number | undefined {
  if (typeof content === 'string') return Buffer.byteLength(content);
  if (content instanceof Uint8Array) return content.byteLength;
  return undefined;
}

/**
 * Why a body handed to the recorder is not shown:
 * - `binary` — its bytes are not UTF-8 text (an image, a PDF, a gzip archive…), or its content
 *   type says so;
 * - `stream` — it is a stream, a `Blob` or an iterable the client consumes as it uploads: reading
 *   it here would take it from the client.
 */
export type ContentOmission = 'binary' | 'stream';

/** What the panel keeps of a body. */
export type CapturedContent =
  { content: string; contentTruncated?: true } | { contentOmitted: ContentOmission };

/**
 * Content types whose bytes are never text, checked before decoding anything. The bytes are
 * checked anyway: an object stored without a content type, or as `application/octet-stream`,
 * says nothing about what it holds.
 */
const BINARY_CONTENT_TYPE =
  /^(image|audio|video|font)\/|^application\/(octet-stream|pdf|zip|gzip|x-gzip|x-tar|x-7z-compressed|x-bzip2|vnd\.|x-protobuf|protobuf|wasm)/i;

/** An image in SVG is XML: it is the one `image/*` type worth reading. */
const TEXT_IMAGE_TYPE = /^image\/svg\+xml/i;

/** UTF-8 encodes a character in at most 4 bytes. */
const MAX_UTF8_BYTES_PER_CHAR = 4;

export function isBinaryContentType(contentType: string | undefined): boolean {
  if (!contentType) return false;
  return BINARY_CONTENT_TYPE.test(contentType) && !TEXT_IMAGE_TYPE.test(contentType);
}

/**
 * Decodes a body as text, capped at `maxLength` characters (`0` keeps everything).
 *
 * Only the bytes the cap can need are decoded — `maxLength × 4` at most — so capturing the first
 * kilobytes of a 500 MB download costs a few kilobytes, not a copy of the object. Decoding is
 * strict: bytes that are not valid UTF-8, or a NUL byte no text format contains, mark the body as
 * `binary`. A character cut in two by the cap is not mistaken for invalid UTF-8.
 *
 * Returns `undefined` when there is no body at all.
 */
export function captureContent(
  content: unknown,
  maxLength: number,
  contentType?: string,
): CapturedContent | undefined {
  if (content == null) return undefined;
  if (typeof content === 'string') return capText(content, maxLength, false);
  if (!(content instanceof Uint8Array)) return { contentOmitted: 'stream' };
  if (isBinaryContentType(contentType)) return { contentOmitted: 'binary' };

  const limit = maxLength > 0 ? maxLength * MAX_UTF8_BYTES_PER_CHAR : content.byteLength;
  const cut = content.byteLength > limit;
  const bytes = cut ? content.subarray(0, limit) : content;

  let text: string;
  try {
    // `stream: true` leaves a multi-byte character the cut split in two pending instead of
    // failing on it — those bytes belong to the part that was not kept.
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: cut });
  } catch {
    return { contentOmitted: 'binary' };
  }
  if (text.includes('\u0000')) return { contentOmitted: 'binary' };
  return capText(text, maxLength, cut);
}

function capText(text: string, maxLength: number, alreadyCut: boolean): CapturedContent {
  if (maxLength > 0 && text.length > maxLength) {
    let kept = text.slice(0, maxLength);
    // Never end on the first half of a surrogate pair (an emoji cut in two).
    const last = kept.charCodeAt(kept.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) kept = kept.slice(0, -1);
    return { content: kept, contentTruncated: true };
  }
  return alreadyCut ? { content: text, contentTruncated: true } : { content: text };
}

/** The message of a thrown value, whatever was thrown. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
