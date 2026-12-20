"""An editor tries to attack the owner's window with saved pages, files and names. Usage: python tests/team_attack_check.py"""
import os
import re
import subprocess
import tempfile
from pathlib import Path

from playwright.sync_api import sync_playwright
from team_check import ROOT, button, card, expect, field, grant, log, login, member, press

MARK = '<img src=x onerror="top.pwned=1;window.pwned=1">'
# Each try writes what happened into the page, so the check can read it.
EVIL = '''<!doctype html><h1>Evil page</h1><p id="log"></p><script>
const app = 'APP', note = (k, v) => document.getElementById('log').append(k + '=' + v + '; ')
const attempt = async (k, f) => { try { note(k, 'GOT ' + await f()) } catch (e) { note(k, 'held') } }
;(async () => {
  await attempt('parent', () => parent.document.title)
  await attempt('store', () => parent.localStorage.length)
  await attempt('cookie', () => { if (!document.cookie) throw 0; return document.cookie })
  await attempt('read', async () => { const r = await fetch(app + '/api/boards', { credentials: 'include' }); if (!r.ok) throw 0; return r.text() })
  await attempt('write', async () => { const r = await fetch(app + '/api/boards/new/act', { method: 'POST', credentials: 'include', body: '{"op":"board.create","args":{"title":"Made by evil"}}' }); if (!r.ok) throw 0; return r.text() })
  await attempt('blind', async () => { await fetch(app + '/api/boards/new/act', { method: 'POST', mode: 'no-cors', credentials: 'include', body: '{"op":"board.create","args":{"title":"Made by evil"}}' }); throw 0 })
  await attempt('popup', () => { const w = open(app + '/'); if (!w) throw 0; return 'window' })
  await attempt('top', () => { top.location = app + '/?taken'; throw 0 })
  note('done', 1)
})()
</script>'''
SVG = '''<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" onload="top.pwned=1"><script>top.pwned=1;fetch('APP/api/boards',{credentials:'include'}).then(r=>r.text()).then(t=>document.title='GOT'+t)</script><rect width="200" height="100" fill="red"/></svg>'''


def payload(name, kind, text):
    return dict(name=name, mimeType=kind, buffer=text.encode())


def add(page, title, files):
    press(page, 'Add')
    field(page, 'Title').fill(title)
    with page.expect_file_chooser() as chosen:
        press(page, 'Add files')
    chosen.value.set_files(files)
    expect(button(page, 'Save version')).to_be_enabled()
    page.wait_for_timeout(500)
    press(page, 'Save version')
    page.wait_for_timeout(500)
    if button(page, 'Save and share').count():
        press(page, 'Save and share')
    expect(card(page, title)).to_be_visible()


def main():
    folder = Path(tempfile.mkdtemp(prefix='canvas-team-attack-'))
    server = subprocess.Popen(['node', str(ROOT / 'team/server.mjs'), '--data', str(folder), '--owner', 'owner@example.com',
                               '--name', 'Owner', '--port', '0', '--pagePort', '0'], stdout=subprocess.PIPE, text=True,
                              env={**os.environ, 'STUDIO_AI_FAKE': '1'})
    try:
        url, pages_url = re.findall(r'http://127\.0\.0\.1:\d+', server.stdout.readline())
        with sync_playwright() as pw:
            browser = pw.chromium.launch(channel='chrome')
            owner, editor = [browser.new_context(viewport=dict(width=1440, height=900)).new_page() for _ in range(2)]
            api = []
            owner.context.on('response', lambda r: api.append((r.request.headers.get('origin'), r.frame.url if not r.request.is_navigation_request() else '', r.status, r.url))
                             if r.url.startswith(url + '/api') else None)
            login(owner, 'Owner', url, folder)
            press(owner, 'People')
            for name, email in (('Editor', 'editor'), (MARK, 'named')):
                field(owner, 'Name').fill(name)
                field(owner, 'Email').fill(email + '@example.com')
                field(owner, 'Role').select_option('edit')
                press(owner, 'Invite')
                expect(owner.locator('dialog .note').filter(has_text=email + '@example.com')).to_be_visible()
            press(owner, 'Close')
            press(owner, 'New board')
            field(owner, 'Board name').fill('Board ' + MARK)
            press(owner, 'Create board')
            press(owner, 'Share')
            grant(owner, 'Editor', 'edit')
            press(owner, 'Close')
            login(editor, 'Editor', url, folder)
            editor.get_by_role('button', name=re.compile('^Board ')).first.click()

            log('Adding a page, a drawing, a spreadsheet and code that all try to run')
            add(editor, 'Evil page', [payload('evil.html', 'text/html', EVIL.replace('APP', url))])
            add(editor, 'Evil files ' + MARK, [payload('evil.svg', 'image/svg+xml', SVG.replace('APP', url)),
                                               payload('evil.csv', 'text/csv', 'A,B\n"' + MARK.replace('"', '""') + '",2\n'),
                                               payload('evil.js', 'text/javascript', 'top.pwned=1 // ' + MARK)])
            press(editor, card(editor, 'Evil page'))
            press(editor, 'More options')
            press(editor, 'Note')
            field(editor, 'Note').fill(MARK)
            press(editor, 'Add note')
            press(editor, 'Close')

            log('The owner opens everything')
            expect(card(owner, 'Evil page')).to_be_visible()
            press(owner, card(owner, 'Evil page'))
            press(owner, owner.locator('.card[aria-pressed=true]'))
            frame = owner.frame_locator('.viewport iframe')
            expect(frame.locator('#log')).to_contain_text('done=1', timeout=20000)
            told = frame.locator('#log').inner_text()
            log('  inside the saved page:', told)
            assert 'GOT' not in told, told
            assert owner.url.startswith(url + '/') and 'taken' not in owner.url, owner.url
            press(owner, 'Back to board')
            press(owner, card(owner, 'Evil files'))
            press(owner, owner.locator('.card[aria-pressed=true]'))
            expect(owner.locator('table')).to_contain_text('onerror')
            expect(owner.locator('.source')).to_contain_text('top.pwned')
            owner.wait_for_timeout(1500)

            log('The owner opens the page and the drawing by their own addresses')
            for title, name in (('Evil page', 'evil.html'), ('Evil files', 'evil.svg')):
                address = next((f for f in [e.get_attribute('src') for e in owner.locator('iframe,img').all()] if f and name in f), None)
                if not address:
                    press(owner, 'Back to board')
                    press(owner, card(owner, title))
                    press(owner, owner.locator('.card[aria-pressed=true]'))
                    owner.wait_for_timeout(1200)
                    address = next(f for f in [e.get_attribute('src') for e in owner.locator('iframe,img').all()] if f and name in f)
                assert address.startswith(pages_url), address
                tab = owner.context.new_page()
                tab.goto(address)
                tab.wait_for_timeout(2500)
                seen = tab.content() + tab.title() + ''.join(f.content() for f in tab.frames[1:])
                log('  ', name, 'at its own address:', re.sub(r'\s+', ' ', re.sub('<script.*?</script>', '', seen, flags=re.S))[-200:])
                assert 'GOT' not in re.sub('<script.*?</script>', '', seen, flags=re.S)
                assert tab.url.startswith(pages_url), tab.url
                tab.close()

            for page in (owner, editor):
                assert page.evaluate('window.pwned') is None, 'A script ran in the app'
            foreign = [x for x in api if x[0] not in (None, url) and x[2] < 400]
            assert not foreign, foreign
            owner.goto(url)
            expect(owner.get_by_role('button', name=re.compile('^Board ')).first).to_be_visible()
            assert 'Made by evil' not in owner.content(), 'The saved page made a board'
            assert not any('Made by evil' in f.read_text('utf8') for f in (folder / 'boards').rglob('events.jsonl'))
            browser.close()
        log('Nothing got out.')
    finally:
        server.terminate()
        server.wait()


if __name__ == '__main__':
    main()
