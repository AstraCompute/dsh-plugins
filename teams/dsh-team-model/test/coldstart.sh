#!/bin/sh
# Cold-start regression loop for the Host half's HTTP route.
#
# Boots a throwaway Harness profile (shipped web template + this plugin, linked)
# in its own DSH_HOME, waits for the listener, and sends the exact request the
# settings page sends on load: `POST /dsh-team-model {"action":"read"}`.
#
# The point is the boot path, which `node --test` cannot reach: rows are started
# in tree order without waiting for async inits, so a plugin that reads
# `ctx.get("webServer")` once while apply() runs can see nothing, never register
# its route, and answer 405 from the static fallback until it is recomposed.
#
# Usage: test/coldstart.sh            (env: DSH=<launcher>; DSH_HOME is a fresh scratch
#                                     directory created and removed by the script itself)
# Exit: 0 when the route answers 200 with a JSON envelope, 1 otherwise.
set -u

PLUGIN_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
DSH=${DSH:-"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh"}
# The scratch home is ALWAYS a directory this run created. Never inherit the ambient
# DSH_HOME: inside a Harness shell it names the user's real ~/.dsh, and an earlier version
# of this script deleted ~/.dsh/team-model (the user's saved routing document) that way.
# The variable is exported on purpose: without that, `dsh` falls back to the real ~/.dsh.
SCRATCH_HOME=$(mktemp -d -t tm-coldstart-home)
export DSH_HOME="$SCRATCH_HOME"
PROFILE=${PROFILE:-teammodel}
LOG=$(mktemp -t tm-coldstart).log
JAR=$(mktemp -t tm-coldstart).jar
PID=

cleanup() {
	[ -n "$PID" ] && kill "$PID" 2>/dev/null
	[ -n "$PID" ] && wait "$PID" 2>/dev/null
	rm -f "$LOG" "$JAR"
	# Only ever remove the directory mktemp created for this run (never a path from outside).
	case "$SCRATCH_HOME" in
		*/tm-coldstart-home.*) rm -rf "$SCRATCH_HOME" ;;
	esac
}
trap cleanup EXIT INT TERM

if [ ! -x "$DSH" ]; then
	echo "coldstart: dsh launcher not found at $DSH (set DSH=...)" >&2
	exit 2
fi

"$DSH" --profile "$PROFILE" --from-default-profile web --dump-config >/dev/null 2>&1 || {
	echo "coldstart: could not create the throwaway profile" >&2
	exit 2
}
"$DSH" plugin --profile "$PROFILE" add "link:$PLUGIN_DIR" >/dev/null 2>&1 || {
	echo "coldstart: could not link the plugin into the throwaway profile" >&2
	exit 2
}

cd /tmp
"$DSH" --profile "$PROFILE" --no-open --port 0 >"$LOG" 2>&1 &
PID=$!

# Wait for the listener: the web app prints its URL (with the launch token)
# once the port is bound.
ENTRY=
attempts=0
while [ $attempts -lt 150 ]; do
	ENTRY=$(sed -n 's|.*\(http://127\.0\.0\.1:[0-9][0-9]*/?[^ ]*\).*|\1|p' "$LOG" | head -n 1)
	[ -n "$ENTRY" ] && break
	if ! kill -0 "$PID" 2>/dev/null; then break; fi
	attempts=$((attempts + 1))
	sleep 0.2
done
if [ -z "$ENTRY" ]; then
	echo "coldstart: the throwaway Harness did not announce a URL" >&2
	tail -n 40 "$LOG" >&2
	exit 1
fi
URL=$(printf '%s\n' "$ENTRY" | sed 's|^\(http://[^/]*\).*|\1|')

# Sign in the way the printed URL does: the launch token is exchanged for the
# session cookie every later request carries.
curl -s -o /dev/null -c "$JAR" "$ENTRY"

# The first probe runs as soon as the page could load. An unauthenticated POST
# is reported too: 405 means no route owns the path (the static fallback
# answered), 401 means the route is there and admission is asking for the cookie.
ANON=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$URL/dsh-team-model" -H 'content-type: application/json' -d '{"action":"read"}')
STATUS=$(curl -s -o "$LOG.body" -w '%{http_code}' -b "$JAR" -X POST "$URL/dsh-team-model" \
	-H 'content-type: application/json' -H "origin: $URL" -d '{"action":"read"}')

echo "coldstart: $URL  POST /dsh-team-model -> $STATUS (anonymous: $ANON)"
echo "  body: $(head -c 300 "$LOG.body")"
echo "  team-model log lines:"
sed -n 's/^/    /p' "$LOG" | grep -i 'team-model' | head -n 12

# The route the browser uses must answer as soon as the page can load.
if [ "$STATUS" = "200" ] && grep -q '"ok":true' "$LOG.body"; then
	echo "coldstart: PASS"
	exit 0
fi
echo "coldstart: FAIL"
exit 1
