import type { ClsService } from 'nestjs-cls';
import type { ModuleRef as _MR } from '@nestjs/core';
import type { Profile } from '@eleven-labs/nest-profiler';
import { HttpProfilerRecorder } from './http-profiler-recorder.service.js';
import { HTTP_CLIENT_REQUESTS_KEY } from './http-request.interface.js';
import type { HttpRequestEntry } from './http-request.interface.js';
import { DEFAULT_MASK_HEADERS } from './http-redaction.util.js';

function makeProfile(): Profile {
  return {
    token: 'test',
    traceId: 'trace-test',
    createdAt: Date.now(),
    entrypoint: { type: 'http', data: { method: 'GET', url: '/', headers: {}, query: {} } },
    performance: { startTime: Date.now(), heapUsed: 0 },
    logs: [],
    exceptions: [],
    collectors: {},
  };
}

const entry: HttpRequestEntry = {
  method: 'GET',
  url: 'https://api.example.com/data',
  statusCode: 200,
  duration: 12,
  startedAt: Date.now(),
};

function recorderModuleRef(cls: unknown): _MR {
  return { get: () => cls } as unknown as _MR;
}

describe('HttpProfilerRecorder', () => {
  it('records an entry into the active profile', () => {
    const profile = makeProfile();
    const cls = { get: jest.fn(() => profile) } as unknown as ClsService;
    const recorder = new HttpProfilerRecorder(recorderModuleRef(cls), {});
    recorder.record(entry);
    expect(profile.collectors[HTTP_CLIENT_REQUESTS_KEY]).toEqual([entry]);
  });

  it('merges configured maskHeaders with the built-in defaults', () => {
    const cls = { get: jest.fn() } as unknown as ClsService;
    const recorder = new HttpProfilerRecorder(recorderModuleRef(cls), {
      maskHeaders: ['x-secret'],
    });
    expect(recorder.maskHeaders).toEqual([...DEFAULT_MASK_HEADERS, 'x-secret']);
  });

  it('exposes the configured capture options', () => {
    const cls = { get: jest.fn() } as unknown as ClsService;
    const recorder = new HttpProfilerRecorder(recorderModuleRef(cls), {
      captureResponseBody: true,
    });
    expect(recorder.options.captureResponseBody).toBe(true);
  });

  describe('capture', () => {
    function recordedEntry(profile: Profile): HttpRequestEntry {
      const list = (profile.collectors[HTTP_CLIENT_REQUESTS_KEY] ?? []) as HttpRequestEntry[];
      const first = list[0];
      if (first === undefined) throw new Error('expected a recorded entry');
      return first;
    }

    it('extracts and masks request/response headers and includes bodies per options', () => {
      const profile = makeProfile();
      const cls = { get: jest.fn(() => profile) } as unknown as ClsService;
      const recorder = new HttpProfilerRecorder(recorderModuleRef(cls), {
        captureRequestBody: true,
        captureResponseBody: true,
      });

      recorder.capture({
        method: 'post',
        url: 'https://api.example.com/users',
        startedAt: 1,
        duration: 5,
        statusCode: 201,
        requestHeaders: { authorization: 'Bearer s', 'x-custom': '1' },
        requestBody: { name: 'alice' },
        responseHeaders: { 'content-type': 'application/json' },
        responseBody: { id: 1 },
      });

      const e = recordedEntry(profile);
      expect(e.method).toBe('POST');
      expect(e.requestHeaders).toEqual({ authorization: '[REDACTED]', 'x-custom': '1' });
      expect(e.requestBody).toEqual({ name: 'alice' });
      expect(e.responseHeaders).toEqual({ 'content-type': 'application/json' });
      expect(e.responseBody).toEqual({ id: 1 });
    });

    it('caps the captured bodies at maxBodySize', () => {
      const profile = makeProfile();
      const cls = { get: jest.fn(() => profile) } as unknown as ClsService;
      const recorder = new HttpProfilerRecorder(recorderModuleRef(cls), {
        captureRequestBody: true,
        captureResponseBody: true,
        maxBodySize: 100,
      });

      recorder.capture({
        method: 'POST',
        url: 'https://api.example.com/export',
        startedAt: 1,
        duration: 5,
        requestBody: { name: 'alice' },
        responseHeaders: { 'content-length': '36000000' },
        responseBody: { items: [{ id: 1 }] },
      });

      const e = recordedEntry(profile);
      expect(e.requestBody).toEqual({ name: 'alice' });
      expect(e.responseBody).toMatchObject({ _truncated: true, _bytes: 36_000_000 });
    });

    it('honours disabled capture flags and the GET/HEAD request-body guard', () => {
      const profile = makeProfile();
      const cls = { get: jest.fn(() => profile) } as unknown as ClsService;
      const recorder = new HttpProfilerRecorder(recorderModuleRef(cls), {
        captureResponseHeaders: false,
        // captureResponseBody defaults to false
      });

      recorder.capture({
        method: 'GET',
        url: 'https://api.example.com/data',
        startedAt: 1,
        duration: 3,
        statusCode: 200,
        requestBody: { ignored: true },
        responseHeaders: { 'content-type': 'application/json' },
        responseBody: { big: 'payload' },
      });

      const e = recordedEntry(profile);
      expect(e.requestBody).toBeUndefined();
      expect(e.responseHeaders).toBeUndefined();
      expect(e.responseBody).toBeUndefined();
    });

    it('records the phase breakdown an instrumentation measured', () => {
      const profile = makeProfile();
      const cls = { get: jest.fn(() => profile) } as unknown as ClsService;
      const recorder = new HttpProfilerRecorder(recorderModuleRef(cls), {});

      recorder.capture({
        method: 'GET',
        url: 'https://api.example.com/data',
        startedAt: 1,
        duration: 40,
        statusCode: 200,
        phases: { dns: 2, firstByte: 30 },
      });

      expect(recordedEntry(profile).phases).toEqual({ dns: 2, firstByte: 30 });
    });

    it('copies the breakdown, so a provider still refining it cannot rewrite history', () => {
      const profile = makeProfile();
      const cls = { get: jest.fn(() => profile) } as unknown as ClsService;
      const recorder = new HttpProfilerRecorder(recorderModuleRef(cls), {});
      const live = { firstByte: 30 };

      recorder.capture({
        method: 'GET',
        url: 'https://api.example.com/data',
        startedAt: 1,
        duration: 40,
        phases: live,
      });
      // undici keeps publishing after `fetch()` resolved: the entry must not follow along.
      live.firstByte = 999;

      expect(recordedEntry(profile).phases).toEqual({ firstByte: 30 });
    });

    it('leaves phases off an entry when nothing measurable was reported', () => {
      const profile = makeProfile();
      const cls = { get: jest.fn(() => profile) } as unknown as ClsService;
      const recorder = new HttpProfilerRecorder(recorderModuleRef(cls), {});

      recorder.capture({
        method: 'GET',
        url: 'https://api.example.com/data',
        startedAt: 1,
        duration: 40,
        phases: { dns: 0 },
      });

      expect(recordedEntry(profile).phases).toBeUndefined();
    });

    it('does not capture the request body by default (captureRequestBody defaults to false)', () => {
      const profile = makeProfile();
      const cls = { get: jest.fn(() => profile) } as unknown as ClsService;
      const recorder = new HttpProfilerRecorder(recorderModuleRef(cls), {});

      recorder.capture({
        method: 'POST',
        url: 'https://api.example.com/users',
        startedAt: 1,
        duration: 2,
        statusCode: 201,
        requestBody: { name: 'alice' },
      });

      expect(recordedEntry(profile).requestBody).toBeUndefined();
    });

    it('redacts credentials in captured request/response bodies', () => {
      const profile = makeProfile();
      const cls = { get: jest.fn(() => profile) } as unknown as ClsService;
      const recorder = new HttpProfilerRecorder(recorderModuleRef(cls), {
        captureRequestBody: true,
        captureResponseBody: true,
      });

      recorder.capture({
        method: 'POST',
        url: 'https://api.example.com/login',
        startedAt: 1,
        duration: 2,
        statusCode: 200,
        requestBody: { username: 'bob', password: 'hunter2' },
        responseBody: { endpoint: 'postgres://user:pass@db/app' },
      });

      const e = recordedEntry(profile);
      expect((e.requestBody as Record<string, unknown>)['password']).toBe('[REDACTED]');
      // Non-sensitive key, but the value carries DSN credentials → userinfo masked.
      expect((e.responseBody as Record<string, unknown>)['endpoint']).toBe(
        'postgres://[REDACTED]@db/app',
      );
    });

    it('masks sensitive query-parameter values in the recorded url', () => {
      const profile = makeProfile();
      const cls = { get: jest.fn(() => profile) } as unknown as ClsService;
      const recorder = new HttpProfilerRecorder(recorderModuleRef(cls), {});

      recorder.capture({
        method: 'get',
        url: 'https://api.example.com/v1/export?api_key=sk_live_abcdef0123456789&since=2026-01-01',
        startedAt: Date.now(),
        duration: 12,
        statusCode: 200,
      });

      const url = recordedEntry(profile).url;
      // The name is kept so the trace still says a key was carried; the value is gone.
      expect(url).toContain('api_key=%5BREDACTED%5D');
      expect(url).toContain('since=2026-01-01');
      expect(url).not.toContain('sk_live_abcdef0123456789');
      // Host and path are untouched — they are what makes the panel readable.
      expect(url.startsWith('https://api.example.com/v1/export?')).toBe(true);
    });

    it('leaves a url with nothing to mask exactly as it was called', () => {
      const profile = makeProfile();
      const cls = { get: jest.fn(() => profile) } as unknown as ClsService;
      const recorder = new HttpProfilerRecorder(recorderModuleRef(cls), {});

      const url = 'https://api.example.com/v1/products?page=2&sort=name';
      recorder.capture({ method: 'GET', url, startedAt: Date.now(), duration: 1 });

      expect(recordedEntry(profile).url).toBe(url);
    });

    it('merges maskQueryParams on top of the built-in list', () => {
      const profile = makeProfile();
      const cls = { get: jest.fn(() => profile) } as unknown as ClsService;
      const recorder = new HttpProfilerRecorder(recorderModuleRef(cls), {
        maskQueryParams: ['subscription-key'],
      });

      recorder.capture({
        method: 'GET',
        url: 'https://api.example.com/v1/x?subscription-key=k-1&token=t-1&page=1',
        startedAt: Date.now(),
        duration: 1,
      });

      const url = recordedEntry(profile).url;
      expect(url).toContain('subscription-key=%5BREDACTED%5D');
      // Naming an extra parameter must not drop the built-in protections.
      expect(url).toContain('token=%5BREDACTED%5D');
      expect(url).toContain('page=1');
    });

    it('drops the built-in query list only when useDefaultMaskQueryParams is false', () => {
      const profile = makeProfile();
      const cls = { get: jest.fn(() => profile) } as unknown as ClsService;
      const recorder = new HttpProfilerRecorder(recorderModuleRef(cls), {
        maskQueryParams: ['subscription-key'],
        useDefaultMaskQueryParams: false,
      });

      recorder.capture({
        method: 'GET',
        url: 'https://api.example.com/v1/x?subscription-key=k-1&token=t-1',
        startedAt: Date.now(),
        duration: 1,
      });

      const url = recordedEntry(profile).url;
      expect(url).toContain('subscription-key=%5BREDACTED%5D');
      expect(url).toContain('token=t-1');
    });

    it('keeps the N+1 fingerprint stable, since it drops the query string anyway', () => {
      const profile = makeProfile();
      const cls = { get: jest.fn(() => profile) } as unknown as ClsService;
      const recorder = new HttpProfilerRecorder(recorderModuleRef(cls), {});

      const call = (token: string): void =>
        recorder.capture({
          method: 'GET',
          url: `https://api.example.com/v1/items?token=${token}`,
          startedAt: Date.now(),
          duration: 1,
        });
      call('a');
      call('b');

      const list = profile.collectors[HTTP_CLIENT_REQUESTS_KEY] as HttpRequestEntry[];
      expect(list).toHaveLength(2);
      // Both calls still group together for the N+1 rule (the collector computes the
      // fingerprint from method + host + path).
      expect(list[0]?.url).toBe(list[1]?.url);
    });

    it('captures fetch Headers via record from a custom client', () => {
      const profile = makeProfile();
      const cls = { get: jest.fn(() => profile) } as unknown as ClsService;
      const recorder = new HttpProfilerRecorder(recorderModuleRef(cls), {});

      const responseHeaders = new Headers({ 'content-type': 'text/plain', 'set-cookie': 'a=1' });
      recorder.capture({
        method: 'GET',
        url: 'https://api.example.com/ping',
        startedAt: 1,
        duration: 2,
        statusCode: 200,
        responseHeaders,
      });

      const e = recordedEntry(profile);
      expect(e.responseHeaders?.['content-type']).toBe('text/plain');
      expect(e.responseHeaders?.['set-cookie']).toBe('[REDACTED]');
    });
  });
});
