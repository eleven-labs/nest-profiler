import {
  captureContent,
  contentSize,
  errorMessage,
  isBinaryContentType,
} from './storage-content.util.js';

describe('contentSize', () => {
  it('measures strings in bytes and binary bodies by their length', () => {
    expect(contentSize('é')).toBe(2);
    expect(contentSize(Buffer.from('abc'))).toBe(3);
    expect(contentSize(new Uint8Array(4))).toBe(4);
  });

  it('cannot measure a stream or an unknown body', () => {
    expect(contentSize({ pipe: () => undefined })).toBeUndefined();
    expect(contentSize(undefined)).toBeUndefined();
  });
});

describe('isBinaryContentType', () => {
  it.each([
    'image/png',
    'image/webp',
    'audio/mpeg',
    'video/mp4',
    'font/woff2',
    'application/octet-stream',
    'application/pdf',
    'application/zip',
    'application/gzip',
    'application/x-gzip',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/x-protobuf',
  ])('treats %s as binary', (type) => {
    expect(isBinaryContentType(type)).toBe(true);
  });

  it.each([
    'image/svg+xml',
    'application/xml',
    'text/xml; charset=utf-8',
    'application/json',
    'text/csv',
    'text/plain',
    undefined,
  ])('reads %s as possible text', (type) => {
    expect(isBinaryContentType(type)).toBe(false);
  });
});

describe('captureContent', () => {
  it('keeps text as is and decodes UTF-8 buffers, whatever their extension', () => {
    expect(captureContent('<urlset/>', 0)).toEqual({ content: '<urlset/>' });
    expect(captureContent(Buffer.from('{"a":"é"}'), 0)).toEqual({ content: '{"a":"é"}' });
    expect(captureContent(Buffer.from('id;name\n1;vin'), 0, 'text/csv')).toEqual({
      content: 'id;name\n1;vin',
    });
  });

  it('decodes a view on a larger buffer without reading past it', () => {
    const backing = Buffer.from('xxhelloxx');
    expect(captureContent(backing.subarray(2, 7), 0)).toEqual({ content: 'hello' });
  });

  it('cuts the content at maxLength', () => {
    expect(captureContent('abcdef', 3)).toEqual({ content: 'abc', contentTruncated: true });
    expect(captureContent('abc', 3)).toEqual({ content: 'abc' });
    expect(captureContent(Buffer.from('abcdef'), 3)).toEqual({
      content: 'abc',
      contentTruncated: true,
    });
  });

  it('decodes only the bytes the cap needs out of a large buffer', () => {
    const large = Buffer.alloc(50 * 1024 * 1024, 'a');
    const decode = jest.spyOn(TextDecoder.prototype, 'decode');

    expect(captureContent(large, 10)).toEqual({ content: 'aaaaaaaaaa', contentTruncated: true });
    expect((decode.mock.calls[0]?.[0] as Uint8Array).byteLength).toBe(40);
    decode.mockRestore();
  });

  it('does not mistake a multi-byte character cut by the cap for binary data', () => {
    // 'é' is 2 bytes: a 1-character cap reads 4 bytes, the second 'é' is cut in its middle.
    const text = Buffer.from('ééé');
    expect(captureContent(text.subarray(0, 5), 1)).toEqual({
      content: 'é',
      contentTruncated: true,
    });
    expect(captureContent(Buffer.from('é'.repeat(10)), 2)).toEqual({
      content: 'éé',
      contentTruncated: true,
    });
  });

  it('flags a buffer cut by the cap as truncated even when it decodes to no more than the cap', () => {
    // '€' is 3 bytes: a 2-character cap reads 8 bytes — two '€' and a third one cut in its middle.
    expect(captureContent(Buffer.from('€€€'), 2)).toEqual({
      content: '€€',
      contentTruncated: true,
    });
  });

  it('never ends a cut string on half a surrogate pair', () => {
    expect(captureContent('a😀', 2)).toEqual({ content: 'a', contentTruncated: true });
  });

  it('omits binary data: invalid UTF-8, NUL bytes, or a binary content type', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const gzip = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00]);
    const latin1 = Buffer.from('caf\xe9', 'latin1');

    expect(captureContent(png, 0)).toEqual({ contentOmitted: 'binary' });
    expect(captureContent(gzip, 4096)).toEqual({ contentOmitted: 'binary' });
    expect(captureContent(latin1, 0)).toEqual({ contentOmitted: 'binary' });
    expect(captureContent(Buffer.from([0x61, 0x00, 0x62]), 0)).toEqual({
      contentOmitted: 'binary',
    });
    expect(captureContent(Buffer.from('looks like text'), 0, 'application/pdf')).toEqual({
      contentOmitted: 'binary',
    });
  });

  it('omits streams, blobs and iterables without reading them', () => {
    const stream = { pipe: jest.fn(), read: jest.fn() };
    expect(captureContent(stream, 0)).toEqual({ contentOmitted: 'stream' });
    expect(stream.read).not.toHaveBeenCalled();
    expect(captureContent(new Blob(['abc']), 0)).toEqual({ contentOmitted: 'stream' });
    expect(captureContent(() => undefined, 0)).toEqual({ contentOmitted: 'stream' });
  });

  it('returns nothing when there is no body', () => {
    expect(captureContent(undefined, 0)).toBeUndefined();
    expect(captureContent(null, 0)).toBeUndefined();
  });
});

describe('errorMessage', () => {
  it('reads the message of an Error and stringifies anything else', () => {
    expect(errorMessage(new Error('boom'))).toBe('boom');
    expect(errorMessage('plain')).toBe('plain');
  });
});
