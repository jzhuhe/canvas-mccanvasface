"""Run with python tests/ui_check.py after installing Playwright and Chromium."""

from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import re
import sys
import traceback
import zipfile
import time
from threading import Thread

from playwright.sync_api import expect, sync_playwright

expect.set_options(timeout=15000)  # a busy computer is slow, not broken


APP = Path(__file__).resolve().parents[1] / "app"
SHOTS = Path(__file__).resolve().parent / "DNU" / "shots-5a"
BOARD = "Coffee bar website"
FILE = {
    "name": "Menu.md",
    "mimeType": "text/markdown",
    "buffer": b"# Our menu\n**Espresso** and [tea](https://example.org/tea)\n"
              b"<img src=x onerror=alert(1)> [bad](javascript:alert(1))",
}

# Keep sample prompts and audio off the host clipboard and microphone.
DEVICES = """() => {
  Object.defineProperty(navigator, "clipboard", {value: {
    async writeText(text) { window.copied = text }
  }})
  window.SpeechRecognition = class {
    start() {
      this.onresult({results: [[{transcript: "Spoken note"}]]})
      this.onend()
    }
  }
}"""


class Static(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript"}

    def log_message(self, *args):
        pass


# The canvas can pan offscreen. Its cards, dialogs and toolbars still need to fit.
OVERFLOW = r"""() => {
  const errors = [];
  const describe = el => el.tagName + '.' + el.className + ' ' + el.textContent.trim().slice(0, 50);
  const outside = (a, b) => a.left < b.left - 2 || a.right > b.right + 2;
  if (document.documentElement.scrollWidth > innerWidth) errors.push('Page wider than viewport');
  for (const el of document.querySelectorAll('body *')) {
    if (!el.clientWidth || el.closest('svg') || el.matches('input,textarea,iframe,.canvas,.world,.full img')) continue;
    const cs = getComputedStyle(el);
    const dx = el.scrollWidth - el.clientWidth, dy = el.scrollHeight - el.clientHeight;
    if (dx > 2 && cs.overflowX === 'visible') errors.push('Too wide: ' + describe(el));
    if (cs.overflow === 'hidden' && cs.textOverflow !== 'ellipsis' && !/\d/.test(cs.webkitLineClamp)
        && (dy > 3 || dx > 3) && el.textContent.trim() && !el.matches('.thumb'))
      errors.push('Clipped: ' + describe(el));
    const box = el.parentElement?.closest('dialog,header,footer,.card,button');
    const bounds = el.getBoundingClientRect();
    if (box && outside(bounds, box.getBoundingClientRect())) errors.push('Outside parent: ' + describe(el));
    if (el.matches('button,select,dialog') && !el.closest('.world') &&
        outside(bounds, {left: 0, right: innerWidth})) errors.push('Outside viewport: ' + describe(el));
  }
  return errors;
}"""


LAYOUT = """async () => {
  const {layout} = await import('./canvas.js')
  for (const [cols, rounds] of [[5,8],[10,10]]) {
    const versions = []
    for (let n = 0; n < cols*rounds; n++) {
      const parents = n < cols ? [] : ['v'+(n-cols)]
      if (n >= cols && n%3 === 1 && n%cols < cols-1) parents.push('v'+(n-cols+1))
      if (n >= cols*3 && n%5 === 2) parents.push('v'+(n-cols*3))
      versions.push({id:'v'+n, parents, round:Math.floor(n/cols)+1})
    }
    const requests = [{id:'waiting',status:'waiting',from:['v1','v2'],round:rounds+1}]
    const phone = matchMedia('(max-width:767px)').matches
    const width = phone ? 168 : 232
    const {positions, edges} = layout({versions,requests},width,phone?146:180,phone?46:84)
    if (positions.size !== versions.length+1) throw Error('Missing card')
    for (const n of positions.values()) {
      if (!Number.isFinite(n.x)) throw Error('Invalid position')
      for (const other of positions.values()) {
        if (n !== other && Math.abs(n.x-other.x) < width && Math.abs(n.y-other.y) < (phone?146:180))
          throw Error('Overlapping cards '+n.v.id+' '+other.v.id)
      }
      for (const p of n.v.parents || n.v.from) {
        if (!edges.some(e=>e.id===p && e.to===n.v.id && e.child===n)) throw Error('Missing line')
        if (positions.get(p).x >= n.x) throw Error('Not left to right')
      }
    }
  }
}"""


class Check:
    def __init__(self, page, url, width, scheme):
        self.page = page
        self.url = url
        self.phone = width == 390
        self.prefix = f"{width}-{scheme}"
        self.errors = []
        page.set_default_timeout(4500)
        page.add_init_script(f"({DEVICES})()")
        page.on("pageerror", lambda error: self.errors.append(str(error)))
        page.on("console", lambda msg: self.errors.append(msg.text) if msg.type == "error" else None)
        page.on("dialog", self.dialog)
        page.context.route("**/*", self.local_only)

    def dialog(self, dialog):
        self.errors.append("Browser pop-up: " + dialog.message)
        dialog.accept()

    def local_only(self, route):
        if route.request.url.startswith(self.url):
            route.continue_()
        else:
            self.errors.append("External request: " + route.request.url[:100])
            route.abort()

    def button(self, name):
        return self.page.get_by_role("button", name=name, exact=isinstance(name, str))

    def hit(self, target):
        name, on_board = target, '/v/' not in self.page.url
        if isinstance(target, (str, re.Pattern)):
            target = self.button(target)
        if self.phone:
            target.tap()
        else:
            target.click()
        if name == "Refine" and on_board:
            self.page.wait_for_timeout(300)
            if '/v/' in self.page.url:
                from team_check import refine_through
                refine_through(self.page, lambda: self.hit("Refine"))

    def field(self, name):
        return self.page.get_by_label(name, exact=True)

    def card(self, label):
        return self.button(re.compile(r"^" + re.escape(label) + r"\s"))

    def shot(self, name):
        self.page.screenshot(path=SHOTS / f"{self.prefix}-{name}.png")
        self.errors.extend(name + " " + e for e in self.page.evaluate(OVERFLOW))
        assert not self.errors, self.errors

    def board(self):
        # A hash change alone would retain the previous scenario's in-memory edits.
        self.page.goto(self.url + f"?demo&run={time.monotonic_ns()}#/b/coffee")
        expect(self.card("1A")).to_be_visible()
        self.hit("Fit")

    def choose(self, action):
        self.hit(self.card("1A"))
        self.hit("More options")
        self.hit(action + " with")
        self.hit(self.card("1B"))

    def first_visit(self):
        page = self.page
        page.route("**/api/info", lambda r: r.fulfill(json={"mode": "local", "libraryPath": "Temporary boards"}))
        page.route("**/api/boards", lambda r: r.fulfill(json=[]))
        page.route("**/api/ai", lambda r: r.fulfill(json={
            "limit": 5, "spend": 0, "ais": [
                {"id": "openrouter", "name": "OpenRouter", "where": "Windows Credential Manager", "saved": False}
            ]}))
        page.goto(self.url)
        expect(self.button("New board")).to_be_visible()
        expect(page.locator(".library")).to_contain_text("A board keeps every version")
        expect(page.locator("label").filter(has=self.field("Appearance"))).to_contain_text("Theme")
        self.shot("first-visit")
        self.hit("Look at sample boards")
        expect(page).to_have_url(self.url + "?demo")
        expect(self.button(BOARD)).to_be_visible()
        page.route("**/api/boards/trial", lambda r: r.fulfill(json={
            "revision": 1, "historyLength": 1, "jobs": {}, "board": {
                "id": "trial", "title": "Trial", "requests": [], "versions": [{
                    "id": "v", "label": "1A", "round": 1, "title": "First", "by": "You",
                    "createdAt": "2026-01-01", "parents": [], "notes": [], "reviewed": [],
                    "items": [{"id": "a", "part": "Draft", "kind": "text", "text": "First"}]
                }]}}))
        page.route("**/api/boards/trial/stream*", lambda r: r.fulfill(status=204))
        page.goto(self.url + "#/b/trial/v/v")
        self.hit("Refine")
        self.field("What to change").fill("Keep this draft")
        self.hit("Connect an AI")
        expect(page.locator(".ai-settings")).to_contain_text("Windows Credential Manager")
        expect(page.locator(".ai-settings")).to_contain_text("new AI requests stop until next month")
        expect(page.locator("dialog:has(.ask) header")).to_be_hidden()
        self.shot("connect")
        self.hit("Close")
        expect(self.field("What to change")).to_have_value("Keep this draft")
        self.hit("Close")

    def library(self):
        self.page.goto(self.url + "?demo#/")
        expect(self.button(BOARD)).to_be_visible()
        expect(self.page.locator(".library")).to_contain_text(("Tap" if self.phone else "Click") + " any version")
        expect(self.page).to_have_title("Canvas McCanvasFace")
        heading = self.page.locator(".library h1")
        expect(heading).to_have_text("Canvas McCanvasFace")
        assert heading.evaluate("""el => el.scrollWidth <= el.clientWidth &&
            el.getBoundingClientRect().right <= innerWidth &&
            (innerWidth !== 390 || el.clientHeight <= Math.ceil(parseFloat(getComputedStyle(el).lineHeight)))""")
        self.shot("boards")
        for mode in ["Dark", "Light", "System"]:
            self.field("Appearance").select_option(label=mode)
        self.hit("New board")
        self.field("Board name").fill("Bakery")
        self.hit("Create board")
        self.hit("Bakery")
        self.field("Board name").fill("Bread & butter")
        self.hit("Save")
        expect(self.button("Bread & butter")).to_be_visible()
        self.shot("empty")
        self.hit("All boards")
        self.hit("Start again")
        self.hit("Keep my changes")
        expect(self.button("Bread & butter")).to_be_visible()
        self.hit("Start again")
        self.hit("Put the sample back")
        expect(self.button("Bread & butter")).to_have_count(0)
        self.hit(BOARD)
        expect(self.card("1A")).to_be_visible()
        first = self.card("1A").bounding_box()
        assert first["x"] >= 0 and first["width"] >= 120
        expect(self.card("1A")).to_be_in_viewport(ratio=0.99)
        if self.phone:
            expect(self.page.locator(".board-hint")).to_have_text(
                "Tap a card, then tap it again to open it. Drag to move, pinch to zoom.")
        else:
            expect(self.card("4A")).to_be_in_viewport(ratio=0.99)
        for name in (["All boards", "Fit"] if self.phone else ["All boards", "Fit", "Zoom in", "Zoom out"]):
            assert self.button(name).bounding_box()["width"] >= 44, name
        self.page.evaluate(LAYOUT)
        self.shot("board")
        self.hit("Fit")
        expect(self.page.locator(".world iframe")).to_have_count(0)
        cards = self.page.locator(".card")
        expect(cards).to_have_count(11)
        # Four columns side by side on a phone: kept versions stay at least 70 wide, dropped ones are smaller on purpose.
        assert cards.evaluate_all("""cards => {
          const rects = cards.map(c => c.getBoundingClientRect())
          return rects.every((r, i) =>
            r.width > (cards[i].classList.contains('dropped') ? 36 : 70) && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight &&
            rects.slice(i+1).every(s => s.top >= r.bottom || s.bottom <= r.top ||
                                         s.left >= r.right || s.right <= r.left))
        }"""), "Fit must show every sample card separately"
        self.shot("fit")
        # A long embedded demo used to open at story-wide zoom, even on a computer.
        self.page.evaluate("""async () => {
            const {createMemoryStore} = await import('./store-memory.js')
            const {startStudio} = await import('./main.js')
            const store = createMemoryStore({start:['long']})
            store.act(null, 'board.create', {id:'long', title:'Long board'})
            for (let i=0; i<16; i++) store.act('long', 'version.add', {
                id:'v'+i, parents:i ? ['v'+(i-1)] : [], title:'Draft '+i,
                items:[{kind:'text', text:'Draft '+i}]
            })
            startStudio({store, root:document.querySelector('#app'), prefix:'demo', route:'#demo--b--long'})
        }""")
        expect(self.page.locator(".card")).to_have_count(16)
        expect(self.page.locator(".board-hint")).to_have_text(
            "Tap a card, then tap it again to open it. Drag to move, pinch to zoom." if self.phone else
            "Click a card, then click it again to open it. Drag to move, pinch or Ctrl+scroll to zoom.")
        expect(self.card("1A")).to_be_in_viewport(ratio=0.99)
        assert self.card("1A").bounding_box()["width"] >= 120
        self.hit("Fit")
        expect(self.card("16A")).to_be_in_viewport(ratio=0.99)

    def gestures(self):
        self.board()
        card = self.card("1A")
        initial = card.bounding_box()
        if self.phone:
            expect(self.button("Zoom in")).to_have_count(0)
            cdp = self.page.context.new_cdp_session(self.page)

            def touch(event, *points):
                cdp.send("Input.dispatchTouchEvent", {
                    "type": "touch" + event,
                    "touchPoints": [{"id": i, "x": x, "y": y} for i, (x, y) in enumerate(points)],
                })

            touch("Start", (160, 365), (230, 365))
            for delta in range(5, 45, 5):
                touch("Move", (160 - delta, 365), (230 + delta, 365))
            touch("End")
            self.page.wait_for_function(
                "w => document.querySelector('.card').getBoundingClientRect().width > w", arg=initial["width"] + 1
            )
            self.hit("Fit")
            touch("Start", (initial["x"] + 30, initial["y"] + 20))
            self.page.wait_for_timeout(700)
            touch("End")
            self.hit(self.card("1B"))
            self.hit("More options")
            self.hit("Done")
        else:
            self.hit("Zoom in")
            assert card.bounding_box()["width"] > initial["width"]
            self.hit("Zoom out")
            self.hit("Fit")
            mouse = self.page.mouse
            mouse.move(60, 260)
            mouse.down()
            mouse.move(160, 310, steps=6)
            mouse.up()
            self.page.wait_for_function(
                "x => document.querySelector('.card').getBoundingClientRect().left > x", arg=initial["x"] + 20
            )
            self.hit("Fit")
            mouse.move(120, 330)
            mouse.wheel(0, -150)
            self.page.wait_for_function(
                "w => document.querySelector('.card').getBoundingClientRect().width > w", arg=initial["width"] + 1
            )
            self.hit("Fit")
            self.hit(card)
            self.card("1B").click(modifiers=["Shift"])
            self.hit("More options")
            self.hit("Done")

    def selection(self):
        self.board()
        self.hit(self.card("1A"))
        expect(self.card("1A")).to_have_attribute("aria-pressed", "true")
        expect(self.card("3B")).to_have_class(re.compile(r"\brelated\b"))
        expect(self.card("1B")).to_have_class(re.compile(r"\bdim\b"))
        self.shot("selected")
        self.hit("More options")
        self.shot("more")
        self.hit("Select several")
        self.hit(self.card("1B"))
        self.shot("pair")
        self.hit(self.card("1C"))
        expect(self.button("Compare")).to_have_count(0)
        self.hit("More options")
        self.hit("Done")
        self.hit(self.card("1A"))
        self.hit("More options")
        self.hit("Unpick")
        expect(self.card("1A")).not_to_contain_text("Picked")
        self.hit(self.card("1A"))
        self.hit("More options")
        self.hit("Pick")
        expect(self.card("1A")).to_contain_text("Picked")
        expect(self.page.locator(".toast")).to_have_text("Picked 1A.")
        self.hit(self.card("1B"))
        self.hit("Drop")
        expect(self.card("1B")).to_contain_text("Dropped")
        self.hit("Dropped (3)")
        expect(self.card("1B")).to_be_hidden()
        self.hit("Dropped (3)")
        expect(self.card("1B")).to_be_visible()
        self.hit(self.card("1B"))
        self.hit("Restore")
        expect(self.card("1B")).not_to_contain_text("Dropped")
        self.hit("Undo")
        expect(self.card("1B")).to_contain_text("Dropped")
        self.hit("Fit")
        self.hit(self.card("1A"))
        self.hit("More options")
        self.hit("Make main")
        expect(self.card("1A")).to_contain_text("Main")
        expect(self.page.locator(".toast")).to_have_text("1A is now main.")
        self.hit(self.card("1A"))
        self.hit("More options")
        self.hit("Clear main")
        expect(self.card("1A")).not_to_contain_text("Main")
        self.hit(self.card("1B"))
        self.hit("More options")
        self.hit("Compare with")
        self.hit("Cancel")
        expect(self.button("Fit")).to_be_visible()
        self.hit(self.card("1A"))
        self.hit("Refine")
        self.field("What to change").fill("")
        self.hit("Create versions")
        expect(self.page.get_by_text("Say what to change first.")).to_be_visible()
        self.hit("Edit it myself")
        expect(self.field("Title")).to_have_value("")
        self.field("Title").fill("Half done")
        self.page.keyboard.press("Escape")
        expect(self.page.get_by_text(re.compile("isn’t saved yet"))).to_be_visible()
        expect(self.field("Title")).to_have_value("Half done")
        self.hit("Close")
        expect(self.field("Title")).to_have_count(0)

    def multiple(self):
        self.board()
        for action, status in [("Pick", "Picked"), ("Drop", "Dropped"), ("Compare", None), ("Combine", None)]:
            self.hit(self.card("1A"))
            self.hit("More options")
            self.hit("Select several")
            self.hit(self.card("1B"))
            if action in ('Pick', 'Compare'):
                self.hit('More options')
            self.hit('Refine' if action == 'Combine' else action)
            if status:
                for label in ("1A", "1B"):
                    expect(self.card(label)).to_contain_text(status)
            else:
                expect(self.page).to_have_url(re.compile("/" + action.lower() + "/"))
                self.hit("Back to board")

    def notes(self):
        self.board()
        self.hit(self.card("1B"))
        self.hit("More options")
        self.hit("Note")
        self.hit("Dictate Note")
        expect(self.page.get_by_text(re.compile("send the sound"))).to_be_visible()
        self.hit("Dictate Note")
        expect(self.field("Note")).to_have_value("Spoken note")
        self.field("Note on").select_option(label="Cover")
        self.field("Note").fill("Keep the lettering")
        self.hit("Add note")
        expect(self.page.get_by_text("Keep the lettering", exact=True)).to_be_visible()
        self.hit("Edit note")
        self.hit("Cancel edit")
        self.hit(self.button("Edit note").last)
        self.field("Note").last.fill("Use the original type")
        self.hit("Save note")
        expect(self.page.get_by_text("Use the original type", exact=True)).to_be_visible()
        self.shot("notes")
        self.hit(self.button("Remove note").last)
        expect(self.page.get_by_text("Use the original type", exact=True)).to_be_hidden()
        for quick in ("Best colour", "Best layout", "Latest content", "Needs work"):
            self.hit(self.button(quick).first)
        self.hit("Close")

    def changes(self):
        self.board()
        self.hit(self.card("1B"))
        expect(self.page.locator(".actions button")).to_have_text(["Drop", "Refine", "Export", "…"])
        self.hit(self.card("1B"))
        label = "Changes for the next version"
        box = self.field(label)
        expect(box).to_be_in_viewport()
        expect(box).to_have_value("")
        self.hit("Refine")
        expect(self.field("What to change")).to_be_focused()
        assert self.button("Close").bounding_box()["width"] >= 44
        self.hit("Close")
        self.hit("Dictate " + label)
        self.hit("Dictate " + label)
        expect(box).to_have_value("Spoken note")
        box.fill("Keep the window")
        expect(self.page.locator(".changes > small")).to_have_text("Saved")
        self.hit("Back to board")
        expect(self.card("1B")).to_contain_text("1 note")
        self.page.evaluate("window.SpeechRecognition = window.webkitSpeechRecognition = undefined")
        self.hit(self.card("1B"))
        self.hit(self.card("1B"))
        expect(box).to_have_value("Keep the window")
        expect(self.button("Dictate " + label)).to_have_count(0)
        self.hit("Drop")
        self.hit("Restore")
        expect(self.button("Drop")).to_be_visible()
        with self.page.expect_download() as event:
            self.hit("Export")
        with zipfile.ZipFile(event.value.path()) as archive:
            assert archive.testzip() is None
            assert set(archive.namelist()) == {"daybreak.svg", "index.html", "Welcome.txt"}
            assert b"Coffee on the corner" in archive.read("Welcome.txt")
        box.fill("Keep the window and add a table")
        self.hit("Refine")
        expect(self.field("How many versions")).to_have_value("3")
        expect(self.field("What to change")).to_have_value(re.compile("Keep the window and add a table"))
        self.hit("Create versions")
        self.hit("Request details")
        expect(self.page.get_by_role("dialog")).to_contain_text("Keep the window and add a table")

    def version(self):
        self.board()
        self.card("1A").press("Enter")
        expect(self.page).to_have_url(re.compile("/v/"))
        self.shot("version")
        self.hit("Cover")
        self.hit("Full size Cover")
        self.shot("picture")
        self.page.keyboard.press("Escape")
        expect(self.button("Full size Cover")).to_be_focused()
        self.page.keyboard.press("ArrowRight")
        self.hit("Phone")
        if self.phone:
            self.hit("Use this page")
            self.hit("Stop using page")
        self.shot("page")
        self.hit("Computer")
        if self.phone:
            self.hit("More options")
            self.hit("Note")
            self.shot("version-notes")
            self.hit("Close")
            self.hit("More options")
            self.shot("actions")
            self.hit("Close")
        self.hit("Edit title and summary")
        self.field("Title").fill("Bright morning")
        self.field("Summary").fill("A lighter start")
        self.hit("Save")
        initial = self.page.url
        self.hit("Next")
        expect(self.page).not_to_have_url(initial)
        self.hit("Previous")
        expect(self.page).to_have_url(initial)
        self.hit("Back to board")
        expect(self.card("1A")).to_contain_text("Bright morning")
        self.page.go_back()
        expect(self.page).to_have_url(initial)

    def review(self):
        self.board()
        self.hit(re.compile(r"^\d+ to review"))
        self.shot("review")
        self.hit("All")
        self.hit("By part")
        self.shot("parts")
        self.hit("To review")
        self.hit("By version")
        self.hit("Next to review")
        expect(self.page).to_have_url(re.compile("/v/"))
        self.hit(self.page.get_by_role("checkbox").first)
        self.hit("Mark all reviewed")
        parts = self.field("Part")
        for index in range(1, parts.locator("option").count()):
            parts.select_option(index=index)
            expect(self.page.get_by_role("checkbox")).to_be_checked()
        self.hit("Back to board")
        self.hit("2 to review")
        self.hit("By part")
        self.hit(self.page.get_by_role("dialog").get_by_role("button", name=re.compile("^4A ")).first)
        expect(self.page).to_have_url(re.compile("/v/v4a/"))

    def history(self):
        self.board()
        self.hit("History")
        self.shot("history")
        self.hit(self.button(re.compile("Added 1A")).first)
        expect(self.page.locator(".world .card")).to_have_count(1)
        expect(self.page.locator(".world .card[data-id=v1a]")).to_be_visible()
        self.shot("past")
        self.hit("Back to now")
        expect(self.card("1B")).to_be_visible()
        self.hit("History")
        self.hit(self.button(re.compile("Added 1B")).first)
        expect(self.page.locator(".world .card")).to_have_count(2)
        self.hit("Go back to this point")
        expect(self.button("Back to now")).to_be_hidden()
        expect(self.card("1C")).to_be_hidden()
        self.hit("Undo")
        expect(self.card("1C")).to_be_visible()

    def branch(self):
        self.board()
        self.hit(self.card("1A"))
        self.hit("Refine")
        self.shot("branch")
        self.hit("Edit it myself")
        self.field("Title").fill("Early hours")
        self.field("Summary").fill("A new opening time")
        with self.page.expect_file_chooser() as chooser:
            self.hit(self.button("Replace").first)
        chooser.value.set_files({"name": "Sign.txt", "mimeType": "text/plain", "buffer": b"Six am"})
        expect(self.field("Text")).to_have_count(2)
        self.hit(self.button("Remove").first)
        self.field("Text").first.fill("Open from six")
        self.hit("Add text")
        self.field("Part name").last.fill("Address")
        self.field("Text").last.fill("12 Pier Street")
        self.hit("Add link")
        self.field("Link").last.fill("javascript:alert(1)")
        self.hit("Save version")
        expect(self.page.get_by_role("alert")).to_contain_text("https")
        expect(self.field("Title")).to_have_value("Early hours")
        expect(self.field("Text").last).to_have_value("12 Pier Street")
        self.field("Link").last.fill("https://example.org/hours")
        self.shot("editor")
        self.hit("Save version")
        expect(self.card("5A")).to_contain_text("Early hours")
        self.hit("Fit")
        self.hit(self.card("5A"))
        self.hit(self.card("5A"))
        self.field("Part").select_option(label="Address")
        expect(self.page.locator(':text-is("12 Pier Street"):visible')).to_have_count(1)
        self.field("Part").select_option(label="Welcome")
        expect(self.page.locator(':text-is("Open from six"):visible')).to_have_count(1)

    def ask(self):
        self.board()
        self.hit(self.card("1A"))
        self.hit("Refine")
        self.field("How many versions").select_option("2")
        self.field("What to change").fill("Try two new colours")
        self.hit("Create versions")
        waiting = self.page.locator(".waiting").first
        expect(waiting).to_be_visible()
        for name in ["Copy", "Stop all 2"]:
            assert waiting.get_by_role("button", name=name).bounding_box()["height"] >= 44, name
        self.hit("Fit")
        if self.phone:  # zoomed out, the card opens its details
            self.hit("Request details")
        controls = self.page.get_by_role("dialog") if self.phone else self.page.locator(".waiting").first
        self.hit(controls.get_by_role("button", name="Copy", exact=True))
        assert "requests" in self.page.evaluate("window.copied")
        self.shot("waiting")
        if self.phone:
            self.hit("Close")
        self.hit("Request details")
        expect(self.page.get_by_role("dialog")).to_contain_text("Try two new colours")
        self.hit("Close")
        self.hit(self.card("1B"))
        self.hit("More options")
        self.hit("Note")
        self.field("Note").fill("Waiting for the next version")
        expect(self.page.locator('.world button[aria-label^="5B "]')).to_have_count(1)
        expect(self.field("Note")).to_have_value("Waiting for the next version")
        self.hit("Close")
        expect(self.card("5B")).to_be_visible()
        expect(self.card("5A")).to_contain_text("Sample result")
        self.shot("results")
        self.page.keyboard.press("Escape")
        self.hit("Fit")
        self.hit(self.card("1B"))
        self.hit("Refine")
        self.field("What to change").fill("Change the background")
        self.hit("Create versions")
        self.hit("Fit")
        # Below half size the card is too small for 44 px buttons, so Stop lives in Request details, as on a phone.
        tiny = self.page.locator(".world.tiny").count() > 0
        stop = self.page.locator(".waiting").first.get_by_role("button", name="Stop all 3", exact=True)
        if tiny:
            expect(stop).to_be_hidden()
        elif not self.phone:
            assert stop.bounding_box()["height"] >= 44
        if self.phone or tiny:
            self.hit("Request details")
            controls = self.page.get_by_role("dialog")
        self.hit(controls.get_by_role("button", name="Stop all 3", exact=True))
        expect(self.button("Request details")).to_have_count(0)

    def compare(self):
        self.board()
        self.choose("Compare")
        expect(self.page.locator("del").first).to_be_visible()
        expect(self.page.locator("ins").first).to_have_count(1)
        self.shot("compare")
        if self.phone:
            scroller = self.page.locator(".compare")
            start = scroller.evaluate("el => {el.scrollTop = 180; return el.scrollTop}")
            assert start > 0
            self.hit("Show 1B")
            assert abs(scroller.evaluate("el => el.scrollTop") - start) <= 1
            expect(self.page.locator("ins").first).to_be_visible()
            self.hit("Show 1A")
        for name in ("Left version", "Right version"):
            swap = self.field(name)
            previous = swap.input_value()
            swap.select_option(index=2)
            expect(self.button("Pick 1C")).to_be_visible()
            expect(swap).to_have_value("v1c")
            swap.select_option(value=previous)
            expect(self.button("Pick 1C")).to_have_count(0)
            expect(swap).to_have_value(previous)
        if self.phone:
            self.hit("Show 1B")
        self.hit("Pick 1B")
        self.hit("Combine these")
        self.hit("Cover from 1B")
        self.hit("Both Welcome")
        self.shot("combine")
        if self.phone:
            self.hit("Preview")
            expect(self.page.get_by_role("heading", name="Welcome from 1B")).to_be_visible()
            self.shot("preview")
            self.hit("Choose")
        self.hit("Save combined version")
        expect(self.card("5A")).to_contain_text("From 1A and 1B")
        expect(self.card("1B")).to_contain_text("Picked")
        self.shot("combined")
        self.hit("Fit")
        self.hit(self.card("5A"))
        self.hit(self.card("5A"))
        self.hit("Cover")
        self.hit(self.button("From 1B").first)
        expect(self.page).to_have_url(re.compile("/v/v1b/"))
        self.hit("Back to board")
        expect(self.card("1A")).to_be_visible()
        self.page.keyboard.press("Escape")
        self.hit("Fit")
        self.choose("Combine")
        self.hit("Refine")
        self.field("Instructions").fill("Keep the colours of the second version")
        self.shot("blend")
        self.hit("Create versions")
        expect(self.card("6A")).to_contain_text("Sample result")
        expect(self.card("6C")).to_contain_text("Sample result")
        names = [self.card(label).locator(".caption strong").inner_text() for label in ("6A", "6B", "6C")]
        assert len(set(names)) == 3 and all("(3)" not in title for title in names), names

    def upload(self):
        self.board()
        self.page.evaluate("window.SpeechRecognition = window.webkitSpeechRecognition = undefined")
        self.hit("Add")
        expect(self.field("Title")).to_be_visible()
        expect(self.button(re.compile(r"^Dictate "))).to_have_count(0)
        with self.page.expect_file_chooser() as chooser:
            self.hit("Add files")
        chooser.value.set_files(FILE)
        expect(self.field("Part name").first).to_have_value("Menu")
        self.field("Title").fill("Takeaway menu")
        self.shot("upload")
        self.hit("Save version")
        expect(self.card("4C")).to_contain_text("Takeaway menu")
        self.hit("Fit")
        self.hit(self.card("4C"))
        self.hit(self.card("4C"))
        expect(self.page.locator("strong").filter(has_text="Espresso")).to_be_visible()
        expect(self.page.get_by_role("link", name="tea")).to_have_attribute("href", "https://example.org/tea")
        expect(self.page.locator('a[href^="javascript:"]')).to_have_count(0)
        self.shot("markdown")

    def transfer(self):
        self.board()
        self.page.locator(".canvas").evaluate("""canvas => {
          const clipboardData = new DataTransfer()
          clipboardData.setData('text/plain', 'Fresh coffee')
          canvas.dispatchEvent(new ClipboardEvent('paste', {clipboardData, bubbles:true, cancelable:true}))
        }""")
        expect(self.field("Text").last).to_have_value("Fresh coffee")
        self.hit("Save version")
        expect(self.card("4C")).to_be_visible()
        self.hit("Fit")
        self.hit(self.card("1B"))
        self.page.locator(".canvas").evaluate("""canvas => {
          const dataTransfer = new DataTransfer()
          dataTransfer.items.add(new File(['Hot coffee'], 'Window.txt', {type:'text/plain'}))
          canvas.dispatchEvent(new DragEvent('drop', {dataTransfer, bubbles:true, cancelable:true}))
        }""")
        expect(self.page.get_by_text("Branch from 1B", exact=True)).to_be_visible()
        expect(self.field("Text").last).to_have_value("Hot coffee")
        self.hit("Save version")
        expect(self.card("5A")).to_be_visible()

    def run(self):
        failures = []
        for flow in [self.first_visit, self.library, self.selection, self.multiple, self.notes, self.changes, self.version, self.review, self.history,
                     self.branch, self.ask, self.compare, self.upload, self.transfer, self.gestures]:
            self.errors.clear()
            print(self.prefix, flow.__name__, flush=True)
            try:
                flow()
                assert not self.errors, self.errors
            except Exception as error:
                self.page.screenshot(path=SHOTS / f"{self.prefix}-{flow.__name__}-failure.png")
                print(traceback.format_exc(limit=-4))
                print(self.page.url, self.errors, self.page.locator("body").inner_text()[:800], error)
                failures.append(flow.__name__)
        assert not failures, f"{self.prefix} failed {', '.join(failures)}"


def main():
    sys.stdout.reconfigure(errors="backslashreplace")
    sizes = [(1440, 900), (390, 844), (1180, 900)]
    schemes = ("light", "dark")
    only = set(sys.argv[1:])  # for example: 390-dark 1440-light
    unknown = only - {f"{width}-{scheme}" for width, _ in sizes for scheme in schemes}
    if unknown:
        raise SystemExit("Unknown screen: " + ", ".join(sorted(unknown)))
    SHOTS.mkdir(exist_ok=True)
    handler = partial(Static, directory=str(APP))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{server.server_port}/"
        browser = pw.chromium.launch()
        try:
            for width, height in sizes:
                for scheme in schemes:
                    if only and f"{width}-{scheme}" not in only:
                        continue
                    context = browser.new_context(
                        viewport={"width": width, "height": height}, color_scheme=scheme,
                        is_mobile=width == 390, has_touch=width == 390,
                    )
                    try:
                        Check(context.new_page(), url, width, scheme).run()
                    finally:
                        context.close()
        finally:
            browser.close()
            server.shutdown()
    print("No overflow or browser errors detected.")


if __name__ == "__main__":
    main()
