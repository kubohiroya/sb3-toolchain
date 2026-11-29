// SPDX-License-Identifier: MPL-2.0

import {expect, test} from 'vitest';

import type {VerifiedProtectedApproval} from '../src/protected-ci-approval';
import {verifyProtectedCiOutcome} from '../src/protected-ci-outcome';

const approval: VerifiedProtectedApproval = {
  projectSha256: '1'.repeat(64),
  editorRevision: '2'.repeat(40),
  toolchainVersion: '0.33.4',
  isolationPolicySha256: '3'.repeat(64),
  approvalSha256: '4'.repeat(64),
  reviewer: 'fixture-reviewer',
  approvedAt: '2026-06-01T12:00:00.000Z',
  expiresAt: '2026-06-01T13:00:00.000Z',
  runId: '90',
  runAttempt: 2,
  extensions: [
    {
      id: 'kubohiroyatest',
      sha256: '5'.repeat(64),
      execution: 'unsandboxed',
      dependencies: [],
      capabilities: [],
      artifact: 'test.js',
    },
    {
      id: 'translate',
      sha256: '6'.repeat(64),
      execution: 'builtin',
      dependencies: [],
      capabilities: [],
      artifact: 'vm.js',
    },
  ],
};

const addresses = ['Stage/first', 'Stage/second'];
const receipt = () => ({
  ...approval,
  cases: addresses.map((address) => ({
    address,
    status: 'passed',
    loadedExtensions: approval.extensions
      .map(({id, sha256, execution}) => ({id, sha256, execution}))
      .reverse(),
  })),
});

function verify(value: unknown, selected = addresses) {
  return verifyProtectedCiOutcome(approval, selected, value);
}

test('requires every case and computes success from verified case outcomes', () => {
  const value = receipt();
  expect(verify(value)).toEqual({
    ok: true,
    cases: addresses.map((address) => ({address, status: 'passed'})),
  });
  value.cases[1].status = 'failed';
  expect(verify({...value, ok: true}).ok).toBe(false);
});

test('rejects a receipt from a different approval, run, version or isolation policy', () => {
  for (const key of [
    'approvalSha256',
    'projectSha256',
    'editorRevision',
    'toolchainVersion',
    'isolationPolicySha256',
    'runId',
    'runAttempt',
  ]) {
    expect(() => verify({...receipt(), [key]: 'wrong'})).toThrow(key);
  }
});

test('requires exact selected case order, count and a known status', () => {
  const value = receipt();
  expect(() => verify({...value, cases: []})).toThrow('every selected case');
  expect(() => verify({...value, cases: []}, [])).toThrow('every selected case');
  expect(() => verify({...value, cases: value.cases.toReversed()})).toThrow('position 1');
  value.cases[1].status = 'skipped';
  expect(() => verify(value)).toThrow('position 2');
});

test('rejects a missing, duplicate, extra or unapproved extension in any case', () => {
  const value = receipt();
  const [translate, testExtension] = value.cases[1].loadedExtensions;
  for (const loadedExtensions of [
    [],
    [translate, translate],
    [translate],
    [translate, testExtension, {...testExtension, id: 'extra'}],
    [translate, {...testExtension, id: 'unapproved'}],
  ]) {
    expect(() =>
      verify({...value, cases: [value.cases[0], {...value.cases[1], loadedExtensions}]}),
    ).toThrow('Stage/second');
  }
});

test('requires the actual SHA-256 and execution mode including builtin evidence', () => {
  for (const field of ['sha256', 'execution']) {
    const value = receipt();
    const index = value.cases[1].loadedExtensions.findIndex(({id}) => id === 'translate');
    value.cases[1].loadedExtensions[index] = {
      ...value.cases[1].loadedExtensions[index],
      [field]: field === 'sha256' ? '0'.repeat(64) : 'sandboxed',
    };
    expect(() => verify(value)).toThrow('mode mismatch for translate');
  }
});
