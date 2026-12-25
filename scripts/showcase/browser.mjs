// A throwaway headless Chrome, driven over the DevTools protocol.
import fs from 'node:fs'
import path from 'node:path'
import {spawn} from 'node:child_process'
import {tmpdir} from 'node:os'

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

export async function open() {
  const profile = fs.mkdtempSync(path.join(tmpdir(), 'wordhoard-chrome-'))
  const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ['--headless', '--disable-gpu', '--mute-audio', '--hide-scrollbars', '--no-first-run', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'],
    {stdio: ['ignore', 'ignore', 'pipe']})
  process.on('exit', () => { chrome.kill(); fs.rmSync(profile, {recursive: true, force: true, maxRetries: 5}) })
  const address = await new Promise((resolve, reject) => {
    let said = ''
    chrome.on('error', reject)
    chrome.on('exit', () => reject(Error('Chrome stopped: ' + said)))
    chrome.stderr.on('data', data => { said += data; const found = said.match(/ws:\S+/); if (found) resolve(found[0]) })
  })
  const pages = await (await fetch(`http://127.0.0.1:${new URL(address).port}/json`)).json()
  const socket = new WebSocket(pages.find(p => p.type === 'page').webSocketDebuggerUrl)
  await new Promise(resolve => socket.onopen = resolve)
  let last = 0
  const waiting = new Map()
  socket.onmessage = message => {
    const {id, error, result} = JSON.parse(message.data), call = waiting.get(id)
    if (!call) return
    waiting.delete(id)
    if (error) call.reject(Error(call.method + ': ' + error.message))
    else call.resolve(result)
  }
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    waiting.set(++last, {method, resolve, reject})
    socket.send(JSON.stringify({id: last, method, params}))
  })
  const run = async expression => {
    const {result, exceptionDetails: failed} = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true})
    if (failed) throw Error((failed.exception?.description || failed.text) + '\nin ' + expression.slice(0, 200))
    return result.value
  }
  const until = async (expression, what = expression, limit = 15000) => {
    for (const end = Date.now() + limit; Date.now() < end; await sleep(60)) if (await run(expression)) return
    throw Error('Waited in vain for ' + what)
  }
  const go = async url => {
    await send('Page.navigate', {url})
    await sleep(150)
    await until(`document.readyState==='complete'`, url.split('#')[0])
  }
  const size = (width, height, deviceScaleFactor = 2) =>
    send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor, mobile: false})
  const shot = async (file, clip) => {
    const {data} = await send('Page.captureScreenshot', {format: 'png', ...clip && {clip: {...clip, scale: 1}, captureBeyondViewport: true}})
    fs.writeFileSync(file, Buffer.from(data, 'base64'))
  }
  await send('Page.enable')
  // Less motion, so nothing is caught halfway and no confetti flies.
  await send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'reduce'}, {name: 'prefers-color-scheme', value: 'light'}]})
  return {send, run, until, go, size, shot}
}
