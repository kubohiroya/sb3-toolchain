// SPDX-License-Identifier: MPL-2.0

import {assert} from './assert';
import {COMPOSITE_BUNDLE_LICENSE} from './bundle-header';
import {extensionHeaderMetadata, unsandboxedRequirement} from './extension-dependencies';
import {validateExtensionBundleMetadata} from './extension-bundle-metadata';
import {memberXmlSource, mentionsXmlBlocks} from './extension-bundle-xml';
import type {ExtensionHeaderMetadata, UnsandboxedRequirement} from './extension-dependencies';
import type {ExtensionModuleBuild, ExtensionModuleBuildReport} from './extension-module-bundle';
import type {
  EmbeddedExtension,
  ExtensionBundleConfiguration,
  ExtensionBundleMemberParentGroup,
  ProjectJson,
  UnknownRecord,
} from './types';

export const extensionBundleRecoveryMarker = 'SB3-Toolchain-Reversible-Bundle-v1';

export interface ExtensionBundleComponent {
  contents: string;
  extension: EmbeddedExtension;
  metadata: ExtensionHeaderMetadata;
  originalContents: Buffer;
}

export interface ExtensionBundleCounts {
  extensionStorage: number;
  extensionUrls: number;
  opcodes: number;
  projectExtensions: number;
}

export interface ExtensionBundlePlan {
  bundle: ExtensionBundleConfiguration;
  components: ExtensionBundleComponent[];
  contents: Buffer;
  counts: ExtensionBundleCounts;
  moduleBuild?: ExtensionModuleBuildReport;
}

export interface BuildExtensionBundlesInput {
  extensionBundles: ExtensionBundleConfiguration[];
  extensionContents: Map<string, Uint8Array>;
  extensions: EmbeddedExtension[];
  project: ProjectJson;
  moduleBuilds?: ReadonlyMap<string, ExtensionModuleBuild>;
}

export interface BuildExtensionBundlesResult {
  bundlePlans: ExtensionBundlePlan[];
  extensionContents: Map<string, Uint8Array>;
  extensions: EmbeddedExtension[];
  project: ProjectJson;
}

function isObject(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateBundleId(id: unknown, description = 'Extension bundle ID'): string {
  assert(
    typeof id === 'string' && /^[a-z0-9]+$/u.test(id),
    `${description} must use TurboWarp's [a-z0-9]+ format: ${JSON.stringify(id)}`,
  );
  return id;
}

/**
 * Shown in the palette when a bundle runs sandboxed although a member declared
 * `// Unsandboxed: required` (the members then do not run) or `optional` (they run with less).
 */
export const defaultSandboxedNotices: Readonly<
  Record<'required' | 'optional', Readonly<Record<string, string>>>
> = Object.freeze({
  required: Object.freeze({
    en:
      'This extension must run without the sandbox.\n' +
      'Load the project again and, in the extension\n' +
      'security dialog, check "Run without sandbox"\n' +
      'before allowing it.',
    ja:
      'この拡張機能はサンドボックスなしで実行する必要があります。\n' +
      'プロジェクトを開き直し、拡張機能セキュリティの画面で\n' +
      '「サンドボックスなしで実行する」にチェックを付けてから\n' +
      '許可してください。',
  }),
  optional: Object.freeze({
    en:
      'Running in the sandbox: some features are unavailable.\n' +
      'To use them, load the project again and check\n' +
      '"Run without sandbox" in the extension security dialog.',
    ja:
      'サンドボックス内で実行中のため、一部の機能が使えません。\n' +
      '使うには、プロジェクトを開き直し、拡張機能セキュリティの画面で\n' +
      '「サンドボックスなしで実行する」にチェックを付けてください。',
  }),
});

/**
 * Derives a bundle's requirement from its members' declarations: any `required` member makes the
 * bundle required; otherwise any `optional` member makes it optional; it is `not-needed` only when
 * every member says so. `null` means no member declares anything.
 */
export function bundleUnsandboxedRequirement(
  components: readonly Pick<ExtensionBundleComponent, 'metadata'>[],
): UnsandboxedRequirement | null {
  const declared = components.map((component) => unsandboxedRequirement(component.metadata));
  if (declared.includes('required')) return 'required';
  if (declared.includes('optional')) return 'optional';
  if (declared.length > 0 && declared.every((requirement) => requirement === 'not-needed')) {
    return 'not-needed';
  }
  return null;
}

function validateSandboxedNotice(notice: unknown, bundleId: string): Record<string, string> {
  assert(
    isObject(notice) && Object.keys(notice).length > 0,
    `Extension bundle ${bundleId} sandboxedNotice must be a non-empty object of locale messages.`,
  );
  const validated: Record<string, string> = {};
  for (const [locale, message] of Object.entries(notice)) {
    assert(
      /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/u.test(locale),
      `Extension bundle ${bundleId} sandboxedNotice locale must be a lowercase language tag: ` +
        JSON.stringify(locale),
    );
    assert(
      typeof message === 'string' && message.trim().length > 0,
      `Extension bundle ${bundleId} sandboxedNotice.${locale} must be a non-empty string.`,
    );
    validated[locale] = message;
  }
  return validated;
}

function validateBundleName(name: unknown): string {
  assert(
    typeof name === 'string' && name.trim() === name && name.length > 0 && !/[\r\n]/u.test(name),
    `Extension bundle name must be a non-empty single line: ${JSON.stringify(name)}`,
  );
  return name;
}

const PALETTE_GROUP_ID_PATTERN = /^[A-Za-z0-9_-]+$/u;
const PALETTE_GROUP_COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/u;

function validateMemberParentGroups(
  value: unknown,
  bundleId: string,
  members: string[],
): ExtensionBundleMemberParentGroup[] {
  const label = `Extension bundle ${bundleId} memberParentGroups`;
  assert(Array.isArray(value) && value.length > 0, `${label} must be a non-empty array.`);
  const memberIds = new Set(members);
  const groupIds = new Set<string>();
  const parentOf = new Map<string, string>();
  return (value as unknown[]).map((group, index) => {
    assert(isObject(group), `${label}[${index}] must be an object.`);
    const known = new Set(['id', 'name', 'menuIconURI', 'color1', 'color2', 'color3', 'members']);
    for (const key of Object.keys(group)) {
      assert(known.has(key), `${label}[${index}] has an unknown property: ${key}`);
    }
    const {id} = group;
    assert(
      typeof id === 'string' && PALETTE_GROUP_ID_PATTERN.test(id),
      `${label}[${index}].id must match [A-Za-z0-9_-]+: ${JSON.stringify(id)}`,
    );
    assert(!groupIds.has(id), `${label} repeats group ID: ${id}`);
    groupIds.add(id);
    assert(!memberIds.has(id), `${label} group ID collides with a member: ${id}`);
    for (const memberId of members) {
      assert(
        !id.startsWith(`${memberId}-`),
        `${label} group ID may collide with a group of member ${memberId}: ${id}`,
      );
    }
    const {name} = group;
    if (typeof name === 'string') {
      assert(name.length > 0, `${label}.${id}.name must not be empty.`);
    } else {
      assert(
        isObject(name) && Object.keys(name).length > 0,
        `${label}.${id}.name must be a non-empty string or an object of texts by locale.`,
      );
      for (const [locale, text] of Object.entries(name)) {
        assert(
          /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/u.test(locale),
          `${label}.${id}.name locale must be a lowercase language tag: ${JSON.stringify(locale)}`,
        );
        assert(
          typeof text === 'string' && text.length > 0,
          `${label}.${id}.name.${locale} must be a non-empty string.`,
        );
      }
    }
    assert(
      group.menuIconURI === undefined ||
        (typeof group.menuIconURI === 'string' && group.menuIconURI.length > 0),
      `${label}.${id}.menuIconURI must be a non-empty string when present.`,
    );
    for (const key of ['color1', 'color2', 'color3'] as const) {
      assert(
        group[key] === undefined ||
          (typeof group[key] === 'string' && PALETTE_GROUP_COLOR_PATTERN.test(group[key])),
        `${label}.${id}.${key} must be a #RRGGBB colour when present.`,
      );
    }
    assert(
      Array.isArray(group.members) && group.members.length > 0,
      `${label}.${id}.members must be a non-empty array.`,
    );
    const groupMembers: string[] = [];
    for (const memberId of group.members as unknown[]) {
      assert(
        typeof memberId === 'string' && memberIds.has(memberId),
        `${label}.${id} names a non-member: ${JSON.stringify(memberId)}`,
      );
      const existing = parentOf.get(memberId);
      assert(
        existing === undefined,
        `${label}: member ${memberId} belongs to more than one parent group (${existing}, ${id}).`,
      );
      parentOf.set(memberId, id);
      groupMembers.push(memberId);
    }
    return {
      id,
      name: typeof name === 'string' ? name : {...(name as Record<string, string>)},
      ...(group.menuIconURI === undefined ? {} : {menuIconURI: group.menuIconURI as string}),
      ...(group.color1 === undefined ? {} : {color1: group.color1 as string}),
      ...(group.color2 === undefined ? {} : {color2: group.color2 as string}),
      ...(group.color3 === undefined ? {} : {color3: group.color3 as string}),
      members: groupMembers,
    };
  });
}

export function validateExtensionBundleConfigurations(
  extensionBundles: unknown,
  extensions: EmbeddedExtension[],
): ExtensionBundleConfiguration[] {
  if (extensionBundles === undefined) return [];
  assert(
    Array.isArray(extensionBundles),
    'embedded-extensions.json extensionBundles must be an array.',
  );

  const extensionsById = new Map(extensions.map((extension) => [extension.id, extension]));
  const bundleIds = new Set<string>();
  const bundledMemberIds = new Set<string>();

  return (extensionBundles as unknown[]).map((bundle, bundleIndex) => {
    assert(isObject(bundle), `Extension bundle ${bundleIndex} must be an object.`);
    const id = validateBundleId(bundle.id, `Extension bundle ${bundleIndex} ID`);
    const name = validateBundleName(bundle.name);
    assert(
      bundle.buildMode === undefined ||
        bundle.buildMode === 'classic' ||
        bundle.buildMode === 'module',
      `Invalid buildMode for extension bundle ${id}.`,
    );
    assert(
      bundle.paletteGroups === undefined ||
        bundle.paletteGroups === 'single' ||
        bundle.paletteGroups === 'members',
      `Invalid paletteGroups for extension bundle ${id}.`,
    );
    assert(
      bundle.memberColors === undefined ||
        bundle.memberColors === 'bundle' ||
        bundle.memberColors === 'member',
      `Invalid memberColors for extension bundle ${id}.`,
    );
    if (bundle.sharedDependencies !== undefined) {
      assert(bundle.buildMode === 'module', `sharedDependencies requires buildMode module: ${id}`);
      assert(isObject(bundle.sharedDependencies), `sharedDependencies must be an object: ${id}`);
      for (const [name, version] of Object.entries(bundle.sharedDependencies)) {
        assert(
          /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u.test(name),
          `Invalid shared dependency name: ${name}`,
        );
        assert(
          typeof version === 'string' && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(version),
          `Shared dependency ${name} requires an exact version.`,
        );
      }
    }
    assert(!extensionsById.has(id), `Extension bundle ID collides with an extension: ${id}`);
    assert(!bundleIds.has(id), `Duplicate extension bundle ID: ${id}`);
    bundleIds.add(id);
    assert(
      Array.isArray(bundle.members) && bundle.members.length >= 2,
      `Extension bundle ${id} must contain at least two members.`,
    );
    assert(
      bundle.recoveryCapsule === undefined || typeof bundle.recoveryCapsule === 'boolean',
      `Extension bundle ${id} recoveryCapsule must be a boolean when present.`,
    );
    assert(
      bundle.blockEditorRegistrations === undefined ||
        typeof bundle.blockEditorRegistrations === 'boolean',
      `Extension bundle ${id} blockEditorRegistrations must be a boolean when present.`,
    );
    const blockEditorRegistrations = bundle.blockEditorRegistrations;
    assert(
      bundle.memberCleanup === undefined || typeof bundle.memberCleanup === 'boolean',
      `Extension bundle ${id} memberCleanup must be a boolean when present.`,
    );
    const memberCleanup = bundle.memberCleanup;
    const capsuleFlag = bundle.recoveryCapsule;
    const sandboxedNotice =
      bundle.sandboxedNotice === undefined
        ? undefined
        : validateSandboxedNotice(bundle.sandboxedNotice, id);

    const localMemberIds = new Set<string>();
    const members: string[] = [];
    for (const rawMemberId of bundle.members as unknown[]) {
      const memberId = validateBundleId(rawMemberId, `Extension bundle ${id} member ID`);
      assert(
        extensionsById.has(memberId),
        `Extension bundle ${id} has unknown member: ${memberId}`,
      );
      assert(!localMemberIds.has(memberId), `Extension bundle ${id} repeats member: ${memberId}`);
      assert(
        !bundledMemberIds.has(memberId),
        `Embedded extension belongs to more than one bundle: ${memberId}`,
      );
      localMemberIds.add(memberId);
      bundledMemberIds.add(memberId);
      members.push(memberId);
    }
    let memberParentGroups: ExtensionBundleMemberParentGroup[] | undefined;
    if (bundle.memberParentGroups !== undefined) {
      assert(
        bundle.paletteGroups === 'members',
        `Extension bundle ${id} memberParentGroups requires paletteGroups members.`,
      );
      memberParentGroups = validateMemberParentGroups(bundle.memberParentGroups, id, members);
    }
    return {
      id,
      members,
      name,
      ...(bundle.metadata === undefined
        ? {}
        : {metadata: validateExtensionBundleMetadata(bundle.metadata)}),
      ...(bundle.buildMode === undefined ? {} : {buildMode: bundle.buildMode}),
      ...(bundle.paletteGroups === undefined ? {} : {paletteGroups: bundle.paletteGroups}),
      ...(bundle.memberColors === undefined ? {} : {memberColors: bundle.memberColors}),
      ...(memberParentGroups === undefined ? {} : {memberParentGroups}),
      ...(bundle.sharedDependencies === undefined
        ? {}
        : {sharedDependencies: {...bundle.sharedDependencies} as Record<string, string>}),
      ...(capsuleFlag === undefined ? {} : {recoveryCapsule: capsuleFlag}),
      ...(sandboxedNotice === undefined ? {} : {sandboxedNotice}),
      ...(blockEditorRegistrations === undefined ? {} : {blockEditorRegistrations}),
      ...(memberCleanup === undefined ? {} : {memberCleanup}),
    };
  });
}

export function readBundleComponents(
  bundle: ExtensionBundleConfiguration,
  extensionsById: Map<string, EmbeddedExtension>,
  extensionContents: Map<string, Uint8Array>,
): ExtensionBundleComponent[] {
  return bundle.members.map((memberId) => {
    const extension = extensionsById.get(memberId);
    const contents = extensionContents.get(memberId);
    assert(contents, `Extension bundle ${bundle.id} has no contents for member: ${memberId}`);
    assert(
      extension,
      `Extension bundle ${bundle.id} has no manifest entry for member: ${memberId}`,
    );
    assert(
      extension.mediaType === 'text/javascript' || extension.mediaType === 'application/javascript',
      `Extension bundle ${bundle.id} member ${memberId} must be JavaScript, got ${extension.mediaType}.`,
    );
    const metadata = extensionHeaderMetadata(contents);
    assert(
      metadata.id === memberId,
      `Extension bundle ${bundle.id} member header ID mismatch: expected ${memberId}, ` +
        `got ${metadata.id ?? '(missing)'}`,
    );
    for (const [property, label] of [
      ['name', 'Name'],
      ['author', 'By'],
      ['description', 'Description'],
      ['license', 'License'],
    ] as const) {
      assert(
        metadata[property],
        `Extension bundle ${bundle.id} member ${memberId} requires a // ${label}: header.`,
      );
    }
    unsandboxedRequirement(metadata);
    const source = Buffer.from(contents).toString('utf8');
    assert(
      !source.startsWith('#!'),
      `Extension bundle ${bundle.id} member ${memberId} cannot use a shebang.`,
    );
    assert(
      !source.includes(extensionBundleRecoveryMarker),
      `Extension bundle ${bundle.id} member ${memberId} contains the reserved recovery marker.`,
    );
    const registrations = source.match(/\bScratch\s*\.\s*extensions\s*\.\s*register\s*\(/gu) ?? [];
    assert(
      registrations.length === 1,
      `Extension bundle ${bundle.id} member ${memberId} must contain exactly one synchronous ` +
        `Scratch.extensions.register call; found ${registrations.length}.`,
    );
    return {contents: source, extension, metadata, originalContents: Buffer.from(contents)};
  });
}

function commentLine(value: unknown): string {
  return String(value).replaceAll('\r', ' ').replaceAll('\n', ' ');
}

function bundleHeader(
  bundle: ExtensionBundleConfiguration,
  components: ExtensionBundleComponent[],
): string {
  const authors = [...new Set(components.map((component) => component.metadata.author))];
  const metadata =
    bundle.metadata === undefined ? undefined : validateExtensionBundleMetadata(bundle.metadata);
  const lines = [
    `// Name: ${commentLine(bundle.name)}`,
    `// ID: ${bundle.id}`,
    `// Description: ${metadata?.description ?? `Static bundle of ${components.length} TurboWarp extensions.`}`,
  ];
  for (const [locale, description] of Object.entries(metadata?.descriptions ?? {})) {
    lines.push(`// Description[${locale}]: ${description}`);
  }
  lines.push(`// By: ${metadata?.author ?? commentLine(authors.join(', '))}`);
  for (const [field, label] of [
    ['authorURL', 'Author URL'],
    ['version', 'Version'],
    ['updatedAt', 'Updated'],
    ['repository', 'Repository'],
    ['docsURL', 'Docs URL'],
    ['banner', 'Banner'],
    ['package', 'Package'],
  ] as const) {
    if (metadata?.[field] !== undefined) lines.push(`// ${label}: ${metadata[field]}`);
  }
  lines.push(`// License: ${COMPOSITE_BUNDLE_LICENSE}`);
  const requirement = bundleUnsandboxedRequirement(components);
  if (requirement !== null) lines.push(`// Unsandboxed: ${requirement}`);
  if (metadata)
    assert(lines.join('\n').length < 16384, 'Bundle metadata exceeds the security header limit.');
  lines.push('//', '// Bundled extensions:');
  for (const component of components) {
    lines.push(
      `// - Name: ${commentLine(component.metadata.name)}`,
      `//   ID: ${component.metadata.id}`,
      `//   By: ${commentLine(component.metadata.author)}`,
      `//   Description: ${commentLine(component.metadata.description)}`,
      `//   License: ${commentLine(component.metadata.license)}`,
    );
    if (component.metadata.unsandboxed !== null) {
      lines.push(`//   Unsandboxed: ${component.metadata.unsandboxed}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

function componentLoadSource(component: ExtensionBundleComponent): string {
  const memberId = JSON.stringify(component.metadata.id);
  const source = component.contents.endsWith('\n') ? component.contents : `${component.contents}\n`;
  return `loadComponent(${memberId}, function (Scratch) {\n${source}});\n`;
}

function percentEncode(contents: Uint8Array | string): string {
  return [...Buffer.from(contents)]
    .map((byte) => `%${byte.toString(16).padStart(2, '0').toUpperCase()}`)
    .join('');
}

function componentDataUrl(component: ExtensionBundleComponent): string {
  const metadata = [component.extension.mediaType, ...component.extension.parameters].join(';');
  const originalContents = component.originalContents ?? Buffer.from(component.contents);
  if (component.extension.encoding === 'base64') {
    return `data:${metadata};base64,${originalContents.toString('base64')}`;
  }
  return `data:${metadata},${percentEncode(originalContents)}`;
}

function recoveryCapsule(
  bundle: ExtensionBundleConfiguration,
  components: ExtensionBundleComponent[],
  originalProject: ProjectJson | undefined,
): UnknownRecord {
  return {
    formatVersion: 1,
    bundle: {id: bundle.id, name: bundle.name},
    components: components.map((component) => ({
      dataUrl: componentDataUrl(component),
      id: component.metadata.id,
    })),
    originalExtensionIds: Array.isArray(originalProject?.extensions)
      ? [...(originalProject.extensions as unknown[])]
      : null,
    originalExtensionUrlIds: Object.keys(originalProject?.extensionURLs ?? {}),
  };
}

function sandboxedNotice(
  bundle: ExtensionBundleConfiguration,
  requirement: UnsandboxedRequirement | null,
): Record<string, string> | null {
  if (requirement !== 'required' && requirement !== 'optional') {
    assert(
      bundle.sandboxedNotice === undefined,
      `Extension bundle ${bundle.id} sandboxedNotice needs a member that declares ` +
        '// Unsandboxed: required or optional.',
    );
    return null;
  }
  return {...defaultSandboxedNotices[requirement], ...bundle.sandboxedNotice};
}

/**
 * Detects a sandboxed load for a bundle whose members declared they need (`required`) or benefit
 * from (`optional`) TurboWarp's unsandboxed API. A required bundle registers a placeholder under
 * the bundle ID instead of running its members, so none can fail on a missing `Scratch.vm` and the
 * project still finishes loading: a sandboxed iframe that throws before registering leaves
 * TurboWarp waiting forever, and a worker reports only a generic failure. An optional bundle runs
 * its members and prefixes the palette with the notice. Bundles without a declaration get nothing.
 */
function sandboxedGuardSource(
  requirement: UnsandboxedRequirement | null,
  notice: Record<string, string> | null,
): string {
  if (notice === null) return '';
  const required = requirement === 'required';
  return `
  const SANDBOXED = !Scratch.extensions || Scratch.extensions.unsandboxed !== true;
  const SANDBOXED_NOTICE = ${JSON.stringify(notice)};
  const currentLocale = () => {
    try {
      if (Scratch.translate && typeof Scratch.translate.language === 'string') {
        return Scratch.translate.language;
      }
    } catch (_error) {
      // Fall through to the browser language.
    }
    return typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en';
  };
  const sandboxedNoticeText = () => {
    const locale = String(currentLocale()).toLowerCase();
    const language = locale.split('-')[0];
    if (Object.prototype.hasOwnProperty.call(SANDBOXED_NOTICE, locale)) return SANDBOXED_NOTICE[locale];
    if (Object.prototype.hasOwnProperty.call(SANDBOXED_NOTICE, language)) return SANDBOXED_NOTICE[language];
    return SANDBOXED_NOTICE.en;
  };
  const sandboxedNoticeBlocks = () => ['⚠ ' + BUNDLE_NAME, ...sandboxedNoticeText().split('\\n')]
    .filter((line) => line.length > 0)
    .map((line) => ({
      blockType: (Scratch.BlockType && Scratch.BlockType.LABEL) || 'label',
      sb3Toolchain: {kind: 'bundle-sandboxed-notice'},
      text: line,
    }));
  if (SANDBOXED && typeof console !== 'undefined') {
    const report = console.${required ? 'error' : 'warn'} || console.log;
    report.call(console, '[' + BUNDLE_ID + '] ' + BUNDLE_NAME + ' ${required ? 'requires' : 'works better with'} unsandboxed loading. ' + sandboxedNoticeText().replace(/\\n/gu, ' '));
  }
${
  required
    ? `  if (SANDBOXED) {
    class SandboxedExtensionBundleNotice {
      getInfo() {
        return {
          id: BUNDLE_ID,
          name: BUNDLE_NAME,
          color1: '#D65C5C',
          color2: '#B64E4E',
          color3: '#964040',
          blocks: sandboxedNoticeBlocks(),
          menus: {},
        };
      }
    }
    Scratch.extensions.register(new SandboxedExtensionBundleNotice());
    return;
  }
`
    : ''
}`;
}

/**
 * The generated code that keeps what the members add to the host and takes it back in dispose().
 *
 * Extension loaders dispose an extension before every project load. A member that cannot end itself
 * would go on listening to the runtime and holding its block editors, and act again in the next
 * project. The bundle already stands between its members and the host, so it can end them all.
 */
function memberCleanupSource(): string {
  return `  /** What the members added to the host, taken back by dispose(). */
  const memberCleanup = (() => {
    const removers = new Set();
    const listeners = new Set();
    let disposal = null;
    const attempt = (run) => {
      try {
        run();
      } catch (error) {
        console.error('[' + BUNDLE_ID + '] A bundle member could not be cleaned up.', error);
      }
    };
    // Empty proxy targets allow the real host to freeze its API properties.
    const blockEditors = (api) => api && new Proxy({}, {
      has: (_target, property) => property in api,
      get(_target, property) {
        const value = Reflect.get(api, property, api);
        if (typeof value !== 'function') return value;
        if (!String(property).startsWith('register')) return value.bind(api);
        return (...args) => {
          if (disposal) return () => {};
          const remove = value.apply(api, args);
          if (typeof remove !== 'function') return remove;
          const removeOnce = (...removeArgs) => {
            if (!removers.delete(removeOnce)) return undefined;
            return remove(...removeArgs);
          };
          removers.add(removeOnce);
          return removeOnce;
        };
      },
    });
    const gui = (baseGui) => {
      if (!baseGui) return baseGui;
      const editors = blockEditors(baseGui.blockEditors);
      return new Proxy({}, {
        has: (_target, property) => property in baseGui,
        get: (_target, property) =>
          property === 'blockEditors' ? editors : Reflect.get(baseGui, property, baseGui),
      });
    };
    /** A method of the VM or its runtime, keeping the event listeners added through it. */
    const hostMethod = (emitter, property, method) => {
      if (['on', 'once', 'addListener', 'prependListener', 'prependOnceListener'].includes(property)) {
        return (event, listener) => {
          if (disposal) return emitter;
          const result = method.call(emitter, event, listener);
          listeners.add({emitter, event, listener});
          return result;
        };
      }
      if (['off', 'removeListener'].includes(property)) {
        return (event, listener) => {
          for (const entry of [...listeners].reverse()) {
            if (entry.emitter !== emitter || entry.event !== event || entry.listener !== listener) continue;
            listeners.delete(entry);
            break;
          }
          return method.call(emitter, event, listener);
        };
      }
      return method.bind(emitter);
    };
    const run = async (members) => {
      const ended = members.map((member) => {
        try {
          return Promise.resolve(member.dispose?.());
        } catch (error) {
          return Promise.reject(error);
        }
      });
      // A member without a dispose() cleans up when its runtime ends. For the members that is now:
      // they will not hear the runtime's own event.
      for (const entry of [...listeners]) {
        if (entry.event === 'RUNTIME_DISPOSED' && listeners.has(entry)) attempt(() => entry.listener());
      }
      for (const {emitter, event, listener} of listeners) attempt(() => emitter.removeListener(event, listener));
      listeners.clear();
      for (const remove of [...removers].reverse()) attempt(remove);
      // The next project does not depend on how the old members ended.
      for (const result of await Promise.allSettled(ended)) {
        if (result.status === 'rejected') attempt(() => { throw result.reason; });
      }
    };
    const dispose = (members) => {
      if (!disposal) {
        let finish;
        disposal = new Promise((resolve) => { finish = resolve; });
        finish(run(members));
      }
      return disposal;
    };
    return {dispose, gui, hostMethod};
  })();

`;
}

/** Editor callbacks and disposers stay owned by the GUI; only registration identities change. */
function blockEditorBridgeSource(baseGui: string): string {
  return `
  const createComponentGui = (componentId) => {
    const baseGui = ${baseGui};
    const api = baseGui && baseGui.blockEditors;
    if (!api || api.apiVersion !== 1) return baseGui;
    const registrations = new Set(['registerSchema', 'registerSchemaBundle', 'registerSourceEditor', 'registerFixedInputEditor']);
    const editors = new Proxy({}, {
      get(_target, property) {
        const value = Reflect.get(api, property, api);
        if (typeof value !== 'function') return value;
        if (!registrations.has(property)) return value.bind(api);
        return (definition) => {
          if (!definition || definition.extensionId !== componentId ||
              typeof definition.editorId !== 'string' || !Array.isArray(definition.opcodes)) {
            throw new TypeError('Invalid block editor registration for bundle member ' + componentId + '.');
          }
          const opcodes = definition.opcodes.map((opcode) => {
            if (typeof opcode !== 'string' || !opcode.startsWith(componentId + '_')) {
              throw new TypeError('Invalid block editor opcode for bundle member ' + componentId + '.');
            }
            return rewriteOpcode(componentId, opcode);
          });
          return value.call(api, {
            ...definition, extensionId: BUNDLE_ID,
            editorId: componentId + '__' + definition.editorId, opcodes,
          });
        };
      },
    });
    // Empty proxy targets allow the real host to freeze its API properties.
    return new Proxy({}, {
      get(_target, property) {
        return property === 'blockEditors' ? editors : Reflect.get(baseGui, property, baseGui);
      },
    });
  };
`;
}

export function createStaticExtensionBundle(
  bundle: ExtensionBundleConfiguration,
  components: ExtensionBundleComponent[],
  originalProject: ProjectJson | undefined = undefined,
  moduleBindings: readonly string[] | undefined = undefined,
): Buffer {
  assert(
    bundle.buildMode !== 'module' || moduleBindings?.length === components.length,
    `Module bundle ${bundle.id} requires the asynchronous module builder.`,
  );
  const componentIds = JSON.stringify(components.map((component) => component.metadata.id));
  const header = bundleHeader(bundle, components);
  // Other bundles keep their published bytes. A member missed here is still rejected when it loads.
  const membersUseXml = components.some((component) => mentionsXmlBlocks(component.contents));
  // A member that finds its own blocks in the project asks for their names. See docs/extension-bundles.md.
  const membersFindBlocks = components.some((component) =>
    /\bprojectOpcode\b/u.test(component.contents),
  );
  const requirement = bundleUnsandboxedRequirement(components);
  const notice = sandboxedNotice(bundle, requirement);
  const loaders = moduleBindings
    ? components
        .map(
          (component, index) =>
            `loadModuleComponent(${JSON.stringify(component.extension.id)}, ${moduleBindings[index]});`,
        )
        .join('\n')
    : components.map(componentLoadSource).join('\n');
  const moduleValidation = moduleBindings
    ? components
        .map(
          (component, index) => `
  if (!${moduleBindings[index]}.bundleModuleMetadata ||
      ${moduleBindings[index]}.bundleModuleMetadata.formatVersion !== 1 ||
      ${moduleBindings[index]}.bundleModuleMetadata.id !== ${JSON.stringify(component.extension.id)} ||
      ${moduleBindings[index]}.bundleModuleMetadata.unsandboxed !== ${JSON.stringify(component.metadata.unsandboxed)} ||
      typeof ${moduleBindings[index]}.createExtension !== 'function') {
    throw new Error('Module entry contract mismatch: ' + ${JSON.stringify(component.extension.id)});
  }`,
        )
        .join('\n')
    : '';
  // With member palette groups, each member is a group named after it, and a group the member declares itself
  // becomes MEMBER-GROUP under its own name. With member colours, each member's blocks keep the member's colours
  // instead of the bundle's. With neither, the generated source stays byte for byte as before.
  const memberGroups = bundle.paletteGroups === 'members';
  const memberColors = bundle.memberColors === 'member';
  // With member cleanup, the bundle ends every member; without it, the source stays byte for byte as before.
  const memberCleanup = bundle.memberCleanup === true;
  const baseGui = memberCleanup ? 'memberCleanup.gui(Scratch.gui)' : 'Scratch.gui';
  const hostMethod = memberCleanup
    ? 'memberCleanup.hostMethod(target, property, value)'
    : 'value.bind(target)';
  const componentGui =
    bundle.blockEditorRegistrations === true
      ? 'createComponentGui(componentId)'
      : memberCleanup
        ? baseGui
        : null;
  const push = memberGroups || memberColors ? 'pushBlock' : 'result.blocks.push';
  const memberColorsSource = memberColors
    ? `
        for (const key of ['color1', 'color2', 'color3']) {
          if (typeof info[key] === 'string' && info[key]) memberColors[key] = info[key];
        }`
    : '';
  // Parent groups hold chosen members' groups: each is declared once, before its first member, and holds no blocks.
  const parentGroupsByMember: Record<
    string,
    Omit<ExtensionBundleMemberParentGroup, 'members'>
  > = {};
  for (const {members: parentMembers, ...parentGroup} of memberGroups
    ? (bundle.memberParentGroups ?? [])
    : []) {
    for (const memberId of parentMembers) parentGroupsByMember[memberId] = parentGroup;
  }
  const hasParentGroups = Object.keys(parentGroupsByMember).length > 0;
  const parentGroupSource = hasParentGroups
    ? `
          const parentGroup = MEMBER_PARENT_GROUPS[componentId];
          if (parentGroup) {
            if (!declaredParentGroups.has(parentGroup.id)) {
              declaredParentGroups.add(parentGroup.id);
              result.groups.push(cloneGroup(parentGroup));
            }
            memberGroup.parent = parentGroup.id;
          }`
    : '';
  const memberGroupsSource = memberGroups
    ? `
        const memberGroupIds = new Set();
        {
          const memberIcon = info.menuIconURI || info.blockIconURI;
          const memberGroup = {id: componentId, name: info.name, ...memberColors};
          if (typeof memberIcon === 'string' && memberIcon) memberGroup.menuIconURI = memberIcon;${parentGroupSource}
          result.groups.push(memberGroup);
          for (const group of Array.isArray(info.groups) ? info.groups : []) {
            if (!group || typeof group.id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(group.id)) continue;
            if (memberGroupIds.has(group.id)) continue;
            memberGroupIds.add(group.id);
            const declared = {...memberGroup, id: componentId + '-' + group.id, name: group.id, parent: componentId};
            if ((typeof group.name === 'string' && group.name) || (group.name && typeof group.name === 'object')) {
              declared.name = group.name;
            }
            if (typeof group.menuIconURI === 'string' && group.menuIconURI) declared.menuIconURI = group.menuIconURI;
            if (${JSON.stringify(memberColors)}) {
              for (const key of ['color1', 'color2', 'color3']) {
                if (typeof group[key] === 'string' && group[key]) declared[key] = group[key];
              }
            }
            result.groups.push(declared);
          }
        }
        const paletteGroupOf = (block) =>
          memberGroupIds.has(block.paletteGroup) ? componentId + '-' + block.paletteGroup : componentId;`
    : '';
  const memberBlocksSource =
    memberGroups || memberColors
      ? `        const memberColors = {};${memberColorsSource}${memberGroupsSource}
        const pushBlock = (block) => {
          if (block && typeof block === 'object') {${
            memberGroups
              ? `
            block.paletteGroup = paletteGroupOf(block);`
              : ''
          }${
            memberColors
              ? `
            const drawn = block.blockType !== Scratch.BlockType.LABEL &&
              block.blockType !== Scratch.BlockType.BUTTON && block.blockType !== Scratch.BlockType.XML;
            if (drawn && block.color1 === undefined) Object.assign(block, memberColors);`
              : ''
          }
          }
          result.blocks.push(block);
        };
`
      : '';
  const runtime = `(function (Scratch) {
  'use strict';

  const BUNDLE_ID = ${JSON.stringify(bundle.id)};
  const BUNDLE_NAME = ${JSON.stringify(bundle.name)};
  const COMPONENT_IDS = ${componentIds};
${
  hasParentGroups
    ? `  const MEMBER_PARENT_GROUPS = ${JSON.stringify(parentGroupsByMember)};
  const cloneGroup = (group) => JSON.parse(JSON.stringify(group));
`
    : ''
}${moduleBindings ? moduleValidation : sandboxedGuardSource(requirement, notice)}  const components = new Map();

  const rewriteOpcode = (componentId, opcode) => {
    const prefix = componentId + '_';
    return typeof opcode === 'string' && opcode.startsWith(prefix)
      ? BUNDLE_ID + '_' + componentId + '__' + opcode.slice(prefix.length)
      : opcode;
  };

  const rewriteBundleOpcode = (opcode) => {
    for (const componentId of COMPONENT_IDS) {
      const rewritten = rewriteOpcode(componentId, opcode);
      if (rewritten !== opcode) return rewritten;
    }
    return opcode;
  };

  const xmlEscape = (value) => String(value).replace(/[<>&'"]/gu, (character) => ({
    '<': '&lt;',
    '>': '&gt;',
    '&': '&amp;',
    "'": '&apos;',
    '"': '&quot;',
  })[character]);

${membersUseXml ? memberXmlSource() : ''}${
    membersFindBlocks
      ? `  // The VM knows the bundle, not its members: a member that refreshes its blocks refreshes the bundle.
  const bundleExtensionManager = (manager) => manager && new Proxy(manager, {
    get(target, property) {
      if (property === 'refreshBlocks' && typeof target.refreshBlocks === 'function') {
        return (id, ...args) => target.refreshBlocks(COMPONENT_IDS.includes(id) ? BUNDLE_ID : id, ...args);
      }
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

`
      : ''
  }  const installStorageAliases = (storage) => {
    if (!storage || typeof storage !== 'object') return;
    const hasBundleStorage = Object.prototype.hasOwnProperty.call(storage, BUNDLE_ID);
    const hasMemberStorage = COMPONENT_IDS.some((id) => Object.prototype.hasOwnProperty.call(storage, id));
    if (!hasBundleStorage && !hasMemberStorage) return;
    let bundleStorage = storage[BUNDLE_ID];
    if (!bundleStorage || typeof bundleStorage !== 'object' || Array.isArray(bundleStorage)) {
      bundleStorage = {formatVersion: 1, components: {}};
      storage[BUNDLE_ID] = bundleStorage;
    }
    if (!bundleStorage.components || typeof bundleStorage.components !== 'object' || Array.isArray(bundleStorage.components)) {
      throw new Error('Invalid extension storage for static bundle ' + BUNDLE_ID + '.');
    }
    for (const id of COMPONENT_IDS) {
      const descriptor = Object.getOwnPropertyDescriptor(storage, id);
      if (descriptor && !descriptor.get && !Object.prototype.hasOwnProperty.call(bundleStorage.components, id)) {
        bundleStorage.components[id] = storage[id];
      }
      if (!descriptor || !descriptor.get) {
        delete storage[id];
        Object.defineProperty(storage, id, {
          configurable: true,
          enumerable: false,
          get: () => bundleStorage.components[id],
          set: (value) => {
            bundleStorage.components[id] = value;
          },
        });
      }
    }
  };

  const installAllStorageAliases = () => {
    const runtime = Scratch.vm && Scratch.vm.runtime;
    if (!runtime) return;
    installStorageAliases(runtime.extensionStorage);
    for (const target of runtime.targets || []) installStorageAliases(target.extensionStorage);
  };

  installAllStorageAliases();

${memberCleanup ? memberCleanupSource() : ''}${bundle.blockEditorRegistrations === true ? blockEditorBridgeSource(baseGui) : ''}  const createComponentScratch = (componentId, register) => {
${componentGui ? `    const gui = ${componentGui};\n` : ''}    const baseRuntime = Scratch.vm && Scratch.vm.runtime;
    const runtime = baseRuntime && new Proxy(baseRuntime, {
      get(target, property) {
        if (property === 'startHats') {
          return (opcode, ...args) => target.startHats(rewriteOpcode(componentId, opcode), ...args);
        }
        if (property === 'getOpcodeFunction') {
          return (opcode, ...args) => target.getOpcodeFunction(rewriteBundleOpcode(opcode), ...args);
        }
${
  membersFindBlocks
    ? `        if (property === 'extensionManager') return bundleExtensionManager(target.extensionManager);
`
    : ''
}        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? ${hostMethod} : value;
      },
    });
    const baseVm = Scratch.vm;
    const vm = baseVm && new Proxy(baseVm, {
      get(target, property) {
        if (property === 'runtime') return runtime;
${
  membersFindBlocks
    ? `        if (property === 'extensionManager') return bundleExtensionManager(target.extensionManager);
`
    : ''
}        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? ${hostMethod} : value;
      },
    });
    const extensions = Object.create(Scratch.extensions);
    Object.defineProperty(extensions, 'register', {value: register});
${
  membersFindBlocks
    ? `    Object.defineProperty(extensions, 'projectOpcode', {value: (opcode) => rewriteOpcode(componentId, opcode)});
`
    : ''
}    return new Proxy(Scratch, {
      get(target, property) {
        if (property === 'extensions') return extensions;
${componentGui ? "        if (property === 'gui') return gui;\n" : ''}        if (property === 'vm') return vm;
        return Reflect.get(target, property, target);
      },
    });
  };

${
  moduleBindings
    ? `  const loadModuleComponent = (componentId, module) => {
    const host = createComponentScratch(componentId, () => {throw new Error('Module factory must not register: ' + componentId);});
    const instance = module.createExtension(host);
    if (!instance || typeof instance.getInfo !== 'function' || typeof instance.then === 'function') {
      throw new Error('Module factory must synchronously return an extension: ' + componentId);
    }
    components.set(componentId, instance);
  };
`
    : `  const loadComponent = (componentId, execute) => {
    let registration = null;
    let registrationCount = 0;
    let acceptingRegistration = true;
    const componentScratch = createComponentScratch(componentId, (extension) => {
      if (!acceptingRegistration) {
        throw new Error('Asynchronous registration is unsupported in static bundle member ' + componentId + '.');
      }
      registration = extension;
      registrationCount += 1;
    });
    execute(componentScratch);
    acceptingRegistration = false;
    if (registrationCount !== 1) {
      throw new Error(
        'Static bundle member ' + componentId + ' must register exactly once synchronously; got ' + registrationCount + '.',
      );
    }
    components.set(componentId, registration);
  };
`
}
${
  memberCleanup
    ? `  try {\n${loaders}\n  } catch (error) {
    memberCleanup.dispose([...components.values()].reverse());
    throw error;
  }`
    : moduleBindings
      ? `  try {\n${loaders}\n  } catch (error) {
    for (const component of [...components.values()].reverse()) {
      try {Promise.resolve(component.dispose?.()).catch(() => {});} catch (_cleanupError) { /* Preserve the activation error. */ }
    }
    throw error;
  }`
      : loaders
}
  class StaticExtensionBundle {
    constructor() {
      this.delegates = new Map();
    }
${
  memberCleanup
    ? `
    dispose() {
      return memberCleanup.dispose([...components.values()].reverse());
    }
`
    : moduleBindings
      ? `
    dispose() {
      if (!this.disposal) this.disposal = (async () => {
        const results = await Promise.allSettled([...components.values()].reverse().map(component => Promise.resolve().then(() => component.dispose?.())));
        const failures = results.filter(result => result.status === 'rejected').map(result => result.reason);
        if (failures.length) throw new AggregateError(failures, 'Bundle component cleanup failed.');
      })();
      return this.disposal;
    }
`
      : ''
}

    addDelegate(name, component, originalName) {
      if (this.delegates.has(name)) throw new Error('Duplicate static bundle delegate: ' + name);
      if (typeof originalName !== 'string' || typeof component[originalName] !== 'function') {
        throw new Error('Missing static bundle handler: ' + originalName);
      }
      this.delegates.set(name, {component, originalName});
      this[name] = (...args) => {
        installAllStorageAliases();
        return component[originalName](...args);
      };
    }

    getInfo() {
      const result = {
        id: BUNDLE_ID,
        name: BUNDLE_NAME,
        color1: '#5B67A5',
        color2: '#4D588C',
        color3: '#404874',
        blocks: [],
        menus: {},
        customFieldTypes: {},
      };${memberGroups ? '\n      result.groups = [];' : ''}${
        hasParentGroups ? '\n      const declaredParentGroups = new Set();' : ''
      }${
        requirement === 'optional'
          ? `
      if (SANDBOXED) result.blocks.push(...sandboxedNoticeBlocks(), '---', '---');`
          : ''
      }
      this.delegates.clear();
      const transformedOpcodes = new Set();

      for (const [componentIndex, componentId] of COMPONENT_IDS.entries()) {
        const component = components.get(componentId);
        const info = component.getInfo();
        if (!info || info.id !== componentId) {
          throw new Error(
            'Static bundle member runtime ID mismatch: expected ' + componentId + ', got ' +
              (info && info.id ? info.id : '(missing)') + '.',
          );
        }
        if (typeof info.name !== 'string' || info.name.length === 0) {
          throw new Error('Static bundle member ' + componentId + ' must have a non-empty name.');
        }
        const namespace = componentId + '__';
${memberBlocksSource}        const memberBlockIconURI =
          typeof info.blockIconURI === 'string' && info.blockIconURI.length > 0
            ? info.blockIconURI
            : null;
        const customFieldTypes = info.customFieldTypes || {};
        for (const [fieldName, fieldInfo] of Object.entries(customFieldTypes)) {
          result.customFieldTypes[namespace + fieldName] = fieldInfo;
        }
        if (componentIndex > 0) result.blocks.push('---', '---');
        ${push}({
          blockType: Scratch.BlockType.LABEL,
          sb3Toolchain: {kind: 'bundle-member-heading', memberId: componentId},
          text: '◆ ' + info.name + ' [' + componentId + '] ◆',
        });
        if (info.docsURI) {
          const docsURI = String(info.docsURI);
          ${push}({
            blockType: Scratch.BlockType.XML,
            sb3Toolchain: {
              docsURI,
              kind: 'bundle-member-docs',
              memberId: componentId,
            },
            xml: '<button text="Open Documentation" callbackKey="OPEN_EXTENSION_DOCS" callbackData="' + xmlEscape(docsURI) + '"></button>',
          });
        }
        for (const block of info.blocks || []) {
          if (block === '---') {
            result.blocks.push(block);
            continue;
          }
          if (!block || typeof block !== 'object') throw new Error('Invalid block in static bundle member ' + componentId + '.');
          if (block.blockType === Scratch.BlockType.XML) {
            ${
              membersUseXml
                ? `${push}({...block, xml: rewriteMemberXml(componentId, info, block.xml)});
            continue;`
                : "throw new Error('XML blocks are unsupported in static bundle member ' + componentId + '.');"
            }
          }
          const transformed = {...block};
          if (
            memberBlockIconURI !== null &&
            !Object.prototype.hasOwnProperty.call(block, 'blockIconURI') &&
            block.blockType !== Scratch.BlockType.LABEL &&
            block.blockType !== Scratch.BlockType.BUTTON
          ) {
            transformed.blockIconURI = memberBlockIconURI;
          }
          if (block.arguments) {
            transformed.arguments = Object.fromEntries(
              Object.entries(block.arguments).map(([argumentName, argument]) => {
                const transformedArgument = {...argument};
                if (typeof transformedArgument.menu === 'string') {
                  transformedArgument.menu = namespace + transformedArgument.menu;
                }
                if (typeof transformedArgument.type === 'string' && Object.prototype.hasOwnProperty.call(customFieldTypes, transformedArgument.type)) {
                  transformedArgument.type = namespace + transformedArgument.type;
                }
                return [argumentName, transformedArgument];
              }),
            );
          }
          if (block.blockType === Scratch.BlockType.LABEL) {
            ${push}(transformed);
            continue;
          }
          if (block.blockType === Scratch.BlockType.BUTTON) {
            const delegateName = namespace + 'button__' + block.func;
            transformed.func = delegateName;
            this.addDelegate(delegateName, component, block.func);
            ${push}(transformed);
            continue;
          }
          if (typeof block.opcode !== 'string' || block.opcode.length === 0) {
            throw new Error('Missing opcode in static bundle member ' + componentId + '.');
          }
          transformed.opcode = namespace + block.opcode;
          if (transformedOpcodes.has(transformed.opcode)) {
${
  membersFindBlocks
    ? `            // A dynamic block can be in the palette once for each shape it has.
            const registered = this.delegates.get(transformed.opcode);
            if (block.isDynamic && registered && registered.originalName === (block.func || block.opcode)) {
              transformed.func = transformed.opcode;
              ${push}(transformed);
              continue;
            }
`
    : ''
}            throw new Error('Duplicate static bundle opcode: ' + transformed.opcode);
          }
          transformedOpcodes.add(transformed.opcode);
          if (block.blockType !== Scratch.BlockType.EVENT) {
            const originalName = block.func || block.opcode;
            transformed.func = transformed.opcode;
            this.addDelegate(transformed.opcode, component, originalName);
          } else {
            delete transformed.func;
          }
          ${push}(transformed);
        }
        for (const [menuName, menu] of Object.entries(info.menus || {})) {
          const transformedMenuName = namespace + menuName;
          if (typeof menu === 'string') {
            const delegateName = namespace + 'menu__' + menuName;
            this.addDelegate(delegateName, component, menu);
            result.menus[transformedMenuName] = {items: delegateName};
          } else if (Array.isArray(menu)) {
            result.menus[transformedMenuName] = [...menu];
          } else if (menu && typeof menu === 'object') {
            const transformedMenu = {...menu};
            if (typeof menu.items === 'string') {
              const delegateName = namespace + 'menu__' + menuName;
              this.addDelegate(delegateName, component, menu.items);
              transformedMenu.items = delegateName;
            }
            result.menus[transformedMenuName] = transformedMenu;
          } else {
            throw new Error('Invalid menu in static bundle member ' + componentId + ': ' + menuName + '.');
          }
        }
      }
      return result;
    }
  }

  Scratch.extensions.register(new StaticExtensionBundle());
})(Scratch);
`;
  if (bundle.recoveryCapsule !== true) {
    return Buffer.from(`${header}\n${runtime}`);
  }
  const capsule = Buffer.from(
    JSON.stringify(
      recoveryCapsule(
        bundle,
        components,
        originalProject ?? {
          extensions: bundle.members,
          extensionURLs: Object.fromEntries(bundle.members.map((memberId) => [memberId, true])),
        },
      ),
    ),
  ).toString('base64');
  return Buffer.from(`${header}\n${runtime}\n// ${extensionBundleRecoveryMarker}: ${capsule}\n`);
}

function replaceMemberKeys(
  object: UnknownRecord,
  memberIds: Set<string>,
  bundleId: string,
  bundleValue: (value: unknown) => unknown,
): {inserted: boolean; replacement: UnknownRecord} {
  const replacement: UnknownRecord = {};
  let inserted = false;
  for (const [key, value] of Object.entries(object)) {
    if (memberIds.has(key)) {
      if (!inserted) {
        replacement[bundleId] = bundleValue(value);
        inserted = true;
      }
    } else {
      replacement[key] = value;
    }
  }
  return {inserted, replacement};
}

function bundleStorage(storage: unknown, bundle: ExtensionBundleConfiguration): unknown {
  if (!isObject(storage)) return storage;
  const memberIds = new Set(bundle.members);
  const componentStorage: UnknownRecord = {};
  for (const memberId of bundle.members) {
    if (Object.hasOwn(storage, memberId)) componentStorage[memberId] = storage[memberId];
  }
  if (Object.keys(componentStorage).length === 0) return storage;
  assert(
    !Object.hasOwn(storage, bundle.id),
    `Extension storage already contains bundle ID: ${bundle.id}`,
  );
  return replaceMemberKeys(storage, memberIds, bundle.id, () => ({
    formatVersion: 1,
    components: componentStorage,
  })).replacement;
}

function rewriteOpcodeValues(
  value: unknown,
  bundle: ExtensionBundleConfiguration,
  counts: ExtensionBundleCounts,
): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const entry of value as unknown[]) rewriteOpcodeValues(entry, bundle, counts);
    return;
  }
  const record = value as UnknownRecord;
  for (const [key, entry] of Object.entries(record)) {
    if (key === 'opcode' && typeof entry === 'string') {
      for (const memberId of bundle.members) {
        const prefix = `${memberId}_`;
        if (entry.startsWith(prefix)) {
          record[key] = `${bundle.id}_${memberId}__${entry.slice(prefix.length)}`;
          counts.opcodes += 1;
          break;
        }
      }
    } else {
      rewriteOpcodeValues(entry, bundle, counts);
    }
  }
}

function collectRemainingOpcodeReferences(
  value: unknown,
  bundle: ExtensionBundleConfiguration,
): string[] {
  const references: string[] = [];
  const prefixes = bundle.members.map((memberId) => `${memberId}_`);
  function visit(current: unknown, pointer: string): void {
    if (typeof current === 'string') {
      if (prefixes.some((prefix) => current.startsWith(prefix))) references.push(pointer || '/');
      return;
    }
    if (!current || typeof current !== 'object') return;
    if (Array.isArray(current)) {
      (current as unknown[]).forEach((entry, index) => visit(entry, `${pointer}/${index}`));
      return;
    }
    for (const [key, entry] of Object.entries(current as UnknownRecord)) {
      visit(entry, `${pointer}/${key}`);
    }
  }
  visit(value, '');
  return references;
}

function rewriteProjectForBundle(
  project: ProjectJson,
  bundle: ExtensionBundleConfiguration,
): {counts: ExtensionBundleCounts; project: ProjectJson} {
  const rewritten = structuredClone(project);
  const memberIds = new Set(bundle.members);
  const counts: ExtensionBundleCounts = {
    extensionStorage: 0,
    extensionUrls: 0,
    opcodes: 0,
    projectExtensions: 0,
  };
  assert(isObject(rewritten.extensionURLs), 'project.source.json extensionURLs must be an object.');
  assert(
    !Object.hasOwn(rewritten.extensionURLs, bundle.id),
    `project.source.json already uses bundle ID: ${bundle.id}`,
  );
  for (const memberId of bundle.members) {
    assert(
      rewritten.extensionURLs[memberId] === `embedded-extension:extensions/${memberId}.js`,
      `Extension bundle ${bundle.id} member URL mismatch: ${memberId}`,
    );
  }
  const extensionUrls = replaceMemberKeys(
    rewritten.extensionURLs,
    memberIds,
    bundle.id,
    () => `embedded-extension:extensions/${bundle.id}.js`,
  );
  assert(
    extensionUrls.inserted,
    `Extension bundle ${bundle.id} did not replace any extension URL.`,
  );
  rewritten.extensionURLs = extensionUrls.replacement;
  counts.extensionUrls = bundle.members.length + 1;

  if (rewritten.extensions !== undefined) {
    assert(
      Array.isArray(rewritten.extensions),
      'project.source.json extensions must be an array when present.',
    );
    const output: unknown[] = [];
    let inserted = false;
    for (const id of rewritten.extensions as unknown[]) {
      if (typeof id === 'string' && memberIds.has(id)) {
        counts.projectExtensions += 1;
        if (!inserted) {
          output.push(bundle.id);
          inserted = true;
        }
      } else {
        output.push(id);
      }
    }
    rewritten.extensions = output;
  }

  const originalGlobalStorage = rewritten.extensionStorage;
  rewritten.extensionStorage = bundleStorage(rewritten.extensionStorage, bundle);
  if (rewritten.extensionStorage !== originalGlobalStorage) counts.extensionStorage += 1;
  for (const target of (rewritten.targets as unknown[] | undefined) ?? []) {
    if (!isObject(target)) continue;
    const originalTargetStorage = target.extensionStorage;
    target.extensionStorage = bundleStorage(target.extensionStorage, bundle);
    if (target.extensionStorage !== originalTargetStorage) counts.extensionStorage += 1;
  }

  rewriteOpcodeValues(rewritten.targets, bundle, counts);
  rewriteOpcodeValues(rewritten.monitors, bundle, counts);
  const remainingReferences = collectRemainingOpcodeReferences(rewritten, bundle);
  assert(
    remainingReferences.length === 0,
    `Extension bundle ${bundle.id} has unsupported opcode references at: ` +
      remainingReferences.slice(0, 8).join(', '),
  );
  return {counts, project: rewritten};
}

export function buildExtensionBundles({
  extensionBundles,
  extensionContents,
  extensions,
  project,
  moduleBuilds,
}: BuildExtensionBundlesInput): BuildExtensionBundlesResult {
  if (extensionBundles.length === 0) {
    return {bundlePlans: [], extensionContents, extensions, project};
  }
  const extensionsById = new Map(extensions.map((extension) => [extension.id, extension]));
  const bundlesByMemberId = new Map<string, ExtensionBundleConfiguration>();
  const bundlePlans: ExtensionBundlePlan[] = [];
  let bundledProject = project;
  const bundledContents = new Map(extensionContents);

  for (const bundle of extensionBundles) {
    const components = readBundleComponents(bundle, extensionsById, extensionContents);
    const rewrite = rewriteProjectForBundle(bundledProject, bundle);
    const moduleBuild = moduleBuilds?.get(bundle.id);
    assert(
      bundle.buildMode !== 'module' || moduleBuild,
      `Module bundle ${bundle.id} requires buildExtensionBundlesWithModules.`,
    );
    const contents =
      moduleBuild?.contents ?? createStaticExtensionBundle(bundle, components, project);
    bundledProject = rewrite.project;
    bundledContents.set(bundle.id, contents);
    for (const memberId of bundle.members) {
      bundlesByMemberId.set(memberId, bundle);
      bundledContents.delete(memberId);
    }
    bundlePlans.push({
      bundle,
      components,
      contents,
      counts: rewrite.counts,
      ...(moduleBuild ? {moduleBuild: moduleBuild.report} : {}),
    });
  }

  const bundledExtensions: EmbeddedExtension[] = [];
  const emittedBundleIds = new Set<string>();
  for (const extension of extensions) {
    const bundle = bundlesByMemberId.get(extension.id);
    if (!bundle) {
      bundledExtensions.push(extension);
    } else if (!emittedBundleIds.has(bundle.id)) {
      emittedBundleIds.add(bundle.id);
      bundledExtensions.push({
        encoding: 'base64',
        id: bundle.id,
        mediaType: 'text/javascript',
        parameters: [],
        path: `extensions/${bundle.id}.js`,
      });
    }
  }
  return {
    bundlePlans,
    extensionContents: bundledContents,
    extensions: bundledExtensions,
    project: bundledProject,
  };
}

export {validateBundleId, validateBundleName, bundleHeader, sandboxedGuardSource, sandboxedNotice};
