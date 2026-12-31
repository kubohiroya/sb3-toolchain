# Changelog

## 0.45.0 - 2026-12-31

- `project-extensions`: 版も取得元も書かれていない埋め込みコードを更新できるようにする。ホストが `locatePublished` を渡すと、ID と SHA-256 で同じコードを公開した版を照会し、その版を現在の版として互換性のある版を選ぶ。これまでは `INSTALLED_VERSION_UNKNOWN` で止まっていた。
- 照会で特定した版は `suggestedReference`（`basis: 'published-code'`）と `SOURCE_IDENTIFIED` で示す。バイト列が一致しているため確認は求めない。コードの冒頭やアドレスが名乗る版の扱いは変わらず、確認が要る。
- `locatePublished` を渡さなければ、これまでと同じ動作になる。切り戻しは `@kubohiroya/sb3-toolchain@0.44.1` に固定する。

## 0.44.1 - 2026-12-31

- 参照形式（`remote-cacheable`）に更新した作品を、作品フォルダへ展開できるようにする。`project-extensions` が残す取得元の記録に対応するコードが作品内にないため、`Extension lock has no embedded artifact` で止まっていた。記録は `embedded-extensions.json`（形式 2）の `referencedExtensions` に残し、`build` で SB3 へ戻す。記録と参照の SHA-256 が食い違うときは止める。
- Plus の参照を持つ作品が、標準拡張（ペンなど）や、宣言にないほかの拡張（普通のアドレス・埋め込み）も使っていてよい。一部だけ更新した作品を展開できなかった。同じ拡張に参照と `extensionURLs` の両方がある作品は、これまでどおり拒否する。
- 作品が使わなくなった拡張の記録は、展開時に除く。
- 切り戻しは `@kubohiroya/sb3-toolchain@0.44.0` に固定する。`referencedExtensions` を持つフォルダは 0.44.0 では組み立てられない（記録を捨てずに止まる）。

## 0.44.0 - 2026-12-30

- 配布記述子 v3（`execution: "optional"`、サンドボックスの内外どちらでも動く拡張）を読めるようにする。`project-extensions` は、作品に記録された実行方式を保って更新する。
- 実行方式の記録がない作品は、推測せずに `EXECUTION_UNRECORDED` で止める。`ProjectExtensionRequest.execution`、`planProjectExtensionUpgrades` の `execution`、CLI の `--execution ID=MODE` で選べる。選択が要る拡張は `needsExecutionChoice` で分かる。
- 公開された版が対応しない方式を選んだときは `EXECUTION_UNSUPPORTED` で止める。v1・v2 の版の扱いは変わらない。
- `@kubohiroya/turbowarp-extension-manifest` を 0.12.0 に上げる。切り戻しは `@kubohiroya/sb3-toolchain@0.43.0` に固定する。v3 の記録を持つ作品は 0.43.0 では読めない。

## 0.43.0 - 2026-12-30

- `project-extensions`: パッケージが本体と並べて配布する別のビルド（`x.startup-flags.js` など）を使う作品を更新するとき、黙って本体へ置き換えずに `VARIANT_REPLACED` で止める。別のビルドだけが有効にする機能が、気付かないうちに使えなくなっていた。入れるコードの `url` を指定したときは警告にして進める。新しい版がその名前のファイルを配布していないときは、改名の可能性があるため警告にとどめる。
- アドレスで分からない埋め込みコードは、起動時フラグを設定するビルドの形（自分の `// ID:` を繰り返す）で見分ける。冒頭がほかのライセンス文などで始まり、拡張の情報が途中にあるコード（依存物を同梱したビルドなど）は、断定できないため警告にとどめる。
- `web-distribution`: 拡張本体の上限を 8 MiB から、作品が保持できる大きさと同じ 16 MiB に上げる。上限を超えたときは、ハッシュの不一致ではなく `SIZE_LIMIT` として大きさと上限を示す。
- `PublishedExtension` に `scripts`（npm の `dist/` 直下のスクリプト名）を加えた。
- 切り戻しは `@kubohiroya/sb3-toolchain@0.42.0` に固定する。

## 0.42.0 - 2026-12-30

- `project-extensions`: `extensionURLs` の普通のアドレス（`https:`・`http:`）から読み込む拡張も、一覧と更新計画に含める。これまでは黙って除いていたため、使っているのに「ない」と扱われ、更新できなかった。
- jsDelivr のアドレスが示すパッケージまたはリポジトリと版を、参照の候補（`suggestedReference`、`basis: 'address'`）として示す。従来の候補と同じく、呼び出し側が渡し返したときだけ使う。
- `listProjectExtensions` に `fetch` を渡せる。渡さなければ通信せず、普通のアドレスの拡張は `sha256` なしで返す。このため `sha256` は省略されうる。
- 実行モードの記録がないコードは、同じバイト列に版を記録するときも、公開元が宣言するサンドボックス外での実行を確認する。これまでは確認なしで `sandboxed` と記録していた。
- 切り戻しは `@kubohiroya/sb3-toolchain@0.41.0` に固定する。

## 0.41.0 - 2026-12-28

- パレットに XML のブロックを持つ拡張も、1つにまとめられるようにした。XML にあるメンバーのブロック名とメニュー名を、まとめた後の名前へ書き換える (#156)。
- まとめた拡張に `Scratch.extensions.projectOpcode(opcode)` を加えた。自分のブロックを作品から探すメンバーが、まとめた後の opcode を調べられる。これを使うメンバーがある場合は、メンバーの ID での `refreshBlocks` と、パレットに複数並ぶ同じ動的ブロックにも対応する (#157)。
- XML のブロックも `projectOpcode` も使わないメンバーだけのまとまりは、生成物が変わらない。切り戻しは `@kubohiroya/sb3-toolchain@0.40.0` に固定する。

## 0.40.0 - 2026-12-25

- Loader 形式2のサンドボックス実行用ソースビルドを展開・再構築できるようにした。拡張のビルド記録と4ファイルを照合し、実行権限は付与しない。

## 0.39.1 - 2026-12-23

- ci: restore tag-driven release workflow after 0.39.0
- ci: publish reviewed 0.39.0 once via the existing trusted publisher

## 0.39.0 - 2026-12-23

- ブラウザー版の作品フォルダで、固定版の jsDelivr URL と SHA-256 を指定した Plus 拡張の宣言を検証して保持するようにした (#149)。

## 0.38.0 - 2026-12-22

- feat(extensions): 複合バンドルの全メンバーを片付ける memberCleanup を加える (#147)
- バンドルの設定 `memberCleanup: true` で、全メンバーのイベントの受け取りとブロック編集の登録を片付ける `dispose()` を付けられるようにした。classic と module の両方で使える。
- 既定は無効で、指定しなければ生成物は変わらない。有効にするとバンドルの digest が変わる。切り戻しは指定を外して再ビルドするか、`@kubohiroya/sb3-toolchain@0.37.0` に固定。

## 0.37.0 - 2026-12-21

- fix(extensions): 複合バンドルの紙芝居を、互換な最新版へ一括で上げられるようにする (#145)
- `suggestReferenceFromCode`: 単独の `//` 行で冒頭のコメントを終える。複合バンドルの `// Bundled extensions:` 以降にある各メンバーの `ID:` 行を読まず、参照の候補を示せるようにした。
- `web-distribution`: 複合バンドルの License の定型文（`See the bundled extension notices below.`）を受け付け、配布記述子の license を正とする。ID と Name は従来どおり一致を求める。
- `planProjectExtensionUpgrades`: 人が確認した拡張 ID にだけ実行条件の変更を要求する `allowExecutionChange` と、その確認を待つ行を示す `needsExecutionConfirmation` を加える。

## 0.36.0 - 2026-12-21

- feat(extensions): 互換な最新版への一括更新と、コード冒頭からの参照の候補を加える (#143)
- `project-extensions`: 取得元が分からない埋め込みコードに、冒頭のコメントから読んだ参照の候補（`suggestedReference`）を示す。呼び出し側が渡し返したときだけ使う。
- `version: 'latest-compatible'` で `^インストール済みの版` に入る最新の安定版を選び、`planProjectExtensionUpgrades` で全拡張を `remote-cacheable` へ一括計画する。
- `web-distribution`: 公開済みの安定版を一覧する `listPublishedExtensionVersions` を加える。

## 0.35.3 - 2026-12-14

- fix(release): npm の公開済み版を、展開したファイルで照合する (#141)

## 0.35.2 - 2026-12-14

- Node.js 22.18.0 以降で使えるようにした（`engines.node` を `^22.18.0 || >=24` に広げ、CI に Node.js 22.18.0 のジョブを追加）。API と実行時の動作は変わらない。切り戻しは `@kubohiroya/sb3-toolchain@0.35.1` に固定。

## 0.35.1 - 2026-12-14

- docs: README に記載のなかった機能を追記する (#136)

## 0.35.0 - 2026-12-07

- feat(source): アクターの状態の文書を actor-states/ のファイルにする (#133)

## 0.34.1 - 2026-11-30

- feat(build): 標準ソースビルドに TypeScript の型検査を追加する (#129)

## 0.34.0 - 2026-11-29

- 配布記述子 v2 の依存拡張と実行能力を、作品の拡張更新計画と保存結果へ反映する。
- 依存先の不足・循環がある計画を拒否し、旧形式の配布物から確認できない条件を診断する。

## 0.33.5 - 2026-11-29

- feat(build): --strip-tests の実行を SB3 に記録する (#126)

## 0.33.4 - 2026-11-29

- 公開済みのEditor Test 0.6.2へ更新した。

## 0.33.3 - 2026-11-29

- Editor Testを0.6.1、Save Formatを0.8.1へ更新した。公開済みのLoader 0.18.1を含む形式変換とテスト実行の互換性を検証した。

## 0.33.2 - 2026-11-29

- 依存関係を更新した。

## 0.33.1 - 2026-11-29

- 依存関係を更新した。

## 0.33.0 - 2026-11-28

- 機能拡張 bundle に `memberParentGroups`（CLI は `--member-parent-groups-json`）を追加した。`paletteGroups: "members"` のとき、選んだメンバーのグループを1つの親グループの下にまとめる。親は `getInfo().groups` に最初のメンバーの直前で1度だけ宣言し、メンバーのグループに `parent: '<親の id>'` を付ける。メンバー自身が宣言したグループ（`メンバー-グループ`）には常に `parent: 'メンバー'` を付ける。`parent` を知らないエディターでは今までどおり平らに表示される。

## 0.32.0 - 2026-11-28

- `./project-extensions` と CLI の `extensions list-sb3`／`extensions update-sb3` を追加した（turbowarp-plus-editor#901）。作品が使う任意の拡張について、記録された取得元・版・SHA-256・保存形式を一覧し、安定版の最新・指定版・旧版への変更と4形式の変更を、計画（解決・検証・診断）と適用に分けて行う。取得元は同じバイト列の lock か明示の参照からだけ決め、ID・名前から推測しない。ID、API、使用中のブロック、実行モードの拡大、リモート参照の URL が同じバイト列を返すことを先に検査し、1件でも止まれば何も書かない。入力の SB3 は保持し、別の出力先へ書く。ブラウザーでも動く。
- 形式変換に `@kubohiroya/turbowarp-sb3-save-format` 0.7.1 の `./extension-format` を使う。`data:application/javascript;base64,` など、`text/javascript` 以外の JavaScript の `data:` で保存された旧来の拡張も一覧・変換の対象になる。これに伴い、拡張ローダーは 0.17.0 になる。
- 同じバイト列が別の版でも公開されているとき、その版を指定すると、コードを変えずに取得元・版・アドレスの記録をその版へ移す（`source`）。以前は変更なし（`none`）と扱い、指定と異なる版の記録を残したまま「書き込んだ」と報告していた。
- `extension-api-manifest` が `node:crypto` と `Buffer` を使わなくなった。ブラウザー入口から API の比較を使えるようにするため。

## 0.31.4 - 2026-11-28

- Editor Test を 0.4.1 へ更新した。

## 0.31.3 - 2026-11-28

- 外部拡張の取得・検証・標準ビルドが使う Manifest を 0.9.1 へ更新した。配布物・API の検証を強化し、利用側の独自診断コードとの型互換性を維持する。

## 0.31.2 - 2026-11-27

- 外部拡張の取得元・build receipt・API を版付きの成果物 lock として SB3／展開ソースで保持し、未知の版や改変による情報欠落を拒否する。
- GitHub の確定 commit から標準ビルド用 snapshot を取得し、環境変数を限定した子プロセスの timeout／中断・終了後の一時領域削除に対応する。OS 隔離は Desktop 側で必要。
- npm archive の危険な path／link／重複／entry 数を検査し、公開 resolver・source snapshot・build に容量の記録を追加する。
- 依存関係を更新した。

## 0.31.1 - 2026-11-26

- 依存関係を更新した。

## 0.31.0 - 2026-11-26

- Web の静的拡張取得で npm の dist-tag（版省略時は `latest`）と GitHub リポジトリ URL に対応した。リポジトリは GitHub が示す最新の安定版 Release だけを対象とし、未公開ソースにはフォールバックしない。
- 検証済みの取得元を `expectedSource` で固定して再取得できる。npm は解決後の正確な版と tarball integrity、Release は正確なタグ・commit・Release ID と各 asset の ID・名前・SHA-256 を保持する。検証結果は拡張を実行する許可ではない。

- `test list` で SB3 のテストを列挙し、`test run` で固定したローカル Editor をヘッドレス実行できる。既定では作品が指定した外部拡張を実行せず、事前に検証したsandboxed成果物のみ明示的に指定できる。

## 0.30.0 - 2026-11-25

- Node 専用の標準ソースビルドを追加した。Template の宣言に沿った TypeScript のスナップショットから、開発用 JavaScript、API manifest、ソースマップを生成する。

## 0.29.0 - 2026-11-25

- Web 向け公開入口 `@kubohiroya/sb3-toolchain/web-distribution` を追加した。npm の正確な版と GitHub Release のタグ URL から静的な配布 descriptor を読み、実行前に対象ファイルのサイズ・ハッシュと取得元を照合する。
- `build` に `--strip-tests` を追加した。テスト用ハットの下のスクリプトとコメントを生成する SB3 から取り除ける。既定のビルドでは従来どおり保持する。

## 0.28.1 - 2026-11-21

- music-metadata、rolldown、semver、yamlを更新した。
- Rolldownの絶対パスを含むデバッグコメントを抑制し、異なる作業ディレクトリでも同じSB3を生成できるようにした。

## 0.28.0 - 2026-11-17

- `extensions bundle` に `--member-colors bundle|member` を足した。`member` では、各メンバーのブロックをメンバー自身の色で描く。既定の `bundle` では、生成する JavaScript は今までと同じ（#98）。
- `--palette-groups members` のグループは、`--member-colors member` のときだけメンバーの色を持つ。メンバーが宣言したグループの表示名は「メンバー名: グループ名」にせず、言語ごとの名前と改行をそのまま渡す（#98）。

## 0.28.0 - 2026-11-17

- feat(bundle): メンバーのブロックを、bundle の色とメンバー自身の色のどちらで描くかを選べるようにする (#98)

## 0.27.0 - 2026-11-17

- `extensions bundle` に `--palette-groups single|members` を足した。`members` では、束ねた機能拡張の `getInfo()` がメンバーごとのグループ（`groups`）を宣言し、各ブロックに `paletteGroup` を付ける。TurboWarp Plus のパレットで、メンバーごとに表示・非表示を選べる。設定は bundle の `paletteGroups` としてマニフェストに残り、API の `bundleExtensions`・`planExtensionBundle` も受け付ける。既定の `single` では、生成する JavaScript は今までと同じ（#96）。

## 0.27.0 - 2026-11-17

- feat(bundle): 束ねた機能拡張を、1つのグループにするかメンバーごとのグループにするかを選べるようにする (#96)

## 0.26.0 - 2026-11-16

- TurboWarp Plus Editor の画面状態（SB3 の `tw-plus/workspace.json`）を、作品フォルダの `.tw-plus/workspace.json` とバイト列のまま行き来させる。エディターが後から書いたファイルは SB3 の最後のエントリにする。ブラウザー版の `unpackSb3` が、このエントリを含む SB3 を拒否しなくなった（#94）。
- import と unpack は、ブロックパレットのコメントを `block-palette.json` に移さず、いつも形式 1 で書く。0.25 が書いた形式 2 の作品フォルダは、引き続き読んで build できる（#94）。

## 0.26.0 - 2026-11-16

- feat(source): エディターの画面状態を保ち、パレットのコメントを形式 2 に移すのをやめる (#94)

## 0.25.1 - 2026-11-16

- ブロックパレットの設定を扱う `extractBlockPalette`・`resolveBlockPaletteReferences`・`applyBlockPaletteComments`・`hasBlockPaletteSettings` を、ブラウザー向けの入口とパッケージの入口から出した（#92）。
- 型宣言の相対 import に拡張子を付け、`moduleResolution: NodeNext` の利用側で型検査が通るようにした（#92）。

## 0.25.1 - 2026-11-16

- feat(browser): ブロックパレットの関数をブラウザー向けの入口から出し、型宣言の import に拡張子を付ける (#92)

## 0.25.0 - 2026-11-16

- ブロックパレットの設定を保つ展開ソース形式 v2 を追加した。設定は作品フォルダでは `block-palette.json` に、SB3 ではスプライト・背景ごとのコメントに入る。設定のない作品は今までどおり v1 で書く（#90）。
- 読み手は v1 と v2 を受け付け、それ以外の版は出力を変えずに拒否する。

## 0.24.0 - 2026-11-12

- ブラウザーから SB3 を v1 作品フォルダのファイルに展開・検証する API を追加した。
- アセットや拡張の空ディレクトリを含まない Git チェックアウトでも作品フォルダを読み取れるようにした。

## 0.23.0 - 2026-11-11

- fix(fonts): keep legacy font entries without an asset
- feat(fonts): 埋め込みフォントを含む作品フォルダをビルドする

## 0.22.0 - 2026-11-08

- feat(release): sync version references in a release:prepare script (#85)
- feat(sb3): 既存の SB3 のブロック配置を整理する (#82)

## 0.21.0 - 2026-11-07

- SB3 の検査で、機能拡張のダイジェストと保持形式を確認できるようにした（#79）。

## 0.20.0 - 2026-10-29

- Kamishibai作品SB3のRuntimeバンドルとBlock Scriptを一括更新する `extensions replace-sb3` とJavaScript APIを追加。
- `--from`省略時は公式サイトの公開済みブロック台本SB3を自動取得し、公開状態・バージョン・サイズ・SHA-256を検証。指定時はローカルSB3を使用。
- 作品の台本・素材・保存データ・無関係な機能拡張を保持し、入力や提供元の上書き、自動ダウングレード、検証失敗時の部分更新を防止。

Rollback: `@kubohiroya/sb3-toolchain@0.19.1`へ固定し、元の作品SB3を開く。

## 0.19.1 - 2026-10-29

- Preserve explicitly configured bundle presentation metadata in classic and module headers, source configuration, and the CLI.
- Keep generated bytes unchanged when metadata is omitted, and retain member license notices and sandbox requirements.

## 0.19.0 - 2026-10-28

- Refresh family dependencies and release registration.

## 0.18.0 - 2026-10-27

- Reconcile the family release registration without changing runtime behavior.

## 0.17.0 - 2026-10-25

- Add opt-in module builds that combine installed extension factories into one browser dependency graph.
- Share explicitly pinned dependencies such as yaml, validate module integrity and compatible ranges, and report input digests.
- Preserve member opcode, storage, editor, sandbox and recovery behavior; initialize each member once and register the composite once.
- Keep classic mode as the default. Rollback: select classic mode, or pin `@kubohiroya/sb3-toolchain@0.16.0`.

## 0.16.0 - 2026-10-20

- Supply all three palette colors for normal and sandboxed bundles, replacing the downstream app patch.
- Add opt-in `blockEditorRegistrations` for static bundles so GUI editor registrations follow the bundled opcode namespace.
- Preserve Schema, callbacks, saved values and disposers, and support frozen host APIs without adding UI dependencies.
- Keep the option disabled by default. Rollback: disable the option and rebuild, or pin `@kubohiroya/sb3-toolchain@0.15.1`.

## 0.15.1 - 2026-10-19

- Align package metadata, the public API/CLI version, and install examples.
- Preserve existing build behavior and data formats from the current source.

Rollback: pin `@kubohiroya/sb3-toolchain@0.15.0`.

## 0.15.0 - 2026-10-12

- Read an `// Unsandboxed: required | optional | not-needed` header line, so an extension can
  declare statically whether TurboWarp's "Run without sandbox" must be checked when it is allowed.
  Any other value fails the build. `extensionHeaderMetadata` returns it as `unsandboxed`, and
  `unsandboxedRequirement` validates it.
- Derive a bundle's requirement from its members (`required` wins over `optional`, which wins over
  `not-needed`) with `bundleUnsandboxedRequirement`, and record it and each member's value in the
  generated header.
- When a `required` bundle is loaded sandboxed, register a placeholder under the bundle ID instead
  of running its members; its palette shows the bundle name and how to reload the project
  unsandboxed, and the console gets the same text. Before, a member that threw because it was
  sandboxed left TurboWarp's sandboxed iframe waiting forever, so the project never finished loading
  and the user saw no reason. An `optional` bundle loaded sandboxed runs its members and starts the
  palette with a notice that some features are unavailable.
- Add the bundle field `sandboxedNotice` to override or add per-locale notices, and export the
  built-in English and Japanese text as `defaultSandboxedNotices`.

Bundles whose members declare nothing generate byte-identical JavaScript, so existing builds are
unaffected.

Rollback: pin `@kubohiroya/sb3-toolchain@0.14.0`. A bundle that relies on the sandbox guard then
loses it, and a `sandboxedNotice` field is ignored rather than rejected.

## 0.14.0 - 2026-09-24

- Accept extension API manifest format version 2, which carries the metadata a server-side compiler
  needs to lower a block: `resultType`, `effect`, `immutable`, `errors` and `server` per block, and
  `normalizesTo`, `staticLiteral`, `minimum` and `maximum` per argument. Four published extensions
  already emit such manifests and every one of them was rejected outright, so no project could
  manage them with API compatibility checking.
- Require all five block metadata fields together at version 2, and reject version 2 metadata in a
  version 1 manifest. The `effect` and `resultType` vocabularies match
  `@kubohiroya/turbowarp-extension-manifest` and the compiler manifest reader in
  `turbowarp-http-server`, so a manifest this toolchain accepts is one that reader can parse.
- Report version 2 metadata in `compareExtensionApiManifests`: `block-resultType-changed`,
  `block-effect-changed`, `block-immutable-changed`, `block-error-added`, `block-error-removed`,
  `block-server-supported-changed`, `block-server-ir-operation-changed` and
  `format-version-changed`. Changes are breaking in both directions except a block gaining server
  support, a block declaring a new error code, and a rise from version 1 to version 2.
- Add `state` to the `effect` vocabulary, for a block that mutates extension-held data scoped to a
  target, and accept the optional extension-level `pathSegmentType` and `dataReferenceType` at
  version 2. `turbowarp-structured-data` had put all three in a format version 3 of its own; with
  these in place its manifest fits in version 2, so no reader needs a higher ceiling.
- Export `extensionApiManifestFormatVersions`, `extensionApiManifestResultTypes` and
  `extensionApiManifestEffects`, plus the `ExtensionApiManifestServer`,
  `ExtensionApiManifestFormatVersion`, `ExtensionApiManifestResultType` and
  `ExtensionApiManifestEffect` types. `extensionApiManifestFormatVersion` still reads `1` and is now
  the default rather than the only accepted version.

Rollback: pin `@kubohiroya/sb3-toolchain@0.13.0`. A version 1 manifest parses and compares exactly as
before, so a project with no version 2 extension is unaffected either way.

## 0.13.0 - 2026-09-14

- Add `tryParseExtensionApiManifest`, which returns `{manifest, error}` instead of throwing.
  `parseExtensionApiManifest` aborts on the first problem, so a caller auditing several published
  manifests could only report one failure per run; the new entry point lets it collect every
  failure and report them together.
- Export `ExtensionApiManifestParseResult` and its `ExtensionApiManifestParseSuccess` /
  `ExtensionApiManifestParseFailure` members from the package entry point.

Rollback: pin `@kubohiroya/sb3-toolchain@0.12.0`.

## 0.12.0 - 2026-09-10

- Ignore `.claude/**` in the ESLint config: flat config does not read `.gitignore`, so `eslint .`
  was linting nested worktree checkouts of this repository and reporting their release snapshot
  helpers as 47 errors.
- Re-release the 0.11.0 TypeScript migration. npm 0.11.0 was published from a stale base and shipped
  a narrower, scripts-only migration instead of this one.

Rollback: pin `@kubohiroya/sb3-toolchain@0.10.0`.

## 0.11.0 - 2026-09-05

- Migrate the source, tests, and build to TypeScript with `strict` type checking.
- Build the published package with Vite in library mode; `dist/` now holds ESM output, `.d.ts`
  declarations, and source maps, and `exports` points at `dist/` instead of `src/`.
- Replace the `node --test` runner with Vitest and lint TypeScript with `typescript-eslint`.
- Export the public domain types (`EmbeddedExtension`, `ProjectJson`, `ExtensionSource`, and the
  option and result shapes of every exported function) from the package entry point.

Rollback: pin `@kubohiroya/sb3-toolchain@0.10.0`. The CLI and JavaScript API surfaces are unchanged;
only the published file layout and the development toolchain differ.

## 0.10.0 - 2026-08-27

- Add generic deterministic SB3 release snapshot helpers.
- Add release source identity, candidate write, freeze, publication, and published artifact verification utilities.

Rollback: pin `@kubohiroya/sb3-toolchain@0.9.0` and keep app-specific release workflows local to each app package.

## 0.9.0 - 2026-08-25

- Add a TurboWarp TM extension ID migration fixture workflow for `kubohiroyatm`.
- Add repository policy metadata and `repo:check` validation.
- Update README metadata, package archive checks, and release dry-run tooling.

Rollback: pin `@kubohiroya/sb3-toolchain@0.8.0` and revert project migration commits generated with this release.
