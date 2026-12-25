// node compose.mjs <folder> [name ...]
// Frames what capture.mjs saved and writes docs/readme and docs/social-preview.png.
import fs from 'node:fs'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
import {pathToFileURL} from 'node:url'
import {open, sleep} from './browser.mjs'

const root = path.resolve(import.meta.dirname, '../..')
const [folder, ...only] = process.argv.slice(2)
const work = path.resolve(folder), docs = path.join(root, 'docs'), out = path.join(docs, 'readme')
fs.mkdirSync(out, {recursive: true})
const {send, run, until, go, size, shot} = await open()
const raw = name => pathToFileURL(path.join(work, name)).href
const repo = name => pathToFileURL(path.join(root, name)).href
const font = (family, name) => `@font-face{font-family:"${family}";font-weight:100 900;src:url(data:font/woff2;base64,${fs.readFileSync(path.join(root, 'public/fonts', name)).toString('base64')})}`
// The Mac window: a clear title bar over the page's own paper.
const style = font('Source Serif', 'source-serif-4-latin-wght-normal.woff2') + font('DM Sans', 'dm-sans-latin-wght-normal.woff2') + `
*{box-sizing:border-box;margin:0}
body{position:relative;overflow:hidden;font-family:"DM Sans";color:#252924;-webkit-font-smoothing:antialiased}
.win{position:absolute;overflow:hidden;border-radius:12px;background:#fffefa;box-shadow:0 0 0 1px rgb(37 41 36/.17),0 2px 5px rgb(28 42 32/.07),0 12px 26px -4px rgb(28 42 32/.2)}
.win.night{background:#1c211f;box-shadow:0 0 0 1px rgb(255 255 255/.17),0 12px 26px -4px rgb(0 0 0/.5)}
.win.cream{background:#f8eed9}
.bar{height:28px;padding:8px 12px;display:flex;gap:8px}
.bar i{width:12px;height:12px;border-radius:50%;background:#ff5f57;box-shadow:inset 0 0 0 .5px rgb(0 0 0/.14)}
.bar i:nth-child(2){background:#febc2e}.bar i:nth-child(3){background:#28c840}
.win img{display:block}`
const BAR = '<div class="bar"><i></i><i></i><i></i></div>'
const win = (image, width, paper, place, more = '') =>
  `<div class="win ${paper}" style="${place};width:${width}px${more}">${BAR}<img src="${raw(image)}" width="${width}"></div>`

async function draw(name, width, height, body, {scale = 2, extra = '', clear = true} = {}) {
  const page = path.join(work, name + '.html'), png = path.join(work, name + '.png')
  fs.writeFileSync(page, `<!doctype html><meta charset="utf-8"><style>${style}body{width:${width}px;height:${height}px}${extra}</style><body>${body}`)
  await size(width, height, scale)
  await send('Emulation.setDefaultBackgroundColorOverride', clear ? {color: {r: 0, g: 0, b: 0, a: 0}} : {})
  await go(pathToFileURL(page).href)
  await run(`Promise.all([document.fonts.ready,...[...document.images].map(i=>i.decode())]).then(()=>true)`)
  await shot(png)
  return png
}
function webp(png, name, quality = 88) {
  const file = path.join(out, name + '.webp')
  execFileSync('cwebp', ['-quiet', '-m', '6', '-q', String(quality), '-alpha_q', '90', '-sharp_yuv', png, '-o', file])
}

const hero = (paper, x = 0, y = 0) => win(`journal-${paper}.png`, 640, paper, `left:${x + 18}px;top:${y + 12}px`)
  + win(`novel-${paper}.png`, 640, paper, `left:${x + 202}px;top:${y + 318}px`)

const tall = image => fs.readFileSync(path.join(work, image + '.png')).readUInt32BE(20) / 2
// Part of a page. The small one is for phones.
async function panel(name, {width = 860, end = 10, scale = 2, quality = 88, bar = false} = {}) {
  const height = tall(name + '-day'), top = bar ? 28 : 8
  for (const paper of ['day', 'night']) {
    const png = await draw(`${name}-${paper}-framed`, width + 36, height + top + end + 38, `<div class="win ${paper}" style="left:18px;top:6px;width:${width}px;height:${height + top + end}px;padding-top:${bar ? 0 : 8}px">${bar ? BAR : ''}<img src="${raw(`${name}-${paper}.png`)}" width="${width}"></div>`, {scale})
    webp(png, paper === 'day' ? name : name + '-night', quality)
  }
}
const both = async (name, more) => {
  await panel(name, more)
  await panel(name + '-small', {width: 640, ...more, scale: 1.6, quality: 78})
}

const pictures = {
  async download() {
    const png = await draw('download', 252, 48, `<div class="b"><svg viewBox="0 0 24 24"><path d="M12 4v11m-4.6-4.4L12 15.2l4.6-4.6M5 19.6h14"/></svg>Download for Mac</div>`, {scale: 3, extra: `
      .b{height:48px;border-radius:11px;background:#236e50;color:#fff;font-weight:600;font-size:19px;letter-spacing:-.01em;display:flex;align-items:center;justify-content:center;gap:10px}
      svg{width:21px;fill:none;stroke:#fff;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}`})
    fs.copyFileSync(png, path.join(out, 'download.png'))
  },
  async hero() {
    for (const paper of ['day', 'night'])
      webp(await draw('hero-' + paper, 860, 846, hero(paper)), paper === 'day' ? 'hero' : 'hero-night')
  },
  async goal() {
    for (const paper of ['day', 'night']) {
      const frames = JSON.parse(fs.readFileSync(path.join(work, `goal-${paper}.json`), 'utf8')), args = ['-loop', '0', '-lossy', '-q', '76', '-m', '6']
      await draw('goal-frame', 800, 566, win(frames[0][0], 760, paper, 'left:20px;top:6px'))
      for (const [name, ms] of frames) {
        await run(`(async()=>{const i=document.querySelector('.win img');i.src=${JSON.stringify(raw(name))};await i.decode()})()`)
        await sleep(40)
        const framed = path.join(work, 'framed-' + name)
        await shot(framed)
        // The last frame stays longest, and its soft shadow needs the detail.
        if (name === frames.at(-1)[0]) args.push('-q', '97')
        args.push('-d', String(ms), framed)
      }
      const name = paper === 'day' ? 'goal' : 'goal-night'
      execFileSync('img2webp', [...args, '-o', path.join(out, name + '.webp')], {stdio: ['ignore', 'ignore', 'inherit']})
      webp(args.at(-1), name + '-still')
    }
  },
  async book() {
    for (const paper of ['day', 'night']) {
      // The rest of the 1440 pixels is empty paper.
      webp(await draw('book-' + paper, 1216, 932, `<div class="win ${paper}" style="left:18px;top:6px;width:1180px;height:888px">${BAR}<img src="${raw(`outline-${paper}.png`)}" width="1440"></div>`), paper === 'day' ? 'book' : 'book-night', 68)
      webp(await draw('book-small-' + paper, 736, 792, win(`outline-small-${paper}.png`, 700, paper, 'left:18px;top:6px'), {scale: 1.6}), paper === 'day' ? 'book-small' : 'book-small-night', 68)
    }
  },
  overview: () => both('overview', {end: 26, bar: true}),
  daily: () => both('daily', {end: 26}),
  growth: () => both('growth', {end: 26}),
  async craft() {
    await panel('craft', {end: 14, quality: 80})
    await panel('craft-small', {width: 770, end: 14, scale: 1.4, quality: 78})
  },
  cast: () => both('cast', {end: 18}),
  async badges() {
    await panel('badges', {quality: 66})
    await panel('badges-small', {width: 640, scale: 1.6, quality: 68})
  },
  async pages() {
    const pdf = path.join(work, 'book.pdf'), text = n => execFileSync('pdftotext', ['-f', String(n), '-l', String(n), pdf, '-']).toString()
    let left = 1
    while (!/^The Hill Road\s+The hill road/.test(text(left))) left++
    if (!/^Winter Pruning\s/.test(text(left + 1)) || +text(left).trim().split(/\s+/).at(-1) % 2) throw Error('The Hill Road and Winter Pruning no longer face each other')
    execFileSync('pdftoppm', ['-r', '220', '-png', '-f', String(left), '-l', String(left + 1), pdf, path.join(work, 'sheet')])
    const sheets = fs.readdirSync(work).filter(f => /^sheet-\d+\.png$/.test(f)).sort().slice(-2)
    console.log('PDF sheets', left, left + 1, text(left).trim().split(/\s+/).at(-1), text(left + 1).trim().split(/\s+/).at(-1))
    webp(await draw('pages', 800, 634, `<div class="spread">${sheets.map(s => `<img src="${raw(s)}" width="380">`).join('')}</div>`, {extra: `
      .spread{position:absolute;left:20px;top:6px;display:flex;background:#fffdf6;border-radius:3px;overflow:hidden;box-shadow:0 0 0 1px rgb(37 41 36/.15),0 2px 5px rgb(28 42 32/.08),0 14px 28px -4px rgb(28 42 32/.24)}
      .spread img{display:block;mix-blend-mode:multiply}
      .spread::after{content:"";position:absolute;inset:0;background:linear-gradient(90deg,transparent 42%,rgb(70 58 34/.05) 47%,rgb(70 58 34/.2) 49.9%,rgb(70 58 34/.24) 50%,rgb(70 58 34/.1) 50.4%,rgb(70 58 34/.03) 54%,transparent 58%)}`}), 'pages')
  },
  async paper() {
    const layer = (paper, clip) => win(`paper-${paper}.png`, 860, paper, 'left:18px;top:6px', `;clip-path:${clip};box-shadow:none`)
    webp(await draw('paper', 896, 522, `<div class="win" style="left:18px;top:6px;width:860px;height:480px;box-shadow:0 0 0 1px rgb(120 128 120/.4),0 12px 26px -4px rgb(28 42 32/.22)"></div>`
      + layer('day', 'none') + layer('cream', 'polygon(37% 0,100% 0,100% 100%,30% 100%)') + layer('night', 'polygon(74% 0,100% 0,100% 100%,67% 100%)')), 'paper')
  },
  async social() {
    const png = await draw('social', 1280, 640, `
      <div class="mark"><img src="${repo('docs/emblem.png')}" width="52">Wordhoard</div>
      <h1>Write every day,<br>in your journal<br>or your novel</h1><p>The goal starts at 750 words.<br>Free for Mac.</p>
      <div class="big">${hero('day')}</div>`, {scale: 1, clear: false, extra: `
      body{background:#fffefa}
      .mark{position:absolute;left:60px;top:64px;display:flex;align-items:center;gap:13px;font:700 40px/1 "Source Serif";letter-spacing:-.045em}
      h1{position:absolute;left:60px;top:176px;width:500px;font:650 60px/1.08 "Source Serif";letter-spacing:-.035em}
      p{position:absolute;left:60px;bottom:62px;font-weight:600;font-size:28px;line-height:1.4;color:#236e50}
      .big{position:absolute;left:512px;top:-196px}`})
    fs.copyFileSync(png, path.join(docs, 'social-preview.png'))
  },
}
for (const name of only.length ? only : Object.keys(pictures)) {
  await pictures[name]()
  console.log('made', name)
}
process.exit()
