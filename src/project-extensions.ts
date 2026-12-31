// SPDX-License-Identifier: MPL-2.0
/**
 * Changing the version and the stored form of the extensions a project uses.
 *
 * This is the shared core behind `sb3-toolchain extensions list-sb3 / update-sb3` and the Editor's
 * project properties. It runs in a browser and in Node alike: it takes an unpacked archive and a
 * parsed project, reaches the network only through the ports it is given, and never touches a
 * file, a VM or an approval.
 *
 * It works in two steps that a host keeps apart. `planProjectExtensionUpdate` resolves and
 * verifies every candidate and reports what would change and why it may not; it changes nothing.
 * `applyProjectExtensionUpdate` takes that plan and the same input, checks the input has not
 * changed and the candidates are still the bytes the plan showed, and returns a new archive and
 * project. Neither changes its input, and a failure in any extension applies none.
 *
 * Nothing here is guessed. A source is known only from the project's own extension lock whose
 * digest matches the code it holds, from the release `locatePublished` found to have published the
 * same bytes, or from a reference the caller names: an ID, a name or a URL never identifies a
 * package. For code of unknown source the leading comment header of the
 * embedded code may name where it says it comes from; that is offered as `suggestedReference`,
 * read as text and never trusted until the caller passes it back as its own reference. No extension JavaScript is evaluated, and no result grants
 * execution: a host asks its own trust provider about the code it is going to run.
 *
 * An extension loaded from an ordinary address in `extensionURLs` is listed too. The project holds
 * neither its code nor a digest, so its bytes are read from that address when a `fetch` is given,
 * and an address on jsDelivr that names a package and version is offered as the suggestion.
 */

import {gt, lt, rcompare, satisfies, valid} from 'semver';
import {LoaderError, validateManifest} from '@kubohiroya/turbowarp-extension-loader';
import {NPM_PACKAGE} from '@kubohiroya/turbowarp-extension-manifest/distribution';
import {
  sb3SaveCapabilities,
  type Sb3SaveCapabilities,
  type Sb3SaveFormat,
} from '@kubohiroya/turbowarp-sb3-save-format';
import {
  convertSb3ExtensionFormats,
  extensionDataUrl,
  maxExtensionBytes,
  readSb3Extensions,
  type Sb3ExtensionFormatChange,
  type Sb3ExtensionPayload,
} from '@kubohiroya/turbowarp-sb3-save-format/extension-format';
import {
  artifactSHA256,
  extensionLocksEntry,
  lockPublishedExtension,
  validateExtensionArtifactLock,
  type ExtensionArtifactLock,
} from './extension-artifact-lock';
import {
  compareExtensionApiManifests,
  parseExtensionApiManifest,
  type ExtensionApiCompatibilityChange,
} from './extension-api-manifest';
import {
  listPublishedExtensionVersions,
  resolvePublishedExtension,
  type PublishedExtension,
  type PublishedExtensionSource,
  type PublishedExtensionVersion,
} from './web-distribution';

export type ProjectArchive = Readonly<Record<string, Uint8Array>>;
export type ProjectDocument = Readonly<Record<string, unknown>>;

/** Raised when a plan cannot be applied, or a request cannot be read. */
export class ProjectExtensionError extends Error {
  readonly code: string;
  constructor(message: string, code: string, options?: {cause?: unknown}) {
    super(message, options);
    this.name = 'ProjectExtensionError';
    this.code = code;
  }
}

export type ProjectExtensionDiagnosticCode =
  | 'SOURCE_UNKNOWN'
  | 'SOURCE_SUGGESTED'
  | 'SOURCE_IDENTIFIED'
  | 'LEGACY_DATA_URL'
  | 'UNPINNED_URL'
  | 'CODE_UNAVAILABLE'
  | 'LOCK_STALE'
  | 'LOCK_INVALID'
  | 'RESOLVE_FAILED'
  | 'ID_MISMATCH'
  | 'VARIANT_REPLACED'
  | 'PRERELEASE'
  | 'PRERELEASE_NOT_REQUESTED'
  | 'DOWNGRADE'
  | 'INSTALLED_VERSION_UNKNOWN'
  | 'NO_COMPATIBLE_RELEASE'
  | 'NEWER_MAJOR_AVAILABLE'
  | 'API_UNVERIFIED'
  | 'API_CHANGED'
  | 'API_BREAKING'
  | 'BLOCK_IN_USE_REMOVED'
  | 'EXECUTION_WIDENED'
  | 'EXECUTION_NARROWED'
  | 'EXECUTION_UNRECORDED'
  | 'EXECUTION_UNSUPPORTED'
  | 'RUNTIME_CONTRACT_UNVERIFIED'
  | 'RUNTIME_CONTRACT_INVALID'
  | 'CAPABILITIES_CHANGED'
  | 'DEPENDENCIES_CHANGED'
  | 'DEPENDENCY_MISSING'
  | 'DEPENDENCY_CYCLE'
  | 'URL_REQUIRED'
  | 'REMOTE_UNVERIFIED'
  | 'REMOTE_MISMATCH'
  | 'REMOTE_ADDRESS_GUESSED';

export interface ProjectExtensionDiagnostic {
  readonly code: ProjectExtensionDiagnosticCode;
  /** `error` blocks the step; `warning` needs the person's attention; `info` explains. */
  readonly severity: 'error' | 'warning' | 'info';
  readonly message: string;
}

/** Where the code came from, as far as the project's own record shows. */
export type ProjectExtensionSource =
  | Readonly<{kind: 'npm'; package: string; version: string}>
  | Readonly<{kind: 'github'; repository: string; tag: string}>
  | Readonly<{kind: 'build'}>
  | Readonly<{kind: 'unknown'}>;

/**
 * Where code of unknown source says it comes from: read from its leading `// Key: value` comment
 * header (`ID`, `Version`, `Repository`, `Package`) as text, or, for an ordinary address in
 * `extensionURLs`, from the package and version a jsDelivr address names. It is a claim, not a
 * verified source: only a caller that passes `reference` back in a request makes it one, and the
 * candidate it resolves is then verified like any named reference.
 *
 * With `basis: 'published-code'` it is no claim: `locatePublished` found the release that published
 * exactly these bytes, so an upgrade uses it without asking.
 */
export interface ProjectExtensionSuggestion {
  /** The npm package if one is named, otherwise the GitHub repository URL. */
  readonly reference: string;
  /** The exact version the header or address names, if it is a valid one. */
  readonly version?: string;
  readonly package?: string;
  readonly repository?: string;
  readonly basis: 'code-header' | 'address' | 'published-code';
}

/**
 * Finds the address a package or repository published exactly this code at, or undefined when no
 * release is known. The caller must have compared the published bytes with `sha256`; the answer is
 * taken as the version the project holds.
 */
export type LocatePublishedCode = (code: {
  readonly id: string;
  readonly sha256: string;
}) => Promise<string | undefined>;

export interface ProjectExtension {
  readonly id: string;
  /** An ordinary address in `extensionURLs` is `remote-cacheable` with an `UNPINNED_URL` note. */
  readonly format: Sb3SaveFormat;
  /** Absent only for an ordinary address whose code was not, or could not be, read. */
  readonly sha256?: string;
  /** Size of the code the SB3 holds; absent for a reference. */
  readonly byteLength?: number;
  readonly url?: string;
  readonly version?: string;
  readonly execution: 'sandboxed' | 'unsandboxed';
  readonly capabilities: readonly string[];
  readonly dependencies: readonly string[];
  readonly source: ProjectExtensionSource;
  /** Present only when `source` is unknown and the code's header or its address names a source. */
  readonly suggestedReference?: ProjectExtensionSuggestion;
  readonly diagnostics: readonly ProjectExtensionDiagnostic[];
}

type ProjectPayload = Sb3ExtensionPayload & {
  /** Loaded from an ordinary address: the project records no digest and no execution mode. */
  readonly unpinned?: boolean;
};

interface ReadState {
  readonly payloads: readonly ProjectPayload[];
  readonly locks: ReadonlyMap<string, ExtensionArtifactLock>;
  /** The published release of code whose version nothing in the project names. */
  readonly located: ReadonlyMap<string, LocatedCode>;
  readonly extensions: readonly ProjectExtension[];
}

const diagnostic = (
  code: ProjectExtensionDiagnosticCode,
  severity: ProjectExtensionDiagnostic['severity'],
  message: string,
): ProjectExtensionDiagnostic => Object.freeze({code, severity, message});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readLocks(archive: ProjectArchive): {
  locks: Map<string, ExtensionArtifactLock>;
  invalid: string | undefined;
} {
  const locks = new Map<string, ExtensionArtifactLock>();
  const bytes = archive[extensionLocksEntry];
  if (!bytes) return {locks, invalid: undefined};
  try {
    const document: unknown = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
    if (!isRecord(document) || document.formatVersion !== 1 || !Array.isArray(document.extensions))
      throw new Error('Unsupported extension locks attachment');
    for (const record of document.extensions) {
      if (!isRecord(record) || typeof record.id !== 'string')
        throw new Error('Invalid extension lock');
      validateExtensionArtifactLock(record.artifactLock, record.id);
      locks.set(record.id, record.artifactLock);
    }
    return {locks, invalid: undefined};
  } catch (error) {
    return {locks: new Map(), invalid: error instanceof Error ? error.message : String(error)};
  }
}

function sameSource(a: ProjectExtensionSource, b: ProjectExtensionSource): boolean {
  if (a.kind === 'npm' && b.kind === 'npm')
    return a.package === b.package && a.version === b.version;
  if (a.kind === 'github' && b.kind === 'github')
    return a.repository === b.repository && a.tag === b.tag;
  return a.kind === b.kind;
}

function sourceOf(lock: ExtensionArtifactLock | undefined): ProjectExtensionSource {
  if (!lock) return {kind: 'unknown'};
  if (lock.provenance.kind === 'build') return {kind: 'build'};
  const source = lock.provenance.source;
  return source.provider === 'npm'
    ? {kind: 'npm', package: source.package, version: source.version}
    : {kind: 'github', repository: source.repository, tag: source.tag};
}

const GITHUB_REPOSITORY = /^https:\/\/github\.com\/([\w-]+)\/([\w.-]+?)(?:\.git)?\/?$/u;
const HEADER_KEYS = new Set(['ID', 'Version', 'Repository', 'Package']);

/**
 * Read the leading `// Key: value` lines of embedded code as text and suggest the reference they
 * name. Nothing is evaluated. The header must declare this very extension ID, once.
 */
export function suggestReferenceFromCode(
  bytes: Uint8Array,
  id: string,
): ProjectExtensionSuggestion | undefined {
  // The sample can end mid-character; a replacement character there is harmless to a header.
  const text = new TextDecoder('utf-8').decode(bytes.subarray(0, 4096));
  const headers = new Map<string, string>();
  for (const line of text.replace(/^\uFEFF/u, '').split(/\r?\n/u)) {
    // A bare `//` ends the header, as in validateBundle: composite bundles follow it with
    // a `// Bundled extensions:` list whose member `ID:` lines are not this header.
    if (!/^\/\/\s*\S/u.test(line)) break;
    const match = /^\/\/\s*([A-Za-z]+):\s*(\S.*?)\s*$/u.exec(line);
    if (!match || !HEADER_KEYS.has(match[1]!)) continue;
    if (headers.has(match[1]!)) return undefined;
    headers.set(match[1]!, match[2]!);
  }
  if (headers.get('ID') !== id) return undefined;
  const packageName = headers.get('Package')?.replace(/^npm:/u, '');
  const npm = packageName && NPM_PACKAGE.test(packageName) ? packageName : undefined;
  const repository = GITHUB_REPOSITORY.exec(headers.get('Repository') ?? '');
  const github =
    repository && repository[2] !== '.' && repository[2] !== '..'
      ? `https://github.com/${repository[1]}/${repository[2]}`
      : undefined;
  const reference = npm ?? github;
  if (!reference) return undefined;
  const version = headers.get('Version')?.replace(/^v/u, '');
  return Object.freeze({
    reference,
    ...(version && valid(version) === version ? {version} : {}),
    ...(npm ? {package: npm} : {}),
    ...(github ? {repository: github} : {}),
    basis: 'code-header' as const,
  });
}

const JSDELIVR_NPM =
  /^https:\/\/cdn\.jsdelivr\.net\/npm\/((?:@[^/@]+\/)?[^/@]+)(?:@([^/]+))?(?:\/|$)/u;
const JSDELIVR_GITHUB =
  /^https:\/\/cdn\.jsdelivr\.net\/gh\/([\w-]+)\/([\w.-]+)(?:@([^/]+))?(?:\/|$)/u;

/** The package or repository, and the exact version, that a jsDelivr address names. */
function suggestReferenceFromAddress(url: string): ProjectExtensionSuggestion | undefined {
  const exact = (value: string | undefined) => {
    const version = value?.replace(/^v/u, '');
    return version && valid(version) === version ? {version} : {};
  };
  const npm = JSDELIVR_NPM.exec(url);
  if (npm && NPM_PACKAGE.test(npm[1]!))
    return Object.freeze({
      reference: npm[1]!,
      ...exact(npm[2]),
      package: npm[1]!,
      basis: 'address' as const,
    });
  const github = JSDELIVR_GITHUB.exec(url);
  if (!github || github[2] === '.' || github[2] === '..') return undefined;
  const repository = `https://github.com/${github[1]}/${github[2]}`;
  return Object.freeze({
    reference: repository,
    ...exact(github[3]),
    repository,
    basis: 'address' as const,
  });
}

/** The script a jsDelivr address names. `x.min.js` is jsDelivr's own minified form of `x.js`. */
function scriptInAddress(url: string): string | undefined {
  const name = /\/([\w.-]+)\.js$/u.exec(url.replace(/[?#].*$/u, ''))?.[1];
  return name && `${name.replace(/\.min$/u, '')}.js`;
}

/** How often code names this ID in a `// ID:` line, and whether its very first lines do. */
function headersIn(bytes: Uint8Array, id: string) {
  const text = new TextDecoder('utf-8').decode(bytes);
  const names = (part: string) =>
    [...part.matchAll(/^\/\/ ID:\s*(\S+)\s*$/gmu)].filter(([, named]) => named === id).length;
  return {count: names(text), leads: names(/^(?:\/\/[^\n]*\n)*/u.exec(text)![0]) > 0};
}

/**
 * A package can ship other builds of an extension beside the one its descriptor names, such as
 * `x.startup-flags.js`. Only the named one can be verified and recorded, so updating a project
 * that uses another build would quietly swap it, along with what that build turns on.
 */
function replacedVariant(
  payload: ProjectPayload,
  {distribution, source, scripts, bytes}: PublishedExtension,
  url: string | undefined = payload.url,
): {readonly used: string; readonly certain: boolean} | undefined {
  const main = distribution.bundle.file;
  const address = url ? suggestReferenceFromAddress(url) : undefined;
  const samePublisher =
    address?.package === distribution.package ||
    (source.provider === 'github' &&
      address?.repository === `https://github.com/${source.repository}`);
  const used = address && samePublisher ? scriptInAddress(url!) : undefined;
  // A name the new version no longer ships may only have been renamed.
  if (used && used !== main) return {used, certain: !scripts || scripts.includes(used)};
  if (!payload.bytes) return undefined;
  const now = headersIn(payload.bytes, payload.id);
  const next = headersIn(bytes, payload.id);
  // Code that sets startup flags is the ordinary code, header included, behind a second header.
  if (now.count > 1 && next.count <= 1)
    return {used: 'a build that sets startup flags', certain: true};
  // A build that bundles more can start with their notices, but so can an older ordinary one.
  if (now.count && !now.leads && next.leads)
    return {used: 'what may be another build of this extension', certain: false};
  return undefined;
}

interface CodeAccess {
  readonly fetch?: typeof fetch | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number | undefined;
  readonly locatePublished?: LocatePublishedCode | undefined;
}

/** The code an ordinary address serves now, or undefined when it cannot be read. */
async function readAddress(
  url: string,
  {fetch: fetchBytes, signal, timeoutMs = 30_000}: CodeAccess,
): Promise<Uint8Array | undefined> {
  if (!fetchBytes || !url.startsWith('https://')) return undefined;
  const timeout = AbortSignal.timeout(timeoutMs);
  try {
    const response = await fetchBytes(url, {
      redirect: 'error',
      credentials: 'omit',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) return undefined;
    if (Number(response.headers.get('content-length')) > maxExtensionBytes) return undefined;
    const bytes = new Uint8Array(await response.arrayBuffer());
    return bytes.byteLength && bytes.byteLength <= maxExtensionBytes ? bytes : undefined;
  } catch {
    signal?.throwIfAborted();
    return undefined;
  }
}

/**
 * The declared extensions the project loads from an ordinary http(s) address. The save-format
 * reader leaves them out, because a project holds no bytes and no digest for them.
 */
async function readUnpinned(
  project: ProjectDocument,
  carried: readonly Sb3ExtensionPayload[],
  access: CodeAccess,
): Promise<readonly ProjectPayload[]> {
  const urls = isRecord(project.extensionURLs) ? project.extensionURLs : {};
  const known = new Set(carried.map(({id}) => id));
  const declared = new Set<unknown>(Array.isArray(project.extensions) ? project.extensions : []);
  return Promise.all(
    Object.entries(urls).flatMap(([id, url]) =>
      typeof url === 'string' && /^https?:\/\//iu.test(url) && declared.has(id) && !known.has(id)
        ? [
            readAddress(url, access).then((bytes): ProjectPayload => ({
              id,
              format: 'remote-cacheable',
              url,
              unpinned: true,
              ...(bytes ? {bytes, sha256: artifactSHA256(bytes)} : {}),
            })),
          ]
        : [],
    ),
  );
}

/** An address that names an exact version says which code it serves better than its header does. */
function suggestionFor(payload: ProjectPayload): ProjectExtensionSuggestion | undefined {
  const address =
    payload.unpinned && payload.url ? suggestReferenceFromAddress(payload.url) : undefined;
  if (address?.version) return address;
  const header = payload.bytes ? suggestReferenceFromCode(payload.bytes, payload.id) : undefined;
  return header ?? address;
}

interface LocatedCode {
  readonly url: string;
  readonly suggestion: ProjectExtensionSuggestion;
}

/**
 * The release of each extension whose records, address and header name no version. The others are
 * not looked up: they keep the source they record, or the one the person is asked to confirm.
 */
async function locate(
  payloads: readonly ProjectPayload[],
  locks: ReadonlyMap<string, ExtensionArtifactLock>,
  {locatePublished, signal}: CodeAccess,
): Promise<ReadonlyMap<string, LocatedCode>> {
  const found = new Map<string, LocatedCode>();
  if (!locatePublished) return found;
  await Promise.all(
    payloads.map(async (payload) => {
      const {id, sha256} = payload;
      if (sha256 === undefined) return;
      const lock = locks.get(id);
      if (lock?.bundleSHA256 === sha256 && sourceOf(lock).kind !== 'unknown') return;
      if (suggestionFor(payload)?.version) return;
      // Not knowing the release only leaves the source unknown, as without this lookup.
      const url = await locatePublished({id, sha256}).catch(() => undefined);
      const named = url === undefined ? undefined : suggestReferenceFromAddress(url);
      if (named?.version)
        found.set(id, {
          url: url!,
          suggestion: Object.freeze({...named, basis: 'published-code' as const}),
        });
    }),
  );
  signal?.throwIfAborted();
  return found;
}

async function read(
  archive: ProjectArchive,
  project: ProjectDocument,
  access: CodeAccess = {},
): Promise<ReadState> {
  const carried = await readSb3Extensions(archive, project);
  const payloads: readonly ProjectPayload[] = [
    ...carried,
    ...(await readUnpinned(project, carried, access)),
  ];
  const {locks: recorded, invalid} = readLocks(archive);
  const locks = new Map<string, ExtensionArtifactLock>();
  const located = await locate(payloads, recorded, access);
  const extensions = payloads.map((payload): ProjectExtension => {
    const diagnostics: ProjectExtensionDiagnostic[] = [];
    if (invalid !== undefined)
      diagnostics.push(
        diagnostic(
          'LOCK_INVALID',
          'warning',
          `The extension locks attachment was not read: ${invalid}`,
        ),
      );
    if (payload.unpinned)
      diagnostics.push(
        diagnostic(
          'UNPINNED_URL',
          'info',
          'Loaded from an ordinary address; the project records no digest, source, version or execution mode.',
        ),
      );
    else if (!payload.spec)
      diagnostics.push(
        diagnostic(
          'LEGACY_DATA_URL',
          'info',
          'A data: URL without a Plus Manifest; it records no source, version or execution mode.',
        ),
      );
    let lock = recorded.get(payload.id);
    // A lock describes one set of bytes. If the project now holds other bytes, the lock says
    // nothing about where they came from.
    if (lock && payload.sha256 !== undefined && lock.bundleSHA256 !== payload.sha256) {
      diagnostics.push(
        diagnostic(
          'LOCK_STALE',
          'warning',
          'The recorded source is for other bytes than the project holds.',
        ),
      );
      lock = undefined;
    }
    // Unread code cannot be matched to a lock.
    if (payload.sha256 === undefined) lock = undefined;
    if (lock) locks.set(payload.id, lock);
    const source = sourceOf(lock);
    const suggestion =
      source.kind === 'unknown'
        ? (located.get(payload.id)?.suggestion ?? suggestionFor(payload))
        : undefined;
    if (suggestion?.basis === 'published-code')
      diagnostics.push(
        diagnostic(
          'SOURCE_IDENTIFIED',
          'info',
          `This is exactly the code published as ${suggestion.reference} ${suggestion.version}.`,
        ),
      );
    else if (source.kind === 'unknown')
      diagnostics.push(
        diagnostic(
          'SOURCE_UNKNOWN',
          'info',
          'The source and version of this code are unknown. Name a published reference to update it.',
        ),
      );
    if (suggestion && suggestion.basis !== 'published-code')
      diagnostics.push(
        diagnostic(
          'SOURCE_SUGGESTED',
          'info',
          `${suggestion.basis === 'address' ? 'The address' : "The code's own header"} says it is ${suggestion.reference}${suggestion.version ? ` ${suggestion.version}` : ''}. Confirm it to use it as the reference.`,
        ),
      );
    return Object.freeze({
      id: payload.id,
      format: payload.format,
      ...(payload.sha256 ? {sha256: payload.sha256} : {}),
      ...(payload.bytes && !payload.unpinned ? {byteLength: payload.bytes.byteLength} : {}),
      ...(payload.url ? {url: payload.url} : {}),
      ...(payload.spec?.version ? {version: payload.spec.version} : {}),
      execution: payload.spec?.execution ?? 'sandboxed',
      capabilities: Object.freeze([...(payload.spec?.capabilities ?? [])]),
      dependencies: Object.freeze([...(payload.spec?.dependencies ?? [])]),
      source: Object.freeze(source),
      ...(suggestion ? {suggestedReference: suggestion} : {}),
      diagnostics: Object.freeze(diagnostics),
    });
  });
  return {payloads, locks, located, extensions: Object.freeze(extensions)};
}

export interface ProjectExtensionListOptions {
  /**
   * Reads the code of extensions the project loads from an ordinary address, for their digest and
   * header. Without it nothing is fetched and those extensions are listed without `sha256`.
   */
  readonly fetch?: typeof fetch | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number | undefined;
  /** Identifies code whose version nothing in the project names. Without it none is looked up. */
  readonly locatePublished?: LocatePublishedCode | undefined;
}

/** Every extension the project uses, with what its own records say about it. */
export async function listProjectExtensions(
  archive: ProjectArchive,
  project: ProjectDocument,
  options: ProjectExtensionListOptions = {},
): Promise<readonly ProjectExtension[]> {
  return (await read(archive, project, options)).extensions;
}

/** What to do with one extension. Leaving `version` out keeps the current code. */
export interface ProjectExtensionRequest {
  /**
   * `latest` (the current stable release), `latest-compatible` (the newest stable release within
   * `^installed`, the installed version's caret range) or an exact version.
   *
   * For `latest-compatible` the installed version comes from the project's Plus Manifest or lock,
   * or from `suggestedReference.version` when this request passes that suggestion back as its
   * `reference`. Without one the step is blocked. With no newer compatible release the code is
   * kept, and a newer major is only reported: name it as an exact version to move to it.
   */
  readonly version?: string | undefined;
  /**
   * A published reference: `npm-package@version|tag`, a GitHub Release tag URL or a GitHub
   * repository URL. Required when the project records no source for this extension.
   */
  readonly reference?: string | undefined;
  /** The form to store it in; defaults to the form it is in now. */
  readonly format?: Sb3SaveFormat | undefined;
  /** The address a reference form records; defaults to the published artifact's address. */
  readonly url?: string | undefined;
  /** Accept a prerelease that `latest` or a tag resolved to. An exact prerelease is explicit. */
  readonly allowPrerelease?: boolean | undefined;
  readonly allowBreakingApi?: boolean | undefined;
  /** Request a wider execution mode or new capabilities. It is a request, not a grant. */
  readonly allowExecutionChange?: boolean | undefined;
  /**
   * How to run a release that is published for both modes (`execution: "optional"`). Without it the
   * recorded mode is kept, and code without a recorded mode is blocked (`EXECUTION_UNRECORDED`).
   * Naming `unsandboxed` is the request for the wider mode; the host still asks.
   */
  readonly execution?: ProjectExtension['execution'] | undefined;
}

export interface ProjectExtensionPlanOptions {
  readonly capabilities?: Sb3SaveCapabilities | undefined;
  /**
   * Lists the stable versions of a reference's package or repository, for `latest-compatible`.
   * Defaults to `listPublishedExtensionVersions`.
   */
  readonly listVersions?:
    | ((
        reference: string,
        options: {signal?: AbortSignal},
      ) => Promise<readonly PublishedExtensionVersion[]>)
    | undefined;
  /** Resolves a published reference. Defaults to `resolvePublishedExtension`. */
  readonly resolve?:
    | ((reference: string, options: {signal?: AbortSignal}) => Promise<PublishedExtension>)
    | undefined;
  /** Used to verify a reference address and to embed a reference. Defaults to `fetch`. */
  readonly fetch?: typeof fetch | undefined;
  /**
   * Fetch the address a reference form will record and require the same bytes. On by default:
   * a project must not lose its embedded copy to an address that does not serve it.
   */
  readonly verifyRemote?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number | undefined;
  /** Identifies code whose version nothing in the project names. Without it none is looked up. */
  readonly locatePublished?: LocatePublishedCode | undefined;
}

/**
 * `source` records a verified publication or runtime declaration for unchanged code.
 */
export type ProjectExtensionChange =
  'none' | 'source' | 'format' | 'version' | 'version-and-format';

type ProjectExtensionRuntime = Pick<
  ProjectExtension,
  'execution' | 'capabilities' | 'dependencies'
>;

export interface ProjectExtensionPlanStep {
  readonly id: string;
  readonly change: ProjectExtensionChange;
  readonly from: Readonly<{
    format: Sb3SaveFormat;
    /** Absent when the code of an ordinary address could not be read. */
    sha256?: string;
    version?: string;
    source: ProjectExtensionSource;
  }> &
    ProjectExtensionRuntime;
  readonly to: Readonly<{
    format: Sb3SaveFormat;
    /** Absent when the code of an ordinary address could not be read. */
    sha256?: string;
    version?: string;
    url?: string;
    source: ProjectExtensionSource;
    /** The exact published reference the candidate was resolved from. */
    reference?: string;
  }> &
    ProjectExtensionRuntime;
  readonly apiChanges: readonly ExtensionApiCompatibilityChange[];
  readonly diagnostics: readonly ProjectExtensionDiagnostic[];
  readonly blocked: boolean;
}

export interface ProjectExtensionPlan {
  /** A digest of the input the plan was made for; applying to anything else is refused. */
  readonly input: string;
  readonly steps: readonly ProjectExtensionPlanStep[];
  readonly blocked: boolean;
}

interface PlannedPublication {
  readonly bytes: Uint8Array;
  readonly lock: ExtensionArtifactLock;
}

/** Verified publication snapshots kept out of the plan so a plan can be serialized. */
const candidatesOf = new WeakMap<ProjectExtensionPlan, ReadonlyMap<string, PlannedPublication>>();

type DraftStep = Omit<ProjectExtensionPlanStep, 'blocked' | 'diagnostics'> & {
  readonly diagnostics: ProjectExtensionDiagnostic[];
};

const sameIdentifiers = (before: readonly string[], after: readonly string[]) =>
  before.length === after.length && before.every((value) => after.includes(value));

function sameRuntime(before: ProjectExtensionRuntime, after: ProjectExtensionRuntime): boolean {
  return (
    before.execution === after.execution &&
    sameIdentifiers(before.dependencies, after.dependencies) &&
    sameIdentifiers(before.capabilities, after.capabilities)
  );
}

const isReference = (format: Sb3SaveFormat) =>
  format === 'remote-cacheable' || format === 'remote-non-cacheable';
const isPrerelease = (version: string) => version.split('+')[0]!.includes('-');
const exactVersion = (value: string) => valid(value) === value.replace(/^v/u, '');

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** A digest of everything a plan depends on: the project document and the extension entries. */
async function fingerprint(
  archive: ProjectArchive,
  project: ProjectDocument,
  payloads: readonly Sb3ExtensionPayload[],
) {
  const parts: Uint8Array[] = [new TextEncoder().encode(JSON.stringify(project))];
  for (const path of [
    extensionLocksEntry,
    ...payloads.flatMap((payload) => (payload.path ? [payload.path] : [])),
  ].sort()) {
    parts.push(new TextEncoder().encode(`\0${path}\0`), archive[path] ?? new Uint8Array());
  }
  const all = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    all.set(part, offset);
    offset += part.byteLength;
  }
  return sha256Hex(all);
}

/** The reference to resolve for one request, from the caller or from the project's lock. */
function referenceFor(
  request: ProjectExtensionRequest,
  lock: ExtensionArtifactLock | undefined,
): string | undefined {
  const version = request.version === 'latest-compatible' ? 'latest' : request.version;
  if (request.reference !== undefined) {
    const reference = request.reference.trim();
    if (version === undefined) return reference;
    const repository = /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/?$/u.exec(reference);
    if (repository)
      return version === 'latest'
        ? reference
        : `https://github.com/${repository[1]}/releases/tag/${version.startsWith('v') ? version : `v${version}`}`;
    if (/^https:\/\//u.test(reference)) return reference;
    const name = reference.replace(/^npm:/u, '');
    const split = name.lastIndexOf('@');
    return `${split > 0 ? name.slice(0, split) : name}@${version}`;
  }
  if (version === undefined || !lock || lock.provenance.kind !== 'published') return undefined;
  const source = lock.provenance.source;
  if (source.provider === 'npm') return `${source.package}@${version}`;
  if (version === 'latest') return `https://github.com/${source.repository}`;
  const tag = source.tag.startsWith('v') && !version.startsWith('v') ? `v${version}` : version;
  return `https://github.com/${source.repository}/releases/tag/${tag}`;
}

/**
 * The address a reference form records for a published artifact: the immutable commit file a
 * GitHub Release was verified against, or the exact npm version on jsDelivr. The npm address is
 * a convention, so the plan says so and verifies it before anything relies on it.
 */
export function publishedExtensionURL(candidate: PublishedExtension): string {
  if (candidate.sourceURL) return candidate.sourceURL;
  const source = candidate.source as Extract<PublishedExtensionSource, {provider: 'npm'}>;
  return `https://cdn.jsdelivr.net/npm/${source.package}@${source.version}/dist/${candidate.distribution.bundle.file}`;
}

function usedOpcodes(project: ProjectDocument, id: string): Set<string> {
  const used = new Set<string>();
  const prefix = `${id}_`;
  for (const target of Array.isArray(project.targets) ? project.targets : []) {
    if (!isRecord(target) || !isRecord(target.blocks)) continue;
    for (const block of Object.values(target.blocks)) {
      if (!isRecord(block) || typeof block.opcode !== 'string' || !block.opcode.startsWith(prefix))
        continue;
      const opcode = block.opcode.slice(prefix.length);
      // A menu is a shadow block the extension generates from its own menus, not one the author placed.
      if (!opcode.startsWith('menu_')) used.add(opcode);
    }
  }
  return used;
}

const normalizedReference = (value: string) =>
  value
    .trim()
    .replace(/^npm:/u, '')
    .replace(/(?:\.git)?\/?$/u, '');

/** True when the request names, as its own reference, the source the code's header suggested. */
function confirmsSuggestion(
  request: ProjectExtensionRequest,
  suggestion: ProjectExtensionSuggestion | undefined,
): boolean {
  if (!suggestion || request.reference === undefined) return false;
  const named = normalizedReference(request.reference);
  return [suggestion.reference, suggestion.package, suggestion.repository].some(
    (item) => item !== undefined && normalizedReference(item) === named,
  );
}

/** The version the project now holds, as far as its records (or a confirmed header) say. */
function installedVersionOf(
  current: ProjectExtension,
  request: ProjectExtensionRequest,
): string | undefined {
  if (current.version && valid(current.version)) return valid(current.version)!;
  if (current.source.kind === 'npm' && valid(current.source.version)) return current.source.version;
  if (current.source.kind === 'github') {
    const version = current.source.tag.replace(/^v/u, '');
    if (valid(version) === version) return version;
  }
  if (confirmsSuggestion(request, current.suggestedReference))
    return current.suggestedReference!.version;
  return undefined;
}

/**
 * The newest stable version within `^installed`, and the newest stable version outside it if that
 * is newer still.
 */
function newestCompatible(
  versions: readonly PublishedExtensionVersion[],
  installed: string,
): {compatible?: PublishedExtensionVersion; newer?: PublishedExtensionVersion} {
  const stable = versions
    .filter(({version}) => valid(version) === version && !isPrerelease(version))
    .sort((a, b) => rcompare(a.version, b.version));
  const compatible = stable.find(({version}) => satisfies(version, `^${installed}`));
  const newest = stable[0];
  return {
    ...(compatible ? {compatible} : {}),
    ...(newest && gt(newest.version, compatible?.version ?? installed) ? {newer: newest} : {}),
  };
}

async function verifyAddress(
  url: string,
  expected: string,
  fetchBytes: typeof fetch,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<string | undefined> {
  const timeout = AbortSignal.timeout(timeoutMs);
  try {
    const response = await fetchBytes(url, {
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) return `HTTP ${response.status}`;
    const actual = await sha256Hex(new Uint8Array(await response.arrayBuffer()));
    return actual === expected ? undefined : `serves sha256 ${actual}`;
  } catch (error) {
    signal?.throwIfAborted();
    return error instanceof Error ? error.message : String(error);
  }
}

/** Validate the graph that will reach the Loader after every selected change. */
function validatePlannedDependencies(payloads: readonly Sb3ExtensionPayload[], steps: DraftStep[]) {
  const revised = steps.filter((step) => !sameRuntime(step.from, step.to));
  if (!revised.length) return;

  const specs = new Map(payloads.flatMap(({id, spec}) => (spec ? [[id, spec] as const] : [])));
  for (const {id, change, to} of steps) {
    if (change === 'none') continue;
    specs.set(id, {
      id,
      source: {type: 'embedded-data'},
      // Only an unchanged step can lack a digest.
      sha256: to.sha256!,
      execution: to.execution,
      capabilities: to.capabilities,
      dependencies: to.dependencies,
    });
  }

  let missingDependency = false;
  for (const step of revised) {
    for (const dependency of step.to.dependencies) {
      if (specs.has(dependency)) continue;
      missingDependency = true;
      step.diagnostics.push(
        diagnostic(
          'DEPENDENCY_MISSING',
          'error',
          `Required extension ${dependency} is absent from the resulting Plus Manifest. Include it in the project and the update plan if needed.`,
        ),
      );
    }
  }
  if (missingDependency) return;

  // Use the same validator that orders the runtime graph. Existing v2 build entries are valid too.
  try {
    validateManifest({schemaVersion: 2, extensions: [...specs.values()]});
  } catch (error) {
    if (!(error instanceof LoaderError)) throw error;
    const step = revised.find(({id}) => id === error.extensionId) ?? revised[0]!;
    step.diagnostics.push(
      diagnostic(
        error.code === 'DEPENDENCY_CYCLE' ? 'DEPENDENCY_CYCLE' : 'RUNTIME_CONTRACT_INVALID',
        'error',
        error.extensionId ? `${error.extensionId}: ${error.message}` : error.message,
      ),
    );
  }
}

/**
 * Resolve, verify and check every requested change, without changing anything.
 *
 * Every extension named in `requests` gets a step, including ones that cannot change: the step
 * says why. Extensions not named are not touched. A step is `blocked` when an error diagnostic
 * applies; `allow*` options turn the matching errors into warnings, never into silence.
 */
export async function planProjectExtensionUpdate(
  archive: ProjectArchive,
  project: ProjectDocument,
  requests: Readonly<Record<string, ProjectExtensionRequest>>,
  {
    resolve = (reference, options) => resolvePublishedExtension(reference, options),
    fetch: fetchBytes = globalThis.fetch,
    listVersions = (reference, options) =>
      listPublishedExtensionVersions(reference, {fetchImpl: fetchBytes, ...options}),
    verifyRemote = true,
    signal,
    timeoutMs = 30_000,
    locatePublished,
  }: ProjectExtensionPlanOptions = {},
): Promise<ProjectExtensionPlan> {
  const access = {fetch: fetchBytes, signal, timeoutMs, locatePublished};
  const state = await read(archive, project, access);
  const payloadOf = new Map(state.payloads.map((payload) => [payload.id, payload]));
  const byId = new Map(state.extensions.map((extension) => [extension.id, extension]));
  const drafts: DraftStep[] = [];
  const candidates = new Map<string, PlannedPublication>();
  for (const [id, requested] of Object.entries(requests)) {
    const current = byId.get(id);
    if (!current)
      throw new ProjectExtensionError(`Extension ${id} is not used by this project.`, 'NOT_USED');
    // The release that published these very bytes is their source; there is nothing to confirm.
    const request =
      requested.version !== undefined &&
      requested.reference === undefined &&
      current.suggestedReference?.basis === 'published-code'
        ? {...requested, reference: current.suggestedReference.reference}
        : requested;
    if (
      request.version !== undefined &&
      request.version !== 'latest' &&
      request.version !== 'latest-compatible' &&
      !exactVersion(request.version)
    )
      throw new ProjectExtensionError(
        `Version for ${id} must be "latest", "latest-compatible" or an exact version.`,
        'INVALID_VERSION',
      );
    const diagnostics: ProjectExtensionDiagnostic[] = [];
    const lock = state.locks.get(id);
    const targetFormat = request.format ?? current.format;
    const payload = payloadOf.get(id)!;
    let apiChanges: ExtensionApiCompatibilityChange[] = [];
    let candidate: PublishedExtension | undefined;
    let reference: string | undefined;
    const wantsVersion = request.version !== undefined || request.reference !== undefined;
    const compatibleOnly = request.version === 'latest-compatible';
    const installed = compatibleOnly ? installedVersionOf(current, request) : undefined;
    if (compatibleOnly && installed === undefined) {
      diagnostics.push(
        diagnostic(
          'INSTALLED_VERSION_UNKNOWN',
          'error',
          current.suggestedReference?.version &&
            !confirmsSuggestion(request, current.suggestedReference)
            ? `The installed version is not recorded. The ${current.suggestedReference.basis === 'address' ? 'address' : "code's header"} says ${current.suggestedReference.version}; confirm ${current.suggestedReference.reference} as the reference to use it.`
            : 'The installed version is not recorded, so a compatible release cannot be chosen. Name an exact version.',
        ),
      );
    } else if (wantsVersion) {
      reference = referenceFor(request, lock);
      if (reference !== undefined && installed !== undefined) {
        // `latest-compatible`: list what the same source publishes and pick within ^installed.
        const listed = reference;
        reference = undefined;
        try {
          const {compatible, newer} = newestCompatible(
            await listVersions(listed, signal ? {signal} : {}),
            installed,
          );
          if (newer)
            diagnostics.push(
              diagnostic(
                'NEWER_MAJOR_AVAILABLE',
                'info',
                `${newer.version} is outside ^${installed}; name it as an exact version to move to it.`,
              ),
            );
          if (compatible) reference = compatible.reference;
          else
            diagnostics.push(
              diagnostic(
                'NO_COMPATIBLE_RELEASE',
                'info',
                `No stable release within ^${installed} is published; the code is kept.`,
              ),
            );
        } catch (error) {
          signal?.throwIfAborted();
          diagnostics.push(
            diagnostic(
              'RESOLVE_FAILED',
              'error',
              `${listed}: ${error instanceof Error ? error.message : String(error)}`,
            ),
          );
        }
        if (reference !== undefined)
          try {
            candidate = await resolve(reference, signal ? {signal} : {});
          } catch (error) {
            signal?.throwIfAborted();
            diagnostics.push(
              diagnostic(
                'RESOLVE_FAILED',
                'error',
                `${reference}: ${error instanceof Error ? error.message : String(error)}`,
              ),
            );
          }
      } else if (reference === undefined) {
        diagnostics.push(
          diagnostic(
            'SOURCE_UNKNOWN',
            'error',
            'The project records no source for this code; name a published reference.',
          ),
        );
      } else {
        try {
          candidate = await resolve(reference, signal ? {signal} : {});
        } catch (error) {
          signal?.throwIfAborted();
          diagnostics.push(
            diagnostic(
              'RESOLVE_FAILED',
              'error',
              `${reference}: ${error instanceof Error ? error.message : String(error)}`,
            ),
          );
        }
      }
    }
    let toSha = current.sha256;
    let toVersion = current.version;
    let toSource = current.source;
    let execution = current.execution;
    let capabilities = current.capabilities;
    let dependencies = current.dependencies;
    if (candidate && candidate.distribution.id !== id) {
      diagnostics.push(
        diagnostic(
          'ID_MISMATCH',
          'error',
          `${reference} publishes extension ${candidate.distribution.id}, not ${id}.`,
        ),
      );
      candidate = undefined;
    }
    if (
      candidate &&
      installed !== undefined &&
      !satisfies(candidate.distribution.version, `^${installed}`)
    ) {
      diagnostics.push(
        diagnostic(
          'RESOLVE_FAILED',
          'error',
          `${reference} resolved to ${candidate.distribution.version}, outside ^${installed}.`,
        ),
      );
      candidate = undefined;
    }
    if (candidate) {
      const {distribution} = candidate;
      const exactRequest =
        request.version !== undefined &&
        request.version !== 'latest' &&
        request.version !== 'latest-compatible';
      if (isPrerelease(distribution.version)) {
        if (exactRequest)
          diagnostics.push(
            diagnostic(
              'PRERELEASE',
              'warning',
              `${distribution.version} is a prerelease, requested explicitly.`,
            ),
          );
        else
          diagnostics.push(
            diagnostic(
              'PRERELEASE_NOT_REQUESTED',
              request.allowPrerelease ? 'warning' : 'error',
              `${reference} resolved to the prerelease ${distribution.version}, which is not a stable release.`,
            ),
          );
      }
      if (current.version && valid(current.version) && lt(distribution.version, current.version))
        diagnostics.push(
          diagnostic(
            'DOWNGRADE',
            'info',
            `Goes back from ${current.version} to ${distribution.version}.`,
          ),
        );
      const verifiedLock = lockPublishedExtension(candidate);
      toSha = verifiedLock.bundleSHA256;
      toVersion = distribution.version;
      toSource = sourceOf(verifiedLock);
      candidates.set(id, {bytes: candidate.bytes, lock: verifiedLock});
      const runtime = distribution.formatVersion === 1 ? undefined : distribution.runtime;
      if (runtime) {
        capabilities = Object.freeze([...runtime.capabilities]);
        dependencies = Object.freeze([...runtime.dependencies]);
        if (!sameIdentifiers(current.dependencies, dependencies))
          diagnostics.push(
            diagnostic(
              'DEPENDENCIES_CHANGED',
              'info',
              `Required extensions change from [${current.dependencies.join(', ')}] to [${dependencies.join(', ')}].`,
            ),
          );
        if (!sameIdentifiers(current.capabilities, capabilities)) {
          const addsCapabilities = capabilities.some(
            (capability) => !current.capabilities.includes(capability),
          );
          diagnostics.push(
            diagnostic(
              'CAPABILITIES_CHANGED',
              addsCapabilities ? (request.allowExecutionChange ? 'warning' : 'error') : 'info',
              `Declared capabilities change from [${current.capabilities.join(', ')}] to [${capabilities.join(', ')}].`,
            ),
          );
        }
      } else if (toSha !== current.sha256) {
        diagnostics.push(
          diagnostic(
            'RUNTIME_CONTRACT_UNVERIFIED',
            current.capabilities.length || current.dependencies.length ? 'error' : 'warning',
            'This publication does not declare the extension dependencies or capabilities of the new code.',
          ),
        );
      }
      if (toSha !== current.sha256) {
        const variant = lock
          ? undefined
          : replacedVariant(payload, candidate, state.located.get(id)?.url);
        if (variant)
          diagnostics.push(
            diagnostic(
              'VARIANT_REPLACED',
              variant.certain && !request.url ? 'error' : 'warning',
              `The project uses ${variant.used}, but this update installs ${distribution.bundle.file}. What only the former turns on would stop working.${variant.certain && !request.url ? ' The code is kept; give the address of the code to install to replace it anyway.' : ''}`,
            ),
          );
        const next = parseExtensionApiManifest(candidate.apiBytes, {expectedId: id});
        const used = usedOpcodes(project, id);
        const removed = [...used].filter(
          (opcode) => !next.blocks.some((block) => block.opcode === opcode),
        );
        if (removed.length)
          diagnostics.push(
            diagnostic(
              'BLOCK_IN_USE_REMOVED',
              request.allowBreakingApi ? 'warning' : 'error',
              `Blocks used by this project are not in ${distribution.version}: ${removed.join(', ')}.`,
            ),
          );
        if (lock) {
          apiChanges = compareExtensionApiManifests(
            parseExtensionApiManifest(lock.apiJSON, {expectedId: id}),
            next,
          );
          const breaking = apiChanges.filter((change) => change.breaking);
          if (breaking.length)
            diagnostics.push(
              diagnostic(
                'API_BREAKING',
                request.allowBreakingApi ? 'warning' : 'error',
                `${breaking.length} breaking API change(s): ${breaking.map((change) => `${change.kind} ${change.path}`).join(', ')}.`,
              ),
            );
          else if (apiChanges.length)
            diagnostics.push(
              diagnostic('API_CHANGED', 'info', `${apiChanges.length} compatible API change(s).`),
            );
        } else {
          diagnostics.push(
            diagnostic(
              'API_UNVERIFIED',
              'warning',
              'The project records no API for the current code, so only the blocks it uses could be checked.',
            ),
          );
        }
      }
      // Code without a Manifest entry records no execution mode, so even the same bytes must not be
      // written down as sandboxed when the publication says otherwise.
      if (request.execution !== undefined && distribution.execution !== 'optional') {
        if (request.execution !== distribution.execution)
          diagnostics.push(
            diagnostic(
              'EXECUTION_UNSUPPORTED',
              'error',
              `${distribution.version} is published to run ${distribution.execution}, not ${request.execution}.`,
            ),
          );
      } else if (distribution.execution === 'optional' && !payload.spec && !request.execution) {
        // It may have run unsandboxed, where it offers more: recording either mode would be a guess.
        diagnostics.push(
          diagnostic(
            'EXECUTION_UNRECORDED',
            'error',
            `${distribution.version} runs sandboxed or unsandboxed, and the project does not record which one it uses. Some features may need unsandboxed execution. Choose the execution mode.`,
          ),
        );
      }
      if (distribution.execution === 'optional') {
        execution = request.execution ?? current.execution;
        if (execution === 'unsandboxed' && current.execution === 'sandboxed')
          diagnostics.push(
            diagnostic(
              'EXECUTION_WIDENED',
              'warning',
              `${distribution.version} will ask to run unsandboxed, as requested. Requesting it is not permission: the host still asks.`,
            ),
          );
        else if (execution === 'sandboxed' && current.execution === 'unsandboxed')
          diagnostics.push(
            diagnostic(
              'EXECUTION_NARROWED',
              'warning',
              `${distribution.version} will run sandboxed, as requested. Features that need unsandboxed execution stop working.`,
            ),
          );
      } else if (toSha !== current.sha256 || runtime || !payload.spec) {
        if (distribution.execution === 'unsandboxed' && current.execution === 'sandboxed') {
          diagnostics.push(
            diagnostic(
              'EXECUTION_WIDENED',
              request.allowExecutionChange ? 'warning' : 'error',
              `${distribution.version} declares unsandboxed execution. Requesting it is not permission: the host still asks.`,
            ),
          );
          if (request.allowExecutionChange) execution = 'unsandboxed';
        } else if (distribution.execution === 'sandboxed' && current.execution === 'unsandboxed') {
          diagnostics.push(
            diagnostic('EXECUTION_NARROWED', 'info', `${distribution.version} runs sandboxed.`),
          );
          execution = 'sandboxed';
        }
      }
    }

    const targetRuntime = {execution, capabilities, dependencies};
    const versionChanges = toSha !== current.sha256;
    // The same bytes can be published under another version. Asking for that version records it
    // as their source, with its address, instead of silently keeping the old record.
    const sourceChanges =
      !versionChanges &&
      candidate !== undefined &&
      (!lock || !sameSource(current.source, toSource) || !sameRuntime(current, targetRuntime));
    let url: string | undefined =
      request.url ??
      ((versionChanges || sourceChanges) && candidate
        ? publishedExtensionURL(candidate)
        : current.url);
    if (!request.url && !versionChanges && candidate && !current.url)
      url = publishedExtensionURL(candidate);
    if (isReference(targetFormat) || versionChanges) {
      if (!url && isReference(targetFormat))
        diagnostics.push(
          diagnostic(
            'URL_REQUIRED',
            'error',
            `Saving as ${targetFormat} needs the address of these exact bytes.`,
          ),
        );
      else if (
        url &&
        !request.url &&
        candidate &&
        !candidate.sourceURL &&
        isReference(targetFormat)
      )
        diagnostics.push(
          diagnostic(
            'REMOTE_ADDRESS_GUESSED',
            'info',
            `Using the jsDelivr address of the npm version: ${url}`,
          ),
        );
    }
    const formatChanges = targetFormat !== current.format;
    if (payload.unpinned && formatChanges && !candidate)
      diagnostics.push(
        diagnostic(
          'CODE_UNAVAILABLE',
          'error',
          'The project records no digest or execution mode for this address. Name a published reference and version to change its stored form.',
        ),
      );
    if (
      url &&
      isReference(targetFormat) &&
      (formatChanges || versionChanges || url !== current.url)
    ) {
      if (verifyRemote) {
        const problem = await verifyAddress(url, toSha!, fetchBytes, timeoutMs, signal);
        if (problem !== undefined)
          diagnostics.push(
            diagnostic(
              'REMOTE_MISMATCH',
              'error',
              `${url} does not serve these bytes: ${problem}.`,
            ),
          );
      } else {
        diagnostics.push(
          diagnostic('REMOTE_UNVERIFIED', 'warning', `${url} was not checked against the bytes.`),
        );
      }
    }
    const change: ProjectExtensionChange = versionChanges
      ? formatChanges
        ? 'version-and-format'
        : 'version'
      : formatChanges
        ? 'format'
        : sourceChanges
          ? 'source'
          : url !== undefined && url !== current.url
            ? 'format'
            : 'none';
    drafts.push({
      id,
      change,
      from: Object.freeze({
        format: current.format,
        ...(current.sha256 ? {sha256: current.sha256} : {}),
        ...(current.version ? {version: current.version} : {}),
        source: current.source,
        execution: current.execution,
        capabilities: current.capabilities,
        dependencies: current.dependencies,
      }),
      to: Object.freeze({
        format: targetFormat,
        ...(toSha ? {sha256: toSha} : {}),
        ...(toVersion ? {version: toVersion} : {}),
        ...(url ? {url} : {}),
        source: toSource,
        ...targetRuntime,
        ...(candidate && reference ? {reference} : {}),
      }),
      apiChanges: Object.freeze(apiChanges),
      diagnostics,
    });
  }
  signal?.throwIfAborted();
  validatePlannedDependencies(state.payloads, drafts);
  const steps = drafts.map((step) =>
    Object.freeze({
      ...step,
      diagnostics: Object.freeze(step.diagnostics),
      blocked: step.diagnostics.some(({severity}) => severity === 'error'),
    }),
  );
  const plan: ProjectExtensionPlan = Object.freeze({
    input: await fingerprint(archive, project, state.payloads),
    steps: Object.freeze(steps),
    blocked: steps.some((step) => step.blocked),
  });
  candidatesOf.set(plan, candidates);
  return plan;
}

export interface ProjectExtensionUpgradeOptions extends ProjectExtensionPlanOptions {
  /** The form to store the code in. Defaults to `remote-cacheable`, loaded by the Loader. */
  readonly format?: Sb3SaveFormat | undefined;
  /**
   * IDs whose `suggestedReference` the person confirmed. Only these name the suggestion as their
   * reference; an unconfirmed suggestion is shown, never used.
   */
  readonly confirmedSuggestions?: readonly string[] | undefined;
  /**
   * IDs whose wider execution mode or new capabilities the person confirmed. Only these are
   * requested with `allowExecutionChange`; it is a request, not a grant: the host still asks its
   * trust provider before it runs the new code.
   */
  readonly allowExecutionChange?: readonly string[] | undefined;
  /** The execution mode the person chose, by ID, for releases published for both modes. */
  readonly execution?: Readonly<Record<string, ProjectExtension['execution']>> | undefined;
  /** Plan only these IDs, e.g. the ones the person left selected. Defaults to every extension. */
  readonly only?: readonly string[] | undefined;
}

export interface ProjectExtensionUpgrade {
  readonly id: string;
  readonly current: ProjectExtension;
  /** The request this extension was planned with, to plan it again on its own. */
  readonly request: ProjectExtensionRequest;
  readonly step: ProjectExtensionPlanStep;
  /** The step replaces the code with a verified, newer release. */
  readonly upgrade: boolean;
  /** Error codes that block this step; empty when it can be applied. */
  readonly blockedBy: readonly ProjectExtensionDiagnosticCode[];
  /** A header suggestion exists that the person has not confirmed. */
  readonly needsConfirmation: boolean;
  /**
   * The step is blocked only until the person confirms its wider execution mode or new
   * capabilities: plan again with this ID in `allowExecutionChange`.
   */
  readonly needsExecutionConfirmation: boolean;
  /**
   * The release runs in both modes and the project records none: plan again with the mode the
   * person chose for this ID in `execution`.
   */
  readonly needsExecutionChoice: boolean;
}

export interface ProjectExtensionUpgradePlan {
  readonly plan: ProjectExtensionPlan;
  readonly upgrades: readonly ProjectExtensionUpgrade[];
}

/**
 * Plan the newest compatible release (within `^installed`) of every extension the project uses,
 * for a one-click upgrade. Each extension is requested as `latest-compatible` in `format`; one whose source is
 * unknown names its header suggestion only if `confirmedSuggestions` lists it (or without asking when
 * `locatePublished` identified its code), and one that would
 * run unsandboxed or gain capabilities is requested so only if `allowExecutionChange` lists it.
 *
 * The result reports each extension's candidate or what blocks it. `applyProjectExtensionUpdate`
 * applies a plan only when nothing in it is blocked, so a host plans again with `only` set to
 * the extensions it will apply (for example those with `upgrade` and no `blockedBy`).
 */
export async function planProjectExtensionUpgrades(
  archive: ProjectArchive,
  project: ProjectDocument,
  {
    format = 'remote-cacheable',
    confirmedSuggestions = [],
    allowExecutionChange = [],
    execution = {},
    only,
    ...options
  }: ProjectExtensionUpgradeOptions = {},
): Promise<ProjectExtensionUpgradePlan> {
  const {fetch: fetchBytes = globalThis.fetch, signal, timeoutMs, locatePublished} = options;
  const extensions = await listProjectExtensions(archive, project, {
    fetch: fetchBytes,
    signal,
    timeoutMs,
    locatePublished,
  });
  for (const id of only ?? [])
    if (!extensions.some((extension) => extension.id === id))
      throw new ProjectExtensionError(`Extension ${id} is not used by this project.`, 'NOT_USED');
  const selected = extensions.filter((extension) => !only || only.includes(extension.id));
  const requests: Record<string, ProjectExtensionRequest> = {};
  for (const extension of selected) {
    const suggestion = extension.suggestedReference;
    requests[extension.id] = Object.freeze({
      version: 'latest-compatible',
      format,
      ...(suggestion &&
      (suggestion.basis === 'published-code' || confirmedSuggestions.includes(extension.id))
        ? {reference: suggestion.reference}
        : {}),
      ...(allowExecutionChange.includes(extension.id) ? {allowExecutionChange: true} : {}),
      ...(Object.hasOwn(execution, extension.id) ? {execution: execution[extension.id]} : {}),
    });
  }
  const plan = await planProjectExtensionUpdate(archive, project, requests, options);
  const upgrades = selected.map((current): ProjectExtensionUpgrade => {
    const step = plan.steps.find((item) => item.id === current.id)!;
    const request = requests[current.id]!;
    const installed = installedVersionOf(current, request);
    const blockedBy = [
      ...new Set(
        step.diagnostics.filter(({severity}) => severity === 'error').map(({code}) => code),
      ),
    ];
    return Object.freeze({
      id: current.id,
      current,
      request,
      step,
      upgrade:
        (step.change === 'version' || step.change === 'version-and-format') &&
        step.to.version !== undefined &&
        installed !== undefined &&
        gt(step.to.version, installed),
      blockedBy: Object.freeze(blockedBy),
      needsConfirmation:
        current.suggestedReference !== undefined && request.reference === undefined,
      needsExecutionConfirmation:
        !request.allowExecutionChange &&
        blockedBy.some((code) => code === 'EXECUTION_WIDENED' || code === 'CAPABILITIES_CHANGED'),
      needsExecutionChoice: blockedBy.includes('EXECUTION_UNRECORDED'),
    });
  });
  return Object.freeze({plan, upgrades: Object.freeze(upgrades)});
}

export interface ProjectExtensionApplyOptions {
  readonly capabilities?: Sb3SaveCapabilities | undefined;
  /** Used only to embed a reference whose bytes the plan did not already hold. */
  readonly fetch?: typeof fetch | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface ProjectExtensionUpdate {
  readonly archive: ProjectArchive;
  readonly project: Record<string, unknown>;
  readonly applied: readonly ProjectExtensionPlanStep[];
}

/**
 * Apply a plan to the input it was made for and return the new archive and project.
 *
 * Refused if the plan is blocked, was made for other input, or was not made by
 * `planProjectExtensionUpdate` in this process (its candidates are not serialized). A new version
 * replaces the code and its lock; a form change keeps both. The approval a host recorded for the
 * old digest does not cover the new one, because the digest is what it was recorded for.
 */
export async function applyProjectExtensionUpdate(
  archive: ProjectArchive,
  project: ProjectDocument,
  plan: ProjectExtensionPlan,
  {
    capabilities = sb3SaveCapabilities(),
    fetch: fetchBytes = globalThis.fetch,
    signal,
    timeoutMs = 30_000,
  }: ProjectExtensionApplyOptions = {},
): Promise<ProjectExtensionUpdate> {
  const candidates = candidatesOf.get(plan);
  if (!candidates)
    throw new ProjectExtensionError('This plan was not made here; plan again.', 'PLAN_UNKNOWN');
  if (plan.blocked) throw new ProjectExtensionError('The plan has blocked steps.', 'PLAN_BLOCKED');
  const state = await read(archive, project);
  if ((await fingerprint(archive, project, state.payloads)) !== plan.input)
    throw new ProjectExtensionError(
      'The project changed after the plan was made; plan again.',
      'PLAN_STALE',
    );
  const steps = plan.steps.filter((step) => step.change !== 'none');
  if (!steps.length)
    return Object.freeze({archive, project: {...project}, applied: Object.freeze([])});

  const nextArchive: Record<string, Uint8Array> = {...archive};
  const nextProject: Record<string, unknown> = {...project};
  const urls: Record<string, unknown> = isRecord(project.extensionURLs)
    ? {...project.extensionURLs}
    : {};
  const manifest = isRecord(project.turboWarpPlus) ? project.turboWarpPlus : undefined;
  let specs: Record<string, unknown>[] = Array.isArray(manifest?.extensions)
    ? (manifest.extensions as Record<string, unknown>[]).map((spec) => ({...spec}))
    : [];
  const locks = new Map(readLocks(archive).locks);
  const payloadById = new Map(state.payloads.map((payload) => [payload.id, payload]));
  const changes: Record<string, Sb3ExtensionFormatChange> = {};
  const required = new Set(steps.flatMap(({to}) => to.dependencies));

  for (const step of steps) {
    const payload = payloadById.get(step.id)!;
    const candidate = candidates.get(step.id);
    // What is applied is what was shown: the same bytes, digest and source.
    if (candidate && artifactSHA256(candidate.bytes) !== step.to.sha256)
      throw new ProjectExtensionError(
        `The candidate for ${step.id} is not the one the plan showed.`,
        'PLAN_MISMATCH',
      );
    if ((step.change === 'format' || step.change === 'source') && sameRuntime(step.from, step.to)) {
      // A selected legacy data extension can satisfy another step's dependency. Give it a
      // Manifest entry before conversion so the loader sees the whole plan together.
      if (payload.unpinned) {
        // From here on it is a pinned reference; the ordinary address must not stay beside it.
        delete urls[step.id];
        specs.push({
          id: step.id,
          source: {type: 'remote-cacheable', url: payload.url},
          execution: step.from.execution,
          sha256: step.to.sha256,
          capabilities: step.from.capabilities,
          dependencies: step.from.dependencies,
        });
      } else if (!payload.spec && required.has(step.id))
        specs.push({
          id: step.id,
          source: {type: 'embedded-data'},
          execution: step.from.execution,
          sha256: step.from.sha256,
          capabilities: step.from.capabilities,
          dependencies: step.from.dependencies,
        });
      changes[step.id] = {
        format: step.to.format,
        ...(step.to.url ? {url: step.to.url} : {}),
        ...(step.to.version ? {version: step.to.version} : {}),
      };
      // A reference that resolved to these very bytes is now their recorded source.
      if (candidate) locks.set(step.id, candidate.lock);
      continue;
    }
    if (!candidate)
      throw new ProjectExtensionError(
        `The candidate for ${step.id} is not the one the plan showed.`,
        'PLAN_MISMATCH',
      );
    // Write the new code as a data: carrier first; the form change below takes it where it goes.
    urls[step.id] = extensionDataUrl(candidate.bytes);
    if (payload.path) delete nextArchive[payload.path];
    const spec = {
      id: step.id,
      source: {type: 'embedded-data', ...(step.to.url ? {url: step.to.url} : {})},
      execution: step.to.execution,
      sha256: step.to.sha256,
      version: step.to.version,
      ...(payload.spec?.publisher === undefined ? {} : {publisher: payload.spec.publisher}),
      capabilities: step.to.capabilities,
      dependencies: step.to.dependencies,
    };
    const index = specs.findIndex((item) => item.id === step.id);
    if (index >= 0) specs[index] = spec;
    else specs = [...specs, spec];
    locks.set(step.id, candidate.lock);
    if (step.to.format !== 'embedded-data')
      changes[step.id] = {format: step.to.format, ...(step.to.url ? {url: step.to.url} : {})};
  }
  nextProject.extensionURLs = urls;
  if (specs.length)
    nextProject.turboWarpPlus = {
      ...(manifest ?? {}),
      schemaVersion: manifest?.schemaVersion ?? 1,
      extensions: specs,
    };
  if (locks.size) {
    const order = state.payloads.map((payload) => payload.id).filter((id) => locks.has(id));
    for (const id of locks.keys()) if (!order.includes(id)) order.push(id);
    nextArchive[extensionLocksEntry] = new TextEncoder().encode(
      `${JSON.stringify({formatVersion: 1, extensions: order.map((id) => ({id, artifactLock: locks.get(id)}))})}\n`,
    );
  }
  signal?.throwIfAborted();
  const converted = Object.keys(changes).length
    ? await convertSb3ExtensionFormats(nextArchive, nextProject, changes, {
        capabilities,
        fetch: fetchBytes,
        timeoutMs,
        ...(signal ? {signal} : {}),
      })
    : {archive: nextArchive, project: nextProject};
  // The result must read back as the plan said, including its runtime requirements.
  const check = await readSb3Extensions(converted.archive, converted.project);
  for (const step of steps) {
    const result = check.find((payload) => payload.id === step.id);
    if (
      !result ||
      result.format !== step.to.format ||
      result.sha256 !== step.to.sha256 ||
      result.spec?.version !== step.to.version ||
      !sameRuntime(step.to, {
        execution: result.spec?.execution ?? 'sandboxed',
        capabilities: result.spec?.capabilities ?? [],
        dependencies: result.spec?.dependencies ?? [],
      })
    )
      throw new ProjectExtensionError(
        `Extension ${step.id} did not end up as planned.`,
        'APPLY_MISMATCH',
      );
  }
  return Object.freeze({
    archive: Object.freeze({...converted.archive}),
    project: converted.project,
    applied: Object.freeze(steps),
  });
}
