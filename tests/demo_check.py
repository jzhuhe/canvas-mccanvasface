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
  const {pathname,searchParams}=new URL(req.url,'http://127.0.0.1')
  if(pathname==='/authorize') {
    const callback=new URL(searchParams.get('redirect_uri'))
    callback.searchParams.set('code','local-code')
    callback.searchParams.set('state',searchParams.get('state'))
    return res.writeHead(302,{Location:callback.href}).end()
  }
  if(pathname==='/token') return res.end(JSON.stringify({access_token:'local-access'}))
  if(pathname==='/userinfo') return res.end(JSON.stringify({email_verified:true,email:'demo@example.org'}))
  if(req.url==='/models') return res.end(JSON.stringify({data:[
    {id:'sample',name:'Sample Writer',max_completion_tokens:16000,pricing:{prompt:'0',completion:'0',request:'1'}}
  ]}))
  if(req.url!=='/chat/completions') return res.writeHead(404).end()
  const content=JSON.stringify({results:[{title:'Demo result',files:[
    {name:'index.html',text:'<style>body{margin:0;min-height:100vh;background:#112233;color:white}</style><h1>Finished page</h1><form action="/offline-check"><button>Submit form</button></form>'}
  ]}]})
  res.writeHead(200,{'content-type':'text/event-stream'})
  const reply={choices:[{delta:{content},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1,cost:0.92}}
  res.end('data: '+JSON.stringify(reply)+'\n\ndata: [DONE]\n\n')
})
mock.listen(0,'127.0.0.1')
await once(mock,'listening')
const server=await startTeam({data:process.argv[1],demo:{models:['sample'],proxyHeader:'',
  googleURL:'http://127.0.0.1:'+mock.address().port,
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
    expect(page.get_by_text('We sent a code to ' + email, exact=False)).to_be_visible()
    field(page, 'Code').fill('0000000')
    press(page, button(page.locator('dialog'), 'Sign in'))
    alert = page.locator('form [role=alert]')
    expect(alert).to_contain_text('Check the code')
    assert alert.evaluate('e=>getComputedStyle(e).color!==getComputedStyle(e.parentNode).color')
    messages = [json.loads(path.read_text()) for path in (data / 'outbox').glob('*.json')]
    field(page, 'Code').fill(next(m['otp'] for m in messages if m['email'] == email))
    press(page, button(page.locator('dialog'), 'Sign in'))


def links(page, scope, exhausted=False):
    contact = scope.get_by_role('link', name='Get in touch')
    custom = page.viewport_size['width'] == 390
    if custom:
        expect(contact).to_have_attribute('href', 'https://example.org/contact')
    elif exhausted:
        expect(contact).to_have_attribute('href', 'https://www.linkedin.com/in/jason-zhu-he/')
    else:
        expect(contact).to_have_count(0)
    if exhausted:
        expect(scope.get_by_text('Research preview exhausted. Clone it yourself:', exact=True)).to_be_visible()
        repo = 'https://example.org/repo' if custom else 'https://github.com/jzhuhe/canvas-mccanvasface'
        expect(scope.locator(f'a[href="{repo}"]')).to_be_visible()


def check(page, data, url):
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    blocked = []
    page.context.route('**/offline-check*', lambda route: (blocked.append(route.request.url), route.abort()))
    # Exercise email copy while still delivering to the local outbox.
    def email_mode(route):
        response = route.fetch()
        route.fulfill(response=response, body=response.text().replace('team.js?demo', 'team.js?demo&email'))
    page.route(url.rstrip('/') + '/', email_mode)
    page.goto(url)
    expect(page.locator('.library')).to_contain_text('Keep every version of what you make with AI on one board')
    expect(button(page, 'Coffee bar website')).to_be_visible()
    links(page, page)
    page.screenshot(path=str(data.parent / 'library.png'))
    press(page, 'Coffee bar website')
    press(page, 'Fit')
    sample = card(page, 'Morning hills')
    for action in ('Add', 'Drop', 'Refine', 'Export'):
        if action == 'Drop':
            press(page, sample)
        press(page, button(page, action))
        expect(page.locator('dialog[open]')).to_have_count(1)
        expect(button(page, 'Sign in with Google')).to_be_visible()
        expect(button(page, 'Send code')).to_be_visible()
        page.screenshot(path=str(data.parent / 'signin.png'))
        press(page, 'Close')
    press(page, sample)
    expect(button(page, 'Back to board')).to_be_visible()
    press(page, 'Home')
    expect(page.frame_locator('iframe').get_by_text('Daybreak Coffee Bar', exact=True)).to_be_visible()
    page.screenshot(path=str(data.parent / 'viewer.png'))
    press(page, 'Back to board')
    press(page, 'All boards')
    with sqlite3.connect(data / 'team.sqlite') as db:
        assert db.execute('SELECT count(*) FROM people').fetchone()[0] == 0
    email = 'demo@example.org'
    press(page, 'Coffee bar website')
    press(page, sample)
    press(page, button(page, 'Refine'))
    signup(page, data, email)
    expect(field(page, 'Changes for the next version')).to_be_focused()
    assert '/v/v1a' in page.url and '/coffee/' not in page.url
    press(page, 'Back to board')
    press(page, 'All boards')
    # The board screen has a button with the board's name too, so wait for the list itself.
    expect(page.locator('.library')).to_be_visible()
    expect(button(page, 'Coffee bar website')).to_be_visible()
    page.goto(url.rstrip('/') + '/#/b/coffee')
    expect(page.locator('.library')).to_have_count(0)
    expect(sample).to_be_visible()
    expect(page.get_by_text('not found', exact=False)).to_have_count(0)
    assert '/coffee' not in page.evaluate('location.href')
    press(page, 'All boards')
    press(page, 'Demo Tester')
    expect(page.get_by_text('AI is switched off right now', exact=False)).to_be_visible()
    press(page, 'Close')
    for args in (['limit', '200'], ['on']):
        subprocess.run(['node', 'team/admin.mjs', '--data', str(data), *args], cwd=ROOT, check=True)
    press(page, 'New board')
    field(page, 'Board name').fill('Trial')
    press(page, 'Create board')
    add(page, 'First idea')
    press(page, card(page, 'First idea'))
    expect(button(page, 'Refine')).to_have_text('Refine')
    press(page, button(page, 'Refine'))
    expect(field(page, 'Changes for the next version')).to_be_focused()
    press(page, button(page, 'Refine'))
    expect(field(page, 'Model').locator('option')).to_have_text('Sample Writer')
    field(page, 'How many versions').select_option('1')
    field(page, 'What to change').fill('Make a page')
    expect(page.get_by_text('$1.00 left', exact=False)).to_be_visible()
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
    press(page, button(page, 'Refine'))
    links(page, page.locator('dialog[open]'), exhausted=True)
    page.screenshot(path=str(data.parent / 'exhausted.png'))
    press(page, 'Close')
    press(page, 'More options')
    press(page, 'Report')
    field(page, 'Reason').fill('Test report')
    press(page, 'Send report')
    expect(page.get_by_text('Report saved.')).to_be_visible()
    press(page, 'Close report')
    press(page, 'All boards')
    with page.expect_download() as event:
        press(page, button(page.locator('.stack').filter(has=button(page, 'Trial')).last, 'Download board'))
    with zipfile.ZipFile(event.value.path()) as archive:
        assert archive.testzip() is None
        assert b'First idea' in archive.read('board.json')
        assert any(b'Finished page' in archive.read(p) for p in archive.namelist() if p.endswith('.html'))
    press(page, 'Demo Tester')
    links(page, page.locator('dialog[open]'), exhausted=True)
    press(page, 'Sign out')
    press(page, 'Sign in')
    page.get_by_role('checkbox').check()
    press(page, 'Sign in with Google')
    expect(button(page, 'Trial')).to_be_visible()
    press(page, 'Demo Tester')
    links(page, page.locator('dialog[open]'), exhausted=True)
    messages = [json.loads(path.read_text()) for path in (data / 'outbox').glob('*.json')]
    [notice] = [m for m in messages if m['email'] == 'owner@example.org']
    assert notice['text'].splitlines()[0] == 'New sign-up: 1 of 200'
    assert email not in notice['text'] and 'Demo Tester' not in notice['text']
    press(page, 'Delete my account')
    field(page, 'Type your email').fill(email)
    press(page, 'Delete permanently')
    expect(button(page, 'Sign in')).to_be_visible()
    with sqlite3.connect(data / 'team.sqlite') as db:
        assert db.execute('SELECT count(*) FROM people').fetchone()[0] == 0
        db.execute('UPDATE demo SET confirmed=200')
    expect(page.get_by_text('Your account was deleted.')).to_be_visible()
    page.reload()
    expect(page.locator('.library')).to_contain_text('The demo is full')
    expect(page.get_by_text('Your account was deleted.')).to_have_count(0)
    expect(page.get_by_role('link', name='Clone it yourself')).to_be_visible()
    press(page, 'Sign in')
    panel = page.locator('dialog[open]')
    expect(panel).to_contain_text('The demo is full')
    expect(panel.get_by_role('link', name='Clone it yourself')).to_be_visible()
    expect(button(panel, 'Sign in with Google')).to_be_visible()
    expect(button(panel, 'Send code')).to_be_visible()
    press(page, button(panel, 'Join the waiting list'))
    field(page, 'Email').fill('waiting@example.org')
    expect(panel.get_by_role('heading', name='The demo is full')).to_be_visible()
    page.get_by_role('checkbox').check()
    press(page, button(panel, 'Join the waiting list'))
    expect(page.get_by_text('You’re on the waiting list.')).to_be_visible()
    page.route('**/api/info', lambda route: route.fulfill(status=429, json={
        'error': 'Too many requests. Wait a minute and try again.'}))
    page.reload()
    expect(page.get_by_role('alert')).to_have_text('Too many requests. Wait a minute and try again.')
    assert not blocked, blocked
    assert not errors, errors


def main():
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome')
        for width in [int(w) for w in sys.argv[1:]] or (390, 1440):
            root = Path(tempfile.mkdtemp(prefix='canvas-public-check-'))
            data, key = root / 'data', root / 'mock'
            key.write_text('pretend-local-test-only')
            env = {k: v for k, v in os.environ.items() if not k.startswith('STUDIO_DEMO_')}
            env.update(STUDIO_DEMO_KEY_FILE=str(key), STUDIO_DEMO_GOOGLE_ID='pretend-client',
                       STUDIO_DEMO_GOOGLE_SECRET='pretend-secret', STUDIO_DEMO_OWNER_EMAIL='owner@example.org')
            if width == 390:
                env.update(STUDIO_DEMO_CONTACT_URL='https://example.org/contact',
                           STUDIO_DEMO_REPO_URL='https://example.org/repo')
            server = subprocess.Popen(['node', '--input-type=module', '-e', SERVER, str(data)],
                                      cwd=ROOT, stdout=subprocess.PIPE, text=True,
                                      env=env)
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
