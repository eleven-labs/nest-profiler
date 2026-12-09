import { DEFAULT_HTTP_MAX_BODY_SIZE, captureHttpBody } from './http-body-capture.util.js';

interface TruncatedBody {
  _truncated: true;
  _bytes: number;
  _preview: string;
  _note: string;
}

describe('captureHttpBody', () => {
  it('stores a body under the cap as received, nested arrays included, and redacted', () => {
    const body = { a: { b: { c: { d: { e: [1, 2, 3] } } } }, password: 'secret' };

    expect(captureHttpBody(body, undefined, {})).toEqual({
      a: { b: { c: { d: { e: [1, 2, 3] } } } },
      password: '[REDACTED]',
    });
  });

  it('caps at 64 KB by default', () => {
    expect(DEFAULT_HTTP_MAX_BODY_SIZE).toBe(65_536);
    const body = 'x'.repeat(DEFAULT_HTTP_MAX_BODY_SIZE + 1);

    expect(captureHttpBody(body, undefined, {})).toMatchObject({
      _truncated: true,
      _bytes: DEFAULT_HTTP_MAX_BODY_SIZE + 1,
    });
  });

  it('truncates a body the content-length declares too large, without serializing it', () => {
    const body = { items: Array.from({ length: 50 }, (_, id) => ({ id, title: 'x'.repeat(300) })) };
    const stringify = jest.spyOn(JSON, 'stringify');

    const captured = captureHttpBody(body, { 'Content-Length': '36000000' }, { maxBodySize: 1000 });

    expect(captured).toMatchObject({ _truncated: true, _bytes: 36_000_000 });
    // Only the preview is serialized, from a capped copy: 20 items at most, strings cut at 256.
    const serialized = stringify.mock.results.map((result) => String(result.value));
    expect(Math.max(...serialized.map((text) => text.length))).toBeLessThan(10_000);
    stringify.mockRestore();
    expect((captured as TruncatedBody)._preview.length).toBeLessThanOrEqual(1025);
    expect((captured as TruncatedBody)._note).toContain('maxBodySize on HttpCollectorModule');
  });

  it('reads the content-length from any header bag', () => {
    const headers = new Headers({ 'content-length': '5000' });
    expect(captureHttpBody({ a: 1 }, headers, { maxBodySize: 1000 })).toMatchObject({
      _truncated: true,
      _bytes: 5000,
    });
  });

  it('measures text and binary bodies by their length', () => {
    expect(captureHttpBody('abcdef', undefined, { maxBodySize: 3 })).toMatchObject({
      _bytes: 6,
      _preview: 'abcdef…',
    });
    expect(captureHttpBody(new Uint8Array(10), undefined, { maxBodySize: 3 })).toMatchObject({
      _bytes: 10,
    });
    expect(captureHttpBody(new ArrayBuffer(8), undefined, { maxBodySize: 3 })).toMatchObject({
      _bytes: 8,
    });
  });

  it('measures a body without a known size once serialized', () => {
    const captured = captureHttpBody({ text: 'x'.repeat(200) }, {}, { maxBodySize: 100 });
    expect(captured).toMatchObject({ _truncated: true });
    expect((captured as TruncatedBody)._bytes).toBeGreaterThan(200);
    expect((captured as TruncatedBody)._note).toContain('maxBodySize on HttpCollectorModule');
  });

  it('keeps a body whose declared length is under the cap or unreadable', () => {
    expect(captureHttpBody({ a: 1 }, { 'content-length': '7' }, { maxBodySize: 100 })).toEqual({
      a: 1,
    });
    expect(captureHttpBody({ a: 1 }, { 'content-length': 'n/a' }, { maxBodySize: 100 })).toEqual({
      a: 1,
    });
  });

  it('captures in full when maxBodySize is 0, and applies the inner caps asked for', () => {
    const body = { items: Array.from({ length: 5 }, (_, id) => id) };
    expect(captureHttpBody(body, { 'content-length': '999999999' }, { maxBodySize: 0 })).toEqual(
      body,
    );
    expect(
      captureHttpBody(body, undefined, { maxBodySize: 0, bodyCaptureLimits: { maxItems: 2 } }),
    ).not.toEqual(body);
  });
});
