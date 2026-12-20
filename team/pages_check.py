"""Run with python team/pages_check.py. The temporary board stays in the system temp folder."""
from pathlib import Path
import json
import subprocess
import tempfile
from playwright.sync_api import sync_playwright

data = Path(tempfile.mkdtemp(prefix='canvas-team-browser-'))
start = """
import { startTeam } from './team/server.mjs'
const team = await startTeam({ data: process.argv[1], owner: { name:'Owner', email:'owner@example.com' } })
console.log(team.baseURL)
process.stdin.once('end', () => team.close()).resume()
"""
with subprocess.Popen(['node', '--input-type=module', '-e', start, str(data)],
                      cwd=Path(__file__).resolve().parents[1], stdin=subprocess.PIPE,
                      stdout=subprocess.PIPE, text=True) as server, sync_playwright() as playwright:
    origin = server.stdout.readline().strip()
    assert origin.startswith('http://127.0.0.1:')
    browser = playwright.chromium.launch()
    context = browser.new_context()
    api = context.request

    def post(path, body):
        response = api.post(origin + '/api/' + path, headers={'Origin': origin}, data=body)
        assert response.ok, (path, response.status, response.text())
        return response.json()

    post('auth/email-otp/send-verification-otp', {'email': 'owner@example.com'})
    post('auth/sign-in/email-otp', json.loads(next((data / 'outbox').glob('*.json')).read_text()))
    assert context.cookies(origin + '/api/info')[0]['httpOnly']
    board = 'boards/' + post('boards/new/act', {'op': 'board.create', 'args': {'title': 'Test'}})['id']
    css = post(board + '/files?name=style.css', 'h1{color:rgb(11,22,33)}')
    html = post(board + '/files?name=index.html', '<link rel="stylesheet" href="style.css"><h1>Shared page</h1>')
    html['include'] = [css['file']]
    result = post(board + '/act', {'op': 'version.add', 'args': {'items': [html]}})
    url = post(board + '/ticket', {'file': html['file']})['url']
    assert not context.cookies(url)
    page = context.new_page()
    for width in (390, 1440):
        page.set_viewport_size({'width': width, 'height': 850})
        assert page.goto(url).ok
        heading = page.frame_locator('iframe').locator('h1')
        assert heading.inner_text() == 'Shared page'
        assert heading.evaluate('(h) => getComputedStyle(h).color') == 'rgb(11, 22, 33)'
        page.screenshot(path=data / f'{width}.png')
    photo = post(board + '/ticket', {'file': html['file'], 'picture': True})['url']
    assert api.get(photo).body().startswith(b'\x89PNG')
    post(board + '/act', {'op': 'undo', 'revision': result['revision']})
    assert api.get(url).status == api.get(photo).status == 404
    browser.close()
    print(data)
