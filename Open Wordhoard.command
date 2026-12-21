#!/bin/bash
set -eu
cd -P -- "$(dirname "$0")"
if [[ ! -f public/js/app.js || -n "$(find src -type f -newer public/js/app.js -print)" ]]; then
    if ! command -v node >/dev/null || ! command -v npm >/dev/null; then
        echo "Building Wordhoard requires Node.js 24 and npm. Install them and try again." >&2
        exit 1
    fi
    if [[ ! -x node_modules/.bin/tsc ]]; then
        echo "Wordhoard's build dependencies are missing. Run npm ci in this folder first." >&2
        exit 1
    fi
    if ! npm run build; then
        echo "Wordhoard could not build the writing desk. Check the errors above." >&2
        exit 1
    fi
fi
launch_url() {
    /usr/bin/python3 -B "$PWD/server.py" --launch-url
}
if ! url=$(launch_url); then
    # Show startup errors, including both paths if the journal folders conflict.
    log=$(mktemp -t wordhoard)
    trap 'rm -f "$log"' EXIT
    /usr/bin/nohup /usr/bin/python3 -B "$PWD/server.py" </dev/null >/dev/null 2>"$log" &
    pid=$!
    # A live child may still be waiting for the migration lock.
    deadline=
    until url=$(launch_url); do
        if [[ -z "$deadline" ]] && ! kill -0 "$pid" 2>/dev/null; then
            code=0
            wait "$pid" || code=$?
            deadline=$SECONDS
            # EX_TEMPFAIL means another server won the bind and may still be initializing.
            if ((code == 75)); then
                # Wordhoard rejects a keyless health check. A successful
                # response belongs to an unrelated or older server.
                if /usr/bin/curl --noproxy '*' -fs --max-time 1 http://127.0.0.1:7500/api/health >/dev/null; then
                    echo "Another server is using port 7500. Close it before starting Wordhoard." >&2
                    exit 1
                fi
                deadline=$((SECONDS+60))
            fi
        fi
        if [[ -n "$deadline" ]] && ((SECONDS >= deadline)); then
            if [[ -s "$log" ]]; then
                cat "$log" >&2
            else
                echo "Wordhoard could not start. Check port 7500 and run /usr/bin/python3 server.py in this folder for details." >&2
            fi
            exit 1
        fi
        sleep 0.1
    done
    # Keep any warnings from our own running server.
    if kill -0 "$pid" 2>/dev/null; then cat "$log" >&2; fi
fi
if [[ -n "$url" ]]; then
    # Keep the private URL out of command-line arguments visible in ps.
    /usr/bin/osascript -l JavaScript <<EOF
ObjC.import("AppKit")
const link = $.NSURL.URLWithString("$url")
if (!$.NSWorkspace.sharedWorkspace.openURL(link)) throw Error("Could not open Wordhoard in a browser.")
EOF
else
    echo "Wordhoard could not start. Check port 7500 and run /usr/bin/python3 server.py in this folder for details."
    exit 1
fi
