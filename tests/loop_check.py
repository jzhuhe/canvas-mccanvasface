"""Canvas McCanvasFace paid loop, offline. Run with python tests/loop_check.py."""
import json
import os
import re
import subprocess
import sys
import tempfile
import uuid
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

os.environ['STUDIO_AI_FAKE'] = '1'
ROOT = Path(__file__).resolve().parents[1]
expect.set_options(timeout=20000)


def check(context, url, library, phone):
    key = 'test-' + uuid.uuid4().hex + '-9876'
    errors, sent = [], []
    context.on('weberror', lambda e: errors.append(str(e.error)))

    def inspect(request):
        if key in request.url:
            errors.append('Key in address')
        if key in (request.post_data_buffer or b'').decode('utf-8', 'ignore'):
            sent.append((request.method, request.url))

    context.on('request', inspect)
    g = context.new_page()
    g.set_default_timeout(15000)
    g.goto(url)
    button = lambda name: g.get_by_role('button', name=name, exact=True)
    field = lambda name: g.get_by_label(name, exact=True)
    card = lambda label, page=g: page.locator(f'.card[aria-label^="{label} "]')
    waiting = g.locator('.waiting')

    def press(target):
        if isinstance(target, str):
            target = button(target)
        if phone:
            target.tap()
        else:
            target.click()

    def choose(label, action):
        press('Fit')
        press(card(label))
        if action in ('Pick', 'Note'):
            press('More options')
        press(card(label) if action == 'Open' else action)
        if action == 'Refine':
            # On the board, Refine opens the card full size with its changes box ready. Refine there asks the AI.
            expect(field('Changes for the next version')).to_be_focused()
            press('Refine')

    def no_key():
        for page in context.pages:
            content = page.evaluate("""() => [location.href, document.documentElement.outerHTML,
                Array.from(document.querySelectorAll('input,textarea,select'), e=>e.value),
                {...localStorage}, {...sessionStorage}, document.cookie]""")
            assert key not in json.dumps(content), 'Key in page, draft or storage'
        assert key not in json.dumps(context.storage_state())
        assert sent == [('PUT', url + '/api/ai/openrouter/key')]
        for path in library.rglob('*'):
            if path.is_file():
                assert key.encode() not in path.read_bytes(), 'Key in ' + path.name

    def price():
        expect(g.locator('.ask [role=status]').filter(has_text='Usually about')).to_have_text(
            re.compile(r'Usually about .+, never more than .+'))
        expect(button('Create versions')).to_be_enabled()
        assert g.evaluate('document.documentElement.scrollWidth <= innerWidth')
        assert g.locator('.ask').evaluate('e=>e.scrollWidth<=e.clientWidth')
        assert button('Create versions').evaluate('''(b, phone) => {
            const cost=b.nextElementSibling, edit=cost.nextElementSibling
            return b.previousElementSibling.querySelector('select[aria-label=Model]') &&
                cost.role==='status' && cost.getBoundingClientRect().top>=b.getBoundingClientRect().bottom &&
                edit.textContent==='Edit it myself' && edit.nextElementSibling.textContent==='AI settings' &&
                (!phone || b.offsetWidth===b.previousElementSibling.offsetWidth)
        }''', phone)

    def submit(text, count='1', double=False):
        field('How many versions').select_option(count)
        field('What to change').fill(text)
        price()
        if double:
            button('Create versions').evaluate('b=>{b.click();b.click()}')
        else:
            press('Create versions')
        expect(g.locator('dialog[open]')).to_have_count(0)

    press('Connect an AI')
    expect(field('Service')).to_have_value('openrouter')
    assert field('Service').locator('option').all_text_contents() == ['OpenRouter', 'Claude']
    box = field('OpenRouter key')
    expect(box).to_have_attribute('autocomplete', 'new-password')
    expect(box).to_have_attribute('type', 'password')
    box.fill(key)
    press('Save key')
    expect(box).to_have_count(0)
    expect(g.locator('.ai-settings')).to_contain_text('Key ending in 9876. Kept in memory until the app closes.')
    expect(g.get_by_text('Spent this month: $0.00', exact=True)).to_be_visible()
    press('Replace key')
    expect(box).to_have_value('')
    expect(button('Remove')).to_be_visible()
    field('Model').select_option('sample-fast')
    field('Monthly limit in US dollars').fill('0')
    press('Save limit')
    expect(g.get_by_text('Monthly limit saved.')).to_be_visible()
    no_key()
    press('Close')
    press('New board')
    field('Board name').fill('Loop')
    press('Create board')
    press('Add')
    with g.expect_file_chooser() as chooser:
        press('Add files')
    chooser.value.set_files(dict(name='index.html', mimeType='text/html', buffer=b'<h1>Hello</h1>'))
    expect(field('Part name')).to_have_value('Home')
    press('Save version')
    expect(card('1A')).to_be_visible()
    other = context.new_page()
    other.goto(g.url)
    expect(card('1A', other)).to_be_visible()
    endpoint = url + '/api/boards/' + g.url.split('/b/')[-1]

    def snapshot():
        return context.request.get(endpoint).json()

    def settled(state, total):
        g.wait_for_function("""async ([url,state,total])=>{
            const {jobs,board}=await (await fetch(url)).json()
            return board.requests.length===total && jobs[board.requests.at(-1).id].state===state
        }""", arg=[endpoint, state, total], polling=250)
        data = snapshot()
        return data['jobs'][data['board']['requests'][-1]['id']]

    choose('1A', 'Refine')
    expect(field('Model')).to_have_value('sample-fast')
    field('What to change').fill('Try three colours')
    expect(g.locator('.ask')).to_contain_text('The most this request could cost')
    expect(button('Create versions')).to_be_disabled()
    press('AI settings')
    field('Monthly limit in US dollars').fill('5')
    press('Save limit')
    expect(g.get_by_text('Monthly limit saved.')).to_be_visible()
    press(g.locator('.ai-settings').get_by_role('button', name='Close'))
    expect(field('What to change')).to_have_value('Try three colours')
    no_key()
    submit('Very slow colours', '3', double=True)
    expect(waiting).to_have_count(3)
    expect(g.locator('.world svg path')).to_have_count(3)
    # All at the same moment: the first version can arrive while they are looked at one by one.
    g.wait_for_function("""() => { const all=[...document.querySelectorAll('.card,.waiting')]
        return all.length===4 && all.every(e => {const r=e.getBoundingClientRect()
            return r.left>=-1 && r.top>=-1 && r.right<=innerWidth+1 && r.bottom<=innerHeight+1})}""")
    expect(waiting.get_by_role('button', name=re.compile('^Stop'))).to_have_count(1)
    expect(waiting.first.get_by_role('button', name='Stop all 3')).to_be_visible()
    press('Request details 2')
    expect(g.locator('dialog[open]').get_by_role('button', name='Stop all 3')).to_be_visible()
    press('Close')
    expect(other.locator('.waiting .ai').first).to_contain_text('Working')
    g.reload()
    expect(waiting.first).to_be_visible()
    expect(card('2A')).to_be_visible()
    expect(waiting).to_have_count(2)
    expect(waiting.first.get_by_role('button', name='Stop all 2')).to_be_visible()
    expect(card('2C', other)).to_be_visible()
    expect(waiting).to_have_count(0)
    assert settled('done', 1)['attempt'] == 1
    choose('2A', 'Pick')
    choose('2C', 'Drop')
    choose('2B', 'Note')
    field('Note').fill('Keep the blue')
    press('Add note')
    expect(g.locator('.note p')).to_have_text('Keep the blue')
    press('Close')
    choose('2B', 'Refine')
    draft = field('What to change').input_value()
    for text in ('2B', 'Keep the blue', 'Picked 2A', 'Dropped 2C'):
        assert text in draft
    price()
    assert len(snapshot()['board']['requests']) == 1
    submit(draft.replace('blue', 'green'))
    job = settled('done', 2)
    assert not job['sent']['notes'] and 'blue' not in job['sent']['instructions']
    expect(card('3A')).to_be_visible()
    choose('3A', 'Open')
    expect(g.get_by_text(re.compile(r'OpenRouter .*sample-fast .*\$0\.00'))).to_be_visible()
    g.locator('.receipt summary').click()
    expect(g.locator('.receipt')).to_contain_text('index.html')
    button('Refine').press('Enter')
    submit('Finish the page')
    settled('done', 3)
    expect(card('4A')).to_be_visible()
    versions = snapshot()['board']['versions']
    assert versions[-1]['parents'] == [versions[-2]['id']]
    assert versions[-2]['parents'] == [versions[2]['id']]
    choose('4A', 'More options')
    press('Make main')
    expect(card('4A', other)).to_contain_text('Main')

    choose('4A', 'Refine')
    submit('Endless change')
    expect(waiting.locator('.ai')).to_contain_text('Working')
    other.get_by_role('button', name='All boards', exact=True).click()
    other.get_by_role('button', name='Connect an AI', exact=True).click()
    expect(other.locator('.ai-settings')).to_contain_text('held for requests still running')
    other.get_by_role('button', name='Close', exact=True).click()
    other.get_by_role('button', name='Loop', exact=True).click()
    expect(other.locator('.waiting')).to_have_count(1)
    press('Request details')
    press(g.locator('dialog[open]').get_by_role('button', name='Stop'))
    expect(other.locator('.waiting')).to_have_count(0)
    assert not settled('stopped', 4)['versionIds']
    expect(waiting).to_have_count(0)

    choose('4A', 'Refine')
    submit('Disconnect once')
    expect(waiting).to_contain_text('It may have been charged.')
    press('Request details')
    press(g.locator('dialog[open]').get_by_role('button', name='Try again'))
    retry = g.get_by_role('dialog', name='Try again')
    expect(retry).to_contain_text('never more than')
    press(retry.get_by_role('button', name='Try again'))
    assert settled('done', 5)['attempt'] == 2
    expect(card('5A')).to_be_visible()
    expect(card('5A', other)).to_be_visible()
    press('Undo')
    expect(card('5A', other)).to_have_count(0)
    g.reload()
    expect(card('4A')).to_be_visible()
    expect(waiting).to_have_count(0)
    assert settled('done', 5)['attempt'] == 2
    no_key()
    press('All boards')
    press('Connect an AI')
    press('Remove')
    expect(g.locator('.ai-settings')).to_contain_text(
        "Key removed from this app. To switch the key off everywhere, also delete it on OpenRouter's site.")
    no_key()
    press('Close')
    press('Loop')
    choose('4A', 'Refine')
    expect(field('Who makes them')).to_have_value('')
    expect(button('Connect an AI')).to_be_visible()
    g.goto(url + '/?demo')
    expect(button('Start again')).to_be_visible()
    expect(button('Connect an AI')).to_have_count(0)
    expect(g.locator('input[type=password]')).to_have_count(0)
    assert not errors, errors


if __name__ == '__main__':
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel='chrome')
        for width, height in [(390, 844), (1440, 900)]:
            for mode in ('light', 'dark'):
                if sys.argv[1:] and f'{width}-{mode}' not in sys.argv[1:]:
                    continue
                library = Path(tempfile.mkdtemp(prefix='studio-loop-'))
                server = subprocess.Popen(['node', str(ROOT / 'server.mjs'), '--library', str(library),
                                           '--port', '0'], stdout=subprocess.PIPE, text=True)
                phone = width == 390
                context = browser.new_context(viewport=dict(width=width, height=height), has_touch=phone,
                                              is_mobile=phone, color_scheme=mode, reduced_motion='reduce')
                try:
                    check(context, server.stdout.readline().split()[-1], library, phone)
                    print(width, mode, 'passed', flush=True)
                finally:
                    context.close()
                    server.terminate()
                    server.wait()
        browser.close()
