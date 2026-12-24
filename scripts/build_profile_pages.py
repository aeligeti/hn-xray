#!/usr/bin/env python3
"""Write one crawlable HTML page per profile card, plus sitemap.xml.

Reads data/profiles/*.json. Writes p/<username>.html and sitemap.xml.
Does not include the Hacker News about text. Pages carry the handle,
topics, and comment citations.
"""

from __future__ import annotations

import html
import json
import re
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[1]
PROFILES = ROOT / "data" / "profiles"
OUT = ROOT / "p"
SITE = "https://aeligeti.github.io/hn-xray"
CITE = re.compile(r"\[(?:id:)?(\d{6,9})\]")


def esc(value: object) -> str:
    return html.escape(str(value or ""), quote=True)


def cite_links(ids: list[object]) -> str:
    parts = []
    for raw in (ids or [])[:4]:
        if not str(raw).isdigit():
            continue
        parts.append(
            f'<a href="https://news.ycombinator.com/item?id={raw}">#{esc(raw)}</a>'
        )
    return " ".join(parts)


def linkify(text: str) -> str:
    escaped = esc(text)

    def repl(match: re.Match[str]) -> str:
        item_id = match.group(1)
        return f'<a href="https://news.ycombinator.com/item?id={item_id}">#{item_id}</a>'

    return CITE.sub(repl, escaped)


def meta_description(card: dict) -> str:
    text = str(card.get("bestFollowedFor") or card.get("archetype") or "")
    text = CITE.sub("", text)
    text = " ".join(text.split())
    if len(text) > 155:
        text = text[:152].rstrip() + "..."
    return text or f"Public Hacker News comments by {card.get('username', '')}."


def render(card: dict, username: str) -> str:
    topics = [str(tag) for tag in (card.get("domainTags") or []) if tag]
    expertise = [row for row in (card.get("expertise") or []) if isinstance(row, dict) and row.get("topic")]
    stances = [row for row in (card.get("stances") or []) if isinstance(row, dict) and row.get("topic")][:6]
    url = f"{SITE}/p/{quote(username)}.html"
    description = meta_description(card)
    topic_text = ", ".join(topics)
    ld = {
        "@context": "https://schema.org",
        "@type": "ProfilePage",
        "url": url,
        "name": f"{username} — HN X-Ray",
        "description": description,
        "mainEntity": {
            "@type": "Person",
            "name": username,
            "url": f"https://news.ycombinator.com/user?id={quote(username)}",
            "description": description,
            "knowsAbout": topics,
        },
    }
    expertise_html = "".join(
        "<li><strong>{topic}</strong> {cites}</li>".format(
            topic=esc(row.get("topic")),
            cites=cite_links(row.get("evidenceIds") or []),
        )
        for row in expertise
    )
    stance_html = "".join(
        "<li><strong>{topic}</strong>: {position} {cites}</li>".format(
            topic=esc(row.get("topic")),
            position=esc(row.get("position")),
            cites=cite_links(row.get("evidenceIds") or []),
        )
        for row in stances
    )
    best = str(card.get("bestFollowedFor") or "")
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{esc(username)} — HN X-Ray</title>
  <meta name="description" content="{esc(description)}">
  <link rel="canonical" href="{esc(url)}">
  <link rel="sitemap" type="application/xml" href="../sitemap.xml">
  <meta name="robots" content="index,follow">
  <link rel="stylesheet" href="../style.css">
  <script type="application/ld+json">{json.dumps(ld, ensure_ascii=False)}</script>
</head>
<body>
  <main class="container" style="max-width:760px;padding:32px 16px 64px">
    <p><a href="../">HN X-Ray</a></p>
    <h1>{esc(username)}</h1>
    <p>
      <a href="https://news.ycombinator.com/user?id={quote(username)}">Hacker News profile</a>
      · <a href="../#u={quote(username)}">Open in the directory</a>
    </p>
    <p>{esc(card.get("archetype") or "")}</p>
    <p>{esc(topic_text)}</p>
    <p>Automated summary of public comments. Read the linked comment before treating a line as fact.</p>
    {f"<h2>Best followed for</h2><p>{linkify(best)}</p>" if best else ""}
    {f"<h2>Topics</h2><ul>{expertise_html}</ul>" if expertise_html else ""}
    {f"<h2>Positions</h2><ul>{stance_html}</ul>" if stance_html else ""}
  </main>
</body>
</html>
"""


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    names: list[str] = []
    for path in sorted(PROFILES.glob("*.json")):
        card = json.loads(path.read_text(encoding="utf-8"))
        username = str(card.get("username") or path.stem)
        if username != path.stem:
            username = path.stem
        (OUT / f"{username}.html").write_text(render(card, username), encoding="utf-8")
        names.append(username)

    urls = [f"  <url><loc>{SITE}/</loc></url>"]
    urls.extend(
        f"  <url><loc>{SITE}/p/{quote(name)}.html</loc></url>" for name in names
    )
    sitemap = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        + "\n".join(urls)
        + "\n</urlset>\n"
    )
    (ROOT / "sitemap.xml").write_text(sitemap, encoding="utf-8")
    print(f"Wrote {len(names)} profile pages and sitemap.xml")


if __name__ == "__main__":
    main()
