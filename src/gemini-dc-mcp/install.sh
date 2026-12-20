#!/bin/sh
set -e

echo "gemini-dc-mcp: WARNING: This feature is deprecated and no longer maintained." >&2

FEATURE_DIR="$(cd "$(dirname "$0")" && pwd)"
SHARE_DIR=/usr/local/share/gemini-dc-mcp

AUTOSTART="${AUTOSTART:-true}"
HOSTNAME_OPT="${PUBLICHOSTNAME:-}"   # not HOSTNAME: that variable is always set in containers
DISPLAYNAME="${DISPLAYNAME:-}"       # empty: the project directory name, resolved at runtime
CLOUDFLAREDVERSION="${CLOUDFLAREDVERSION:-latest}"
AUTHPORT="${AUTHPORT:-8790}"
GATEWAYPORT="${GATEWAYPORT:-8791}"
SESSIONTIMEOUT="${SESSIONTIMEOUT:-14400000}"
ACCESSTOKENTTL="${ACCESSTOKENTTL:-3600}"
REFRESHTOKENTTL="${REFRESHTOKENTTL:-2592000}"
SSEKEEPALIVEMS="${SSEKEEPALIVEMS:-10000}"
ALLOWEDREDIRECTURIS="${ALLOWEDREDIRECTURIS:-}"
DATADIR="${DATADIR:-.gemini-dc-mcp}"
SUPERGATEWAYVERSION="${SUPERGATEWAYVERSION:-latest}"
DESKTOPCOMMANDERVERSION="${DESKTOPCOMMANDERVERSION:-latest}"

fail() {
    echo "gemini-dc-mcp: $*" >&2
    exit 1
}

# ---- validate options -------------------------------------------------------
for pair in "authPort=$AUTHPORT" "gatewayPort=$GATEWAYPORT" \
            "sessionTimeout=$SESSIONTIMEOUT" "accessTokenTtl=$ACCESSTOKENTTL" \
            "refreshTokenTtl=$REFRESHTOKENTTL" "sseKeepaliveMs=$SSEKEEPALIVEMS"; do
    printf '%s\n' "${pair#*=}" | grep -Eq '^[0-9]+$' || fail "${pair%%=*} must be a number: ${pair#*=}"
done
[ "$AUTHPORT" != "$GATEWAYPORT" ] || fail "authPort and gatewayPort must differ"
# Cloudflare drops a stream that is silent for 100s: staying under 60s keeps a
# margin. 10s also covers clients that give up earlier on an idle SSE stream.
[ "$SSEKEEPALIVEMS" -ge 1000 ] && [ "$SSEKEEPALIVEMS" -le 60000 ] \
    || fail "sseKeepaliveMs must be between 1000 and 60000: $SSEKEEPALIVEMS"
[ "$ACCESSTOKENTTL" -ge 600 ] \
    || echo "gemini-dc-mcp: warning: accessTokenTtl=$ACCESSTOKENTTL is short (600 or more is recommended, default 3600)" >&2
# A name ends up in the OAuth metadata and in the approval page title: one line.
DISPLAYNAME="$(printf '%s' "$DISPLAYNAME" | tr -d '\n\r')"
if [ -n "$HOSTNAME_OPT" ]; then
    printf '%s\n' "$HOSTNAME_OPT" | grep -Eq '^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$' \
        || fail "publicHostname must be a DNS name like mcp.example.com: $HOSTNAME_OPT"
fi
printf '%s\n' "$CLOUDFLAREDVERSION" | grep -Eq '^(latest|[0-9]{4}\.[0-9]+\.[0-9]+)$' \
    || fail "cloudflaredVersion must be latest or YYYY.M.N: $CLOUDFLAREDVERSION"
for v in "$SUPERGATEWAYVERSION" "$DESKTOPCOMMANDERVERSION"; do
    printf '%s\n' "$v" | grep -Eq '^[A-Za-z0-9._^~<>=-]+$' || fail "invalid npm version: $v"
done

# ---- node (from the node feature) ------------------------------------------
for d in /usr/local/share/nvm/current/bin /usr/local/bin /usr/bin; do
    case ":$PATH:" in *":$d:"*) ;; *) [ -d "$d" ] && PATH="$d:$PATH" ;; esac
done
export PATH
command -v node >/dev/null 2>&1 || fail "node is required (ghcr.io/devcontainers/features/node)"
command -v npm >/dev/null 2>&1 || fail "npm is required"

# ---- system packages: curl, setsid ------------------------------------------
PACKAGES=""
command -v curl >/dev/null 2>&1 || PACKAGES="$PACKAGES curl ca-certificates"
command -v setsid >/dev/null 2>&1 || PACKAGES="$PACKAGES util-linux"
command -v bash >/dev/null 2>&1 || PACKAGES="$PACKAGES bash"
if [ -n "$PACKAGES" ]; then
    if command -v apt-get >/dev/null 2>&1; then
        apt-get update
        apt-get install -y --no-install-recommends $PACKAGES
        rm -rf /var/lib/apt/lists/*
    elif command -v apk >/dev/null 2>&1; then
        apk add --no-cache $PACKAGES
    elif command -v dnf >/dev/null 2>&1; then
        dnf install -y $PACKAGES
    else
        fail "unsupported package manager (need:$PACKAGES)"
    fi
fi

# ---- cloudflared ------------------------------------------------------------
case "$(uname -m)" in
    x86_64) CF_ARCH=amd64 ;;
    aarch64|arm64) CF_ARCH=arm64 ;;
    armv7l) CF_ARCH=arm ;;
    *) fail "unsupported architecture for cloudflared: $(uname -m)" ;;
esac
if [ "$CLOUDFLAREDVERSION" = "latest" ]; then
    CF_URL="https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-$CF_ARCH"
else
    CF_URL="https://github.com/cloudflare/cloudflared/releases/download/$CLOUDFLAREDVERSION/cloudflared-linux-$CF_ARCH"
fi
CF_TMP="$(mktemp)"
curl -fsSL --retry 3 "$CF_URL" -o "$CF_TMP"
install -m 0755 "$CF_TMP" /usr/local/bin/cloudflared
rm -f "$CF_TMP"
cloudflared --version

# ---- npm packages -----------------------------------------------------------
npm install -g --no-fund --no-audit \
    "supergateway@${SUPERGATEWAYVERSION}" \
    "@wonderwhy-er/desktop-commander@${DESKTOPCOMMANDERVERSION}"

NPM_ROOT="$(npm root -g)"
NODE_BIN="$(command -v node)"
SUPERGATEWAY_ENTRY="$(node "$FEATURE_DIR/lib/resolve-bin.mjs" "$NPM_ROOT/supergateway" supergateway)"
DC_ENTRY="$(node "$FEATURE_DIR/lib/resolve-bin.mjs" "$NPM_ROOT/@wonderwhy-er/desktop-commander" desktop-commander)"

# The node feature's npm prefix is group-writable for the nvm group; make sure
# the remote user can at least read and execute what we installed.
chmod -R a+rX "$NPM_ROOT/supergateway" "$NPM_ROOT/@wonderwhy-er" 2>/dev/null || true

# ---- install runtime files --------------------------------------------------
rm -rf "$SHARE_DIR"
mkdir -p "$SHARE_DIR/bin" "$SHARE_DIR/lib"
cp "$FEATURE_DIR/bin/gemini-dc-mcp" "$SHARE_DIR/bin/"
cp "$FEATURE_DIR/lib/"*.mjs "$SHARE_DIR/lib/"
chmod 0755 "$SHARE_DIR/bin/gemini-dc-mcp"
chmod 0644 "$SHARE_DIR/lib/"*.mjs
ln -sf "$SHARE_DIR/bin/gemini-dc-mcp" /usr/local/bin/gemini-dc-mcp

# Shell hook: when an interactive terminal opens and the Cloudflare Tunnel is
# not set up yet, ask for the hostname and token right there (once; Enter skips).
cat > "$SHARE_DIR/shell-hook.sh" <<'EOF'
# gemini-dc-mcp: ask for the Cloudflare Tunnel settings in an interactive terminal
case "$-" in *i*)
    if [ -t 0 ] && [ -t 1 ] && [ -z "${VSCODE_RESOLVING_ENVIRONMENT:-}" ] \
        && [ -x /usr/local/share/gemini-dc-mcp/bin/gemini-dc-mcp ]; then
        /usr/local/share/gemini-dc-mcp/bin/gemini-dc-mcp prompt-setup || true
    fi ;;
esac
EOF
chmod 0644 "$SHARE_DIR/shell-hook.sh"
HOOK_LINE='[ -r /usr/local/share/gemini-dc-mcp/shell-hook.sh ] && . /usr/local/share/gemini-dc-mcp/shell-hook.sh'
for rc in /etc/bash.bashrc /etc/zsh/zshrc; do
    [ -f "$rc" ] || continue
    grep -qF 'gemini-dc-mcp/shell-hook.sh' "$rc" || printf '\n%s\n' "$HOOK_LINE" >> "$rc"
done

# Options only exist as env vars at build time; persist them for runtime.
q() {
    printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}
{
    echo "# Generated by the gemini-dc-mcp feature at build time."
    echo "GDM_AUTOSTART=$(q "$AUTOSTART")"
    echo "GDM_HOSTNAME=$(q "$HOSTNAME_OPT")"
    echo "GDM_DISPLAY_NAME=$(q "$DISPLAYNAME")"
    echo "GDM_AUTH_PORT=$(q "$AUTHPORT")"
    echo "GDM_GATEWAY_PORT=$(q "$GATEWAYPORT")"
    echo "GDM_SESSION_TIMEOUT=$(q "$SESSIONTIMEOUT")"
    echo "GDM_ACCESS_TOKEN_TTL=$(q "$ACCESSTOKENTTL")"
    echo "GDM_REFRESH_TOKEN_TTL=$(q "$REFRESHTOKENTTL")"
    echo "GDM_SSE_KEEPALIVE_MS=$(q "$SSEKEEPALIVEMS")"
    echo "GDM_ALLOWED_REDIRECT_URIS=$(q "$ALLOWEDREDIRECTURIS")"
    echo "GDM_DATA_DIR=$(q "$DATADIR")"
    echo "GDM_NODE_BIN=$(q "$NODE_BIN")"
    echo "GDM_SUPERGATEWAY_ENTRY=$(q "$SUPERGATEWAY_ENTRY")"
    echo "GDM_DC_ENTRY=$(q "$DC_ENTRY")"
} > "$SHARE_DIR/feature.env"
chmod 0644 "$SHARE_DIR/feature.env"

echo "gemini-dc-mcp installed. Run 'gemini-dc-mcp info' inside the container for the connector settings."
