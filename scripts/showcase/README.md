# Showcase screenshots

Sample data and the script behind the README and website screenshots. The writing is invented for the purpose; it is never anyone's real journal.

1. Serve an empty throwaway journal: `WORDS_HOME=$(mktemp -d) python3 server.py --port 7582`
2. Fill it: `python3 scripts/showcase/seed.py 7582`
3. Start headless Chrome with `--remote-debugging-port=9333`, then: `node scripts/showcase/shots.mjs http://127.0.0.1:7582/ <outdir> scripts/showcase/readme-shots.json`
4. Convert to WebP for `docs/` (write views at 1600 px wide, the others at 1200 px).
