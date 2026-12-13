# HN X-Ray

A static directory of Hacker News commenters. Live threads load in the browser from the official Hacker News Firebase and Algolia APIs. Each card is a precomputed summary of public comments: the handle, the person's own About text, the topics they write about, and the positions they argued, with links back to those comments.

Summaries are automated and can be wrong. A line can mention a workplace, a place, or an opinion when the comments did. Read the linked comment before treating it as fact. The About text is shown as the person published it, including any contact details they chose to post.

## Pages

- **Live HN X-Ray** shows Top, Best, New, Show HN, and Ask HN, then marks commenters who are in this directory.
- **Experts** is the directory of 4,225 cards. Search by handle, topic, or the one-line description.
- **About** describes how the scores and citations are meant to be read.

## Data

`data/index.json` is the search index. `data/profiles/<username>.json` is one card.

This repository is only the public snapshot. The profiler that builds the cards is not here.

## Local preview

```bash
python3 -m http.server 8080
```

Open http://127.0.0.1:8080/
