"""Let two versions of Wordhoard write in one journal at the same time.

Not a unit test and never run by the suite. It opens no window: both apps run
with --serve-stdio, on an invented folder that is removed at the end.

    python3 tests/two_apps.py <Wordhoard.app> <another, usually older Wordhoard.app> [rounds]

The store app has no --serve-stdio. Its journal code is the download's, file for
file, so this version's desktop/build.sh app stands in for it here, and
tests/sandbox_trial.py does the same with the store app itself.

Every accepted save adds a word of its own to a page or a chapter that the other
app is writing too. At the end each of these words must be there exactly once.
"""
import json
import os
from pathlib import Path
import random
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading

DAY = '2026-12-20'
BOOK = '64f81d73-dff9-4442-8ab3-60913d25cb5d'
CHAPTER = 'a35466c2-8db4-48ef-bcdb-c825017b8648'


class Gone(Exception):
    """The app was killed before it answered."""


class App:
    """One Wordhoard on the journal, as its own process."""

    def __init__(self, app, folder, name):
        self.app, self.folder, self.name, self.count = app, folder, name, 0
        self.saved, self.unsure, self.refused = [], [], 0
        self.start()

    def start(self):
        env = dict(os.environ, HOME=tempfile.mkdtemp(), WORDS_HOME=str(self.folder))
        self.process = subprocess.Popen([self.app / 'Contents/MacOS/Wordhoard', '--serve-stdio', self.folder], env=env,
                                        text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE)

    def ask(self, method, path, body=None):
        try:
            self.process.stdin.write(json.dumps({'method': method, 'path': path, 'body': body}) + '\n')
            self.process.stdin.flush()
            line = self.process.stdout.readline()
        except (BrokenPipeError, ValueError):
            line = ''
        if not line.endswith('\n'):
            raise Gone
        reply = json.loads(line)
        return reply['status'], reply['body']

    def page(self):
        entries = self.ask('GET', '/api/entries')[1]['entries']
        return next((e for e in entries if e['date'] == DAY), {'text': '', 'revision': 0})

    def book(self):
        books = self.ask('GET', '/api/projects')[1]['projects']
        return next((b for b in books if b['id'] == BOOK), None)

    def add(self, where):
        """Read, add a word, save. If the other app was faster, start again."""
        word = f'{self.name}{self.count}{where}.'
        self.count += 1
        while True:
            if where == 'page':
                page = self.page()
                body = {**page, 'text': (page['text'] + ' ' + word).strip()}
                path = '/api/entries/' + DAY
            else:
                body, path = self.book(), '/api/projects/' + BOOK
                chapter = body['chapters'][0]
                chapter['text'] = (chapter['text'] + ' ' + word).strip()
            for name in ['date', 'closed'] if where == 'page' else []:
                body.pop(name, None)
            try:
                status, reply = self.ask('PUT', path, body)
            except Gone:
                self.unsure.append(word)
                raise
            if status == 200:
                return self.saved.append(word)
            assert status == 409, (self.name, status, reply)
            self.refused += 1

    def kill(self):
        self.process.kill()
        self.process.wait()

    def close(self):
        self.process.stdin.close()
        self.process.wait()


def check(folder, reader, apps, what):
    words = (reader.page()['text'] + ' ' + reader.book()['chapters'][0]['text']).split()
    for app in apps:
        missing = [w for w in app.saved if words.count(w) != 1]
        assert not missing, (what, app.name, 'lost or doubled', missing[:5])
        assert all(words.count(w) <= 1 for w in app.unsure), (what, 'doubled after a crash')
    known = {w for app in apps for w in app.saved + app.unsure}
    assert set(words) <= known, (what, 'unknown words', set(words) - known)
    with sqlite3.connect(folder / 'journal.sqlite3') as db:
        assert db.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
    db.close()


def main(new, old, rounds=150):
    base = Path(tempfile.mkdtemp(prefix='two-apps-')).resolve()
    folder = base / 'Invented'
    apps = []
    try:
        # The older one begins, as the download does.
        first = App(old, folder, 'O')
        assert first.ask('GET', '/api/health')[0] == 200
        status, book = first.ask('PUT', '/api/projects/' + BOOK, {
            'id': BOOK, 'kind': 'book', 'title': 'Invented', 'archived': False, 'revision': 0,
            'chapters': [{'id': CHAPTER, 'title': 'One', 'text': ''}]})
        assert status == 200, book
        apps = [first, App(new, folder, 'N')]

        def write(app, wheres, count):
            try:
                for i in range(count):
                    app.add(wheres[i % len(wheres)])
            except Gone:
                pass

        def together(count, then=lambda: None):
            failures = []

            def run(app):
                try:
                    write(app, ['page', 'book'], count)
                except Exception as error:
                    failures.append(error)
            threads = [threading.Thread(target=run, args=(app,)) for app in apps]
            for thread in threads:
                thread.start()
            then()
            for thread in threads:
                thread.join()
            if failures:
                raise failures[0]

        together(rounds)
        check(folder, apps[0], apps, 'writing together')
        check(folder, apps[1], apps, 'writing together')
        print(f'ok   {rounds} saves by each at the same time, on one page and in one chapter: '
              f'all {sum(len(a.saved) for a in apps)} there once, {sum(a.refused for a in apps)} refused and tried again')

        # Either one dies in the middle, twenty times.
        for n in range(20):
            victim = apps[n % 2]
            timer = threading.Timer(random.uniform(0.01, 0.3), victim.kill)
            together(15, timer.start)
            timer.join()
            victim.kill()
            victim.start()
            check(folder, victim, apps, f'after crash {n}')
        print('ok   either one killed while both write, 20 times: every accepted save is there once, '
              f'and {sum(len(a.unsure) for a in apps)} got no answer')

        # What the older one doesn't know.
        newer = apps[1]
        newer.ask('PUT', '/api/projects/' + BOOK, {**newer.book(), 'sceneBreak': '* * *', 'icon': 'lighthouse', 'cast': [['Tom', 'Thomas']]})
        apps[0].add('book')
        kept = newer.book()
        check(folder, newer, apps, 'after an older save')
        print('     After a save by the other one, the manuscript still has:', [k for k in ('sceneBreak', 'icon', 'cast') if k in kept] or 'none of its newer fields')
        for app in apps:
            app.close()
        # Both open it again, and it is still the same journal.
        ids = set()
        for app in apps:
            app.start()
            ids.add(app.ask('GET', '/api/health')[1]['journalId'])
            check(folder, app, apps, 'opened again')
        assert len(ids) == 1
        print('ok   both open it again')
    finally:
        for app in apps:
            app.kill()
        shutil.rmtree(base, ignore_errors=True)


if __name__ == '__main__':
    if len(sys.argv) not in (3, 4):
        sys.exit(__doc__)
    main(Path(sys.argv[1]).absolute(), Path(sys.argv[2]).absolute(), *map(int, sys.argv[3:]))
