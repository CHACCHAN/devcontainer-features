## Features 一覧

| Feature | 内容 |
| --- | --- |
| [`agents`](src/agents/README.md) | Claude Code / Codex / Antigravity / OpenCode / Mistral Vibe などの AI エージェント CLI、Node.js / Python ランタイム、Playwright CLI + Chromium、任意で Blender + Blender MCP |
| [`my-assets`](src/my-assets/README.md) | 個人用の同期設定（マウント・ロケール・ツール） |

### 開発終了（非推奨）

| Feature | 内容 |
| --- | --- |
| [`gemini-dc-mcp`](src/gemini-dc-mcp/README.md) | Desktop Commander を Gemini のカスタム MCP に公開（SuperGateway + OAuth ゲート + Cloudflare Tunnel）。**開発終了・メンテナンス停止** |

使い方とオプションは各 Feature の README を参照してください。


## 公開

`main` に push して `src/**` に変更があると、[`devcontainers/action`](https://github.com/devcontainers/action) が `src/` 配下の各 Feature を GHCR に公開します。Actions の `workflow_dispatch` から手動実行することもできます。

公開先は `ghcr.io/<owner>/<repo>/<feature-id>` です。

- Feature を更新したら `devcontainer-feature.json` の `version` を上げてください。同じバージョンは再公開されません。
- 初回公開後、GHCR のパッケージを **public** に変更しないと外部から参照できません（GitHub のパッケージ設定 → Change visibility）。


## 新しい Feature を追加する

1. `src/<feature-id>/` を作成する
2. `devcontainer-feature.json` に `id` / `version` / `name` / `options` を定義する
3. `install.sh` を追加する（`root` 権限で実行されます）
4. `src/<feature-id>/README.md` に使い方とオプションを書く
5. 上記の「Features 一覧」に行を追加する
