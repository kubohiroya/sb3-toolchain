// SPDX-License-Identifier: MPL-2.0

import {assert} from './assert';
import {verifyProtectedCiApproval} from './protected-ci-approval';
import type {
  ProtectedCiAuthority,
  ProtectedCiPreflight,
  VerifiedProtectedApproval,
} from './protected-ci-approval';
import {isObject} from './source-format';

const statuses = ['passed', 'failed', 'timed-out', 'error'] as const;
type CaseStatus = (typeof statuses)[number];

interface VerifiedCaseOutcome {
  readonly address: string;
  readonly status: CaseStatus;
}

export interface VerifiedProtectedCiOutcome {
  readonly cases: readonly VerifiedCaseOutcome[];
  readonly ok: boolean;
}

interface ProtectedCiRunVerification extends ProtectedCiPreflight {
  readonly selectedAddresses: readonly string[];
  verifyOutcome(observation: unknown): VerifiedProtectedCiOutcome;
}

/** Prepare an approval-bound selection and verifier without starting a process or browser. */
export async function prepareProtectedCiRunVerification(
  projectArchive: Uint8Array,
  authority: ProtectedCiAuthority,
  only?: readonly string[],
): Promise<ProtectedCiRunVerification> {
  const requested = only === undefined ? undefined : [...only];
  const preflight = await verifyProtectedCiApproval(projectArchive, authority);
  const discovered = new Set(preflight.testAddresses);
  const selectedAddresses = Object.freeze(requested ?? [...preflight.testAddresses]);
  assert(
    selectedAddresses.length > 0 && selectedAddresses.every((address) => discovered.has(address)),
    'Protected CI must select existing test cases.',
  );
  return Object.freeze({
    ...preflight,
    selectedAddresses,
    verifyOutcome(observation: unknown) {
      return verifyProtectedCiOutcome(preflight.approval, selectedAddresses, observation);
    },
  });
}

const bindingKeys = [
  'approvalSha256',
  'projectSha256',
  'editorRevision',
  'toolchainVersion',
  'isolationPolicySha256',
  'runId',
  'runAttempt',
] as const;

function isCaseStatus(value: unknown): value is CaseStatus {
  return statuses.some((status) => status === value);
}

/** Compare observations supplied by the trusted runner with the approval used for preflight. */
export function verifyProtectedCiOutcome(
  approval: VerifiedProtectedApproval,
  expectedAddresses: readonly string[],
  observation: unknown,
): VerifiedProtectedCiOutcome {
  assert(isObject(observation), 'Invalid protected CI run receipt.');
  for (const key of bindingKeys) {
    assert(
      observation[key] === approval[key],
      `Protected CI run receipt does not match approval field: ${key}.`,
    );
  }
  const observedCases = observation.cases;
  assert(
    expectedAddresses.length > 0 &&
      Array.isArray(observedCases) &&
      observedCases.length === expectedAddresses.length,
    'Protected CI run receipt must report every selected case.',
  );

  const expected = new Map(approval.extensions.map((extension) => [extension.id, extension]));
  const cases = expectedAddresses.map((expectedAddress, index) => {
    const observed: unknown = observedCases[index];
    assert(
      isObject(observed) && observed.address === expectedAddress && isCaseStatus(observed.status),
      `Invalid protected CI case receipt at position ${index + 1}.`,
    );
    const loaded = observed.loadedExtensions;
    assert(
      Array.isArray(loaded) && loaded.length === expected.size,
      `Protected CI case ${expectedAddress} must attest every approved extension.`,
    );
    const pending = new Set(expected.keys());
    for (const entry of loaded as unknown[]) {
      assert(
        isObject(entry) && typeof entry.id === 'string' && pending.delete(entry.id),
        `Protected CI case ${expectedAddress} has an unknown or duplicate extension.`,
      );
      const approved = expected.get(entry.id);
      assert(
        approved && entry.sha256 === approved.sha256 && entry.execution === approved.execution,
        `Protected CI case ${expectedAddress} has an extension hash or mode mismatch for ${entry.id}.`,
      );
    }
    return Object.freeze({address: expectedAddress, status: observed.status});
  });

  return Object.freeze({
    cases: Object.freeze(cases),
    ok: cases.every((test) => test.status === 'passed'),
  });
}
