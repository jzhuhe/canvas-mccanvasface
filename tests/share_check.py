"""Run with python tests/share_check.py after installing Playwright and Chrome."""

from functools import partial
from http.server import ThreadingHTTPServer
import re
from threading import Thread

from playwright.sync_api import expect, sync_playwright

expect.set_options(timeout=15000)  # a busy computer is slow, not broken

from ui_check import APP, BOARD, SHOTS, Check, Static


MAYA = "maya@example.com"
HIDDEN = "From a version that isn't shared"
NOTE = "Best layout so far. The opening hours need to stay beside the picture."
DEAD = "The old link is dead. Turning it on again makes a new one."


class Share(Check):
    def panel(self, name=BOARD):
        self.hit("Share")
        dialog = self.page.get_by_role("dialog", name="Share " + name, exact=True)
        expect(dialog).to_be_visible()
        return dialog

    def switch(self, name):
        return self.page.get_by_role("switch", name=name, exact=True)

    def layout(self, dialog, name):
        self.shot("share-" + name)
        assert dialog.evaluate("""d => [d,d.querySelector('.sheet-body')].every(
            el => el.scrollWidth <= el.clientWidth + 1)""")
        if self.phone:
            bounds = dialog.bounding_box()
            assert bounds["width"] == 390 and bounds["height"] == 844, bounds
            assert dialog.evaluate("""d => [...d.querySelectorAll('button,select,input,[role=switch]')]
                .every(el => !el.getClientRects().length || el.getBoundingClientRect().height >= 44)""")

    def defaults(self, dialog):
        body = dialog.locator(".sheet-body")
        expect(body.locator(":scope > :first-child")).to_have_text("Preview. Nothing is sent and no link works yet.")
        expect(body.locator(":scope > :last-child")).to_have_text("Boards stay on your computer until you share them.")
        for text in ("Who can open it", "Only you", "Add people", "You", "Owner", "Link",
                     "What people with the link can see",
                     "View: look and compare. Comment: also leave notes. Edit: also add, branch and combine."):
            expect(dialog.get_by_text(text, exact=True)).to_be_visible()
        expect(self.field("Permission").locator("option")).to_have_text(["Can view", "Can comment", "Can edit"])
        expect(self.field("Link").locator("option")).to_have_text(
            ["Off", "Anyone can view", "Anyone can comment", "Anyone can edit"])
        expect(self.field("Link").locator("option:checked")).to_have_text("Off")
        expect(self.button("Copy link")).to_have_count(0)
        for name in ("Show dropped versions", "Show notes"):
            expect(self.switch(name)).not_to_be_checked()

    def people(self, dialog):
        email = self.field("Email")
        add = dialog.get_by_role("button", name="Add", exact=True)
        email.fill("bad-address")
        self.hit(add)
        expect(dialog.get_by_role("alert").filter(has_text=re.compile("email", re.I))).to_be_visible()
        email.fill(MAYA)
        self.field("Permission").select_option(label="Can comment")
        email.press("Enter")
        expect(dialog.get_by_text("You and Maya", exact=True)).to_be_visible()
        permission = self.field("Permission for " + MAYA)
        expect(permission.locator("option:checked")).to_have_text("Can comment")
        permission.select_option(label="Can edit")
        email.fill(MAYA.upper())
        self.hit(add)
        expect(dialog.get_by_role("alert").filter(has_text=re.compile("already", re.I))).to_be_visible()
        expect(permission).to_have_count(1)
        other = "averylongemailaddressfortestingthephonewidth@example.com"
        email.fill(other)
        self.hit(add)
        expect(dialog.get_by_text(other, exact=True)).to_be_visible()
        text = dialog.inner_text()
        assert text.index("Owner") < text.index(MAYA) < text.index(other)
        self.layout(dialog, "people")
        self.hit("Remove " + other)
        expect(dialog.get_by_text(other, exact=True)).to_have_count(0)
        self.hit("Close")
        expect(self.button("Share")).to_be_focused()
        self.panel()
        expect(permission.locator("option:checked")).to_have_text("Can edit")

    def links(self, dialog):
        link = self.field("Link")
        address = dialog.locator(".sample-address")
        link.select_option(label="Anyone can view")
        expect(dialog).to_contain_text("You, Maya and anyone with the link")
        first = address.input_value()
        assert re.fullmatch(r"(https://)?boards\.example/b/[\w-]+", first), first
        expect(address).not_to_be_editable()
        expires = self.field("Expires")
        expect(expires.locator("option:checked")).to_have_text("30 days")
        expect(expires.locator("option")).to_have_text(["1 day", "7 days", "30 days", "Never"])
        for days in (30, 1, 7):
            expires.select_option(label="1 day" if days == 1 else f"{days} days")
            date = self.page.evaluate("""days => {
                const d = new Date()
                d.setDate(d.getDate()+days)
                return d.toLocaleDateString('en-US', {dateStyle:'medium'})
            }""", days)
            expect(dialog).to_contain_text(date)
        expires.select_option(label="Never")
        expect(dialog).not_to_contain_text(date)
        link.select_option(label="Anyone can comment")
        expect(address).to_have_value(first)
        self.hit("Copy link")
        expect(dialog).to_contain_text("Copied. This is a sample link.")
        assert self.page.evaluate("window.copied") == first
        self.layout(dialog, "link")
        self.hit("Turn off link")
        expect(dialog).to_contain_text(DEAD)
        expect(link.locator("option:checked")).to_have_text("Off")
        expect(address).to_have_count(0)
        expect(dialog.get_by_text("You and Maya", exact=True)).to_be_visible()
        link.select_option(label="Anyone can edit")
        second = address.input_value()
        assert second and second != first
        link.select_option(label="Off")
        expect(dialog).to_contain_text(DEAD)
        link.select_option(label="Anyone can edit")
        assert address.input_value() not in ("", first, second)
        return address.input_value()

    def readonly(self):
        expect(self.page.get_by_text("This is what someone who can view sees", exact=True)).to_be_visible()
        expect(self.button("Back to editing")).to_be_visible()
        expect(self.button(re.compile(r"^(Add|Pick|Unpick|Drop|Restore|Refine|Export|Again|Branch|Combine|History|Undo|Edit|Share|"
                                      r"Mark all|Actions|Make main|Clear main|Remove)\b"))).to_have_count(0)
        expect(self.page.locator("textarea, input, [contenteditable=true]")).to_have_count(0)

    def as_viewer(self):
        self.hit("See it as a viewer")
        expect(self.page.get_by_role("dialog")).to_have_count(0)
        self.hit("Fit")
        self.readonly()

    def viewer(self):
        page = self.page
        self.as_viewer()
        expect(page.locator(".card")).to_have_count(8)
        # Seven lines. One passes an empty column, so it is drawn in two pieces.
        expect(page.locator(".world path")).to_have_count(8)
        for label in ("1B", "1C", "2B"):
            expect(self.card(label)).to_have_count(0)
        expect(self.card("2C")).to_contain_text(HIDDEN)
        expect(self.card("2C")).not_to_have_accessible_name(re.compile("note|1B"))
        page.locator(".canvas").evaluate("""el => {
            const data = new DataTransfer()
            data.setData('text/plain','No edits')
            el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,clipboardData:data}))
            el.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:data}))
        }""")
        expect(page.get_by_role("dialog")).to_have_count(0)
        self.hit(self.card("2C"))
        self.readonly()
        self.shot("share-viewer")
        self.hit("Open")
        expect(self.field("Part").locator("option")).to_have_count(5)
        parts = self.field("Part").locator("option").all_inner_texts()
        assert [t.split(" · ")[0] for t in parts] == ["All parts", "Cover", "Home", "Welcome", "Coffee guide"], parts
        self.readonly()
        expect(page.locator("body")).not_to_contain_text(NOTE)
        expect(page.get_by_text(re.compile("^Notes"))).to_have_count(0)
        expect(self.button("1B")).to_have_count(0)
        self.hit("Cover")
        self.hit("Full size Cover")
        self.hit("Close")
        self.field("Part").select_option(index=2)
        self.hit("Phone")
        expect(page.frame_locator("iframe").get_by_text("At the bar")).to_be_visible()
        expect(page.locator('a[href^="http"]')).to_have_count(0)
        for text in ("Stay for a second cup", "How we brew", "https://example.com/brewing"):
            self.field("Part").select_option(index=3 if text.startswith("Stay") else 4)
            item = page.locator("article").get_by_text(text, exact=True)
            item.scroll_into_view_if_needed()
            expect(item).to_be_in_viewport()
        self.shot("share-items")
        self.hit("Previous")
        expect(page.locator("header")).to_contain_text("2A")
        self.readonly()
        self.hit("Back to board")
        self.hit("Fit")
        self.hit(self.card("1A"))
        self.hit("Compare with")
        self.hit(self.card("2A"))
        expect(self.field("Left version").locator("option")).to_have_count(8)
        self.readonly()
        self.hit("Back to board")
        self.hit("Back to editing")
        expect(self.button("Add")).to_be_visible()
        expect(self.card("1B")).to_contain_text("Dropped")
        dialog = self.panel()
        for name in ("Show dropped versions", "Show notes"):
            self.hit(self.switch(name))
            expect(self.switch(name)).to_be_checked()
        self.layout(dialog, "switches")
        self.as_viewer()
        expect(page.locator(".card")).to_have_count(11)
        expect(page.locator(".world path")).to_have_count(9)
        expect(self.card("2C")).not_to_contain_text(HIDDEN)
        self.card("2C").press("Enter")
        note = page.get_by_text(NOTE, exact=True)
        note.scroll_into_view_if_needed()
        expect(note).to_be_in_viewport()
        self.readonly()
        self.shot("share-notes")
        self.hit("Back to editing")
        expect(self.button("History")).to_be_visible()
        self.panel()
        self.hit(self.switch("Show dropped versions"))
        self.as_viewer()
        expect(self.card("1B")).to_have_count(0)
        expect(self.card("2C")).to_contain_text(HIDDEN)
        expect(self.card("2C")).to_contain_text("1 note")
        self.hit("Back to editing")

    def outside_demo(self):
        # Load the HTTP app with a text-only board, without touching the user's library.
        page = self.page
        prepared = page.evaluate("""async () => {
            const {sample} = await import('./sample.js')
            const {createMemoryStore} = await import('./store-memory.js')
            const events = structuredClone(sample.events.slice(0,2))
            events[1].args.items = events[1].args.items.filter(i => i.kind === 'text')
            return createMemoryStore({...sample, events}).load('coffee')
        }""")
        page.add_init_script("window.EventSource = class { close() {} }")
        page.route(self.url + "api/info", lambda route: route.fulfill(json={"mode": "local"}))
        page.route(self.url + "api/boards/coffee", lambda route: route.fulfill(json=prepared))
        page.goto(self.url + "#/b/coffee")
        expect(self.card("1A")).to_be_visible()
        expect(self.button("History")).to_be_visible()
        expect(self.button("Share")).to_have_count(0)

    def run(self):
        page = self.page
        self.board()
        self.hit(self.card("1B"))
        self.hit("Drop")
        expect(self.card("1B")).to_contain_text("Dropped")
        expect(page.locator("header .review-count + button")).to_have_text("Share")
        assert self.button(BOARD).bounding_box()["width"] >= 110
        self.shot("share-board")
        requests = []
        page.on("request", lambda req: requests.append(req.url) if req.url.startswith("http") else None)
        dialog = self.panel()
        self.defaults(dialog)
        self.layout(dialog, "defaults")
        page.keyboard.press("Escape")
        expect(self.button("Share")).to_be_focused()
        self.people(self.panel())
        address = self.links(dialog)
        self.viewer()
        self.hit("All boards")
        self.hit("New board")
        self.field("Board name").fill("Bakery")
        self.hit("Create board")
        self.defaults(self.panel("Bakery"))
        self.as_viewer()
        expect(page.get_by_text("No versions yet.")).to_be_visible()
        self.hit("Back to editing")
        expect(self.button("Add a new starting version")).to_be_visible()
        self.hit("All boards")
        self.hit(BOARD)
        self.panel()
        expect(dialog.locator(".sample-address")).to_have_value(address)
        expect(self.switch("Show notes")).to_be_checked()
        assert not requests, requests
        page.reload()
        self.defaults(self.panel())
        self.outside_demo()
        assert not self.errors, self.errors


def main():
    SHOTS.mkdir(exist_ok=True)
    handler = partial(Static, directory=str(APP))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{server.server_port}/"
        browser = pw.chromium.launch(channel="chrome")
        try:
            for width, height in [(1440, 900), (390, 844)]:
                for scheme in ("light", "dark"):
                    print(width, scheme, flush=True)
                    context = browser.new_context(
                        viewport={"width": width, "height": height}, color_scheme=scheme,
                        is_mobile=width == 390, has_touch=width == 390, locale="en-US",
                    )
                    try:
                        Share(context.new_page(), url, width, scheme).run()
                    finally:
                        context.close()
        finally:
            browser.close()
            server.shutdown()
    print("Share checks passed.")


if __name__ == "__main__":
    main()
