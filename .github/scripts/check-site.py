"""Check the static homepage's same-page links and assets under a project path."""

from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urlsplit


class HomePage(HTMLParser):
    def __init__(self):
        super().__init__()
        self.ids = set()
        self.references = []
        self.errors = []

    def handle_starttag(self, tag, attrs):
        for name, value in attrs:
            if name == "id":
                if not value or value in self.ids:
                    self.errors.append(f"line {self.getpos()[0]}: empty or duplicate id {value!r}")
                self.ids.add(value)
            if name in ("href", "src"):
                self.references.append((self.getpos()[0], tag, name, value))


def main():
    docs = (Path(__file__).resolve().parents[2] / "docs").resolve()
    index = docs / "index.html"
    if not index.is_file() or not (docs / ".nojekyll").is_file():
        raise SystemExit("Expected docs/index.html and docs/.nojekyll")

    page = HomePage()
    page.feed(index.read_text(encoding="utf-8"))
    page.close()
    for line, tag, name, value in page.references:
        url = urlsplit(value or "")
        if tag == "a" and name == "href" and url.scheme == "https" and url.netloc:
            continue
        path = unquote(url.path)
        target = (docs / path).resolve() if path else index
        if not value or url.scheme or url.netloc or path.startswith("/") or not target.is_relative_to(docs):
            page.errors.append(f"line {line}: use a relative path or an HTTPS link, got {value!r}")
        elif not target.is_file():
            page.errors.append(f"line {line}: missing file for {value!r}")
        elif target == index and url.fragment and unquote(url.fragment) not in page.ids:
            page.errors.append(f"line {line}: missing homepage anchor {value!r}")

    if page.errors:
        raise SystemExit("\n".join(page.errors))
    print(f"Checked {len(page.references)} homepage references and {len(page.ids)} IDs")


if __name__ == "__main__":
    main()
