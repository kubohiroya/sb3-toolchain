// SPDX-License-Identifier: MPL-2.0
import {
  API_MANIFEST,
  DISTRIBUTION_DESCRIPTOR,
  DistributionError,
  EXACT_VERSION,
  NPM_PACKAGE,
  assertDistributionApi,
  assertDistributionPackage,
  parseExtensionDistribution,
  type DistributionArtifact,
  type ExtensionDistribution,
} from '@kubohiroya/turbowarp-extension-manifest/distribution';
import {COMPOSITE_BUNDLE_LICENSE} from './bundle-header';
import {indexNpmDistribution, readBounded} from './distribution-archive';
export {lockPublishedExtension, validateExtensionArtifactLock} from './extension-artifact-lock';
export type {ExtensionArtifactLock} from './extension-artifact-lock';

const METADATA_BYTES = 256 * 1024;
const API_BYTES = 1024 * 1024;
/** What a project can hold (`maxExtensionBytes` in the save format): anything smaller is updatable. */
const BUNDLE_BYTES = 16 * 1024 * 1024;
const TARBALL_BYTES = 16 * 1024 * 1024;
const TAR_BYTES = 48 * 1024 * 1024;
const NPM_DIST_TAG = /^[A-Za-z][A-Za-z0-9._-]{0,127}$/u;
const REGISTRY = 'https://registry.npmjs.org';
const decoder = new TextDecoder('utf-8', {fatal: true});
const REPOSITORY_URL = /^https:\/\/github\.com\/([\w-]+)\/([\w.-]+)\/?$/u;
const RELEASE_URL = /^https:\/\/github\.com\/([\w-]+)\/([\w.-]+)\/releases\/tag\/([\w.+-]+)\/?$/u;

export type ReleaseAssetReceipt = Readonly<{id: number; name: string; sha256: string}>;

export type PublishedExtensionSource =
  | Readonly<{provider: 'npm'; package: string; version: string; integrity: string}>
  | Readonly<{
      provider: 'github';
      repository: string;
      tag: string;
      commit: string;
      releaseID: number;
      descriptorSHA256: string;
      assets: Readonly<{
        descriptor: ReleaseAssetReceipt;
        bundle: ReleaseAssetReceipt;
        api: ReleaseAssetReceipt;
      }>;
    }>;

export interface PublishedExtension {
  readonly distribution: ExtensionDistribution;
  readonly source: PublishedExtensionSource;
  readonly sourceURL?: string;
  /** Names of the scripts directly in `dist/`. Only an npm archive lists them. */
  readonly scripts?: readonly string[];
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly apiBytes: Uint8Array<ArrayBuffer>;
  readonly measurements: Readonly<{
    downloadBytes: number;
    expandedBytes: number;
    cacheBytes: 0;
    temporaryDiskBytes: 0;
  }>;
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function json(bytes: Uint8Array, limit: number): unknown {
  if (bytes.length > limit)
    throw new DistributionError('SIZE_LIMIT', 'The distribution metadata is too large');
  try {
    return JSON.parse(decoder.decode(bytes)) as unknown;
  } catch (cause) {
    throw new DistributionError('INVALID_JSON', 'Invalid distribution JSON', {cause});
  }
}

async function hash(bytes: Uint8Array<ArrayBuffer>, algorithm: 'SHA-256' | 'SHA-512') {
  return new Uint8Array(await crypto.subtle.digest(algorithm, bytes));
}

async function sha256(bytes: Uint8Array<ArrayBuffer>) {
  return Array.from(await hash(bytes, 'SHA-256'), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}

async function verify(
  bytes: Uint8Array<ArrayBuffer>,
  artifact: DistributionArtifact,
  limit: number,
) {
  if (artifact.size > limit)
    throw new DistributionError(
      'SIZE_LIMIT',
      `${artifact.file} is ${artifact.size} bytes, over the ${limit} byte limit`,
    );
  if (bytes.length !== artifact.size || (await sha256(bytes)) !== artifact.sha256) {
    throw new DistributionError(
      'ARTIFACT_MISMATCH',
      'File size or SHA-256 does not match: ' + artifact.file,
    );
  }
  return bytes;
}

function getAssetReceipt(release: Record<string, unknown>, filename: string) {
  const assets = Array.isArray(release.assets) ? release.assets.map(object) : [];
  const matches = assets.filter((asset) => asset.name === filename);
  const {id, digest} = matches[0] ?? {};
  if (
    matches.length !== 1 ||
    matches[0]?.state !== 'uploaded' ||
    !positiveID(id) ||
    typeof digest !== 'string' ||
    !/^sha256:[a-f0-9]{64}$/u.test(digest)
  ) {
    throw new DistributionError(
      'MISSING_RELEASE_ASSET',
      'The release does not provide a unique hashed asset: ' + filename,
    );
  }
  return Object.freeze({id, name: filename, sha256: digest.slice(7)});
}

function positiveID(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function assertUnchanged(ok: boolean) {
  if (!ok)
    throw new DistributionError(
      'SOURCE_CHANGED',
      'The published extension source no longer matches the receipt',
    );
}

function sameAsset(observed: ReleaseAssetReceipt, expected: ReleaseAssetReceipt) {
  return (
    observed.id === expected.id &&
    observed.name === expected.name &&
    observed.sha256 === expected.sha256
  );
}

function validateBundle(distribution: ExtensionDistribution, bytes: Uint8Array) {
  // The sample can end mid-character. Keep any unfinished bytes local to this inspection.
  const headerDecoder = new TextDecoder('utf-8', {fatal: true});
  const lines = headerDecoder.decode(bytes.subarray(0, 4096), {stream: true}).split(/\r?\n/u);
  const headers = new Map<string, string>();
  for (const line of lines) {
    if (!/^\/\/ /u.test(line)) break;
    const match = /^\/\/ (Name|ID|License): (.+)$/u.exec(line);
    if (!match) continue;
    const key = match[1]!;
    const value = match[2]!;
    if (headers.has(key))
      throw new DistributionError('BUNDLE_MISMATCH', 'Duplicate TurboWarp bundle metadata');
    headers.set(key, value);
  }
  // A composite bundle defers its License header to each member's notice; the descriptor's
  // license, which must equal package.json's, is then the authority. ID and Name must still match.
  const license = headers.get('License');
  if (
    headers.get('ID') !== distribution.id ||
    headers.get('Name') !== distribution.name ||
    (license !== distribution.license && license !== COMPOSITE_BUNDLE_LICENSE)
  ) {
    throw new DistributionError(
      'BUNDLE_MISMATCH',
      'The TurboWarp bundle metadata does not match the distribution',
    );
  }
}

function stableReleaseTag(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 128) return false;
  const version = value.replace(/^v/u, '');
  return EXACT_VERSION.test(version) && !version.split('+')[0]!.includes('-');
}

function parseReference(reference: string) {
  const value = reference.trim();
  if (value.length <= 512) {
    const release = RELEASE_URL.exec(value);
    if (
      release &&
      release[2] !== '.' &&
      release[2] !== '..' &&
      EXACT_VERSION.test(release[3]!.replace(/^v/u, ''))
    ) {
      return {
        provider: 'github' as const,
        repository: release[1]! + '/' + release[2]!,
        version: release[3]!,
      };
    }
    const repository = REPOSITORY_URL.exec(value);
    if (repository && repository[2] !== '.' && repository[2] !== '..') {
      return {
        provider: 'github' as const,
        repository: repository[1]! + '/' + repository[2]!,
        version: undefined,
      };
    }
    const start = value.startsWith('npm:') ? 4 : 0;
    const split = value.lastIndexOf('@');
    const packageName = split > start ? value.slice(start, split) : value.slice(start);
    const version = split > start ? value.slice(split + 1) : 'latest';
    if (
      packageName.length <= 214 &&
      version.length <= 128 &&
      NPM_PACKAGE.test(packageName) &&
      (split > start || !EXACT_VERSION.test(packageName)) &&
      (EXACT_VERSION.test(version) || NPM_DIST_TAG.test(version))
    ) {
      return {provider: 'npm' as const, packageName, version};
    }
  }
  throw new DistributionError(
    'INVALID_REFERENCE',
    'Enter an npm package with a version or tag, a GitHub Release tag URL, or a GitHub repository URL',
  );
}

/** Resolve and verify a published extension without executing any package code. */
export async function resolvePublishedExtension(
  reference: string,
  {
    fetchImpl = globalThis.fetch,
    signal,
    expectedSource,
  }: {
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
    /** Lock from a prior successful resolution, not from author-supplied metadata. */
    expectedSource?: PublishedExtensionSource;
  } = {},
): Promise<PublishedExtension> {
  const selected = parseReference(reference);
  if (expectedSource) assertUnchanged(selected.provider === expectedSource.provider);
  const deadline = AbortSignal.timeout(45_000);
  const operation = signal ? AbortSignal.any([signal, deadline]) : deadline;
  let downloadBytes = 0;
  let expandedBytes = 0;
  const get = async (url: string, limit: number) => {
    try {
      const response = await fetchImpl(url, {
        credentials: 'omit',
        redirect: 'error',
        signal: operation,
      });
      if (!response.ok)
        throw new DistributionError(
          'HTTP_ERROR',
          'Distribution request returned HTTP ' + response.status,
        );
      const bytes = await readBounded(response.body, limit, operation);
      downloadBytes += bytes.length;
      return bytes;
    } catch (cause) {
      if (cause instanceof DistributionError) throw cause;
      throw new DistributionError('FETCH_FAILED', 'Could not fetch the published distribution', {
        cause,
      });
    }
  };
  const getJSON = async (url: string) =>
    object(json(await get(url, METADATA_BYTES), METADATA_BYTES));
  let distribution: ExtensionDistribution;
  let source: PublishedExtensionSource;
  let sourceURL: string | undefined;
  let scripts: readonly string[] | undefined;
  let bundle: Uint8Array<ArrayBuffer>;
  let api: Uint8Array<ArrayBuffer>;
  if (selected.provider === 'npm') {
    const {packageName, version: selector} = selected;
    const expected = expectedSource?.provider === 'npm' ? expectedSource : undefined;
    const exact = EXACT_VERSION.test(selector);
    if (expected)
      assertUnchanged(
        expected.package === packageName && (!exact || expected.version === selector),
      );
    const metadata = await getJSON(
      REGISTRY + '/' + encodeURIComponent(packageName) + '/' + encodeURIComponent(selector),
    );
    const version = metadata.version;
    const dist = object(metadata.dist);
    const integrity = dist.integrity;
    const tarball = dist.tarball;
    if (
      metadata.name !== packageName ||
      typeof version !== 'string' ||
      version.length > 128 ||
      !EXACT_VERSION.test(version) ||
      (exact && selector !== version) ||
      typeof integrity !== 'string' ||
      !/^sha512-[A-Za-z0-9+/]{86}==$/u.test(integrity) ||
      typeof tarball !== 'string'
    ) {
      throw new DistributionError('NPM_METADATA', 'Unexpected npm version metadata');
    }
    let url: URL;
    let path: string;
    try {
      url = new URL(tarball);
      path = decodeURIComponent(url.pathname);
    } catch (cause) {
      throw new DistributionError('NPM_METADATA', 'Invalid npm tarball address', {cause});
    }
    const expectedPath =
      '/' + packageName + '/-/' + packageName.split('/').at(-1) + '-' + version + '.tgz';
    if (
      url.origin !== REGISTRY ||
      path !== expectedPath ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      throw new DistributionError('NPM_METADATA', 'Unexpected npm tarball address');
    }
    if (expected) assertUnchanged(expected.version === version && expected.integrity === integrity);
    const compressed = await get(url.href, TARBALL_BYTES);
    if (
      'sha512-' + btoa(String.fromCharCode(...(await hash(compressed, 'SHA-512')))) !==
      integrity
    ) {
      throw new DistributionError('ARCHIVE_INTEGRITY', 'The npm tarball integrity does not match');
    }
    const tar = new Blob([compressed])
      .stream()
      .pipeThrough(new DecompressionStream('gzip'), {signal: operation});
    const expanded = await readBounded(tar, TAR_BYTES, operation);
    expandedBytes = expanded.length;
    const entries = indexNpmDistribution(expanded);
    const read = (file: string) => {
      const bytes = entries.get('package/' + file);
      if (!bytes)
        throw new DistributionError('MISSING_ARTIFACT', 'Missing npm distribution file: ' + file);
      return bytes;
    };
    const pkg = object(json(read('package.json'), METADATA_BYTES));
    distribution = parseExtensionDistribution(
      json(read('dist/' + DISTRIBUTION_DESCRIPTOR), METADATA_BYTES),
    );
    if (distribution.package !== packageName || distribution.version !== version) {
      throw new DistributionError(
        'NPM_METADATA',
        'The npm package and distribution metadata do not agree',
      );
    }
    try {
      assertDistributionPackage(distribution, pkg);
    } catch (cause) {
      throw new DistributionError(
        'NPM_METADATA',
        'The npm package and distribution metadata do not agree',
        {
          cause,
        },
      );
    }
    bundle = read('dist/' + distribution.bundle.file);
    scripts = [...entries.keys()].flatMap((file) =>
      file.startsWith('package/dist/') && file.endsWith('.js')
        ? [file.slice('package/dist/'.length)]
        : [],
    );
    api = read('dist/' + API_MANIFEST);
    source = {provider: 'npm', package: packageName, version, integrity};
  } else {
    const {repository, version} = selected;
    const expected = expectedSource?.provider === 'github' ? expectedSource : undefined;
    if (expected)
      assertUnchanged(
        expected.repository === repository && (version === undefined || expected.tag === version),
      );
    const root = 'https://api.github.com/repos/' + repository;
    // Resolve only through GitHub itself. Never infer mappings from a README or repository metadata.
    const latest = version === undefined ? await getJSON(root + '/releases/latest') : undefined;
    let tag: string;
    if (version === undefined) {
      if (
        !latest ||
        latest.draft !== false ||
        latest.prerelease !== false ||
        !stableReleaseTag(latest.tag_name)
      )
        throw new DistributionError(
          'RELEASE_METADATA',
          'The repository has no published stable extension Release',
        );
      tag = latest.tag_name;
    } else {
      tag = version;
    }
    if (expected) assertUnchanged(expected.tag === tag);
    const [release, ref] = await Promise.all([
      latest ?? getJSON(root + '/releases/tags/' + encodeURIComponent(tag)),
      getJSON(root + '/git/ref/tags/' + encodeURIComponent(tag)),
    ]);
    const target = object(ref.object);
    const objectID = /^[a-f0-9]{40}$/u;
    if (
      ref.ref !== 'refs/tags/' + tag ||
      typeof target.sha !== 'string' ||
      !objectID.test(target.sha)
    ) {
      throw new DistributionError('RELEASE_METADATA', 'The GitHub Release tag is invalid');
    }
    const tagged =
      target.type === 'tag'
        ? object((await getJSON(root + '/git/tags/' + target.sha)).object)
        : target;
    const commit = tagged.type === 'commit' ? tagged.sha : null;
    if (
      release.tag_name !== tag ||
      release.draft !== false ||
      !positiveID(release.id) ||
      typeof commit !== 'string' ||
      !objectID.test(commit)
    ) {
      throw new DistributionError('RELEASE_METADATA', 'The GitHub Release or commit is invalid');
    }
    // Release downloads redirect to a host without CORS. Read the immutable commit and require
    // the digests published for all three release assets to match the bytes served from it.
    const rawRoot = 'https://raw.githubusercontent.com/' + repository + '/' + commit + '/dist/';
    const descriptorAsset = getAssetReceipt(release, DISTRIBUTION_DESCRIPTOR);
    const descriptorSHA256 = descriptorAsset.sha256;
    if (expected)
      assertUnchanged(
        expected.commit === commit &&
          expected.releaseID === release.id &&
          expected.descriptorSHA256 === descriptorSHA256 &&
          sameAsset(descriptorAsset, expected.assets.descriptor),
      );
    const descriptorBytes = await get(rawRoot + DISTRIBUTION_DESCRIPTOR, METADATA_BYTES);
    if ((await sha256(descriptorBytes)) !== descriptorSHA256) {
      throw new DistributionError(
        'RELEASE_METADATA',
        'Distribution descriptor does not match the Release asset',
      );
    }
    distribution = parseExtensionDistribution(json(descriptorBytes, METADATA_BYTES));
    const bundleAsset = getAssetReceipt(release, distribution.bundle.file);
    const apiAsset = getAssetReceipt(release, API_MANIFEST);
    if (
      (tag !== distribution.version && tag !== 'v' + distribution.version) ||
      bundleAsset.sha256 !== distribution.bundle.sha256 ||
      apiAsset.sha256 !== distribution.api.sha256 ||
      new Set([descriptorAsset.id, bundleAsset.id, apiAsset.id]).size !== 3
    ) {
      throw new DistributionError(
        'RELEASE_METADATA',
        'Release version or asset digests do not match the distribution',
      );
    }
    if (expected)
      assertUnchanged(
        sameAsset(bundleAsset, expected.assets.bundle) && sameAsset(apiAsset, expected.assets.api),
      );
    if (distribution.bundle.size > BUNDLE_BYTES || distribution.api.size > API_BYTES) {
      throw new DistributionError(
        'SIZE_LIMIT',
        'The GitHub Release exceeds the supported artifact sizes',
      );
    }
    [bundle, api] = await Promise.all([
      get(rawRoot + distribution.bundle.file, distribution.bundle.size),
      get(rawRoot + API_MANIFEST, distribution.api.size),
    ]);
    source = {
      provider: 'github',
      repository,
      tag,
      commit,
      releaseID: release.id,
      descriptorSHA256,
      assets: Object.freeze({descriptor: descriptorAsset, bundle: bundleAsset, api: apiAsset}),
    };
    sourceURL = rawRoot + distribution.bundle.file;
  }
  await Promise.all([
    verify(bundle, distribution.bundle, BUNDLE_BYTES),
    verify(api, distribution.api, API_BYTES),
  ]);
  assertDistributionApi(distribution, json(api, API_BYTES));
  validateBundle(distribution, bundle);
  operation.throwIfAborted();
  return Object.freeze({
    distribution,
    source: Object.freeze(source),
    ...(sourceURL ? {sourceURL} : {}),
    ...(scripts ? {scripts: Object.freeze(scripts)} : {}),
    bytes: bundle,
    apiBytes: api,
    measurements: Object.freeze({
      downloadBytes,
      expandedBytes,
      cacheBytes: 0,
      temporaryDiskBytes: 0,
    }),
  });
}

/** One stable published version and the exact reference that resolves it. */
export type PublishedExtensionVersion = Readonly<{version: string; reference: string}>;

const PACKUMENT_BYTES = 8 * 1024 * 1024;
const RELEASE_PAGES = 10;

/**
 * List the stable versions a reference's source publishes, each with the exact reference that
 * resolves it: npm versions from the registry, or GitHub Releases that are neither drafts nor
 * prereleases. A version in a reference is ignored; the package or repository is what is listed.
 * Nothing here is verified as an extension: resolve the chosen reference to verify it.
 */
export async function listPublishedExtensionVersions(
  reference: string,
  {fetchImpl = globalThis.fetch, signal}: {fetchImpl?: typeof fetch; signal?: AbortSignal} = {},
): Promise<readonly PublishedExtensionVersion[]> {
  const selected = parseReference(reference);
  const deadline = AbortSignal.timeout(45_000);
  const operation = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const getJSON = async (url: string, limit: number, accept?: string): Promise<unknown> => {
    let bytes: Uint8Array;
    try {
      const response = await fetchImpl(url, {
        credentials: 'omit',
        redirect: 'error',
        signal: operation,
        ...(accept ? {headers: {accept}} : {}),
      });
      if (!response.ok)
        throw new DistributionError(
          'HTTP_ERROR',
          'Distribution request returned HTTP ' + response.status,
        );
      bytes = await readBounded(response.body, limit, operation);
    } catch (cause) {
      if (cause instanceof DistributionError) throw cause;
      throw new DistributionError('FETCH_FAILED', 'Could not list the published versions', {
        cause,
      });
    }
    return json(bytes, limit);
  };
  const stable = (version: string) =>
    version.length <= 128 && EXACT_VERSION.test(version) && !version.split('+')[0]!.includes('-');
  const found: PublishedExtensionVersion[] = [];
  if (selected.provider === 'npm') {
    const {packageName} = selected;
    const packument = object(
      await getJSON(
        REGISTRY + '/' + encodeURIComponent(packageName),
        PACKUMENT_BYTES,
        'application/vnd.npm.install-v1+json',
      ),
    );
    if (packument.name !== packageName)
      throw new DistributionError('NPM_METADATA', 'Unexpected npm package metadata');
    for (const version of Object.keys(object(packument.versions)))
      if (stable(version)) found.push({version, reference: packageName + '@' + version});
  } else {
    const {repository} = selected;
    for (let page = 1; page <= RELEASE_PAGES; page += 1) {
      const releases = await getJSON(
        'https://api.github.com/repos/' + repository + '/releases?per_page=100&page=' + page,
        METADATA_BYTES * 16,
      );
      if (!Array.isArray(releases))
        throw new DistributionError('RELEASE_METADATA', 'Unexpected GitHub Releases metadata');
      for (const release of releases.map(object)) {
        const tag = release.tag_name;
        if (release.draft !== false || release.prerelease !== false || !stableReleaseTag(tag))
          continue;
        found.push({
          version: tag.replace(/^v/u, ''),
          reference: 'https://github.com/' + repository + '/releases/tag/' + tag,
        });
      }
      if (releases.length < 100) break;
    }
  }
  return Object.freeze(found);
}
