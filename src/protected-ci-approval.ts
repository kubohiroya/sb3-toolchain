// SPDX-License-Identifier: MPL-2.0

import {createHash} from 'node:crypto';

import {discoverTests} from '@kubohiroya/turbowarp-plus-editor-test/test-discovery';
import {
  isExtensionDataUrl,
  readSb3ExtensionPayloadsUnhashed,
} from '@kubohiroya/turbowarp-sb3-save-format/extension-format';
import {parseDocument} from 'yaml';

import {assert} from './assert';
import {packageVersion} from './constants';
import {parseBoundedSb3Archive} from './extension-digest-inventory';
import {isObject} from './source-format';

const sha256Pattern = /^[a-f0-9]{64}$/u;
const revisionPattern = /^[a-f0-9]{40}$/u;
const extensionIdPattern = /^[a-zA-Z][a-zA-Z0-9]{0,63}$/u;
const artifactKeyPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/u;
const runIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/u;
const utcTimestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u;
const maxApprovalBytes = 64 * 1024;
const maxExtensions = 64;
const maxArtifactBytes = 16 * 1024 * 1024;
const maxTotalArtifactBytes = 256 * 1024 * 1024;

// These opcode prefixes are implemented directly by the pinned Scratch VM.
const coreOpcodePrefixes = new Set([
  'argument',
  'colour',
  'control',
  'data',
  'event',
  'looks',
  'math',
  'motion',
  'operator',
  'procedures',
  'sensing',
  'sound',
]);

export type ProtectedCiExecution = 'sandboxed' | 'unsandboxed' | 'builtin';

export interface VerifiedProtectedExtension {
  readonly id: string;
  readonly sha256: string;
  readonly execution: ProtectedCiExecution;
  readonly dependencies: readonly string[];
  readonly capabilities: readonly string[];
  /** Key in the protected host artifact store, not a path or URL. */
  readonly artifact: string;
}

export interface VerifiedProtectedApproval {
  readonly projectSha256: string;
  readonly editorRevision: string;
  readonly toolchainVersion: string;
  readonly isolationPolicySha256: string;
  readonly approvalSha256: string;
  readonly reviewer: string;
  readonly runId: string;
  readonly runAttempt: number;
  readonly approvedAt: string;
  readonly expiresAt: string;
  readonly extensions: readonly VerifiedProtectedExtension[];
}

export interface ProtectedCiInvocation {
  readonly runId: string;
  readonly runAttempt: number;
  readonly editorRevision: string;
  readonly isolationPolicySha256: string;
  readonly isolationVerified: true;
  readonly builtinExtensionIds: readonly string[];
}

/**
 * Internal host boundary. An adapter must authenticate the current CI run and reviewer,
 * attest the actual immutable guest image, installed Editor build, Node and Chromium as part
 * of the active isolation policy, and read only protected records and locally held artifacts. An SB3, an untrusted workflow, and CLI flags cannot provide this port.
 */
export interface ProtectedCiAuthority {
  readInvocation(): Promise<ProtectedCiInvocation | undefined>;
  readApproval(
    invocation: ProtectedCiInvocation,
  ): Promise<{readonly bytes: Uint8Array; readonly sha256: string} | undefined>;
  readArtifact(key: string): Promise<Uint8Array | undefined>;
  /** Bind a builtin ID and artifact key to its actual installed Editor implementation. */
  readBuiltinArtifact?(id: string, key: string): Promise<Uint8Array | undefined>;
}

export interface ProtectedCiPreflight {
  readonly approval: VerifiedProtectedApproval;
  readonly testAddresses: readonly string[];
  copyProjectArchive(): Uint8Array;
  copyExtensionArtifact(id: string): Uint8Array;
}

const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

function exactRecord(
  value: unknown,
  keys: readonly string[],
  label: string,
): Record<string, unknown> {
  assert(
    isObject(value) &&
      Object.keys(value).length === keys.length &&
      keys.every((key) => Object.hasOwn(value, key)),
    `Invalid fields in protected CI ${label}.`,
  );
  return value;
}

function match(value: unknown, pattern: RegExp, label: string): string {
  assert(typeof value === 'string' && pattern.test(value), `Invalid protected CI ${label}.`);
  return value;
}

function timestamp(value: unknown, label: string): string {
  const time = match(value, utcTimestampPattern, label);
  const parsed = Date.parse(time);
  const canonical = time.includes('.') ? time : time.replace(/Z$/u, '.000Z');
  assert(
    Number.isFinite(parsed) && new Date(parsed).toISOString() === canonical,
    `Invalid protected CI ${label}.`,
  );
  return time;
}

function uniqueIds(value: unknown, label: string): readonly string[] {
  assert(Array.isArray(value) && value.length <= maxExtensions, `Invalid protected CI ${label}.`);
  const ids = value.map((id: unknown) => match(id, extensionIdPattern, label));
  assert(new Set(ids).size === ids.length, `Duplicate ID in protected CI ${label}.`);
  return Object.freeze(ids);
}

function runAttempt(value: unknown): number {
  assert(
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0,
    'Invalid protected CI run attempt.',
  );
  return value;
}

function readApproval(bytes: Uint8Array, approvalSha256: string): VerifiedProtectedApproval {
  const text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);
  const json: unknown = JSON.parse(text);
  // JSON.parse accepts duplicate members. Check them on the original, syntax-checked bytes.
  const parsed = parseDocument(text, {schema: 'json', uniqueKeys: true, strict: true});
  assert(
    parsed.errors.length === 0,
    'Protected CI approval JSON has invalid or duplicate members.',
  );
  const approval = exactRecord(
    json,
    ['schemaVersion', 'project', 'runner', 'extensions', 'authorization'],
    'approval',
  );
  assert(approval.schemaVersion === 1, 'Unsupported protected CI approval schema version.');
  const project = exactRecord(approval.project, ['sha256'], 'project');
  const runner = exactRecord(
    approval.runner,
    ['editorRevision', 'toolchainVersion', 'isolationPolicySha256'],
    'runner',
  );
  const authorization = exactRecord(
    approval.authorization,
    ['reviewer', 'approvedAt', 'runId', 'runAttempt', 'expiresAt'],
    'authorization',
  );
  assert(
    typeof authorization.reviewer === 'string' &&
      authorization.reviewer.length > 0 &&
      authorization.reviewer.length <= 256 &&
      authorization.reviewer === authorization.reviewer.trim() &&
      !/[\u0000-\u001f\u007f]/u.test(authorization.reviewer),
    'Invalid protected CI reviewer.',
  );
  assert(
    typeof runner.toolchainVersion === 'string' && runner.toolchainVersion === packageVersion,
    'Protected CI approval does not match the running Toolchain version.',
  );
  assert(
    Array.isArray(approval.extensions) && approval.extensions.length <= maxExtensions,
    'Invalid protected CI extensions.',
  );
  const extensions = approval.extensions.map((value: unknown): VerifiedProtectedExtension => {
    const extension = exactRecord(
      value,
      ['id', 'sha256', 'execution', 'dependencies', 'capabilities', 'artifact'],
      'extension',
    );
    const id = match(extension.id, extensionIdPattern, 'extension ID');
    assert(
      !coreOpcodePrefixes.has(id),
      'A Scratch core opcode prefix cannot be approved as an extension.',
    );
    const {execution} = extension;
    assert(
      execution === 'sandboxed' || execution === 'unsandboxed' || execution === 'builtin',
      'Invalid protected CI extension execution mode.',
    );
    return Object.freeze({
      id,
      sha256: match(extension.sha256, sha256Pattern, 'extension SHA-256'),
      execution,
      dependencies: uniqueIds(extension.dependencies, 'dependencies'),
      capabilities: uniqueIds(extension.capabilities, 'capabilities'),
      artifact: match(extension.artifact, artifactKeyPattern, 'artifact key'),
    });
  });
  assert(
    new Set(extensions.map(({id}) => id)).size === extensions.length,
    'Duplicate protected CI extension.',
  );
  return Object.freeze({
    approvalSha256,
    projectSha256: match(project.sha256, sha256Pattern, 'project SHA-256'),
    editorRevision: match(runner.editorRevision, revisionPattern, 'Editor revision'),
    toolchainVersion: runner.toolchainVersion,
    isolationPolicySha256: match(
      runner.isolationPolicySha256,
      sha256Pattern,
      'isolation policy SHA-256',
    ),
    reviewer: authorization.reviewer,
    runId: match(authorization.runId, runIdPattern, 'run ID'),
    runAttempt: runAttempt(authorization.runAttempt),
    approvedAt: timestamp(authorization.approvedAt, 'approval timestamp'),
    expiresAt: timestamp(authorization.expiresAt, 'expiration timestamp'),
    extensions: Object.freeze(extensions),
  });
}

function checkTime(approval: VerifiedProtectedApproval): void {
  const now = Date.now();
  assert(
    Date.parse(approval.approvedAt) <= now,
    'Protected CI approval is scheduled in the future.',
  );
  assert(now < Date.parse(approval.expiresAt), 'Protected CI approval has expired.');
}

function checkExtensionGraph(extensions: Map<string, VerifiedProtectedExtension>): void {
  const visiting = new Set<string>();
  const visited = new Set<string>();
  function visit(id: string): void {
    if (visited.has(id)) return;
    assert(!visiting.has(id), `Cyclic protected CI extension dependency: ${id}.`);
    const extension = extensions.get(id);
    assert(extension, `Missing protected CI extension dependency: ${id}.`);
    visiting.add(id);
    extension.dependencies.forEach(visit);
    visiting.delete(id);
    visited.add(id);
  }
  extensions.forEach(({id}) => visit(id));
}

function requireDeclaredOpcodes(
  project: Record<string, unknown>,
  declared: ReadonlySet<string>,
): void {
  function checkOpcode(value: unknown): void {
    if (!isObject(value) || typeof value.opcode !== 'string') return;
    const separator = value.opcode.indexOf('_');
    if (separator < 1) return;
    const id = value.opcode.slice(0, separator);
    assert(
      coreOpcodePrefixes.has(id) || declared.has(id),
      'SB3 contains an unapproved extension opcode.',
    );
  }

  assert(Array.isArray(project.targets), 'SB3 must have project targets.');
  for (const target of project.targets as unknown[]) {
    assert(isObject(target) && isObject(target.blocks), 'Invalid SB3 target blocks.');
    assert(
      !Object.hasOwn(target, 'extensionURLs'),
      'Protected CI requires project-level extension declarations.',
    );
    Object.values(target.blocks).forEach(checkOpcode);
  }
  if (project.monitors !== undefined) {
    assert(Array.isArray(project.monitors), 'Invalid SB3 monitors.');
    project.monitors.forEach(checkOpcode);
  }
}

function checkProject(
  archive: Uint8Array,
  extensions: Map<string, VerifiedProtectedExtension>,
  builtinExtensionIds: readonly string[],
): readonly string[] {
  const {project, entries} = parseBoundedSb3Archive(archive);
  const declared = new Set(uniqueIds(project.extensions, 'SB3 extension declarations'));
  assert(
    declared.size === extensions.size && [...declared].every((id) => extensions.has(id)),
    'SB3 extension declarations do not match the protected CI approval.',
  );
  requireDeclaredOpcodes(project, declared);
  const testAddresses = discoverTests(project).tests.map(({address}) => address);
  assert(testAddresses.length > 0, 'No tests were found in this project.');
  assert(new Set(testAddresses).size === testAddresses.length, 'Duplicate SB3 test address.');

  const urls = project.extensionURLs ?? {};
  assert(isObject(urls), 'Invalid SB3 extension URLs.');
  for (const [id, value] of Object.entries(urls)) {
    assert(declared.has(id) && typeof value === 'string', 'SB3 has an unapproved extension URL.');
    if (isExtensionDataUrl(value)) continue;
    const url = new URL(value);
    assert(
      url.protocol === 'https:' && !url.username && !url.password && !url.hash,
      'SB3 has an unsupported extension URL.',
    );
  }

  const payloads = readSb3ExtensionPayloadsUnhashed(entries, project);
  const claimedPaths = new Set<string>();
  const byId = new Map(payloads.map((payload) => [payload.id, payload]));
  for (const payload of payloads) {
    assert(declared.has(payload.id), 'SB3 carries an unapproved extension.');
    if (payload.path !== undefined) {
      assert(!claimedPaths.has(payload.path), 'Multiple SB3 extensions name the same artifact.');
      claimedPaths.add(payload.path);
    }
  }
  for (const {id, sha256, execution, dependencies, capabilities} of extensions.values()) {
    const payload = byId.get(id);
    assert(
      (execution === 'builtin') === builtinExtensionIds.includes(id),
      `Protected CI builtin execution mode does not match the Editor for ${id}.`,
    );
    if (execution === 'builtin') {
      assert(
        !payload && !Object.hasOwn(urls, id),
        `SB3 tries to replace the Editor builtin ${id}.`,
      );
    }
    if (payload?.bytes !== undefined) {
      assert(
        digest(payload.bytes) === sha256,
        `SB3 extension bytes do not match the approval for ${id}.`,
      );
    }
    if (payload?.spec !== undefined) {
      const spec = payload.spec;
      assert(
        spec.sha256 === sha256 &&
          spec.execution === execution &&
          sameValues(spec.dependencies, dependencies) &&
          sameValues(spec.capabilities, capabilities),
        `SB3 extension metadata does not match the protected CI approval for ${id}.`,
      );
    }
  }
  return Object.freeze(testAddresses);
}

function sameValues(actual: readonly string[], approved: readonly string[]): boolean {
  return (
    actual.length === approved.length && actual.every((value, index) => value === approved[index])
  );
}

/**
 * Validate and snapshot a protected run's inputs. This preflight opens no browser, grants no
 * runtime authority, and uses no network or project-supplied artifact paths.
 */
export async function verifyProtectedCiApproval(
  projectArchive: Uint8Array,
  authority: ProtectedCiAuthority,
): Promise<ProtectedCiPreflight> {
  assert(
    projectArchive.byteLength > 0 && projectArchive.byteLength <= 64 * 1024 * 1024,
    'Invalid protected CI SB3 length.',
  );
  const archive = new Uint8Array(projectArchive);
  const attested = await authority.readInvocation();
  assert(
    attested?.isolationVerified === true,
    'Protected CI run or isolation could not be verified.',
  );
  const invocation: ProtectedCiInvocation = Object.freeze({
    runId: match(attested.runId, runIdPattern, 'current run ID'),
    runAttempt: runAttempt(attested.runAttempt),
    editorRevision: match(attested.editorRevision, revisionPattern, 'installed Editor revision'),
    isolationPolicySha256: match(
      attested.isolationPolicySha256,
      sha256Pattern,
      'active isolation policy SHA-256',
    ),
    isolationVerified: true,
    builtinExtensionIds: uniqueIds(attested.builtinExtensionIds, 'Editor builtin IDs'),
  });
  const receipt = await authority.readApproval(invocation);
  assert(receipt, 'No protected CI approval for this run.');
  const approvalSha256 = match(receipt.sha256, sha256Pattern, 'approval SHA-256');
  assert(
    receipt.bytes instanceof Uint8Array &&
      receipt.bytes.byteLength > 0 &&
      receipt.bytes.byteLength <= maxApprovalBytes,
    'Invalid protected CI approval byte length.',
  );
  const approvalBytes = new Uint8Array(receipt.bytes);
  assert(
    digest(approvalBytes) === approvalSha256,
    'Protected CI approval bytes do not match the protected record.',
  );
  const approval = readApproval(approvalBytes, approvalSha256);
  checkTime(approval);
  assert(
    approval.runId === invocation.runId && approval.runAttempt === invocation.runAttempt,
    'Protected CI approval belongs to another run or attempt.',
  );
  assert(
    approval.editorRevision === invocation.editorRevision,
    'Protected CI Editor revision does not match.',
  );
  assert(
    approval.isolationPolicySha256 === invocation.isolationPolicySha256,
    'Protected CI isolation policy does not match.',
  );
  assert(digest(archive) === approval.projectSha256, 'Protected CI SB3 SHA-256 does not match.');

  const extensions = new Map(approval.extensions.map((extension) => [extension.id, extension]));
  checkExtensionGraph(extensions);
  const testAddresses = checkProject(archive, extensions, invocation.builtinExtensionIds);

  const artifacts = new Map<string, Uint8Array>();
  let totalArtifactBytes = 0;
  for (const {id, artifact, sha256, execution} of extensions.values()) {
    const bytes =
      execution === 'builtin'
        ? await authority.readBuiltinArtifact?.(id, artifact)
        : await authority.readArtifact(artifact);
    assert(
      bytes instanceof Uint8Array && bytes.byteLength > 0 && bytes.byteLength <= maxArtifactBytes,
      `Missing or invalid protected CI artifact for ${id}.`,
    );
    totalArtifactBytes += bytes.byteLength;
    assert(
      totalArtifactBytes <= maxTotalArtifactBytes,
      'Protected CI artifacts exceed the total size limit.',
    );
    const held = new Uint8Array(bytes);
    assert(digest(held) === sha256, `Protected CI artifact SHA-256 does not match for ${id}.`);
    artifacts.set(id, held);
  }
  checkTime(approval);
  return Object.freeze({
    approval,
    testAddresses,
    copyProjectArchive: () => archive.slice(),
    copyExtensionArtifact(id: string) {
      const artifact = artifacts.get(id);
      assert(artifact, 'Unknown protected CI extension artifact.');
      return artifact.slice();
    },
  });
}
