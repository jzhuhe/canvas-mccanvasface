"""Use Canvas McCanvasFace the way a person does, against the real server and real files. Usage: python tests/real_check.py"""
import pathlib
import re
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor

import os
from playwright.sync_api import expect, sync_playwright

os.environ['STUDIO_AI_FAKE'] = '1'

expect.set_options(timeout=15000)  # a busy computer is slow, not broken

ROOT = pathlib.Path(__file__).resolve().parent.parent
PAGE = '<!doctype html><title>{0}</title><body style="margin:0;background:{1};font:60px Arial"><h1>{0}</h1><img src="data:,"><script>document.body.append("drawn by script")</script>'


def cli(lib, *args):
    out = subprocess.run(['node', str(ROOT / 'studio.mjs'), '--library', str(lib), *map(str, args)], capture_output=True, text=True, encoding='utf-8')
    assert out.returncode == 0, out.stderr
    return out.stdout


def check(width, height, port):
    phone = width < 768
    home = pathlib.Path(tempfile.mkdtemp(prefix='studio-real-'))
    lib = home / 'my library'
    for name, colour in (('one', '#fc6'), ('two', '#6cf'), ('three', '#9e9')):
        (home / name).mkdir()
        (home / name / 'index.html').write_text(PAGE.format(name, colour), encoding='utf-8')
    (home / 'words.md').write_text('# Hello\n\nWe open at seven.', encoding='utf-8')
    server = subprocess.Popen(['node', str(ROOT / 'server.mjs'), '--library', str(lib), '--port', str(port)], stdout=subprocess.PIPE, text=True)
    try:
        url = server.stdout.readline().split()[-1]
        with sync_playwright() as p:
            b = p.chromium.launch(channel='chrome')
            c = b.new_context(viewport={'width': width, 'height': height}, has_touch=phone, is_mobile=phone)
            g, errors = c.new_page(), []
            g.set_default_timeout(8000)
            g.on('pageerror', lambda e: errors.append(str(e)))
            g.on('dialog', lambda d: (errors.append('pop-up: ' + d.message), d.dismiss()))
            button = lambda name: g.get_by_role('button', name=name, exact=isinstance(name, str))
            card = lambda label: g.locator(f'.card[aria-label^="{label} "]')
            hit = lambda x: (button(x) if isinstance(x, (str, re.Pattern)) else x).click()

            g.goto(url)
            hit('New board')
            g.get_by_label('Board name', exact=True).fill('Café "über" board')
            hit('Create board')
            for name in ('one', 'two'):
                hit(button('Add').first)
                with g.expect_file_chooser() as f:
                    hit('Add files')
                f.value.set_files([home / name / 'index.html', home / 'words.md'])
                expect(g.get_by_label('Part name', exact=True)).to_have_count(2)
                expect(g.get_by_label('Part name', exact=True).first).to_have_value('Home')
                g.get_by_label('Title', exact=True).fill(name)
                hit('Save version')
            expect(card('1B')).to_be_visible()
            board = g.url.split('/b/')[1]
            expect(card('1A').locator('img')).to_have_count(1, timeout=30000)  # a true picture of the page
            assert card('1A').locator('img').evaluate("x=>x.src.startsWith('blob:')"), 'the card must show a real picture'

            # ask, answer from the command line, watch it arrive
            hit(card('1A'))
            hit('Refine')
            # On the board, Refine opens the card full size with its changes box ready. Refine there asks the AI.
            expect(g.get_by_label('Changes for the next version', exact=True)).to_be_focused()
            hit('Refine')
            g.get_by_label('How many versions', exact=True).select_option('1')
            g.get_by_label('What to change', exact=True).fill('Make it green')
            hit('Create versions')
            expect(g.get_by_text('No AI is listening. Copy this for your AI.')).to_have_count(1)
            request = re.search(r'\br-\w+', cli(lib, 'requests', board)).group()
            expect(g.get_by_text('Waiting for your AI', exact=True)).to_have_count(1, timeout=8000)
            cli(lib, 'add', board, home / 'three', home / 'words.md', '--title', 'three', '--request', request, '--by', 'Claude Code')
            expect(card('2A')).to_be_in_viewport()
            assert 'Picked' not in card('1A').get_attribute('aria-label')

            # undo on the saved board, then again
            hit(card('1B'))
            hit('Drop')
            expect(card('1B')).to_contain_text('Dropped')
            hit('Undo')
            expect(card('1B')).not_to_contain_text('Dropped')
            expect(g.get_by_text('Undid: dropped 1B')).to_be_visible()
            hit(card('1B'))
            hit('Drop')
            hit(re.compile(r'^Dropped \('))
            expect(card('1B')).to_have_count(0)
            g.reload()
            expect(card('1A')).to_be_visible()
            expect(card('1B')).to_have_count(0)
            hit(re.compile(r'^Dropped \('))
            expect(card('1B')).to_be_visible()

            # combine two real pages
            g.goto(url + '/#/b/' + board)
            hit(card('1A'))
            hit('More options')
            hit('Combine with')
            hit(card('2A'))
            hit('Home from 2A')
            hit('Both words')
            hit('Save combined version')
            expect(card('3A')).to_contain_text('From 1A and 2A')
            hit(card('3A'))
            hit(card('3A'))
            expect(g.frame_locator('iframe').first.get_by_text('drawn by script')).to_be_attached()
            # The same local API works in the app but is unreachable from saved work.
            assert g.evaluate("async () => (await fetch('/api/ai')).ok")
            saved = g.locator('iframe').first.element_handle().content_frame()
            blocked = saved.evaluate("""async () => {
              const routes = [['GET', ''], ['PUT', '/limit'], ...['claude','openrouter'].flatMap(id =>
                [['PUT','/'+id+'/key'], ['DELETE','/'+id+'/key']])]
              return Promise.all(routes.map(async ([method, path]) => {
                try { return (await fetch('/api/ai' + path, {method})).status === 403 }
                catch { return true }
              }))
            }""")
            assert all(blocked), blocked
            hit('More options')
            hit('Note')
            g.get_by_label('Note', exact=True).fill('Best one yet')
            hit('Add note')
            expect(g.get_by_text('Best one yet', exact=True)).to_be_visible()
            hit('Close')
            hit('More options')
            hit('Make main')
            expect(card('3A') if g.locator('.card').count() else g.locator('.screen')).to_be_visible()
            g.goto(url + '/#/b/' + board)
            expect(card('3A')).to_contain_text('Main')
            assert 'Best one yet' in cli(lib, 'show', board)

            # go back in history, then undo that
            hit('History')
            hit(g.locator('.list-item').filter(has_text='Added 1B').first)
            expect(g.get_by_text(re.compile('^Viewing the board from'))).to_be_visible()
            hit('Go back to this point')
            expect(card('3A')).to_have_count(0)
            hit('Undo')
            expect(card('3A')).to_be_visible()
            g.screenshot(path=str(ROOT / f'tests/shots/real-{width}.png'))
            assert not errors, errors
            b.close()
        return f'{width}: every step passed'
    finally:
        server.terminate()


if __name__ == '__main__':
    with ThreadPoolExecutor(2) as pool:
        for line in pool.map(lambda a: check(*a), [(1440, 900, 4841), (390, 844, 4851)]):
            print(line)
