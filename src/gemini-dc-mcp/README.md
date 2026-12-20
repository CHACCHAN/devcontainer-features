# Gemini Desktop Commander MCP (`gemini-dc-mcp`)

> [!WARNING]
> この Feature は開発終了（非推奨）です。今後のアップデートやメンテナンスは行われません。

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
3. Public Hostname（ルート）を追加する

| 項目 | 値 |
| --- | --- |
| Hostname | 例: `mcp.example.com` |
| Path | 空欄 |
| Service | Type `HTTP`、URL `127.0.0.1:8790` |

### 2. コンテナでトークンを入力する（初回だけ）

コンテナが起動したあとにターミナルを開くと、トークンが未設定なら入力を求められるので、貼り付けます。

```
gemini-dc-mcp: Cloudflare Tunnel のトークンが未設定です（何も入力せず Enter でスキップ）
  トンネルトークン (eyJ...、入力は表示されません):
```

ドメインは入力しなくてかまいません。cloudflared が受け取ったルート設定から、`localhost:8790` に向いているホスト名を自動で使います。ルートをあとから追加しても、数秒で反映されます（再起動は不要）。

何も入力せず Enter を押すとスキップし、そのコンテナが動いている間は聞かれません。あとから設定するときや、トークンを変えるときは次のコマンドを使います。

```sh
gemini-dc-mcp setup                     # トークンを聞かれるので貼り付ける
gemini-dc-mcp setup mcp.example.com     # ホスト名を固定したいとき（自動検出より優先）
```

トークンは `.gemini-dc-mcp/credentials.json`、ホスト名は `.gemini-dc-mcp/state.json` に保存されるので、以後はコンテナを起動するたびに自動でつながります。リビルドしても設定し直す必要はありません。

### 3. Gemini に登録する

1. `gemini-dc-mcp info` を実行する
2. 表示された Server URL、Client ID、Client Secret を Gemini のカスタム MCP に入力する
3. 認可画面が開いたら、`info` に表示されたパスワードを入力する

Gemini に表示される名前は `displayName` オプションで決まります（未指定ならプロジェクトのディレクトリ名）。OAuth の `resource_name` と認可画面のタイトルに使われ、`info` の「表示名」で確認できます。Gemini 側で名前を入力する欄がある場合は、そちらが優先されます。

## コマンド

| コマンド | 内容 |
| --- | --- |
| `gemini-dc-mcp setup [ホスト名]` | Cloudflare Tunnel のトークンを保存して起動し直す。ホスト名を省くとルート設定から自動検出。`GDM_TUNNEL_TOKEN` 環境変数でトークンを渡すこともできる |
| `gemini-dc-mcp info` | Gemini に入力する値を表示（未設定ならトンネルやルートの作り方を表示） |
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
| `state.json` | `setup` で固定したホスト名、自動検出したホスト名 |
| `tokens.json` | 発行済みトークンのハッシュ。再起動しても Gemini の再ログインは不要 |
| `logs/` | `gateway.log`、`auth.log`、`tunnel.log` |
| `run/` | PID ファイル |

## オプション

| オプション | 既定値 | 内容 |
| --- | --- | --- |
| `autoStart` | `true` | コンテナ起動のたびに自動で立ち上げる |
| `publicHostname` | `""` | 公開ホスト名（例: `mcp.example.com`）。空なら `setup` で固定したもの、それもなければ Cloudflare のルート設定から自動検出。トークンはオプションにしない |
| `displayName` | `""` | Gemini に表示される名前。OAuth の `resource_name` と認可画面のタイトルに使う。空ならプロジェクトのディレクトリ名（80 文字まで） |
| `authPort` | `8790` | OAuth ゲートのポート。Cloudflare の Public Hostname はここに向ける |
| `gatewayPort` | `8791` | SuperGateway のポート |
| `sessionTimeout` | `14400000` | MCP セッションの無通信タイムアウト（ミリ秒、既定 4 時間）。セッションごとに Desktop Commander が 1 つ動く。期限切れのセッション ID は 404 になる |
| `accessTokenTtl` | `3600` | アクセストークンの有効期間（秒）。使用中は自動で延長し、無通信のときだけ切れる。600 以上を推奨 |
| `refreshTokenTtl` | `2592000` | リフレッシュトークンの有効期間（秒、30 日）。`grant_type=refresh_token` で新しいペアを発行（ローテーション） |
| `sseKeepaliveMs` | `10000` | 無通信の SSE に `: keepalive` を送る間隔（ミリ秒、1000〜60000）。Cloudflare の 100 秒無通信切断と、クライアント側の無通信タイムアウトの両方への対策 |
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

## 接続が切れる・応答が遅いときの確認

`gemini-dc-mcp status` に実効値（トークン寿命、セッション、keepalive）が出ます。`gemini-dc-mcp logs auth` には `/mcp` の各リクエストと 401 の理由が残ります（トークンの値は出ません）。

```
2026-12-17T09:17:03.412Z mcp: 401 POST /mcp (expired 12s ago, session)
2026-12-17T09:17:08.021Z mcp: 200 POST /mcp 15012ms (session)
```

| 症状 | 原因 | 対処 |
| --- | --- | --- |
| 使い始めの約 5 分後に `401` | `accessTokenTtl` が 300 秒などに設定されている。2.1.x 以前のビルドでも既定は 3600 秒なので、`devcontainer.json` の指定か、イメージに残った `feature.env` の値を疑う | `gemini-dc-mcp info` の「アクセストークン」で実効値を確認し、600 秒以上にする |
| 約 60 分後に `401`（`DELETE /mcp` を含む） | アクセストークンの期限切れ。使用中は自動延長するので、無通信だったセッションで起きる | 401 には `WWW-Authenticate`（`resource_metadata` 付き）が付くので、クライアントは再認証に進める。更新に対応したクライアントは `grant_type=refresh_token` を使う |
| `POST /mcp` が 15 秒前後で終わる | このフィーチャーにも supergateway 4.5.0 にも Desktop Commander 0.3.6 にも 15 秒のタイマーはない。応答ヘッダーだけ返って本文が出ないあいだに、手前（クライアント側）が切ったと見られる | `sseKeepaliveMs`（既定 10 秒）で keepalive を流す。長い処理は `start_process` で起動し、`read_process_output` で継続して読む |
| 100 秒で切れる | Cloudflare 無料プランは無通信 100 秒でストリームを終了する | `sseKeepaliveMs` の keepalive が 100 秒未満の間隔で流れる（既定 10 秒） |
| `404`（セッションが見つからない） | `sessionTimeout` の期限切れ、または SuperGateway の再起動（セッションはメモリ上） | 既定を 4 時間に延長した。再起動した場合はクライアントが `initialize` からやり直す |

Cloudflare のルートに `localhost` を書くと、cloudflared が `::1` を先に引いて接続に失敗してから IPv4 に落ちることがあります。ゲートは `127.0.0.1` と `[::1]` の両方で待ち受けますが、ルートには `127.0.0.1` を書いてください。

## テスト

```sh
node --test src/gemini-dc-mcp/tests/auth-server.test.mjs
```

ゲートを実際に起動し、トークン発行・更新（ローテーション）・401 のヘッダー・SSE keepalive・無通信時の失効を確認します（Node 20 以上）。

## 1.x からの移行

1.x は Serveo を使っていましたが、固定のサブドメインには Serveo のアカウント登録が必要なため、2.0 で Cloudflare Tunnel に置き換えました。`subdomain`、`tunnelHost`、`tunnelPort` オプションは削除しています。`.gemini-dc-mcp/ssh/` は使わなくなったので、不要なら削除してください。`credentials.json` はそのまま使えます（Gemini 側のクライアント ID とシークレットは変わりません。URL だけ登録し直してください）。
