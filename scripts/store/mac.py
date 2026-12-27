"""Photographs the store's Mac app for the App Store, with an invented journal.

    desktop/build-store.sh --old-journal "<a folder that doesn't exist>" --sign <Apple Development identity> --trial --version 1.1
    python3 scripts/store/mac.py <Wordhoard Sandbox Test.app> <folder> [name ...]

Nothing shows on screen. The app has no Dock icon and its window is invisible.
It draws its own page into a picture (desktop/Store/Trial.swift), so no screen
recording is involved, and what is above the page, the title bar, isn't there.

The writing comes from scripts/showcase/seed.py. It goes into the test app's own
container, which is emptied first. The app looks for an older journal only in the
folder it was built with, so don't make that one. DAY=2026-12-27 takes the
pictures for that day, as long as it is daytime somewhere in the world.
Needs Pillow.
"""
import base64
import datetime
import http.server
import io
import json
import os
from pathlib import Path
import plistlib
import subprocess
import sys
import threading
import time

from PIL import Image, ImageChops

root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(root / 'tests'))
from sandbox_trial import READY, Sandboxed  # noqa: E402

# The outline only stands beside the page in a window this wide, and some things need this height.
SMALL, WINDOW, LARGER = (940, 600), (1200, 750), (1424, 890)
# How far to scroll, or how much lower to make the window, so that no line of text is cut in two
# by the bar at the top, the one at the bottom or the edge of the window.
SETTLE = """const bar = e => { while (e && !/sticky|fixed/.test(getComputedStyle(e).position)) e = e.parentElement
      return e?.checkVisibility({opacityProperty: true}) && e.getBoundingClientRect() }
    const focus = document.body.classList.contains('focusing')
    const top = !focus && bar(document.querySelector('[data-action=outline]')) || {bottom: 0}
    const foot = bar(document.querySelector('#wordcount')) || {top: innerHeight}
    const lines = [], texts = document.createTreeWalker(document.querySelector('main'), NodeFilter.SHOW_TEXT)
    while (texts.nextNode()) {
      if (!texts.currentNode.data.trim() || texts.currentNode.parentElement.closest('.outline, nav, header, footer, .project-top, option')) continue
      const range = document.createRange()
      range.selectNodeContents(texts.currentNode)
      lines.push(...[...range.getClientRects()].filter(r => r.height && r.bottom > -150 && r.top < innerHeight + 150))
    }
    const scrolled = d => lines.every(r => (r.bottom - d <= top.bottom || r.top - d >= top.bottom + %d) && (r.bottom - d <= foot.top - 8 || r.top - d >= foot.top - 2))
    const lower = d => lines.every(r => r.bottom <= foot.top - d - 6 || r.top >= foot.top - d - 2)
    if (%s) { for (let d = 0; d < 150; d++) for (const by of [d, -d]) if (scrolled(by)) return by }
    else for (let d = 0; d < 60; d++) if (lower(d)) return d
    return null"""


def zone():
    """Where it is nearest to noon now, so that this morning is over and today isn't tomorrow."""
    now, found = datetime.datetime.now(datetime.timezone.utc), []
    for hours in range(-12, 15):
        there = now + datetime.timedelta(hours=hours)
        if os.environ.get('DAY') in (None, there.date().isoformat()):
            found.append((abs(there.hour + there.minute / 60 - 12.5), hours))
    off, hours = min(found, default=(24, 0))
    if off > 2.5 and not 10 <= (now + datetime.timedelta(hours=hours)).hour < 22:
        sys.exit('It isn’t daytime on that day anywhere now. Leave DAY out, or change it.')
    # These names count the other way round.
    return f'Etc/GMT{-hours:+d}'


def sample(where):
    """What seed.py would send to a journal."""
    sent = []

    class Listener(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            sent.append(self.rfile.read(int(self.headers['Content-Length'])))
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'{}')

        def log_message(self, *_):
            pass

    server = http.server.HTTPServer(('127.0.0.1', 0), Listener)
    threading.Thread(target=server.handle_request, daemon=True).start()
    subprocess.run([sys.executable, '-B', root / 'scripts/showcase/seed.py'], text=True, check=True, stdout=subprocess.DEVNULL,
                   input=f'http://127.0.0.1:{server.server_port}/#key={"0" * 64}', env={**os.environ, 'TZ': where, 'DONE': '1'})
    server.server_close()
    return sent[0].decode()


class Mac:
    def __init__(self, app, folder, where):
        info = plistlib.loads((app / 'Contents/Info.plist').read_bytes())
        assert not Path(info['WordhoardOldJournal']).exists(), 'There is a journal in the folder this app was built with.'
        self.app, self.folder = app, folder
        # WebKit draws the page in a program of its own, which gets what starts with __XPC_.
        self.options = ['--env', 'TZ=' + where, '--env', '__XPC_TZ=' + where]
        self.languages = ['--args', '-AppleLocale', 'en_US', '-AppleLanguages', '(en-US)']
        self.empty()
        self.start()

    def launch(self):
        self.run = Sandboxed(self.app, options=self.options + self.languages)
        return self.run.next('started|ask|failed')

    def empty(self):
        self.launch()
        os.write(self.run.input, b'{"do": "reset"}\n')
        self.run.gone()

    def start(self):
        first = self.launch()
        assert first['event'] == 'started' and '/Library/Containers/' in first['facts']['home'], first
        self.run.wait(READY)
        # Its window looks as if it were in front, and the app isn't.
        assert self.run.do('look-active') == {'active': False}

    def js(self, code):
        return self.run.js(code)

    def wait(self, code, timeout=60):
        return self.run.wait(code, timeout)

    def reload(self):
        self.js('window.before = true; setTimeout(() => location.reload())')
        time.sleep(.5)
        self.wait('!window.before && ' + READY)
        time.sleep(1)

    def fill(self, body):
        reply = self.js('''const reply = await fetch('/api/import', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: %s})
            return [reply.status, (await reply.text()).slice(0, 300)]''' % json.dumps(body))
        assert reply[0] == 200, reply
        print('imported', reply[1])
        # The badges of all those days, in one card over the page.
        self.reload()
        try:
            self.wait("!!document.querySelector('.earned-card')", 20)
            self.click('.earned-close')
            self.wait("!document.querySelector('.earned-card')", 20)
        except TimeoutError:
            pass

    def paper(self, name):
        self.js(f"localStorage.setItem('ink:theme', JSON.stringify('{name}'))")
        self.reload()

    def size(self, width, height):
        got = self.run.do('size', width=width, height=height)
        assert got == {'width': width, 'height': height}, got
        time.sleep(.6)

    def click(self, selector, containing=''):
        found = f'[...document.querySelectorAll({json.dumps(selector)})].find(e => e.textContent.includes({json.dumps(containing)}))'
        self.wait('!!' + found, 30)
        self.js(found + '.click()')
        time.sleep(.6)

    def book(self, title):
        self.click('[data-go=library]')
        self.wait("!!document.querySelector('.book-row')")
        self.js(f"[...document.querySelectorAll('.book-row')].find(r => r.textContent.includes({json.dumps(title)})).querySelector('[data-action=open]').click()")
        self.wait("!!document.querySelector('.book #editor')")
        time.sleep(1)

    def chapter(self, name):
        """The novel, with this chapter as the one being written."""
        self.book('The Glass Orchard')
        self.js(f"const b = {heading(name)}; if (!b.closest('.writing')) b.click()")
        self.wait(f"document.querySelector('.writing h2 button')?.textContent === {json.dumps(name)}")
        time.sleep(1)

    def scroll(self, element, top):
        """Puts an element this far below the top of the page."""
        for _ in range(3):
            self.js(f"document.activeElement?.blur(); scrollBy(0, Math.round({element}.getBoundingClientRect().top) - {top})")
            time.sleep(.4)

    def settle(self, top=6):
        by = self.js(SETTLE % (top, 'true'))
        assert by is not None, 'No place to stop without cutting a line'
        self.js(f'scrollBy(0, {by})')
        time.sleep(.4)

    def fit(self):
        """Makes the window a little lower instead, for a page that has to start where it does."""
        by = self.js(SETTLE % (0, 'false'))
        assert by is not None, 'No height without cutting a line'
        width, height = self.js('return [innerWidth, innerHeight]')
        self.size(width, height - by)

    def photo(self, name, below=0):
        """With `below`, the page as a window that many points higher would show it, from two places on the page."""
        self.js('document.activeElement?.blur()')
        # The app blurs the page behind a dialog, and WebKit's picture of the page leaves that out. So the page itself
        # is blurred as much as style.css asks for. The dialog lies above it and stays sharp. The outline is a dialog too,
        # but not a modal one, and nothing is blurred beside it.
        self.js("""const dialog = document.querySelector('dialog:modal')
            if (dialog) document.documentElement.style.filter = getComputedStyle(dialog, '::backdrop').backdropFilter""")
        self.js("await document.fonts.ready; await Promise.all([...document.images].map(i => i.decode().catch(() => 0)))")
        time.sleep(.8)
        file, reply = self.folder / f'{name}.png', self.run.do('photo')
        assert 'png' in reply, reply
        file.write_bytes(base64.b64decode(reply['png']))
        if below:
            before = self.js('return scrollY')
            self.js(f'scrollBy(0, {below})')
            time.sleep(.8)
            assert self.js('return scrollY') - before == below, 'The page ends too early'
            upper, lower = Image.open(file).convert('RGB'), Image.open(io.BytesIO(base64.b64decode(self.run.do('photo')['png']))).convert('RGB')
            wide, high, more = *upper.size, below * 2
            # What both show has to be the same, or something on the page doesn't move with it.
            assert not ImageChops.difference(upper.crop((0, more, wide, high)), lower.crop((0, 0, wide, high - more))).point(lambda v: v > 8 and 255).getbbox(), 'The two don’t fit together'
            both = Image.new('RGB', (wide, high + more))
            both.paste(upper, (0, 0))
            both.paste(lower.crop((0, high - more, wide, high)), (0, high))
            both.save(file)
        print('photographed', name)

    def count(self, name):
        """The count at the bottom of the page by itself, drawn larger so that it stays sharp."""
        box = self.js('''const e = document.querySelector('#wordcount')
            e.style.zoom = 2
            await new Promise(done => setTimeout(done, 500))
            const text = document.createRange()
            text.selectNodeContents(e)
            const parts = [...text.getClientRects()].filter(r => r.width && r.height)
            const left = Math.min(...parts.map(r => r.left)), right = Math.max(...parts.map(r => r.right))
            const top = Math.min(...parts.map(r => r.top)), bottom = Math.max(...parts.map(r => r.bottom))
            if (left < 0 || top < 0 || right > innerWidth || bottom > innerHeight) return null
            return [left, top, right - left, bottom - top].map(n => Math.round(n * devicePixelRatio))''')
        assert box, 'The larger count doesn’t fit'
        self.photo(name)
        file = self.folder / f'{name}.png'
        subprocess.run(['sips', '-c', str(box[3]), str(box[2]), '--cropOffset', str(box[1]), str(box[0]), file], check=True, stdout=subprocess.DEVNULL)


def heading(name):
    return f"[...document.querySelectorAll('.book section h2 button')].find(b => b.textContent === {json.dumps(name)})"


def fold(title):
    return f"[...document.querySelectorAll('details.ins-fold')].find(d => d.querySelector('summary').textContent.trim().startsWith({json.dumps(title)}))"


def journal(mac):
    mac.size(*SMALL)
    # The book first, so that the page offers to go on with it.
    mac.chapter('Hail')
    mac.click('[data-go=today]')
    mac.wait("!!document.querySelector('.days')")
    mac.js('scrollTo(0, 0)')
    mac.fit()


def novel(mac, *size, top=130):
    mac.size(*size or SMALL)
    mac.chapter('Hail')
    mac.scroll(heading('Hail'), top)
    mac.settle()


def outline(mac):
    mac.size(1400, 890)
    mac.chapter('Hail')
    mac.click('[data-action=outline]')
    # A window in which the list of chapters doesn't end in the middle of a name.
    for height in range(890, 850, -2):
        mac.size(1400, height)
        if mac.js("""const list = document.querySelector('.outline'), end = list.getBoundingClientRect().bottom, texts = document.createTreeWalker(list, NodeFilter.SHOW_TEXT)
            while (texts.nextNode()) {
              const range = document.createRange()
              range.selectNodeContents(texts.currentNode)
              if ([...range.getClientRects()].some(r => r.top < end - 1 && r.bottom > end - 3)) return false
            }
            return true"""):
            break
    else:
        raise AssertionError('No height without cutting a name')
    mac.scroll(heading('Hail'), 250)
    mac.settle()


def craft(mac):
    mac.size(1200, 758)
    mac.chapter('Hail')
    mac.click('[data-action=craft]')
    mac.wait(f"!!({fold('Cast')})", 90)
    time.sleep(1)
    mac.scroll("[...document.querySelectorAll('.ins-view p')].find(p => p.textContent.includes('highest share of dialogue'))", 19)
    mac.fit()


def cast(mac):
    craft(mac)
    mac.size(*WINDOW)
    mac.js(f"{fold('Cast')}.open = true")
    mac.wait(f"!!{fold('Cast')}.querySelector('.ins-table table')")
    # Down to the chapters that only ever call Tom “the old man”.
    mac.js(f"""const table = {fold('Cast')}.querySelector('.ins-table'), rows = [...table.querySelectorAll('tbody tr')]
        const row = rows.find(r => r.textContent.trim().startsWith('The Pantry Door'))
        table.scrollTop += Math.ceil(row.getBoundingClientRect().top - table.querySelector('thead').getBoundingClientRect().bottom) + 1""")
    # A column can begin in the middle of a pixel, and there the row under the headings shines through.
    mac.js(f"for (const th of {fold('Cast')}.querySelectorAll('thead th')) th.style.boxShadow = '1px 0 ' + getComputedStyle(th).backgroundColor")
    # Without the line above it, and so without the next pair at the bottom.
    mac.size(1200, 744)
    mac.scroll(fold('Cast'), -2)


def draft(mac):
    mac.book('Getting the Mail')
    mac.click('[data-action=versions]')
    mac.click('dialog[open] [data-action=version]')
    mac.wait("!!document.querySelector('dialog[open] [data-action=restore]')")
    # A window in which the draft's last line isn't cut in two.
    for height in range(788, 700, -4):
        mac.size(1200, height)
        if mac.js("""const box = document.querySelector('dialog[open]'), end = box.getBoundingClientRect().bottom, range = document.createRange()
            range.selectNodeContents(box.querySelector('.prose'))
            return [...range.getClientRects()].every(r => r.width > 900 || r.bottom < end - 12 || r.top > end)"""):
            return
    raise AssertionError('No height without cutting a line')


def paperback(mac):
    novel(mac, *LARGER, top=250)
    mac.click('[data-action=project-menu]')
    mac.click('dialog[open] [data-action=book-export]')
    mac.click('#export-pdf')
    mac.wait("!!document.querySelector('#book-export')")
    mac.js("""const form = document.querySelector('#book-export')
        form.elements.author.value = 'Ruth Bell'
        form.querySelector('details').open = true
        // It is a little higher than the window lets it be. The same space above and below.
        const box = form.closest('dialog')
        box.scrollTop = (box.scrollHeight - box.clientHeight) / 2""")


def badges(mac):
    mac.size(1480, 880)
    mac.click('[data-go=badges]')
    mac.click('.tabs .tab', 'Earned')
    mac.scroll("[...document.querySelectorAll('main h2, main h3')].find(h => h.textContent.trim() === 'Writing habits')", 24)
    # It ends below a full row, the first one for manuscripts. That is lower than a window can be on this screen.
    end = mac.js('''const book = [...document.querySelectorAll('main h2, main h3')].find(h => h.textContent.trim() === 'Manuscripts').getBoundingClientRect().bottom
        const rows = [...document.querySelectorAll('.badge')].map(b => b.getBoundingClientRect()).filter(r => r.top >= book)
        const first = rows.filter(r => r.top < rows[0].top + 5), next = Math.min(...rows.filter(r => !first.includes(r)).map(r => r.top))
        const bottom = Math.max(...first.map(r => r.bottom))
        return Math.round(Math.min(bottom + 24, next - 4))''')
    return end - 880


def night(mac):
    novel(mac, *WINDOW, top=250)
    mac.click('#tools [data-action=focus]')
    mac.scroll(heading('Hail'), 252)
    mac.settle(24)


PICTURES = {'day': [journal, novel, outline, badges, cast, draft, craft, paperback], 'night': [night]}


def main(app, folder, only):
    where = zone()
    folder = folder / 'mac'
    folder.mkdir(parents=True, exist_ok=True)
    mac, failed = Mac(app, folder, where), []
    try:
        mac.fill(sample(where))
        for paper, list in PICTURES.items():
            list = [take for take in list if not only or take.__name__ in only]
            if not list:
                continue
            mac.paper(paper)
            print(mac.js("return [new Date().toString(), navigator.languages.join(), document.querySelector('#wordcount')?.textContent, devicePixelRatio]"))
            for take in list:
                try:
                    mac.size(*WINDOW)
                    mac.photo(take.__name__, take(mac) or 0)
                    if take in (journal, novel):
                        mac.count(take.__name__ + '-count')
                except Exception as error:
                    failed.append(take.__name__)
                    print('FAILED', failed[-1], error)
                    mac.photo('failed-' + failed[-1])
                mac.reload()
    finally:
        mac.run.kill()
        if not os.environ.get('KEEP'):
            mac.empty()
    sys.exit(bool(failed))


if __name__ == '__main__':
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    main(Path(sys.argv[1]).absolute(), Path(sys.argv[2]).absolute(), sys.argv[3:])
