// SPDX-License-Identifier: MPL-2.0

export type {
  EmbeddedExtension,
  EmbeddedExtensionManifest,
  ExtensionApiManifestSource,
  ExtensionBundleConfiguration,
  ExtensionBundleMemberParentGroup,
  ExtensionBundleMetadata,
  ExtensionEncoding,
  ExtensionModuleSource,
  ExtensionSource,
  GitHubExtensionSource,
  NpmExtensionSource,
  ProjectAssetReference,
  ProjectJson,
  ProjectTarget,
  Sb3SourceManifest,
} from './types';
export {
  actorStateDirectory,
  actorStateExtensionId,
  actorStateReference,
  extractActorStates,
  hasActorStateReference,
  isActorStatePath,
  resolveActorStates,
} from './actor-states';
export {assert} from './assert';
export {
  lockPublishedExtension,
  lockStandardExtensionBuild,
  validateExtensionArtifactLock,
} from './extension-artifact-lock';
export type {ExtensionArtifactLock} from './extension-artifact-lock';
export {validateArchiveEntryName} from './archive';
export {
  applyBlockPaletteComments,
  blockPaletteCommentMarker,
  blockPaletteCommentMaxLength,
  blockPaletteCommentReference,
  blockPaletteFile,
  blockPaletteFormatVersion,
  blockPaletteSpriteCommentHeader,
  blockPaletteStageCommentHeader,
  extractBlockPalette,
  formatBlockPaletteComment,
  hasBlockPaletteSettings,
  resolveBlockPaletteReferences,
  serializeBlockPaletteDocument,
  validateBlockPaletteDocument,
} from './block-palette';
export type {
  BlockPaletteDocument,
  BlockPaletteSet,
  BlockPaletteTargetSetting,
  BlockPaletteWarning,
  BlockPaletteWarningCode,
} from './block-palette';
export {buildSb3} from './build';
export {cleanUpSb3, cleanUpSb3Archive} from './clean-up-sb3';
export type {CleanUpSb3ArchiveResult, CleanUpSb3Options, CleanUpSb3Result} from './clean-up-sb3';
export {packageName, packageVersion} from './constants';
export {
  extensionHeaderId,
  extensionHeaderMetadata,
  extensionIntegrity,
  unsandboxedRequirement,
  unsandboxedRequirements,
  validateExtensionSourceMetadata,
  validateManagedExtensionContents,
} from './extension-dependencies';
export {
  compareExtensionApiManifests,
  defaultExtensionApiManifestSizeLimit,
  extensionApiManifestEffects,
  extensionApiManifestFormatVersion,
  extensionApiManifestFormatVersions,
  extensionApiManifestIntegrity,
  extensionApiManifestLocalPath,
  extensionApiManifestResultTypes,
  formatExtensionApiCompatibilityChanges,
  parseExtensionApiManifest,
  tryParseExtensionApiManifest,
  validateExtensionApiManifestSourceMetadata,
  validateManagedExtensionApiManifest,
} from './extension-api-manifest';
export {
  bundleExtensions,
  planExtensionBundle,
  planExtensionUnbundle,
  unbundleExtensions,
} from './extension-bundle-configuration';
export {planBundledSb3Unbundle, unbundleSb3} from './extension-bundle-archive';
export {
  extensionSourceTypes,
  formatExtensionDigestInventory,
  inspectSb3ExtensionDigests,
  inventoryExtensionDigests,
  projectManifestKey,
  readProjectManifest,
} from './extension-digest-inventory';
export type {
  ExtensionDigestEntry,
  ExtensionDigestInventory,
  ExtensionDigestUsage,
  ExtensionExecutionMode,
  ExtensionSourceType,
  Sb3ExtensionDigests,
} from './extension-digest-inventory';
export {
  buildExtensionBundles,
  createStaticExtensionBundle,
  bundleUnsandboxedRequirement,
  defaultSandboxedNotices,
  extensionBundleRecoveryMarker,
  validateExtensionBundleConfigurations,
} from './extension-bundle';
export {buildExtensionBundlesWithModules} from './extension-module-bundle';
export type {ExtensionModuleBuildReport} from './extension-module-bundle';
export {
  migrateExtensionId,
  planExtensionIdMigration,
  validateNewExtensionId,
} from './extension-id-migration';
export {
  defaultExtensionArtifactSizeLimit,
  extensionStatus,
  syncExtensions,
  updateExtensions,
} from './extension-sync';
export {decodeExtensionDataUrl, importSb3} from './import';
export {
  compareDirectories,
  inspectGitOutputState,
  validateOutputDirectoryPath,
} from './output-safety';
export {
  createDeterministicSb3,
  blockPaletteSourceFormatVersion,
  fixedZipTimestamp,
  sourceFormatVersion,
  supportedSourceFormatVersions,
  validateSb3Source,
} from './source';
export {
  applyProjectAssetAdditions,
  projectAssetAdditionsFormatVersion,
} from './project-asset-additions';
export {
  assertSb3ReleaseSnapshotMetadata,
  computeReleaseSourceIdentity,
  createSb3ReleaseSnapshot,
  createSb3ReleaseSnapshotMetadata,
  freezeSb3ReleaseSnapshot,
  readSb3ReleaseSnapshotMetadata,
  recordPublishedSb3ReleaseSnapshot,
  verifySb3ReleaseSnapshot,
  writeSb3ReleaseCandidate,
} from './release-snapshot';
export {stripTestScripts, testHatOpcodes} from './test-scripts';
export {cleanUpTurboWarpBlocks, turboWarpCleanUpLayout} from './turbowarp-clean-up';
export type {BuildSb3Options, WriteSb3ArchiveOptions, WriteSb3ArchiveResult} from './build';
export type {CliOptions} from './cli';
export type {
  ExtensionApiCompatibilityChange,
  ExtensionApiManifest,
  ExtensionApiManifestArgument,
  ExtensionApiManifestBlock,
  ExtensionApiManifestDataReferenceType,
  ExtensionApiManifestEffect,
  ExtensionApiManifestFormatVersion,
  ExtensionApiManifestMenu,
  ExtensionApiManifestParseFailure,
  ExtensionApiManifestParseResult,
  ExtensionApiManifestParseSuccess,
  ExtensionApiManifestPathSegmentType,
  ExtensionApiManifestResultType,
  ExtensionApiManifestServer,
} from './extension-api-manifest';
export type {
  BuildExtensionBundlesResult,
  ExtensionBundleComponent,
  ExtensionBundleCounts,
  ExtensionBundlePlan,
} from './extension-bundle';
export type {BundledSb3UnbundlePlan} from './extension-bundle-archive';
export type {ExtensionHeaderMetadata, UnsandboxedRequirement} from './extension-dependencies';
export type {
  ExtensionIdMigrationCounts,
  ExtensionIdReference,
  RewriteExtensionIdDocumentsResult,
} from './extension-id-migration';
export type {
  ExtensionSyncConfirmContext,
  SyncExtensionsOptions,
  UpdateExtensionsOptions,
} from './extension-sync';
export type {
  DecodedExtensionDataUrl,
  ImportSb3Options,
  ImportSb3Result,
  OutputReplacementContext,
} from './import';
export type {DirectoryComparison, DirectoryDifferences, GitOutputState} from './output-safety';
export type {ProjectAssetAdditionsSummary} from './project-asset-additions';
export type {Sb3ReleaseSnapshotMetadata} from './release-snapshot';
export type {DeterministicSb3, InspectedSb3Source} from './source';
export type {StripTestScriptsResult, TestScriptStripSummary} from './test-scripts';
export type {TurboWarpCleanUpResult} from './turbowarp-clean-up';

export {
  defaultKamishibaiManifestUrl,
  kamishibaiReplacementIds,
  replaceSb3Extensions,
} from './extension-sb3-replacement';
export type {
  ReplaceSb3ExtensionsOptions,
  ReplaceSb3ExtensionsResult,
} from './extension-sb3-replacement';
