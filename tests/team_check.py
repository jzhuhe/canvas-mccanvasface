"""Run all or select parts, e.g. python tests/team_check.py 390-dark media."""
import argparse
import json
import os
import re
import subprocess
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from media_check import samples

ROOT = Path(__file__).resolve().parents[1]
CASES = [f'{width}-{mode}' for width in (390, 1440) for mode in ('light', 'dark')]
TTL = 5000
PARTS = ['people', 'keys', 'roles', 'together', 'clash', 'media', 'removal', 'signout']
expect.set_options(timeout=20000)


def log(*words):
    print(*words, flush=True)


def button(page, name):
    return page.get_by_role('button', name=name, exact=True)


def press(page, name):
    target = button(page, name) if isinstance(name, str) else name
    on_board = '/v/' not in page.url
    if page.viewport_size['width'] == 390:
        target.tap()
    else:
        target.click()
    if name == 'Refine' and on_board and page.locator('.card').count() == 0 or name == 'Refine' and on_board and '/v/' in page.url:
        refine_through(page, lambda: press(page, 'Refine'))


def refine_through(page, again):
    """On the board, Refine opens the version full size with its changes box ready. Pressing Refine there asks the AI."""
    from playwright.sync_api import expect as _expect
    _expect(page.locator('textarea[aria-label="Changes for the next version"]')).to_be_focused()
    assert '/v/' in page.url, page.url
    again()


def field(page, name):
    return page.get_by_label(name, exact=True)


def login(page, name, url, folder):
    log('Signing in', name)
    page.goto(url)
    email = name.lower() + '@example.com'
    field(page, 'Email').fill(email)
    field(page, 'Email').press('Enter')
    code = field(page, 'Code')
    expect(code).to_be_visible()
    messages = [json.loads(p.read_text()) for p in (folder / 'outbox').glob('*.json')]
    otp = next(m['otp'] for m in messages if m['email'] == email)
    if name == 'Owner':
        code.fill('111111' if otp != '111111' else '222222')
        press(page, 'Sign in')
        expect(page.get_by_role('alert')).to_contain_text('Check the code')
        before = set((folder / 'outbox').glob('*.json'))
        press(page, 'Send another code')
        expect(page.get_by_role('alert')).to_contain_text('newest code')
        [new] = set((folder / 'outbox').glob('*.json')) - before
        otp = json.loads(new.read_text())['otp']
    code.fill(otp)
    press(page, 'Sign in')
    expect(button(page, name)).to_be_visible()


def member(page, name):
    return page.locator('dialog .note').filter(has_text=name.lower() + '@example.com')


def grant(page, name, role):
    log('Board access', name, role)
    expect(button(member(page, name), 'Save')).to_have_count(0)
    field(page, 'Access for ' + name).select_option(role)
    press(page, button(member(page, name), 'Save'))
    expect(page.get_by_text('Updated access for ' + name + '.', exact=True)).to_be_visible()


def add(page, title, files=None):
    press(page, 'Add')
    field(page, 'Title').fill(title)
    if files:
        with page.expect_file_chooser() as chosen:
            press(page, 'Add files')
        chosen.value.set_files(files)
        expect(field(page, 'Part name')).to_have_count(1 if files[0].suffix == '.html' else len(files))
        expect(button(page, 'Save version')).to_be_enabled()
    else:
        press(page, 'Add text')
        field(page, 'Text').fill(title)
    press(page, 'Save version')
    if files and files[0].suffix == '.html':
        expect(field(page, 'sample.html')).to_be_checked()
        expect(field(page, 'sample.css')).to_be_checked()
        field(page, 'Private97.txt').uncheck()
        press(page, 'Save and share')
    expect(card(page, title)).to_be_visible()


def card(page, title):
    return page.locator('.card').filter(has_text=title)


def check(pages, url, folder, parts, media_url):
    owner, editor, viewer = pages
    errors, replies, traffic = [], [], []
    for page in pages:
        page.on('pageerror', lambda error: errors.append(str(error)))
    # Read every API reply before the page gets it. Once the page moves on, the browser throws the body away.
    def through(route):
        if route.request.resource_type == 'eventsource':
            return route.continue_()
        try:
            response = route.fetch()
        except Exception:
            return route.abort()  # the page left first, so it never saw a reply
        replies.append(response.text())
        route.fulfill(response=response)

    viewer.route(url + '/api/**', through)

    def inspect(request):
        if request.resource_type == 'eventsource' or request.url.startswith(url + '/api/'):
            return
        try:
            response = request.response()
            if response and response.status not in (204, 304) and not 300 <= response.status < 400:
                replies.append(response.body().decode('utf-8', 'ignore'))
        except Exception as error:
            errors.append('Could not check ' + request.url + ' ' + str(error))

    viewer.on('requestfinished', inspect)
    viewer.on('request', lambda r: traffic.append(r.url))
    session = viewer.context.new_cdp_session(viewer)
    session.send('Network.enable')
    session.on('Network.eventSourceMessageReceived', lambda event: traffic.append(event['data']))

    def audit():
        log('Checking viewer documents, storage, addresses, live updates and responses')
        data = [viewer.context.storage_state(), traffic, viewer.evaluate(
            '() => [document.documentElement.outerHTML, {...sessionStorage}, document.cookie,'
            'Array.from(document.querySelectorAll("input,textarea"), n=>n.value)]')]
        for frame in viewer.frames[1:]:
            for attempt in range(5):
                try:
                    frame.wait_for_load_state()
                    data.append(frame.content())
                    break
                except Exception:  # still loading: look again, and never skip a frame that stays
                    if frame.is_detached():
                        break
                    if attempt == 4:
                        raise
                    viewer.wait_for_timeout(200)
        data.extend(replies)
        replies.clear()
        raw = json.dumps(data)
        for secret in ['Private97.txt', 'Omitted97', 'HiddenDraft97', 'HiddenNote97', 'HiddenRequest97', hidden_id]:
            assert secret not in raw, 'Viewer received ' + secret
        assert not any(x.startswith((url + '/files/', url + '/photos/')) for x in traffic)
        assert not errors, errors

    login(owner, 'Owner', url, folder)
    log('Inviting named people')
    press(owner, 'People')
    for name, role in [('Editor', 'edit'), ('Viewer', 'view')]:
        field(owner, 'Name').fill(name)
        field(owner, 'Email').fill(name.lower() + '@example.com')
        field(owner, 'Role').select_option(role)
        press(owner, 'Invite')
        expect(member(owner, name)).to_be_visible()
    if 'people' in parts:
        log('Changing role and monthly limit')
        expect(button(member(owner, 'Viewer'), 'Save')).to_have_count(0)
        field(owner, 'Role for Viewer').select_option('comment')
        save = button(member(owner, 'Viewer'), 'Save')
        expect(save).to_be_visible()
        assert save.evaluate('(b) => getComputedStyle(b).color === getComputedStyle(b.parentElement).color')
        assert owner.locator('dialog .sheet-body').evaluate('b => b.scrollWidth <= b.clientWidth')
        limit = field(owner, 'Monthly AI limit in US dollars for Viewer')
        other = field(owner, 'Monthly AI limit in US dollars for Editor')
        previous = other.input_value()
        other.fill('4.25')
        limit.fill('3.75')
        press(owner, button(member(owner, 'Viewer'), 'Save'))
        expect(owner.get_by_text('Saved changes for Viewer.')).to_be_visible()
        expect(limit).to_have_value('3.75')
        expect(other).to_have_value('4.25')
        other.fill(previous)
        expect(button(member(owner, 'Editor'), 'Save')).to_have_count(0)
        expect(field(owner, 'Role for Viewer')).to_have_value('comment')
        field(owner, 'Role for Viewer').select_option('view')
        with owner.expect_response(lambda r: '/api/people/' in r.url and r.request.method == 'PUT'):
            press(owner, button(member(owner, 'Viewer'), 'Save'))
        expect(owner.locator('#app')).to_have_attribute('aria-busy', 'false')
    press(owner, 'Close')
    login(editor, 'Editor', url, folder)
    login(viewer, 'Viewer', url, folder)
    for page in (editor, viewer):
        expect(button(page, 'People')).to_have_count(0)
    expect(button(viewer, 'New board')).to_have_count(0)
    if 'keys' in parts:
        log('Saving and removing a sample key under Editor')
        press(editor, 'Editor')
        press(editor, 'Your own AI key')
        expect(editor.get_by_text('Whoever runs this server could reach keys stored on it.')).to_be_visible()
        editor.locator('input[type=password]').fill('password')
        press(editor, 'Save key')
        expect(editor.get_by_text('OpenRouter keys start with sk-or-')).to_be_visible()
        editor.locator('input[type=password]').fill('-'.join(['sk', 'or', 'sample' * 5, '8791']))
        press(editor, 'Save key')
        expect(editor.locator('.ai-settings')).to_contain_text('ending in 8791')
        assert 'samplesample' not in json.dumps(editor.context.storage_state())
        press(editor, 'Remove')
        expect(editor.locator('.ai-settings input[type=password]')).to_be_visible()
        press(editor, 'Close')

    log('Preparing private work before sharing one board')
    press(owner, 'New board')
    field(owner, 'Board name').fill('Shared board')
    press(owner, 'Create board')
    add(owner, 'HiddenDraft97')
    hidden_id = card(owner, 'HiddenDraft97').get_attribute('data-id')
    press(owner, card(owner, 'HiddenDraft97'))
    press(owner, 'Drop')
    add(owner, 'Public version')
    press(owner, card(owner, 'Public version'))
    press(owner, 'More options')
    press(owner, 'Note')
    field(owner, 'Note').fill('HiddenNote97')
    press(owner, 'Add note')
    expect(owner.locator('dialog .note')).to_contain_text('HiddenNote97')
    press(owner, 'Close')
    viewer.reload()
    expect(button(viewer, 'Viewer')).to_be_visible()
    expect(button(viewer, 'Shared board')).to_have_count(0)
    press(owner, 'Share')
    grant(owner, 'Editor', 'edit')
    grant(owner, 'Viewer', 'view')
    press(owner, 'Close')
    for page in (editor, viewer):
        page.reload()
        press(page, 'Shared board')
        expect(card(page, 'Public version')).to_be_visible()
        expect(button(page, 'Share')).to_have_count(0)
    expect(card(editor, 'HiddenDraft97')).to_have_count(1)
    expect(card(viewer, 'HiddenDraft97')).to_have_count(0)
    audit()

    expect(card(owner, 'Public version').locator('.credit')).to_contain_text('Owner')
    expect(owner.locator('.looking')).to_have_attribute('title', re.compile('Viewer'))
    expect(viewer.locator('.looking')).to_be_hidden()
    if {'roles', 'together', 'clash'}.intersection(parts):
        log('Checking viewer controls at desktop width')
        viewer.set_viewport_size(dict(width=1440, height=900))
        expect(button(viewer, 'Add')).to_have_count(0)
        expect(button(viewer, 'Share')).to_have_count(0)
        expect(card(viewer, 'Public version')).to_be_visible()
        viewer.set_viewport_size(dict(width=390, height=844))
        log('Owner, editor and viewer on one live board with sample AI')
        press(viewer, card(viewer, 'Public version'))
        for label in ['Refine', 'Note', 'Drop', 'Add', 'History', 'More options', 'Pick']:
            expect(button(viewer, label)).to_have_count(0)
        press(viewer, 'Open')
        expect(button(viewer, 'Edit title and summary')).to_have_count(0)
        expect(button(viewer, 'Add note')).to_have_count(0)
        press(owner, card(owner, 'Public version'))
        press(owner, 'More options')
        press(owner, 'Note')
        field(owner, 'Note').fill('HiddenNote97 during the run')
        press(editor, card(editor, 'Public version'))
        press(editor, 'Refine')
        field(editor, 'How many versions').select_option('1')
        field(editor, 'What to change').fill('very slow HiddenRequest97')
        field(editor, 'Who makes them').select_option('fake')
        press(editor, 'Create versions')
        expect(editor.locator('.waiting .credit')).to_contain_text('Editor')
        expect(editor.locator('.waiting .ai')).to_contain_text('Working')
        press(viewer, 'Mark all reviewed')
        press(owner, 'Add note')
        expect(owner.locator('dialog .note').filter(has_text='during the run')).to_be_visible()
        press(owner, 'Close')
        expect(editor.locator('.waiting .ai')).to_contain_text('Working')
        expect(card(owner, 'Sample 1')).to_have_count(1)
        expect(button(viewer, 'Mark all reviewed')).to_be_disabled()
        press(viewer, 'Back to board')
        expect(card(viewer, 'Sample 1')).to_have_count(1)
        for page in pages:
            page.reload()
            expect(card(page, 'Sample 1').locator('.credit')).to_contain_text('Editor')
            expect(card(page, 'Public version')).to_have_count(1)
        expect(button(viewer, '1 to review')).to_be_visible()
        expect(button(owner, '2 to review')).to_be_visible()
        expect(card(editor, 'Public version')).to_contain_text('2 notes')
        log('Undo only the owner’s last note')
        undo = owner.get_by_role('button', name=re.compile('^Undo your note on '))
        press(owner, undo)
        expect(card(editor, 'Public version')).to_contain_text('1 note')
        expect(card(editor, 'Public version')).not_to_contain_text('2 notes')
        expect(button(viewer, '1 to review')).to_be_visible()
        expect(card(owner, 'Sample 1')).to_have_count(1)
        audit()

    if 'clash' in parts:
        log('Changing the main version from a stale choice')
        for page, title in [(editor, 'Public version'), (owner, 'Sample 1')]:
            press(page, 'Fit')
            press(page, card(page, title))
            press(page, 'More options')
        press(owner, 'Make main')
        expect(card(editor, 'Sample 1').locator('.Main')).to_be_visible()
        press(editor, 'Make main')
        expect(editor.get_by_text(re.compile('Owner just made .* the main version'))).to_be_visible()
        press(editor, 'Change it')
        expect(card(owner, 'Public version').locator('.Main')).to_be_visible()
        expect(card(owner, 'Public version')).to_contain_text('Main by Editor')
        log('Keeping both names on screen until the editor decides')
        for page, title in [(owner, 'Owner choice'), (editor, 'Editor’s own words')]:
            press(page, 'Shared board')
            field(page, 'Board name').fill(title)
        press(owner, 'Save')
        expect(button(owner, 'Owner choice')).to_be_visible()
        press(editor, 'Save')
        expect(editor.get_by_text(re.compile('Owner renamed .*Editor’s own words'))).to_be_visible()
        editor.keyboard.press('Escape')
        expect(editor.locator('#app')).to_have_attribute('aria-busy', 'false')
        expect(field(editor, 'Board name')).to_have_value('Editor’s own words')
        press(editor, 'Save')
        press(editor, 'Keep Owner’s')
        expect(button(editor, 'Owner choice')).to_be_visible()
        log('Keeping the editor’s wording on a version rename')
        for page, title in [(owner, 'First title'), (editor, 'Second title')]:
            press(page, 'Fit')
            press(page, card(page, 'Public version'))
            press(page, card(page, 'Public version'))
            press(page, 'Edit title and summary')
            field(page, 'Title').fill(title)
        press(owner, 'Save')
        expect(owner.locator('header strong')).to_contain_text('First title')
        press(editor, 'Save')
        expect(editor.get_by_text(re.compile('Owner renamed .*First title.*Second title'))).to_be_visible()
        press(editor, 'Change it')
        for page in (editor, owner):
            expect(page.locator('header strong')).to_contain_text('Second title')
            press(page, 'Back to board')
            expect(card(page, 'Second title')).to_have_count(1)
            page.keyboard.press('Escape')
        expect(card(viewer, 'Second title')).to_have_count(1)
        audit()

    if 'media' in parts:
        log('Opening page cover and all ticketed media')
        samples(owner, folder)
        (folder / 'sample.js').write_text('const shown = true')
        (folder / 'sample.html').write_text('<link rel="stylesheet" href="sample.css"><h1>Sample page</h1><input>')
        (folder / 'sample.css').write_text('h1 { color: rgb(23, 42, 67) }')
        (folder / 'Private97.txt').write_text('Omitted97')
        add(owner, 'Ticket page', [folder / f for f in ('sample.html', 'sample.css', 'Private97.txt')])
        expect(card(viewer, 'Ticket page')).to_have_count(1)
        press(viewer, 'Fit')
        expect(card(viewer, 'Ticket page').locator('img')).to_be_visible()
        press(viewer, card(viewer, 'Ticket page'))
        press(viewer, 'Open')
        expect(viewer.frame_locator('.viewport iframe').get_by_text('Sample page')).to_be_visible()
        assert any(x.startswith(media_url + '/picture/') for x in traffic)
        press(viewer, 'Use this page')
        frame = viewer.frame_locator('.viewport iframe')
        expect(frame.locator('h1')).to_have_css('color', 'rgb(23, 42, 67)')
        frame.locator('input').fill('Keep my words')
        original = viewer.locator('.viewport iframe').get_attribute('src')
        viewer.wait_for_timeout(2 * TTL + 500)
        expect(frame.locator('input')).to_have_value('Keep my words')
        expect(viewer.locator('.viewport iframe')).to_have_attribute('src', original)
        assert viewer.context.request.get(original).ok
        press(viewer, 'Back to board')
        add(owner, 'Ticket files', [folder / ('sample.' + ext) for ext in ('svg', 'pdf', 'wav', 'webm', 'js', 'csv')])
        expect(card(viewer, 'Ticket files')).to_have_count(1)
        press(viewer, 'Fit')
        press(viewer, card(viewer, 'Ticket files'))
        press(viewer, 'Open')
        field(viewer, 'Part').select_option(index=1)
        # sample.svg is also the cover of sample.pdf, so the PDF part holds a second, hidden copy of the picture.
        expect(viewer.locator('.picture img:visible')).to_have_attribute('src', re.compile(media_url + '/page/'))
        field(viewer, 'Part').select_option(index=5)
        expect(viewer.locator('.source')).to_contain_text('const shown')
        field(viewer, 'Part').select_option(index=6)
        expect(viewer.locator('table')).to_contain_text('Lee, Joe')
        field(viewer, 'Part').select_option(index=2)
        expect(viewer.get_by_text('Open in a new tab')).to_be_visible()
        expect(viewer.locator('article:visible img[alt="sample"]')).to_have_attribute('src', re.compile(media_url + '/page/'))
        for index, kind in enumerate(('audio', 'video'), 3):
            field(viewer, 'Part').select_option(index=index)
            viewer.wait_for_function('kind => document.querySelector(kind)?.readyState >= 1', arg=kind)
            viewer.locator(kind).evaluate('p => {p.muted=true;return p.play()}')
            viewer.wait_for_function('kind => document.querySelector(kind).currentTime > 0', arg=kind)
        audit()
        press(viewer, 'Back to board')

    audit()
    if 'signout' in parts:
        log('Signing out editor')
        press(editor, 'All boards')
        press(editor, 'Editor')
        press(editor, 'Sign out')
        expect(button(editor, 'Send code')).to_be_visible()
    if 'removal' in parts:
        log('Removing viewer while the board is open')
        press(owner, 'All boards')
        press(owner, 'People')
        press(owner, button(member(owner, 'Viewer'), 'Remove'))
        expect(button(viewer, 'Send code')).to_be_visible()
        audit()
        expect(viewer.locator('.card')).to_have_count(0)
    assert not errors, errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('parts', nargs='*', help=', '.join(CASES + PARTS))
    args = set(parser.parse_args().parts)
    if args.difference(CASES + PARTS):
        parser.error('Choose from ' + ', '.join(CASES + PARTS))
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome')
        for case in CASES:
            if args.intersection(CASES) and case not in args:
                continue
            width, mode = case.split('-')
            folder = Path(tempfile.mkdtemp(prefix='canvas-team-check-'))
            log(case, folder)
            server = subprocess.Popen(['node', str(ROOT / 'team/server.mjs'), '--data', str(folder),
                                       '--owner', 'owner@example.com', '--name', 'Owner', '--port', '0',
                                       '--pagePort', '0', '--ttl', str(TTL)], stdout=subprocess.PIPE, text=True,
                                      env={**os.environ, 'STUDIO_AI_FAKE': '1'})
            pages = []
            try:
                url, media_url = re.findall(r'http://127\.0\.0\.1:\d+', server.stdout.readline())
                for size in (int(width), 390 if width == '1440' else 1440, 390):
                    context = browser.new_context(viewport=dict(width=size, height=844 if size == 390 else 900),
                                                  is_mobile=size == 390, has_touch=size == 390,
                                                  color_scheme=mode, reduced_motion='reduce')
                    pages.append(context.new_page())
                check(pages, url, folder, args.intersection(PARTS) or PARTS, media_url)
                log(case, 'passed')
            except Exception:
                for name, page in zip(('owner', 'editor', 'viewer'), pages):
                    path = folder / (name + '-failed.png')
                    log('Failure picture', path)
                    page.screenshot(path=str(path))
                raise
            finally:
                for page in pages:
                    page.context.close()
                server.terminate()
                server.wait()
        browser.close()


if __name__ == '__main__':
    main()
