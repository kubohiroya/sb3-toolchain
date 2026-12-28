# 埋め込み機能拡張の静的bundle

[English](../extension-bundles.md)

新しく開いたSB3に複数のunsandboxed機能拡張が含まれていると、TurboWarpは各機能拡張の実行許可を求めます。
静的bundleは個別機能拡張を展開ソースに保持しながら、生成SB3だけを1つの複合機能拡張へ変換し、権限単位を
1つの機能拡張にまとめます。

## 概要

既定の`classic`方式は完成済みJSを束ねます。依存ライブラリも共有する場合は、以下のmodule方式を明示的に選びます。

## module統合ビルド（既定OFF）

全メンバーが`./bundle-module`の契約に対応する場合、単一のbrowser向け依存graphから複合JSを生成できます。
入口は`createExtension(scratch)`と`bundleModuleMetadata`（`formatVersion: 1` / `id` / `unsandboxed`）をexportします。
import時に拡張の生成・登録・listener接続を行わず、factoryは注入されたScratchを使用して同期的に新規instanceを返します。
toolchainはメンバーごとのScratch proxyを渡して各factoryを1回呼び、外部への登録を複合拡張の1回にまとめます。

`embedded-extensions.json`の各メンバーの既存npm `source`へ、package内のJS入口を追加します。
次の例のintegrityは実際のファイルのSHA-256に置き換えてください。

```json
{
  "provider": "npm",
  "package": "@example/extension-one",
  "version": "1.0.0",
  "artifact": "dist/extension-one.js",
  "integrity": "sha256-<classic JSのbase64 digest>",
  "module": {
    "artifact": "lib-module/src/bundle-module.js",
    "formatVersion": 1,
    "integrity": "sha256-<module JSのbase64 digest>",
    "unsandboxed": "required"
  }
}
```

bundle側には次を指定します。

```json
{
  "id": "projectbundle",
  "name": "Project Extension Bundle",
  "members": ["extensionone", "extensiontwo"],
  "buildMode": "module",
  "sharedDependencies": {"yaml": "2.9.1"},
  "blockEditorRegistrations": true
}
```

対応する固定版packageと共有yamlをプロジェクトの`node_modules`へ事前installし、`pnpm-lock.yaml`または
`package-lock.json`を保持します。`app`のような展開ソースの親directoryも探索対象です。
toolchain自身のyamlは共有入力として使用しません。ビルド時にinstall、repository clone、拡張コードや
project側のビルド設定・pluginの実行は行いません。初期対応はinstall済みnpm artifactで、GitHub sourceはclassicを使います。

```bash
sb3-toolchain extensions bundle app --id projectbundle --name "Project Extension Bundle" \
  extensionone extensiontwo --build-mode module --share yaml@2.9.1
# 表示された計画を確認後、同じ指定に --yes を付けて保存する。
sb3-toolchain build app --output dist/project.sb3
```

APIは`bundleExtensions` / `planExtensionBundle`の`buildMode`と`sharedDependencies`でも指定できます。
`--share`は複数指定でき、完全な版番号を要求します。GUIの編集登録変換は従来どおりmanifestで明示選択します。

任意の`metadata`は、先頭メンバーではなくbundle全体の表示情報を明示します。

```json
{
  "description": "The complete application extension.",
  "descriptions": {"ja": "アプリ全体の機能拡張。"},
  "author": "Application Author",
  "authorURL": "https://example.com/author",
  "version": "1.2.3",
  "repository": "https://github.com/example/application",
  "docsURL": "https://example.com/docs/",
  "banner": "https://example.com/banner.png",
  "package": "@example/application"
}
```

このobjectを`extensionBundles[].metadata`へ保存するか、APIの`bundleExtensions`／
`planExtensionBundle`へ`metadata`として渡します。CLIではbundleコマンドに
`--metadata-json '{"version":"1.2.3"}'`を指定します。公開型`ExtensionBundleMetadata`は
`updatedAt`も受け付けます。各値は1000文字以内の単行で、localeは小文字の言語タグです。
repository／docsURLはHTTPS、authorURLはHTTPまたはHTTPSとし、同じobjectにauthorも明示します。
bannerはHTTPSまたはPNG／JPEG／GIF／WebP／SVGの画像data URIを受け付け、data URIのprefixを
小文字に正規化します。不正な値・認証情報付きURL・未定義fieldは拒否します。

classic／moduleの両方でコメントheaderへ出力し、表示情報を得るためにメンバーを実行しません。
名前とIDは従来のbundle設定、ライセンスと実行要件は従来のメンバー集約を維持します。
メンバーのpackageやauthorURLをbundle全体へ推測適用しません。metadataを省略した場合の
生成bytesは従来どおりです。metadataを外すと以後のbuildは従来出力に戻せますが、凍結済みの
リリース成果物は元のbytesを保持してください。

共有packageの要求範囲と選択版を照合し、browser条件で同じ実体へ解決します。yamlはbrowser入口に限定し、
別コピーやNode向け実装が混ざるgraphを拒否します。版・classicとの一致・module integrity・対応入口不足も診断します。
必要なunsandboxed権限を得られなければ、ライブラリ評価やfactory生成より前に従来の案内拡張だけを登録します。
実行時には全メンバーのmetadataを確認してから初期化し、途中でfactoryが失敗した場合は先行instanceをdisposeします。
複合拡張の`dispose()`は各メンバーを一度だけ解除します。

`createDeterministicSb3(...).bundlePlans[].moduleBuild`とbundle計画の`moduleBuild`には、bundlerの版、browser / ES2020設定、
lockのdigest、各入口と読み込んだ依存ファイル・package manifestのdigest、共有実体数を返します。
生成JSの`Module build inputs`コメントはこの入力記録のdigestです。絶対pathは記録へ含めません。
依存lockは入力としてhash化し、実際のinstall内容も記録するため、再現時にはlockに従ってinstallしてください。
ownerの更新時はclassicとmodule両方のintegrityを更新します。module pinが古い場合、更新候補の検証は失敗して既存ソースを保持します。

共有するのはbundle読込単位のライブラリ実装とmodule評価です。Parser / Composer / Document等の解析状態は
従来どおり入力ごとに生成し、別bundleやGUIの別graphをまたぐsingletonにはしません。
既存feature flag、保存ID、opcode、解析オプションは変更しません。

### 検証と切戻し

通常のテストには、同版yamlを各メンバーの下に重複配置したfixtureを含めます。
未公開の実owner入口を検証する場合は、3つのcleanなcheckoutを次の順番で渡します。
事前に各ownerをbuildしておきます。この準備scriptはローカルでpackし、lifecycle scriptを無効にしてproduction installします。

```bash
node scripts/prepare-module-owner-fixture.mjs /tmp/new-module-owners \
  /path/to/turbowarp-structured-data /path/to/turbowarp-yaml-json /path/to/turbowarp-3d-scene-runtime
SB3_MODULE_OWNER_FIXTURE=/tmp/new-module-owners/app pnpm exec vitest run test/extension-module-owners.test.ts
```

実owner検証は環境変数の指定時に実行し、通常CIではskipします。結果・全入力digest・owner commitはfixture親の
`module-owner-results.json`、生成物は`shared-yaml.js` / `shared-yaml.sb3`へ保存します。
module評価とfactoryのcounterはテスト用transformだけに挿入し、サイズと再現性はcounterを含まない生成物で測定します。
解析・Schema検証・編集登録 / 解除・権限分岐・復元カプセルも検証します。

切戻しは`buildMode`を未指定または`classic`にし、`sharedDependencies`を削除して再生成します。
元classic JSを保持しているためmodule依存やlockなしでも生成できます。設定を削除するsourceのunbundleも従来どおりです。
SB3単体からの解除には`recoveryCapsule: true`を別途選択してください。カプセルは元classic JSをデータとして含むため、
実行される共有実装が1組でも成果物サイズは増えます。計測時はカプセルをOFFにします。
ブラウザ上の実際の権限dialogやGUI操作は、後述の手動検証項目で確認してください。

## classic方式の概要

以下は既定classic方式の説明です。module方式でも同じopcode / storage / 編集binding変換と復元処理を使用します。

```mermaid
flowchart LR
  subgraph Source["展開ソース（信頼できる情報源）"]
    Project["project.source.json<br/>元のopcode"]
    Alpha["extensions/alpha.js"]
    Beta["extensions/beta.js"]
  end

  Build["sb3-toolchain build"]

  subgraph Output["生成されたbundle済みSB3"]
    BundledProject["project.json<br/>名前空間化されたopcode"]
    Composite["1つの複合機能拡張<br/>1回のregister()呼び出し"]
    Capsule["任意の復元カプセル<br/>元の機能拡張データ"]
  end

  TurboWarp["TurboWarp Editor<br/>1回の権限確認"]

  Project --> Build
  Alpha --> Build
  Beta --> Build
  Build --> BundledProject
  Build --> Composite
  Build --> Capsule
  BundledProject --> TurboWarp
  Composite --> TurboWarp
```

展開ソースには、常に個別機能拡張が保持されます。bundleによって変わるのは生成SB3だけです。生成成果物から
直接復元する必要がある場合に限り、復元データを明示的に追加します。

## 解決する問題

TurboWarpは、読み込んだカスタム機能拡張ごとにunsandboxed実行の許可を与えます。そのため、3つすべてが
1つのプロジェクトとして保守・配布されていても、3つの埋め込み機能拡張を含むプロジェクトでは3回の確認が
表示されます。bundleが変更するのは読み込みの境界であり、セキュリティ上の判断そのものではありません。

```mermaid
flowchart LR
  subgraph Before["bundleなし"]
    BeforeSB3["SB3"] --> PromptA["機能拡張Aを許可？"]
    PromptA --> PromptB["機能拡張Bを許可？"]
    PromptB --> PromptC["機能拡張Cを許可？"]
    PromptC --> RunBefore["プロジェクトを実行"]
  end

  subgraph After["静的bundleあり"]
    AfterSB3["SB3"] --> BundlePrompt["プロジェクトbundleを許可？"]
    BundlePrompt --> Members["機能拡張A + B + C"]
    Members --> RunAfter["プロジェクトを実行"]
  end
```

ユーザーは引き続きunsandboxed JavaScriptを確認し、許可します。生成SB3が公開する複合機能拡張IDと埋め込み
機能拡張URLが1つになるため、TurboWarpが許可して読み込むカスタム機能拡張も1つになる点が異なります。

### この機能で行うこと、行わないこと

| この機能で行うこと                                   | この機能で行わないこと                           |
| ---------------------------------------------------- | ------------------------------------------------ |
| 複数メンバーから1つの複合ランタイム機能拡張を作成    | TurboWarpの権限確認を無効化または回避            |
| 生成プロジェクトの参照を衝突しない名前空間へ書き換え | 信頼できる情報源であるプロジェクトを直接書き換え |
| 各メンバーの元の実装を保持して処理を委譲             | すべてのメンバークラスを手作業で1クラスへ平坦化  |
| SB3を直接unbundleする復元データを任意で埋め込み      | 任意の動的な機能拡張コードに対する互換性を保証   |
| 安全に分類できない変換を拒否                         | ビルド中に機能拡張JavaScriptを実行               |

## 内部アーキテクチャ

bundle処理は、ビルド時とランタイムの層に分かれます。ビルド時には機能拡張JavaScriptを実行せず、データを
検証して書き換えます。ランタイムでは、生成したwrapperで各メンバーの登録を捕捉し、メタデータを統合して、
呼び出しを委譲します。

```mermaid
flowchart TB
  subgraph BuildTime["ビルド時：Node.jsツールチェーン"]
    Config["extensionBundles設定"]
    Sources["個別メンバーのJavaScript"]
    SourceProject["元のproject.source.json"]
    Validator["静的契約バリデーター"]
    Generator["bundleソースジェネレーター"]
    Rewriter["プロジェクト参照リライター"]
    BundleJS["生成された複合JavaScript"]
    BundledProject["生成されたproject.json"]
    Archive["決定的SB3アーカイブ"]

    Config --> Validator
    Sources --> Validator
    Validator --> Generator
    SourceProject --> Rewriter
    Config --> Rewriter
    Generator --> BundleJS
    Rewriter --> BundledProject
    BundleJS --> Archive
    BundledProject --> Archive
  end

  subgraph Runtime["ランタイム：TurboWarp"]
    Manager["機能拡張マネージャー"]
    Wrapper["生成されたbundle wrapper"]
    Captured["捕捉したメンバーインスタンス"]
    Composite["StaticExtensionBundle"]
    Palette["1つのパレットカテゴリ"]
    VM["Scratch VMの実行"]

    Manager -->|"1つのdata URLを読み込む"| Wrapper
    Wrapper -->|"Scratch proxyでメンバーを実行"| Captured
    Captured -->|"getInfo()と委譲処理を合成"| Composite
    Composite -->|"1回だけ登録"| Manager
    Manager --> Palette
    VM -->|"名前空間化されたopcode"| Composite
    Composite -->|"委譲"| Captured
  end

  Archive --> Manager
```

### 生成JavaScriptの構造

生成されるdata URLは、次の層で構成される自己完結したclassic機能拡張スクリプトです。

```text
projectbundle.js
├── 人が読めるbundleヘッダー
│   └── メンバーの名前、ID、作者、説明、ライセンス
├── ランタイムアダプター
│   ├── 各メンバーのScratch proxy
│   ├── 同期register()の捕捉
│   ├── opcode、メニュー、カスタムフィールド、hatの名前空間
│   └── グローバルおよびターゲットストレージの別名
├── 元のメンバーソースA
├── 元のメンバーソースB
├── StaticExtensionBundle
│   ├── 統合されたgetInfo()
│   ├── 生成されたパレット見出しとseparator
│   └── 捕捉したメンバーインスタンスへ委譲するhandler
├── 実際のScratch.extensions.register()呼び出し1回
└── 任意のSB3-Toolchain-Reversible-Bundle-v1復元カプセル
```

元のスクリプトは、ランタイムで通常の初期化コードを引き続き実行します。各スクリプトの
`Scratch.extensions.register()`呼び出しはTurboWarpへ送られず、メンバー固有のScratch proxyに捕捉されます。
すべてのメンバーがちょうど1回ずつ登録された後、wrapperは実際のAPIに複合機能拡張を登録します。

### ランタイム呼び出しフロー

```mermaid
sequenceDiagram
  participant VM as TurboWarp VM
  participant W as Bundle wrapper
  participant A as メンバーalpha
  participant B as メンバーbeta
  participant C as 複合機能拡張

  VM->>W: projectbundleのdata URLを読み込む
  W->>A: proxyされたScratchで実行
  A-->>W: register(alphaインスタンス)を捕捉
  W->>B: proxyされたScratchで実行
  B-->>W: register(betaインスタンス)を捕捉
  W->>C: 統合getInfo()と委譲処理を構築
  W->>VM: compositeを1回登録

  VM->>C: alpha__doSomething(args, util)を呼び出す
  C->>A: 元のdoSomething(args, util)を呼び出す
  A-->>C: 結果
  C-->>VM: 結果

  A->>W: startHats("alpha_whenReady")
  W->>VM: startHats("projectbundle_alpha__whenReady")

  A->>W: getOpcodeFunction("beta_echo")
  W->>VM: getOpcodeFunction("projectbundle_beta__echo")
  VM-->>A: bundle済みopcodeのhandler
  A->>C: handler(args, util)を呼び出す
  C->>B: 元のecho(args, util)を呼び出す
  B-->>A: 結果またはPromise
```

### データ変換

| 対象                           | bundle前                           | 生成されたbundle済みSB3                       |
| ------------------------------ | ---------------------------------- | --------------------------------------------- |
| 読み込まれる機能拡張ID         | `alpha`、`beta`                    | `projectbundle`                               |
| 埋め込みdata URL               | メンバーごとに1つ                  | 1つの複合data URL                             |
| メンバー`getInfo()`のopcode    | `doSomething`                      | `alpha__doSomething`                          |
| 保存されるプロジェクトopcode   | `alpha_doSomething`                | `projectbundle_alpha__doSomething`            |
| メニューとカスタムフィールド名 | メンバー内の名前                   | `memberId__`名前空間                          |
| `startHats()`のopcode          | `alpha_whenReady`                  | `projectbundle_alpha__whenReady`              |
| `getOpcodeFunction()`          | `beta_echo`                        | `projectbundle_beta__echo`                    |
| 機能拡張ストレージ             | `storage.alpha`、`storage.beta`    | `storage.projectbundle.components.alpha/beta` |
| ブロックIDとグラフリンク       | 元のIDと`next`／`parent`／`inputs` | 変更なし                                      |

この分離により、保存済みプロジェクトがTurboWarpの期待する複合機能拡張IDを使用する一方、既存スクリプトは元の
メソッドを呼び出し続けられます。

## 互換性と可逆性

bundle設定は`embedded-extensions.json`だけに追加されます。信頼できる情報源である次のデータは変更されません。

- `extensions/<extensionId>.js`内の元のJavaScript
- `embedded-extensions.json`内の個別機能拡張エントリと`source`来歴
- `project.source.json`内の元の機能拡張ID、ブロックとmonitorのopcode、機能拡張ストレージ

`check`と`extensions status|sync|update`は、引き続き個別機能拡張を検証・更新します。`build`だけが
メモリ上の`project.json`と埋め込みJavaScriptをbundle表現へ変換します。元のファイルを削除するモードは
ありません。

安全に変換できない機能拡張は、動作を変えてbundleするのではなく拒否されます。現在の静的bundle契約では、
次のすべてを満たす必要があります。

- すべてのメンバーがExtension Gallery形式の`Name`、`ID`、`Description`、`By`、`License`ヘッダーを持つ
- ヘッダーID、マニフェストID、ランタイム`getInfo().id`が同一である
- すべてのメンバーが`Scratch.extensions.register`をちょうど1回かつ同期的に呼び出すclassicスクリプトである
- ブロック、monitor、動的ブロックメタデータ以外に未分類のopcode参照が残らない

bundleは、通常のcommand、reporter、boolean、event、button、label、静的および動的メニュー、
カスタムフィールド、グローバルおよびターゲット機能拡張ストレージを名前空間化します。子機能拡張からの
`runtime.startHats`呼び出しもbundle済みopcodeへ変換します。メンバーが`runtime.getOpcodeFunction()`を
呼び出した場合は、同じbundleに含まれるいずれかのメンバーIDで始まるopcodeをランタイムで変換します。
これにより、自身のopcode参照だけでなく、Asset ManagerメンバーがAnimated Textメンバーのhandlerを
解決するようなmember間呼び出しにも対応します。

変換するのは`getOpcodeFunction()`へ渡すopcodeだけです。VMが返す関数は変更せずそのまま返すため、関数の
束縛、handlerの引数、同期的な戻り値、Promiseの戻り値は保持されます。先頭部分がbundle member IDではない
core、外部機能拡張、未知のopcodeは変更せずVMへ渡します。opcode文字列を受け取るほかのAPIは、個別に明記
されていない限り、この互換性契約の対象外です。

`runtime.targets[].blocks`などから自分のブロックを探すメンバーは、bundle後のopcodeでブロックを見つける必要が
あります。`Scratch.extensions.projectOpcode(opcode)`は、そのメンバーのブロックがプロジェクト内で持つopcodeを
返します。bundleの中にだけ存在するため、メンバーは次のように元のopcodeへ戻せる形で使います。

```js
const projectOpcode = (opcode) => Scratch.extensions.projectOpcode?.(opcode) ?? opcode;
```

保存されたブロックとの比較には、返されたopcodeを使います。`getInfo()`、パレットのXML、ブロック編集の登録では
元のopcodeを使い続けてください。これらはbundleが変換します。`projectOpcode`を使うメンバーがある場合は、メンバーが
自身のIDで`extensionManager.refreshBlocks`を呼ぶとbundle全体を更新し、パレットに複数並ぶ動的ブロック
（`isDynamic`）も受け付けます。該当するメンバーがないbundleの生成内容は従来どおりです。

bundleは、マニフェストの`members`順と、各メンバーの`getInfo().blocks`内のブロック定義順を保持します。
TurboWarp Editorのパレットでは、各グループが次の形式の装飾済みLABEL見出しから始まります。

```text
◆ <name> [<memberId>] ◆
```

メンバー名を先頭へ置くことで、幅の狭いTurboWarpパレットでも名前が見えるようにします。メンバーグループは、
連続する2つの`---` separatorで区切られます。生成LABELには、次の機械可読メタデータも含まれます。

```js
{
  sb3Toolchain: {
    kind: 'bundle-member-heading',
    memberId,
  },
}
```

各通常ブロックが独自の`blockIconURI`を持たない場合、bundleはメンバーのトップレベル
`getInfo().blockIconURI`を変換後のブロックへコピーします。TurboWarpはブロック単位の
`blockIconURI`に対応しているため、1つの機能拡張として登録されたbundleでも、各ブロックは由来元の
機能拡張アイコンを保持します。ブロック固有アイコンが常に優先され、アイコンを持たないメンバーの出力は
従来どおりです。生成見出し、ドキュメントボタン、メンバーのLABEL、メンバーのBUTTONには継承アイコンを
設定しません。

メンバーの`getInfo()`が空でない文字列[`docsURI`](https://docs.turbowarp.org/development/extensions/assorted-apis#docsuri)を返す場合、
bundleはそのメンバー見出しの直後に`Open Documentation`ボタンを挿入します。機能拡張コードへの委譲ではなく、TurboWarp標準の
`OPEN_EXTENSION_DOCS` callbackを使用するため、通常の`docsURI`と同じ動作を保持します。生成ボタンには別の
メタデータを付け、URIを安全にXML escapeします。

```js
{
  sb3Toolchain: {
    docsURI,
    kind: 'bundle-member-docs',
    memberId,
  },
}
```

`docsURI`を持たないメンバーにはボタンを追加しません。

メンバー自身が定義するXMLエントリは、元の位置に残ります。`block`と`shadow`が指すメンバーのブロック名と、
そのブロックのメニュー名・`mutation`のブロック情報を、bundle後の名前へ書き換えます。coreのブロックや
ボタンなど、それ以外の内容は変更しません。

メンバーが元から定義しているLABELエントリとseparatorは、位置も含めて変更せず保持されます。そのため、
装飾済みbundle見出しと幅の広い二重separatorは、元の見出しや通常のseparatorと視覚的に区別できます。
ツールは`sb3Toolchain`メタデータで生成見出しを識別し、その直前にある2つのseparatorをbundleグループ境界として
扱えます。

生成されるパレットの視覚的階層は次のようになります。

```text
┌─ Project Extension Bundle ─────────────────────────────┐
│ ◆ Alpha Tools [alpha] ◆                               │ ← 生成見出し
│   Open Documentation                                   │ ← 生成されたdocsURIボタン
│   alpha block 1                                        │
│   Alpha original heading                               │ ← 元のLABEL
│                                                       │ ← 元のseparator
│   alpha block 2                                        │
│                                                       │
│                                                       │ ← 生成された二重separator
│ ◆ Beta Tools [beta] ◆                                 │ ← 生成見出し
│   beta block 1                                         │
└────────────────────────────────────────────────────────┘
```

## bundleの設定

まずdry runで、選択したメンバー、ヘッダーメタデータ、衝突、opcode参照を検証します。

```bash
sb3-toolchain extensions bundle app \
  --id projectbundle \
  --name "Project Extension Bundle" \
  extensionone extensiontwo
```

メンバーIDを省略すると、まだ別のbundleに割り当てられていないすべての埋め込み機能拡張が選択されます。
bundleには少なくとも2つのメンバーが必要です。適用前に結果を確認してください。

```bash
sb3-toolchain extensions bundle app \
  --id projectbundle \
  --name "Project Extension Bundle" \
  extensionone extensiontwo \
  --yes
sb3-toolchain check app
sb3-toolchain build app --output dist/project.sb3
```

生成SB3では、メンバーのopcodeが次のように変換されます。

```text
元の機能拡張のgetInfo() opcode:  doSomething
bundleのgetInfo() opcode:          extensionone__doSomething
元のproject.json opcode:           extensionone_doSomething
bundle済みproject.json opcode:     projectbundle_extensionone__doSomething
```

bundleは各元opcodeに`memberId + "__"`を加えるため、異なるメンバーの同一opcodeが衝突することはありません。
メンバーIDは`[a-z0-9]+`に制限されるため、区切りは明確です。同じメンバー内で変換後のopcodeが衝突する場合は、
bundleの読み込みを拒否します。

`extensions`と`extensionURLs`には`projectbundle`だけが現れ、生成JavaScriptは
`Scratch.extensions.register`を1回呼び出します。そのJavaScriptの先頭コメントには全メンバーの名前、ID、
作者、説明、ライセンスが列挙され、ユーザーは権限を許可する前に確認できます。

既定では、JavaScriptから重複する復元データを省略します。すべてのメンバーライセンスが改変と結合を許可する
ことを先に確認し、必要な通知と対応ソースを利用可能な状態で保持してください。bundleヘッダー、メンバーコード、
ブロックアイコン、opcode名前空間、ストレージ動作は変わりません。

bundleに`"recoveryCapsule": true`を指定するか、設定時に`--include-recovery-capsule`を渡すと、末尾に
`SB3-Toolchain-Reversible-Bundle-v1`カプセルを追加します。カプセルは各メンバーの元のdata URL、メンバー順、
元の`extensions`と`extensionURLs`の順序を記録しますが、出力サイズは増加します。

### パレットのグループ

既定では、bundle 全体が1つのブロックグループになり、TurboWarp Plus ではまとめて表示・非表示を切り替えます。
`--palette-groups members`（bundle の `paletteGroups: "members"`、または `bundleExtensions` /
`planExtensionBundle` の `paletteGroups`）を指定すると、メンバーの機能拡張がそれぞれ別のグループになります。
スプライトごとに、あるメンバーのブロックだけを表示し、別のメンバーのブロックを隠せます。

```bash
sb3-toolchain extensions bundle app --id projectbundle --name "Project Extension Bundle" \
  extensionone extensiontwo --palette-groups members
```

- bundle の `getInfo()` は、メンバーごとのグループを `groups` に宣言し、各ブロックに `paletteGroup` を付けます。
  グループの名前はメンバーの名前です。メンバー自身が宣言したグループは `メンバー-グループ` という ID になり、
  表示名はメンバーが付けたものをそのまま使います。表示名は1つの文字列か、`{en: 'Speech', ja: 'セリフ'}` の
  ような言語ごとの文字列で、`\n` で改行できます。ID は言語によって変わりません。
- オペコードは変わりません。標準の TurboWarp と Scratch は `groups` と `paletteGroup` を無視し、今までどおり
  bundle を1つのカテゴリとして表示します。
- `single`（既定）はマニフェストに書かず、生成する JavaScript も今までとバイト単位で同じです。bundle は
  `groups` を宣言しないので、メンバーがブロックに印を付けていても、1つのグループのままです。

#### 親グループ

メンバーごとのグループと組み合わせて、bundle の `memberParentGroups`（`--member-parent-groups-json JSON`、
または API の `memberParentGroups`）を指定すると、選んだメンバーを1つの親グループの下にまとめられます。
たとえば、ライブラリのメンバーを「ライブラリ」の下に置きます。

```bash
sb3-toolchain extensions bundle app --id projectbundle --name "Project Extension Bundle" \
  extensionone extensiontwo extensionthree --palette-groups members \
  --member-parent-groups-json '[{"id":"libraries","name":{"en":"Libraries","ja":"ライブラリ"},"members":["extensiontwo","extensionthree"]}]'
```

- 各項目は `id`（`[A-Za-z0-9_-]+`。メンバーの ID と同じにはできず、`メンバー-` で始めることもできません）、
  `name`（1つの文字列か言語ごとの文字列）、省略できる `menuIconURI` と `color1`〜`color3`（`#RRGGBB`）、
  `members`（bundle のメンバー。1つのメンバーが属せる親は1つまで）を持ちます。`paletteGroups: "members"`
  が必要です。
- `getInfo().groups` は各親を、その最初のメンバーの直前に1度だけ宣言し、そのメンバーたちのグループに
  `parent: '<親の id>'` を付けます。親自体はブロックを持ちません。メンバー自身が宣言したグループには、
  親グループの有無にかかわらず常に `parent: 'メンバー'` が付き、メンバーの下に入ります。
- `parent` を知らないエディターは、今までどおりグループを平らに並べます。標準の TurboWarp と Scratch は
  `groups` 自体を無視します。`memberParentGroups` を指定しなければ、マニフェストには何も書きません。

### メンバーの色

既定では、bundle のすべてのブロックを bundle の色で描きます。`--member-colors member`（bundle の
`memberColors: "member"`、または API の `memberColors`）を指定すると、各メンバーのブロックはメンバー自身の
`color1`〜`color3` で描かれます。ブロックに色を付けるので、どのエディターでも同じです。メンバーごとの
グループと組み合わせると、メンバーのグループもメンバーの色になり、メンバーが宣言したグループは自分の色を
保ちます。ブロック自身が色を指定していれば、どちらの場合もその色を使います。`bundle`（既定）は
マニフェストに書きません。

### unsandboxedでの読み込みを宣言する

各機能拡張は、許可するときにTurboWarpの「サンドボックスなしで実行する」へのチェックが必要かどうかを、
自身のヘッダーで宣言できます。

```js
// Name: Extension One
// ID: extensionone
// By: Example Author
// License: MPL-2.0
// Unsandboxed: required
```

| 値           | 意味                                                         |
| ------------ | ------------------------------------------------------------ |
| `required`   | チェック必須。サンドボックス内では動作しない                 |
| `optional`   | チェック任意。サンドボックス内でも動くが、一部機能が使えない |
| `not-needed` | チェック不要。サンドボックス内で完全に動作する               |

それ以外の値はビルドエラーになります。宣言はファイルと一緒に移動するので、bundleしても単体で読み込んでも
有効です。この行がない機能拡張の動作は従来と変わりません。

bundleの要件はメンバーから導出されます。いずれかが`required`なら`required`、そうでなくいずれかが
`optional`なら`optional`、全員が`not-needed`のときだけ`not-needed`です。生成ヘッダーには結果が
`// Unsandboxed:`として、各メンバー自身の値とともに記録されます。TurboWarpの権限ダイアログそのものは
機能拡張から変更できないため、bundleはユーザーがそれに答えた後の動作を制御します。

- `required`でサンドボックス内に読み込まれた場合: メンバーを一切実行しません。bundle IDでプレースホルダーを
  登録し、パレットにbundle名とサンドボックスなしで開き直す手順を表示し、同じ内容をコンソールにエラーとして
  出力します。これがないと、サンドボックスのために例外を投げたメンバーがbundle全体を止めます。TurboWarpの
  sandboxed iframeではプロジェクトの読み込みが終わらず、workerでは汎用的な読み込み失敗しか表示されません。
  プレースホルダーがあればプロジェクトは読み込まれ、bundleのブロックはスクリプトに残り、サンドボックスなしで
  開き直すと元に戻ります。
- `optional`でサンドボックス内に読み込まれた場合: メンバーは実行され、パレットの先頭に一部機能が使えない旨の
  通知が表示され、コンソールにも警告が出力されます。
- `not-needed`、宣言なし、またはサンドボックスなしで読み込まれた場合: 何も追加しません。

通知文は英語と日本語を内蔵し、`Scratch.translate.language`に従います。一致しない場合は主言語サブタグ、
次に英語を使います。bundleの`sandboxedNotice`で、小文字の言語タグからメッセージへの対応を指定すると、
ロケールを上書き・追加できます。`\n`でパレットのラベルを改行します。bundleが`required`または
`optional`になる場合だけ指定できます。

```json
{
  "id": "projectbundle",
  "name": "Project Extension Bundle",
  "members": ["extensionone", "extensiontwo"],
  "sandboxedNotice": {"de": "Projekt erneut laden\nund ohne Sandbox ausführen."}
}
```

## 展開ソースからの復元

利用可能な成果物に応じて復元経路を選択します。

```mermaid
flowchart TD
  Start{"何を利用できますか？"}
  Source["展開ソースディレクトリ"]
  SB3["bundle済みSB3のみ"]
  SourceCommand["extensions unbundle SOURCE_DIR"]
  ArchiveCommand["extensions unbundle INPUT.sb3<br/>--output OUTPUT.sb3"]
  Rebuild["保持されたproject.source.jsonと<br/>メンバーJSから再ビルド"]
  Recover["復元カプセルを検証して<br/>プロジェクト変換を逆変換"]
  Restored["個別機能拡張を持つSB3"]

  Start -->|"信頼できるソース"| Source
  Start -->|"配布成果物"| SB3
  Source --> SourceCommand --> Rebuild --> Restored
  SB3 --> ArchiveCommand --> Recover --> Restored
```

まずdry runでunbundle計画を確認し、次に`--yes`を渡してbundle設定を削除します。

```bash
sb3-toolchain extensions unbundle app projectbundle
sb3-toolchain extensions unbundle app projectbundle --yes
sb3-toolchain check app
sb3-toolchain build app --output dist/project.sb3 --yes
```

元のJavaScriptとプロジェクト表現が保持されているため、次のビルドでは個別IDとdata URLを復元し、ブロック、
動的ブロックメタデータ、monitorのopcodeを元の値で再生成します。この形式のunbundleでは、配布SB3の
リバースエンジニアリングを試みません。保存済み`project.source.json`と個別JavaScriptからプロジェクトを
再生成するため、推測によるopcode逆変換で情報が失われることはありません。bundle設定中に
`extensions update`を実行していた場合は、更新後の個別JavaScriptを使用してプロジェクトを復元します。

展開ソースを信頼できる情報源として扱ってください。生成したbundle済みSB3を、同じ信頼できるソースへ
再importしないでください。新しいディレクトリへimportすると、配布用の複合機能拡張が1つの通常機能拡張として
展開され、個別の来歴は復元できません。既存の信頼できるソースを誤って選択した場合でも、通常のGit差分保護と
置換確認が適用されます。

## bundle済みSB3の直接復元

明示的に復元カプセルを含めたbundle済みSB3は、展開ソースがなくてもunbundleできます。既定のcompact bundleは、
信頼できる展開ソースから復元する必要があります。`--yes`を指定しない限り、コマンドはdry runです。

```bash
sb3-toolchain extensions unbundle \
  dist/project.sb3 projectbundle \
  --output dist/project.unbundled.sb3
sb3-toolchain extensions unbundle \
  dist/project.sb3 projectbundle \
  --output dist/project.unbundled.sb3 \
  --yes
```

直接unbundleでは次のすべてを復元します。

- bundle opcodeを`memberId_originalOpcode`へ戻し、ブロックID、`next`、`parent`、`inputs`は変更しない
- 通常ブロック、動的ブロックメタデータ、monitorのopcode
- bundleストレージの`components`を、元のメンバーIDをキーとするストレージへ変換
- 個別メンバーのdata URLと、元の`extensions`および`extensionURLs`の順序
- アセットエントリとそのバイト内容

bundle後にTurboWarpでブロックを追加、削除、移動できます。追加されたブロックも、opcodeが
`bundleId_memberId__originalOpcode`形式なら復元できます。複数のbundleを含むSB3は、すべてのbundleが有効な
復元カプセルを持ち、メンバー集合が重複していなければ、任意の順序で1つずつunbundleできます。

### 直接unbundleできない条件

```mermaid
flowchart TD
  Input["bundle済みSB3"]
  Capsule{"有効な復元カプセル？"}
  Order{"機能拡張IDの集合と<br/>順序が一致？"}
  Mapping{"すべてのbundle opcodeが<br/>ちょうど1つのメンバーに対応？"}
  Storage{"ストレージが衝突のない<br/>可逆形式1？"}
  Write["unbundle済みSB3を書き込む"]
  Refuse["安全に拒否して<br/>出力を変更しない"]

  Input --> Capsule
  Capsule -->|"はい"| Order
  Capsule -->|"いいえ"| Refuse
  Order -->|"はい"| Mapping
  Order -->|"いいえ"| Refuse
  Mapping -->|"はい"| Storage
  Mapping -->|"いいえ"| Refuse
  Storage -->|"はい"| Write
  Storage -->|"いいえ"| Refuse
```

次のいずれかの条件に該当する場合、ツールは推測せず、出力を変更せずに操作を拒否します。

- 対象data URLに`SB3-Toolchain-Reversible-Bundle-v1`カプセルがない。復元を明示的に有効化していない、
  復元カプセル導入前、別のツール、または手作業でbundleが生成された場合が該当する
- bundle data URLまたはカプセルが削除、破損、重複している、形式バージョンが未対応、またはbundle ID、
  メンバーID、元のJavaScriptヘッダーIDが一致しない
- bundle後に`project.extensions`または`extensionURLs`内のID集合や順序が変わった。たとえば別の機能拡張を
  追加または削除すると、元のメンバーの正確な挿入位置を安全に推測できない
- `bundleId_`で始まるopcodeをメンバーの`memberId__`名前空間へ割り当てられない、または通常ブロック、
  動的ブロックメタデータ、monitor以外に未分類のbundle opcode参照が残っている
- bundleストレージが`{formatVersion: 1, components: {...}}`ではない、未知のメンバーまたは追加のbundleレベル
  フィールドを含む、あるいは復元するメンバーIDをすでに使用するストレージと衝突する
- 有効な可逆bundle間でメンバーが重複している
- ZIPが空、`project.json`が欠落または無効、エントリ名が安全でない、あるいはエントリ順を安全に保持できない

展開ソースを利用できる場合、これらの条件があっても、ソースを使用する`extensions unbundle SOURCE_DIR`
ワークフローでbundle設定を削除してプロジェクトを再ビルドできます。復元カプセルを持たない古い生成SB3は、
そのSB3だけから直接逆変換することはできません。

直接unbundleではアセットのバイト列を保持しますが、ZIPを決定的に再圧縮します。入力ZIPメタデータ、
エントリタイムスタンプ、アーカイブコメントのバイト単位での同一性は保持しません。

## 検証

静的検証では、ブラウザAPI、カメラ、renderer、機能拡張間の暗黙的な依存関係に対する互換性を証明できません。
bundle前後に同じプロジェクトレベルの自動テストを実行し、生成SB3を新しいTurboWarpセッションで開いて、
次のすべてを確認してください。

- unsandboxed実行の確認が1回だけ表示される
- green flagの動作と、block、reporter、hat、monitor、menuの結果が変わらない
- カメラ、ネットワーク、ファイル選択、rendererアクセスなど、プロジェクトが使用する権限経路が動作する
- TurboWarpで再保存したSB3が機能拡張ストレージを保持し、再読み込み後も動作する

互換性を検証できないメンバーはbundleから除外し、個別機能拡張として保持してください。

## ブロック編集機能の登録（既定 OFF）

`embedded-extensions.json` の対象 `extensionBundles[]` に
`"blockEditorRegistrations": true` を指定すると、GUI の編集機能登録も
バンドル後の ID に対応させます。CLI の新しいフラグは追加せず、設定ファイルから有効化します。

```json
{
  "id": "projectbundle",
  "name": "Project Bundle",
  "members": ["alpha", "beta"],
  "blockEditorRegistrations": true
}
```

起動時に `Scratch.gui.blockEditors.apiVersion === 1` を確認し、GUI が実際に公開する
`registerSchema` / `registerSchemaBundle` / `registerSourceEditor` /
`registerFixedInputEditor` に対応します。GUI 側で隠した capability は追加しません。
GUI がない作品、未対応の API version、未指定または false の場合は従来の経路です。

- `extensionId`: member ID → bundle ID。
- `editorId`: `profile` → `alpha__profile`。異なる member の同名 editor は衝突しません。
- `opcodes`: `alpha_edit` → `projectbundle_alpha__edit`。
- Schema / bindings / callbacks / context / 保存値 / 登録解除関数は変換しません。

所有者の callback に渡すブロック snapshot も GUI が読んだものを維持します。
callback が opcode を検査する場合、実際の bundle opcode を扱える必要があります。
登録時の extensionId が member ID と異なる場合や、別 member の opcode を含む場合は拒否します。

この機能は編集機能の登録を対応させるだけです。フォーム、Schema compiler、Ajv、YAML、React は
GUI と共通 editor の責務であり、bundle に追加しません。
ロールバックは設定を false にして再ビルドします。GUI の編集フラグを OFF にして再読込しても
編集 UI を無効化できます。ブロックの実行や保存値の移行は不要です。

## メンバーの片付け（既定は無効）

拡張のローダーは、作品を読み込むたびに、前の拡張の `dispose()` を呼びます。classic のバンドルには
`dispose()` がなく、自分で片付けないメンバーは、イベントの受け取りとブロック編集の登録を持ち続けます。
次の作品を読み込むと、編集 ID が登録済みとしてバンドルが拒否されたり、同じ処理が二重に動いたりします。

`embedded-extensions.json` のバンドルに `"memberCleanup": true` を指定すると、全メンバーを片付ける
`dispose()` が付きます。CLI のフラグではなく、設定ファイルの項目です。classic と module の両方で使え、
`blockEditorRegistrations` の有無は問いません。`dispose()` は次の順に行います。

1. `dispose()` を持つメンバーでは、それを呼びます。
2. メンバーの `RUNTIME_DISPOSED` の受け取りが残っていれば呼びます。`dispose()` のないメンバーは、ここで片付けます。
3. メンバーが `Scratch.vm` と `Scratch.vm.runtime` に加えたイベントの受け取りを外します。
4. メンバーが `Scratch.gui.blockEditors` に登録したブロック編集を外します。

片付けに失敗したときは `console.error` で知らせ、`dispose()` は拒否しません。次の作品の読み込みを
止めないためです（指定しない module バンドルの `dispose()` は、これまでどおり拒否します）。2 回目以降の
`dispose()` は何もしません。起動の途中でメンバーが失敗したときも、先に起動したメンバーを片付けます。
登録時にメンバーへ返す解除関数は、編集の登録を 1 回だけ外します。

タイマー、DOM のイベント、カメラなど、`Scratch` の外で得たものは対象外です。メンバー自身の `dispose()` か
`RUNTIME_DISPOSED` の受け取りで片付けてください。

未指定または false の場合、生成物は 1 バイトも変わりません。有効にするとバンドルの digest が変わるため、
凍結済みのリリース成果物は元の bytes を保持してください。切り戻しは、指定を外して再ビルドします。
データの移行は不要です。
