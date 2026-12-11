#!/bin/zsh
# One-time setup: create a self-signed code-signing certificate in your login keychain, so
# install-app.sh can sign every build with the same identity.
#
# Why: an ad-hoc signed app is identified by a hash of that exact build, so macOS forgets its
# Screen Recording permission (needed by auto-locate) on every rebuild. Signed with one stable
# certificate, the app keeps the same identity and the permission sticks.
#
# The certificate only signs this app on this Mac. It isn't trusted system-wide (nothing here
# changes trust settings), and the private key never leaves the keychain once imported.
set -e

NAME="Dune Overlay Local Signing"
KEYCHAIN="$HOME/Library/Keychains/login.keychain-db"

if security find-certificate -c "$NAME" "$KEYCHAIN" >/dev/null 2>&1; then
  echo "\"$NAME\" is already in your login keychain."
  exit 0
fi

# Use macOS's own LibreSSL: its .p12 files import cleanly into the keychain.
OPENSSL=/usr/bin/openssl
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

cat > "$TMP/cert.cnf" <<EOF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = $NAME
[ext]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
EOF

"$OPENSSL" req -x509 -newkey rsa:2048 -nodes -days 3650 \
  -keyout "$TMP/key.pem" -out "$TMP/cert.pem" -config "$TMP/cert.cnf" 2>/dev/null

# The .p12 only exists for a moment in a private temp folder; its password is random and thrown away.
PASS=$(LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c 24)
"$OPENSSL" pkcs12 -export -inkey "$TMP/key.pem" -in "$TMP/cert.pem" -name "$NAME" \
  -out "$TMP/id.p12" -passout "pass:$PASS"

# -T lets codesign use the key without asking each time.
security import "$TMP/id.p12" -k "$KEYCHAIN" -P "$PASS" -T /usr/bin/codesign >/dev/null

echo "Created \"$NAME\" in your login keychain."
