// SPDX-License-Identifier: MPL-2.0
import {createHash} from 'node:crypto';
import type {ExtensionRuntimeDeclaration} from '@kubohiroya/turbowarp-extension-manifest/distribution';
import {strFromU8, strToU8, unzipSync, zipSync} from 'fflate';
import {describe, expect, it} from 'vitest';
import {extensionLocksEntry, lockPublishedExtension} from '../src/extension-artifact-lock';
import {
  applyProjectExtensionUpdate,
  listProjectExtensions,
  planProjectExtensionUpdate,
  planProjectExtensionUpgrades,
  suggestReferenceFromCode,
  type ProjectExtensionPlanOptions,
} from '../src/project-extensions';
import type {PublishedExtension} from '../src/web-distribution';

const id = 'sample';
const packageName = '@outside-editor/sample';
const hex = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');
const encode = (value: string) => new TextEncoder().encode(value) as Uint8Array<ArrayBuffer>;
const dataUrl = (value: string) =>
  `data:text/javascript;base64,${Buffer.from(value).toString('base64')}`;
const bundleOf = (version: string) =>
  `// Name: Sample\n// ID: sample\n// License: MIT\n\n// extension ${version}\n`;
const apiOf = (opcodes: string[], extensionId: string) =>
  JSON.stringify({
    id: extensionId,
    formatVersion: 1,
    blocks: opcodes.map((opcode) => ({opcode, blockType: 'COMMAND', arguments: []})),
    menus: [],
  });

/** A verified npm publication, as `resolvePublishedExtension` would return it. */
function published(
  version: string,
  {
    opcodes = ['go'],
    execution = 'sandboxed',
    bundle = bundleOf(version),
    extensionId = id,
    runtime,
  }: {
    opcodes?: string[];
    execution?: 'sandboxed' | 'unsandboxed' | 'optional';
    bundle?: string;
    extensionId?: string;
    runtime?: ExtensionRuntimeDeclaration;
  } = {},
): PublishedExtension {
  const bytes = encode(bundle);
  const apiBytes = encode(apiOf(opcodes, extensionId));
  const packageForExtension = extensionId === id ? packageName : `@outside-editor/${extensionId}`;
  return {
    distribution: {
      formatVersion: execution === 'optional' ? 3 : runtime ? 2 : 1,
      ...(runtime ? {runtime} : {}),
      id: extensionId,
      package: packageForExtension,
      version,
      name: 'Sample',
      description: 'Sample extension',
      license: 'MIT',
      execution,
      resources: {schemaVersion: 1, resources: []} as never,
      bundle: {file: 'sample.js', size: bytes.length, sha256: hex(bytes)},
      api: {file: 'extension-manifest.json', size: apiBytes.length, sha256: hex(apiBytes)},
    } as PublishedExtension['distribution'],
    source: {
      provider: 'npm',
      package: packageForExtension,
      version,
      integrity: `sha512-${'A'.repeat(86)}==`,
    },
    bytes,
    apiBytes,
    measurements: {downloadBytes: 0, expandedBytes: 0, cacheBytes: 0, temporaryDiskBytes: 0},
  };
}

const releases = {
  '1.0.0': published('1.0.0'),
  // A release that changed nothing in the bundle: the same bytes as 1.0.0.
  '1.0.1': published('1.0.1', {bundle: bundleOf('1.0.0')}),
  '1.1.0': published('1.1.0'),
  '2.0.0-beta.1': published('2.0.0-beta.1'),
  '2.0.0': published('2.0.0', {opcodes: ['stop']}),
  '3.0.0': published('3.0.0', {execution: 'unsandboxed'}),
} as const;
const cdn = (version: string) =>
  `https://cdn.jsdelivr.net/npm/${packageName}@${version}/dist/sample.js`;

/** A registry where `latest` points at `latest`, and a CDN that serves every release. */
function ports(
  latest: keyof typeof releases = '1.1.0',
): ProjectExtensionPlanOptions & {resolved: string[]} {
  const resolved: string[] = [];
  return {
    resolved,
    listVersions: async () =>
      Object.keys(releases).map((version) => ({version, reference: `${packageName}@${version}`})),
    resolve: async (reference) => {
      resolved.push(reference);
      const version = reference.slice(reference.lastIndexOf('@') + 1);
      const release = releases[(version === 'latest' ? latest : version) as keyof typeof releases];
      if (!release) throw new Error('No such version');
      return release;
    },
    fetch: (async (url: string) => {
      const release = Object.values(releases).find(
        (item) => cdn(item.distribution.version) === url,
      );
      return release ? new Response(release.bytes) : new Response('missing', {status: 404});
    }) as unknown as typeof fetch,
  };
}

/** A project that uses `sample` 1.0.0 by reference, with its lock, beside an unrelated extension. */
function lockedProject() {
  const release = releases['1.0.0'];
  const other = '// other\n';
  const archive: Record<string, Uint8Array> = {
    'costume.svg': strToU8('<svg/>'),
    [extensionLocksEntry]: strToU8(
      `${JSON.stringify({formatVersion: 1, extensions: [{id, artifactLock: lockPublishedExtension(release)}]})}\n`,
    ),
  };
  const project = {
    targets: [
      {
        isStage: true,
        blocks: {a: {opcode: 'sample_go'}, b: {opcode: 'other_x'}},
        variables: {v: ['score', 3]},
      },
    ],
    meta: {semver: '3.0.0'},
    extensions: [id, 'other'],
    extensionURLs: {other: dataUrl(other)},
    turboWarpPlus: {
      schemaVersion: 1,
      uri: 'https://example.test/works/demo.sb3',
      extensions: [
        {
          id,
          source: {type: 'remote-cacheable', url: cdn('1.0.0')},
          execution: 'sandboxed',
          sha256: hex(release.bytes),
          version: '1.0.0',
          capabilities: [] as string[],
          dependencies: [] as string[],
        },
      ],
    },
  };
  return {archive, project};
}

describe('project extension updates', () => {
  it('lists what the project records, and admits what it does not', async () => {
    const {archive, project} = lockedProject();
    const [sample, other] = await listProjectExtensions(archive, project);
    expect(sample).toMatchObject({
      id,
      format: 'remote-cacheable',
      version: '1.0.0',
      source: {kind: 'npm', package: packageName, version: '1.0.0'},
    });
    expect(other).toMatchObject({id: 'other', format: 'embedded-data', source: {kind: 'unknown'}});
    expect(other!.diagnostics.map((item) => item.code)).toEqual([
      'LEGACY_DATA_URL',
      'SOURCE_UNKNOWN',
    ]);
  });

  it('updates to the latest stable release and pins its version, digest, address and lock', async () => {
    const {archive, project} = lockedProject();
    const before = structuredClone({archive, project});
    const options = ports();
    const plan = await planProjectExtensionUpdate(
      archive,
      project,
      {[id]: {version: 'latest'}},
      options,
    );
    expect(options.resolved).toEqual([`${packageName}@latest`]);
    expect(plan.blocked).toBe(false);
    expect(plan.steps[0]).toMatchObject({
      change: 'version',
      from: {version: '1.0.0'},
      to: {
        version: '1.1.0',
        format: 'remote-cacheable',
        url: cdn('1.1.0'),
        sha256: hex(releases['1.1.0'].bytes),
      },
    });
    const result = await applyProjectExtensionUpdate(archive, project, plan, options);
    expect({archive, project}).toEqual(before);
    const [sample, other] = await listProjectExtensions(result.archive, result.project);
    expect(sample).toMatchObject({
      version: '1.1.0',
      url: cdn('1.1.0'),
      source: {kind: 'npm', version: '1.1.0'},
    });
    expect(other).toEqual((await listProjectExtensions(archive, project))[1]);
    expect(result.project.targets).toBe(project.targets);
    expect(result.archive['costume.svg']).toBe(archive['costume.svg']);
    expect((result.project.turboWarpPlus as {uri: string}).uri).toBe(
      'https://example.test/works/demo.sb3',
    );
  });

  it('goes back to an older version and embeds it in one step', async () => {
    const {archive, project} = lockedProject();
    const options = ports();
    const newer = await applyProjectExtensionUpdate(
      archive,
      project,
      await planProjectExtensionUpdate(archive, project, {[id]: {version: '1.1.0'}}, options),
      options,
    );
    const plan = await planProjectExtensionUpdate(
      newer.archive,
      newer.project,
      {[id]: {version: '1.0.0', format: 'embedded-data'}},
      options,
    );
    expect(plan.steps[0]!.change).toBe('version-and-format');
    expect(plan.steps[0]!.diagnostics.map((item) => item.code)).toContain('DOWNGRADE');
    const older = await applyProjectExtensionUpdate(newer.archive, newer.project, plan, options);
    const [sample] = await listProjectExtensions(older.archive, older.project);
    // Embedded, but it still records the address and version it came from.
    expect(sample).toMatchObject({
      format: 'embedded-data',
      version: '1.0.0',
      url: cdn('1.0.0'),
      source: {kind: 'npm'},
    });
    expect((older.project.extensionURLs as Record<string, string>)[id]).toBe(
      dataUrl(bundleOf('1.0.0')),
    );
  });

  it('does not take a prerelease for a stable release unless asked', async () => {
    const {archive, project} = lockedProject();
    const blocked = await planProjectExtensionUpdate(
      archive,
      project,
      {[id]: {version: 'latest'}},
      ports('2.0.0-beta.1'),
    );
    expect(blocked.blocked).toBe(true);
    expect(blocked.steps[0]!.diagnostics.map((item) => item.code)).toContain(
      'PRERELEASE_NOT_REQUESTED',
    );
    await expect(applyProjectExtensionUpdate(archive, project, blocked)).rejects.toMatchObject({
      code: 'PLAN_BLOCKED',
    });
    const allowed = await planProjectExtensionUpdate(
      archive,
      project,
      {[id]: {version: 'latest', allowPrerelease: true}},
      ports('2.0.0-beta.1'),
    );
    expect(allowed.blocked).toBe(false);
    const explicit = await planProjectExtensionUpdate(
      archive,
      project,
      {[id]: {version: '2.0.0-beta.1'}},
      ports(),
    );
    expect(explicit.steps[0]!.diagnostics.map((item) => [item.code, item.severity])).toContainEqual(
      ['PRERELEASE', 'warning'],
    );
  });

  it('blocks a version without a block the project uses, and a wider execution mode', async () => {
    const {archive, project} = lockedProject();
    const breaking = await planProjectExtensionUpdate(
      archive,
      project,
      {[id]: {version: '2.0.0'}},
      ports(),
    );
    expect(
      breaking.steps[0]!.diagnostics.filter((item) => item.severity === 'error').map(
        (item) => item.code,
      ),
    ).toEqual(['BLOCK_IN_USE_REMOVED', 'API_BREAKING']);
    const widened = await planProjectExtensionUpdate(
      archive,
      project,
      {[id]: {version: '3.0.0'}},
      ports(),
    );
    expect(widened.blocked).toBe(true);
    const allowed = await planProjectExtensionUpdate(
      archive,
      project,
      {[id]: {version: '3.0.0', allowExecutionChange: true}},
      ports(),
    );
    expect(allowed.steps[0]!.to.execution).toBe('unsandboxed');
  });

  it('changes only the form, keeping the bytes, and verifies the address first', async () => {
    const {archive, project} = lockedProject();
    const options = ports();
    const embedded = await applyProjectExtensionUpdate(
      archive,
      project,
      await planProjectExtensionUpdate(
        archive,
        project,
        {[id]: {format: 'embedded-file'}},
        options,
      ),
      options,
    );
    expect(options.resolved).toEqual([]);
    const [sample] = await listProjectExtensions(embedded.archive, embedded.project);
    expect(sample).toMatchObject({
      format: 'embedded-file',
      sha256: hex(releases['1.0.0'].bytes),
      url: cdn('1.0.0'),
    });
    expect(embedded.archive[extensionLocksEntry]).toEqual(archive[extensionLocksEntry]);

    const wrong = await planProjectExtensionUpdate(
      embedded.archive,
      embedded.project,
      {other: {format: 'remote-cacheable', url: cdn('1.1.0')}},
      options,
    );
    expect(wrong.steps[0]!.diagnostics.map((item) => item.code)).toContain('REMOTE_MISMATCH');
    expect(wrong.blocked).toBe(true);
  });

  it('identifies an embedded copy of unknown origin only from a reference that serves its bytes', async () => {
    const archive = {};
    const project = {
      targets: [],
      extensions: [id],
      extensionURLs: {[id]: dataUrl(bundleOf('1.0.0'))},
    };
    const unknown = await planProjectExtensionUpdate(
      archive,
      project,
      {[id]: {version: 'latest'}},
      ports(),
    );
    expect(unknown.steps[0]!.diagnostics.map((item) => item.code)).toEqual(['SOURCE_UNKNOWN']);

    const options = ports();
    const plan = await planProjectExtensionUpdate(
      archive,
      project,
      {[id]: {reference: `${packageName}@1.0.0`}},
      options,
    );
    expect(plan.steps[0]).toMatchObject({
      change: 'source',
      to: {format: 'embedded-data', url: cdn('1.0.0')},
    });
    const result = await applyProjectExtensionUpdate(archive, project, plan, options);
    const [sample] = await listProjectExtensions(result.archive, result.project);
    expect(sample).toMatchObject({
      source: {kind: 'npm', version: '1.0.0'},
      url: cdn('1.0.0'),
      version: '1.0.0',
    });
  });

  it('records the version asked for when its bytes are the ones the project holds', async () => {
    const {archive, project} = lockedProject();
    const options = ports();
    const same = await planProjectExtensionUpdate(
      archive,
      project,
      {[id]: {version: '1.0.0'}},
      options,
    );
    expect(same.steps[0]!.change).toBe('none');

    const plan = await planProjectExtensionUpdate(
      archive,
      project,
      {[id]: {version: '1.0.1'}},
      options,
    );
    expect(plan.blocked).toBe(false);
    expect(plan.steps[0]).toMatchObject({
      change: 'source',
      from: {version: '1.0.0', sha256: hex(releases['1.0.0'].bytes)},
      to: {
        version: '1.0.1',
        format: 'remote-cacheable',
        url: cdn('1.0.1'),
        sha256: hex(releases['1.0.0'].bytes),
        source: {kind: 'npm', version: '1.0.1'},
      },
    });
    const result = await applyProjectExtensionUpdate(archive, project, plan, options);
    const [sample] = await listProjectExtensions(result.archive, result.project);
    expect(sample).toMatchObject({
      format: 'remote-cacheable',
      sha256: hex(releases['1.0.0'].bytes),
      version: '1.0.1',
      url: cdn('1.0.1'),
      source: {kind: 'npm', version: '1.0.1'},
    });

    // Embedded, the bytes stay where they are and only the record moves to the version asked for.
    const embedded = await applyProjectExtensionUpdate(
      archive,
      project,
      await planProjectExtensionUpdate(
        archive,
        project,
        {[id]: {format: 'embedded-data'}},
        options,
      ),
      options,
    );
    const back = await applyProjectExtensionUpdate(
      embedded.archive,
      embedded.project,
      await planProjectExtensionUpdate(
        embedded.archive,
        embedded.project,
        {[id]: {version: '1.0.1'}},
        options,
      ),
      options,
    );
    const [kept] = await listProjectExtensions(back.archive, back.project);
    expect(kept).toMatchObject({
      format: 'embedded-data',
      version: '1.0.1',
      url: cdn('1.0.1'),
      source: {kind: 'npm', version: '1.0.1'},
    });
    expect((back.project.extensionURLs as Record<string, string>)[id]).toBe(
      dataUrl(bundleOf('1.0.0')),
    );
  });

  it('refuses a plan for a project that changed since', async () => {
    const {archive, project} = lockedProject();
    const options = ports();
    const plan = await planProjectExtensionUpdate(
      archive,
      project,
      {[id]: {version: 'latest'}},
      options,
    );
    const edited = {...project, targets: [...project.targets, {isStage: false, blocks: {}}]};
    await expect(applyProjectExtensionUpdate(archive, edited, plan, options)).rejects.toMatchObject(
      {code: 'PLAN_STALE'},
    );
    await expect(
      applyProjectExtensionUpdate(archive, project, JSON.parse(JSON.stringify(plan))),
    ).rejects.toMatchObject({code: 'PLAN_UNKNOWN'});
  });

  it('keeps the version, form and lock through saving and reopening the SB3', async () => {
    const {archive, project} = lockedProject();
    const options = ports();
    const result = await applyProjectExtensionUpdate(
      archive,
      project,
      await planProjectExtensionUpdate(
        archive,
        project,
        {[id]: {version: '1.1.0', format: 'embedded-file'}},
        options,
      ),
      options,
    );
    const sb3 = zipSync({
      ...result.archive,
      'project.json': strToU8(JSON.stringify(result.project)),
    });
    const {'project.json': json, ...reopened} = unzipSync(sb3);
    const [sample] = await listProjectExtensions(reopened, JSON.parse(strFromU8(json!)));
    expect(sample).toMatchObject({
      format: 'embedded-file',
      version: '1.1.0',
      source: {kind: 'npm', version: '1.1.0'},
      diagnostics: [],
    });
  });

  it('applies the declared dependency and allowed capability change as one plan and persists it', async () => {
    const {archive, project} = lockedProject();
    const before = structuredClone({archive, project});
    const candidate = published('1.1.0', {
      runtime: {dependencies: ['other'], capabilities: ['network']},
    });
    const requests = {
      [id]: {version: '1.1.0', format: 'embedded-file'},
      other: {format: 'embedded-file'},
    } as const;
    const options = {resolve: async () => candidate};
    const blocked = await planProjectExtensionUpdate(archive, project, requests, options);
    expect(blocked.steps[0]!.diagnostics).toContainEqual(
      expect.objectContaining({code: 'CAPABILITIES_CHANGED', severity: 'error'}),
    );

    const plan = await planProjectExtensionUpdate(
      archive,
      project,
      {...requests, [id]: {...requests[id], allowExecutionChange: true}},
      options,
    );
    expect(plan.blocked).toBe(false);
    expect(plan.steps[0]).toMatchObject({
      from: {dependencies: [], capabilities: []},
      to: {dependencies: ['other'], capabilities: ['network']},
    });
    expect(plan.steps[0]!.diagnostics.map(({code, severity}) => [code, severity])).toEqual([
      ['DEPENDENCIES_CHANGED', 'info'],
      ['CAPABILITIES_CHANGED', 'warning'],
    ]);

    // The result holds the declaration the person saw even if a host changes its candidate object.
    (candidate.distribution as {runtime: ExtensionRuntimeDeclaration}).runtime = {
      dependencies: ['unlisted'],
      capabilities: ['filesystem'],
    };
    const result = await applyProjectExtensionUpdate(archive, project, plan);
    expect({archive, project}).toEqual(before);
    expect(result.archive['extensions/other.js']).toEqual(encode('// other\n'));
    const {'project.json': json, ...saved} = unzipSync(
      zipSync({
        ...result.archive,
        'project.json': strToU8(JSON.stringify(result.project)),
      }),
    );
    const extensions = await listProjectExtensions(saved, JSON.parse(strFromU8(json!)));
    expect(extensions).toContainEqual(
      expect.objectContaining({
        id,
        dependencies: ['other'],
        capabilities: ['network'],
        source: {kind: 'npm', package: packageName, version: '1.1.0'},
      }),
    );
    const lock = JSON.parse(strFromU8(saved[extensionLocksEntry]!));
    expect(lock.extensions[0].artifactLock.provenance.distribution.runtime).toEqual({
      dependencies: ['other'],
      capabilities: ['network'],
    });
  });

  it('blocks a dependency missing from the resulting manifest and a cycle across two updates', async () => {
    const {archive, project} = lockedProject();
    const before = structuredClone({archive, project});
    const sampleRelease = published('1.1.0', {
      runtime: {dependencies: ['other'], capabilities: []},
    });
    const otherRelease = published('1.1.0', {
      opcodes: ['x'],
      extensionId: 'other',
      runtime: {dependencies: [id], capabilities: []},
    });
    const options = {
      resolve: async (reference: string) =>
        reference.startsWith(packageName) ? sampleRelease : otherRelease,
    };
    const requests = {[id]: {version: '1.1.0', format: 'embedded-data'}} as const;
    const missing = await planProjectExtensionUpdate(archive, project, requests, options);
    expect(missing.steps[0]!.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'DEPENDENCY_MISSING',
        severity: 'error',
        message: expect.stringContaining('other'),
      }),
    );
    await expect(applyProjectExtensionUpdate(archive, project, missing)).rejects.toMatchObject({
      code: 'PLAN_BLOCKED',
    });

    const cycle = await planProjectExtensionUpdate(
      archive,
      project,
      {
        ...requests,
        other: {reference: '@outside-editor/other@1.1.0'},
      },
      options,
    );
    expect(cycle.steps.flatMap(({diagnostics}) => diagnostics)).toContainEqual(
      expect.objectContaining({code: 'DEPENDENCY_CYCLE', severity: 'error'}),
    );
    await expect(applyProjectExtensionUpdate(archive, project, cycle)).rejects.toMatchObject({
      code: 'PLAN_BLOCKED',
    });
    expect({archive, project}).toEqual(before);
  });

  it('updates runtime on an explicit same-byte v2 version and preserves it on form-only conversion', async () => {
    const {archive, project} = lockedProject();
    project.turboWarpPlus.extensions[0]!.capabilities = ['network'];
    const options = {
      ...ports(),
      resolve: async () =>
        published('1.0.1', {
          bundle: bundleOf('1.0.0'),
          runtime: {dependencies: [], capabilities: []},
        }),
    };
    const formOnly = await planProjectExtensionUpdate(
      archive,
      project,
      {[id]: {format: 'embedded-data'}},
      options,
    );
    const embedded = await applyProjectExtensionUpdate(archive, project, formOnly, options);
    expect((await listProjectExtensions(embedded.archive, embedded.project))[0]).toMatchObject({
      capabilities: ['network'],
    });

    const plan = await planProjectExtensionUpdate(
      archive,
      project,
      {[id]: {version: '1.0.1'}},
      options,
    );
    expect(plan.blocked).toBe(false);
    expect(plan.steps[0]).toMatchObject({
      change: 'source',
      to: {capabilities: [], sha256: hex(bundleOf('1.0.0'))},
    });
    const result = await applyProjectExtensionUpdate(archive, project, plan, options);
    expect((await listProjectExtensions(result.archive, result.project))[0]).toMatchObject({
      version: '1.0.1',
      capabilities: [],
    });
  });

  it('warns about a v1 update and blocks a batch if it would lose verified runtime requirements', async () => {
    const {archive, project} = lockedProject();
    const requests = {
      [id]: {version: '1.1.0', format: 'embedded-data'},
      other: {format: 'embedded-file'},
    } as const;
    const allowed = await planProjectExtensionUpdate(archive, project, requests, ports());
    expect(allowed.steps[0]!.diagnostics).toContainEqual(
      expect.objectContaining({code: 'RUNTIME_CONTRACT_UNVERIFIED', severity: 'warning'}),
    );
    project.turboWarpPlus.extensions[0]!.capabilities = ['network'];
    const before = structuredClone({archive, project});
    const blocked = await planProjectExtensionUpdate(archive, project, requests, ports());
    expect(blocked.steps[0]!.diagnostics).toContainEqual(
      expect.objectContaining({code: 'RUNTIME_CONTRACT_UNVERIFIED', severity: 'error'}),
    );
    expect(blocked.steps[1]!.blocked).toBe(false);
    await expect(applyProjectExtensionUpdate(archive, project, blocked)).rejects.toMatchObject({
      code: 'PLAN_BLOCKED',
    });
    expect({archive, project}).toEqual(before);
  });
});

/** A project holding `sample` as a stamped data: URL whose bytes match no publication. */
function stampedProject(header: string) {
  const code = `// Name: Sample\n// ID: sample\n// License: MIT\n${header}\n// stamped at build time\n`;
  return {
    archive: {} as Record<string, Uint8Array>,
    project: {
      targets: [{isStage: true, blocks: {a: {opcode: 'sample_go'}, b: {opcode: 'other_x'}}}],
      extensions: [id, 'other'],
      extensionURLs: {[id]: dataUrl(code), other: dataUrl('// other\n')},
    },
  };
}

const stampedHeader = [
  '// Version: 1.0.0',
  '// Repository: https://github.com/outside-editor/sample',
  `// Package: ${packageName}`,
].join('\n');

/** Ports that list exactly `versions` and resolve each to `release(version)`. */
function listing(
  versions: string[],
  release: (version: string) => PublishedExtension = (version) => published(version),
): ProjectExtensionPlanOptions {
  return {
    listVersions: async () =>
      versions.map((version) => ({version, reference: `${packageName}@${version}`})),
    resolve: async (reference) => release(reference.slice(reference.lastIndexOf('@') + 1)),
    verifyRemote: false,
  };
}

describe('latest compatible upgrades', () => {
  it('suggests a reference from the code header, never from another ID', () => {
    expect(
      suggestReferenceFromCode(encode(`// ID: sample\n${stampedHeader}\nthrow 1;\n`), id),
    ).toEqual({
      reference: packageName,
      version: '1.0.0',
      package: packageName,
      repository: 'https://github.com/outside-editor/sample',
      basis: 'code-header',
    });
    expect(
      suggestReferenceFromCode(
        encode('// ID: sample\n// Version: 4.0.35\n// Repository: https://github.com/a/b.git\n'),
        id,
      ),
    ).toEqual({
      reference: 'https://github.com/a/b',
      version: '4.0.35',
      repository: 'https://github.com/a/b',
      basis: 'code-header',
    });
    expect(suggestReferenceFromCode(encode(`// ID: other\n${stampedHeader}\n`), id)).toBe(
      undefined,
    );
    // The header ends at the first line that is not a comment.
    expect(
      suggestReferenceFromCode(encode(`// ID: sample\nconst x = 1;\n${stampedHeader}\n`), id),
    ).toBe(undefined);
    expect(
      suggestReferenceFromCode(encode('// ID: sample\n// ID: sample\n// Package: a\n'), id),
    ).toBe(undefined);
  });

  it('ends the header at a bare `//`, so a composite bundle still suggests its reference', () => {
    // The shape `bundleHeader` writes: a bare `//`, then one `ID:` line per bundled member.
    const composite = [
      '// Name: Sample',
      '// ID: sample',
      '// By: Someone',
      '// Version: 4.0.35',
      '// Repository: https://github.com/outside-editor/sample',
      `// Package: ${packageName}`,
      '// License: See the bundled extension notices below.',
      '//',
      '// Bundled extensions:',
      '// - Name: Sample',
      '//   ID: sample',
      '//   License: MPL-2.0',
      '// - Name: Helper',
      '//   ID: helper',
      '//   License: MIT',
      '(function () {})();',
    ].join('\n');
    expect(suggestReferenceFromCode(encode(composite), id)).toEqual({
      reference: packageName,
      version: '4.0.35',
      package: packageName,
      repository: 'https://github.com/outside-editor/sample',
      basis: 'code-header',
    });
    // Nothing after the bare `//` belongs to the header, not even a matching ID.
    expect(suggestReferenceFromCode(encode(`//\n// ID: sample\n${stampedHeader}\n`), id)).toBe(
      undefined,
    );
  });

  it('lists the suggestion only for code of unknown source', async () => {
    const {archive, project} = stampedProject(stampedHeader);
    const [sample, other] = await listProjectExtensions(archive, project);
    expect(sample).toMatchObject({
      source: {kind: 'unknown'},
      suggestedReference: {reference: packageName, version: '1.0.0'},
    });
    expect(sample!.diagnostics.map((item) => item.code)).toContain('SOURCE_SUGGESTED');
    expect(other!.suggestedReference).toBe(undefined);
    const locked = lockedProject();
    expect(
      (await listProjectExtensions(locked.archive, locked.project))[0]!.suggestedReference,
    ).toBe(undefined);
  });

  it('uses a suggestion only when the request names it back', async () => {
    const {archive, project} = stampedProject(stampedHeader);
    const options = ports();
    const unconfirmed = await planProjectExtensionUpdate(
      archive,
      project,
      {[id]: {version: 'latest-compatible', format: 'remote-cacheable'}},
      options,
    );
    expect(unconfirmed.steps[0]!.diagnostics.map((item) => item.code)).toContain(
      'INSTALLED_VERSION_UNKNOWN',
    );
    expect(unconfirmed.blocked).toBe(true);
    expect(options.resolved).toEqual([]);

    const plan = await planProjectExtensionUpdate(
      archive,
      project,
      {[id]: {version: 'latest-compatible', format: 'remote-cacheable', reference: packageName}},
      options,
    );
    expect(options.resolved).toEqual([`${packageName}@1.1.0`]);
    expect(plan.blocked).toBe(false);
    expect(plan.steps[0]).toMatchObject({
      change: 'version-and-format',
      to: {version: '1.1.0', format: 'remote-cacheable', url: cdn('1.1.0')},
    });
    const result = await applyProjectExtensionUpdate(archive, project, plan, options);
    expect((await listProjectExtensions(result.archive, result.project))[0]).toMatchObject({
      format: 'remote-cacheable',
      version: '1.1.0',
      source: {kind: 'npm', package: packageName, version: '1.1.0'},
    });
  });

  it('takes the newest stable release within ^installed and only reports a newer major', async () => {
    const {archive, project} = lockedProject();
    const request = {[id]: {version: 'latest-compatible'}};
    const options = ports('3.0.0');
    const plan = await planProjectExtensionUpdate(archive, project, request, options);
    expect(options.resolved).toEqual([`${packageName}@1.1.0`]);
    expect(plan.blocked).toBe(false);
    expect(plan.steps[0]).toMatchObject({
      change: 'version',
      to: {version: '1.1.0', reference: `${packageName}@1.1.0`},
    });
    expect(plan.steps[0]!.diagnostics.map((item) => item.code)).toContain('NEWER_MAJOR_AVAILABLE');

    // Prereleases and other majors are never chosen; nothing compatible keeps the code.
    const none = await planProjectExtensionUpdate(
      archive,
      project,
      request,
      listing(['0.9.0', '1.5.0-beta.1', '2.0.0']),
    );
    expect(none.steps[0]).toMatchObject({change: 'none', blocked: false});
    expect(none.steps[0]!.diagnostics.map((item) => item.code)).toEqual([
      'NEWER_MAJOR_AVAILABLE',
      'NO_COMPATIBLE_RELEASE',
    ]);

    const failed = await planProjectExtensionUpdate(archive, project, request, {
      listVersions: async () => {
        throw new Error('registry down');
      },
    });
    expect(failed.steps[0]!.diagnostics.map((item) => item.code)).toEqual(['RESOLVE_FAILED']);

    // A resolver that answers with another version than the one chosen is not trusted.
    const wrong = await planProjectExtensionUpdate(
      archive,
      project,
      request,
      listing(['1.2.0'], () => published('2.0.0')),
    );
    expect(wrong.steps[0]!.diagnostics.map((item) => item.code)).toEqual(['RESOLVE_FAILED']);
    expect(wrong.blocked).toBe(true);
  });

  it('keeps every existing check for a compatible release', async () => {
    const {archive, project} = lockedProject();
    const request = {[id]: {version: 'latest-compatible'}};
    const check = async (options: Parameters<typeof published>[1]) =>
      planProjectExtensionUpdate(
        archive,
        project,
        request,
        listing(['1.2.0'], (version) => published(version, options)),
      );
    // Compatible by version, yet unsandboxed, without a used block or for another ID: refused.
    const wider = await check({execution: 'unsandboxed'});
    expect(wider.steps[0]!.diagnostics.map((item) => item.code)).toContain('EXECUTION_WIDENED');
    expect(wider.blocked).toBe(true);
    const removed = await check({opcodes: ['stop']});
    expect(removed.steps[0]!.diagnostics.map((item) => item.code)).toContain(
      'BLOCK_IN_USE_REMOVED',
    );
    const otherId = await check({extensionId: 'other'});
    expect(otherId.steps[0]!.diagnostics.map((item) => item.code)).toEqual(['ID_MISMATCH']);
    expect((await check({})).blocked).toBe(false);
  });

  it('identifies code without a version header by the release that published the same bytes', async () => {
    const {archive, project} = stampedProject('// Description: names no version');
    const [listed] = await listProjectExtensions(archive, project);
    expect(listed!.suggestedReference).toBe(undefined);
    const asked: string[] = [];
    const options = {
      ...ports(),
      locatePublished: async (code: {id: string; sha256: string}) => {
        asked.push(code.id);
        return code.id === id && code.sha256 === listed!.sha256 ? cdn('1.0.0') : undefined;
      },
    };
    const [sample, other] = await listProjectExtensions(archive, project, options);
    expect(asked.sort()).toEqual(['other', id]);
    expect(sample!.suggestedReference).toEqual({
      reference: packageName,
      package: packageName,
      version: '1.0.0',
      basis: 'published-code',
    });
    const codes = sample!.diagnostics.map((item) => item.code);
    expect(codes).toContain('SOURCE_IDENTIFIED');
    expect(codes).not.toContain('SOURCE_UNKNOWN');
    expect(codes).not.toContain('SOURCE_SUGGESTED');
    expect(other!.suggestedReference).toBe(undefined);

    // Nothing is claimed, so nothing needs the person's confirmation.
    const selected = await planProjectExtensionUpgrades(archive, project, {...options, only: [id]});
    expect(selected.upgrades[0]).toMatchObject({
      upgrade: true,
      blockedBy: [],
      needsConfirmation: false,
      step: {to: {version: '1.1.0', format: 'remote-cacheable'}},
    });
    const single = {[id]: {version: 'latest-compatible', format: 'remote-cacheable'}} as const;
    const plan = await planProjectExtensionUpdate(archive, project, single, options);
    expect(plan.steps[0]).toMatchObject({blocked: false, to: {version: '1.1.0'}});
    const result = await applyProjectExtensionUpdate(archive, project, plan, options);
    expect((await listProjectExtensions(result.archive, result.project))[0]).toMatchObject({
      version: '1.1.0',
      source: {kind: 'npm', package: packageName, version: '1.1.0'},
    });
  });

  it('looks up only code whose version is not named, and treats a failed lookup as unknown', async () => {
    const never = {
      locatePublished: async (code: {id: string}) => {
        if (code.id === id) throw new Error('looked up');
        return undefined;
      },
    };
    const stamped = stampedProject(stampedHeader);
    expect(
      (await listProjectExtensions(stamped.archive, stamped.project, never))[0]!.suggestedReference,
    ).toMatchObject({basis: 'code-header'});
    const asked: string[] = [];
    const locked = lockedProject();
    await listProjectExtensions(locked.archive, locked.project, {
      locatePublished: async (code) => {
        asked.push(code.id);
        return undefined;
      },
    });
    expect(asked).not.toContain(id);

    const unnamed = stampedProject('// Description: names no version');
    for (const locatePublished of [
      never.locatePublished,
      // An address that names no exact version does not say which release this is.
      async () => `https://cdn.jsdelivr.net/npm/${packageName}@latest/dist/sample.js`,
    ]) {
      const [sample] = await listProjectExtensions(unnamed.archive, unnamed.project, {
        locatePublished,
      });
      expect(sample!.suggestedReference).toBe(undefined);
      expect(sample!.diagnostics.map((item) => item.code)).toContain('SOURCE_UNKNOWN');
    }
  });

  it('keeps identified code that is another build of the extension', async () => {
    const {archive, project} = stampedProject('// Description: names no version');
    const {upgrades} = await planProjectExtensionUpgrades(archive, project, {
      ...ports(),
      locatePublished: async (code) =>
        code.id === id
          ? `https://cdn.jsdelivr.net/npm/${packageName}@1.0.0/dist/sample.startup-flags.js`
          : undefined,
      only: [id],
    });
    expect(upgrades[0]!.blockedBy).toEqual(['VARIANT_REPLACED']);
  });

  it('plans every extension at once and reports what blocks each', async () => {
    const {archive, project} = stampedProject(stampedHeader);
    const first = await planProjectExtensionUpgrades(archive, project, ports());
    expect(
      first.upgrades.map(({id: extensionId, upgrade, blockedBy, needsConfirmation}) => ({
        extensionId,
        upgrade,
        blockedBy,
        needsConfirmation,
      })),
    ).toEqual([
      {
        extensionId: id,
        upgrade: false,
        // Nothing resolved, so nothing has an address for the remote form either.
        blockedBy: ['INSTALLED_VERSION_UNKNOWN', 'URL_REQUIRED'],
        needsConfirmation: true,
      },
      {
        extensionId: 'other',
        upgrade: false,
        blockedBy: ['INSTALLED_VERSION_UNKNOWN', 'URL_REQUIRED'],
        needsConfirmation: false,
      },
    ]);

    const confirmed = await planProjectExtensionUpgrades(archive, project, {
      ...ports(),
      confirmedSuggestions: [id],
    });
    expect(confirmed.upgrades[0]).toMatchObject({
      upgrade: true,
      blockedBy: [],
      needsConfirmation: false,
      request: {version: 'latest-compatible', format: 'remote-cacheable', reference: packageName},
      step: {to: {version: '1.1.0', format: 'remote-cacheable'}},
    });
    expect(confirmed.plan.blocked).toBe(true);

    const options = ports();
    const selected = await planProjectExtensionUpgrades(archive, project, {
      ...options,
      confirmedSuggestions: [id],
      only: confirmed.upgrades
        .filter((item) => item.upgrade && !item.blockedBy.length)
        .map((item) => item.id),
    });
    expect(selected.plan.blocked).toBe(false);
    const result = await applyProjectExtensionUpdate(archive, project, selected.plan, options);
    const [sample, other] = await listProjectExtensions(result.archive, result.project);
    expect(sample).toMatchObject({format: 'remote-cacheable', version: '1.1.0'});
    expect(other).toMatchObject({format: 'embedded-data', source: {kind: 'unknown'}});
    await expect(
      planProjectExtensionUpgrades(archive, project, {...ports(), only: ['missing']}),
    ).rejects.toMatchObject({code: 'NOT_USED'});
  });

  it('requests a wider execution mode only for the IDs the person confirmed', async () => {
    const {archive, project} = stampedProject(stampedHeader);
    const options = () => ({
      ...listing(['1.2.0'], (version) => published(version, {execution: 'unsandboxed'})),
      confirmedSuggestions: [id],
      only: [id],
    });
    const asked = await planProjectExtensionUpgrades(archive, project, options());
    expect(asked.upgrades[0]).toMatchObject({
      upgrade: true,
      blockedBy: ['EXECUTION_WIDENED'],
      needsConfirmation: false,
      needsExecutionConfirmation: true,
    });
    expect(asked.upgrades[0]!.request.allowExecutionChange).toBe(undefined);
    // Confirming another ID does not widen this one.
    const elsewhere = await planProjectExtensionUpgrades(archive, project, {
      ...options(),
      allowExecutionChange: ['other'],
    });
    expect(elsewhere.upgrades[0]!.blockedBy).toEqual(['EXECUTION_WIDENED']);

    const allowed = await planProjectExtensionUpgrades(archive, project, {
      ...options(),
      allowExecutionChange: [id],
    });
    expect(allowed.upgrades[0]).toMatchObject({
      upgrade: true,
      blockedBy: [],
      needsExecutionConfirmation: false,
      request: {allowExecutionChange: true},
      step: {to: {version: '1.2.0', execution: 'unsandboxed'}},
    });
    expect(
      allowed.upgrades[0]!.step.diagnostics.find((item) => item.code === 'EXECUTION_WIDENED'),
    ).toMatchObject({severity: 'warning'});
    expect(allowed.plan.blocked).toBe(false);
    const result = await applyProjectExtensionUpdate(archive, project, allowed.plan, options());
    const [sample] = await listProjectExtensions(result.archive, result.project);
    expect(sample).toMatchObject({version: '1.2.0', execution: 'unsandboxed'});
  });
});

describe('extensions loaded from an ordinary address', () => {
  const project = (url: string, blocks: Record<string, unknown> = {a: {opcode: 'sample_go'}}) => ({
    targets: [{isStage: true, blocks}],
    extensions: [id],
    extensionURLs: {[id]: url},
  });

  it('lists them offline, with the package and version a jsDelivr address names', async () => {
    const [sample] = await listProjectExtensions({}, project(cdn('1.0.0')));
    expect(sample).toMatchObject({
      id,
      format: 'remote-cacheable',
      url: cdn('1.0.0'),
      source: {kind: 'unknown'},
      suggestedReference: {reference: packageName, version: '1.0.0', basis: 'address'},
    });
    expect(sample).not.toHaveProperty('sha256');
    expect(sample!.diagnostics.map(({code}) => code)).toEqual([
      'UNPINNED_URL',
      'SOURCE_UNKNOWN',
      'SOURCE_SUGGESTED',
    ]);
  });

  it('reads the digest when a fetch is given, and still lists code it cannot read', async () => {
    const {fetch} = ports();
    const [read] = await listProjectExtensions({}, project(cdn('1.0.0')), {fetch});
    expect(read).toMatchObject({sha256: hex(bundleOf('1.0.0'))});
    expect(read).not.toHaveProperty('byteLength');
    for (const url of ['https://example.test/sample.js', 'http://localhost:8000/sample.js']) {
      const [unread] = await listProjectExtensions({}, project(url), {fetch});
      expect(unread).toMatchObject({id, url});
      expect(unread).not.toHaveProperty('sha256');
      expect(unread).not.toHaveProperty('suggestedReference');
    }
  });

  it('names a version only from an exact one, and a repository from a GitHub address', async () => {
    const suggestion = async (url: string) =>
      (await listProjectExtensions({}, project(url)))[0]!.suggestedReference;
    const npm = 'https://cdn.jsdelivr.net/npm/';
    expect(await suggestion(`${npm}${packageName}@latest/dist/sample.js`)).toEqual({
      reference: packageName,
      package: packageName,
      basis: 'address',
    });
    expect(await suggestion('https://cdn.jsdelivr.net/gh/o/r@v1.2.3/sample.js')).toMatchObject({
      reference: 'https://github.com/o/r',
      version: '1.2.3',
    });
    expect(await suggestion(`https://example.test/npm/${packageName}@1.0.0/sample.js`)).toBe(
      undefined,
    );
  });

  it('leaves out an address whose extension the project does not declare', async () => {
    expect(
      await listProjectExtensions({}, {...project(cdn('1.0.0')), extensions: []}),
    ).toHaveLength(0);
  });

  it('upgrades within the compatible range only after the address is confirmed', async () => {
    const input = project(cdn('1.0.0'));
    const before = await planProjectExtensionUpgrades({}, input, ports());
    expect(before.upgrades[0]).toMatchObject({
      needsConfirmation: true,
      blockedBy: ['INSTALLED_VERSION_UNKNOWN'],
    });
    const {plan, upgrades} = await planProjectExtensionUpgrades({}, input, {
      ...ports(),
      confirmedSuggestions: [id],
    });
    expect(upgrades[0]).toMatchObject({upgrade: true, blockedBy: []});
    const result = await applyProjectExtensionUpdate({}, input, plan);
    expect(result.project.extensionURLs).toEqual({});
    const [after] = await listProjectExtensions(result.archive, result.project);
    expect(after).toMatchObject({
      version: '1.1.0',
      format: 'remote-cacheable',
      url: cdn('1.1.0'),
      sha256: hex(bundleOf('1.1.0')),
      source: {kind: 'npm', version: '1.1.0'},
    });
    expect(input.extensionURLs).toEqual({[id]: cdn('1.0.0')});
  });

  it('updates to an exact version even when the present code cannot be read', async () => {
    const input = project('https://example.test/gone.js');
    const plan = await planProjectExtensionUpdate(
      {},
      input,
      {[id]: {reference: packageName, version: '1.1.0'}},
      ports(),
    );
    expect(plan).toMatchObject({blocked: false, steps: [{change: 'version'}]});
    expect(plan.steps[0]!.from).not.toHaveProperty('sha256');
    const result = await applyProjectExtensionUpdate({}, input, plan);
    expect((await listProjectExtensions(result.archive, result.project))[0]).toMatchObject({
      version: '1.1.0',
    });
  });

  it('pins or embeds the same code once its version is named', async () => {
    const input = project(cdn('1.0.0'));
    for (const format of ['remote-cacheable', 'embedded-file'] as const) {
      const options = ports();
      const plan = await planProjectExtensionUpdate(
        {},
        input,
        {[id]: {reference: packageName, version: '1.0.0', format}},
        options,
      );
      expect(plan).toMatchObject({blocked: false});
      const result = await applyProjectExtensionUpdate({}, input, plan, {fetch: options.fetch});
      expect(result.project.extensionURLs).toEqual({});
      expect((await listProjectExtensions(result.archive, result.project))[0]).toMatchObject({
        version: '1.0.0',
        format,
        sha256: hex(bundleOf('1.0.0')),
      });
    }
  });

  it('does not guess how unidentified code runs in order to embed it', async () => {
    const plan = await planProjectExtensionUpdate(
      {},
      project(cdn('1.0.0')),
      {[id]: {format: 'embedded-file'}},
      ports(),
    );
    expect(plan.blocked).toBe(true);
    expect(plan.steps[0]!.diagnostics.map(({code}) => code)).toContain('CODE_UNAVAILABLE');
  });

  it('asks before recording unsandboxed code whose execution mode was never recorded', async () => {
    const code = bundleOf('3.0.0');
    for (const url of [cdn('3.0.0'), dataUrl(code)]) {
      const input = project(url);
      const request = {reference: packageName, version: '3.0.0'};
      const plan = await planProjectExtensionUpdate({}, input, {[id]: request}, ports());
      expect(plan.steps[0]!.diagnostics.map(({code: found}) => found)).toContain(
        'EXECUTION_WIDENED',
      );
      expect(plan.blocked).toBe(true);
      const allowed = await planProjectExtensionUpdate(
        {},
        input,
        {[id]: {...request, allowExecutionChange: true}},
        ports(),
      );
      const result = await applyProjectExtensionUpdate({}, input, allowed);
      expect((await listProjectExtensions(result.archive, result.project))[0]).toMatchObject({
        version: '3.0.0',
        execution: 'unsandboxed',
      });
    }
  });

  describe('a release that runs both sandboxed and unsandboxed', () => {
    const offering = (runtime?: ExtensionRuntimeDeclaration): ProjectExtensionPlanOptions => ({
      ...ports(),
      resolve: async () => published('1.1.0', {execution: 'optional', runtime}),
    });
    const recorded = async (execution: 'sandboxed' | 'unsandboxed') => {
      const {archive, project: input} = lockedProject();
      const text = JSON.stringify(input).replace(
        /("id":"sample".*?"execution":)"[a-z]+"/u,
        `$1"${execution}"`,
      );
      const projectWithMode = JSON.parse(text) as typeof input;
      expect((await listProjectExtensions(archive, projectWithMode))[0]!.execution).toBe(execution);
      return {archive, input: projectWithMode};
    };
    const codes = (plan: {steps: readonly {diagnostics: readonly {code: string}[]}[]}) =>
      plan.steps[0]!.diagnostics.map(({code}) => code).filter((code) => /^EXECUTION/u.test(code));

    it.each(['sandboxed', 'unsandboxed'] as const)(
      'keeps %s when the project records it',
      async (execution) => {
        const {archive, input} = await recorded(execution);
        const plan = await planProjectExtensionUpdate(
          archive,
          input,
          {[id]: {version: '1.1.0', allowExecutionChange: true}},
          offering(),
        );
        expect(plan.blocked).toBe(false);
        expect(codes(plan)).toEqual([]);
        const result = await applyProjectExtensionUpdate(archive, input, plan);
        // Reading it back also checks that the lock accepts the version 3 descriptor.
        expect((await listProjectExtensions(result.archive, result.project))[0]).toMatchObject({
          version: '1.1.0',
          execution,
        });
      },
    );

    it('changes a recorded mode only when it is named', async () => {
      for (const [from, to, code] of [
        ['sandboxed', 'unsandboxed', 'EXECUTION_WIDENED'],
        ['unsandboxed', 'sandboxed', 'EXECUTION_NARROWED'],
      ] as const) {
        const {archive, input} = await recorded(from);
        const plan = await planProjectExtensionUpdate(
          archive,
          input,
          {[id]: {version: '1.1.0', execution: to}},
          offering(),
        );
        expect(plan).toMatchObject({blocked: false, steps: [{to: {execution: to}}]});
        expect(codes(plan)).toEqual([code]);
      }
    });

    it('asks for the mode of code that records none, and never guesses it', async () => {
      for (const url of [cdn('1.0.0'), dataUrl(bundleOf('1.0.0'))]) {
        const input = project(url);
        const request = {reference: packageName, version: '1.1.0'};
        const plan = await planProjectExtensionUpdate(
          {},
          input,
          {[id]: {...request, allowExecutionChange: true}},
          offering(),
        );
        expect(plan.blocked).toBe(true);
        expect(codes(plan)).toEqual(['EXECUTION_UNRECORDED']);
        for (const execution of ['sandboxed', 'unsandboxed'] as const) {
          const chosen = await planProjectExtensionUpdate(
            {},
            input,
            {[id]: {...request, execution}},
            offering(),
          );
          const result = await applyProjectExtensionUpdate({}, input, chosen);
          expect((await listProjectExtensions(result.archive, result.project))[0]).toMatchObject({
            version: '1.1.0',
            execution,
          });
        }
      }
    });

    it('reports the missing choice for each extension of a one-click upgrade', async () => {
      const input = project(cdn('1.0.0'));
      const options = {...offering(), confirmedSuggestions: [id]};
      const asked = await planProjectExtensionUpgrades({}, input, options);
      expect(asked.upgrades[0]).toMatchObject({
        blockedBy: ['EXECUTION_UNRECORDED'],
        needsExecutionChoice: true,
        needsExecutionConfirmation: false,
      });
      const chosen = await planProjectExtensionUpgrades({}, input, {
        ...options,
        execution: {[id]: 'unsandboxed'},
      });
      expect(chosen.upgrades[0]).toMatchObject({
        upgrade: true,
        blockedBy: [],
        needsExecutionChoice: false,
        step: {to: {execution: 'unsandboxed'}},
      });
    });

    it('takes a runtime declaration from it as from version 2', async () => {
      const {archive, input} = await recorded('unsandboxed');
      const plan = await planProjectExtensionUpdate(
        archive,
        input,
        {[id]: {version: '1.1.0', allowExecutionChange: true}},
        offering({dependencies: [], capabilities: ['camera']}),
      );
      expect(plan.steps[0]!.to).toMatchObject({execution: 'unsandboxed', capabilities: ['camera']});
    });

    it('refuses a mode the release is not published for', async () => {
      const {archive, input} = await recorded('sandboxed');
      const plan = await planProjectExtensionUpdate(
        archive,
        input,
        {[id]: {version: '1.1.0', execution: 'unsandboxed'}},
        ports(),
      );
      expect(plan.blocked).toBe(true);
      expect(codes(plan)).toEqual(['EXECUTION_UNSUPPORTED']);
    });
  });

  describe('another build the package ships', () => {
    const variant = (version: string) =>
      cdn(version).replace('sample.js', 'sample.startup-flags.js');
    const flagged = (version: string) =>
      `// ID: ${id}\n// Version: ${version}\n// Package: ${packageName}\n\n(() => { const flags = {"X":true};\n${bundleOf(version)}})();\n`;
    const shipping = (scripts?: string[]): ProjectExtensionPlanOptions => {
      const options = ports();
      return {
        ...options,
        resolve: async (reference, signal) => ({
          ...(await options.resolve!(reference, signal)),
          ...(scripts ? {scripts} : {}),
        }),
      };
    };
    const found = async (
      url: string,
      options: ProjectExtensionPlanOptions,
      request: Record<string, unknown> = {},
    ) => {
      const plan = await planProjectExtensionUpdate(
        {},
        project(url),
        {[id]: {reference: packageName, version: '1.1.0', ...request}},
        options,
      );
      const {severity, message} =
        plan.steps[0]!.diagnostics.find(({code}) => code === 'VARIANT_REPLACED') ?? {};
      return {blocked: plan.blocked, severity, message};
    };

    it('is not quietly replaced by the ordinary one in an upgrade', async () => {
      const {upgrades} = await planProjectExtensionUpgrades({}, project(variant('1.0.0')), {
        ...shipping(['sample.js', 'sample.startup-flags.js']),
        confirmedSuggestions: [id],
      });
      expect(upgrades[0]).toMatchObject({blockedBy: ['VARIANT_REPLACED']});
    });

    it('is replaced only when the address of the code to install is given', async () => {
      const options = shipping(['sample.js', 'sample.startup-flags.js']);
      const stopped = await found(variant('1.0.0'), options);
      expect(stopped).toMatchObject({blocked: true, severity: 'error'});
      expect(stopped.message).toContain('sample.startup-flags.js');
      expect(await found(variant('1.0.0'), options, {url: cdn('1.1.0')})).toMatchObject({
        blocked: false,
        severity: 'warning',
      });
    });

    it('stops when the files are unknown, and only warns when the name is gone', async () => {
      expect(await found(variant('1.0.0'), shipping())).toMatchObject({severity: 'error'});
      expect(await found(variant('1.0.0'), shipping(['sample.js']))).toMatchObject({
        blocked: false,
        severity: 'warning',
      });
    });

    it('is recognized in an embedded copy that sets startup flags', async () => {
      expect(await found(dataUrl(flagged('1.0.0')), shipping(['sample.js']))).toMatchObject({
        blocked: true,
        severity: 'error',
      });
    });

    it('is suspected in an embedded copy whose header follows other notices', async () => {
      const bundled = `/*! @license\nThird-party notices\n*/\n${bundleOf('1.0.0')}`;
      expect(await found(dataUrl(bundled), shipping(['sample.js']))).toMatchObject({
        blocked: false,
        severity: 'warning',
      });
    });

    it('says nothing about the ordinary build or a move to another package', async () => {
      const options = shipping(['sample.js', 'sample.startup-flags.js']);
      for (const url of [
        cdn('1.0.0'),
        cdn('1.0.0').replace('.js', '.min.js'),
        dataUrl(bundleOf('1.0.0')),
        'https://cdn.jsdelivr.net/npm/@elsewhere/sample@1.0.0/dist/other.js',
      ])
        expect(await found(url, options)).toEqual({blocked: false});
    });
  });
});
