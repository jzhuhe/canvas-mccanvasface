"""Exercise the public demo at both widths, using only temporary data and loopback."""
import io
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

from PIL import Image
from playwright.sync_api import expect, sync_playwright
from team_check import ROOT, add, button, card, field, press

SERVER = r"""
import {createServer} from 'node:http'
import {once} from 'node:events'
import {startTeam} from './team/server.mjs'
const mock=createServer((req,res)=>{
  req.resume()
  if(req.url==='/models') return res.end(JSON.stringify({data:[
    {id:'sample',max_completion_tokens:16000,pricing:{prompt:'0',completion:'0',request:'5'}}
  ]}))
  if(req.url!=='/chat/completions') return res.writeHead(404).end()
  const content=JSON.stringify({results:[{title:'Demo result',files:[
    {name:'index.html',text:'<style>body{margin:0;min-height:100vh;background:#112233;color:white}</style><h1>Finished page</h1><form action="/offline-check"><button>Submit form</button></form>'}
  ]}]})
  res.writeHead(200,{'content-type':'text/event-stream'})
  const reply={choices:[{delta:{content},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1,cost:5}}
  res.end('data: '+JSON.stringify(reply)+'\n\ndata: [DONE]\n\n')
})
mock.listen(0,'127.0.0.1')
await once(mock,'listening')
const server=await startTeam({data:process.argv[1],demo:{models:['sample'],proxyHeader:'',
  baseURL:'http://127.0.0.1:'+mock.address().port}})
console.log(server.baseURL)
"""


def signup(page, data, email):
    field(page, 'Email').fill(email)
    field(page, 'Name').fill('Demo Tester')
    for name in ('terms', 'privacy notice'):
        expect(page.get_by_role('link', name=name)).to_be_visible()
    page.get_by_role('checkbox').check()
    press(page, 'Send code')
    expect(field(page, 'Code')).to_be_visible()
    messages = [json.loads(path.read_text()) for path in (data / 'outbox').glob('*.json')]
    field(page, 'Code').fill(next(m['otp'] for m in messages if m['email'] == email))
    press(page, 'Sign in')


def check(page, data, url):
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    blocked = []
    page.context.route('**/offline-check*', lambda route: (blocked.append(route.request.url), route.abort()))
    page.goto(url)
    email = 'demo@example.org'
    signup(page, data, email)
    press(page, 'Demo Tester')
    expect(page.get_by_text('AI is switched off right now', exact=False)).to_be_visible()
    press(page, 'Close')
    for args in (['limit', '10'], ['on']):
        subprocess.run(['node', 'team/admin.mjs', '--data', str(data), *args], cwd=ROOT, check=True)
    press(page, 'New board')
    field(page, 'Board name').fill('Trial')
    press(page, 'Create board')
    add(page, 'First idea')
    press(page, card(page, 'First idea'))
    press(page, 'Refine')
    field(page, 'How many versions').select_option('1')
    field(page, 'What to change').fill('Make a page')
    expect(page.get_by_text('$5.00 left', exact=False)).to_be_visible()
    press(page, 'Create versions')
    expect(card(page, 'Demo result')).to_be_visible()
    still = card(page, 'Demo result').locator('.thumb')
    expect(still.locator('img')).to_be_visible()
    with Image.open(io.BytesIO(still.screenshot())) as shot:
        low = shot.convert('RGB').getpixel((shot.width // 2, shot.height * 3 // 4))
    assert low == (17, 34, 51), f'a full-height page must fill its card, not a strip of it: {low}'
    press(page, card(page, 'Demo result'))
    press(page, card(page, 'Demo result'))
    frame = page.frame_locator('iframe')
    expect(frame.get_by_text('Finished page')).to_be_visible()
    before = page.url
    if page.viewport_size['width'] == 390:
        press(page, 'Use this page')
    frame.get_by_role('button', name='Submit form').dispatch_event('click')  # the preview is scaled, so a pointer can miss
    expect(frame.get_by_text('Finished page')).to_be_visible()
    assert page.url == before and len(page.context.pages) == 1
    expect(button(page, 'Let it use the internet')).to_have_count(0)
    press(page, 'Back to board')
    # The version screen has a Report button too, so wait for the board before looking for this one.
    expect(card(page, 'Demo result')).to_be_visible()
    if card(page, 'Demo result').get_attribute('aria-pressed') != 'true':
        press(page, card(page, 'Demo result'))
    press(page, 'More options')
    press(page, 'Report')
    field(page, 'Reason').fill('Test report')
    press(page, 'Send report')
    expect(page.get_by_text('Report saved.')).to_be_visible()
    press(page, 'Close report')
    press(page, 'All boards')
    with page.expect_download() as event:
        press(page, 'Download board')
    with zipfile.ZipFile(event.value.path()) as archive:
        assert archive.testzip() is None
        assert b'First idea' in archive.read('board.json')
        assert any(b'Finished page' in archive.read(p) for p in archive.namelist() if p.endswith('.html'))
    press(page, 'Demo Tester')
    expect(page.get_by_text('Your $5 is used up. Your boards are still here.')).to_be_visible()
    press(page, 'Delete my account')
    field(page, 'Type your email').fill(email)
    press(page, 'Delete permanently')
    expect(button(page, 'Send code')).to_be_visible()
    with sqlite3.connect(data / 'team.sqlite') as db:
        assert db.execute('SELECT count(*) FROM people').fetchone()[0] == 0
        db.execute('UPDATE demo SET confirmed=100')
    signup(page, data, 'waiting@example.org')
    expect(page.get_by_role('heading', name='The demo is full')).to_be_visible()
    page.get_by_role('checkbox').check()
    press(page, 'Join the waiting list')
    expect(page.get_by_text('You’re on the waiting list.')).to_be_visible()
    assert not blocked, blocked
    assert not errors, errors


def main():
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome')
        for width in [int(w) for w in sys.argv[1:]] or (390, 1440):
            root = Path(tempfile.mkdtemp(prefix='canvas-public-check-'))
            data, key = root / 'data', root / 'mock'
            key.write_text('pretend-local-test-only')
            server = subprocess.Popen(['node', '--input-type=module', '-e', SERVER, str(data)],
                                      cwd=ROOT, stdout=subprocess.PIPE, text=True,
                                      env={**os.environ, 'STUDIO_DEMO_KEY_FILE': str(key)})
            page = browser.new_page(viewport=dict(width=width, height=900),
                                    is_mobile=width == 390, has_touch=width == 390)
            try:
                check(page, data, server.stdout.readline().strip())
                print(width, 'passed', root, flush=True)
            except Exception:
                page.screenshot(path=str(root / 'failed.png'))
                raise
            finally:
                page.close()
                server.terminate()
                server.wait()
        browser.close()


if __name__ == '__main__':
    main()
