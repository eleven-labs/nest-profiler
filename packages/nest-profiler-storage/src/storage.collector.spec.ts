import { StorageCollector } from './storage.collector.js';
import { STORAGE_OPERATIONS_KEY } from './storage-operation.interface.js';
import type { StorageOperationEntry } from './storage-operation.interface.js';
import { makeProfile } from './storage.spec-helpers.js';

function makeEntry(overrides: Partial<StorageOperationEntry> = {}): StorageOperationEntry {
  return {
    provider: 'gcs',
    operation: 'write',
    bucket: 'sitemaps',
    key: 'fr/index.xml',
    startedAt: 1_000,
    duration: 12,
    ...overrides,
  };
}

describe('StorageCollector', () => {
  it('moves the recorded calls to its own key and fingerprints them by object', () => {
    const collector = new StorageCollector();
    const profile = makeProfile();
    profile.collectors[STORAGE_OPERATIONS_KEY] = [
      makeEntry(),
      makeEntry({ operation: 'list', key: undefined }),
      makeEntry({ bucket: undefined, key: 'local.xml' }),
    ];

    const collected = collector.collect(profile);

    expect(collected.map((entry) => entry.fingerprint)).toEqual([
      'gcs write sitemaps/fr/index.xml',
      'gcs list sitemaps',
      'gcs write local.xml',
    ]);
    expect(profile.collectors[STORAGE_OPERATIONS_KEY]).toBeUndefined();
  });

  it('counts the calls in its badge, before and after collection', () => {
    const collector = new StorageCollector();
    const profile = makeProfile();
    expect(collector.getBadgeValue(profile)).toBeNull();

    profile.collectors[STORAGE_OPERATIONS_KEY] = [makeEntry(), makeEntry()];
    expect(collector.getBadgeValue(profile)).toBe('2');

    profile.collectors.storage = collector.collect(profile);
    expect(collector.getBadgeValue(profile)).toBe('2');
  });

  it('colours its badge with the worst tag severity', () => {
    const collector = new StorageCollector();
    const profile = makeProfile();
    profile.collectors.storage = [
      makeEntry({ tags: [{ id: 'slow', label: 'Slow', severity: 'warning' }] }),
      makeEntry({ tags: [{ id: 'error', label: 'Error', severity: 'danger' }] }),
    ];

    expect(collector.getBadgeSeverity(profile)).toBe('danger');
  });

  it('exposes the collected calls to the rule engine', () => {
    const collector = new StorageCollector();
    const profile = makeProfile();
    expect(collector.getTaggableEntries(profile)).toBeUndefined();
    profile.collectors.storage = [makeEntry()];
    expect(collector.getTaggableEntries(profile)).toHaveLength(1);
  });

  it('draws each call on the trace, flagging failures', () => {
    const collector = new StorageCollector();
    const profile = makeProfile();
    profile.collectors.storage = [
      makeEntry({ method: 'File.save', size: 9, parentSpanId: 'span-1' }),
      makeEntry({ operation: 'list', key: undefined, count: 3, error: 'denied' }),
    ];

    const spans = collector.getTraceSpans(profile);

    expect(spans).toEqual([
      expect.objectContaining({
        kind: 'storage',
        label: 'write sitemaps/fr/index.xml',
        parentId: 'span-1',
        meta: { provider: 'gcs', method: 'File.save', bytes: 9 },
      }),
      expect.objectContaining({
        label: 'list sitemaps',
        status: 'error',
        meta: { provider: 'gcs', count: 3 },
      }),
    ]);
  });

  it('feeds the rule engine storage-sized defaults', () => {
    const config = new StorageCollector().getTagConfig();
    expect(config).toMatchObject({ slowThreshold: 300, nPlusOneThreshold: 2, chattyThreshold: 20 });
    expect(config.isErrorEntry?.({ duration: 1, error: 'boom' })).toBe(true);
    expect(config.isErrorEntry?.({ duration: 1 })).toBe(false);
  });

  it('feeds the rule engine the configured thresholds and severities', () => {
    const config = new StorageCollector({
      slowThreshold: 50,
      nPlusOneThreshold: 4,
      chattyThreshold: 100,
      slowSeverity: 'info',
      error: { classify: () => false },
    }).getTagConfig();

    expect(config).toMatchObject({
      slowThreshold: 50,
      nPlusOneThreshold: 4,
      chattyThreshold: 100,
      slowSeverity: 'info',
    });
    expect(config.isErrorEntry?.({ duration: 1, error: 'boom' })).toBe(false);
  });

  it('renders its panel from its own template', () => {
    expect(new StorageCollector().getTemplatePath()).toMatch(/templates[/\\]storage-panel\.ejs$/);
  });
});
