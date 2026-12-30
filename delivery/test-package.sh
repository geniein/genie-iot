set -eu
umask 077
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
export FLOW_SIGN_KEY="$d/sign.pem" FLOW_SIGN_PUBLIC="$d/public.pem"
openssl genrsa -out "$FLOW_SIGN_KEY" 3072 2>/dev/null
openssl rsa -in "$FLOW_SIGN_KEY" -pubout -out "$FLOW_SIGN_PUBLIC"
sh delivery/package.sh "$d/out"
tar -xzf "$d"/out/*.tar.gz -C "$d"
FLOW_KIT_INDUSTRIAL=1 node "$d/kit/platform-kit.mjs" install "$d/site" 127.0.0.1
node "$d/kit/platform-kit.mjs" check "$d/site"
for file in "$d"/out/*.tar.gz; do
 echo tamper >> "$file"
 if node delivery/signature.mjs verify "$file" "$FLOW_SIGN_PUBLIC" 2>"$d/error"; then exit 1; fi
 grep -q 'Invalid archive signature' "$d/error" && echo "Tampered archive rejected"
done
