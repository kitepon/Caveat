<p align="center">
  <img src=".github/og.png" alt="Caveat — 隠れた罠に気づき、その注意を次へ渡すカラス" width="100%">
  <br>
  <sub><em>この画像は、同じ罠をもう一度踏む前に立ち止まり、そこで得た注意を次の実行へ渡していく姿を表しています。</em></sub>
</p>

# Caveat

[![npm](https://img.shields.io/npm/v/caveat-cli?color=cb3837&label=caveat-cli)](https://www.npmjs.com/package/caveat-cli)
[![CI](https://github.com/kitepon/Caveat/actions/workflows/ci.yml/badge.svg)](https://github.com/kitepon/Caveat/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/caveat-cli?color=blue)](LICENSE)
[![node](https://img.shields.io/node/v/caveat-cli?color=339933&logo=node.js&logoColor=white)](https://nodejs.org/)
[![GitHub release](https://img.shields.io/github/v/release/kitepon/Caveat?color=24292e&logo=github)](https://github.com/kitepon/Caveat/releases)

> **同じ罠を二度踏まないために。** Caveat は Claude Code、Codex、Cursor のための長期記憶レイヤです。外部仕様の地雷を踏んで時間を溶かしたり、自分の repo 固有の独自設計を忘れたりしたとき、**一度書き留めておけば** 次に同じ場面に出くわした瞬間に自動で関連メモが浮上します（あなたが意識していなくても、AI が意識していなくても）。

🇬🇧 **English**: [README.md](README.md)

[kitepon.dev](https://kitepon.dev/)を運営する[クオ（@QLyun35332）](https://x.com/QLyun35332)が
開発・メンテナンスしています。

## 所有境界

本repositoryはCaveatのinstall、設定、状態、schema、migration、diagnostics、復旧、更新、
releaseを所有し、Caveat単独で動作します。製品横断の導入・互換契約は
[dotagents](https://github.com/kitepon/dotagents)が担当しますが、Caveatの製品状態を制御しません。
第三者CLIのMarkItDownは別区分です。

## 30 秒でわかる動作

```sh
npm install -g caveat-cli
caveat init                          # 状態と利用可能なClaude/Codex/Cursor連携を配備
```

macOS の Homebrew Node 環境では、hook command の Node パスに現在の実体と一致する安定 symlink
(`/opt/homebrew/bin/node`) を使います。`/opt/homebrew/Cellar/node/<version>/...` のような
version 固定パスを書かないため、Homebrew で Node が更新されても Claude Code / Codex / Cursor hook が
古い Node パスに取り残されません。

Claude Code、Codex、Cursor のいずれかの hook を有効にすると:

1. **プロンプト送信時** → `UserPromptSubmit` hook が **3 段の構造的ゲート**でマッチエントリを surface: 共起 + 症状セクション一致 + rare topical anchor。キーワード allowlist も stopword リストもなし。固有名詞だけの言及 (`RTX 5090 CUDA で何かやってる`) は silent、症状語彙と curated topic anchor (`cudaGetDeviceCount が 0 を返す`) が揃うと正解エントリだけ発火する。([詳細](CHANGELOG.md#0142--2026-05-06))
2. **ツールがエラー返却したとき** → Claude hook は detached worker を起動して非同期に検索し、結果は次の hook tick で載ります。Codex hook は現行 payload と transcript timing の都合で bounded foreground lookup を行い、次の `UserPromptSubmit` で結果を載せます。現在の Claude Code では failed-tool payload 用に `PostToolUseFailure` も登録します。
3. **セッション終了時** → `Stop` hook は新しいシグナルの種類と新たに一致した罠だけを次のhook tickへ積みます。Jevを明示的に有効化した場合は、Throughlineの完了3ターンで苦戦を判定し、ローカル知見検索の語も同時に選びます。

Claude は Caveat reminder を `<system-reminder>` として受け取り、MCP tools で
search / record / update できます。Codex primary session は Codex native hook
runtime と Codex 用 formatter を使います。この経路はCaveat CLIを直接呼びます。Jevによる苦戦判定は明示的な有効化が必要です。

Cursorはnativeの`beforeSubmitPrompt` / `postToolUse` / `postToolUseFailure` / `stop`
を使い、既存のCursor hookを残したまま同じ検索・pending reminder契約を適用します。
セッション終了時の記録の催促は、Cursorの会話記録と失敗したツールのhookから作ります。画面なしの
`cursor-agent -p`は`stop`も`beforeSubmitPrompt`も実行しないため、記録の催促は届きません。
Cursorのデスクトップ版は未確認です。

非managedのnpm導入では、reminderが案内する次の操作はhostごとに分かれます。ClaudeはCaveat MCP toolsを使います。
Codex / Cursorは`caveat show <id> --source <source>`で詳細を確認し、own knowledge repoの
Markdownを更新または新規作成して`caveat index`を実行します。community entryは購読物なので
localでは編集しません。

ナレッジ repo は **markdown-in-git** が真実の源。Obsidian の vault としてそのまま開けます。
privateなチーム共有は`caveat sync`、公開は`caveat publish`の封緘mirrorを使います。
中央サーバは存在しません — 信頼は「自動検査」ではなく「**社会的文脈**」で引きます
（あなた・チーム・組織が誰を購読するかで決まる、`caveat community add <github-url>`）。

## 競合との違い

| | **Caveat** | `.cursorrules` / `CLAUDE.md` / `AGENTS.md` | **Cline memory-bank** | ドキュメント RAG | Notion / Obsidian（手動） |
|---|---|---|---|---|---|
| 関連コンテキストの **自動 surface** | ✅ 3 発火点 hook | ❌ 常時 on、コンテキスト圧迫 | ❌ 各タスクで bank 全体を読む | ⚠️ 明示クエリ要 | ❌ 自分で思い出す |
| 罠ごとの粒度で取り出し | ✅ FTS5 共起 | ❌ モノリシックなファイル | ❌ フォルダ全体を一括ロード | ✅ embeddings | ❌ |
| 真実の源 | markdown-in-git | 単一の rules ファイル | workspace の markdown フォルダ | vector DB | プロプライエタリ |
| セッションから新規罠を記録 | ✅ Claude MCPまたはCodex / Cursorのown Markdown + `caveat index` | ❌ | ⚠️ "update memory bank"（手動トリガ） | ❌ | 手動 |
| AI が自覚しないもがきも検出 | ✅ transcript シグナル抽出 | ❌ | ❌ | ❌ | ❌ |
| 外部仕様の罠と repo 固有メモを混在管理 | ✅ public / private 2 tier | ⚠️ 分離なし | ⚠️ 分離なし | ⚠️ | ⚠️ |

**ステータス**: v0.21.24候補。Claude Code、Codex、Cursorにnative統合経路があり、GrokにもMCPを登録します。

managed導入のAI案内は、PATHのcommandではなく登録済みの `caveat_get`・`caveat_update`・`caveat_record`・`caveat_sync` を使います。`caveat_sync` は既定remoteへ私有知識をpushし、clientの確認方針を維持します。client timeoutでも進行中のsyncは中断せず、遅れて完了した結果は deployment status の ownSync に残します。runningは成功ではありません。MCP toolが無い場合はglobal CLIや別contextへ戻さず停止します。

個人および小規模チームが主な想定で、中央DBとinstall時の自動購読はありません。

<details>
<summary><strong>なぜ中央 DB を持たない？</strong>（v0.7 での方針転換）</summary>

以前のバージョンは中央の shared community DB を持ち、`caveat push`（fork + PR）と `caveat init` の自動購読で運用していました。これは廃止しました — **赤の他人の貢献を auto-validate するモデルが原理的に脆弱** だからです。LLM oracle を gate に置いても adversarial-gradient 攻撃で破られ、xz-utils 型の long-game は静的検査で検知不能。よって信頼は「自動検査」ではなく「社会的文脈」で引く方針に転換しました。詳細は [docs/01_plan.md](docs/01_plan.md) と [廃案になった自動マージ設計](docs/archive/auto-merge-design.md) 参照。
</details>

<details>
<summary><strong>「private」エントリって何？</strong>（v0.11 での tier 拡張）</summary>

「**第三者再現性**」で 2 tier に分けます:

- **Public** — 同じ外部ツール・仕様を使えば誰でも踏める罠（GPU ドライバ、ネイティブモジュールビルド、IDE の癖、バージョン制約等）。
- **Private** — コードを読むだけでは復元できない repo 固有の非自明文脈（意図的な非標準挙動、upstream 修正待ちのワークアラウンド、プロジェクト横断の個人的な慣習等）。

Claudeの`caveat_record`ツール記述とCodex / Cursorのnative reminderは同じ二項基準を使い、
ユーザーの明示指示が最優先です。
このtool repositoryのpre-commit gateはpublic dogfoodの`entries/`を守ります。ユーザー所有の
private repositoryには両tierを置け、公開境界は`caveat publish`が執行します。詳細は
[製品契約](docs/01_plan.md)を参照してください。
</details>

## アーキテクチャ

```mermaid
flowchart LR
    subgraph KB["ナレッジ repo (markdown-in-git)"]
        MD["entries/*.md<br/>(public + private)"]
    end

    MD -->|caveat index| FTS[("SQLite + FTS5<br/>trigram")]

    subgraph AG["Agent session (Claude Code / Codex / Cursor)"]
        P["プロンプト送信"]
        T["ツールエラー<br/>(is_error: true)"]
        S["セッション終了<br/>(transcript signals)"]
    end

    P -.->|"UserPromptSubmit<br/>事前発火"| H1{"共起 + 症状特異<br/>+ topical anchor"}
    T -.->|"PostToolUse<br/>実行中発火 ~20ms"| H2{"detached<br/>worker"}
    S -.->|"Stop<br/>事後発火"| H3{"シグナル gate<br/>+ FTS"}

    H1 --> FTS
    H2 --> FTS
    H3 --> FTS

    FTS ==>|該当エントリ| R["Claude: &lt;system-reminder&gt;<br/>Codex / Cursor: native hook output"]
    R ==> AG
```

- **`markdown-in-git`** が真実の源。SQLite (FTS5 trigram) は再構築可能な派生 index で gitignore 済
- 3 つの発火タイミング (UserPromptSubmit / PostToolUse 系 / Stop) は **同じ共起 FTS ロジック** を異なる入力（プロンプト / ツールエラー / セッションシグナル）で再利用
- Claude ではマッチした既存エントリを最大 1 個の `<system-reminder>` でコンテキストに注入、Codex / Cursor では各native hook outputとして返す
- Codex primary hook adapter は `~/.codex/hooks.json` に `UserPromptSubmit` /
  `PostToolUse` / `Stop` を登録し、Codex payload parser と Codex stdout formatter
  だけを差し替えて同じ Caveat ロジックを使います。Claude hook stdout は 1 invocation
  につき最大 1 個の `<system-reminder>` block、Codex hook stdout は単一 JSON object
  とし、pending reminder は compact してから 1 つの host-specific context 文字列へ結合します
- Cursor primary hook adapter は`~/.cursor/hooks.json`へ`beforeSubmitPrompt` / `postToolUse` /
  `postToolUseFailure` / `stop`をupsertし、無関係なhookを保持します
- `caveat jev enable --key-stdin`で有効化すると、完了3ターンから苦戦と検索語をJevが判定します。候補から選んだ最大3語をAND検索し、絞った知見だけを再判定します。APIキーはCaveatのprivateなcredentialsディレクトリで管理します
- 判定ごとの点数・検索語・候補・通知文・配送状態は`<caveatHome>/jev-observations/`に端末内保存します。`caveat serve`の`/jev`で集計と案件を確認し、`caveat jev review <案件ID> correct|incorrect|missed|none|unclear --note "理由"`で正誤を記録します。元の3ターンの本文は複製せず、セッションとターン番号を参照します

## クイックスタート（NPM ユーザ）

Node 22.16以上の22.x、またはNode 24以上とgitが必要です。[Node LTS](https://nodejs.org/en/download)を導入し、`npm install -g caveat-cli`を実行してAI clientを開き直してください。MCPとhookはclient環境の`node`を使います。版のdirectoryを指す絶対pathやhost専用shimは登録しません。Nodeは製品の依存で、移行時にlibnodeのidentityやhashを証明する条件はありません。

本人snapshotで確認済みなのは、Linux main-serverの24.14.1、Linux rabbitとWindowsの24.22.1、macOSのMCP 26.12.0とhook 26.12.1です。macOSは混在を記録した状態で、Node更新完了ではありません。各OSの最低対応版を実測した一覧でもありません。

CIの実runtimeはnative hash proofの最後のJSONに`runtime.node`・`runtime.execPath`・`runtime.sqlite`として記録します。PR59のrun 40253098781で確認したCI版はLinux：24.20.0、macOS：26.12.1、Windows：24.22.1です。対応するPR59各jobのraw logで得た値だけを記載します。

SQLiteが起動flag待ちのruntimeでは、配布launcherが一度だけ必要flag付きで起動し直します。明示した有効化・無効化は保持します。WindowsではPowerShell 7（`pwsh.exe`）を使い、エラー収集用ストレージのACL処理も同じ入口です。

```sh
npm install -g caveat-cli
caveat init                                                # 初回セットアップ
caveat search "rtx"                                        # ローカルエントリを検索
caveat community add https://github.com/acme-corp/caveats  # チームの repo を購読
caveat pull                                                # 購読 repo を git-pull + 再 index
caveat serve                                               # http://localhost:4242/ 読み取り専用ポータル
```

`caveat init` の動作:
- `~/.caveatrc.json` を生成（中身は空 `{}` — デフォルトは CLI 内部の定数）
- `~/.caveat/own/`（ナレッジ repo ルート）と `~/.caveat/index/caveat.db` を scaffold
- Claudeのuser設定へMCPを登録し、既存の環境変数と他の登録を保持
- `~/.claude/settings.json` に `UserPromptSubmit` / `PostToolUse` / `PostToolUseFailure` / `Stop` hook をマージ（既存エントリは保持、書き込み前にバックアップ作成）
- Codex / Cursor が利用可能なら製品所有hookを導入し、明示的なhook拒否設定は保持

CodexのCLIまたは設定ディレクトリ、Grok・Cursorの設定ディレクトリが存在する場合は、同じ`init`がMCPも登録します。
NodeとCaveatの実行パスを登録し、既存の環境変数・timeout・無効化指定・他の登録は保持します。
設定を書き換える前にバックアップし、登録の読戻しが失敗した場合は非0終了します。
独自の設定先は`CODEX_HOME` / `GROK_HOME` / `CURSOR_HOME` / `CLAUDE_CONFIG_DIR`で指定できます。
`--skip-codex-hook`と`--skip-cursor-hook`はhookだけを省略し、MCP登録は行います。

private remoteの初期化・同期も行う場合は、次の入口を使います。`--yes`は端末でも質問を挟まず、
公開ミラーは明示しなければ変更しません。新規remoteの作成には認証済みの`gh`が必要です。

```sh
caveat init --sync --yes
```

更新時も同じ入口で実行パスと連携設定を更新します。

```sh
npm install -g caveat-cli@latest
caveat init --sync --yes
```

この入口は現在`gh`で認証中のGitHub accountを使い、そのaccountの慣例的なprivate repositoryが
無ければ作成し、既存remoteならcheckoutまたはsyncしたうえで、利用可能な上記連携をすべて設定します。
再実行は冪等で、明示したsyncが失敗した時は非0終了します。呼出し側はCaveatの状態を直接判定せず、
GitHub identityを切り替えず、host別Caveat hook installerを前後に重ねません。

`--skip-claude` で Claude 連携をスキップ、`--dry-run` でプレビュー。`caveat uninstall` で `~/.caveat/` を残したまま Claude 連携だけ解除。**自動購読される中央 DB はありません** — 知識ソースは `caveat community add` で明示的に追加してください。

Codexだけを修復する時は`caveat codex-hook diagnostics`の後に`caveat codex-hook install`を使います。
diagnosticsはCodex hook runtimeが使えるかと、Caveat-owned hooksがinstall済みかを分けて表示します。

機械判定には`caveat factory-diagnostics --json`を使います。同期診断は同期の仕組みの健全性を判定します。
変更なし・cached upstreamと一致・autosync失敗記録なしなら、live remoteだけ異なる待機状態は
`ready/remote_changed`です。HEADが常時同一であることや祖先関係は保証しません。
cachedのahead/behind/diverged、未確定の編集、記録されたautosync失敗は非ready、既存stateの読取不能は
unverifiedとして保持します。診断でfetchや同期をせず、定期受信は明示登録のままです。version付きschema
`caveat.native_factory_diagnostics.v1`は`connectors.cursor.compatibility_status`を公開し、引数なしの
既存Claude/Codex readiness契約は変えません。Cursorを必須とするhostは
`caveat factory-diagnostics --json --require-connector cursor`を実行します。Cursor connectorが
未導入、partial、または正規形でなければ`overall.status`が非readyとなり、commandも非0終了します。
呼出し側は`schema`を検証してtop-levelの`overall.status`とexit statusだけでgateを判定します。
必要hook集合、command形、timeoutはCaveatが所有し、`~/.cursor/hooks.json`やhook別fieldを外側で
再解釈しません。
Grokを必須とする環境では`caveat factory-diagnostics --json --require-connector grok`を使います。
有効なMCP登録と実行先を判定します。接続とモデルからの呼び出しは実機で別に確認してください。

### runtime errorの診断（明示opt-in）

runtime error収集はlocal限定で、既定では無効です。第二の設定ファイルやhost側controllerは
不要です。Caveat既存のユーザー設定`~/.caveatrc.json`へ次のキーを追加すると有効になります。

```json
{
  "runtimeErrors": true
}
```

同じJSON objectにある既存キーは残してください。キーなし、`false`、壊れたJSON、booleanの
`true`以外は収集無効として扱います。boundedなlocal storeの確認と保守は次の公開CLIを使います。

```sh
caveat runtime-errors diagnostics --json
caveat runtime-errors snapshot --json
caveat runtime-errors ack <cursor> --json
caveat runtime-errors resolve <fingerprint> --json
caveat runtime-errors reopen <fingerprint> --json
caveat runtime-errors compact --json
```

state fileはPOSIXでは`$XDG_STATE_HOME/caveat/runtime-errors.json`（既定
`~/.local/state/caveat/runtime-errors.json`）、Windowsでは
`%LOCALAPPDATA%\caveat\runtime-errors.json`です。diagnosticsが`unavailable`なら、所有者・権限を
直すか、壊れたfileを調査用に退避してから記録を再開します。knowledge DBの再indexやhookの
再installでは、この独立したruntime error storeは直りません。

hookの失敗箇所は`caveat runtime-errors hook-details --json`で確認します。
同じstate directoryの`hook-diagnostics.json`に直近64件の時刻・版・hostのerror code・
失敗箇所・固定の原因分類（例: `sqlite_busy`）を保存します。例外の本文、会話、path、
stack traceは保存しません。収集は同じ`runtimeErrors`の設定に従い、この詳細はsnapshotや
collectorへの報告に含めません。旧版の失敗には詳細が無く、あとから復元できません。
DB更新が重なると、SQLiteの各操作で最大1秒待ってからlockの失敗を報告します。
長くlockされた場合はエラーが残ります。

正常な同期の取消、設定・privacyの拒否、abort済みの競合、表示と入力保持ができた
リモート操作失敗は、自動のアプリ修理登録へ上げません。失敗は非0終了で示し、
通信失敗の原因と共有先の結果は未確定と明示します。rebaseの復旧失敗はhighで報告します。
重大度は1操作の失敗がwarn、機能利用不能・復旧失敗がhigh、確認したデータ喪失がfatal。
件数で引き上げず、未解決の重大な影響と旧履歴を保持します。根因・復帰・影響範囲は
[製品の報告契約](docs/01_plan.md#通信失敗の報告と重大度)と既存診断を使って確認します。

#### runtime errorを自分のcollectorへ送る（明示opt-in）

Caveatは既定ではruntime errorをどこにも送りません。パッケージに宛先は入っていません。
署名付き報告のcredentialを発行するcollectorを自分で運用している場合だけ、同じユーザー設定へ
credential fileの場所を書きます。

```json
{
  "runtimeErrors": true,
  "runtimeErrorReportCredentialFile": "/absolute/path/to/caveat.json"
}
```

両方のキーが必要です。`runtimeErrors: true`が無ければ記録されず、絶対パスのcredentialが
無ければ送信されません。credential fileはcollectorが発行し、`url`・`key_id`と、`secret`（HMAC）または
署名コマンド（ES256、後述）のどちらかを持ちます。通常のfile（symlinkではない）で、本人だけが読める場合に限って使います。POSIXでは
所有者が本人でgroup・otherの権限が無いこと、Windowsでは所有者が本人またはAdministratorsで、
本人・SYSTEM・Administrators以外に権限が無いことです。満たさなければ何も送りません。

報告は`url`への1回の`POST`です。本文は`schema_version`・`report_id`・`product_id`・
`installed_version`・`observed_at`と、未受領の`runtime_errors`（fingerprint、error code、
component、固定のmessage template、severity、status、回数、初回と最終の時刻、発生時の版）、
`resolutions`だけです。prompt、entryやfileの内容、path、host名、stack trace、stderrは
入りません。secretは送信しません。リクエストには
`Authorization: BugHub-HMAC-SHA256 key_id=<key_id>, ts=<UNIX秒>, sig=<16進>`を付け、`sig`は
`HMAC-SHA256(secret, ts + "\n" + 本文のSHA-256の16進)`です。

**ES256（hostにsecretを置かない）**: `"alg": "ES256"`のcredential fileは`secret`を持たず、
署名コマンドとcollectorの応答公開鍵を持ちます。

```json
{
  "url": "http://collector.example/api/products/v1/runtime-errors",
  "key_id": "host.caveat.es256-0123abcd",
  "alg": "ES256",
  "signer": { "argv": ["/path/to/auth", "sign", "item-name"], "cwd": "/absolute/folder" },
  "response_public_key": "-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----\n"
}
```

Caveatは`signer.argv`をshellを通さずに直接実行します（`cwd`は任意の絶対パス）。標準入力には
`ts + "\n" + 本文のSHA-256の16進`を書いたfileを渡します。pipeにしないのは、Windowsの`ssh`が
pipeでハングするためです。コマンドは生のr‖s（64バイト）のES256署名をbase64で出力します。
終了コード1は鍵の持ち主の拒否、それ以外の失敗は利用不可です。リクエストには
`Authorization: BugHub-ES256 key_id=<key_id>, ts=<UNIX秒>, sig=<base64>`を付けます。
fileはコマンドを指すので、本人だけが読めるかの検査は同じように行います。`alg`と`secret`が
両方あるfileは無効です。`alg`が無いfileはこれまでどおりHMACで動きます。

記録を受領済みにするのは、collectorが`200`で`accepted: true`、同じ`report_id`、
`HMAC-SHA256(secret, report_id + "\n" + received_at)`と一致する`sig`を返した時だけです
（ES256では`sig_alg: "ES256"`と、`report_id + "\n" + received_at`への署名（base64のr‖s）が
`response_public_key`で検証できること）。
署名の無い`200`やredirectを含むそれ以外の応答では、記録は未受領のまま残り、後で送り直します。
送信の失敗そのものはruntime errorとして記録しません。

送信は切り離したworkerが行い、hookは通信を待ちません。hookが失敗した直後とsession終了時に、
未受領の記録がある場合だけ起動します。受領のあとは1時間、通信やserverの失敗のあとは10分、
時刻のずれのあとは1時間、credentialや報告の拒否、署名コマンドの拒否のあとは6時間、署名コマンドが使えない時は10分あけます。すぐ送る時と、
直近の結果を見る時は次を使います。

```sh
caveat runtime-errors report --json          # 送信に失敗した時は終了コード1
caveat runtime-errors report-status --json
```

`runtimeErrorReportCredentialFile`を消せば送信は止まります。localの収集には影響しません。

### 共有 — 2 つの境界、2 つのコマンド

`visibility` は**配布範囲の上限**です。境界を執行するコマンドが 2 つあります:

- **`caveat sync`** — `~/.caveat/own/` 全体（public も private も）を**非公開**の git remote と同期します。自分の全端末で知識を揃える、あるいは組織内で共有する経路です（その private repo に push/pull できる人が境界の内側）。push 前に remote を probe し、**匿名で読める（＝公開）remote には push を拒否**するので、設定ミスで private が漏れません。

  ```sh
  caveat sync --init        # gh で <you>/Caveat-Private（非公開）を作成し初回 push
  caveat sync               # 以降: commit → pull --rebase → 再索引 → push
  caveat sync --init --repo https://github.com/acme-corp/Caveat-Private.git   # 組織 / 自前ホスト
  ```

  OSの予定から呼ぶ`caveat autosync run --json`は、同期と再索引の終了まで待って結果を返します。
  既存の15分間隔と失敗時の待機を使い、編集中の変更があれば保留します。手動・hookとの
  repo/index排他を共有します。終了値は成功0・保留2・失敗1です。
  `caveat autosync status --json`で最後の実試行・失敗・成功完了を確認できます。
  保留になっても直前の失敗や成功は保持します。このコマンドはOSの予定を登録しません。
  停止・スリープ中の端末は受信できません。
  定期起動は`caveat autosync schedule install --json --dry-run`で定義を確認し、
  `--dry-run`を外した時だけ登録します。systemd user timer・launchd user agent・Windowsの
  現在ユーザーのタスクを使います。`autosync schedule status --json`で読戻し、
  `autosync schedule uninstall --json`で自分が登録した定義だけを解除します。
  他jobや変更された定義は上書きしません。現在のNode/CLI・data home・設定homeを固定するため、
  移動後はinstallを再実行します。毎分起動して既存の間隔・再試行待機に従います。
  ユーザーセッションとOSの予定機構が必要で、登録成功だけでは受信完了を意味しません。

- **`caveat publish`** — `visibility: public`だけを検査し、決定的なAES-256-GCM封緘bundleと
  生成READMEを公開repoへ一方向反映します。公開treeは`README.md`と
  `bundle/entries.caveat`だけで、showcase以外の本文を平文配置しません。不正entryや
  outbound scan失敗は全体を中止します。先に`publishTarget`、`sealedKeyserverUrl`、
  `sealedKeyId`を設定します。鍵契約は[`keyserver/README.md`](keyserver/README.md)が正です。

  ```sh
  caveat publish --init     # gh で <you>/Caveat-Public（公開）を作成
  caveat publish            # public entryを封緘 → 論理差分表示 → 確認 → push
  ```

他の人は`caveat community add <you>`の後に`caveat pull`で購読します。Caveatは宣言された
content keyを取得し、process memory内で復号して索引します。封緘はカジュアル閲覧とcrawlerへの
摩擦であり、動機ある人間に対する認証ではありません。中央serverも他人の自動mergeもありません。

## 開発（Caveat 本体への貢献）

```sh
corepack pnpm install
corepack pnpm -r build
cd apps/cli && corepack pnpm pack        # caveat-cli-<ver>.tgz
npm install -g ./caveat-cli-<ver>.tgz    # PATH に caveat が入る
```

npm release は `apps/cli` で `corepack pnpm publish` を使います。
`npm publish` を直接使うと packed manifest に `workspace:*` が残るため禁止です。
publish だけでは release 完了ではありません。
[`docs/04_release_checklist.md`](docs/04_release_checklist.md) に従い、fresh npm
install、Claude の新規 session smoke、Codex の新規 session smoke、CI、npm
registry 確認まで完了させます。

iterative 開発時は `apps/cli/` 内で `npm link` するとグローバル shim がローカルビルドを追従します。

詳細は英語版 [README.md](README.md) と [CONTRIBUTING.md](CONTRIBUTING.md) を参照してください。

## Entryの上限と読取診断

record/updateの引数JSONと最終MarkdownはUTF-8で各1MiB、frontmatterは64KiB、展開graphは10,000 node/edge・深さ128までです。超過書込みはfile/index変更前に型付きで拒否します。既存の超過entryはdiskに残り、検索と明示raw読取を継続できます。`caveat index`後の`caveat entry-diagnostics --json`でskip/staleのsource/pathと制約を確認し、`caveat show --path misc/example.md --limit-bytes 65536`または`caveat_get`のpath指定でraw windowと次のbyte位置を読みます。YAMLの既存数値解釈を保ち、数値/日付形など曖昧なstringだけを引用します。

## ライセンス

MIT

Factory private evidence v1は既定OFFの隔離契約候補。このbuildは対応transportを宣言せず、private証拠の送信・保存を行わない。製品がprotocolと欠測条件を所有する。

### 任意の版並置と固定入口

`caveat deployment stage --json`で検証済みnpm packageを本人専用領域へ並べ、`caveat deployment activate <release-id> --json`で選択します。返された固定launcherを既存Nodeから実行して`init`してください。その後の更新・戻しも同じ入口で版を選ぶため、MCP/hookの登録文字列は変わりません。`caveat deployment status --json`で選択中の内容を検証できます。初回移行ではCodexの正規の定義確認が一度必要です。installerは信用を付与せず、Node/PATHも変えません。詳細は[製品契約](docs/01_plan.md#managed-deployment-and-stable-hook-identity)を参照してください。

private GitHub同期は `~/.caveatrc.json` の任意・非secret設定 `"githubUser": "your-account"` で既認証accountを名指しできる。Git/診断の子processだけへhelperを渡し、`gh auth token --user ... --no-refresh` を使う。共有active切替・資格のrefreshは行わない。user不在・非対応gh・期限切れは型付きで止まり、再認証はOwnerが行う。未設定なら従来挙動を保つ。設定済みで新しい同期repoを初期化する場合はprivate HTTPS GitHub URLを明示する。 名指ししたGit instanceだけで、継承したGit config/protocolの上書きとtraceを除き、既存helper・認証headerを無効にする。利用者のGit設定へは書き込まない。gh入口はLinux `/usr/bin/gh`、Mac `/opt/homebrew/bin/gh`、Windows `C:\Program Files\GitHub CLI\gh.exe` に固定し、PATHへfallbackしない。

未公開の `deployment registration-plan` / `registration-migrate` は、保存済み7 fileの
15個のNode tokenだけを照合・移行します。元objectは保全し、既知部分の復帰は別journalへ記録します。
計画やjournal閲覧は実行許可を与えません。詳細は
[保存登録の契約](docs/01_plan.md#saved-seven-file-registration-node-migration-unreleased-source)を参照してください。

`caveat deployment status --json`は、動き続ける旧版MCP serverのPIDと親appを示し、そのclientを開き直すよう案内します。新しいserverは起動時の製品版をlocalに記録するため、install先が更新されても起動済みの版を区別できます。記録がない旧版は読めるscript pathから分かる範囲を示します。clientを終了・再起動する処理は持ちません。旧版の記録がない状態で同じinstall先が上書きされた場合、既読JS cacheの版を判別できない場合があります。
