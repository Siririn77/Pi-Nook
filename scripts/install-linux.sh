#!/bin/sh
set -eu
ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
BIN_DIR="$HOME/.local/bin"
APP_DIR="$HOME/.local/share/applications"
ICON_ROOT="$HOME/.local/share/icons/hicolor"

mkdir -p "$BIN_DIR" "$APP_DIR" "$ICON_ROOT/512x512/apps"

cat > "$BIN_DIR/pi-nook" <<EOF
#!/bin/sh
# Chromium sandbox is enabled by default; opt in explicitly with PI_NOOK_NO_SANDBOX=1.
if [ "\${PI_NOOK_NO_SANDBOX:-}" = "1" ]; then
  exec "$ROOT/node_modules/.bin/electron" "$ROOT" --no-sandbox "\$@"
fi
exec "$ROOT/node_modules/.bin/electron" "$ROOT" "\$@"
EOF
chmod +x "$BIN_DIR/pi-nook"

if [ -f "$ROOT/build/icon.png" ]; then
  cp "$ROOT/build/icon.png" "$ICON_ROOT/512x512/apps/pi-nook.png"
fi

cat > "$APP_DIR/pi-nook.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Pi Nook
Comment=Nocturne standalone desktop harness built on Pi
Exec="$BIN_DIR/pi-nook" %U
Icon=pi-nook
Terminal=false
Categories=Development;Utility;
StartupNotify=true
StartupWMClass=pi-nook
Keywords=pi;ai;agent;editor;chat;
EOF

chmod +x "$APP_DIR/pi-nook.desktop"
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -f "$ICON_ROOT" >/dev/null 2>&1 || true
fi

echo "Installed Pi Nook launcher: $BIN_DIR/pi-nook"
echo "Installed desktop entry: $APP_DIR/pi-nook.desktop"
