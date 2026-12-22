# Screenshots for the README

Use the invented journal and fiction in `seed.py`. Start with an empty journal and a fresh Chrome profile. Check that ports 7582 and 9333 are free. Run the commands from the repository root in the same terminal. You'll need Node 24, Python 3.9 or later, Google Chrome and `cwebp`.

Install the dependencies with `npm ci` if needed. Build first, then start the temporary server and headless Chrome.

```sh
npm run build
work="$(mktemp -d)"
export WORDS_HOME="$work/journal"
shots="$work/shots"
mkdir "$shots"
python3 -B server.py --port 7582 >/dev/null &
server=$!
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --headless --user-data-dir="$work/chrome" --remote-debugging-port=9333 about:blank &
chrome=$!
```

Once Chrome prints “DevTools listening”, pipe the server's private launch link to each tool. Keep the same `WORDS_HOME` for both. The seeder sends the key in a request header. Chrome opens the full link.

```sh
python3 -B server.py --port 7582 --launch-url | python3 -B scripts/showcase/seed.py
python3 -B server.py --port 7582 --launch-url | node scripts/showcase/shots.mjs "$shots" scripts/showcase/readme-shots.json
```

The script imports 111 entries and two manuscripts. The capture tool saves four PNGs. Stop both processes when finished, even if a step failed. Convert the screenshots and check the WebPs in the temporary folder before copying them to `docs/`.

```sh
kill "$chrome" "$server"
unset WORDS_HOME
for view in write write-night book craft; do
    case "$view" in
      write*) width=1600 ;;
      *) width=1200 ;;
    esac
    cwebp -quiet -q 90 -resize "$width" 0 "$shots/$view.png" -o "$shots/$view.webp"
done
echo "$shots"
```
