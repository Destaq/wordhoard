"""Work the sandboxed Mac app from outside, against invented journals.

Not a unit test and never run by the suite. It starts a real app that nobody can
see, without a Dock icon, and prints what happened:

    desktop/build-store.sh --old-journal "<folder>" --sign <identity> --trial
    python3 tests/sandbox_trial.py <trial app> <built Wordhoard.app> <the same folder> [--journal|--sync]

With --journal it tries only the ways to find and open a journal, with --sync
only syncing beside the downloaded app. For that, a folder in the app's
container stands in for iCloud. An app that only runs stands in for the
download. The script opens it and kills it. The script
presses the buttons, and stands in for Apple's folder window. The folder must not exist yet, and is removed at the end. The app's container
stays: remove it by hand once you have checked that it is the test one.
"""
import base64
import json
import os
from pathlib import Path
import plistlib
import queue
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time

TEST_ID = 'com.simonilincev.wordhoard.sandboxtest'


class Plain:
    """The journal code of a downloaded build, outside the sandbox and without a window."""

    def __init__(self, app, folder):
        assert 'Application Support/Wordhoard' not in str(Path(folder).resolve())
        env = dict(os.environ, HOME=tempfile.mkdtemp(), WORDS_HOME=str(folder))
        self.process = subprocess.Popen([app / 'Contents/MacOS/Wordhoard', '--serve-stdio', str(folder)], env=env,
                                        text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE)

    def ask(self, method, path, body=None):
        self.process.stdin.write(json.dumps({'method': method, 'path': path, 'body': body}) + '\n')
        self.process.stdin.flush()
        reply = json.loads(self.process.stdout.readline())
        return reply['status'], reply['body']

    def entry(self, day):
        _, body = self.ask('GET', '/api/entries')
        return next((e for e in body['entries'] if e['date'] == day), None)

    def write(self, day, text):
        saved = self.entry(day)
        return self.ask('PUT', '/api/entries/' + day, {'text': text, 'revision': saved['revision'] if saved else 0})

    def close(self):
        self.process.stdin.close()
        self.process.wait()


class Sandboxed:
    """One launch of the trial app, through LaunchServices like a click in Finder."""

    def __init__(self, app, *files, options=()):
        info = plistlib.loads((app / 'Contents/Info.plist').read_bytes())
        assert info['CFBundleIdentifier'] == TEST_ID
        self.app, self.lines, self.seen, self.waiting = app, queue.Queue(), [], []
        # Someone may have opened it by hand. This script would quit it.
        assert not self.pids(), 'The test app is already open. Quit it first.'
        folder = Path(tempfile.mkdtemp())
        os.mkfifo(folder / 'in')
        os.mkfifo(folder / 'out')
        # Keep our own writer and reader open so neither side sees an early end.
        self.input = os.open(folder / 'in', os.O_RDWR)
        self.output = os.fdopen(os.open(folder / 'out', os.O_RDWR), 'r')
        threading.Thread(target=self.read, daemon=True).start()
        subprocess.run(['open', '-g', '-n', '-a', app, '--stdin', folder / 'in', '--stdout', folder / 'out',
                        '--stderr', folder / 'err', *options, *files], check=True)

    def read(self):
        for line in self.output:
            try:
                self.lines.put(json.loads(line))
            except ValueError:
                pass

    def next(self, kind, timeout=40):
        end = time.time() + timeout
        while True:
            # A screen can come before the reply to the click that led to it.
            for line in self.waiting:
                if 'reply' in line if kind == 'reply' else line.get('event') in kind.split('|'):
                    self.waiting.remove(line)
                    return line.get('reply', line)
            try:
                line = self.lines.get(timeout=max(0.1, end - time.time()))
            except queue.Empty:
                raise TimeoutError(f'No {kind} from the app. Before that: {self.seen}') from None
            self.seen.append(line)
            self.waiting.append(line)

    def do(self, what, **options):
        os.write(self.input, (json.dumps({'do': what, **options}) + '\n').encode())
        return self.next('reply')

    def js(self, code):
        reply = self.do('js', text=code)
        if 'error' in reply:
            raise RuntimeError(reply['error'])
        return reply['value']

    def wait(self, code, timeout=15):
        end = time.time() + timeout
        while time.time() < end:
            if value := self.js('return ' + code):
                return value
            time.sleep(0.2)
        raise TimeoutError(code)

    def press(self, choice, title):
        """Press a button on the screen called title, which is the last one shown."""
        asked = next(line for line in reversed(self.seen) if line.get('event') == 'ask')
        assert asked['title'] == title and choice in asked['buttons'], asked
        reply = self.do('press', text=choice)
        assert 'error' not in reply, reply

    def choose(self, title, folder, then='ask'):
        self.press('choose', title)
        self.next('panel')
        self.hand(folder)
        return self.next(then)

    def open(self, folder, title='You already have a journal on this Mac'):
        self.choose(title, folder)
        self.press('open', CONFIRM)
        return self.next('started|switched')

    def hand(self, *files):
        subprocess.run(['open', '-g', '-a', self.app, *files], check=True)
        return self.next('handed')

    def pids(self):
        # Match the program itself, not a shell whose command line mentions it.
        name = str(self.app / 'Contents/MacOS/WordhoardSandboxTest')
        rows = subprocess.run(['ps', '-axo', 'pid=,comm='], text=True, capture_output=True, check=True).stdout.splitlines()
        return [int(pid) for pid, _, path in (row.strip().partition(' ') for row in rows) if path.strip() == name]

    def gone(self, timeout=20):
        end = time.time() + timeout
        while self.pids():
            assert time.time() < end, 'The app did not quit'
            time.sleep(0.1)

    def quit(self):
        self.do('quit')
        self.gone()

    def kill(self):
        for pid in self.pids():
            os.kill(pid, 9)
        self.gone()


def bookmark(folder):
    """A plain bookmark made outside the sandbox."""
    code = '''import Foundation
let url = URL(filePath: CommandLine.arguments[1])
print(try url.bookmarkData().base64EncodedString())'''
    file = Path(tempfile.mkdtemp()) / 'main.swift'
    file.write_text(code)
    return subprocess.run(['swift', file, folder], text=True, capture_output=True, check=True).stdout.strip()


CONFIRM, LOST = 'Is this your journal?', 'Wordhoard can’t find your journal'
READY = "!!document.querySelector('#editor') && document.querySelector('#editor').value !== undefined"
CARET = """const editor = document.querySelector('#editor')
    editor.focus(); getSelection().selectAllChildren(editor); getSelection().collapseToEnd()"""
TEXTS = "return Object.fromEntries((await (await fetch('/api/entries')).json()).entries.map(e => [e.date, e.text]))"
RACE = """const n = {}, day = '%s'
    for (let i = 0; i < 150; i++) {
      const entry = (await (await fetch('/api/entries')).json()).entries.find(e => e.date === day)
      const reply = await fetch('/api/entries/' + day, {method: 'PUT', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({text: 'Sandbox ' + i, revision: entry ? entry.revision : 0})})
      n[reply.status] = (n[reply.status] || 0) + 1
    }
    return n"""
# Fills a transaction until SQLite has written part of it, then dies.
DIE = """import os, sqlite3, sys
db = sqlite3.connect(sys.argv[1], isolation_level=None)
db.execute('PRAGMA cache_size=5')
db.execute('BEGIN IMMEDIATE')
db.execute("UPDATE entries SET body=json_set(body,'$.text','HALF A SAVE')")
db.executemany('INSERT INTO settings(name,value) VALUES (?,?)', ((f'junk{i}', 'x' * 400) for i in range(3000)))
os._exit(9)"""


def check(what, ok, detail=''):
    print('ok  ' if ok else 'FAIL', what, detail)
    check.failed |= not ok


check.failed = False


class Pretend:
    """The downloaded app as another app sees it: it runs, and its Info.plist says whether it can sync."""

    def __init__(self, trial, name='Applications/Pretend Download'):
        self.app = trial.parent / (name + '.app')
        self.program = str(self.app / 'Contents/MacOS/Pretend')

    def pids(self):
        rows = subprocess.run(['ps', '-axo', 'pid=,comm='], text=True, capture_output=True, check=True).stdout.splitlines()
        return [int(pid) for pid, _, path in (row.strip().partition(' ') for row in rows) if path.strip() == self.program]

    def open(self):
        assert not self.pids(), 'It is already open'
        subprocess.run(['open', '-g', '-n', '-a', self.app], check=True)
        end = time.time() + 20
        while not self.pids():
            assert time.time() < end, 'It did not open'
            time.sleep(0.1)

    def end(self, signal):
        for pid in self.pids():
            os.kill(pid, signal)
        while self.pids():
            time.sleep(0.05)


WAITS, REFUSED = 'so this app leaves sync to it', 'The downloaded Wordhoard has this journal open.'
STATUS = "document.querySelector('#sync .sync-status')?.textContent"
SYNC = "return (await fetch('/api/sync/status')).json()"


def syncing(launch, outside, old, app, reset, click, type_at_end):
    """One journal in two apps, and only one of them syncs it."""
    download, silent = Pretend(app), Pretend(app, 'Applications/Pretend Download without sync')

    def records():
        return run.do('cloud').get('records', {})

    def arrived(words, timeout=60):
        end = time.time() + timeout
        while time.time() < end:
            if any(words in text for text in records().values()):
                return True
            time.sleep(0.5)
        return False

    def says(words, timeout=20):
        try:
            return run.wait(f'({STATUS} || "").includes({words!r}) && {STATUS}', timeout)
        except TimeoutError:
            return ''

    def switch():
        """Press the switch in Settings, and the button of the window that asks first."""
        click(run, '[data-go=settings]')
        run.wait("!!document.querySelector('#sync-on')")
        time.sleep(1)
        run.js("document.querySelector('#sync-on').click()")
        click(run, '[data-action=sync-enable], [data-action=sync-disable]')

    def copies():
        """The daily backups have only a date for a name."""
        return [p.name for p in (old / 'backups').glob('*.json*') if not p.stem[0].isdigit()]

    def writers():
        found = set()
        for text in records().values():
            body = json.loads(text)
            found |= {body['writer']} if 'writer' in body else set()
        return found

    run = None
    try:
        # The download is open. It has the switch, and this app says so.
        download.open()
        run, first = launch('ask')
        run.open(old)
        run.wait(READY)
        run.do('front')
        switch()
        try:
            alert = run.wait(f"[...document.querySelectorAll('[role=alert]')].map(e => e.textContent).find(t => t.includes({REFUSED!r}))")
        except TimeoutError:
            alert = ''
        check('it does not turn sync on while the download is open', alert and not run.js(SYNC)['enabled'] and not records(), alert or run.do('facts')['beside'])
        check('and has made no copy for it', not copies(), copies())
        run.kill()

        # It is gone. Now this app can.
        download.end(9)
        run, first = launch('started')
        run.wait(READY)
        run.do('front')
        switch()
        done = arrived('From the download.')
        status = says('Up to date')
        check('it syncs when the download is closed', done and status and run.js(SYNC)['enabled'], status)
        check('with a copy of the journal first', copies() == [Path(run.js(SYNC)['copy']).name], copies())

        # The download opens. From then on it has the journal.
        download.open()
        status = says(WAITS)
        check('it says that the download syncs now', status, status)
        check('without a button that would do nothing', run.js("return !document.querySelector('[data-action=sync-now]')") is True)
        click(run, '[data-go=write]')
        type_at_end(run, ' Written beside the download.')
        time.sleep(3)
        run.do('front', text='leave')
        run.do('front')
        time.sleep(25)
        saved = any('Written beside the download.' in e['text'] for e in outside.ask('GET', '/api/entries')[1]['entries'])
        check('it saves meanwhile and sends nothing', saved and not arrived('Written beside the download.', 1))
        # The download reads the same count, so it can't call the journal up to date either.
        click(run, '[data-go=settings]')
        check('and both apps can tell that it waits', says('waiting to go to iCloud') and run.js(SYNC)['waiting'] > 0, says(WAITS))
        click(run, '[data-go=write]')

        # Killed, not quit. Nothing in this app is pressed.
        download.end(9)
        began = time.time()
        check('it takes over by itself when the download is killed', arrived('Written beside the download.'), f'after {time.time() - began:.1f} s')
        click(run, '[data-go=settings]')
        check('and says so', says('Up to date'))
        for _ in range(3):
            download.open()
            time.sleep(1)
            download.end(15)
        check('and after the download comes and goes', says('Up to date'))
        check('one Mac, one name', len(writers()) == 1, writers())
        check('nothing is there twice', sum(text.count('Written beside the download.') for text in records().values() if json.loads(text).get('kind') != 'part') >= 1
              and not run.js(SYNC).get('notes'), sorted(records()))

        # Opened while the download is open already, and quit with words unsent.
        download.open()
        run.quit()
        run, first = launch('started')
        click(run, '[data-go=settings]')
        check('it waits from the start', says(WAITS))
        click(run, '[data-go=write]')
        type_at_end(run, ' And quit.')
        run.quit()
        run, first = launch('started')
        run.wait(READY)
        check('quitting beside the download sends nothing', not arrived('And quit.', 1))
        run.kill()
        download.end(9)
        run, first = launch('started')
        check('the next start does', arrived('And quit.'))
        # Off counts for both, also when this app is the one that waits.
        download.open()
        click(run, '[data-go=settings]')
        says(WAITS)
        switch()
        check('sync can be turned off while the download is open', run.wait("!document.querySelector('#sync-on').checked") and not run.js(SYNC)['enabled'])
        download.end(9)
        click(run, '[data-go=write]')
        type_at_end(run, ' Off now.')
        check('and stays off when it is gone', not arrived('Off now.', 25))
        switch()
        check('and on again', arrived('Off now.'))

        # 1.0.9 has no sync, so nobody else would do it.
        silent.open()
        click(run, '[data-go=write]')
        type_at_end(run, ' Beside the old one.')
        check('it syncs beside a download without sync', arrived('Beside the old one.'), run.do('facts')['beside'])
        click(run, '[data-go=settings]')
        check('and does not say that it waits', not says(WAITS, 2))
        silent.end(9)

        # In a folder where the sandbox can't read which version it is. It may sync, so this app waits for it.
        hidden = Pretend(app, 'Elsewhere/Pretend Download without sync')
        hidden.open()
        check('it waits for a download that it can\'t read', says(WAITS), run.do('facts')['beside'])
        click(run, '[data-go=write]')
        type_at_end(run, ' Beside a hidden one.')
        check('and sends nothing', not arrived('Beside a hidden one.', 20))
        hidden.end(9)
        check('until it is gone', arrived('Beside a hidden one.'))

        # A journal of its own is not the download's business.
        download.open()
        click(run, '[data-go=settings]')
        says(WAITS)
        click(run, '#journals [aria-label^="Find the folder"]')
        mine = Path(tempfile.mkdtemp()) / 'mine'
        shutil.copytree(old, mine)
        asked = run.next('ask')
        run.choose(asked['title'], mine)
        run.js('window.before = true')
        run.press('open', CONFIRM)
        opened = run.next('switched')
        run.wait('!window.before && ' + READY)
        click(run, '[data-go=settings]')
        status = says('Up to date') or run.js('return ' + STATUS)
        check('it syncs another journal beside the download', opened['facts']['home'] == str(mine.resolve()) and WAITS not in status, status)
        run.kill()
        download.end(9)
        shutil.rmtree(mine, ignore_errors=True)
        reset()
    finally:
        download.end(9)
        silent.end(9)
        if run:
            run.kill()
    return check.failed


def journals(launch, outside, old, plain, reset, click):
    """Start fresh, switch in Settings, and lose the folder in every way."""
    run, first = launch('ask')
    try:
        before = state(old)
        run.press('separate', first['title'])
        run.next('ask')
        run.press('start', 'Start a separate journal?')
        own = run.next('started')['facts']
        check('a separate journal leaves the old one alone', own['home'] != str(old) and state(old) == before)
        run.kill()
        run, first = launch('started', 'ask')
        check('and it is not asked about again', first['event'] == 'started' and first['facts']['home'] == own['home'])
        run.wait(READY)
        run.js(CARET)
        run.do('type', text='Only in my own.')
        click(run, '[data-go=settings]')
        run.js('window.before = true')
        click(run, '#journals [aria-label^="Open: The downloaded"]')
        asked = run.next('ask')
        opened = run.open(old, asked['title'])
        run.wait('!window.before && ' + READY)
        texts = run.js(TEXTS)
        check('Settings switches to the old one', opened['event'] == 'switched' and opened['facts']['home'] == str(old)
              and 'Only in my own.' not in texts.values() and texts.get('2026-12-20') == 'From the download.')
        run.js(CARET)
        run.do('type', text=' After the switch.')
        time.sleep(3)
        check('and writing goes there', any('After the switch.' in e['text'] for e in outside.ask('GET', '/api/entries')[1]['entries']))
        click(run, '[data-go=settings]')
        run.js('window.before = true')
        click(run, '#journals [aria-label^="Open: This app"]')
        back = run.next('switched')
        run.wait('!window.before && ' + READY)
        check('and back, with the last words saved', back['facts']['home'] == own['home'] and 'Only in my own.' in run.js(TEXTS).values())
        # A copy has the same ID. The old page goes on saving to new days while
        # the next one loads, and none of that may reach the copy.
        click(run, '[data-go=settings]')
        click(run, '#journals [aria-label^="Open: The downloaded"]')
        asked = run.next('ask|switched')
        if asked['event'] == 'ask':
            run.open(old, asked['title'])
        time.sleep(1)
        run.wait(READY)
        twin = Path(tempfile.mkdtemp()) / 'twin'
        shutil.copytree(old, twin)
        click(run, '[data-go=settings]')
        click(run, '#journals [aria-label^="Find the folder"]')
        noted = run.choose(run.next('ask')['title'], twin)
        run.js("""window.before = true
            const {journalId} = await (await fetch('/api/health')).json()
            const save = async n => {
              const day = new Date(Date.UTC(1990, 0, 1 + n)).toISOString().slice(0, 10)
              await fetch('/api/entries/' + day, {method: 'PUT', body: JSON.stringify({text: 'From the old page.', revision: 0}),
                headers: {'Content-Type': 'application/json', 'X-Wordhoard-Journal': journalId}}).catch(() => 0)
              save(n + 4)
            }
            for (let n = 0; n < 4; n++) save(n)""")
        time.sleep(0.5)
        run.press('open', CONFIRM)
        opened = run.next('switched')
        run.wait('!window.before && ' + READY)
        late = [text for text in run.js(TEXTS).values() if text == 'From the old page.']
        sent = [e for e in outside.ask('GET', '/api/entries')[1]['entries'] if e['text'] == 'From the old page.']
        check('a copy gets nothing from the old page', 'It’s a copy' in noted['text'] and opened['facts']['home'] == str(twin.resolve())
              and sent and not late, (len(sent), len(late)))
        run.quit()
        reset()

        # The folder moves, goes away or changes.
        run, first = launch('ask')
        run.open(old)
        run.kill()
        moved, copy = old.with_name(old.name + ' moved'), Path(tempfile.mkdtemp()) / 'copy'
        old.rename(moved)
        run, first = launch()
        check('it follows a renamed folder', first.get('facts', {}).get('home') == str(moved))
        run.kill()
        moved.rename(old)
        run, first = launch('started')
        older = Path(tempfile.mkdtemp()) / 'older'
        shutil.copytree(old, older)
        run.wait(READY)
        run.js(CARET)
        run.do('type', text=' After the copy.')
        time.sleep(3)
        run.kill()
        shutil.copytree(old, copy)
        shutil.rmtree(old)
        run, first = launch('ask')
        check('it says when the folder is missing, and makes none', first['title'] == LOST and not old.exists(), first['text'])
        run.do('press', text='again')
        run.next('ask')
        found = run.choose(LOST, older)
        check('it says that a copy is older, even after a crash', 'It’s an older copy.' in found['text'], found['text'])
        found = run.choose(CONFIRM, copy)
        run.press('open', CONFIRM)
        opened = run.next('started')
        check('a folder in a new place opens', 'last time' not in found['text'] and opened['facts']['home'] == str(copy.resolve()))
        run.kill()
        run, first = launch('ask', 'started')
        check('and is remembered there', first['event'] == 'started')
        run.kill()
        copy.rename(old)
        run, first = launch('started')
        run.kill()
        shutil.copytree(old, copy)
        shutil.rmtree(old)
        old.mkdir(0o700)
        run, first = launch('ask')
        check('an empty folder in its place stays empty', first['title'] == LOST and not list(old.iterdir()))
        run.kill()
        old.rmdir()
        other = Plain(plain, old)
        other.write('2026-12-01', 'Another journal.')
        other.close()
        before = state(old)
        run, first = launch('ask')
        check('another journal in its place is left alone', first['title'] == 'This folder has a different journal now' and state(old) == before)
        run.kill()
        shutil.rmtree(old)
        shutil.copytree(copy, old)
        with sqlite3.connect(old / 'journal.sqlite3') as db:
            db.execute('PRAGMA user_version=1')
        db.close()
        before = state(old)
        run, first = launch('ask')
        check('so is one from a newer version', first['title'] == 'This journal is from a newer Wordhoard' and state(old) == before)
        run.kill()
        reset()

        # The downloaded app's folder is a link to a disk that isn't connected.
        shutil.rmtree(old)
        old.symlink_to('/Volumes/Not connected (sandbox test)/Wordhoard')
        run, first = launch('ask')
        check('a link to a missing disk is not a first start', first['title'] == 'Wordhoard can’t find the downloaded app’s journal'
              and first['path'] == str(old.readlink()), first)
        run.do('press', text='quit')
        run.gone()
        old.unlink()
        reset()
    finally:
        run.kill()
        if old.is_symlink():
            old.unlink()
    return check.failed


def state(folder):
    """Everything about a folder that opening or saving would change."""
    items = [folder, *sorted(folder.rglob('*'))]
    return [(str(p), i.st_ino, i.st_mode, i.st_size, i.st_mtime_ns, i.st_ctime_ns, p.read_bytes() if p.is_file() else b'')
            for p in items for i in [p.lstat()]]


def main(app, plain, old, only=None):
    today = time.strftime('%Y-%m-%d')
    assert not old.exists() and '(sandbox test)' in old.name

    def launch(*wanted):
        run = Sandboxed(app)
        return run, run.next('|'.join(wanted or ['started', 'ask', 'failed']))

    def type_at_end(run, text):
        run.wait(READY)
        run.js(CARET)
        run.do('type', text=text)

    def reset():
        run, first = launch()
        os.write(run.input, b'{"do": "reset"}\n')
        run.gone()

    def click(run, selector):
        run.wait(f'!!document.querySelector({selector!r})')
        run.js(f'document.querySelector({selector!r}).click()')

    # A journal of its own, in the container.
    reset()
    run, first = launch()
    check('all page checks pass', first['event'] == 'started' and all(c['ok'] for c in first['facts']['checks']))
    run.wait(READY)
    check('the page knows that it is in the store', run.js('return window.wordhoardHost?.store') is True)
    type_at_end(run, 'The kettle was warm.')
    run.quit()
    run, first = launch('started')
    run.wait(READY)
    check('typing is saved on quit', run.js(TEXTS) == {today: 'The kettle was warm.'})
    run.kill()
    reset()

    # An existing journal, opened where it is.
    outside = Plain(plain, old)
    outside.write('2026-12-20', 'From the download.')
    if only == '--sync':
        try:
            return syncing(launch, outside, old, app, reset, click, type_at_end)
        finally:
            outside.close()
            shutil.rmtree(old, ignore_errors=True)
    try:
        run, first = launch()
        denied = run.do('access', text=str(old))
        check('it asks about an existing journal', first['event'] == 'ask' and denied['see'] == 'ok' and denied['read'] != 'ok', denied)
        before = state(old)
        run.press('choose', first['title'])
        panel = run.next('panel')
        run.do('cancel')
        check('the folder window starts there, and Cancel leads back', panel['near'] == str(old) and run.next('ask')['title'] == first['title'])
        with tempfile.TemporaryDirectory() as empty:
            wrong = run.choose(first['title'], empty)
            check('an empty folder is refused and stays empty', wrong['title'] == 'There’s no journal in this folder' and not os.listdir(empty))
        right = run.choose(wrong['title'], old)
        check('it shows what is in the journal and changes nothing', right['title'] == CONFIRM and '1 journal page ' in right['text']
              and state(old) == before, right['text'])
        run.press('open', CONFIRM)
        run.next('started')
        beside = run.do('side-file')
        check('it opens in place, with side files', run.do('facts')['home'] == str(old) and beside.get('during'), beside)
        type_at_end(run, 'From the sandbox.')
        run.quit()
        check('the download reads the save', outside.entry(today)['text'] == 'From the sandbox.')
        copies = sorted(path.name for path in (old / 'backups').iterdir())
        check('the daily backup is beside it, and the copy from before this version', len(copies) == 2 and copies[1].startswith('before-'), copies)
        run, first = launch()
        check('the permission survives a restart', first['event'] == 'started' and first['facts']['home'] == str(old))
        run.kill()
        run, first = launch()
        check('and a crash', first['event'] == 'started' and first['facts']['home'] == str(old))

        # Two programs on one journal.
        run.wait(READY)
        for day, inside in (('2026-12-10', '2026-12-11'), ('2026-12-12', '2026-12-12')):
            replies = []
            thread = threading.Thread(target=lambda: replies.extend(outside.write(day, f'Download {i}')[0] for i in range(150)))
            thread.start()
            counts = run.js(RACE % inside)
            thread.join()
            if day != inside:
                check('saves to two days', replies.count(200) == 150 and counts == {'200': 150})
            else:
                accepted, last = replies.count(200) + counts.get('200', 0), outside.entry(day)['revision']
                check('saves to one day: each accepted one counts', accepted == last and set(replies) | {int(c) for c in counts} <= {200, 409},
                      f'{accepted} accepted, {300 - accepted} refused')
        db = sqlite3.connect(old / 'journal.sqlite3', isolation_level=None)
        db.execute('BEGIN IMMEDIATE')
        type_at_end(run, ' Typed while it was busy.')
        time.sleep(3)
        db.execute('COMMIT')
        db.close()
        time.sleep(3)
        text = outside.entry(today)['text']
        check('a save waits its turn', text == 'From the sandbox. Typed while it was busy.', text)
        outside.write(today, text + ' Changed in the download.')
        type_at_end(run, ' Changed here.')
        time.sleep(3)
        check('a clash is shown and overwrites nothing', 'Review' in run.js("return document.querySelector('#save').textContent")
              and outside.entry(today)['text'] == text + ' Changed in the download.')
        run.kill()
        subprocess.run([sys.executable, '-c', DIE, old / 'journal.sqlite3'])
        assert (old / 'journal.sqlite3-journal').exists()
        run, first = launch()
        run.wait(READY)
        check('it undoes half a save by a program that died', 'HALF A SAVE' not in run.js(TEXTS).values()
              and not (old / 'journal.sqlite3-journal').exists())

        if only:
            run.kill()
            reset()
            return journals(launch, outside, old, plain, reset, click)

        # Files, printing, reminders, the lock, speech.
        job = run.do('print')
        check('printing to PDF', job.get('ok') and 'Changed in the download' in ' '.join(job['text'].split()), job)
        click(run, '[data-go=settings]')
        click(run, '[data-action=backup]')
        time.sleep(2)
        saved = run.do('exports')['files']
        check('a full backup goes to Downloads', len(saved) == 1 and saved[0]['bytes'] > 1000, [f['real'] for f in saved])
        reminders = run.do('reminders')
        check('reminders are scheduled and removed', len(reminders['waiting']) > 1 and not reminders['left'],
              (len(reminders['waiting']), reminders['left']))
        with tempfile.TemporaryDirectory() as folder:
            speech = Path(folder) / 'speech.aiff'
            subprocess.run(['say', '-o', speech, 'The ferry left the harbor just after noon.'], check=True)
            run.hand(speech)
            heard = run.do('speech')
        check('speech becomes text without the microphone', 'ferry' in heard.get('words', '').lower(), heard)
        run.js("await window.webkit.messageHandlers.wordhoard.postMessage({action: 'lock', lock: true, delay: 0})")
        run.kill()
        run, first = launch()
        lock = run.do('lock')
        check('the lock is on after a restart', lock['on'] and lock['covered'] and lock['password'], lock)
        run.kill()
        reset()

        # Restore that backup into a separate journal.
        run, first = launch('ask')
        run.press('separate', first['title'])
        run.next('ask')
        run.press('start', 'Start a separate journal?')
        run.next('started')
        run.wait(READY)
        backup = Path(saved[0]['real'])
        run.hand(backup)
        run.do('choose')
        for step in ('[data-go=settings]', '[data-action=import]', '#file', '[data-action=do-import]:enabled'):
            click(run, step)
        time.sleep(2)
        check('import restores it', run.js(TEXTS).get('2026-12-20') == 'From the download.')
        run.kill()
        backup.unlink()
        reset()

        journals(launch, outside, old, plain, reset, click)
    finally:
        outside.close()
        run.kill()
        shutil.rmtree(old, ignore_errors=True)
    return check.failed


if __name__ == '__main__':
    options = [arg for arg in sys.argv[1:] if arg in ('--journal', '--sync')]
    args = [arg for arg in sys.argv[1:] if arg not in options]
    if len(args) != 3 or len(options) > 1:
        sys.exit(__doc__)
    sys.exit(main(*(Path(arg).absolute() for arg in args), only=options[0] if options else None))
