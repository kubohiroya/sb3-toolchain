// SPDX-License-Identifier: MPL-2.0

import {createHash, generateKeyPairSync, sign} from 'node:crypto';

import {strToU8, zipSync} from 'fflate';
import {expect, test, vi} from 'vitest';

import {packageVersion} from '../src/constants';
import {
  verifyProtectedCiApproval,
  type ProtectedCiAuthority,
  type ProtectedCiExecution,
  type ProtectedCiInvocation,
} from '../src/protected-ci-approval';
import {prepareProtectedCiRunVerification} from '../src/protected-ci-outcome';
import {createProtectedCiSignedApprovalReader} from '../src/protected-ci-signed-approval';

const revision = 'a'.repeat(40);
const policyHash = 'b'.repeat(64);
const testId = 'kubohiroyatest';
const testPath = 'extensions/turbowarp-test.js';
const testBytes = strToU8('// fixed test extension');
const legacyBytes = strToU8('// fixed legacy extension');
const builtinBytes = strToU8('// measured builtin Editor module');
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const offsetTimestamp = (milliseconds: number) => new Date(Date.now() + milliseconds).toISOString();

function authorization() {
  return {
    reviewer: 'ci-maintainer',
    approvedAt: offsetTimestamp(-60_000),
    expiresAt: offsetTimestamp(60_000),
    runId: 'ci-774',
    runAttempt: 2,
  };
}

function extension(id: string, bytes: Uint8Array, execution: ProtectedCiExecution) {
  return {
    id,
    sha256: digest(bytes),
    execution,
    dependencies: [] as string[],
    capabilities: [] as string[],
    artifact: `${id}.js`,
  };
}

function fixture() {
  const subject = {
    extensions: [testId, 'LegacyCounter', 'translate'],
    extensionURLs: {LegacyCounter: 'https://typescript-extension.invalid/reviewed.js'},
    turboWarpPlus: {
      schemaVersion: 1,
      extensions: [
        {
          id: testId,
          sha256: digest(testBytes),
          execution: 'unsandboxed',
          capabilities: ['runtime'],
          dependencies: [],
          source: {type: 'embedded-file', path: testPath},
        },
      ],
    },
    targets: [
      {
        isStage: true,
        name: 'Stage',
        blocks: {
          hat: {
            opcode: 'kubohiroyatest_whentest',
            topLevel: true,
            inputs: {NAME: [1, [10, 'test']]},
          },
          builtin: {opcode: 'translate_getTranslate'},
          legacy: {opcode: 'LegacyCounter_read'},
        },
      },
    ],
  };
  const archive = () =>
    zipSync({'project.json': strToU8(JSON.stringify(subject)), [testPath]: testBytes});
  const record = {
    schemaVersion: 1,
    project: {sha256: digest(archive())},
    runner: {
      editorRevision: revision,
      toolchainVersion: packageVersion,
      isolationPolicySha256: policyHash,
    },
    authorization: authorization(),
    extensions: [
      {...extension(testId, testBytes, 'unsandboxed'), capabilities: ['runtime']},
      extension('LegacyCounter', legacyBytes, 'sandboxed'),
      extension('translate', builtinBytes, 'builtin'),
    ],
  };
  let invocation: ProtectedCiInvocation | undefined = {
    runId: 'ci-774',
    runAttempt: 2,
    editorRevision: revision,
    isolationPolicySha256: policyHash,
    isolationVerified: true,
    builtinExtensionIds: ['translate'],
  };
  let raw: Uint8Array | undefined;
  let receiptDigest: string | undefined;
  const stored = new Map([
    [`${testId}.js`, testBytes.slice()],
    ['LegacyCounter.js', legacyBytes.slice()],
  ]);
  const readArtifact = vi.fn(async (key: string) => stored.get(key));
  const readBuiltinArtifact = vi.fn(async (id: string, key: string) =>
    id === 'translate' && key === 'translate.js' ? builtinBytes : undefined,
  );
  const authority: ProtectedCiAuthority = {
    readInvocation: async () => invocation,
    readApproval: vi.fn(async () => {
      const bytes = raw ?? strToU8(JSON.stringify(record));
      return {bytes, sha256: receiptDigest ?? digest(bytes)};
    }),
    readArtifact,
    readBuiltinArtifact,
  };
  return {
    subject,
    archive,
    record,
    authority,
    stored,
    readArtifact,
    readBuiltinArtifact,
    get invocation() {
      return invocation!;
    },
    set invocation(value) {
      invocation = value;
    },
    removeInvocation() {
      invocation = undefined;
    },
    setRaw(value: Uint8Array) {
      raw = value;
    },
    setDigest(value: string) {
      receiptDigest = value;
    },
    bindProject() {
      record.project.sha256 = digest(archive());
    },
  };
}

test('binds protected approval to the exact inputs and returns independent snapshots', async () => {
  const f = fixture();
  const archive = f.archive();
  const pending = verifyProtectedCiApproval(archive, f.authority);
  archive.fill(0);
  const verified = await pending;
  expect(verified.approval).toMatchObject({
    projectSha256: digest(f.archive()),
    editorRevision: revision,
    toolchainVersion: packageVersion,
    isolationPolicySha256: policyHash,
    approvalSha256: digest(strToU8(JSON.stringify(f.record))),
    runId: 'ci-774',
    runAttempt: 2,
    reviewer: 'ci-maintainer',
  });
  expect(verified.approval.extensions).toEqual(f.record.extensions);
  expect(verified.testAddresses).toEqual(['Stage/hat']);
  expect(Object.isFrozen(verified.testAddresses)).toBe(true);
  expect(Object.isFrozen(verified.approval.extensions[0].capabilities)).toBe(true);
  expect(verified.copyProjectArchive()).toEqual(f.archive());
  verified.copyProjectArchive().fill(0);
  f.stored.get('LegacyCounter.js')!.fill(0);
  verified.copyExtensionArtifact('LegacyCounter').fill(0);
  expect(verified.copyExtensionArtifact('LegacyCounter')).toEqual(legacyBytes);
  expect(verified.copyProjectArchive()).toEqual(f.archive());
  expect(f.readArtifact.mock.calls).toEqual([[`${testId}.js`], ['LegacyCounter.js']]);
  expect(f.readBuiltinArtifact.mock.calls).toEqual([['translate', 'translate.js']]);
  expect(() => verified.copyExtensionArtifact('unapproved')).toThrow(/unknown/i);
});

test.each([
  [
    'unsupported schema',
    (f: ReturnType<typeof fixture>) => {
      f.record.schemaVersion = 2;
    },
    /schema version/,
  ],
  [
    'another run',
    (f: ReturnType<typeof fixture>) => {
      f.record.authorization.runId = 'other';
    },
    /run or attempt/,
  ],
  [
    'another attempt',
    (f: ReturnType<typeof fixture>) => {
      f.record.authorization.runAttempt = 3;
    },
    /run or attempt/,
  ],
  [
    'expired record',
    (f: ReturnType<typeof fixture>) => {
      f.record.authorization.expiresAt = offsetTimestamp(-1_000);
    },
    /expired/,
  ],
  [
    'future approval',
    (f: ReturnType<typeof fixture>) => {
      f.record.authorization.approvedAt = offsetTimestamp(30_000);
    },
    /future/,
  ],
  [
    'invalid calendar date',
    (f: ReturnType<typeof fixture>) => {
      f.record.authorization.approvedAt = '2026-02-30T00:00:00Z';
    },
    /timestamp/,
  ],
  [
    'another Editor',
    (f: ReturnType<typeof fixture>) => {
      f.record.runner.editorRevision = 'd'.repeat(40);
    },
    /Editor revision/,
  ],
  [
    'another Toolchain',
    (f: ReturnType<typeof fixture>) => {
      f.record.runner.toolchainVersion = '0.0.0';
    },
    /Toolchain version/,
  ],
  [
    'changed policy',
    (f: ReturnType<typeof fixture>) => {
      f.record.runner.isolationPolicySha256 = 'c'.repeat(64);
    },
    /isolation policy/,
  ],
  [
    'different project',
    (f: ReturnType<typeof fixture>) => {
      f.record.project.sha256 = 'd'.repeat(64);
    },
    /SB3 SHA-256/,
  ],
  [
    'changed approval bytes',
    (f: ReturnType<typeof fixture>) => {
      f.setDigest('f'.repeat(64));
    },
    /approval bytes/,
  ],
  [
    'path instead of artifact key',
    (f: ReturnType<typeof fixture>) => {
      f.record.extensions[0].artifact = '../test.js';
    },
    /artifact key/,
  ],
  [
    'unknown execution mode',
    (f: ReturnType<typeof fixture>) => {
      Object.assign(f.record.extensions[0], {execution: 'default'});
    },
    /execution mode/,
  ],
  [
    'repeated capability',
    (f: ReturnType<typeof fixture>) => {
      f.record.extensions[0].capabilities.push('runtime');
    },
    /duplicate id/i,
  ],
  [
    'repeated extension',
    (f: ReturnType<typeof fixture>) => {
      f.record.extensions.push(f.record.extensions[0]);
    },
    /duplicate protected ci extension/i,
  ],
  [
    'duplicate escaped JSON field',
    (f: ReturnType<typeof fixture>) => {
      f.setRaw(
        strToU8(
          JSON.stringify(f.record).replace(
            '{"schemaVersion":1,',
            '{"schemaVersion":1,"\\u0073chemaVersion":1,',
          ),
        ),
      );
    },
    /duplicate members/,
  ],
  [
    'additional approval field',
    (f: ReturnType<typeof fixture>) => {
      f.setRaw(strToU8(JSON.stringify({...f.record, fromProject: true})));
    },
    /Invalid fields/,
  ],
])('rejects %s before requesting any execution artifact', async (_scenario, alter, error) => {
  const f = fixture();
  alter(f);
  await expect(verifyProtectedCiApproval(f.archive(), f.authority)).rejects.toThrow(error);
  expect(f.readArtifact).not.toHaveBeenCalled();
  expect(f.readBuiltinArtifact).not.toHaveBeenCalled();
});

test('requires the protected invocation and receipt, ignoring any claimed approval in the SB3', async () => {
  const f = fixture();
  f.removeInvocation();
  await expect(verifyProtectedCiApproval(f.archive(), f.authority)).rejects.toThrow(/isolation/);
  expect(f.authority.readApproval).not.toHaveBeenCalled();

  const embedded = fixture();
  Object.assign(embedded.subject, {protectedCiApproval: embedded.record});
  embedded.bindProject();
  await expect(
    verifyProtectedCiApproval(embedded.archive(), {
      ...embedded.authority,
      readApproval: async () => undefined,
    }),
  ).rejects.toThrow(/no protected ci approval/i);
  expect(embedded.readArtifact).not.toHaveBeenCalled();
});

test('refuses an incomplete or cyclic extension dependency graph', async () => {
  const f = fixture();
  f.record.extensions[0].dependencies = ['missing'];
  await expect(verifyProtectedCiApproval(f.archive(), f.authority)).rejects.toThrow(
    /missing.*dependency/i,
  );
  f.record.extensions[0].dependencies = ['LegacyCounter'];
  f.record.extensions[1].dependencies = [testId];
  await expect(verifyProtectedCiApproval(f.archive(), f.authority)).rejects.toThrow(
    /cyclic.*dependency/i,
  );
  expect(f.readArtifact).not.toHaveBeenCalled();
});

test.each([
  [
    'capabilities',
    (f: ReturnType<typeof fixture>) => {
      f.subject.turboWarpPlus.extensions[0].capabilities = [];
    },
  ],
  [
    'dependencies',
    (f: ReturnType<typeof fixture>) => {
      f.subject.turboWarpPlus.extensions.push({
        id: 'LegacyCounter',
        sha256: digest(legacyBytes),
        execution: 'sandboxed',
        capabilities: [],
        dependencies: [],
        source: {type: 'remote-cacheable', path: 'unused'},
      });
      f.record.extensions[0].dependencies = ['LegacyCounter'];
      Object.assign(f.subject.turboWarpPlus.extensions[1], {
        source: {type: 'remote-cacheable', url: f.subject.extensionURLs.LegacyCounter},
      });
    },
  ],
  [
    'execution mode',
    (f: ReturnType<typeof fixture>) => {
      f.subject.turboWarpPlus.extensions[0].execution = 'sandboxed';
    },
  ],
  [
    'SHA-256 field',
    (f: ReturnType<typeof fixture>) => {
      f.subject.turboWarpPlus.extensions[0].sha256 = 'e'.repeat(64);
    },
  ],
])('requires approved and projected %s to match', async (_scenario, alter) => {
  const f = fixture();
  alter(f);
  f.bindProject();
  await expect(verifyProtectedCiApproval(f.archive(), f.authority)).rejects.toThrow(
    /metadata does not match/,
  );
  expect(f.readArtifact).not.toHaveBeenCalled();
});

test('rejects undeclared opcodes and undeclared extension URLs before reading artifacts', async () => {
  const f = fixture();
  f.subject.targets[0].blocks.legacy.opcode = 'Unexpected_code';
  f.bindProject();
  await expect(verifyProtectedCiApproval(f.archive(), f.authority)).rejects.toThrow(
    /unapproved extension opcode/,
  );
  f.subject.targets[0].blocks.legacy.opcode = 'LegacyCounter_read';
  Object.assign(f.subject.extensionURLs, {Unexpected: 'https://unreviewed.invalid/'});
  f.bindProject();
  await expect(verifyProtectedCiApproval(f.archive(), f.authority)).rejects.toThrow(
    /unapproved extension URL/,
  );
  expect(f.readArtifact).not.toHaveBeenCalled();
});

test('hashes both resident SB3 bytes and the protected local artifact', async () => {
  const f = fixture();
  const alternate = strToU8('// file belonging to another build');
  f.record.extensions[0].sha256 = digest(alternate);
  f.subject.turboWarpPlus.extensions[0].sha256 = digest(alternate);
  f.bindProject();
  await expect(verifyProtectedCiApproval(f.archive(), f.authority)).rejects.toThrow(
    /SB3 extension bytes/,
  );
  expect(f.readArtifact).not.toHaveBeenCalled();

  const changedStorage = fixture();
  changedStorage.stored.set('LegacyCounter.js', alternate);
  await expect(
    verifyProtectedCiApproval(changedStorage.archive(), changedStorage.authority),
  ).rejects.toThrow(/artifact SHA-256/);
});

test('validates legacy data bytes without taking execution claims from the archive', async () => {
  const f = fixture();
  f.subject.extensionURLs.LegacyCounter = `data:text/javascript;base64,${Buffer.from(legacyBytes).toString('base64')}`;
  f.record.extensions[1].execution = 'unsandboxed';
  f.bindProject();
  const result = await verifyProtectedCiApproval(f.archive(), f.authority);
  expect(result.approval.extensions[1]).toMatchObject({
    id: 'LegacyCounter',
    execution: 'unsandboxed',
  });
  f.subject.extensionURLs.LegacyCounter = 'data:text/javascript;base64,YQ==';
  f.bindProject();
  await expect(verifyProtectedCiApproval(f.archive(), f.authority)).rejects.toThrow(
    /SB3 extension bytes/,
  );
});

test('will not use a custom artifact as an installed builtin', async () => {
  const f = fixture();
  await expect(
    verifyProtectedCiApproval(f.archive(), {...f.authority, readBuiltinArtifact: undefined}),
  ).rejects.toThrow(/invalid protected CI artifact for translate/);
  expect(f.readArtifact).not.toHaveBeenCalledWith('translate.js');
  f.record.extensions[2].execution = 'sandboxed';
  await expect(verifyProtectedCiApproval(f.archive(), f.authority)).rejects.toThrow(
    /builtin execution mode/,
  );
  f.record.extensions[2].execution = 'builtin';
  Object.assign(f.subject.extensionURLs, {translate: 'https://replacement.invalid/'});
  f.bindProject();
  await expect(verifyProtectedCiApproval(f.archive(), f.authority)).rejects.toThrow(
    /replace the Editor builtin/,
  );
});

test('binds the authorized project selection to the complete observed case', async () => {
  const f = fixture();
  const archive = f.archive();
  const {privateKey, publicKey} = generateKeyPairSync('ed25519');
  const bytes = strToU8(JSON.stringify(f.record));
  const signature = sign(null, bytes, privateKey);
  const changedBytes = bytes.slice();
  changedBytes[0] ^= 1;
  const invalidAuthority = {
    ...f.authority,
    readApproval: createProtectedCiSignedApprovalReader(publicKey, async () => ({
      bytes: changedBytes,
      signature,
    })),
  };
  await expect(prepareProtectedCiRunVerification(archive, invalidAuthority)).rejects.toThrow(
    /signature verification failed/,
  );
  expect(f.readArtifact).not.toHaveBeenCalled();

  const signedAuthority = {
    ...f.authority,
    readApproval: createProtectedCiSignedApprovalReader(publicKey, async () => ({
      bytes,
      signature,
    })),
  };
  for (const only of [[], ['Stage/unapproved']]) {
    await expect(prepareProtectedCiRunVerification(archive, signedAuthority, only)).rejects.toThrow(
      /select existing test cases/,
    );
  }
  const selected = ['Stage/hat'];
  const pending = prepareProtectedCiRunVerification(archive, signedAuthority, selected);
  selected[0] = 'Actor/modified';
  const prepared = await pending;
  expect(prepared.selectedAddresses).toEqual(['Stage/hat']);
  expect(Object.isFrozen(prepared.selectedAddresses)).toBe(true);

  const approvedCase = {
    address: 'Stage/hat',
    status: 'passed',
    loadedExtensions: prepared.approval.extensions.map(({id, sha256, execution}) => ({
      id,
      sha256,
      execution,
    })),
  };
  const complete = {...prepared.approval, cases: [approvedCase]};
  expect(prepared.verifyOutcome(complete)).toEqual({
    cases: [{address: 'Stage/hat', status: 'passed'}],
    ok: true,
  });
  expect(() => prepared.verifyOutcome({...complete, runId: 'different-run'})).toThrow(/runId/);
  expect(() =>
    prepared.verifyOutcome({
      ...complete,
      cases: [{...approvedCase, loadedExtensions: approvedCase.loadedExtensions.slice(1)}],
    }),
  ).toThrow(/every approved extension/);
});
