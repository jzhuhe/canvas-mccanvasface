"""Leaving, coming back and two windows with writing in them, against the real server. Usage: python tests/leaving_check.py"""
import json, re, subprocess, tempfile, threading, urllib.request
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import os
from playwright.sync_api import expect, sync_playwright

os.environ['STUDIO_AI_FAKE'] = '1'

expect.set_options(timeout=15000)  # a busy computer is slow, not broken

ROOT = Path(__file__).resolve().parents[1]


class Elsewhere(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200); self.end_headers(); self.wfile.write(b'elsewhere')

    def log_message(self, *a):
        pass


def check(width, height, port):
    phone, lib = width < 768, Path(tempfile.mkdtemp(prefix='studio-leaving-'))
    web = ThreadingHTTPServer(('127.0.0.1', 0), Elsewhere)
    threading.Thread(target=web.serve_forever, daemon=True).start()
    away = f'http://localhost:{web.server_port}/'
    server = subprocess.Popen(['node', str(ROOT / 'server.mjs'), '--library', str(lib), '--port', str(port)], stdout=subprocess.PIPE, text=True)
    try:
        url = server.stdout.readline().split()[-1]

        def post(path, body):
            data = body if isinstance(body, bytes) else json.dumps(body).encode()
            return json.load(urllib.request.urlopen(urllib.request.Request(url + path, data=data), timeout=30))

        def board(title, *versions):
            id = post('/api/boards/new/act', {'op': 'board.create', 'args': {'title': title}})['id']
            return id, [act(id, 'version.add', title=f'V{n}', items=items) for n, items in enumerate(versions)]

        def act(id, op, **args):
            return post(f'/api/boards/{id}/act', {'op': op, 'args': args})['made']

        text = [{'kind': 'text', 'part': 'Home', 'text': 'Hello'}, {'kind': 'text', 'part': 'Pricing', 'text': 'Free'}]
        with sync_playwright() as p:
            b = p.chromium.launch(channel='chrome')
            c = b.new_context(viewport={'width': width, 'height': height}, has_touch=phone, is_mobile=phone)
            c.set_default_timeout(8000)
            hit = lambda g, name, **k: g.get_by_role('button', name=name, exact=isinstance(name, str), **k).first.click()
            title = lambda g: g.get_by_label('Title', exact=True)

            # two windows, both with Add open: both come back, one at a time
            id, _ = board('Two windows', text)
            one, two = c.new_page(), c.new_page()
            for g, words in ((one, 'ONE'), (two, 'TWO')):
                g.on('dialog', lambda d: d.accept())
                g.goto(f'{url}/#/b/{id}')
                hit(g, 'Add')
                title(g).fill(words)
            one.close(run_before_unload=True)
            two.wait_for_timeout(500)
            two.reload()
            hit(two, 'Add')
            expect(title(two)).to_have_value('TWO')
            two.close(run_before_unload=True)
            g = c.new_page()
            g.wait_for_timeout(500)
            g.goto(f'{url}/#/b/{id}')
            found = []
            for _ in range(2):
                hit(g, 'Add')
                found.append(title(g).input_value())
                hit(g, 'Add text')
                g.get_by_label('Text', exact=True).last.fill('x')
                hit(g, 'Save version')
                expect(g.locator('dialog')).to_have_count(0)
            assert sorted(found) == ['ONE', 'TWO'], found
            hit(g, 'Add')
            expect(title(g)).to_have_value('')

            # undo in another window: the advice has to be right
            id, (a, v) = board('Advice', text, text)
            g.goto(f'{url}/#/b/{id}')
            expect(g.locator('.card')).to_have_count(2)
            last = post(f'/api/boards/{id}/act', {'op': 'version.status', 'args': {'ids': [a], 'status': 'picked'}})
            post(f'/api/boards/{id}/act', {'op': 'undo', 'args': {'revision': last['revision']}})
            last = json.load(urllib.request.urlopen(f'{url}/api/boards/{id}'))
            post(f'/api/boards/{id}/act', {'op': 'undo', 'args': {'revision': last['revision']}})
            expect(g.get_by_text('1B is no longer on this board. Open History on the board to bring it back.')).to_be_visible()

            # the part a note is on stays chosen
            g.goto(f'{url}/#/b/{id}/v/{a}')
            hit(g, 'More options')
            hit(g, 'Note')
            g.get_by_label('Note on', exact=True).select_option(label='Pricing')
            hit(g, 'Best colour')
            expect(g.get_by_role('dialog').get_by_text(re.compile('^Pricing, You'))).to_have_count(1)
            hit(g, 'Best layout')
            expect(g.get_by_role('dialog').get_by_text(re.compile('^Pricing, You'))).to_have_count(2)

            # a slow save, then leaving at once: saved is saved
            id, _ = board('Slow', text)
            g.goto(f'{url}/#/b/{id}')
            hit(g, 'Add')
            title(g).fill('Slow one')
            hit(g, 'Add text')
            g.get_by_label('Text', exact=True).last.fill('x')
            g.evaluate("(()=>{const f=window.fetch;window.fetch=async(u,o)=>{if(String(u).endsWith('/act')) await new Promise(r=>setTimeout(r,1200));return f(u,o)}})()")
            hit(g, 'Save version')
            g.evaluate("location.hash='#/'")  # The app asks once, because the save is not through yet
            expect(g.get_by_text(re.compile('isn’t saved yet'))).to_be_visible()
            g.evaluate("location.hash='#/'")
            expect(g.locator('.tile').first).to_be_visible()
            g.evaluate(f"location.hash='#/b/{id}'")
            expect(g.locator('.card')).to_have_count(2)
            hit(g, 'Add')
            expect(title(g)).to_have_value('')

            # pages: clearing with null, and going elsewhere once the internet is allowed
            id, _ = board('Pages')
            page = f'<p id=a>old</p><a id=go href="{away}">elsewhere</a><script>a.innerHTML=null</script>'.encode()
            jump = f'<h1>Jumper</h1><script>location.href="{away}"</script>'.encode()
            vs = [act(id, 'version.add', items=[post(f'/api/boards/{id}/files?name=p{n}.html&type=text/html', x)]) for n, x in enumerate((page, jump))]
            g.goto(f'{url}/#/b/{id}/v/{vs[0]}')
            inside = g.frame_locator('iframe')
            expect(inside.locator('#a')).to_have_text('')
            hit(g, 'Let it use the internet')
            if phone:
                hit(g, 'Use this page')
            g.wait_for_timeout(3300)
            inside.locator('#go').click()
            expect(g.get_by_text('That goes to another address. The saved page is still open.')).to_be_visible()
            expect(inside.locator('#go')).to_be_visible()
            g.goto(f'{url}/#/b/{id}/v/{vs[1]}')
            expect(g.get_by_text(re.compile('Showing the page without its code'))).to_be_visible()
            hit(g, 'Let it use the internet')
            expect(g.get_by_text(re.compile('This page sends itself to another address'))).to_be_visible()
            expect(inside.locator('h1')).to_have_text('Jumper')
            b.close()
        return f'{width}: every step passed'
    finally:
        server.terminate()


if __name__ == '__main__':
    with ThreadPoolExecutor(2) as pool:
        for line in pool.map(lambda a: check(*a), [(1440, 900, 4891), (390, 844, 4901)]):
            print(line)
