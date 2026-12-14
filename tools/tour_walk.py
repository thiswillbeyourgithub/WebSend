# /// script
# dependencies = ["playwright==1.61.0"]
# ///
"""Headless walk of WebSend's guided tours (src/public/js/tour-steps.js).

Serves the site (node src/server.js on a free local port), then for every page
(landing, send, receive) and both languages, in a fresh browser profile:

  1. the tour starts by itself on the first visit;
  2. every step is played with real mouse clicks (Next, or the highlighted
     element itself for hands-on steps) and must be reached, in order;
  3. the end state is clean: no tour node left, window.__TOUR_ACTIVE__ false,
     no body.touring, sidebar closed;
  4. a reload does not start it again; ?tour=1 and the sidebar's "Guided tour"
     button replay it, Esc and Skip end it cleanly;
  5. no console error fired.

Run after any UI change (see CLAUDE.md):

    uv run tools/tour_walk.py [--shots DIR]     # DIR: one screenshot per step

Exit code 0 when every check passes. Written with Claude Code.
"""
import argparse
import os
import socket
import subprocess
import sys
import time
import urllib.request

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PAGES = {"index": "/", "send": "/send.html", "receive": "/receive.html"}
CLEAN = """() => ({
    nodes: document.querySelectorAll('.tour-ring, .tour-shield, .tour-bubble').length,
    active: !!window.__TOUR_ACTIVE__,
    touring: document.body.classList.contains('touring'),
    sidebar: !!document.querySelector('#sidebar.visible'),
})"""
CLEAN_OK = {"nodes": 0, "active": False, "touring": False, "sidebar": False}


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait_state(pg, prev_index, timeout_ms=4000):
    """Wait until the tour left step `prev_index` (or ended); return the new state."""
    deadline = time.time() + timeout_ms / 1000
    while time.time() < deadline:
        st = pg.evaluate("Tour.state()")
        if st is None or (st["index"] != prev_index and not st["waiting"]):
            return st
        pg.wait_for_timeout(50)
    raise AssertionError(f"tour stuck on step {prev_index}")


def first_state(pg, timeout_ms=4000):
    deadline = time.time() + timeout_ms / 1000
    while time.time() < deadline:
        st = pg.evaluate("window.Tour && Tour.state()")
        if st and not st["waiting"]:
            return st
        pg.wait_for_timeout(50)
    return None


def walk(pg, page, lang, shots):
    """Play the running tour to its end with real clicks; return the step ids reached."""
    steps = pg.evaluate(f"WebSendTour.STEPS.{page}.map(s => ({{id: s.id, target: s.target || null}}))")
    st = first_state(pg)
    assert st, f"{page}/{lang}: tour did not auto-start on the first visit"
    reached = []
    while st:
        reached.append(st["id"])
        if shots:
            pg.wait_for_timeout(900)  # let the target settle (sidebar slide, scroll) and the ring follow
            pg.screenshot(path=os.path.join(shots, f"{page}_{lang}_{st['index'] + 1:02d}_{st['id']}.png"))
        if st["interactive"]:
            assert pg.is_disabled(".tour-next"), f"{st['id']}: Next must wait for the action"
            pg.click(steps[st["index"]]["target"])  # real mouse, through the shield's hole
        else:
            pg.click(".tour-next")
        st = wait_state(pg, st["index"])
    return [s["id"] for s in steps], reached


def check_page(browser, base, page, lang, shots):
    ctx = browser.new_context(viewport={"width": 420, "height": 860}, locale=lang)
    pg = ctx.new_page()
    errors = []
    pg.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    pg.on("pageerror", lambda e: errors.append(str(e)))
    url = base + PAGES[page]
    pg.goto(url)
    expected, reached = walk(pg, page, lang, shots)
    assert reached == expected, f"{page}/{lang}: reached {reached}, expected {expected}"
    assert pg.evaluate(CLEAN) == CLEAN_OK, f"{page}/{lang}: dirty end state {pg.evaluate(CLEAN)}"

    pg.reload()
    pg.wait_for_timeout(800)
    assert pg.evaluate("Tour.state()") is None, f"{page}/{lang}: tour started again after a reload"

    pg.goto(url + "?tour=1")
    assert first_state(pg), f"{page}/{lang}: ?tour=1 did not start the tour"
    assert "tour=" not in pg.url, f"{page}/{lang}: ?tour=1 left in the URL"
    pg.keyboard.press("Escape")
    pg.wait_for_timeout(100)
    assert pg.evaluate(CLEAN) == CLEAN_OK, f"{page}/{lang}: Esc left {pg.evaluate(CLEAN)}"

    pg.click("#kebab-btn")
    pg.click("#sidebar-tour-btn")
    assert first_state(pg), f"{page}/{lang}: the sidebar button did not start the tour"
    pg.click(".tour-skip")
    pg.wait_for_timeout(100)
    assert pg.evaluate(CLEAN) == CLEAN_OK, f"{page}/{lang}: Skip left {pg.evaluate(CLEAN)}"

    assert not errors, f"{page}/{lang}: console errors {errors}"
    ctx.close()
    print(f"ok  {page:<8} {lang}  {' > '.join(reached)}")


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--shots", help="directory for one screenshot per step")
    args = ap.parse_args()
    if args.shots:
        os.makedirs(args.shots, exist_ok=True)
    port = free_port()
    base = f"http://127.0.0.1:{port}"
    env = dict(os.environ, PORT=str(port), DEV_FORCE_CONNECTION="DIRECT", STUN_GOOGLE_FALLBACK="false",
               ALLOWED_ORIGINS=base, TEST_DISABLE_RATE_LIMIT="1")
    srv = subprocess.Popen(["node", "server.js"], cwd=os.path.join(ROOT, "src"), env=env,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    failed = 0
    try:
        for _ in range(100):
            try:
                urllib.request.urlopen(base + "/api/config")
                break
            except OSError:
                time.sleep(0.1)
        with sync_playwright() as p:
            browser = p.chromium.launch()
            for page in PAGES:
                for lang in ("en-US", "fr-FR"):
                    try:
                        check_page(browser, base, page, lang, args.shots)
                    except AssertionError as e:
                        failed += 1
                        print(f"FAIL {e}")
            browser.close()
    finally:
        srv.terminate()
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
