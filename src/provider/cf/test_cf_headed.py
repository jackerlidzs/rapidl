"""
Test CF solving in headed (non-headless) mode.
Usage: python src/provider/cf/test_cf_headed.py
"""
import json
import time
from playwright.sync_api import sync_playwright
from playwright_stealth import Stealth

stealth = Stealth()

with stealth.use_sync(sync_playwright()) as p:
    browser = p.chromium.launch(
        headless=False,
        args=["--disable-blink-features=AutomationControlled"]
    )
    ctx = browser.new_context(
        viewport={"width": 1280, "height": 800},
        locale="en-US",
    )
    page = ctx.new_page()
    page.goto(
        "https://forum.mobilism.me/ucp.php?mode=register",
        wait_until="domcontentloaded",
        timeout=60000,
    )

    start = time.time()
    solved = False
    while time.time() - start < 45:
        t = page.title()
        print(f"[{int(time.time()-start)}s] title={t}", flush=True)
        if "just a moment" not in t.lower():
            solved = True
            break
        time.sleep(2)

    if solved:
        time.sleep(2)
        cookies = ctx.cookies()
        cf = [c for c in cookies if c["name"] == "cf_clearance"]
        html = page.content()
        has_ft = "form_token" in html
        print(f"SOLVED! cf_clearance={'YES' if cf else 'NONE'} html_len={len(html)} has_form_token={has_ft}")

        # Write cookie file
        lines = ["# Netscape HTTP Cookie File", ""]
        for c in cookies:
            d = c["domain"]
            s = "TRUE" if c.get("secure") else "FALSE"
            e = str(int(c.get("expires", -1))) if c.get("expires", -1) > 0 else "0"
            lines.append(f"{d}\tTRUE\t{c['path']}\t{s}\t{e}\t{c['name']}\t{c['value']}")
        with open("cookies/provider_session.txt", "w") as f:
            f.write("\n".join(lines) + "\n")
        print("Cookies written to cookies/provider_session.txt")

        # Also output JSON
        result = {
            "success": True,
            "cf_clearance": cf[0]["value"] if cf else None,
            "cookie_count": len(cookies),
            "has_form_token": has_ft,
        }
        print(json.dumps(result))
    else:
        print("FAILED to solve CF challenge in 45s")

    browser.close()
