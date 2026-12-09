import type { PerformanceRule } from './performance-rule.interface.js';
import { resolveEntryErrorClassifier } from './profiler-error.js';
import { BUILTIN_TAG_IDS } from './profiler-tag.interface.js';
import type { TaggableEntry } from './taggable-collector.interface.js';
import { unhandledExceptions } from './profiler-error.js';

/** Applied to collectors that expose no `isErrorEntry`: an entry error, or a status ≥ 500. */
const defaultEntryIsError = resolveEntryErrorClassifier();

/** Fallback `chattyThreshold` when a collector exposes none, per domain. */
const DEFAULT_CHATTY_THRESHOLD: Record<string, number> = {
  query: 20,
  http: 10,
  rabbitmq: 10,
  pubsub: 10,
  storage: 20,
};
const DEFAULT_CHATTY_FALLBACK = 20;

/**
 * What a repeated call is called in a given rule domain, used in the N+1 detail. Domains
 * absent from the map fall back to {@link DEFAULT_NPLUSONE_SUBJECT} — the wording that fits
 * every query collector (SQL, Mongo, …).
 */
const NPLUSONE_SUBJECT: Record<string, string> = {
  http: 'request',
  rabbitmq: 'message',
  pubsub: 'message',
  storage: 'operation',
};
const DEFAULT_NPLUSONE_SUBJECT = 'query';

/** Structural view of an HTTP entry — the fields the error/payload rules read. */
interface HttpLikeEntry extends TaggableEntry {
  statusCode?: number;
  requestHeaders?: Record<string, string>;
  responseHeaders?: Record<string, string>;
  requestBody?: unknown;
  responseBody?: unknown;
}

/** Flags any call at or above the collector's `slowThreshold`. */
export const slowRule: PerformanceRule = {
  id: BUILTIN_TAG_IDS.slow,
  evaluate(ctx) {
    for (const { entries, config } of ctx.collectors) {
      for (const entry of entries) {
        if (entry.duration >= config.slowThreshold) {
          ctx.tagEntry(entry, {
            id: BUILTIN_TAG_IDS.slow,
            label: 'Slow',
            severity: config.slowSeverity ?? 'warning',
            detail: `${entry.duration}ms ≥ ${config.slowThreshold}ms threshold`,
          });
        }
      }
    }
  },
};

/**
 * Groups a collector's entries by `fingerprint` and flags every group repeated at
 * least `nPlusOneThreshold` times — the N+1 anti-pattern, whether it is repeated
 * SQL/Mongo queries or repeated outgoing HTTP calls. The pill reads `N+1 ×5`.
 */
export const nPlusOneRule: PerformanceRule = {
  id: BUILTIN_TAG_IDS.nPlusOne,
  evaluate(ctx) {
    for (const { entries, config, domain } of ctx.collectors) {
      const threshold = Math.max(2, config.nPlusOneThreshold);
      const groups = new Map<string, TaggableEntry[]>();
      for (const entry of entries) {
        if (!entry.fingerprint) continue;
        const group = groups.get(entry.fingerprint) ?? [];
        group.push(entry);
        groups.set(entry.fingerprint, group);
      }
      // Repeated identical calls are the N+1 anti-pattern in every domain — same label
      // for SQL/Mongo queries, outgoing HTTP calls ("N+1 API calls") and published messages.
      const subject = NPLUSONE_SUBJECT[domain] ?? DEFAULT_NPLUSONE_SUBJECT;
      const severity = config.nPlusOneSeverity ?? 'danger';
      for (const group of groups.values()) {
        if (group.length < threshold) continue;
        const label = `N+1 ×${group.length}`;
        const detail = `Same ${subject} executed ${group.length} times`;
        for (const entry of group) {
          ctx.tagEntry(entry, {
            id: BUILTIN_TAG_IDS.nPlusOne,
            label,
            severity,
            count: group.length,
            detail,
          });
        }
        ctx.tagProfile({
          id: BUILTIN_TAG_IDS.nPlusOne,
          label: 'N+1',
          severity,
          count: group.length,
        });
      }
    }
  },
};

/**
 * Flags failures, at both levels — the entries a collector captured (an outgoing call that
 * threw or answered 5xx, a query that errored) and the profile itself.
 *
 * Unlike every other rule here, "failure" has no protocol-agnostic definition: HTTP reasons in
 * status codes, GraphQL in `extensions.code`, a command in whether it threw. So this rule owns no
 * criteria of its own — each collector supplies {@link TagConfig.isErrorEntry} and each
 * entrypoint kind supplies {@link PerformanceRuleContext.isProfileError}, both resolved from
 * that package's `error` option. The rule only applies the verdict.
 */
export const errorRule: PerformanceRule = {
  id: BUILTIN_TAG_IDS.error,
  evaluate(ctx) {
    for (const { entries, config } of ctx.collectors) {
      const isError = config.isErrorEntry ?? defaultEntryIsError;
      for (const entry of entries) {
        if (!isError(entry)) continue;
        const statusCode = (entry as HttpLikeEntry).statusCode;
        ctx.tagEntry(entry, {
          id: BUILTIN_TAG_IDS.error,
          label: 'Error',
          severity: config.errorSeverity ?? 'danger',
          detail: entry.error ?? (statusCode !== undefined ? `HTTP ${statusCode}` : 'Failed'),
        });
      }
    }
    if (ctx.isProfileError()) {
      const unhandled = unhandledExceptions(ctx.profile).length;
      ctx.tagProfile({
        id: BUILTIN_TAG_IDS.error,
        label: 'Error',
        severity: ctx.profileErrorSeverity,
        // A kind can fail without an exception (a bare 500), so an absent count means
        // "failed", not "zero failures" — `upsertTag` keeps the highest count seen.
        // Handled exceptions are excluded: they are part of the story of the request, not part
        // of the reason it failed.
        ...(unhandled > 0 ? { count: unhandled } : {}),
      });
    }
  },
};

/** Flags a profile whose call count for a domain reaches its `chattyThreshold`. */
export const chattyRule: PerformanceRule = {
  id: BUILTIN_TAG_IDS.chatty,
  evaluate(ctx) {
    for (const { entries, config, domain } of ctx.collectors) {
      const threshold =
        config.chattyThreshold ?? DEFAULT_CHATTY_THRESHOLD[domain] ?? DEFAULT_CHATTY_FALLBACK;
      if (entries.length >= threshold) {
        ctx.tagProfile({
          id: BUILTIN_TAG_IDS.chatty,
          label: 'Chatty',
          severity: config.chattySeverity ?? 'warning',
          count: entries.length,
          detail: `${entries.length} ${domain} calls in one request`,
        });
      }
    }
  },
};

/** Byte size of an HTTP call — its `content-length` header, else its serialized body. */
function httpPayloadSize(entry: HttpLikeEntry): number {
  const fromHeader = (headers: Record<string, string> | undefined): number => {
    if (!headers) return 0;
    const key = Object.keys(headers).find((h) => h.toLowerCase() === 'content-length');
    const parsed = key ? Number.parseInt(headers[key] ?? '', 10) : NaN;
    return Number.isFinite(parsed) ? parsed : 0;
  };
  // Plain stringify for a true size measurement — unlike safeStringify, it must not
  // truncate. A non-serializable body throws and falls back to the content-length header.
  // A body truncated at capture keeps its original size in `_bytes` (see `normalizeBody`).
  const fromBody = (body: unknown): number => {
    if (body == null) return 0;
    const truncated = body as { _truncated?: unknown; _bytes?: unknown };
    if (truncated._truncated === true && typeof truncated._bytes === 'number') {
      return truncated._bytes;
    }
    try {
      return JSON.stringify(body).length;
    } catch {
      return 0;
    }
  };
  return Math.max(
    fromHeader(entry.responseHeaders),
    fromHeader(entry.requestHeaders),
    fromBody(entry.responseBody),
    fromBody(entry.requestBody),
  );
}

function formatBytes(bytes: number): string {
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(1)}MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${bytes}B`;
}

/** Flags an HTTP call whose request/response payload reaches `largePayloadThreshold`. */
export const largePayloadRule: PerformanceRule = {
  id: BUILTIN_TAG_IDS.largePayload,
  evaluate(ctx) {
    for (const { entries, config, domain } of ctx.collectors) {
      if (domain !== 'http') continue;
      const threshold = config.largePayloadThreshold;
      if (threshold == null || threshold <= 0) continue;
      for (const entry of entries) {
        const size = httpPayloadSize(entry);
        if (size >= threshold) {
          ctx.tagEntry(entry, {
            id: BUILTIN_TAG_IDS.largePayload,
            label: 'Large payload',
            severity: config.largePayloadSeverity ?? 'warning',
            count: size,
            detail: `${formatBytes(size)} payload ≥ ${formatBytes(threshold)}`,
          });
        }
      }
    }
  },
};

/** Structural view of a query entry — the fields the zero-row rule reads. */
interface QueryLikeEntry extends TaggableEntry {
  type?: string;
  rowCount?: number;
  operation?: string;
  count?: number;
}

/**
 * Flags a write that changed nothing — a silent failure. Covers SQL `UPDATE`/`DELETE`
 * with `rowCount === 0` and the Mongoose equivalent (`delete*`/`update*` with `count === 0`).
 * A `SELECT`/`find` returning no rows is legitimate and never flagged; entries whose row
 * count could not be captured (`undefined`) are skipped, so there are no false positives.
 */
export const zeroRowRule: PerformanceRule = {
  id: BUILTIN_TAG_IDS.zeroRows,
  evaluate(ctx) {
    for (const { entries, config, domain } of ctx.collectors) {
      if (domain !== 'query') continue;
      const severity = config.zeroRowsSeverity ?? 'warning';
      for (const entry of entries) {
        const q = entry as QueryLikeEntry;
        const isSqlWrite = (q.type === 'UPDATE' || q.type === 'DELETE') && q.rowCount === 0;
        const isMongoWrite =
          typeof q.operation === 'string' && /^(delete|update)/i.test(q.operation) && q.count === 0;
        if (!isSqlWrite && !isMongoWrite) continue;
        ctx.tagEntry(entry, {
          id: BUILTIN_TAG_IDS.zeroRows,
          label: 'No rows',
          severity,
          detail: 'Write affected 0 rows — possible silent failure',
        });
        ctx.tagProfile({
          id: BUILTIN_TAG_IDS.zeroRows,
          label: 'No rows',
          severity,
        });
      }
    }
  },
};

/**
 * The performance rules the core evaluates by default, in order. Consumers extend
 * this set via {@link ProfilerCoreService.registerPerformanceRule} or the
 * `performance.rules` module option.
 */
export const BUILTIN_PERFORMANCE_RULES: PerformanceRule[] = [
  slowRule,
  nPlusOneRule,
  errorRule,
  chattyRule,
  largePayloadRule,
  zeroRowRule,
];
