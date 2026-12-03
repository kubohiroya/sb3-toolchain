// SPDX-License-Identifier: MPL-2.0

import {createHash, generateKeyPairSync, sign} from 'node:crypto';

import {expect, test, vi} from 'vitest';

import type {ProtectedCiInvocation} from '../src/protected-ci-approval';
import {createProtectedCiSignedApprovalReader} from '../src/protected-ci-signed-approval';

const invocation: ProtectedCiInvocation = {
  runId: 'ci-774',
  runAttempt: 2,
  editorRevision: 'a'.repeat(40),
  isolationPolicySha256: 'b'.repeat(64),
  isolationVerified: true,
  builtinExtensionIds: [],
};
const issuer = generateKeyPairSync('ed25519');

test('authenticates exact raw bytes and returns an independent copy with its digest', async () => {
  const bytes = Buffer.from('{"reviewer": "ci-maintainer"}\n');
  const expected = new Uint8Array(bytes);
  const signature = sign(null, bytes, issuer.privateKey);
  const readSigned = vi.fn(async () => ({bytes, signature}));
  const readApproval = createProtectedCiSignedApprovalReader(issuer.publicKey, readSigned);

  const approval = await readApproval(invocation);
  bytes.fill(0);
  signature.fill(0);

  expect(readSigned).toHaveBeenCalledExactlyOnceWith(invocation);
  expect(approval).toStrictEqual({
    bytes: expected,
    sha256: createHash('sha256').update(expected).digest('hex'),
  });
});

test('preserves an absent approval', async () => {
  const readApproval = createProtectedCiSignedApprovalReader(
    issuer.publicKey,
    async () => undefined,
  );
  await expect(readApproval(invocation)).resolves.toBeUndefined();
});

test('rejects modifications to the bytes or signature and rejects a different issuer', async () => {
  const bytes = Buffer.from('{"reviewer":"ci-maintainer"}');
  const signature = sign(null, bytes, issuer.privateKey);
  const alteredSignature = Buffer.from(signature);
  alteredSignature[0] ^= 1;
  const otherIssuer = generateKeyPairSync('ed25519');

  const readChangedBytes = createProtectedCiSignedApprovalReader(issuer.publicKey, async () => ({
    bytes: Buffer.from('{"reviewer": "ci-maintainer"}'),
    signature,
  }));
  const readChangedSignature = createProtectedCiSignedApprovalReader(
    issuer.publicKey,
    async () => ({
      bytes,
      signature: alteredSignature,
    }),
  );
  const readWrongIssuer = createProtectedCiSignedApprovalReader(
    otherIssuer.publicKey,
    async () => ({
      bytes,
      signature,
    }),
  );

  for (const readApproval of [readChangedBytes, readChangedSignature, readWrongIssuer]) {
    await expect(readApproval(invocation)).rejects.toThrow('signature verification failed');
  }
});

test('rejects unsupported issuer keys before reading the approval', () => {
  const otherType = generateKeyPairSync('ed448');
  const readSigned = vi.fn(async () => undefined);

  expect(() => createProtectedCiSignedApprovalReader(issuer.privateKey, readSigned)).toThrow(
    'Ed25519 public key',
  );
  expect(() => createProtectedCiSignedApprovalReader(otherType.publicKey, readSigned)).toThrow(
    'Ed25519 public key',
  );
  expect(readSigned).not.toHaveBeenCalled();
});

test('enforces approval and signature byte limits', async () => {
  const bytes = new Uint8Array(64 * 1024).fill(0x2e);
  const signature = sign(null, bytes, issuer.privateKey);
  const readApproval = createProtectedCiSignedApprovalReader(issuer.publicKey, async () => ({
    bytes,
    signature,
  }));
  await expect(readApproval(invocation)).resolves.toHaveProperty('bytes.length', bytes.byteLength);

  const oversized = new Uint8Array(bytes.byteLength + 1);
  const shortSignature = new Uint8Array(63);
  Object.defineProperty(oversized, 'byteLength', {value: bytes.byteLength});
  Object.defineProperty(shortSignature, 'byteLength', {value: signature.byteLength});
  const malformed = [
    {bytes: new Uint8Array(0), signature},
    {bytes: new Uint8Array(bytes.byteLength + 1), signature},
    {bytes: oversized, signature},
    {bytes: new Uint16Array(1), signature},
    {bytes, signature: new Uint8Array(65)},
    {bytes, signature: shortSignature},
    {bytes, signature: 'wrong type'},
  ];
  for (const signed of malformed) {
    const readMalformed = createProtectedCiSignedApprovalReader(
      issuer.publicKey,
      async () => signed as {bytes: Uint8Array; signature: Uint8Array},
    );
    await expect(readMalformed(invocation)).rejects.toThrow('length or type');
  }
});
