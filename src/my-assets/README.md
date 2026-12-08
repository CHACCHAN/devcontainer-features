# MyAssets (`my-assets`)

個人用の開発環境をまとめた feature です。ホストの設定ファイルをマウントし、日本語ロケールとよく使うツールを入れます。

## 使い方

```jsonc
"features": {
    "ghcr.io/chacchan/devcontainer-features/my-assets:1": {}
}
```

オプションはありません。

## 内容

### 一緒に入る feature

- [`agents`](../agents/README.md)：Claude Code、Codex、Antigravity、OpenCode、Mistral Vibe を `true` にして、ビルド時にイメージへ入れます（`auto` のままだと、コンテナを作るたびに起動時のインストールを待つため）。そのほかの CLI は `auto` のままです。`bubblewrap` などのサンドボックス用パッケージや ripgrep、gh なども agents 側で入ります
- `docker-outside-of-docker`（`moby: false`）
- `apt-packages`：`vim`、`locales`、`tmux`、`iputils-ping`、`dnsutils`、`tcpdump`

### ロケールとタイムゾーン

`ja_JP.UTF-8` のロケールを生成し、次の環境変数を設定します。

| 変数 | 値 |
| --- | --- |
| `LANG` | `ja_JP.UTF-8` |
| `LANGUAGE` | `ja_JP:ja` |
| `LC_ALL` | `ja_JP.UTF-8` |
| `TZ` | `Asia/Tokyo` |

### マウント

ホストのホームにある次のファイルとフォルダを、`/home/vscode/` の同じ場所にバインドマウントします。

| ホスト | 用途 |
| --- | --- |
| `~/.ssh` | SSH 鍵 |
| `~/.gitconfig` | Git の設定 |
| `~/.claude`、`~/.claude.json` | Claude Code |
| `~/.codex` | Codex |
| `~/.gemini` | Gemini / Antigravity |
| `~/.local/share/opencode`、`~/.config/opencode` | OpenCode |
| `~/.vibe` | Mistral Vibe |

ホスト側に存在しないパスがあるとコンテナの作成に失敗します。先に作っておいてください。

### VS Code の設定

保存時の整形、スペースでのインデント、行末の空白の削除、最終行の改行を有効にします。
