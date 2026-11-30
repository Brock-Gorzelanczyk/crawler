# Cache-busting: sets every ?v= on a local file reference in the pages to the first 8 hex of that file's sha1.
# GitHub Pages caches for 10 minutes; a new ?v= makes phones fetch the new file. Run after changing any asset or script.
# It also copies CONTACT_EMAIL from site.js (the one place the contact address lives) into each page's
# <a data-contact-email> link, so the address is in the HTML even without JavaScript; site.js sets it again at runtime.
import hashlib, pathlib, re
root = pathlib.Path(__file__).parent
PAGES = ["index.html", "terms.html", "privacy.html"]
REF = r'((?:assets/[\w.-]+|app\.js|site\.js))\?v=[\w]+'
email = re.search(r'const CONTACT_EMAIL = "([^"@\s]+@[^"\s]+)";', (root / "site.js").read_text()).group(1)
def sub(m):
    f = root / m.group(1)
    return m.group(1) + "?v=" + hashlib.sha1(f.read_bytes()).hexdigest()[:8] if f.exists() else m.group(0)
for name in PAGES:
    page = root / name
    t = re.sub(REF, sub, page.read_text())
    t = re.sub(r'<a data-contact-email href="mailto:[^"]*">[^<]*</a>', f'<a data-contact-email href="mailto:{email}">{email}</a>', t)
    page.write_text(t)
    for m in sorted(set(re.findall(r'(?:assets/[\w.-]+|app\.js|site\.js)\?v=\w+', t))): print(name, m)
