// Pipe server.py --launch-url into node shots.mjs <outdir> <plan.json>.
import fs from 'node:fs'
const url = fs.readFileSync(0, 'utf8').trim()
if (!/^http:\/\/127\.0\.0\.1:\d+\/#key=[0-9a-f]{64}$/.test(url)) throw Error("Pipe the temporary server's --launch-url into shots.mjs.")
const [out, planFile] = process.argv.slice(2)
const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'))
const target = (await (await fetch('http://127.0.0.1:9333/json/list')).json()).find(t => t.type === 'page')
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise(r => ws.onopen = r)
let id = 0; const waiting = new Map()
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id) } }
const send = (method, params = {}) => new Promise((resolve, reject) => { const n = ++id; waiting.set(n, m => m.error ? reject(new Error(method + ': ' + m.error.message)) : resolve(m.result)); ws.send(JSON.stringify({id: n, method, params})) })
const sleep = ms => new Promise(r => setTimeout(r, ms))
const run = async expr => { const r = await send('Runtime.evaluate', {expression: expr, awaitPromise: true, returnByValue: true}); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || expr); return r.result.value }
await send('Page.enable'); await send('Runtime.enable')
for (const shot of plan) {
  await send('Emulation.setDeviceMetricsOverride', {width: shot.width || 1440, height: shot.height || 960, deviceScaleFactor: shot.scale || 2, mobile: !!shot.mobile})
  await send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'reduce'}, {name: 'prefers-color-scheme', value: shot.dark ? 'dark' : 'light'}]})
  if (shot.fresh !== false) { await send('Page.navigate', {url}); await sleep(2500) }
  for (const step of shot.steps || []) { await run(step); await sleep(shot.wait || 1200) }
  const {data} = await send('Page.captureScreenshot', {format: 'png', captureBeyondViewport: false})
  fs.writeFileSync(`${out}/${shot.name}.png`, Buffer.from(data, 'base64'))
  console.log('saved', shot.name)
}
ws.close()
