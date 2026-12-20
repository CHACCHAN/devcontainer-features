# AI agents (`agents`)

AI エージェントの CLI と VS Code 拡張機能、エージェントがよく使う道具をまとめて入れます。どのユーザー（`vscode`、`node`、`root` など）で動くコンテナでも使えます。

## 使い方

```jsonc
"features": {
    "ghcr.io/chacchan/devcontainer-features/agents:2": {}
}
```

設定しなければ、**使っている形跡がある CLI だけ**が有効になります。形跡とは次のどちらかです。

- ホストから渡された設定フォルダがある（`~/.claude` をバインドマウントしていれば Claude Code、`~/.vibe` があれば Mistral Vibe）。CLI が無ければコンテナ起動時にインストールします
- コマンドが既にコンテナにある（別の feature やイメージで入れた `codex` など）

有効な CLI にはエディタの拡張機能も入れます。

決め打ちしたいときは `true` または `false` を指定します。

```jsonc
"features": {
    "ghcr.io/chacchan/devcontainer-features/agents:2": {
        "claude": "true",     // ビルド時に必ず入れる
        "copilot": "false"    // 設定フォルダがあっても入れない
    }
}
```

## エージェント CLI

各オプションは `auto`（既定値）、`true`、`false` のどれかです。

| 値 | 動き |
| --- | --- |
| `auto` | 下の表の設定フォルダが空でない、またはコマンドが既にあれば有効。CLI が無ければコンテナ起動時にインストールする |
| `true` | ビルド時にインストールする |
| `false` | インストールしない |

エディタの拡張機能も同じ規則で入ります。VS Code のほか、Cursor、Windsurf、Antigravity など、コンテナ内に `~/.<エディタ名>-server` を置く VS Code 系のエディタすべてが対象です（エディタのサーバーが起動したあとに入れます）。

| オプション | CLI | `auto` で見る場所 | VS Code 拡張機能 |
| --- | --- | --- | --- |
| `claude` | Claude Code（`claude`） | `~/.claude`、`~/.claude.json` | `anthropic.claude-code` |
| `codex` | Codex CLI（`codex`） | `~/.codex` | `openai.chatgpt` |
| `antigravity` | Antigravity CLI（`agy`） | `~/.gemini/config`、`~/.gemini/antigravity-cli`、`~/.gemini/antigravity` | `google.google-antigravity` |
| `opencode` | OpenCode（`opencode`） | `~/.config/opencode`、`~/.local/share/opencode` | `sst-dev.opencode` |
| `mistral` | Mistral Vibe（`vibe`） | `~/.vibe` | `mistralai.mistral-vibe-code` |
| `copilot` | GitHub Copilot CLI（`copilot`） | `~/.copilot` | `github.copilot-chat` |
| `amp` | Amp（`amp`） | `~/.config/amp`、`~/.local/share/amp` | `sourcegraph.amp` |
| `gemini` | Gemini CLI（`gemini`） | `~/.gemini/settings.json`、`oauth_creds.json`、`google_accounts.json` | `google.gemini-cli-vscode-ide-companion` |
| `qwen` | Qwen Code（`qwen`） | `~/.qwen` | `qwenlm.qwen-code-vscode-ide-companion` |

- `auto` のインストールはコンテナ起動時に行います。feature の `entrypoint` から裏で実行するので、プロジェクトの `postCreateCommand` などが失敗しても止まりません（ログは `/tmp/agents-boot.log`）。拡張機能も、エディタのサーバーが起動したあとに同じく裏で入れます。失敗した場合は次の起動時にやり直します。
- Copilot は、VS Code が自動で作る `~/.copilot`（中身が `ide`、`logs` だけ）は使用の形跡とみなしません。
- Gemini CLI は、無料枠と Google AI Pro/Ultra が 2026 年 6 月に Antigravity CLI へ移りました。Gemini CLI を使うのは Code Assist Standard/Enterprise か API キーの場合です。
- Amp の設定フォルダの場所は公式資料で確認できていません。

## ランタイム（Node.js / Python）

Node.js と Python は外部 feature の `dependsOn` ではなく、`install.sh` から直接インストールします。ベースイメージにすでに入っている場合や不要な場合は `false` でスキップできます。

| オプション | 既定値 | 内容 |
| --- | --- | --- |
| `node` | `true` | `install.sh` で Node.js をインストールする。`false` でスキップ |
| `nodeVersion` | `lts` | Node.js のバージョン（`lts`、`latest`、`26`・`24`・`22` などのメジャー指定、`X.Y`、`X.Y.Z`、またはディストロパッケージを入れる `system`）。`node` が `false` のときは無視される |
| `python` | `true` | `install.sh` で Python をインストールする。`false` でスキップ |
| `pythonVersion` | `3.12` | Python のバージョン（`3.12`・`3.13`・`3.14` などの `X.Y`、`X.Y.Z`、`latest`、`system`）。`python` が `false` のときは無視される |

- **Node.js**: 公式配布バイナリ（SHA-256 検証付き）を `/opt/node` に展開し、`/usr/local/bin` にリンクします。`/opt/node` はリモートユーザー所有にするため、`gemini` や `qwen` の `npm install -g` も非 root ユーザーのまま動きます。
- **Python**: `uv python install --default --force` で `/opt/python` に導入し、`/usr/local/bin/python`・`python3` にリンクします（`tools` で `uv` を外していてもインストール時のみ一時的に使って削除します）。`system` 指定時はディストロの `python3` パッケージを入れます。
- `node: false` にした場合、`browser`（`@playwright/cli`、Node.js >= 20 と `npm` が必要。不要なら `browser: "none"` で無効化可能）や `gemini`・`qwen`、`blender: true` を使うにはベースイメージ側に Node.js と `npm` が必要です。
- `python: false` にした場合、`agents-mcp` による `.mcp.json` の自動同期には `python3` が必要です（ベースイメージにも `python3` が無ければ `.mcp.json` の同期はスキップされます）。

## 道具

| オプション | 既定値 | 内容 |
| --- | --- | --- |
| `tools` | `ripgrep,fd,jq,gh,uv` | 入れる道具をカンマ区切りで指定。`none` で入れない |
| `sandbox` | `true` | Claude Code と Codex の Linux サンドボックスに必要な `bubblewrap` と `socat` |
| `browser` | `0.1.27` | [Playwright CLI](https://www.npmjs.com/package/@playwright/cli)（`@playwright/cli`）のバージョン（`0.1.27`、`latest`、`none` で入れない） |
| `browserInstall` | `true` | Playwright の Chromium（`chromium`・`chromium-headless-shell`・`ffmpeg`）と OS / WebGL 依存ライブラリを共有ディレクトリ（`PLAYWRIGHT_BROWSERS_PATH` = `/opt/ms-playwright`）へビルド時に入れる（`browser: "none"` のときは無視される） |

| 道具 | 何をするものか |
| --- | --- |
| `ripgrep`（`rg`） | 高速な全文検索。エージェントがコードを探すときの定番 |
| `fd` | 高速なファイル名検索（`find` の代わり） |
| `jq` | JSON の整形・抽出。API の応答や設定ファイルを読むのに使う |
| `gh` | GitHub CLI。PR・Issue・CI の確認や操作 |
| `uv`（`uvx`） | Python のパッケージ管理。`uvx` で Python 製の MCP サーバーやツールをインストールせずに実行できる |

### ブラウザ（Playwright CLI / Chromium）

- **共有ブラウザ配置と既定環境変数**: `containerEnv` で `PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright` と `PLAYWRIGHT_MCP_BROWSER=chromium` を設定します。
  - `/opt/ms-playwright` は全ユーザー共有（リモートユーザー所有）で、ビルド時のダウンロードは 1 回だけです。後からプロジェクト側で `npx playwright install` を追加実行することもできます。
  - `PLAYWRIGHT_MCP_BROWSER=chromium` により Playwright 同梱の Chromium が使われ、コンテナ内での `--no-sandbox` も自動で有効になります。Firefox や WebKit を使いたい場合は `--browser=firefox` を渡すか、`PLAYWRIGHT_MCP_BROWSER=""` で上書きしてください（環境変数は `.playwright/cli.config.json` より優先されます）。
- **`playwright-core` 等のプログラム API 併用**: GPU / WebGL フラグの指定、ページ内 JS 実行、パフォーマンス計測、複数枚スクリーンショットなどには、CLI に加えてプログラム API も併用できます。
  - `browserInstall: true` 時はインストール済み Chromium への安定シンボリックリンク `/usr/local/bin/chromium` を作成します。プロジェクトの `playwright-core` が `@playwright/cli` と別バージョンであっても `executablePath: '/usr/local/bin/chromium'` でそのまま再利用できます。
  - Mesa / EGL / GLES / Vulkan 依存ライブラリも同梱しているため、ヘッドレス環境での WebGL（SwiftShader 等）も動作します。
  - CLI 側でも `playwright-cli run-code` によるページ操作スクリプト実行や、`.playwright/cli.config.json`（`browser.launchOptions.args` 等）での起動フラグ指定が使えます。
- **OS 要件と注意点**:
  - 対象は Debian 12 以降 / Ubuntu 22.04 以降 / Fedora 等の glibc 環境（`x86_64` / `arm64`）です。Alpine（musl）で使う場合は `browserInstall: false` にし、ディストロの `chromium` と `PLAYWRIGHT_MCP_EXECUTABLE_PATH=/usr/bin/chromium-browser` を組み合わせてください。
  - **サンドボックス（`bwrap`）との注意点**: `playwright-cli` はバックグラウンドデーモンを起動し Unix ソケット（`/tmp` と `~/.cache/ms-playwright/daemon/`）経由で通信します。Claude Code や Codex の厳格な `bwrap` 隔離下ではデーモン維持やソケット接続がブロックされることがあるため、その場合はサンドボックス外で実行してください。

## Blender（既定オフ）

`blender` を `true` にすると、ヘッドレス動作に対応した Blender と Blender MCP サーバー（`blender-mcp` / [`@el4cteo/rust-blender-mcp`](https://github.com/EL4CTEO/rust-blender-mcp)）を入れます。既定ではオフなので、有効にしない限り何も入りません（使い方の指示は MCP サーバーの `instructions` として接続時に自動で渡されるため、別個のスキルは同梱していません）。

```jsonc
"features": {
    "ghcr.io/chacchan/devcontainer-features/agents:2": {
        "blender": true
    }
}
```

| オプション | 既定値 | 内容 |
| --- | --- | --- |
| `blender` | `false` | `true` にすると Blender とヘッドレス対応の Blender MCP サーバー（`blender-mcp` / `@el4cteo/rust-blender-mcp`）を入れる |
| `blenderVersion` | `5.2.6` | Blender のバージョン。Linux x86_64 は公式 tarball（`system` でディストロパッケージ）。arm64 はディストロパッケージへフォールバック。`blender` が `false` のときは無視される |
| `blenderMcpVersion` | `0.6.0` | `@el4cteo/rust-blender-mcp` の npm バージョン。`blender` が `false` のときは無視される |
| `mcpConfig` | `true` | プロジェクトに `.agents/` があり `blender: true` のとき、`agents-sync` が `.agents/plugins/blender/`（Antigravity 用、マーカー管理）と `.mcp.json`（Claude Code / Copilot CLI 用、既存設定を壊さず追記）を自動設定する。ホームディレクトリには触れない |

- **動作要件（`glibc >= 2.39`）**: `blender: true` を使う場合、`@el4cteo/rust-blender-mcp` のビルド済みバイナリは `glibc >= 2.39` を必要とします（Debian 13 以降、Ubuntu 24.04 以降、Fedora 40 以降）。Debian 12 / Ubuntu 22.04 や Alpine（musl）ではビルド時にエラーになります。
- **ヘッドレスレンダリング**: GPU が無いコンテナ（`/dev/dri` が無い環境）では、`blender-mcp` ラッパーが `EGL_PLATFORM=surfaceless` と `LIBGL_ALWAYS_SOFTWARE=1`（Mesa ソフトウェア GL）を自動で設定します。レンダリングは **Cycles CPU** を推奨します（EEVEE は Mesa `llvmpipe` で動作するため、重いシェーダーでは低速になります）。
- **他 CLI 向けの MCP 設定補助（`agents-mcp`）**: Antigravity・Claude Code・Copilot CLI 以外の CLI（Codex、Gemini CLI、Qwen Code、OpenCode、Amp、Mistral Vibe など）は設定形式や既存設定とのマージ規則が異なるため自動書き換えはしません。代わりに `agents-mcp` コマンドで状態確認や設定スニペットの出力ができます。
  - `agents-mcp status [プロジェクトルート]` — Blender / `blender-mcp` の導入状況、プロジェクトの設定状況、有効な CLI を表示
  - `agents-mcp snippet [cli]` — 各 CLI 向けの設定コマンド・スニペットを表示（引数省略時は有効な CLI、`all` で全 CLI を表示）
  - `agents-mcp sync [プロジェクトルート]` — `.agents/` があるプロジェクトへ `.agents/plugins/blender/` と `.mcp.json` を手動同期（`.mcp.json` の自動同期には `python3` が必要。`python: false` でベースイメージにも `python3` が無い場合はスキップされます）

## スキル

プロジェクトに `.agents/` があるときだけ、コンテナ起動のたびに `agents-sync` が次のことを行います（`postStartCommand`）。`.agents/` が無いプロジェクトでは何もしません。ホームディレクトリ（`~/.agents`、`~/.claude` など）には一切触りません。

- **`.agents/skills` が正本です。** Codex、OpenCode、Mistral Vibe、Gemini CLI、Antigravity、Copilot CLI はプロジェクトの `.agents/skills` を直接読みます。
- **Playwright CLI の公式スキル**（`SKILL.md` と `references/` 一式）を `.agents/skills/playwright-cli` に置きます。`browser` のバージョンを変えると自動で更新されます。同じ名前の自分のスキルが既にあれば上書きしません。
- **Claude Code** だけは `.claude/skills` しか読まないので、プロジェクトに `.claude/` があれば `.claude/skills` から `.agents/skills` が見えるようにします。`.claude/` 自体は作りません。

  | `.claude/skills` の状態 | 動き |
  | --- | --- |
  | 無い、または空 | `.claude/skills -> ../.agents/skills` のリンクにする |
  | 既にリンク | 何もしない |
  | 自分のスキルが入っている | そのまま残し、`.agents/skills` のスキルを 1 つずつリンクする（例: `playwright-cli -> ../../.agents/skills/playwright-cli`） |

- リンクは相対パスなので、ホストでもコンテナでも同じように使えます。
- feature が置いた `playwright-cli` には目印のファイル（`.managed-by-agents-feature`）があります。git に入れるかどうかはプロジェクトの判断です。
- v1 の `agent-browser` や `browser: "none"` 変更後など、feature 管理の古いスキル（`.managed-by-agents-feature` が付いたもの）は起動時に自動で整理されます。ユーザー自作のスキルはそのまま残ります。

| オプション | 既定値 | 内容 |
| --- | --- | --- |
| `skillLinks` | `true` | `.claude/skills` から `.agents/skills` が見えるようにする |

## 指示ファイル

指示ファイルは feature では作りません。プロジェクトに `AGENTS.md` を置けば、ほとんどのエージェントがそのまま読みます。

- Claude Code は `CLAUDE.md` が無ければ `AGENTS.md` を読みます（v2.1.277 以降）。Codex、OpenCode、Antigravity、Copilot CLI、Qwen Code、Amp も `AGENTS.md` を読みます。
- Gemini CLI だけは、既定では `GEMINI.md` しか読みません。`~/.gemini/settings.json` の `context.fileName` に `"AGENTS.md"` を加えると読むようになります。

## 補足

- `~/.local/share/opencode` のように下の階層だけをマウントしても `~/.local` が root の所有にならないよう、`~/.local`、`~/.config`、`~/.cache` はビルド時にユーザーの所有で作っておきます。既に root の所有になっている場合は、起動時に `sudo` で親フォルダだけを直します。
- ユーザー名は問いません。CLI はリモートユーザーのホームにインストールされ、`/usr/local/bin` か `/usr/local/share/agents/links` にリンクされるので、`PATH` の設定に頼らず見つかります。
- 手動で実行できるコマンド: `agents-sync [プロジェクトルート]`（自動インストールとスキル・MCP 設定の同期）、`agents-mcp [status|snippet|sync]`（MCP サーバーの状態確認・設定スニペット出力・手動同期）、`agents-extensions`（エディタ拡張機能のインストール）、`agents-install <cli>...`
