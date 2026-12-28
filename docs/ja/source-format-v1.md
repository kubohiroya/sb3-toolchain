# SB3展開ソース形式v1

[English](../source-format-v1.md)

import と unpack は、いつも v1 で書く。0.25 がブロックパレットのコメントのある作品に書いた[形式 v2](source-format-v2.md)の作品フォルダも、引き続き読んで build できる。

## レイアウト

```text
SOURCE_DIR/
├── sb3-source.json
├── project.source.json
├── embedded-extensions.json
├── .tw-plus/
│   ├── workspace.json        （任意）
│   └── variable-types.json   （任意）
├── actor-states/             （任意）
│   └── <名前>.yml
├── assets/
│   └── <assetId>.<dataFormat>
└── extensions/
    └── <extensionId>.js
```

`.tw-plus/workspace.json` は、TurboWarp Plus Editor が作品と一緒に保存する画面状態である。タブの配置や、スプライトごとにパレットに出すブロックグループなどが入る。SB3 では ZIP のエントリ `tw-plus/workspace.json` で、Scratch と TurboWarp はこれを無視する。import はこのエントリをバイト列のままこのファイルに写し、`archiveEntries` にも記録する。build は同じ位置に戻す。エディターは作品フォルダを保存するときにこのファイルを自分で書く。`archiveEntries` に載っていないこのファイルは、SB3 の最後のエントリになる。toolchain は JSON であることだけを確かめ、ファイルのない作品フォルダはこのエントリなしで build する。

`.tw-plus/variable-types.json` には、作者がリスト変数に宣言した型（オブジェクトのリストなど）が入る。画面状態ではなく作品の一部なので、Git で比較や統合ができるように、別のファイルに分ける。SB3 では ZIP のエントリ `tw-plus/variable-types.json` になる。import、検査、build の扱いは `workspace.json` と同じで、どちらも `archiveEntries` に載っていないときは、その後ろに置く。0.42.0 より前の toolchain は、このファイルを含む SB3 や作品フォルダを受け付けない。

`actor-states/` は、TurboWarp Plus Editor のアクターの状態の文書（`@kubohiroya/turbowarp-plus-editor-actor-state`）を、1文書1ファイルの YAML で置く。SB3 では、作品の `extensionStorage.twplusactorstate.files` に、このフォルダのパスをキーにした文字列として入る。import はそれぞれをファイルに書き、`project.source.json` には `"files": "directory:actor-states"` を残す。build はこのフォルダのファイルをすべてパスの順に読み、同じ場所へ戻す。フォルダが文書の一覧なので、ファイルを足せば、それも文書になる。ファイル名は `.yml` の前が100文字以内で、点や空白で始まらず、空白で終わらず、区切り文字や制御文字を含まない。サブフォルダは置けず、ファイルは UTF-8 のテキストとする。参照がないのに `actor-states/` にファイルがあるときは、エラーにする。保存領域に文書でないものが入っている作品は、そのまま残し、ファイルを書かない。

`sb3-source.json`は、形式のバージョン、各構成要素へのパス、元のSB3におけるZIPエントリ順を記録します。

```json
{
  "formatVersion": 1,
  "project": "project.source.json",
  "embeddedExtensions": "embedded-extensions.json",
  "assetsDirectory": "assets",
  "archiveEntries": ["project.json", "<assetId>.svg"]
}
```

## `project.source.json`

このファイルは、元のSB3の`project.json`を2スペースインデントで整形したJSONです。配列とオブジェクトの
順序は意味のある入力として保持されます。data URLとして埋め込まれていたTurboWarp機能拡張は、次の参照に
置き換えられます。

```text
embedded-extension:extensions/<extensionId>.js
```

ビルド時には、`embedded-extensions.json`のメディアタイプ、パラメータ、エンコーディングを使用してdata URLを
再構築します。

## `embedded-extensions.json`

このファイルは、埋め込み機能拡張のdata URL情報と展開先パスを記録します。GitHubまたはインストール済み
npmパッケージから管理する機能拡張には、任意の`source`メタデータを追加できます。

```json
{
  "formatVersion": 1,
  "extensions": [
    {
      "id": "example",
      "path": "extensions/example.js",
      "mediaType": "text/javascript",
      "parameters": [],
      "encoding": "base64",
      "source": {
        "provider": "github",
        "repository": "owner/example-extension",
        "ref": "main",
        "resolvedCommit": "0123456789abcdef0123456789abcdef01234567",
        "artifact": "dist/example.js",
        "integrity": "sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
        "apiManifest": {
          "artifact": "dist/extension-manifest.json",
          "path": "extensions/example.manifest.json",
          "formatVersion": 1,
          "integrity": "sha256-BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB="
        }
      }
    }
  ]
}
```

完全固定したnpm依存では、GitHub固有のフィールドをパッケージ情報へ置き換えます。

```json
{
  "provider": "npm",
  "package": "@owner/example-extension",
  "version": "1.2.3",
  "artifact": "dist/example.js",
  "integrity": "sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
}
```

- `provider`: `github`または`npm`
- `repository`: `<owner>/<repository>`形式のGitHubリポジトリ
- `ref`: 更新候補として追跡するブランチ、タグ、またはコミット
- `resolvedCommit`: 現在のファイルの取得に使用した、小文字40文字のコミットSHA
- `package`: スコープを含む完全なnpmパッケージ名
- `version`: インストール済み`package.json`に記録された完全固定のsemantic version。範囲指定は不可
- `artifact`: リポジトリまたはnpmパッケージのルートを基準にしたJavaScript成果物のパス
- `integrity`: 現在のファイルのSRI形式SHA-256
- `apiManifest`: 任意で使用するAPI互換性メタデータ
  - `artifact`: 同じGitHubリポジトリを基準にしたAPIマニフェストのパス
  - `path`: 必須のローカルパス`extensions/<extensionId>.manifest.json`
  - `formatVersion`: 対応するマニフェスト形式。`1`または`2`
  - `integrity`: インストール済みマニフェストのSRI形式SHA-256

検証とビルドでは、ネットワークへ接続せずに管理対象機能拡張を検証します。

- 実ファイルのSHA-256が`integrity`と一致する
- ファイルの`// ID: <extensionId>`ヘッダーが`id`と一致する
- GitHubリポジトリ、ref、コミット、npmパッケージ、完全固定バージョン、成果物パスが安全な形式である
- `apiManifest`が存在する場合、そのJSONスキーマ、ID、形式バージョン、パス、SHA-256が有効である

既存の展開ソースディレクトリへSB3を再importすると、同じIDとパスの`source`メタデータが保持されます。
importしたファイルが記録済みのハッシュまたはIDと一致しない場合、既存の出力を変更せずにimportを拒否します。
新規importでは来歴を推測できないため、`source`は自動作成されません。

GitHub sourceの`extensions sync`は変更不能な`resolvedCommit`からJavaScriptと任意のAPIマニフェストを
ダウンロードします。npm sourceでは、最寄りの親`node_modules`にインストールされた完全固定パッケージから、
ネットワークを使わずに読み込みます。どちらもIDとハッシュが既存メタデータに一致する場合だけ復元します。
パッケージマネージャーで新しい完全固定npmバージョンを導入した後に`extensions update`を実行すると、成果物を
コピーして`version`とintegrityを更新します。GitHub更新では`ref`を解決して`resolvedCommit`を更新します。
どちらも候補APIマニフェストを事前に比較し、選択した全項目の検証が終わるまで展開ソースを変更しません。

機能拡張IDの移行では、マニフェストの`id`と`path`、`project.source.json`内の既知の参照、
`extensions/<id>.js`を1回のトランザクションで変更します。`extensions update`の一部として管理対象機能拡張を
移行する場合は、明示的に指定した`artifact`、`resolvedCommit`、`integrity`も新しい成果物に合わせて更新します。
任意のAPIマニフェストは、明示した旧IDと新IDのトップレベルIDを正規化してから比較し、新しいIDで保存して、
同じトランザクションで更新します。リモートファイル名も変わる場合は、`--api-manifest-artifact`で
`source.apiManifest.artifact`を明示的に更新します。

APIマニフェストファイルは展開ソースの検証入力であり、SB3アーカイブのエントリではありません。決定的なSB3の
バイト列は変わりません。マニフェストv1、互換性分類、破壊的変更の明示的な許可、ロールバックについては、
[`extension-api-compatibility.md`](extension-api-compatibility.md)を参照してください。

### `extensionBundles`

任意の`extensionBundles`配列を追加すると、複数の個別機能拡張を、生成SB3内だけで1つの権限単位にできます。

```json
{
  "formatVersion": 1,
  "extensions": [
    {
      "id": "extensionone",
      "path": "extensions/extensionone.js",
      "mediaType": "text/javascript",
      "parameters": [],
      "encoding": "base64"
    },
    {
      "id": "extensiontwo",
      "path": "extensions/extensiontwo.js",
      "mediaType": "text/javascript",
      "parameters": [],
      "encoding": "base64"
    }
  ],
  "extensionBundles": [
    {
      "id": "projectbundle",
      "name": "Project Extension Bundle",
      "members": ["extensionone", "extensiontwo"]
    }
  ]
}
```

- `id`: TurboWarpの`[a-z0-9]+`形式で、個別機能拡張と衝突しない複合機能拡張ID
- `name`: 権限確認と機能拡張カテゴリに表示される単一行の名前
- `members`: 2つ以上の個別機能拡張ID。順序によってブロックとメニューの合成順が決まる。パレットでは、
  メタデータを持つ装飾済みbundle LABEL見出しとグループ間の二重separatorが追加される一方、元の機能拡張の
  LABELエントリとseparatorは変更されない
- `recoveryCapsule`: 任意の真偽値で、既定値は`false`。追加サイズを許容でき、生成SB3単体からの直接unbundleが
  必要な場合に限り`true`を指定する
- `buildMode`: 任意の`classic`（既定）または`module`。module方式では各メンバーのnpm `source.module`にJS artifact、formatVersion 1、SHA-256 integrity、明示的な`unsandboxed`要件を指定し、ownerコードを実行せず単一のbrowser依存graphをビルドする
- `sharedDependencies`: module方式だけで指定できるpackage名と完全な版番号の対応表。projectへlock付きで事前installし、互換な依存を同じ実体へ解決する。[module統合ビルドの説明](extension-bundles.md#module統合ビルド既定off)を参照
- `sandboxedNotice`: 任意のオブジェクトで、bundleがサンドボックス内で読み込まれたときの通知文を小文字の言語タグ
  ごとに指定する。メンバーの`// Unsandboxed:`ヘッダーによってbundleが`required`または`optional`になる場合だけ
  指定でき、省略時は内蔵の`en`と`ja`の通知文を使う。[`extension-bundles.md`](extension-bundles.md)を参照

1つのメンバーを複数のbundleに所属させることはできません。個別エントリ、個別JavaScript、`source`、
`project.source.json`が引き続き信頼できる情報源です。`build`は各元opcodeに`memberId + "__"`を加え、
出力側の`project.json`のopcode、`extensions`、`extensionURLs`、機能拡張ストレージだけをbundle IDに変更します。
埋め込まれるbundle JavaScriptのdata URLは1つです。

既定では、メンバーコードとヘッダー通知を生成JavaScriptに残したまま、重複する復元データを省略します。
`recoveryCapsule: true`では、元の個別data URLと機能拡張の順序を格納した形式1のカプセルを追加します。
設定を削除すれば展開ソースから常に通常出力へ戻せますが、生成SB3を直接`extensions unbundle`するには
カプセルが必要です。互換性契約と復元手順については、
[`extension-bundles.md`](extension-bundles.md)を参照してください。

## アセット

`assets/`には、`project.source.json`から参照されるコスチューム、音声、埋め込みフォントが含まれます。
各ファイル名は `<assetId>.<dataFormat>` で、`assetId` は内容の MD5 と一致する必要があります。
`customFonts` の `system: false` の項目は、`md5ext` でフォントファイル（`ttf`、`otf`、`woff`、`woff2`）を参照します。
`system: true` の項目と Web フォントの参照は JSON に保持します。未参照、欠落、余分なファイルはいずれも検証エラーです。

Plus スキーマ v2 のソースビルドでは、サンドボックス実行用の拡張ごとに
本体・API 宣言・ソースマップ・開発用マーカーの 4 ファイルを `assets/extensions/` に保持します。
パスと SHA-256 は `project.source.json` のビルド記録と一致する必要があります。
展開や再構築によって実行権限が付与されることはありません。

## 決定的出力

- ZIPエントリは`archiveEntries`に従う
- ZIPタイムスタンプは1980-01-01 00:00:00に固定
- 圧縮レベルは6に固定
- `project.json`は末尾に改行を持つ最小JSONとして格納
- ソース形式のバージョン、入力ファイル、ツールのバージョンが同じなら、同じバイト列を生成

## 安全性

- 絶対パス、`\`、空の構成要素、`.`、`..`を含むZIPエントリを拒否
- ソース入力としてシンボリックリンクと特殊ファイルを拒否
- ファイルシステムルート、Gitリポジトリルート、その祖先、`.git/`をimport先として拒否
- 認識できない既存ディレクトリを上書きしない
- 2段階の明示的な許可なしにGit管理対象の変更を破棄しない
- 中断された置換のロールバック領域が存在するときは、自動的に上書きしない
- 管理対象機能拡張のコミット、SHA-256、機能拡張IDをオフラインで検証
- bundle時に個別JavaScriptと来歴を保持し、互換性を確立できない契約を拒否
- GitHubからはHTTPSだけで取得し、リダイレクトを拒否してサイズを制限し、ダウンロードしたJavaScriptは
  決して実行しない
