// node compose.mjs <folder with iphone, ipad and mac captures> <folder for the store> [name ...]
// Puts a few words above what ios/pictures.sh and mac.py took, in Apple's sizes, as JPEG.
// ONLY=mac makes just that set.
import fs from 'node:fs'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
import {pathToFileURL} from 'node:url'
import {open} from '../showcase/browser.mjs'

const root = path.resolve(import.meta.dirname, '../..')
const [from, to, ...only] = process.argv.slice(2)
if (!to) { console.error('node compose.mjs <captures> <folder for the store> [name ...]'); process.exit(2) }
// The order in the store. The first three show in search results. The captures are named by
// device, and the later one lies in front.
const pictures = {
  iphone: [
    ['goal', 'One daily word goal for<br>your journal and novel', ['iphone/journal', 'iphone/novel']],
    ['outline', 'Jump to any chapter<br>of your novel', ['iphone/outline']],
    ['badges', 'Earn badges<br>as you write', ['iphone/badges', 'iphone/badges-book']],
    ['night', 'Dark mode for<br>writing at night', ['iphone/night']],
    ['calendar', 'See every day<br>you met your goal', ['iphone/calendar']],
    ['draft', 'Go back to<br>an earlier draft', ['iphone/draft']],
    ['cast', 'See how often each<br>character is named', ['iphone/cast']],
    ['sync', 'iCloud sync for<br>iPhone, iPad and Mac', ['mac/novel', 'ipad/novel', 'iphone/novel']],
  ],
  ipad: [
    ['goal', 'One daily word goal for your journal and novel', ['ipad/journal', 'ipad/novel']],
    ['outline', 'Keep your outline beside the page', ['ipad/outline']],
    ['badges', 'Earn badges as you write', ['ipad/badges']],
    ['night', 'Dark mode for writing at night', ['ipad/night']],
    ['draft', 'Go back to an earlier draft', ['ipad/draft']],
    ['cast', 'See how often each character is named', ['ipad/cast']],
    ['sync', 'iCloud sync for iPhone, iPad and Mac', ['mac/novel', 'ipad/novel', 'iphone/novel']],
  ],
  mac: [
    ['goal', 'One daily word goal for your journal and novel', ['mac/journal', 'mac/novel']],
    ['outline', 'Keep your outline beside the page', ['mac/outline']],
    ['badges', 'Earn badges as you write', ['mac/badges']],
    ['night', 'Dark mode for writing at night', ['mac/night']],
    ['draft', 'Go back to an earlier draft', ['mac/draft']],
    ['cast', 'See how often each character is named', ['mac/cast']],
    ['paperback', 'Save a PDF at paperback size', ['mac/paperback']],
    ['chapters', 'Compare the chapters of your novel', ['mac/craft']],
    ['sync', 'iCloud sync for iPhone, iPad and Mac', ['mac/novel', 'ipad/novel', 'iphone/novel']],
  ],
}
// Drawn on a page of this many points. One device alone runs off the bottom edge, so that it can be larger.
// A Mac's window is shown whole instead, as wide as in the app if it can be.
// The medium iPhone gets the same page a little smaller. Apple's list of required sizes names it,
// though it also says that it scales the large one.
const canvas = {
  iphone: {width: 440, height: 957, top: 158, text: 33, screen: 384, corner: 47},
  ipad: {width: 1376, height: 1032, top: 122, text: 44, screen: 1252, corner: 20},
  mac: {width: 1440, height: 900, top: 112, text: 44, screen: 1200, corner: 14},
}
const sizes = [['iphone', 'iphone', 440, 956, 3], ['iphone-medium', 'iphone', 402, 874, 3], ['ipad', 'ipad', 1376, 1032, 2], ['mac', 'mac', 1440, 900, 2]]
// Where the captures go, if it's more than one or if one isn't as large as usual: left, top and width of each.
const places = {
  'iphone goal': [[14, 158, 272], [154, 342, 272]],
  'iphone badges': [[10, 158, 286], [146, 322, 286]],
  'iphone night': [[40, 158, 360]],
  'iphone draft': [[24, 158, 392]],
  'iphone sync': [[10, 158, 420], [48, 352, 382], [18, 467, 220]],
  'ipad goal': [[56, 122, 880], [440, 318, 880]],
  'ipad cast': [[62, 130, 1252]],
  'ipad sync': [[56, 122, 1000], [150, 440, 924], [1010, 290, 310]],
  'mac goal': [[50, 112, 940], [450, 262, 940]],
  'mac sync': [[40, 112, 980], [244, 392, 914], [1090, 232, 300]],
}
// What the caption is about, cut from the capture and enlarged: the part of the screen in points,
// then where it goes and how much larger. The count at the bottom of a page, the calendar or the table of names.
const cuts = {
  'iphone goal': [[[12, 873, 108, 34], [14, 682, 1.28]], [[12, 873, 149, 34], [150, 872, 1.45]]],
  'iphone calendar': [[[8, 508, 424, 230], [18, 598, 0.955]]],
  'iphone cast': [[[10, 246, 420, 299], [10, 366, 1]]],
  'ipad cast': [[[240, 158, 896, 303], [195, 261, 1.1]]],
  'ipad goal': [[[238, 958, 114, 32], [186, 704, 2.2]], [[238, 958, 160, 32], [570, 914, 2.2]]],
}
// The Mac app draws its count larger itself (mac.py), so here it is only where that goes.
const drawn = {
  'mac goal': [['mac/journal-count', 94, 640], ['mac/novel-count', 494, 792]],
}
// iPadOS draws a handle in the corner of a window, so the last 31 points stay out.
// Beside the others in the iPhone's and iPad's set, the Mac window ends above its count, which would only show half.
const points = {iphone: [440, 956], ipad: [1376, 1001], mac: [1400, 768]}
const font = fs.readFileSync(path.join(root, 'public/fonts/source-serif-4-latin-wght-normal.woff2')).toString('base64')
const style = ({width, height, top, text}) => `@font-face{font-family:Caption;font-weight:100 900;src:url(data:font/woff2;base64,${font})}
*{box-sizing:border-box;margin:0}body{overflow:hidden}
main{position:relative;width:${width}px;height:${height}px;overflow:hidden;background:#dfe9dc;color:#252924;-webkit-font-smoothing:antialiased}
main.night{background:#111412;color:#f3f1e8}
h1{position:absolute;inset:0 0 auto;height:${top}px;display:flex;align-items:center;justify-content:center;text-align:center;padding:${Math.round(top * .13)}px 20px 0;font:600 ${text}px/1.16 Caption;letter-spacing:-.012em}
.screen{position:absolute;overflow:hidden}.screen img{display:block;width:100%}
.screen{box-shadow:0 0 0 1px rgb(37 41 36/.16),0 14px 34px -8px rgb(28 42 32/.32)}
.night .screen{box-shadow:0 0 0 1px rgb(255 255 255/.16),0 14px 34px -8px #000}
.drawn{background:#fffefa;padding:14px 26px}.drawn img{display:block;zoom:.5}
.cut{position:absolute;border-radius:16px;background-repeat:no-repeat;box-shadow:0 0 0 1.5px #246b4f,0 12px 28px -6px rgb(28 42 32/.45)}`

const {run, go, until, size, shot} = await open()
const work = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'wordhoard-store-'))
process.on('exit', () => fs.rmSync(work, {recursive: true, force: true}))
let made = 0
for (const [folder, device, width, height, scale] of sizes) {
  if (process.env.ONLY && process.env.ONLY !== device) continue
  const page = canvas[device]
  fs.mkdirSync(path.join(to, folder), {recursive: true})
  for (const [i, [name, words, captures]] of pictures[device].entries()) {
    if (only.length && !only.includes(name)) continue
    const files = captures.map(capture => path.resolve(from, capture + '.png'))
    const larger = (drawn[`${device} ${name}`] ?? []).map(([capture, ...place]) => [path.resolve(from, capture + '.png'), ...place])
    const missing = [...files, ...larger.map(([file]) => file)].filter(file => !fs.existsSync(file))
    if (missing.length) { console.error('missing', missing.join(', ')); process.exitCode = 1; continue }
    const kinds = captures.map(capture => capture.split('/')[0]), url = file => pathToFileURL(file).href
    const spots = places[`${device} ${name}`] ?? [[(page.width - page.screen) / 2, page.top, page.screen]]
    const images = files.map((file, n) => {
      const [left, top, wide] = spots[n], corner = canvas[kinds[n]].corner * wide / canvas[kinds[n]].screen
      const [across, down] = points[kinds[n]], high = device === 'mac' && kinds[n] === 'mac' ? '' : `height:${wide * down / across}px;`
      return `<div class="screen" style="left:${left}px;top:${top}px;width:${wide}px;${high}border-radius:${corner}px"><img src="${url(file)}"></div>`
    })
    const cut = (cuts[`${device} ${name}`] ?? []).map(([[x, y, w, h], [left, top, by]], n) =>
      `<div class="cut" style="left:${left}px;top:${top}px;width:${w * by}px;height:${h * by}px;background-image:url('${url(files[n])}');background-size:${points[kinds[n]][0] * by}px auto;background-position:${-x * by}px ${-y * by}px"></div>`)
    cut.push(...larger.map(([file, left, top]) => `<div class="cut drawn" style="left:${left}px;top:${top}px"><img src="${url(file)}"></div>`))
    // Names of its own for each picture. On a busy Mac the browser can still be showing the one before.
    const html = path.join(work, `page-${made++}.html`), png = path.join(work, 'page.png')
    // An iPad held sideways is saved upright with a note to turn it. An image follows that by itself, a background too.
    fs.writeFileSync(html, `<!doctype html><meta charset="utf-8"><style>${style(page)}</style><main class="${name === 'night' ? 'night' : ''}" style="zoom:${width / page.width}"><h1><span>${words}</span></h1>${images.join('')}${cut.join('')}</main>`)
    await size(width, height, scale)
    await go(pathToFileURL(html).href)
    await until(`document.readyState==='complete'&&location.pathname.endsWith(${JSON.stringify('/' + path.basename(html))})&&document.images.length===${files.length + larger.length}`, html, 60000)
    await run('Promise.all([document.fonts.ready,...[...document.images].map(i=>i.decode())]).then(()=>true)')
    if (!await run(`[...document.querySelectorAll('.screen img')].every((i,n)=>${JSON.stringify(kinds)}[n]==='iphone'?i.naturalWidth<i.naturalHeight:i.naturalWidth>i.naturalHeight)`)) { console.error('lies on its side', files.join(', ')); process.exitCode = 1; continue }
    await shot(png)
    const file = path.join(to, folder, `${i + 1}-${name}.jpg`)
    execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '92', png, '--out', file], {stdio: 'ignore'})
    const said = execFileSync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', '-g', 'hasAlpha', file], {encoding: 'utf8'}).match(/: (\S+)/g).map(x => x.slice(2)).join(' ')
    if (said !== `${width * scale} ${height * scale} no`) { console.error('wrong size', file, said); process.exitCode = 1 }
    console.log(file, said)
  }
}
process.exit()
