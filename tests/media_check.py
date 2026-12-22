"""Eleven kinds, two versions each. Run with python tests/media_check.py."""
import math
import os
import pathlib
import struct
import subprocess
import tempfile
import wave

from playwright.sync_api import expect, sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[1]
os.environ['STUDIO_AI_FAKE'] = '1'
expect.set_options(timeout=15000)


def pdf():
    stream = b'BT /F1 18 Tf 40 210 Td (Studio) Tj ET\n'
    objects = [b'<< /Type /Catalog /Pages 2 0 R >>',
               b'<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
               b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
               b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
               b'<< /Length %d >>\nstream\n' % len(stream) + stream + b'endstream']
    data = b'%PDF-1.4\n'
    offsets = b'0000000000 65535 f \n'
    for i, obj in enumerate(objects, 1):
        offsets += b'%010d 00000 n \n' % len(data)
        data += b'%d 0 obj\n' % i + obj + b'\nendobj\n'
    return (data + b'xref\n0 6\n' + offsets +
            b'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n' % len(data))


def samples(page, home):
    video = page.evaluate("""async () => {
      const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d')
      const recorder = new MediaRecorder(canvas.captureStream(10), {mimeType:'video/webm'})
      const parts = []
      recorder.ondataavailable = e => parts.push(e.data)
      const done = new Promise(resolve => recorder.onstop = resolve)
      recorder.start()
      for(let i=0;i<16;i++) {
        ctx.fillStyle = i%2?'teal':'navy'
        ctx.fillRect(0,0,300,150)
        await new Promise(resolve=>setTimeout(resolve,100))
      }
      recorder.stop()
      await done
      return Array.from(new Uint8Array(await new Blob(parts).arrayBuffer()))
    }""")
    (home / 'sample.webm').write_bytes(bytes(video))
    (home / 'sample.pdf').write_bytes(pdf())
    with wave.open(str(home / 'sample.wav'), 'wb') as audio:
        audio.setparams((1, 2, 8000, 0, 'NONE', ''))
        audio.writeframes(b''.join(struct.pack('<h', int(12000 * math.sin(i / 6))) for i in range(24000)))
    for ext, text in {
        'html': '<style>body{background:teal}</style><h1>Sample page</h1>',
        'svg': '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="60"><rect width="100" height="60" fill="teal"/></svg>',
        'txt': 'Sample text', 'url': '[InternetShortcut]\nURL=https://example.invalid/',
        'csv': 'Name,Words\r\n"Lee, Joe","one\ntwo"\r\n' + 'A,B\n' * 201,
        'pptx': 'Presentation', 'docx': 'Document'
    }.items():
        (home / ('sample.' + ext)).write_bytes(text.encode())  # exact line endings on Windows too


def check_phone_preview(page, title):
    expect(page.frame_locator('iframe:visible').get_by_text(title, exact=True)).to_be_visible()
    frame = page.locator('.viewport:visible').bounding_box()
    assert frame['width'] >= 360
    # Measure paint, not the iframe box. The broken version had the correct
    # bounding box but painted only the left half at device scale factor 2.
    patch = page.screenshot(clip=dict(x=frame['x'] + frame['width'] - 8, y=frame['y'] + 100, width=4, height=4))
    rgb = page.evaluate("""async bytes => {
      const image = await createImageBitmap(new Blob([new Uint8Array(bytes)], {type:'image/png'}))
      const ctx = document.createElement('canvas').getContext('2d')
      ctx.drawImage(image, 0, 0)
      return Array.from(ctx.getImageData(2,2,1,1).data).slice(0,3)
    }""", list(patch))
    assert rgb == [0, 128, 128], rgb


def matching_names(page, url, demo):
    page.goto(url + ('/?demo' if demo else '/'))
    button = lambda name: page.get_by_role('button', name=name, exact=True).first
    button('New board').click()
    page.get_by_label('Board name', exact=True).fill('Matching names')
    button('Create board').click()
    page.locator('.canvas').evaluate("""async (canvas, pdf) => {
      const dataTransfer = new DataTransfer(), image = document.createElement('canvas')
      image.width = 25
      const blob = await new Promise(resolve => image.toBlob(resolve))
      const add = (body,name,type) => dataTransfer.items.add(new File([body],name,{type}))
      add('<h1>Test page</h1>', 'drop.html', 'text/html')
      add(blob, 'drop.png', 'image/png')
      add(blob, 'slides.png', 'image/png')
      add(new Uint8Array(pdf), 'slides.pdf', 'application/pdf')
      canvas.dispatchEvent(new DragEvent('drop', {dataTransfer,bubbles:true,cancelable:true}))
    }""", list(pdf()))
    names = page.get_by_label('Part name', exact=True)
    expect(names).to_have_count(4)
    assert names.nth(0).input_value() != names.nth(1).input_value()
    button('Save version').click()
    card = page.locator('.card')
    expect(card.locator('.mosaic .thumb')).to_have_count(3)
    card.click()
    card.click()
    tiles = page.locator('.part-tile')
    expect(tiles).to_have_count(3)
    expect(tiles.locator('img')).to_have_count(3)
    widths = tiles.locator('img').evaluate_all('imgs=>Promise.all(imgs.map(async img=>{await img.decode();return img.naturalWidth}))')
    assert widths[0] != 25 and widths[1:] == [25, 25], widths
    button('slides').click()
    expect(page.locator('.media:visible a[download]')).to_have_attribute('download', 'slides.pdf')
    expect(page.locator('.media:visible .picture img')).to_be_visible()


def check(page, url, home, width, demo):
    button = lambda name: page.get_by_role('button', name=name, exact=True).first
    cases = {
        'html': ('img', 'iframe'), 'svg': ('img', '.picture img'),
        'txt': ('.excerpt', '.markdown'), 'url': ('.excerpt', 'a[href^="https://example.invalid"]'),
        'webm': ('.play-mark', 'video'), 'wav': ('canvas', 'audio'),
        'pdf': ('.page-icon', 'a[target="_blank"]'), 'csv': ('.file-lines', 'table'),
        'js': ('.file-lines', '.source'), 'pptx': ('.file-cover', '.media'), 'docx': ('.file-cover', '.media')
    }
    for ext, (cover, view) in cases.items():
        print(width, 'demo' if demo else 'app', ext, flush=True)
        page.goto(url + ('/?demo' if demo else '/'))
        button('New board').click()
        page.get_by_label('Board name', exact=True).fill('Media ' + ext)
        button('Create board').click()
        for label in ['1A', '1B']:
            path = home / ('sample.' + ext)
            if ext == 'js':
                path.write_text('window.ran = true\nconst value = "' + label + '"\n' + '// line\n' * 2000, encoding='utf8')
            button('Add').click()
            with page.expect_file_chooser() as chooser:
                button('Add files').click()
            chooser.value.set_files(path)
            expect(page.get_by_label('Part name', exact=True)).to_have_count(1)
            button('Save version').click()
            card = page.locator(f'.card[aria-label^="{label} "]')
            expect(card.locator('.thumb ' + cover)).to_be_visible()
            expect(card).to_be_in_viewport()
            if ext in ('csv', 'js'):
                expect(card.locator(cover)).to_contain_text('Name' if ext == 'csv' else 'window.ran')
            if ext == 'wav':
                expect(card.locator('.file-cover')).to_contain_text('sample.wav')
            card.click()
            card.click()
            expect(page.get_by_label('Changes for the next version', exact=True)).to_be_in_viewport()
            if ext in ('pdf', 'js', 'wav', 'html'):
                with page.expect_download() as event:
                    button('Export').click()
                assert event.value.suggested_filename == path.name
                assert event.value.path().read_bytes() == path.read_bytes()
            work = page.locator('.work')
            expect(work.locator(view)).to_be_visible()
            if ext == 'html' and width == 390:
                check_phone_preview(page, 'Sample page')
            if ext not in ('html', 'svg', 'txt', 'url'):
                expect(work.locator('a[download]')).to_have_attribute('download', path.name)
            if ext == 'pdf':
                expect(work.locator(view)).to_have_text('Open in a new tab')
                expect(work.locator('.page-icon')).to_be_visible()
                if not page.evaluate('navigator.pdfViewerEnabled'):
                    expect(work.locator('iframe.pdf')).to_have_count(0)
                if width == 1440 and page.evaluate('navigator.pdfViewerEnabled'):
                    expect(work.locator('iframe.pdf')).to_be_visible()
            if ext == 'csv':
                expect(work.locator('tr')).to_have_count(200)
                expect(work).to_contain_text('203 rows')
                expect(work.locator('td').first).to_have_text('Lee, Joe')
            if ext == 'js':
                expect(work.locator('.source > span')).to_have_count(2000)
                assert not page.evaluate('window.ran')
            if ext in ('pptx', 'docx'):
                expect(work).to_contain_text('PowerPoint file' if ext == 'pptx' else 'Word file')
                expect(work).to_contain_text('Save it as a PDF to see it here.')
            if ext in ('wav', 'webm'):
                assert work.locator(view).evaluate("p=>p.controls && !p.autoplay && p.paused && p.preload==='metadata'")
            button('Back to board').click()
        button('Fit').click()
        page.locator('.card[aria-label^="1A "]').click()
        button('More options').click()
        button('Compare with').click()
        page.locator('.card[aria-label^="1B "]').click()
        pair = page.locator('.compare .pair')
        if ext == 'txt':
            view = '.diff'
        expect(pair.locator(view)).to_have_count(2)
        if ext == 'js':
            expect(pair.locator('del')).to_contain_text('1A')
            expect(pair.locator('ins')).to_contain_text('1B')
        for k, label in enumerate(['1A', '1B']):
            if width == 390:
                button('Show ' + label).click()
            side = pair.locator(view).nth(k)
            expect(side).to_be_visible()
            if ext in ('webm', 'wav'):
                side.evaluate('p=>p.play()')
                if k:
                    assert pair.locator(view).first.evaluate('p=>p.paused')
        assert pair.evaluate('p=>p.scrollWidth<=p.clientWidth+1'), ext


def launch_board(page, url, home, width):
    page.goto(url + '/?demo')
    button = lambda name: page.get_by_role('button', name=name, exact=True).first
    button('New board').click()
    page.get_by_label('Board name', exact=True).fill('Launch')
    button('Create board').click()
    button('Add').click()
    names = ['Poster', 'Website', 'Video', 'Sound', 'Slides', 'Menu', 'Dashboard']
    files = []
    for name, ext in zip(names, ['svg', 'html', 'webm', 'wav', 'pdf', 'svg', 'html']):
        path = home / (name + '.' + ext)
        path.write_bytes((home / ('sample.' + ext)).read_bytes().replace(b'Sample page', name.encode())
                         if ext == 'html' else (home / ('sample.' + ext)).read_bytes())
        files.append(path)
    with page.expect_file_chooser() as chooser:
        button('Add files').click()
    chooser.value.set_files(files)
    expect(page.get_by_label('Part name', exact=True)).to_have_count(7)
    button('Save version').click()
    card = page.locator('.card')
    mosaic = card.locator('.mosaic')
    expect(mosaic.locator('.thumb')).to_have_count(6)
    expect(mosaic.locator('.more-parts')).to_have_text('+1')
    previews = ['img', 'img', 'canvas.still', 'canvas', '.page-icon', 'img', 'img']
    for index, selector in enumerate(previews[:6]):
        expect(mosaic.locator('.thumb').nth(index).locator(selector)).to_be_visible()
    card.screenshot(path=home / f'card-{width}.png')
    card.click()
    card.click()
    picker = page.get_by_label('Part', exact=True)
    expect(picker.locator('option').first).to_have_text('All parts')
    expect(picker).to_have_value('')
    tiles = page.locator('.part-tile')
    expect(tiles.locator('strong')).to_have_text(names)
    assert tiles.evaluate_all('ts => ts.filter(t => t.offsetTop === ts[0].offsetTop).length') == (2 if width == 390 else 4)
    for index, selector in enumerate(previews):
        preview = tiles.nth(index).locator(selector)
        tiles.nth(index).scroll_into_view_if_needed()
        expect(preview).to_be_visible()
        if selector == 'img':
            preview.evaluate('img => img.decode()')
    assert page.locator('.view-scroll').evaluate('el => el.scrollWidth <= el.clientWidth')
    page.locator('.parts-grid').screenshot(path=home / f'grid-{width}.png')
    button('Dashboard').click()
    expect(page.locator('iframe[title="Dashboard"]:visible')).to_have_count(1)
    if width == 390:
        check_phone_preview(page, 'Dashboard')
    expect(tiles.first).to_be_hidden()
    button('All parts').click()
    expect(picker).to_have_value('')
    expect(page.locator('.part-tile:visible')).to_have_count(7)
    expect(page.locator('article:visible')).to_have_count(0)


def main():
    home = pathlib.Path(tempfile.mkdtemp(prefix='studio-media-'))
    server = subprocess.Popen(['node', str(ROOT / 'server.mjs'), '--library', str(home / 'boards'), '--port', '0'],
                              stdout=subprocess.PIPE, text=True)
    try:
        url = server.stdout.readline().split()[-1]
        with sync_playwright() as pw:
            for width in (390, 1440):
                # Desktop Chrome pretending to be a phone at scale 2 paints a sandboxed frame from another
                # process at half width. That is the pretend screen, not the app (a real scale shows it whole),
                # so the phone pass keeps those frames in the page's own process and measures the app's layout.
                browser = pw.chromium.launch(channel='chrome', args=['--disable-features=IsolateSandboxedIframes'] if width == 390 else [])
                page = browser.new_page(viewport={'width': width, 'height': 900}, is_mobile=width == 390,
                                        device_scale_factor=2 if width == 390 else 1, has_touch=width == 390)
                errors = []
                page.on('pageerror', lambda error: errors.append(str(error)))
                if width == 390:
                    page.add_init_script("Object.defineProperty(navigator,'pdfViewerEnabled',{value:false})")
                page.goto(url)
                samples(page, home)
                launch_board(page, url, home, width)
                for demo in (False, True):
                    try:
                        matching_names(page, url, demo)
                        check(page, url, home, width, demo)
                    except Exception:
                        page.screenshot(path=str(home / 'failed.png'))
                        print('stopped at', page.url, 'picture', home / 'failed.png', 'page errors', errors, flush=True)
                        raise
                    assert not errors, errors
                page.close()
                browser.close()
    finally:
        server.terminate()
        server.wait()


if __name__ == '__main__':
    main()
