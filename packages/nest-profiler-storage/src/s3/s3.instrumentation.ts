import { Injectable } from '@nestjs/common';
import { S3Client } from '@aws-sdk/client-s3';
import type { StorageInstrumentation } from '../storage-instrumentation.interface.js';
import type { StorageProfilerRecorder } from '../storage-profiler-recorder.service.js';
import type { StorageCallInput, StorageCallResult } from '../storage-operation.interface.js';
import { contentSize } from '../storage-content.util.js';

const PROVIDER = 's3';
const PATCHED = Symbol.for('nest-profiler.storage.s3.patched');

/** The recorder the patched `send` reports to — swapped when another application installs. */
export interface S3PatchState {
  recorder?: StorageProfilerRecorder;
}

/** The fields of a command the patch reads — satisfied by every `@aws-sdk/client-s3` command. */
export interface S3Command {
  readonly input?: object;
}

type Fields = Record<string, unknown>;
type Callback = (error: unknown, output?: unknown) => void;
type SendFn = ((this: unknown, command: S3Command, ...rest: unknown[]) => unknown) & {
  [PATCHED]?: true;
};

/** The narrow surface the patch needs — satisfied by `S3Client.prototype`. */
export interface S3SendTarget {
  send: SendFn;
}

/** Request fields describing the object written, worth showing next to it. */
const WRITE_METADATA = [
  'CacheControl',
  'ContentEncoding',
  'ContentDisposition',
  'ContentLanguage',
  'StorageClass',
  'ACL',
  'Metadata',
];

/** Response fields describing the object read. */
const READ_METADATA = [
  'CacheControl',
  'ContentEncoding',
  'ContentDisposition',
  'ETag',
  'LastModified',
  'StorageClass',
  'VersionId',
  'Metadata',
];

function pick(source: Fields, keys: string[]): Fields | undefined {
  const picked: Fields = {};
  for (const key of keys) {
    if (source[key] !== undefined) picked[key] = source[key];
  }
  return Object.keys(picked).length > 0 ? picked : undefined;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** `bucket/key[?versionId=…]`, URL-encoded and with an optional leading slash, split in two. */
function parseCopySource(source: unknown): { bucket?: string; key?: string } {
  if (typeof source !== 'string') return {};
  const path = decodeURIComponent(source.split('?')[0] ?? '').replace(/^\//, '');
  const slash = path.indexOf('/');
  if (slash === -1) return { bucket: path };
  return { bucket: path.slice(0, slash), key: path.slice(slash + 1) };
}

/** `GetObjectCommand` → `getObject`: the verb of a command outside the normalised vocabulary. */
function verbOf(commandName: string): string {
  const bare = commandName.replace(/Command$/, '');
  return bare ? bare.charAt(0).toLowerCase() + bare.slice(1) : 'command';
}

function objectResult(output: Fields): StorageCallResult {
  const size = num(output.ContentLength);
  const contentType = str(output.ContentType);
  const metadata = pick(output, READ_METADATA);
  return {
    ...(size !== undefined && { size }),
    ...(contentType !== undefined && { contentType }),
    ...(metadata && { metadata }),
  };
}

/**
 * A read also hands over its body, a stream the application has yet to read: the recorder only
 * notes it is one — reading it here would consume it.
 */
function readResult(output: Fields): StorageCallResult {
  return { ...objectResult(output), ...(output.Body != null && { content: output.Body }) };
}

/** What the patch knows of a command: the call to record and how to read its output. */
interface DescribedCommand {
  call: StorageCallInput;
  result?: (output: Fields) => StorageCallResult | undefined;
}

/**
 * Maps a command onto a storage call. Named by its class, as the SDK's own middleware logs it;
 * commands outside the object vocabulary (multipart parts, bucket administration) keep their own
 * verb.
 *
 * Exported for unit testing; not part of the package's public API.
 */
export function describeS3Command(command: S3Command): DescribedCommand {
  const method = command.constructor?.name ?? 'Command';
  const input = (command.input ?? {}) as Fields;
  const base = {
    provider: PROVIDER,
    method,
    bucket: str(input.Bucket),
    key: str(input.Key),
  };

  switch (method) {
    case 'PutObjectCommand':
    case 'UploadPartCommand': {
      const size = contentSize(input.Body) ?? num(input.ContentLength);
      const contentType = str(input.ContentType);
      const metadata = pick(input, WRITE_METADATA);
      return {
        call: {
          ...base,
          operation: method === 'PutObjectCommand' ? 'write' : verbOf(method),
          content: input.Body,
          ...(size !== undefined && { size }),
          ...(contentType !== undefined && { contentType }),
          ...(metadata && { metadata }),
        },
      };
    }
    case 'GetObjectCommand':
      return { call: { ...base, operation: 'read' }, result: readResult };
    case 'HeadObjectCommand':
      return { call: { ...base, operation: 'metadata' }, result: objectResult };
    case 'DeleteObjectCommand':
      return { call: { ...base, operation: 'delete' } };
    case 'DeleteObjectsCommand': {
      const objects = (input.Delete as { Objects?: unknown[] } | undefined)?.Objects;
      return {
        call: {
          ...base,
          operation: 'delete',
          ...(Array.isArray(objects) && { count: objects.length }),
        },
      };
    }
    case 'ListObjectsCommand':
    case 'ListObjectsV2Command':
      return {
        call: { ...base, operation: 'list', key: str(input.Prefix) },
        result: (output) => {
          const contents = output.Contents;
          const count = num(output.KeyCount) ?? (Array.isArray(contents) ? contents.length : 0);
          return { count };
        },
      };
    case 'CopyObjectCommand': {
      const source = parseCopySource(input.CopySource);
      return {
        call: {
          ...base,
          operation: 'copy',
          bucket: source.bucket,
          key: source.key,
          destination: [base.bucket, base.key].filter(Boolean).join('/'),
        },
      };
    }
    default:
      return { call: { ...base, operation: verbOf(method) } };
  }
}

/**
 * Wraps `send` on the given target so every command sent while a profile is active is recorded
 * through `state.recorder`. Idempotent: patching an already-patched target is a no-op.
 *
 * Both calling conventions of the client are covered — the promise one and the callback one.
 * Recording never changes what `send` does: the original output is returned and the original
 * error re-thrown.
 *
 * Exported for unit testing; not part of the package's public API.
 */
export function patchS3Send(target: S3SendTarget, state: S3PatchState): void {
  const original = target.send;
  if (typeof original !== 'function' || original[PATCHED]) return;

  const patched: SendFn = function instrumentedSend(
    this: unknown,
    command: S3Command,
    ...rest: unknown[]
  ): unknown {
    const recorder = state.recorder;
    if (!recorder?.isRecording()) return original.call(this, command, ...rest);

    let described: DescribedCommand;
    try {
      described = describeS3Command(command);
    } catch {
      return original.call(this, command, ...rest);
    }
    const describe = described.result
      ? (output: unknown) =>
          typeof output === 'object' && output !== null
            ? described.result?.(output as Fields)
            : undefined
      : undefined;

    const callback = [...rest].reverse().find((arg) => typeof arg === 'function') as
      Callback | undefined;
    if (!callback) {
      return recorder.track(
        described.call,
        () => original.call(this, command, ...rest) as Promise<unknown>,
        describe,
      );
    }

    // Callback style: send in promise mode so the recorder sees when the command settled.
    const options = typeof rest[0] === 'object' ? rest[0] : undefined;
    const promiseArgs = options === undefined ? [] : [options];
    recorder
      .track(
        described.call,
        () => original.call(this, command, ...promiseArgs) as Promise<unknown>,
        describe,
      )
      .then(
        (output) => callback(null, output),
        (error: unknown) => callback(error),
      );
    return undefined;
  };

  patched[PATCHED] = true;
  target.send = patched;
}

/** Shared by every application in the process: the prototype is. */
const s3State: S3PatchState = {};

/**
 * Records the commands sent through `@aws-sdk/client-s3`: object reads, writes, deletes, listings,
 * copies and metadata lookups, plus any other command under its own verb — with a promise or a
 * callback.
 *
 * `S3Client.prototype.send` is the hook point: every command of every client goes through it,
 * including those `@aws-sdk/lib-storage` sends for a multipart upload. Compatible S3 APIs reached
 * through the same client (MinIO, Cloudflare R2, Scaleway…) are recorded as `s3`.
 */
@Injectable()
export class S3Instrumentation implements StorageInstrumentation {
  install(recorder: StorageProfilerRecorder): void {
    s3State.recorder = recorder;
    patchS3Send(S3Client.prototype as unknown as S3SendTarget, s3State);
  }
}
