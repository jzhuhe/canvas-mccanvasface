"""Two windows, unsaved writing and damaged boards, against the real server. Usage: python tests/windows_check.py [app folder]"""
import json
import re
import subprocess
import sys
import tempfile
import traceback
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import os
from playwright.sync_api import expect, sync_playwright

os.environ['STUDIO_AI_FAKE'] = '1'

expect.set_options(timeout=15000)  # a busy computer is slow, not broken

HERE = Path(__file__).resolve().parents[1]
ROOT = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else HERE
SHOTS = HERE / 'DNU-shots'  # not part of the project
SHOTS.mkdir(exist_ok=True)
TEXT = [{'kind': 'text', 'part': 'Home', 'text': 'Hello there'}]


class Window:
    def __init__(self, context, errors):
        self.g = context.new_page()
        self.g.set_default_timeout(6000)
        self.asked = []
        self.g.on('pageerror', lambda e: errors.append(str(e)))
        self.g.on('dialog', lambda d: (self.asked.append(d.type), d.accept()))

    def button(self, name):
        return self.g.get_by_role('button', name=name, exact=isinstance(name, str))

    def hit(self, name):
        self.button(name).first.click()

    def card(self, label):
        return self.g.locator(f'.card[aria-label^="{label} "]')

    def field(self, name):
        return self.g.get_by_label(name, exact=True)

    def text(self, words):
        return self.g.get_by_text(words)


class Check:
    def __init__(self, browser, url, lib, width, height):
        self.browser, self.url, self.lib, self.width, self.height = browser, url, lib, width, height
        self.phone = width < 768

    def act(self, op, args):
        data = json.dumps({'op': op, 'args': args}).encode()
        result = json.load(urllib.request.urlopen(f'{self.url}/api/boards/{self.id}/act', data, timeout=20))
        self.id, self.revision = result['id'], result['revision']
        return result['made']

    def point(self):
        return json.load(urllib.request.urlopen(f'{self.url}/api/boards/{self.id}/history'))[-1]['id']

    def board(self, count=2):
        self.id = 'new'
        self.act('board.create', {'title': 'Windows'})
        self.start = self.point()
        self.v = [self.act('version.add', {'title': f'V{n}', 'items': TEXT}) for n in range(count)]

    def window(self, path=''):
        w = Window(self.context, self.errors)
        w.g.goto(f'{self.url}/#/b/{self.id}{path}')
        w.g.locator('header, .banner').first.wait_for()
        return w

    def undo(self):
        self.act('undo', {'revision': self.revision})

    def shot(self, w, name):
        if ROOT == HERE:
            w.g.screenshot(path=SHOTS / f'r3-{self.width}-{name}.png')
            assert w.g.evaluate('document.documentElement.scrollWidth<=innerWidth'), name + ' is wider than the screen'

    # 2. Unsaved writing
    def unsaved_back(self):
        self.board()
        w = self.window()
        w.g.evaluate('location.hash="#/"')
        w.hit('Windows')
        w.hit('Add')
        w.field('Title').fill('Half done')
        w.hit('Add text')
        w.field('Text').fill('A long thought')
        w.g.go_back()
        expect(w.text(re.compile('isn’t saved yet'))).to_be_visible()
        expect(w.field('Text')).to_have_value('A long thought')
        self.shot(w, 'unsaved')
        w.g.go_back()
        expect(w.button('New board')).to_be_visible()
        w.hit('Windows')
        w.hit('Add')
        expect(w.field('Text')).to_have_value('A long thought')
        self.shot(w, 'kept')
        w.hit('Save version')
        expect(w.card('1C')).to_be_visible()
        w.hit('Add')
        expect(w.field('Title')).to_have_value('')

    def unsaved_reload(self):
        self.board()
        w = self.window()
        w.hit('Add')
        w.field('Title').fill('Half done')
        w.g.keyboard.type('!')
        w.g.reload()
        assert w.asked == ['beforeunload'], 'reload must warn'
        w.hit('Add')
        expect(w.field('Title')).to_have_value('Half done!')
        w.hit('Start fresh')
        expect(w.field('Title')).to_have_value('')
        w.hit('Close')
        w.card('1A').click()
        w.hit('More options')
        w.hit('Note')
        w.field('Note').fill('Half a note')
        w.g.reload()
        w.card('1A').click()
        w.hit('More options')
        w.hit('Note')
        expect(w.field('Note')).to_have_value('Half a note')
        w.hit('Add note')
        expect(w.g.locator('.note p')).to_have_text('Half a note')
        expect(w.field('Note')).to_have_value('')
        w.hit('Close')
        w.card('1A').click()
        w.hit('Refine')
        # On the board, Refine opens the card full size with its changes box ready. Refine there asks the AI.
        expect(w.field('Changes for the next version')).to_be_focused()
        w.hit('Refine')
        w.field('What to change').fill('Make it green')
        w.field('How many versions').select_option('1')
        w.hit('Close')
        w.card('1A').click() if not w.button('Refine').count() else None
        w.hit('Refine')
        expect(w.field('What to change')).to_have_value('Make it green')
        expect(w.field('How many versions')).to_have_value('1')

    # 3. Rounds
    def next_round(self):
        self.board(1)
        three = self.act('version.add', {'parents': [self.act('version.add', {'parents': self.v, 'items': TEXT})], 'items': TEXT})
        four = self.act('version.add', {'parents': [three], 'items': TEXT})
        self.act('version.status', {'ids': [four], 'status': 'dropped'})
        w = self.window()
        w.hit('Fit')
        w.card('3A').click()
        w.hit('Refine')
        expect(w.field('Changes for the next version')).to_be_focused()
        w.hit('Refine')
        w.hit('Edit it myself')
        w.hit('Save version')
        expect(w.card('5A')).to_be_visible()

    # 4. Going back over newer work
    def back_over_newer(self):
        self.board(1)
        point = self.point()
        self.act('version.add', {'title': 'Mine', 'items': TEXT})
        w = self.window('/past/' + point)
        expect(w.text('Going back hides 1 newer version and any other changes since. Nothing is deleted. You can undo this.')).to_be_visible()
        self.act('version.add', {'title': 'Other window', 'items': TEXT})
        expect(w.text('Going back hides 2 newer versions and any other changes since. Nothing is deleted. You can undo this.')).to_be_visible()
        w.hit('Go back to this point')
        expect(w.text('Added 1C')).to_be_visible()
        expect(w.text(re.compile('(Undo brings|Open History on the board to bring) it back'))).to_be_visible()
        self.shot(w, 'newer-work')
        w.hit('Stay here')
        w.hit('Go back to this point')
        # something arrives while the question is open, and this window has not heard yet
        address = f'{self.url}/api/boards/{self.id}/at/{point}'
        w.g.route(address, lambda route: route.abort())
        self.act('note.add', {'id': self.v[0], 'text': 'Arrived late'})
        w.hit('Go back anyway')
        expect(w.text(re.compile('changed a moment ago'))).to_be_visible()
        w.g.unroute(address)
        expect(w.text('Added a note to 1A')).to_be_visible(timeout=9000)
        w.hit('Go back anyway')
        expect(w.card('1C')).to_have_count(0)
        w.hit('Undo')
        expect(w.card('1C')).to_have_count(1)
        # a note is newer work too
        w.g.goto(f'{self.url}/#/b/{self.id}')
        before = self.point()
        self.act('note.add', {'id': self.v[0], 'text': 'Another'})
        w = self.window('/past/' + before)
        expect(w.text('Going back hides the changes made since. Nothing is deleted. You can undo this.')).to_be_visible()

    # Writing that is at risk in other ways
    def drafts(self):
        self.board()
        one, two = self.window(), self.window()
        for w, words in ((one, 'From one'), (two, 'From two')):
            w.hit('Add')
            w.field('Title').fill(words)
            w.hit('Add text')
            w.field('Text').fill(words)
        one.hit('Save version')
        expect(one.card('1C')).to_be_visible()
        two.g.reload()
        two.hit('Add')
        expect(two.field('Title')).to_have_value('From two')
        # closed, and opened again in a new window
        two.g.close(run_before_unload=True)
        two.g.wait_for_event('close')
        two = self.window()
        two.hit('Add')
        expect(two.field('Title')).to_have_value('From two')
        # typed while saving
        held = []
        two.g.route('**/act', lambda route: held.append(route))
        two.hit('Save version')
        expect(two.g.locator('[aria-busy=true]')).to_have_count(1)
        two.field('Title').fill('From two, and more')
        held[0].continue_()
        expect(two.card('1D')).to_be_visible()
        two.g.unroute('**/act')
        two.hit('Add')
        expect(two.field('Title')).to_have_value('From two, and more')
        two.hit('Start fresh')
        # no room left in the browser
        two.g.evaluate("Storage.prototype.setItem=()=>{throw new DOMException('full','QuotaExceededError')};0")
        two.field('Title').fill('Too long to keep')
        expect(two.text(re.compile('no room to keep a copy'))).to_be_visible()
        two.hit('Close')
        two.hit('Close')
        two.hit('Add')
        expect(two.field('Title')).to_have_value('Too long to keep')

    def orphaned_note(self):
        self.board()
        note = self.act('note.add', {'id': self.v[0], 'text': 'First'})
        w = self.window()
        w.card('1A').click()
        w.hit('More options')
        w.hit('Note')
        w.field('Note').fill('A new one')
        w.hit('Edit note')
        w.field('Note').fill('First, changed')
        self.act('note.hide', {'id': self.v[0], 'noteId': note})
        w.card('1A').wait_for(state='attached')
        expect(w.g.locator('.card', has_text='1 note')).to_have_count(0)
        w.hit('Close')
        w.card('1A').click()
        w.hit('More options')
        w.hit('Note')
        expect(w.field('Note')).to_have_value('A new one\n\nFirst, changed')

    # 5. A damaged line
    def damaged(self):
        self.board()
        self.act('main.set', {'id': self.v[1]})
        self.undo()
        log = self.lib / self.id / 'events.jsonl'
        lines = log.read_text(encoding='utf-8').split('\n')
        lines[2] = lines[2][:40]
        log.write_text('\n'.join(lines), encoding='utf-8')
        w = self.window()
        expect(w.card('1A')).to_be_visible()
        w.hit('History')
        expect(w.button(re.compile('^Added 1A'))).to_be_visible()
        expect(w.text(re.compile('3 changes could not be read'))).to_be_visible()
        expect(w.text(re.compile('^Line 3'))).to_be_visible()
        self.shot(w, 'damaged')
        w.hit(re.compile('^Started the board'))
        expect(w.button('Back to now')).to_be_visible()

    # 6. A version that goes away
    def combine_gone(self):
        self.board()
        w = self.window('/combine/' + '/'.join(self.v))
        w.hit('Home from 1B')
        self.act('restore', {'to': self.start, 'revision': self.revision})
        expect(w.text(re.compile('1A and 1B are no longer on this board'))).to_be_visible()
        self.shot(w, 'gone')
        self.undo()
        expect(w.button('Home from 1B')).to_have_attribute('aria-pressed', 'true')
        w.hit('Save combined version')
        expect(w.card('2A')).to_be_visible()
        # a save at the same moment says why
        w = self.window('/combine/' + '/'.join(self.v))
        self.context.set_offline(True)
        w.hit('Save combined version')
        expect(w.text(re.compile('local server is running'))).to_be_visible()
        self.context.set_offline(False)

    def review_gone(self):
        self.board()
        w = self.window()
        w.hit('2 to review')
        self.undo()
        expect(w.g.locator('dialog .list-item')).to_have_count(1)
        expect(w.text(re.compile('^1B is no longer on this board'))).to_be_visible()
        self.shot(w, 'review-gone')
        w.hit('Next to review')
        expect(w.g).to_have_url(re.compile('/v/' + self.v[0]))
        w.g.goto(f'{self.url}/#/b/{self.id}')
        expect(w.card('1A')).to_be_visible()
        w.hit('1 to review')
        self.undo()
        expect(w.button('Next to review')).to_be_disabled()
        expect(w.g.locator('dialog').get_by_text('All reviewed')).to_be_visible()

    # 8. A refresh that fails
    def failed_refresh(self):
        self.board()
        w = self.window()
        expect(w.card('1B')).to_be_visible()
        blocked = []
        address = f'{self.url}/api/boards/{self.id}'

        def refuse(route):
            if len(blocked) < 2:
                blocked.append(1)
                route.abort()
            else:
                route.continue_()
        w.g.route(address, refuse)
        self.act('version.add', {'title': 'Late', 'items': TEXT})
        expect(w.card('1C')).to_be_visible(timeout=9000)
        assert len(blocked) == 2

    # Low: the phone layout after turning it with a sheet open
    def turned(self):
        self.board()
        w = self.window('/v/' + self.v[0])
        w.hit('Edit title and summary')
        size = {'width': 1440, 'height': 900} if self.phone else {'width': 390, 'height': 844}
        w.g.set_viewport_size(size)
        w.hit('Close')
        expect(w.g.locator('.mobile-nav')).to_have_count(0 if self.phone else 1)

    # A page that redirects is shown without its code
    def redirects(self):
        self.board(1)
        html = b'<!doctype html><h1>Still here</h1><p><a href="http://example.invalid/x">Out</a><script>if(location.hash!="#x")location.href="http://example.invalid/"</script>'
        item = json.load(urllib.request.urlopen(f'{self.url}/api/boards/{self.id}/files?name=a.html', html))
        calm = json.load(urllib.request.urlopen(f'{self.url}/api/boards/{self.id}/files?name=b.html', html.split(b'<script')[0]))
        w = self.window('/v/' + self.act('version.add', {'items': [item]}))
        expect(w.text(re.compile('tried to go to another address'))).to_be_visible()
        expect(w.g.frame_locator('iframe').get_by_text('Still here')).to_be_visible()
        self.shot(w, 'redirect')
        # A page that leaves at once can be gone before its first word arrives. Lose that word on purpose.
        self.context.add_init_script("let n=0;addEventListener('message',e=>{if(e.data==='studio-here'&&!n++)e.stopImmediatePropagation()},true)")
        w = self.window('/v/' + self.act('version.add', {'items': [item]}))
        expect(w.text(re.compile('tried to go to another address'))).to_be_visible()
        # One on its way out can also still answer once, on a busy computer.
        g = self.context.new_page()
        g.add_init_script("""document.addEventListener('securitypolicyviolation',()=>setTimeout(()=>dispatchEvent(new MessageEvent('message',
            {data:'studio-here',source:document.querySelector('iframe').contentWindow})),500),{once:true})""")
        g.goto(w.g.url)
        expect(g.get_by_text(re.compile('tried to go to another address'))).to_be_visible()
        g.close()
        w = self.window('/v/' + self.act('version.add', {'items': [calm]}))
        if self.phone:
            w.hit('Use this page')
        w.g.frame_locator('iframe').get_by_text('Out').evaluate('a=>a.click()')
        expect(w.text(re.compile('goes to the internet and wasn’t opened'))).to_be_visible()
        expect(w.g.frame_locator('iframe').get_by_text('Still here')).to_be_visible()

    def run(self):
        failed = []
        for step in (self.unsaved_back, self.unsaved_reload, self.next_round, self.back_over_newer, self.drafts, self.orphaned_note, self.damaged,
                     self.combine_gone, self.review_gone, self.failed_refresh, self.turned, self.redirects):
            self.errors = []
            self.context = self.browser.new_context(viewport={'width': self.width, 'height': self.height}, has_touch=self.phone, is_mobile=self.phone)
            try:
                step()
                assert not self.errors, self.errors
                print(self.width, 'pass', step.__name__, flush=True)
            except Exception as error:
                failed.append(step.__name__)
                print(self.width, 'FAIL', step.__name__, str(error).split('\n')[0][:200], flush=True)
                if ROOT == HERE:
                    print(traceback.format_exc(limit=-2)[-1800:])
            self.context.close()
        return failed


def main(size):
    lib = Path(tempfile.mkdtemp(prefix='studio-windows-')) / 'library'
    port = 4981 + size[0] % 100 + 30 * (ROOT != HERE)
    server = subprocess.Popen(['node', str(ROOT / 'server.mjs'), '--library', str(lib), '--port', str(port)],
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
    try:
        url = server.stdout.readline().split()[-1]
        with sync_playwright() as p:
            browser = p.chromium.launch(channel='chrome')
            return Check(browser, url, lib, *size).run()
    finally:
        server.terminate()


if __name__ == '__main__':
    with ThreadPoolExecutor(2) as pool:
        if any(list(pool.map(main, [(1440, 900), (390, 844)]))):
            raise SystemExit('Some steps failed.')
    print('Every step passed.')
