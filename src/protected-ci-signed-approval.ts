// SPDX-License-Identifier: MPL-2.0

import {createHash, KeyObject, verify} from 'node:crypto';
import {types} from 'node:util';

import {assert} from './assert';
import type {ProtectedCiAuthority, ProtectedCiInvocation} from './protected-ci-approval';

const maxApprovalBytes = 64 * 1024;
const signatureBytes = 64;

type ReadSignedApproval = (
  invocation: ProtectedCiInvocation,
) => Promise<{readonly bytes: Uint8Array; readonly signature: Uint8Array} | undefined>;

function copyBytes(bytes: Uint8Array, minimum: number, maximum: number, message: string) {
  assert(types.isUint8Array(bytes), message);
  // Read the intrinsic length rather than a property supplied on the response object.
  const length: number = Reflect.get(Uint8Array.prototype, 'byteLength', bytes);
  assert(length >= minimum && length <= maximum, message);
  const copy = new Uint8Array(length);
  copy.set(bytes);
  return copy;
}

/** Authenticate the exact approval bytes supplied by the protected service before preflight. */
export function createProtectedCiSignedApprovalReader(
  issuerPublicKey: KeyObject,
  readSigned: ReadSignedApproval,
): ProtectedCiAuthority['readApproval'] {
  assert(
    issuerPublicKey instanceof KeyObject &&
      issuerPublicKey.type === 'public' &&
      issuerPublicKey.asymmetricKeyType === 'ed25519',
    'The protected CI approval issuer must use an Ed25519 public key.',
  );

  return async (invocation) => {
    const signed = await readSigned(invocation);
    if (signed === undefined) return undefined;
    assert(signed && typeof signed === 'object', 'Invalid protected CI signed approval.');
    const approval = copyBytes(
      signed.bytes,
      1,
      maxApprovalBytes,
      'Invalid protected CI approval byte length or type.',
    );
    const signature = copyBytes(
      signed.signature,
      signatureBytes,
      signatureBytes,
      'Invalid protected CI approval signature length or type.',
    );
    assert(
      verify(null, approval, issuerPublicKey, signature),
      'Protected CI approval signature verification failed.',
    );
    return {bytes: approval, sha256: createHash('sha256').update(approval).digest('hex')};
  };
}
