#!/bin/sh
# Regenerates every icon in assets/icons from design/icon.svg. Needs macOS (Swift + AppKit).
# Usage, from the repository root: sh design/make-icons.sh
set -eu
cd "$(dirname "$0")/.."
out=assets/icons
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# variant <corner radius> <artwork scale> <output svg>
variant() {
  python3 - "$1" "$2" "$3" <<'PY'
import sys
corner, scale, out = sys.argv[1], sys.argv[2], sys.argv[3]
s = open('design/icon.svg').read()
defs = s[s.index('<defs>'):s.index('</defs>') + 7]
rings_start = s.index('  <g fill="none"')
rings = s[rings_start:s.index('</g>', rings_start) + 4]
art = s[s.index('  <g fill="#fff">'):s.index('</svg>')].rstrip()
clip = f' rx="{corner}"' if corner != '0' else ''
open(out, 'w').write(f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <title>eBird Explorer</title>
  {defs}
  <clipPath id="shape"><rect width="100" height="100"{clip}/></clipPath>
  <g clip-path="url(#shape)">
    <rect width="100" height="100" fill="url(#bg)"/>
  {rings}
  </g>
  <g transform="translate(50 50) scale({scale}) translate(-50 -50)">
{art}
  </g>
</svg>
''')
PY
}

variant 22 0.95 "$out/favicon.svg"     # rounded: tab icon, Android/desktop install icons
variant 0 0.9 "$tmp/full.svg"          # full-bleed square: iOS rounds the corners itself
variant 0 0.76 "$tmp/maskable.svg"     # artwork inside the safe zone for maskable icons

render() { swift design/render-svg.swift "$1" "$2" "$3"; }
render "$out/favicon.svg" "$out/favicon-32.png" 32
render "$out/favicon.svg" "$out/icon-192.png" 192
render "$out/favicon.svg" "$out/icon-512.png" 512
render "$tmp/full.svg" "$out/apple-touch-icon.png" 180
render "$tmp/maskable.svg" "$out/icon-maskable-512.png" 512
echo "Icons written to $out"
