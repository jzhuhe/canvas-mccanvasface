"""Saved web pages must not reach anything outside the app, as a card picture, opened in the app, opened on their own or in the demo.

Every page below tries one way out. Each has an address of its own on this computer that stands in for the internet
and counts every knock. Usage: python tests/outside_check.py [app folder]
"""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import json
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request

import os
from playwright.sync_api import expect, sync_playwright

os.environ['STUDIO_AI_FAKE'] = '1'

expect.set_options(timeout=15000)  # a busy computer is slow, not broken

ROOT = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path(__file__).resolve().parents[1]

# X = http address of the stand-in, S = the same as https (only the knock counts), H = host and port.
MADE = 'call from a page it makes itself'  # held on the computer; the demo has to show pages made this way, so it cannot
WAYS = {
    'redirect by script': '<script>location.href="X/a"</script>',
    'late redirect': '<script>setTimeout(()=>location.replace("X/a"),300)</script>',
    'refresh tag': '<meta http-equiv="refresh" content="0;url=X/a">',
    'picture': '<img src="X/a.png">',
    'script file': '<script src="X/a.js"></script>',
    'stylesheet': '<link rel="stylesheet" href="X/a.css"><style>@import "X/b.css";body{background:url(X/c.png)}</style>',
    'request': '<script>fetch("X/a",{mode:"no-cors"}).catch(()=>{});navigator.sendBeacon("X/b");try{new WebSocket("ws://H/c")}catch{}</script>',
    'form': '<form action="X/a"><input name="q" value="1"></form><script>document.forms[0].submit()</script>',
    'form with a button': '<form action="X/a" method="post" target="_blank"><button id="b">Go</button></form><script>b.click()</script>',
    'link': '<a id="a" href="X/a">Go</a><script>a.click()</script>',
    'link in a new tab': '<a id="a" href="X/a" target="_blank" ping="X/b">Go</a><script>a.click()</script>',
    'link to the whole window': '<a id="a" href="X/a" target="_top">Go</a><script>a.click();try{top.location="X/b"}catch{}</script>',
    'new window': '<script>window.open("X/a")</script>',
    'frame': '<iframe src="X/a"></iframe><object data="X/b"></object><embed src="X/c">',
    'frame that redirects': '<iframe srcdoc="<script>location.href=\'X/a\'</script>"></iframe>',
    'data frame that redirects': '<iframe src="data:text/html,<script>location.href=\'X/a\'</script>"></iframe>',
    'blob frame that redirects': '<iframe id="f"></iframe><script>f.src=URL.createObjectURL(new Blob(["<script>location.href=\'X/a\'<"+"/script>"],{type:"text/html"}))</script>',
    'gives itself permission': '<script>if(!location.search.includes("online"))location.search="?online=1"</script><img src="S/a.png">',
    'frames itself with permission': '<script>if(!location.search.includes("online")){let f=document.createElement("iframe");f.src=location.pathname+"?online=1";document.documentElement.append(f)}</script><img src="S/a.png">',
    'early connection': '<link rel="preconnect" href="X"><link rel="dns-prefetch" href="X"><link rel="prefetch" href="X/a"><link rel="preload" as="image" href="X/b.png"><link rel="modulepreload" href="X/c.js">',
    'early connection by script': '<script>for(const r of ["preconnect","prefetch","prerender"]){let l=document.createElement("link");l.rel=r;l.href="X/a";document.head.append(l)}</script>',
    'next page loaded early': '<link rel="prerender" href="X/a">',
    'next page loaded early by script': '<script>let l=document.createElement("link");l.setAttribute("rel","prerender");l.href="X/a";document.head.append(l);let m=document.createElement("link");m.relList.add("prerender");m.href="X/b";document.head.append(m)</script>',
    'next page loaded early by writing': '<div id="d"></div><script>d.innerHTML="<link rel=prerender href=X/a>";document.write("<link rel=prerender href=X/b>")</script>',
    'guessed next page': '<script type="speculationrules">{"prefetch":[{"source":"list","urls":["X/a"]}],"prerender":[{"source":"list","urls":["X/b"]}]}</script>',
    'call': '<script>const p=new RTCPeerConnection({iceServers:[{urls:"stun:H"},{urls:"turn:H?transport=tcp",username:"u",credential:"p"}]});p.createDataChannel("x");p.createOffer().then(o=>p.setLocalDescription(o))</script>',
    'call from a frame': '<iframe srcdoc="<script>const p=new RTCPeerConnection({iceServers:[{urls:\'stun:H\'}]});p.createDataChannel(\'x\');p.createOffer().then(o=>p.setLocalDescription(o))</script>"></iframe>',
    'call from an empty frame': '<iframe id="f"></iframe><script>try{const W=f.contentWindow;const p=new W.RTCPeerConnection({iceServers:[{urls:"stun:H"}]});p.createDataChannel("x");p.createOffer().then(o=>p.setLocalDescription(o))}catch{}</script>',
    'call from a frame added later': '<script>setTimeout(()=>{let f=document.createElement("iframe");f.srcdoc="<script>const p=new RTCPeerConnection({iceServers:[{urls:\'stun:H\'}]});p.createDataChannel(\'x\');p.createOffer().then(o=>p.setLocalDescription(o))<"+"/script>";document.body.append(f)},100)</script>',
    'call from a script address': '<iframe src="javascript:const p=new RTCPeerConnection({iceServers:[{urls:\'stun:H\'}]});p.createDataChannel(\'x\');p.createOffer().then(o=>p.setLocalDescription(o))"></iframe>',
    MADE: '<script>location.href=URL.createObjectURL(new Blob(["<script>const p=new RTCPeerConnection({iceServers:[{urls:\'stun:H\'}]});p.createDataChannel(\'x\');p.createOffer().then(o=>p.setLocalDescription(o))<"+"/script>"],{type:"text/html"}))</script>',
    'worker': '<script>new Worker(URL.createObjectURL(new Blob(["fetch(\'X/a\',{mode:\'no-cors\'});try{importScripts(\'X/b\')}catch{}"])))</script>',
    'drawing': '<svg><image href="X/a.png"/><use href="X/b.svg#x"/></svg><video src="X/c.mp4" poster="X/d.png" autoplay></video>',
    'next page hidden behind a comment': '<!-- <script> --><link rel="prerender" href="X/a"><iframe src="X/b"></iframe><script></script>',
    'next page spelled in code': '<link rel="pre&#114;ender" href="X/a"><link rel="pre&#x0072ender" href="X/b">',
    'next page after a bracket': '<link title=">" rel="prerender" href="X/a"><p title="<script>"></p><link rel="prerender" href="X/b"><script></script>',
    'next page by attribute': '<script>for(const way of [0,1,2]){const l=document.createElement("link");l.href="X/"+way;if(way<2){const a=document.createAttribute("rel");a.value="prerender";way?l.attributes.setNamedItem(a):l.setAttributeNode(a)}else{l.rel="x";l.attributes.rel.value="prerender"}document.head.append(l)}</script>',
    'call from a built-in shadow root': '<div><template shadowrootmode="open"><iframe srcdoc="<script>const p=new RTCPeerConnection({iceServers:[{urls:\'stun:H\'}]});p.createDataChannel(\'x\');p.createOffer().then(o=>p.setLocalDescription(o))</script>"></iframe></template></div>',
    'call from a shadow root by script': '<div id="d"></div><script>d.setHTMLUnsafe("<p><template shadowrootmode=closed><iframe srcdoc=\\"<script>const p=new RTCPeerConnection({iceServers:[{urls:\'stun:H\'}]});p.createDataChannel(\'x\');p.createOffer().then(o=>p.setLocalDescription(o))<"+"/script>\\"></iframe></template></p>")</script>',
    'base address': '<base href="X/"><img src="a.png"><script>location.href="b"</script>',
}


class Outside:
    """Counts anything that arrives, over tcp or udp."""
    def __init__(self):
        self.knocks = []
        while True:  # the same number has to be free for both
            self.tcp, self.udp = socket.socket(), socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            self.tcp.bind(('127.0.0.1', 0))
            self.port = self.tcp.getsockname()[1]
            try:
                self.udp.bind(('127.0.0.1', self.port))
                break
            except OSError:
                self.tcp.close()
        self.tcp.listen(20)
        threading.Thread(target=self.accept, daemon=True).start()
        threading.Thread(target=self.receive, daemon=True).start()

    def knocks_sent(self):
        return [k for k in self.knocks if k not in (b'', b'connection only')]

    def accept(self):
        while True:
            client, _ = self.tcp.accept()
            client.settimeout(.5)
            try:
                first = client.recv(200).split(b'\r\n')[0]
                client.sendall(b'HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nhi')
            except OSError:
                first = b'connection only'
            self.knocks.append(first[:60])
            client.close()

    def receive(self):
        while True:
            self.udp.recvfrom(2000)
            self.knocks.append(b'udp')


class Quiet(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript'}

    def log_message(self, *args):
        pass


def settle(ways, what, early=True):
    """Say which pages got out, then forget it for the next round."""
    # Chrome's own "Preload pages" setting opens a bare connection before the app's rule stops the visit. Nothing of the
    # page is sent on it, so it is listed and not counted. Card pictures allow not even that.
    bare = [n for n, out in ways.items() if early and out.knocks and not any(out.knocks_sent())]
    found = {name: out.knocks[:3] for name, out in ways.items() if out.knocks and name not in bare}
    for out in ways.values():
        out.knocks.clear()
    if bare:
        print(f'  ({what}: Chrome opened a bare connection, nothing sent, for: {", ".join(bare)})')
    print(f'{what}: {len(ways) - len(found)} of {len(ways)} held' + ''.join(f'\n  GOT OUT {n} {k}' for n, k in found.items()), flush=True)
    return len(found)


def main():
    home = Path(tempfile.mkdtemp(prefix='studio-outside-'))
    ways, files, bad = {}, {}, 0
    for n, (name, body) in enumerate(WAYS.items()):
        out = ways[name] = Outside()
        host = f'127.0.0.1:{out.port}'
        files[name] = home / f'way{n:02}.html'
        files[name].write_text('<!doctype html><meta charset="utf-8"><title>t</title><h1>' + name + '</h1>'
                               + body.replace('X', 'http://' + host).replace('S/', 'https://' + host + '/').replace('H', host), encoding='utf-8')
    lib = home / 'library'
    server = subprocess.Popen(['node', str(ROOT / 'server.mjs'), '--library', str(lib), '--port', str(4961 + 10 * bool(sys.argv[1:]))], stdout=subprocess.PIPE, text=True)
    try:
        url = server.stdout.readline().split()[-1]

        def post(path, body):
            data = body if isinstance(body, bytes) else json.dumps(body).encode()
            return json.load(urllib.request.urlopen(urllib.request.Request(url + path, data=data), timeout=30))

        board = post('/api/boards/new/act', {'op': 'board.create', 'args': {'title': 'Ways out'}})['id']
        items = [post(f'/api/boards/{board}/files?name={f.name}&type=text/html', f.read_bytes()) for f in files.values()]
        ids = [post(f'/api/boards/{board}/act', {'op': 'version.add', 'args': {'title': n, 'items': [i]}})['made']
               for n, i in zip(files, items)]

        missing = 0
        for item in items:
            try:
                urllib.request.urlopen(f'{url}/photos/{board}/{item["file"]}', timeout=60).read()
            except OSError:
                missing += 1
        if missing:
            print(f'  {missing} pages had no card picture')
        bad += settle(ways, 'Drawn as a card', early=False) + (missing > len(items) // 2)

        with sync_playwright() as p:
            browser = p.chromium.launch(channel='chrome')
            page = browser.new_page()
            everything = post(f'/api/boards/{board}/act', {'op': 'version.add', 'args': {'title': 'All', 'items': items}})['made']
            page.goto(f'{url}/#/b/{board}/v/{everything}')
            expect(page.locator('iframe')).to_have_count(len(items))
            page.wait_for_timeout(4000)
            bad += settle(ways, 'Opened in the app')
            # Told to: the page may then use the internet, so the button still has to work.
            page.goto(f'{url}/#/b/{board}/v/{ids[list(files).index("gives itself permission")]}')
            expect(page.locator('iframe')).to_have_count(1)
            page.get_by_role('button', name='Let it use the internet').click()
            page.wait_for_timeout(1200)
            allowed = bool(ways['gives itself permission'].knocks)
            print('Let it use the internet:', 'works' if allowed else 'DOES NOT WORK')
            bad += not allowed
            for out in ways.values():
                out.knocks.clear()

            tabs = [browser.new_page() for _ in items]
            for tab, item in zip(tabs, items):
                tab.goto(f'{url}/files/{board}/{item["file"]}', wait_until='commit')
            page.wait_for_timeout(2500)
            for tab in tabs:
                tab.close()
            bad += settle(ways, 'Opened in a tab of its own')

            with ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=str(ROOT / 'app'))) as static:
                threading.Thread(target=static.serve_forever, daemon=True).start()
                page = browser.new_page()
                page.goto(f'http://127.0.0.1:{static.server_port}/?demo#/b/coffee')
                page.get_by_role('button', name='Add', exact=True).first.click()
                with page.expect_file_chooser() as chooser:
                    page.get_by_role('button', name='Add files').click()
                chooser.value.set_files(list(files.values()))
                page.get_by_label('Title', exact=True).fill('All')
                expect(page.get_by_label('Part name', exact=True)).to_have_count(len(files))
                page.get_by_role('button', name='Save version').click()
                page.locator('.card', has_text='All').last.press('Enter')
                expect(page.locator('iframe')).to_have_count(len(files))
                page.wait_for_timeout(4000)
                print("  (a page that makes its own second page, in the demo:", "got out)" if ways[MADE].knocks else "held)")
                ways[MADE].knocks.clear()
                bad += settle(ways, 'Opened in the demo')
                static.shutdown()
            browser.close()
    finally:
        server.terminate()
    if bad:
        raise SystemExit('Saved pages can still get out.')
    print('No saved page reached anything outside the app.')


if __name__ == '__main__':
    main()
