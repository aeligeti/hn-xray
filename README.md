# HN X-Ray

A static citation directory of Hacker News commenters. The page loads live threads in your browser from the official Hacker News Firebase and Algolia APIs. There is no server in the middle, and this project is separate from network proxy and scanning tools that share the X-Ray name.

Live demo: <https://aeligeti.github.io/hn-xray/>

A thread mixes firsthand specialists with drive-by comments. The handle alone does not say who has written about the subject. Each card is a precomputed summary of public comments: the topics they write about, the positions they argued, and links back to those comments.

![Live tab. The page loads Hacker News stories in the browser and marks commenters from this directory.](assets/live.png)

![Experts tab. Search 4,225 commenter cards by handle, topic, or description.](assets/experts.png)

![Static profile page for one commenter, with topics and links to the cited Hacker News comments.](assets/profile.png)

## Pages

- **Live HN X-Ray** shows Top, Best, New, Show HN, and Ask HN, then marks commenters who are in this directory.
- **Experts** is the directory of 4,225 cards. Search by handle, topic, or the one-line description.
- **About** describes how the scores and citations are meant to be read.
- **Profile pages** at `p/<username>.html` are plain HTML for each card, listed in [`sitemap.xml`](sitemap.xml). The same card opens in the app at `#u=<username>`.

## Caution

Summaries are automated and can be wrong. A line can mention a workplace, a place, or an opinion when the comments did. Read the linked comment before treating it as fact. The About text is shown in the app as the person published it, including any contact details they chose to post. The static profile pages leave that About text out and keep the handle, topics, and citations.

## Data

`data/index.json` is the search index. `data/profiles/<username>.json` is one card. Rebuild the HTML pages with:

```bash
python3 scripts/build_profile_pages.py
```

This repository is only the public snapshot. The profiler that builds the cards is not here.
