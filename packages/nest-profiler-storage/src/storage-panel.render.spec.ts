import * as path from 'node:path';
import { ClientAssetRegistry, TemplateRendererService } from '@eleven-labs/nest-profiler';
import type { StorageOperationEntry } from './storage-operation.interface.js';

const PANEL = path.join(__dirname, 'templates', 'storage-panel.ejs');

/** Renders the panel through the core layout, as the profiler does for any panel template. */
function render(data: StorageOperationEntry[]): Promise<string> {
  const service = new TemplateRendererService(new ClientAssetRegistry());
  return service.render('list', {
    title: 'Profiles',
    profilerPath: '/_profiler',
    clientScripts: ['profiler.js'],
    profiles: [],
    sectionViews: [{ key: 'http', label: 'HTTP', count: 0 }],
    globalViewGroups: [
      { label: 'Storage', views: [{ key: 'storage', label: 'Storage', count: 1 }] },
    ],
    activeView: 'storage',
    activeGlobalPanel: { name: 'storage', label: 'Storage', templatePath: PANEL, data },
    filters: {},
  });
}

function makeEntry(overrides: Partial<StorageOperationEntry> = {}): StorageOperationEntry {
  return {
    provider: 'gcs',
    operation: 'write',
    bucket: 'sitemaps',
    key: 'fr/index.xml',
    startedAt: Date.now(),
    duration: 7,
    ...overrides,
  };
}

describe('storage-panel template', () => {
  it('renders the empty state when no storage call was made', async () => {
    const html = await render([]);
    expect(html).toContain('No storage call during this request.');
  });

  it('renders a write with its properties, metadata and content', async () => {
    const html = await render([
      makeEntry({
        method: 'File.save',
        size: 2048,
        contentType: 'application/xml',
        metadata: { cacheControl: 'public, max-age=60' },
        content: '<urlset></urlset>',
        contentTruncated: true,
      }),
    ]);

    expect(html).toContain('1</strong> storage call<');
    expect(html).toContain('2.0 KB</strong> written');
    expect(html).toContain('badge-put');
    expect(html).toContain('WRITE');
    expect(html).toContain('sitemaps/fr/index.xml');
    expect(html).toContain('File.save');
    expect(html).toContain('application/xml');
    expect(html).toContain('max-age=60');
    expect(html).toContain('&lt;urlset&gt;');
    expect(html).toContain('first 17 characters of 2.0 KB');
    expect(html).toContain('language-xml');
    expect(html).toContain('max-height: 60vh');
  });

  it('tells highlight.js the language of the content instead of letting it guess', async () => {
    const html = await render([
      makeEntry({ contentType: 'application/json', content: '{"a":1}' }),
      makeEntry({ contentType: undefined, content: ' [1, 2]' }),
      makeEntry({ contentType: undefined, content: '<html></html>' }),
      makeEntry({ contentType: 'text/csv', content: 'a;b' }),
    ]);

    expect(html.match(/class="language-json"/g)).toHaveLength(2);
    expect(html).toContain('class="language-xml"');
    expect(html).toContain('class="language-plaintext"');
  });

  it('does not highlight a content too large to colour', async () => {
    const html = await render([
      makeEntry({ contentType: 'text/xml', content: 'x'.repeat(100_001) }),
    ]);
    expect(html).toContain('class="nohighlight"');
  });

  it('says why a binary or streamed content is not shown', async () => {
    const html = await render([
      makeEntry({
        operation: 'read',
        contentOmitted: 'binary',
        contentType: 'image/png',
        size: 2048,
      }),
      makeEntry({ operation: 'read', contentOmitted: 'stream' }),
    ]);

    expect(html).toContain('Binary content — not shown. (image/png, 2.0 KB)');
    expect(html).toContain('Streamed content — read by the client, never by the profiler.');
  });

  it('summarises reads, buckets, listings, existence checks, copies and errors', async () => {
    const html = await render([
      makeEntry({ operation: 'read', size: 512 }),
      makeEntry({ operation: 'list', key: undefined, bucket: 'archive', count: 3 }),
      makeEntry({ operation: 'exists', found: false }),
      makeEntry({ operation: 'copy', destination: 'archive/fr/index.xml' }),
      makeEntry({ operation: 'uploadPart', provider: 's3', error: 'AccessDenied' }),
    ]);

    expect(html).toContain('512 B</strong> read');
    expect(html).toContain('2</strong> buckets');
    expect(html).toContain('objects listed');
    expect(html).toContain('badge-head');
    expect(html).toContain('archive/fr/index.xml');
    expect(html).toContain('badge-options');
    expect(html).toContain('Error: AccessDenied');
    expect(html).toContain('1</strong> error<');
  });

  it('surfaces the slow and N+1 tags', async () => {
    const tags = [
      { id: 'slow', label: 'Slow', severity: 'warning' as const },
      { id: 'n-plus-one', label: 'N+1', severity: 'danger' as const },
    ];
    const html = await render([
      makeEntry({ fingerprint: 'gcs write sitemaps/fr/index.xml', tags }),
      makeEntry({ fingerprint: 'gcs write sitemaps/fr/index.xml', tags }),
    ]);

    expect(html).toContain('2</strong> slow');
    expect(html).toContain('1</strong> N+1');
  });
});
