#!/bin/sh
set -ex

FEATURE_DIR="$(cd "$(dirname "$0")" && pwd)"
SHARE_DIR=/usr/local/share/agents

# Install for whichever user the dev container runs as (vscode, node, root, ...).
REMOTE_USER="${_REMOTE_USER:-root}"
if ! id "$REMOTE_USER" >/dev/null 2>&1; then
    echo "Remote user does not exist: $REMOTE_USER" >&2
    exit 1
fi
REMOTE_HOME="${_REMOTE_USER_HOME:-$(getent passwd "$REMOTE_USER" | cut -d: -f6)}"
[ -n "$REMOTE_HOME" ] || REMOTE_HOME="$(su - "$REMOTE_USER" -c 'printf %s "$HOME"')"

TOOLS="${TOOLS:-ripgrep,fd,jq,gh,uv}"
[ "$TOOLS" = "none" ] && TOOLS=""
TOOLS="$(printf '%s' "$TOOLS" | tr ',' ' ')"

# Node from /opt/node or an external node feature (npm based CLIs)
for d in /opt/node/bin /usr/local/share/nvm/current/bin /usr/local/bin; do
    case ":$PATH:" in *":$d:"*) ;; *) [ -d "$d" ] && PATH="$d:$PATH" ;; esac
done
export PATH

NODE_TMP=""
UV_TMP=""
NPM_CACHE_TMP="$(mktemp -d)"
BLENDER_TMP=""
ROOT_NPM_EXISTED=0
[ -e /root/.npm ] && ROOT_NPM_EXISTED=1
cleanup_tmp() {
    if [ -n "${NODE_TMP:-}" ]; then rm -rf "$NODE_TMP"; fi
    if [ -n "${UV_TMP:-}" ]; then rm -rf "$UV_TMP"; fi
    if [ -n "${NPM_CACHE_TMP:-}" ]; then rm -rf "$NPM_CACHE_TMP"; fi
    if [ -n "${BLENDER_TMP:-}" ]; then rm -rf "$BLENDER_TMP"; fi
    if [ "${ROOT_NPM_EXISTED:-1}" -eq 0 ] && [ -e /root/.npm ]; then rm -rf /root/.npm; fi
}
trap cleanup_tmp EXIT

# Keep root's npm cache and debug logs out of /root/.npm during build.
NPM_CONFIG_CACHE="$NPM_CACHE_TMP"
NPM_CONFIG_LOGS_MAX=0
NPM_CONFIG_UPDATE_NOTIFIER=false
export NPM_CONFIG_CACHE NPM_CONFIG_LOGS_MAX NPM_CONFIG_UPDATE_NOTIFIER

as_user() {
    su - "$REMOTE_USER" -c "$1"
}

# Create the user's base directories now, owned by the user. Otherwise a later
# bind mount of a subdirectory (e.g. ~/.local/share/opencode) makes Docker create
# the missing parents as root, and the CLI installers can no longer write there.
REMOTE_GROUP="$(id -gn "$REMOTE_USER")"
for d in .local .local/bin .local/share .local/state .config .cache; do
    [ -e "$REMOTE_HOME/$d" ] || install -d -o "$REMOTE_USER" -g "$REMOTE_GROUP" "$REMOTE_HOME/$d"
done

has_tool() {
    case " $TOOLS " in *" $1 "*) return 0 ;; *) return 1 ;; esac
}

for t in $TOOLS; do
    case "$t" in
        ripgrep|fd|jq|gh|uv) ;;
        *) echo "Unknown tool: $t (expected ripgrep,fd,jq,gh,uv or none)" >&2; exit 1 ;;
    esac
done

validate_bool() {
    case "$2" in
        true|false) ;;
        *) echo "Invalid value for $1: $2 (expected true or false)" >&2; exit 1 ;;
    esac
}
validate_bool node "${NODE:-true}"
validate_bool python "${PYTHON:-true}"
validate_bool sandbox "${SANDBOX:-true}"
validate_bool browserInstall "${BROWSERINSTALL:-true}"
validate_bool skillLinks "${SKILLLINKS:-true}"
validate_bool blender "${BLENDER:-false}"
validate_bool mcpConfig "${MCPCONFIG:-true}"

# ---- system packages --------------------------------------------------------
if command -v apt-get >/dev/null 2>&1; then PM=apt
elif command -v apk >/dev/null 2>&1; then PM=apk
elif command -v dnf >/dev/null 2>&1; then PM=dnf
elif command -v yum >/dev/null 2>&1; then PM=yum
else PM=""
fi

APT_UPDATED=""
pkg_install() {
    [ $# -gt 0 ] || return 0
    case "$PM" in
        apt)
            [ -n "$APT_UPDATED" ] || { apt-get update; APT_UPDATED=1; }
            DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "$@"
            ;;
        apk) apk add --no-cache "$@" ;;
        dnf) dnf install -y "$@" ;;
        yum) yum install -y "$@" ;;
        *) echo "Unsupported package manager (need: $*)" >&2; exit 1 ;;
    esac
}

# name for each package manager: apt apk dnf
pkg_name() {
    case "$1:$PM" in
        fd:apt|fd:dnf|fd:yum) echo fd-find ;;
        gh:apk) echo github-cli ;;
        *) echo "$1" ;;
    esac
}

PACKAGES=""
command -v curl >/dev/null 2>&1 || PACKAGES="$PACKAGES curl"
command -v bash >/dev/null 2>&1 || PACKAGES="$PACKAGES bash"
if [ "${NODE:-true}" = "true" ] || [ "${PYTHON:-true}" = "true" ]; then
    command -v tar >/dev/null 2>&1 || PACKAGES="$PACKAGES tar"
    command -v gzip >/dev/null 2>&1 || PACKAGES="$PACKAGES gzip"
fi
[ "$PM" = apt ] && { [ -f /etc/ssl/certs/ca-certificates.crt ] || PACKAGES="$PACKAGES ca-certificates"; }
for t in ripgrep fd jq; do
    has_tool "$t" || continue
    bin="$t"; [ "$t" = ripgrep ] && bin=rg
    command -v "$bin" >/dev/null 2>&1 || PACKAGES="$PACKAGES $(pkg_name "$t")"
done
if [ "${SANDBOX:-true}" = "true" ]; then
    command -v bwrap >/dev/null 2>&1 || PACKAGES="$PACKAGES bubblewrap"
    command -v socat >/dev/null 2>&1 || PACKAGES="$PACKAGES socat"
fi
# shellcheck disable=SC2086
pkg_install $PACKAGES

# Debian/Ubuntu ship fd as fdfind
if has_tool fd && ! command -v fd >/dev/null 2>&1 && command -v fdfind >/dev/null 2>&1; then
    ln -sf "$(command -v fdfind)" /usr/local/bin/fd
fi

# GitHub CLI: official apt repository on Debian/Ubuntu, distro package elsewhere
if has_tool gh && ! command -v gh >/dev/null 2>&1; then
    if [ "$PM" = apt ]; then
        mkdir -p -m 755 /etc/apt/keyrings /etc/apt/sources.list.d
        curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
            -o /etc/apt/keyrings/githubcli-archive-keyring.gpg
        chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg
        echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
            > /etc/apt/sources.list.d/github-cli.list
        APT_UPDATED=""
        pkg_install gh
    else
        pkg_install "$(pkg_name gh)"
    fi
fi

# uv / uvx: system-wide, without touching shell profiles
if has_tool uv && ! command -v uv >/dev/null 2>&1; then
    curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/usr/local/bin UV_NO_MODIFY_PATH=1 sh
fi

# ---- Node.js (optional, default true) ---------------------------------------
if [ "${NODE:-true}" = "true" ]; then
    NODE_VERSION="${NODEVERSION:-lts}"
    case "$NODE_VERSION" in
        lts|latest|system) ;;
        *)
            if ! printf '%s\n' "$NODE_VERSION" | grep -Eq '^v?[0-9]+(\.[0-9]+(\.[0-9]+)?)?$'; then
                echo "Invalid nodeVersion: $NODE_VERSION (expected lts, latest, system, major, major.minor, or X.Y.Z)" >&2
                exit 1
            fi
            ;;
    esac

    if [ "$NODE_VERSION" = "system" ]; then
        if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
            pkg_install nodejs npm
        fi
    else
        case "$(uname -m)" in
            x86_64) NODE_ARCH="x64" ;;
            aarch64|arm64) NODE_ARCH="arm64" ;;
            *) echo "Unsupported Node.js architecture: $(uname -m)" >&2; exit 1 ;;
        esac
        NODE_IS_MUSL=0
        if ls /lib/ld-musl-*.so.1 >/dev/null 2>&1; then
            NODE_IS_MUSL=1
        fi

        NODE_TMP="$(mktemp -d)"
        curl -fsSL --retry 3 "https://nodejs.org/dist/index.tab" -o "$NODE_TMP/index.tab"

        NODE_QUERY="${NODE_VERSION#v}"
        NODE_ROW="$(awk -F'\t' -v q="$NODE_QUERY" '
            NR == 1 { next }
            q == "lts" {
                if ($10 != "-" && $1 !~ /-/) { print $1 "\t" $3; exit }
            }
            q == "latest" {
                if ($1 !~ /-/) { print $1 "\t" $3; exit }
            }
            q ~ /^[0-9]+$/ {
                if (index($1, "v" q ".") == 1 && $1 !~ /-/) { print $1 "\t" $3; exit }
            }
            q ~ /^[0-9]+\.[0-9]+$/ {
                if (index($1, "v" q ".") == 1 && $1 !~ /-/) { print $1 "\t" $3; exit }
            }
            q ~ /^[0-9]+\.[0-9]+\.[0-9]+$/ {
                if ($1 == "v" q) { print $1 "\t" $3; exit }
            }
        ' "$NODE_TMP/index.tab")"

        if [ -z "$NODE_ROW" ]; then
            echo "Node.js version not found in index.tab: $NODE_VERSION" >&2
            exit 1
        fi
        NODE_TAG="$(printf '%s' "$NODE_ROW" | cut -f1)"
        NODE_FILES="$(printf '%s' "$NODE_ROW" | cut -f2)"

        NODE_FLAVOR="linux-${NODE_ARCH}"
        NODE_USE_DISTRO=0
        if [ "$NODE_IS_MUSL" -eq 1 ]; then
            case ",$NODE_FILES," in
                *",linux-${NODE_ARCH}-musl,"*) NODE_FLAVOR="linux-${NODE_ARCH}-musl" ;;
                *)
                    echo "Note: official Node.js ${NODE_TAG} has no linux-${NODE_ARCH}-musl build; falling back to distro nodejs/npm package."
                    NODE_USE_DISTRO=1
                    ;;
            esac
        else
            case ",$NODE_FILES," in
                *",${NODE_FLAVOR},"*) ;;
                *)
                    echo "Official Node.js ${NODE_TAG} does not provide ${NODE_FLAVOR}." >&2
                    exit 1
                    ;;
            esac
        fi

        if [ "$NODE_USE_DISTRO" -eq 1 ]; then
            pkg_install nodejs npm
        else
            NODE_ARCHIVE="node-${NODE_TAG}-${NODE_FLAVOR}.tar.gz"
            curl -fsSL --retry 3 \
                "https://nodejs.org/dist/${NODE_TAG}/${NODE_ARCHIVE}" \
                -o "$NODE_TMP/${NODE_ARCHIVE}"
            if command -v sha256sum >/dev/null 2>&1; then
                curl -fsSL --retry 3 \
                    "https://nodejs.org/dist/${NODE_TAG}/SHASUMS256.txt" \
                    -o "$NODE_TMP/SHASUMS256.txt"
                NODE_SHA_LINE="$(awk -v f="$NODE_ARCHIVE" '$2 == f || $2 == "*" f { print $1 "  " f; exit }' "$NODE_TMP/SHASUMS256.txt")"
                if [ -z "$NODE_SHA_LINE" ]; then
                    echo "SHA-256 entry for ${NODE_ARCHIVE} not found in SHASUMS256.txt" >&2
                    exit 1
                fi
                (cd "$NODE_TMP" && printf '%s\n' "$NODE_SHA_LINE" | sha256sum -c -)
            fi
            rm -rf /opt/node
            mkdir -p /opt/node
            tar -xzf "$NODE_TMP/${NODE_ARCHIVE}" --strip-components=1 -C /opt/node
            chown -R "$REMOTE_USER:$REMOTE_GROUP" /opt/node
            chmod -R a+rX,u+w /opt/node
            mkdir -p /usr/local/bin
            for b in node npm npx corepack; do
                if [ -x "/opt/node/bin/$b" ]; then
                    ln -sf "/opt/node/bin/$b" "/usr/local/bin/$b"
                fi
            done
            case ":$PATH:" in *":/opt/node/bin:"*) ;; *) PATH="/opt/node/bin:$PATH"; export PATH ;; esac
            # Official Linux Node.js builds (e.g. Node 26+) dynamically link libatomic.so.1
            case "$PM" in
                apt) pkg_install libatomic1 ;;
                dnf|yum) pkg_install libatomic ;;
                apk) pkg_install libatomic libstdc++ ;;
            esac
        fi
        rm -rf "$NODE_TMP"
        NODE_TMP=""
    fi
    node --version
    npm --version
fi

# ---- Python (optional, default true) ----------------------------------------
if [ "${PYTHON:-true}" = "true" ]; then
    PYTHON_VERSION="${PYTHONVERSION:-3.12}"
    case "$PYTHON_VERSION" in
        system|latest) ;;
        *)
            if ! printf '%s\n' "$PYTHON_VERSION" | grep -Eq '^[0-9]+\.[0-9]+(\.[0-9]+)?$'; then
                echo "Invalid pythonVersion: $PYTHON_VERSION (expected X.Y, X.Y.Z, latest, or system)" >&2
                exit 1
            fi
            ;;
    esac

    if [ "$PYTHON_VERSION" = "system" ]; then
        command -v python3 >/dev/null 2>&1 || pkg_install python3
    else
        if command -v uv >/dev/null 2>&1; then
            UV_BIN="$(command -v uv)"
        else
            UV_TMP="$(mktemp -d)"
            curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR="$UV_TMP" UV_NO_MODIFY_PATH=1 sh
            UV_BIN="$UV_TMP/uv"
        fi
        mkdir -p /opt/python /usr/local/bin
        if [ "$PYTHON_VERSION" = "latest" ]; then
            UV_PYTHON_INSTALL_DIR=/opt/python UV_PYTHON_BIN_DIR=/usr/local/bin \
                "$UV_BIN" python install --default --force
        else
            UV_PYTHON_INSTALL_DIR=/opt/python UV_PYTHON_BIN_DIR=/usr/local/bin \
                "$UV_BIN" python install --default --force "$PYTHON_VERSION"
        fi
        chmod -R a+rX /opt/python
        if [ -n "$UV_TMP" ]; then
            rm -rf "$UV_TMP"
            UV_TMP=""
        fi
    fi
    python3 --version
fi

# ---- runtime helpers ----------------------------------------------------------
mkdir -p "$SHARE_DIR/bin" "$SHARE_DIR/skills" "$SHARE_DIR/links"
for f in agents-install agents-sync agents-extensions agents-entrypoint agents-mcp; do
    install -m 0755 "$FEATURE_DIR/bin/$f" "$SHARE_DIR/bin/$f"
    ln -sf "$SHARE_DIR/bin/$f" "/usr/local/bin/$f"
done
install -m 0644 "$FEATURE_DIR/bin/agents-detect" "$SHARE_DIR/bin/agents-detect"
# CLIs installed at container start ("auto") are linked here by the remote user.
chown "$REMOTE_USER" "$SHARE_DIR/links"

# ---- agent CLIs ---------------------------------------------------------------
# Each option is true (install now), auto (install at container start if the
# CLI's config exists in $HOME, e.g. a bind-mounted ~/.claude) or false.
AGENT_VARS="CLAUDE CODEX ANTIGRAVITY OPENCODE MISTRAL COPILOT AMP GEMINI QWEN"
BUILD_USER_CLIS=""
BUILD_NPM_CLIS=""
{
    echo "# Generated by the agents feature at build time."
    for v in $AGENT_VARS; do
        eval "val=\${$v:-auto}"
        case "$val" in
            true|auto|false) ;;
            *) echo "Invalid value for $(echo "$v" | tr 'A-Z' 'a-z'): $val (expected true, auto or false)" >&2; exit 1 ;;
        esac
        echo "AGENTS_$v=$val"
        if [ "$val" = "true" ]; then
            name="$(echo "$v" | tr 'A-Z' 'a-z')"
            case "$v" in
                GEMINI|QWEN) BUILD_NPM_CLIS="$BUILD_NPM_CLIS $name" ;;
                *) BUILD_USER_CLIS="$BUILD_USER_CLIS $name" ;;
            esac
        fi
    done
    echo "AGENTS_SKILL_LINKS=${SKILLLINKS:-true}"
    echo "AGENTS_BLENDER=${BLENDER:-false}"
    echo "AGENTS_MCP_CONFIG=${MCPCONFIG:-true}"
    echo "AGENTS_REMOTE_USER=$REMOTE_USER"
} > "$SHARE_DIR/agents.env"

# Per-user directories the vendor installers write their binaries to.
USER_BIN_DIRS="$REMOTE_HOME/.local/bin $REMOTE_HOME/.opencode/bin $REMOTE_HOME/.antigravity/bin $REMOTE_HOME/.amp/bin $REMOTE_HOME/bin"

list_user_bins() {
    for d in $USER_BIN_DIRS; do
        [ -d "$d" ] || continue
        for f in "$d"/*; do
            [ -f "$f" ] && [ -x "$f" ] && printf '%s\n' "$f"
        done
    done | sort
}

BINS_BEFORE="$(mktemp)"
list_user_bins > "$BINS_BEFORE"

if [ -n "$BUILD_USER_CLIS" ]; then
    as_user "$SHARE_DIR/bin/agents-install $BUILD_USER_CLIS"
fi
if [ -n "$BUILD_NPM_CLIS" ]; then
    command -v npm >/dev/null 2>&1 || { echo "npm is required for:$BUILD_NPM_CLIS" >&2; exit 1; }
    # shellcheck disable=SC2086
    "$SHARE_DIR/bin/agents-install" $BUILD_NPM_CLIS
    if [ -d /opt/node ]; then
        chown -R "$REMOTE_USER:$REMOTE_GROUP" /opt/node/lib/node_modules /opt/node/bin
        chmod -R a+rX /opt/node
    fi
fi

# Link newly installed CLIs into /usr/local/bin so they are found without
# relying on the user's PATH (VS Code extensions, non-login shells, any user name).
BINS_AFTER="$(mktemp)"
list_user_bins > "$BINS_AFTER"
mkdir -p /usr/local/bin
comm -13 "$BINS_BEFORE" "$BINS_AFTER" | while IFS= read -r bin; do
    target="/usr/local/bin/$(basename "$bin")"
    if [ -e "$target" ] && [ ! -L "$target" ]; then
        echo "Skip linking $bin: $target already exists"
        continue
    fi
    ln -sfn "$bin" "$target"
done
rm -f "$BINS_BEFORE" "$BINS_AFTER"

# Also put the per-user bin directories on PATH for login and interactive shells.
cat > /etc/profile.d/agents-path.sh <<'PROFILE'
for d in "$HOME/.local/bin" "$HOME/.opencode/bin" "$HOME/.antigravity/bin" "$HOME/.amp/bin" "$HOME/bin" /opt/node/bin /usr/local/share/agents/links; do
    case ":$PATH:" in *":$d:"*) ;; *) [ -d "$d" ] && PATH="$d:$PATH" ;; esac
done
export PATH
PROFILE
chmod 0644 /etc/profile.d/agents-path.sh
if [ -f /etc/bash.bashrc ] && ! grep -q agents-path.sh /etc/bash.bashrc; then
    printf '\n[ -r /etc/profile.d/agents-path.sh ] && . /etc/profile.d/agents-path.sh\n' >> /etc/bash.bashrc
fi

# ---- Playwright CLI (@playwright/cli) ---------------------------------------
# Always create PLAYWRIGHT_BROWSERS_PATH owned by the remote user so non-root
# users can install browsers later even when browser=none or browserInstall=false.
mkdir -p /opt/ms-playwright
chown "$REMOTE_USER:$REMOTE_GROUP" /opt/ms-playwright
chmod 0755 /opt/ms-playwright

BROWSER_VERSION="${BROWSER:-0.1.27}"
if [ "$BROWSER_VERSION" != "none" ] && [ "$BROWSER_VERSION" != "false" ]; then
    BROWSER_VERSION="${BROWSER_VERSION#v}"
    if [ "$BROWSER_VERSION" != "latest" ] && ! printf '%s\n' "$BROWSER_VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+([.-][A-Za-z0-9.-]+)?$'; then
        echo "Invalid browser version: $BROWSER_VERSION (expected X.Y.Z, latest, or none)" >&2
        exit 1
    fi

    if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
        echo "Node.js >= 20 and npm are required for @playwright/cli (set node: true, provide Node.js >= 20 in the base image, or set browser: \"none\")." >&2
        exit 1
    fi
    NODE_RAW_VER="$(node -v 2>/dev/null || true)"
    NODE_MAJOR="${NODE_RAW_VER#v}"
    NODE_MAJOR="${NODE_MAJOR%%.*}"
    case "$NODE_MAJOR" in
        ''|*[!0-9]*)
            echo "Could not determine Node.js version from 'node -v' (${NODE_RAW_VER:-empty}); Node.js >= 20 is required for @playwright/cli (set node: true, provide Node.js >= 20 in the base image, or set browser: \"none\")." >&2
            exit 1
            ;;
    esac
    if [ "$NODE_MAJOR" -lt 20 ]; then
        echo "Node.js >= 20 is required for @playwright/cli; found ${NODE_RAW_VER} (set node: true, provide Node.js >= 20 in the base image, or set browser: \"none\")." >&2
        exit 1
    fi

    npm install -g --no-fund --no-audit "@playwright/cli@${BROWSER_VERSION}"
    NPM_ROOT="$(npm root -g)"
    if [ -d /opt/node ]; then
        chown -R "$REMOTE_USER:$REMOTE_GROUP" /opt/node/lib/node_modules /opt/node/bin
        chmod -R a+rX /opt/node
    fi
    if [ -d "$NPM_ROOT/@playwright" ]; then
        chmod -R a+rX "$NPM_ROOT/@playwright"
    fi

    PW_CLI_BIN="$(command -v playwright-cli 2>/dev/null || true)"
    if [ -z "$PW_CLI_BIN" ]; then
        NPM_PREFIX="$(npm prefix -g)"
        if [ -x "$NPM_PREFIX/bin/playwright-cli" ]; then
            PW_CLI_BIN="$NPM_PREFIX/bin/playwright-cli"
        fi
    fi
    if [ -z "$PW_CLI_BIN" ] || [ ! -x "$PW_CLI_BIN" ]; then
        echo "playwright-cli binary not found after installing @playwright/cli@${BROWSER_VERSION}" >&2
        exit 1
    fi
    mkdir -p /usr/local/bin
    if [ "$PW_CLI_BIN" != "/usr/local/bin/playwright-cli" ]; then
        ln -sf "$PW_CLI_BIN" /usr/local/bin/playwright-cli
    fi

    # Bundled copy of the official skill; at container start agents-sync puts
    # it into the project's .agents/skills when the project has .agents/.
    PW_SKILL_SRC="$NPM_ROOT/@playwright/cli/skills/playwright-cli"
    if [ ! -d "$PW_SKILL_SRC" ] || [ ! -f "$PW_SKILL_SRC/SKILL.md" ]; then
        echo "Bundled playwright-cli skill not found at $PW_SKILL_SRC" >&2
        exit 1
    fi
    rm -rf "$SHARE_DIR/skills/playwright-cli"
    mkdir -p "$SHARE_DIR/skills/playwright-cli"
    cp -R "$PW_SKILL_SRC/." "$SHARE_DIR/skills/playwright-cli/"
    chmod -R a+rX "$SHARE_DIR/skills"

    /usr/local/bin/playwright-cli --version
    if [ "$REMOTE_USER" != root ]; then
        as_user '/usr/local/bin/playwright-cli --version'
    fi

    if [ "${BROWSERINSTALL:-true}" = "true" ]; then
        if ls /lib/ld-musl-*.so.1 >/dev/null 2>&1; then
            echo "Playwright Chromium requires glibc (musl libc is not supported with browserInstall: true). Set browserInstall: false, install distro chromium (e.g. apk add chromium), and set PLAYWRIGHT_MCP_EXECUTABLE_PATH=/usr/bin/chromium-browser." >&2
            exit 1
        fi
        PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
        export PLAYWRIGHT_BROWSERS_PATH
        case "$PM" in
            apt)
                /usr/local/bin/playwright-cli install-browser chromium --with-deps
                APT_UPDATED=""
                pkg_install libegl1 libgles2 libgl1 libgl1-mesa-dri libvulkan1
                ;;
            dnf|yum)
                pkg_install alsa-lib atk at-spi2-atk at-spi2-core cairo cups-libs dbus-libs \
                    libdrm mesa-libgbm glib2 nspr nss pango libX11 libxcb libXcomposite \
                    libXdamage libXext libXfixes libxkbcommon libXrandr mesa-libEGL \
                    mesa-libGL mesa-dri-drivers vulkan-loader fontconfig freetype liberation-fonts
                /usr/local/bin/playwright-cli install-browser chromium
                ;;
            *)
                echo "Unsupported package manager for Playwright Chromium dependencies: ${PM:-none} (set browserInstall: false to manage browser dependencies manually)" >&2
                exit 1
                ;;
        esac
        chown -R "$REMOTE_USER:$REMOTE_GROUP" /opt/ms-playwright
        chmod -R a+rX /opt/ms-playwright

        PW_CHROMIUM_BIN=""
        for b in /opt/ms-playwright/chromium-*/chrome-linux*/chrome; do
            if [ -x "$b" ]; then
                PW_CHROMIUM_BIN="$b"
                break
            fi
        done
        if [ -z "$PW_CHROMIUM_BIN" ]; then
            echo "Playwright Chromium binary not found under /opt/ms-playwright/chromium-*/chrome-linux*/chrome" >&2
            exit 1
        fi
        if [ ! -e /usr/local/bin/chromium ] || [ -L /usr/local/bin/chromium ]; then
            ln -sfn "$PW_CHROMIUM_BIN" /usr/local/bin/chromium
        else
            echo "Skip linking $PW_CHROMIUM_BIN: /usr/local/bin/chromium already exists"
        fi
    fi
fi

# ---- blender + blender-mcp --------------------------------------------------
if [ "${BLENDER:-false}" = "true" ]; then
    BLENDER_VERSION="${BLENDERVERSION:-5.2.6}"
    if [ "$BLENDER_VERSION" != "system" ] && ! printf '%s\n' "$BLENDER_VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
        echo "Invalid blenderVersion: $BLENDER_VERSION (expected X.Y.Z or system)" >&2
        exit 1
    fi
    BLENDER_MCP_VERSION="${BLENDERMCPVERSION:-0.6.0}"
    if ! printf '%s\n' "$BLENDER_MCP_VERSION" | grep -Eq '^[A-Za-z0-9._^~<>=-]+$'; then
        echo "Invalid blenderMcpVersion: $BLENDER_MCP_VERSION" >&2
        exit 1
    fi

    # Validate @el4cteo/rust-blender-mcp compatibility before heavy downloads.
    if ls /lib/ld-musl-*.so.1 >/dev/null 2>&1; then
        echo "@el4cteo/rust-blender-mcp requires glibc >= 2.39 (Debian 13+, Ubuntu 24.04+, Fedora 40+); musl libc is not supported." >&2
        exit 1
    fi
    GLIBC_VER="$(ldd --version 2>&1 | sed -n '1s/.*[[:space:]]\([0-9][0-9]*\.[0-9][0-9]*\).*/\1/p')"
    if [ -z "$GLIBC_VER" ] && command -v getconf >/dev/null 2>&1; then
        GLIBC_VER="$(getconf GNU_LIBC_VERSION 2>/dev/null | sed -n '1s/.*[[:space:]]\([0-9][0-9]*\.[0-9][0-9]*\).*/\1/p')"
    fi
    if [ -z "$GLIBC_VER" ]; then
        echo "@el4cteo/rust-blender-mcp requires glibc >= 2.39 (Debian 13+, Ubuntu 24.04+, Fedora 40+); could not detect glibc version." >&2
        exit 1
    fi
    GLIBC_MAJOR="${GLIBC_VER%%.*}"
    GLIBC_MINOR="${GLIBC_VER#*.}"
    GLIBC_MINOR="${GLIBC_MINOR%%.*}"
    if [ "$GLIBC_MAJOR" -lt 2 ] || { [ "$GLIBC_MAJOR" -eq 2 ] && [ "$GLIBC_MINOR" -lt 39 ]; }; then
        echo "@el4cteo/rust-blender-mcp requires glibc >= 2.39 (Debian 13+, Ubuntu 24.04+, Fedora 40+); found glibc $GLIBC_VER." >&2
        exit 1
    fi
    command -v npm >/dev/null 2>&1 || { echo "npm is required for @el4cteo/rust-blender-mcp" >&2; exit 1; }

    # Headless Blender runtime dependencies
    case "$PM" in
        apt)
            pkg_install xz-utils libgl1 libegl1 libglx-mesa0 libgl1-mesa-dri \
                libxi6 libxxf86vm1 libxfixes3 libxrender1 libxkbcommon0 libsm6 libice6
            ;;
        dnf|yum)
            pkg_install xz mesa-libGL mesa-libEGL mesa-dri-drivers \
                libXi libXxf86vm libXfixes libXrender libxkbcommon libSM libICE
            ;;
        *)
            echo "Unsupported package manager for Blender runtime dependencies: ${PM:-none}" >&2
            exit 1
            ;;
    esac

    # Install Blender
    if [ "$BLENDER_VERSION" != "system" ] && [ "$(uname -m)" = "x86_64" ]; then
        BLENDER_MINOR="${BLENDER_VERSION%.*}"
        BLENDER_TAR="blender-${BLENDER_VERSION}-linux-x64.tar.xz"
        BLENDER_URL_BASE="https://download.blender.org/release/Blender${BLENDER_MINOR}"
        BLENDER_TMP="$(mktemp -d)"
        curl -fsSL --retry 3 "${BLENDER_URL_BASE}/${BLENDER_TAR}" -o "$BLENDER_TMP/$BLENDER_TAR"
        if command -v sha256sum >/dev/null 2>&1; then
            curl -fsSL --retry 3 "${BLENDER_URL_BASE}/blender-${BLENDER_VERSION}.sha256" -o "$BLENDER_TMP/blender.sha256"
            (
                cd "$BLENDER_TMP"
                awk -v f="$BLENDER_TAR" '($2 == f || $2 == "*" f) { print; found=1 } END { exit !found }' \
                    blender.sha256 > expected.sha256
                sha256sum -c expected.sha256
            )
        fi
        rm -rf /opt/blender
        mkdir -p /opt/blender
        tar -xJf "$BLENDER_TMP/$BLENDER_TAR" --strip-components=1 -C /opt/blender
        ln -sf /opt/blender/blender /usr/local/bin/blender
        rm -rf "$BLENDER_TMP"
        BLENDER_TMP=""
    else
        if [ "$BLENDER_VERSION" != "system" ]; then
            echo "Note: official Blender Linux tarballs are x86_64-only (detected $(uname -m)); falling back to distro blender package."
        fi
        pkg_install blender
    fi
    blender --version

    # Install headless Blender MCP server
    npm install -g --no-fund --no-audit "@el4cteo/rust-blender-mcp@${BLENDER_MCP_VERSION}"
    NPM_ROOT="$(npm root -g)"
    if [ -d /opt/node ]; then
        chown -R "$REMOTE_USER:$REMOTE_GROUP" /opt/node/lib/node_modules /opt/node/bin
        chmod -R a+rX /opt/node
    fi
    chmod -R a+rX "$NPM_ROOT/@el4cteo"
    for b in "$NPM_ROOT/@el4cteo"/rust-blender-mcp-linux-*/bin/rust-blender-mcp; do
        if [ -f "$b" ]; then
            chmod 0755 "$b"
        fi
    done
    install -m 0755 "$FEATURE_DIR/bin/blender-mcp" "$SHARE_DIR/bin/blender-mcp"
    ln -sf "$SHARE_DIR/bin/blender-mcp" /usr/local/bin/blender-mcp
    /usr/local/bin/blender-mcp --version
    if [ "$REMOTE_USER" != root ]; then
        as_user '/usr/local/bin/blender-mcp --version'
    fi
fi

if [ "$PM" = apt ]; then
    rm -rf /var/lib/apt/lists/*
fi

