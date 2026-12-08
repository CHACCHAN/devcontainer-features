# Gemini Desktop Commander MCP (`gemini-dc-mcp`)

[Desktop Commander](https://github.com/wonderwhy-er/DesktopCommanderMCP) を Gemini のカスタム MCP から使えるように、コンテナの外へ公開します。

```
Gemini ──https──▶ Serveo ──ssh -R──▶ OAuth ゲート :8790 ──/mcp──▶ SuperGateway :8791 ──stdio──▶ Desktop Commander
```

| 部品 | 役割 |
| --- | --- |
| [SuperGateway](https://github.com/supercorp-ai/supergateway) | stdio の MCP を Streamable HTTP に変換（`127.0.0.1` のみで待ち受け） |
| OAuth ゲート（Node.js） | OAuth 2.1 の認可サーバー。正しいトークンを持つリクエストだけを `/mcp` に通す |
| [Serveo](https://serveo.net) | SSH リバーストンネルで `https://<subdomain>.serveo.net` として公開 |

## 使い方

```jsonc
"features": {
    "ghcr.io/chacchan/devcontainer-features/gemini-dc-mcp:1": {}
}
```

設定は不要です。コンテナを起動すると、ワークスペースフォルダに `.gemini-dc-mcp/` が作られ、3 つのプロセスが立ち上がります。

1. コンテナ内で `gemini-dc-mcp info` を実行する
2. 表示された Server URL、Client ID、Client Secret を Gemini のカスタム MCP に入力する
3. Gemini から接続すると認可画面が開くので、`info` に表示されたパスワードを入力する

### サブドメインの予約

サブドメインは初回起動時に生成され、`.gemini-dc-mcp/state.json` に記録されます。以後は同じ名前を使い続けます。他人に取られないようにするには、`info` に表示される公開鍵を [Serveo Console](https://console.serveo.net/ssh/keys) に登録してください。鍵は `.gemini-dc-mcp/ssh/` にあるので、リビルドしても変わりません。

## コマンド

| コマンド | 内容 |
| --- | --- |
| `gemini-dc-mcp info` | Gemini に入力する値と Serveo 用の公開鍵を表示 |
| `gemini-dc-mcp status` | 各プロセスの状態とヘルスチェック |
| `gemini-dc-mcp logs [gateway\|auth\|tunnel]` | ログを追いかけて表示 |
| `gemini-dc-mcp start` / `stop` / `restart` `[component...]` | 起動・停止・再起動（省略時は 3 つすべて） |
| `gemini-dc-mcp reset-credentials` | クライアントシークレットとパスワードを作り直し、発行済みトークンを無効化 |

各プロセスは落ちると自動で再起動します。プロジェクト内のどのディレクトリから実行しても同じ `.gemini-dc-mcp/` を使います。

## `.gemini-dc-mcp/` の中身

中に `*` だけを書いた `.gitignore` があるので、プロジェクトの設定にかかわらず git には入りません。

| パス | 内容 |
| --- | --- |
| `credentials.json` | クライアント ID、クライアントシークレット、認可画面のパスワード（初回に自動生成、権限 600） |
| `state.json` | Serveo のサブドメインと公開 URL |
| `tokens.json` | 発行済みトークンのハッシュ。再起動しても Gemini の再ログインは不要 |
| `ssh/` | Serveo 専用の SSH 鍵と known_hosts |
| `logs/` | `gateway.log`、`auth.log`、`tunnel.log` |
| `run/` | PID ファイル |

`credentials.json` を手で書き換えた場合は、認可ゲートが自動で読み直します。

## オプション

| オプション | 既定値 | 内容 |
| --- | --- | --- |
| `autoStart` | `true` | コンテナ起動のたびに自動で立ち上げる |
| `subdomain` | `""` | Serveo のサブドメイン。空なら生成して記録したものを使う |
| `tunnelHost` | `serveo.net` | トンネル先の SSH ホスト |
| `tunnelPort` | `22` | トンネル先の SSH ポート。22 番が塞がれている環境では `443` |
| `authPort` | `8790` | OAuth ゲートのポート |
| `gatewayPort` | `8791` | SuperGateway のポート |
| `sessionTimeout` | `1800000` | MCP セッションの無通信タイムアウト（ミリ秒）。セッションごとに Desktop Commander が 1 つ動く |
| `accessTokenTtl` | `3600` | アクセストークンの有効期間（秒） |
| `refreshTokenTtl` | `2592000` | リフレッシュトークンの有効期間（秒、30 日） |
| `allowedRedirectUris` | `""` | 許可する redirect URI（カンマ区切り）。空なら https の URI をすべて許可 |
| `dataDir` | `.gemini-dc-mcp` | データの置き場所。ワークスペースからの相対パスか絶対パス |
| `supergatewayVersion` | `latest` | supergateway の npm バージョン |
| `desktopCommanderVersion` | `latest` | `@wonderwhy-er/desktop-commander` の npm バージョン |

Node.js は `ghcr.io/devcontainers/features/node` から自動で入ります。

## 注意

- Desktop Commander はコンテナ内のファイル操作とコマンド実行を何でもできます。`credentials.json` のシークレットとパスワードは、コンテナの全権限と同じ重みで扱ってください。
- Gemini のコールバック URL が分かったら、`allowedRedirectUris` に指定して絞ることをおすすめします。
- Serveo の無料トンネルでは、ブラウザ向けの警告画面が出ることがあります。Gemini から接続できない場合は `gemini-dc-mcp logs` を確認し、Serveo Console への鍵登録を試してください。
