# Gemini Desktop Commander MCP (`gemini-dc-mcp`)

[Desktop Commander](https://github.com/wonderwhy-er/DesktopCommanderMCP) を Gemini のカスタム MCP から使えるように、自分のドメインで公開します。

```
Gemini ──https──▶ Cloudflare ──Tunnel──▶ OAuth ゲート :8790 ──/mcp──▶ SuperGateway :8791 ──stdio──▶ Desktop Commander
```

| 部品 | 役割 |
| --- | --- |
| [SuperGateway](https://github.com/supercorp-ai/supergateway) | stdio の MCP を Streamable HTTP に変換（`127.0.0.1` のみで待ち受け） |
| OAuth ゲート（Node.js） | OAuth 2.1 の認可サーバー。正しいトークンを持つリクエストだけを `/mcp` に通す |
| [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) | 自分のドメイン（例: `mcp.example.com`）で公開する。ポートを開ける必要はない |

Cloudflare で管理しているドメインが必要です。

## 使い方

```jsonc
"features": {
    "ghcr.io/chacchan/devcontainer-features/gemini-dc-mcp:2": {}
}
```

### 1. Cloudflare でトンネルを作る（初回だけ）

1. Cloudflare ダッシュボード → Zero Trust → Networks → Tunnels で、トンネルを作成する（コネクタは Cloudflared）
2. 表示されたトークン（`eyJ` で始まる長い文字列）をコピーする。インストール手順のコマンドは実行しなくてよい
3. Public Hostname を追加する: 例 `mcp.example.com` → Service `HTTP` / `localhost:8790`

### 2. コンテナで設定する（初回だけ）

コンテナが起動したあとにターミナルを開くと、未設定なら公開ホスト名とトークンを聞かれるので、そのまま入力します（`publicHostname` オプションを指定していればトークンだけ聞かれます）。

```
gemini-dc-mcp: Cloudflare Tunnel が未設定です（何も入力せず Enter でスキップ）
  公開ホスト名 (例: mcp.example.com): mcp.example.com
  トンネルトークン (eyJ...、入力は表示されません):
```

何も入力せず Enter を押すとスキップし、そのコンテナが動いている間は聞かれません。あとから設定するときや設定し直すときは、次のコマンドを使います。

```sh
gemini-dc-mcp setup mcp.example.com    # トークンを聞かれるので貼り付ける
```

ホスト名は `.gemini-dc-mcp/state.json`、トークンは `.gemini-dc-mcp/credentials.json` に保存されるので、以後はコンテナを起動するたびに自動でつながります。リビルドしても設定し直す必要はありません。

### 3. Gemini に登録する

1. `gemini-dc-mcp info` を実行する
2. 表示された Server URL、Client ID、Client Secret を Gemini のカスタム MCP に入力する
3. 認可画面が開いたら、`info` に表示されたパスワードを入力する

## コマンド

| コマンド | 内容 |
| --- | --- |
| `gemini-dc-mcp setup [ホスト名]` | Cloudflare Tunnel のホスト名とトークンを保存して起動し直す。`GDM_TUNNEL_TOKEN` 環境変数でトークンを渡すこともできる |
| `gemini-dc-mcp info` | Gemini に入力する値を表示（未設定ならトンネルの作り方を表示） |
| `gemini-dc-mcp status` | 各プロセスの状態とヘルスチェック |
| `gemini-dc-mcp logs [gateway\|auth\|tunnel]` | ログを追いかけて表示 |
| `gemini-dc-mcp start` / `stop` / `restart` `[component...]` | 起動・停止・再起動（省略時は 3 つすべて） |
| `gemini-dc-mcp reset-credentials` | クライアントシークレットとパスワードを作り直し、発行済みトークンを無効化 |

各プロセスは落ちると自動で再起動します。プロジェクト内のどのディレクトリから実行しても同じ `.gemini-dc-mcp/` を使います。

## `.gemini-dc-mcp/` の中身

中に `*` だけを書いた `.gitignore` があるので、プロジェクトの設定にかかわらず git には入りません。

| パス | 内容 |
| --- | --- |
| `credentials.json` | クライアント ID、クライアントシークレット、認可画面のパスワード（初回に自動生成）、Cloudflare Tunnel のトークン（`setup` で保存）。権限 600 |
| `state.json` | 公開ホスト名と公開 URL |
| `tokens.json` | 発行済みトークンのハッシュ。再起動しても Gemini の再ログインは不要 |
| `logs/` | `gateway.log`、`auth.log`、`tunnel.log` |
| `run/` | PID ファイル |

## オプション

| オプション | 既定値 | 内容 |
| --- | --- | --- |
| `autoStart` | `true` | コンテナ起動のたびに自動で立ち上げる |
| `publicHostname` | `""` | 公開ホスト名（例: `mcp.example.com`）。空なら `setup` で保存したものを使う。トークンはオプションにしない（`setup` で保存する） |
| `authPort` | `8790` | OAuth ゲートのポート。Cloudflare の Public Hostname はここに向ける |
| `gatewayPort` | `8791` | SuperGateway のポート |
| `sessionTimeout` | `1800000` | MCP セッションの無通信タイムアウト（ミリ秒）。セッションごとに Desktop Commander が 1 つ動く |
| `accessTokenTtl` | `3600` | アクセストークンの有効期間（秒） |
| `refreshTokenTtl` | `2592000` | リフレッシュトークンの有効期間（秒、30 日） |
| `allowedRedirectUris` | `""` | 許可する redirect URI（カンマ区切り）。空なら https の URI をすべて許可 |
| `dataDir` | `.gemini-dc-mcp` | データの置き場所。ワークスペースからの相対パスか絶対パス |
| `supergatewayVersion` | `latest` | supergateway の npm バージョン |
| `desktopCommanderVersion` | `latest` | `@wonderwhy-er/desktop-commander` の npm バージョン |
| `cloudflaredVersion` | `latest` | cloudflared のバージョン（`latest` または `YYYY.M.N`） |

Node.js は `ghcr.io/devcontainers/features/node` から自動で入ります。

## 注意

- Desktop Commander はコンテナ内のファイル操作とコマンド実行を何でもできます。`credentials.json` は、コンテナの全権限と同じ重みで扱ってください。
- そのホスト名に Cloudflare Access（Zero Trust のログイン画面）をかけないでください。Gemini のサーバーが通れなくなります。Bot Fight Mode などで Gemini からの接続が止められる場合は、そのホスト名を除外してください。
- トークンは devcontainer.json（`containerEnv` やオプション）に書かないでください。イメージや `docker inspect` に残ります。
- Gemini のコールバック URL が分かったら、`allowedRedirectUris` に指定して絞ることをおすすめします。

## 1.x からの移行

1.x は Serveo を使っていましたが、固定のサブドメインには Serveo のアカウント登録が必要なため、2.0 で Cloudflare Tunnel に置き換えました。`subdomain`、`tunnelHost`、`tunnelPort` オプションは削除しています。`.gemini-dc-mcp/ssh/` は使わなくなったので、不要なら削除してください。`credentials.json` はそのまま使えます（Gemini 側のクライアント ID とシークレットは変わりません。URL だけ登録し直してください）。
