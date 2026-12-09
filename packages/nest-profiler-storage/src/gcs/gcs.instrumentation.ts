import { Injectable } from '@nestjs/common';
import { basename } from 'node:path';
import { Bucket, File } from '@google-cloud/storage';
import type { StorageInstrumentation } from '../storage-instrumentation.interface.js';
import type { StorageProfilerRecorder } from '../storage-profiler-recorder.service.js';
import type { StorageCallInput, StorageCallResult } from '../storage-operation.interface.js';

const PROVIDER = 'gcs';
const PATCHED = Symbol.for('nest-profiler.storage.gcs.patched');

/** The recorder the patched methods report to — swapped when another application installs. */
export interface GcsPatchState {
  recorder?: StorageProfilerRecorder;
}

/** The fields of a `File` the patch reads. */
interface GcsFile {
  name: string;
  bucket?: { name: string };
}

/** The fields of a `Bucket` the patch reads. */
interface GcsBucket {
  name: string;
}

type AnyFunction = ((...args: unknown[]) => unknown) & { [PATCHED]?: true };

/** How one client method maps onto a storage call. */
interface MethodSpec<Self> {
  /**
   * Index from which a trailing function is the callback. `File.save(fn)` takes a function as its
   * data, so a function in first position is not a callback there.
   */
  firstCallbackIndex: number;
  describe(self: Self, args: unknown[]): StorageCallInput;
  result?(response: unknown[], self: Self, args: unknown[]): StorageCallResult | undefined;
}

type Options = Record<string, unknown> | undefined;

/** The options object among the arguments, when the caller passed one. */
function optionsAt(args: unknown[], index: number): Options {
  const value = args[index];
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function fileCall(self: GcsFile, operation: string, method: string): StorageCallInput {
  return {
    provider: PROVIDER,
    operation,
    method: `File.${method}`,
    bucket: self.bucket?.name,
    key: self.name,
  };
}

/** Where a `copy` / `move` writes: a `File`, a `Bucket` (same name) or a name / `gs://` URL. */
function destinationOf(destination: unknown, self: GcsFile): string | undefined {
  if (typeof destination === 'string') {
    if (destination.startsWith('gs://')) return destination.slice('gs://'.length);
    return self.bucket ? `${self.bucket.name}/${destination}` : destination;
  }
  if (typeof destination === 'object' && destination !== null) {
    const target = destination as Partial<GcsFile>;
    if (target.bucket?.name && target.name) return `${target.bucket.name}/${target.name}`;
    if (target.name) return `${target.name}/${self.name}`;
  }
  return undefined;
}

/** The object metadata worth showing, out of the resource the API returns. */
function pickObjectMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const key of [
    'cacheControl',
    'contentEncoding',
    'contentDisposition',
    'storageClass',
    'generation',
    'updated',
    'metadata',
  ]) {
    if (metadata[key] !== undefined) picked[key] = metadata[key];
  }
  return picked;
}

function objectResult(response: unknown[]): StorageCallResult | undefined {
  const metadata = response[0];
  if (typeof metadata !== 'object' || metadata === null) return undefined;
  const resource = metadata as Record<string, unknown>;
  const size = Number(resource.size);
  return {
    ...(Number.isFinite(size) && { size }),
    ...(typeof resource.contentType === 'string' && { contentType: resource.contentType }),
    metadata: pickObjectMetadata(resource),
  };
}

/**
 * The content type and metadata a write sets, read from its options.
 *
 * Read again once the write settled: the client fills `metadata.contentType` in from the object's
 * extension while it uploads, and that is the type the object was stored with.
 */
function writeDetails(options: Options): StorageCallResult {
  const metadata = options?.metadata as Record<string, unknown> | undefined;
  const contentType = options?.contentType ?? metadata?.contentType;
  return {
    ...(typeof contentType === 'string' && { contentType }),
    ...(metadata && { metadata }),
  };
}

const FILE_METHODS: Record<string, MethodSpec<GcsFile>> = {
  save: {
    firstCallbackIndex: 1,
    describe: (self, args) => ({
      ...fileCall(self, 'write', 'save'),
      content: args[0],
      ...writeDetails(optionsAt(args, 1)),
    }),
    result: (_response, _self, args) => writeDetails(optionsAt(args, 1)),
  },
  download: {
    firstCallbackIndex: 0,
    describe: (self, args) => {
      const destination = optionsAt(args, 0)?.destination;
      return {
        ...fileCall(self, 'read', 'download'),
        ...(typeof destination === 'string' && { destination }),
      };
    },
    // Downloaded to disk, the client resolves with the first chunk only: neither its size nor its
    // content describes the object.
    result: (response, _self, args) =>
      optionsAt(args, 0)?.destination === undefined ? { content: response[0] } : undefined,
  },
  delete: {
    firstCallbackIndex: 0,
    describe: (self) => fileCall(self, 'delete', 'delete'),
  },
  exists: {
    firstCallbackIndex: 0,
    describe: (self) => fileCall(self, 'exists', 'exists'),
    result: (response) => ({ found: response[0] === true }),
  },
  getMetadata: {
    firstCallbackIndex: 0,
    describe: (self) => fileCall(self, 'metadata', 'getMetadata'),
    result: objectResult,
  },
  copy: {
    firstCallbackIndex: 1,
    describe: (self, args) => ({
      ...fileCall(self, 'copy', 'copy'),
      destination: destinationOf(args[0], self),
    }),
  },
  move: {
    firstCallbackIndex: 1,
    describe: (self, args) => ({
      ...fileCall(self, 'move', 'move'),
      destination: destinationOf(args[0], self),
    }),
  },
  rename: {
    firstCallbackIndex: 1,
    describe: (self, args) => ({
      ...fileCall(self, 'move', 'rename'),
      destination: destinationOf(args[0], self),
    }),
  },
};

const BUCKET_METHODS: Record<string, MethodSpec<GcsBucket>> = {
  upload: {
    firstCallbackIndex: 1,
    describe: (self, args) => {
      const destination = optionsAt(args, 1)?.destination;
      let key: string | undefined;
      if (typeof destination === 'string') key = destination;
      else if (typeof (destination as Partial<GcsFile> | undefined)?.name === 'string')
        key = (destination as GcsFile).name;
      else if (typeof args[0] === 'string') key = basename(args[0]);
      return {
        provider: PROVIDER,
        operation: 'write',
        method: 'Bucket.upload',
        bucket: self.name,
        key,
        ...writeDetails(optionsAt(args, 1)),
      };
    },
    result: (response, _self, args) => {
      const file = response[0] as { metadata?: { size?: unknown } } | undefined;
      const size = Number(file?.metadata?.size);
      return { ...writeDetails(optionsAt(args, 1)), ...(Number.isFinite(size) && { size }) };
    },
  },
  getFiles: {
    firstCallbackIndex: 0,
    describe: (self, args) => {
      const prefix = optionsAt(args, 0)?.prefix;
      return {
        provider: PROVIDER,
        operation: 'list',
        method: 'Bucket.getFiles',
        bucket: self.name,
        ...(typeof prefix === 'string' && { key: prefix }),
      };
    },
    result: (response) => (Array.isArray(response[0]) ? { count: response[0].length } : undefined),
  },
  deleteFiles: {
    firstCallbackIndex: 0,
    describe: (self, args) => {
      const prefix = optionsAt(args, 0)?.prefix;
      return {
        provider: PROVIDER,
        operation: 'delete',
        method: 'Bucket.deleteFiles',
        bucket: self.name,
        ...(typeof prefix === 'string' && { key: prefix }),
      };
    },
  },
};

/**
 * The callback among the arguments, the way `@google-cloud/promisify` finds it: the last argument
 * that is not `undefined`, when it is a function.
 */
function callbackIndex(args: unknown[], from: number): number {
  for (let index = args.length - 1; index >= from; index--) {
    if (args[index] === undefined) continue;
    return typeof args[index] === 'function' ? index : -1;
  }
  return -1;
}

/** Promise-mode responses resolve to the callback's arguments, as an array — or to nothing. */
function asResponse(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [value];
}

function wrapMethod<Self>(
  target: Record<string, unknown>,
  name: string,
  spec: MethodSpec<Self>,
  state: GcsPatchState,
): void {
  const original = target[name] as AnyFunction | undefined;
  if (typeof original !== 'function' || original[PATCHED]) return;

  const patched: AnyFunction = function instrumented(this: Self, ...args: unknown[]): unknown {
    const recorder = state.recorder;
    if (!recorder?.isRecording()) return original.apply(this, args);

    let call: StorageCallInput;
    try {
      call = spec.describe(this, args);
    } catch {
      return original.apply(this, args);
    }
    const describe = spec.result
      ? (value: unknown) => spec.result?.(asResponse(value), this, args)
      : undefined;

    const index = callbackIndex(args, spec.firstCallbackIndex);
    if (index === -1) {
      return recorder.track(call, () => original.apply(this, args) as Promise<unknown>, describe);
    }

    // Callback style: run the call in promise mode — every patched method supports it — so the
    // recorder sees when it settled, then hand the outcome to the caller's callback.
    const callback = args[index] as (...results: unknown[]) => void;
    const promiseArgs = args.slice(0, index);
    recorder
      .track(call, () => original.apply(this, promiseArgs) as Promise<unknown>, describe)
      .then(
        (value) => callback(null, ...asResponse(value)),
        (error: unknown) => callback(error),
      );
    return undefined;
  };

  patched[PATCHED] = true;
  target[name] = patched;
}

/**
 * Wraps the `File` and `Bucket` methods an application calls to read and write objects, so each
 * call made while a profile is active is recorded through `state.recorder`. Idempotent: patching
 * twice is a no-op, so two installs cannot double-count a call.
 *
 * Methods inherited from the client's base class (`exists`, `getMetadata`, `delete`) are wrapped
 * as own properties of the given prototype, leaving the other resources (buckets, HMAC keys…)
 * untouched.
 *
 * Exported for unit testing; not part of the package's public API.
 */
export function patchGcs(targets: { file: object; bucket: object }, state: GcsPatchState): void {
  for (const [name, spec] of Object.entries(FILE_METHODS)) {
    wrapMethod(targets.file as Record<string, unknown>, name, spec, state);
  }
  for (const [name, spec] of Object.entries(BUCKET_METHODS)) {
    wrapMethod(targets.bucket as Record<string, unknown>, name, spec, state);
  }
}

/** Shared by every application in the process: the prototypes are. */
const gcsState: GcsPatchState = {};

/**
 * Records the calls made through `@google-cloud/storage`: `File.save`, `download`, `delete`,
 * `exists`, `getMetadata`, `copy`, `move` and `rename`, and `Bucket.upload`, `getFiles` and
 * `deleteFiles` — with a promise or a callback.
 *
 * The prototypes are the hook point: files and buckets are created by the application's own
 * `Storage` client, so patching them covers every client the application creates, whenever it was
 * created. Streams (`createReadStream`, `createWriteStream`) are not recorded: they have no single
 * moment at which the call is over.
 */
@Injectable()
export class GcsInstrumentation implements StorageInstrumentation {
  install(recorder: StorageProfilerRecorder): void {
    gcsState.recorder = recorder;
    patchGcs({ file: File.prototype, bucket: Bucket.prototype }, gcsState);
  }
}
