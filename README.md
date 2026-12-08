## Features 一覧

| Feature | 内容 |
| --- | --- |
| `agents` | Claude Code / Codex / Antigravity / OpenCode / Mistral Vibe の CLI と agent-browser |
| `my-assets` | 個人用の同期設定（マウント・ロケール） |
| `gemini-dc-mcp` | Desktop Commander を Gemini のカスタム MCP に公開（SuperGateway + OAuth ゲート + Serveo） |

### gemini-dc-mcp

```jsonc
"features": {
    "ghcr.io/chacchan/devcontainer-features/gemini-dc-mcp:1": {
        // すべて省略可。一覧は src/gemini-dc-mcp/devcontainer-feature.json の options
        "subdomain": "",        // 空なら初回起動時に生成して .gemini-dc-mcp/state.json に記録
        "autoStart": true
    }
}
```

```
Gemini ──https──▶ Serveo ──ssh -R──▶ OAuth ゲート :8790 ──/mcp──▶ SuperGateway :8791 ──stdio──▶ Desktop Commander
```

- コンテナ起動時（`postStartCommand`）にプロジェクトルートの `.gemini-dc-mcp/` を作り、3 つのプロセスを起動します。
- `.gemini-dc-mcp/` には `.gitignore`（`*`）があるので git に入りません。中身は `credentials.json`（クライアント ID・シークレット・認可画面のパスワード）、`state.json`（Serveo のサブドメイン）、`tokens.json`（発行済みトークンのハッシュ）、`ssh/`（Serveo 用の鍵）、`logs/`、`run/` です。
- Gemini に入力する値は `gemini-dc-mcp info` で表示されます。ほかに `status` / `logs` / `restart` / `stop` / `reset-credentials` があります。
- サブドメインを自分のものとして予約するには、`info` に表示される公開鍵を Serveo Console に登録してください。鍵は `.gemini-dc-mcp/ssh/` にあるので、リビルドしても変わりません。


## 公開

`main` に push して `src/**` に変更があると、[`devcontainers/action`](https://github.com/devcontainers/action) が `src/` 配下の各 Feature を GHCR に公開します。Actions の `workflow_dispatch` から手動実行することもできます。

公開先は `ghcr.io/<owner>/<repo>/<feature-id>` です。

- Feature を更新したら `devcontainer-feature.json` の `version` を上げてください。同じバージョンは再公開されません。
- 初回公開後、GHCR のパッケージを **public** に変更しないと外部から参照できません（GitHub のパッケージ設定 → Change visibility）。


## 新しい Feature を追加する

1. `src/<feature-id>/` を作成する
2. `devcontainer-feature.json` に `id` / `version` / `name` / `options` を定義する
3. `install.sh` を追加する（`root` 権限で実行されます）
4. 上記の「Features 一覧」に行を追加する
