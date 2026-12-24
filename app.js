(() => {
  'use strict';

  const $ = (sel) => document.querySelector(sel);
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const linkifyCites = (text) =>
    esc(text).replace(/\[(?:id:)?(\d{6,9})\]/g, (_, id) =>
      `<a class="cite-link" href="https://news.ycombinator.com/item?id=${id}" target="_blank" rel="noopener">#${id}</a>`
    );

  const citeLinks = (ids) =>
    (ids || [])
      .slice(0, 4)
      .map((id) => `<a class="cite-link" href="https://news.ycombinator.com/item?id=${id}" target="_blank" rel="noopener">#${id}</a>`)
      .join('');

  const timeAgo = (unixSec) => {
    if (!unixSec) return '';
    const diff = Math.max(0, Math.floor(Date.now() / 1000) - unixSec);
    if (diff < 60) return `${diff}s ago`;
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    return `${Math.floor(diff / 86400)}d ago`;
  };

  const hostFromUrl = (url) => {
    if (!url) return '';
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return '';
    }
  };

  function safeHttpUrl(href) {
    const url = String(href || '').trim();
    return /^https?:\/\//i.test(url) ? url : '';
  }

  function cleanHnHtmlLinks(html) {
    if (!html) return '';
    return String(html).replace(/<a\b([^>]*)>[\s\S]*?<\/a>/gi, (_, attrs) => {
      const hrefMatch = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      const href = safeHttpUrl(hrefMatch ? (hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3] ?? '') : '');
      if (!href) return 'article';
      return `<a href="${esc(href)}" target="_blank" rel="noopener">article</a>`;
    });
  }

  const FB_BASE = 'https://hacker-news.firebaseio.com/v0';
  const ALGOLIA_BASE = 'https://hn.algolia.com/api/v1';

  let DATA = null;
  let PROFILE_MAP = new Map(); // username -> compact index row
  let loadedStories = [];
  let threadCache = new Map(); // storyId -> parsed thread object
  let currentThread = null;
  let threadFilter = 'all';
  let pulseGeneration = 0;
  let convergenceHours = 24;
  let convergenceCollapsed = false;
  let convergenceItems = [];

  let filteredPractitioners = [];
  let practitionerPageLimit = 48;

  // ── Theme Toggle (Dark / Light) ───────────────────────────────
  function syncThemeButton() {
    const btn = $('#theme-toggle');
    if (!btn) return;
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    btn.textContent = isLight ? '🌙' : '☀️';
    btn.title = isLight ? 'Switch to dark mode' : 'Switch to light mode';
  }
  syncThemeButton();

  const themeBtn = $('#theme-toggle');
  if (themeBtn) {
    themeBtn.addEventListener('click', () => {
      const next = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
      if (next === 'light') {
        document.documentElement.setAttribute('data-theme', 'light');
      } else {
        document.documentElement.removeAttribute('data-theme');
      }
      try {
        localStorage.setItem('hnxray-theme', next);
      } catch {
        // ignore storage restrictions
      }
      syncThemeButton();
    });
  }

  // ── Navigation & Tabs ─────────────────────────────────────────
  function switchTab(tabName) {
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabName));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tabName}`));
  }

  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  $('#brand-home').addEventListener('click', () => {
    switchTab('hn');
    showStoryList();
  });

  function practitionerPills(p, maxDomains = 2) {
    if (!p) return '';
    const doms = (p.d || [])
      .slice(0, maxDomains)
      .map((d) => `<span class="pill pill-domain">${esc(d)}</span>`)
      .join('');
    return `<span class="pill pill-depth" title="Weighted firsthand authority across technical topics">Depth ${p.dp}/10</span>` +
      (p.c ? `<span class="pill pill-cites" title="Audited HN comment citations">${p.c} cites</span>` : '') +
      doms;
  }

  // ── Where Experts Are Commenting (Last 24h / 48h) ─────────────
  function renderConvergenceStrip() {
    const host = $('#hn-convergence');
    if (!host) return;
    if (!convergenceItems.length) {
      host.classList.add('hidden');
      host.innerHTML = '';
      return;
    }
    host.classList.remove('hidden');
    host.innerHTML = `
      <div class="convergence-head">
        <div class="convergence-title">
          <strong>🔥 Expert Hotspots (Last ${convergenceHours}h)</strong>
          <span class="pill pill-depth">${convergenceItems.length} threads with 3+ domain experts</span>
          <span class="meta-text">Recent HN discussions where multiple top domain specialists jumped in</span>
        </div>
        <div class="convergence-actions">
          <button type="button" class="btn-mini ${convergenceHours === 24 ? 'active' : ''}" data-conv-hours="24">24h</button>
          <button type="button" class="btn-mini ${convergenceHours === 48 ? 'active' : ''}" data-conv-hours="48">48h</button>
          <button type="button" class="btn-mini" id="btn-conv-toggle">${convergenceCollapsed ? 'Expand ▾' : 'Collapse ▴'}</button>
        </div>
      </div>
      ${
        convergenceCollapsed
          ? ''
          : `<div class="convergence-grid">
              ${convergenceItems
                .map(
                  (t) => `
                <div class="convergence-card">
                  <div class="convergence-card-title" data-open-thread="${t.storyId}">${esc(t.title)}</div>
                  <div class="pills">
                    <span class="pill pill-depth">${t.specialists.length} experts</span>
                    ${t.topDomain ? `<span class="pill pill-domain">${esc(t.topDomain)}</span>` : ''}
                    <a class="cite-link" href="https://news.ycombinator.com/item?id=${t.storyId}" target="_blank" rel="noopener">HN ↗</a>
                  </div>
                  <div class="pills">
                    ${t.specialists
                      .slice(0, 5)
                      .map(
                        (s) =>
                          `<span class="pill pill-handle" title="${esc(s.a)}" data-dossier="${esc(s.u)}">${esc(s.u)}</span>`
                      )
                      .join('')}
                    ${t.specialists.length > 5 ? `<span class="pill">+${t.specialists.length - 5}</span>` : ''}
                  </div>
                </div>`
                )
                .join('')}
            </div>`
      }
    `;
  }

  async function loadPractitionerConvergence() {
    if (!DATA) return;
    const mods = new Set(['dang', 'tomhow']);
    const specialists = DATA.profiles
      .filter((p) => p.dp >= 8.5 && !mods.has(p.u.toLowerCase()))
      .slice(0, 360)
      .map((p) => p.u);

    if (!specialists.length) return;
    const cutoff = Math.floor(Date.now() / 1000) - convergenceHours * 3600;
    const chunks = [];
    for (let i = 0; i < specialists.length; i += 120) chunks.push(specialists.slice(i, i + 120));

    const byStory = new Map();
    try {
      await Promise.all(
        chunks.map(async (ch) => {
          const authorTag = `(${ch.map((u) => `author_${u}`).join(',')})`;
          const qs = new URLSearchParams({
            tags: `comment,${authorTag}`,
            numericFilters: `created_at_i>${cutoff}`,
            hitsPerPage: '250',
          });
          const res = await fetchJson(`${ALGOLIA_BASE}/search_by_date?${qs}`);
          for (const h of res.hits || []) {
            const sid = Number(h.story_id);
            const author = h.author;
            if (!sid || !h.story_title || !PROFILE_MAP.has(author)) continue;
            let entry = byStory.get(sid);
            if (!entry) {
              entry = { storyId: sid, title: h.story_title, users: new Set() };
              byStory.set(sid, entry);
            }
            entry.users.add(author);
          }
        })
      );

      const items = [];
      for (const entry of byStory.values()) {
        if (entry.users.size < 3) continue;
        const specs = [...entry.users]
          .map((u) => PROFILE_MAP.get(u))
          .filter(Boolean)
          .sort((a, b) => b.dp - a.dp || b.c - a.c);
        if (specs.length < 3) continue;

        const domCount = new Map();
        for (const s of specs) {
          for (const d of s.d || []) domCount.set(d, (domCount.get(d) || 0) + 1);
        }
        const topDomEntry = [...domCount.entries()].sort((a, b) => b[1] - a[1])[0];
        const topDomain = topDomEntry && topDomEntry[1] >= 2 ? topDomEntry[0] : (specs[0]?.d?.[0] || '');
        const depthSum = specs.reduce((acc, s) => acc + s.dp, 0);

        items.push({
          storyId: entry.storyId,
          title: entry.title,
          specialists: specs,
          topDomain,
          depthSum,
        });
      }

      items.sort((a, b) => b.specialists.length - a.specialists.length || b.depthSum - a.depthSum);
      convergenceItems = items.slice(0, 9);
      renderConvergenceStrip();
    } catch {
      // Non-fatal if Algolia search_by_date is temporarily unavailable
    }
  }

  // ── Live HN Top 100+ Loader ───────────────────────────────────
  async function fetchJson(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function loadHnFeed() {
    const myGen = ++pulseGeneration;
    const [feedName, countStr] = $('#hn-feed-select').value.split(':');
    const limit = Number(countStr) || 100;

    $('#hn-list-status').textContent = `Fetching live ${feedName.replace('stories', '')} (${limit} posts)…`;
    $('#hn-story-list').innerHTML = '<div class="meta-text">Loading stories from Hacker News API…</div>';

    try {
      const allIds = await fetchJson(`${FB_BASE}/${feedName}.json`);
      const ids = (allIds || []).slice(0, limit);

      // Batch fetch via Algolia in chunks of 50 (2 requests for Top 100)
      const byId = new Map();
      const chunks = [];
      for (let i = 0; i < ids.length; i += 50) chunks.push(ids.slice(i, i + 50));

      await Promise.all(
        chunks.map(async (chunk) => {
          const tagFilter = `(story,poll),(${chunk.map((id) => `story_${id}`).join(',')})`;
          try {
            const data = await fetchJson(`${ALGOLIA_BASE}/search?tags=${encodeURIComponent(tagFilter)}&hitsPerPage=${chunk.length}`);
            for (const h of data.hits || []) {
              const sid = Number(h.objectID);
              byId.set(sid, {
                id: sid,
                title: h.title || '',
                url: h.url || `https://news.ycombinator.com/item?id=${sid}`,
                host: hostFromUrl(h.url),
                by: h.author || '',
                score: h.points ?? 0,
                descendants: h.num_comments ?? 0,
                time: h.created_at_i || 0,
              });
            }
          } catch {
            // Fallback handled per missing item below
          }
        })
      );

      // Fill any brand-new or job items not yet indexed by Algolia via Firebase
      const missingIds = ids.filter((id) => !byId.has(Number(id)));
      if (missingIds.length) {
        await Promise.all(
          missingIds.slice(0, 35).map(async (id) => {
            try {
              const it = await fetchJson(`${FB_BASE}/item/${id}.json`);
              if (it && !it.deleted && !it.dead && it.title) {
                byId.set(Number(id), {
                  id: Number(id),
                  title: it.title,
                  url: it.url || `https://news.ycombinator.com/item?id=${id}`,
                  host: hostFromUrl(it.url),
                  by: it.by || '',
                  score: it.score ?? 0,
                  descendants: it.descendants ?? 0,
                  time: it.time || 0,
                });
              }
            } catch {
              // ignore individual failure
            }
          })
        );
      }

      loadedStories = ids
        .map((id, idx) => {
          const s = byId.get(Number(id));
          if (!s) return null;
          return { ...s, rank: idx + 1 };
        })
        .filter(Boolean);

      renderStoryList();
      // Gently prefetch top active threads in background to light up active practitioner badges
      pulseTopThreads(myGen, loadedStories.filter((s) => s.descendants >= 5).slice(0, 18));
    } catch (err) {
      $('#hn-story-list').innerHTML = `<div class="meta-text">Failed to load Hacker News stories: ${esc(err.message)}</div>`;
    }
  }

  async function pulseTopThreads(gen, candidates) {
    const queue = [...candidates];
    const workers = Array.from({ length: 3 }, async () => {
      while (queue.length && gen === pulseGeneration) {
        const story = queue.shift();
        if (!story || threadCache.has(story.id)) continue;
        try {
          await fetchAndAnnotateThread(story.id);
          if (gen === pulseGeneration && !$('#hn-list-view').classList.contains('hidden')) {
            renderStoryList();
          }
        } catch {
          // ignore background pulse errors
        }
      }
    });
    await Promise.all(workers);
  }

  function renderStoryList() {
    const q = $('#hn-story-filter').value.trim().toLowerCase();
    const onlyAnnotated = $('#hn-only-annotated').checked;

    const visible = loadedStories.filter((s) => {
      const authorProf = PROFILE_MAP.get(s.by);
      const cachedThread = threadCache.get(s.id);
      const hasVoices = Boolean(authorProf) || (cachedThread && cachedThread.practitioners.length > 0);
      if (onlyAnnotated && !hasVoices) return false;
      if (!q) return true;
      return (
        s.title.toLowerCase().includes(q) ||
        s.host.toLowerCase().includes(q) ||
        s.by.toLowerCase().includes(q)
      );
    });

    const pulsedCount = loadedStories.filter((s) => threadCache.has(s.id)).length;
    $('#hn-list-status').textContent =
      `Showing ${visible.length} of ${loadedStories.length} live stories` +
      (pulsedCount ? ` · ${pulsedCount} active threads pre-scanned for experts` : '');

    $('#hn-story-list').innerHTML = visible
      .map((s) => {
        const authorProf = PROFILE_MAP.get(s.by);
        const cached = threadCache.get(s.id);
        const voices = cached ? cached.practitioners : [];

        const authorHtml = authorProf
          ? `<span class="author-link is-profiled" data-dossier="${esc(s.by)}">${esc(s.by)}</span> <span class="pills" data-dossier="${esc(s.by)}" style="cursor:pointer">${practitionerPills(authorProf, 1)}</span>`
          : `<span class="author-link">${esc(s.by)}</span>`;

        const voicesHtml =
          voices.length > 0
            ? `<div class="story-voices-bar">
                <span class="pill pill-voices">${voices.length} ${voices.length === 1 ? 'expert' : 'experts'} in thread</span>
                ${voices
                  .slice(0, 5)
                  .map(
                    (v) =>
                      `<span class="pill pill-handle" title="${esc(v.a)}" data-open-thread="${s.id}">${esc(v.u)} · ${v.dp}</span>`
                  )
                  .join('')}
                ${voices.length > 5 ? `<span class="pill">+${voices.length - 5} more</span>` : ''}
              </div>`
            : '';

        return `
          <div class="story-row">
            <div class="story-main">
              <div class="story-title-row">
                <span class="story-rank">${s.rank}.</span>
                <span class="story-title" data-open-thread="${s.id}">${esc(s.title)}</span>
              </div>
              <div class="story-meta">
                <span>▲ ${s.score}</span>
                <span>💬 ${s.descendants}</span>
                <span>by ${authorHtml}</span>
                <span>${timeAgo(s.time)}</span>
                ${s.host ? `<a href="${esc(s.url)}" title="${esc(s.url)}" target="_blank" rel="noopener">article</a>` : ''}
                <a href="https://news.ycombinator.com/item?id=${s.id}" target="_blank" rel="noopener">HN ↗</a>
              </div>
              ${voicesHtml}
            </div>
            <button class="btn-secondary" data-open-thread="${s.id}">X-Ray (${s.descendants}) →</button>
          </div>
        `;
      })
      .join('') || '<div class="meta-text">No stories match the current filter.</div>';
  }

  // ── Thread X-Ray Fetcher & Annotator ──────────────────────────
  function flattenAlgoliaComments(children, depth = 0, out = []) {
    for (const c of children || []) {
      if (c && c.author && c.text) {
        out.push({
          id: c.id,
          by: c.author,
          time: c.created_at_i || 0,
          depth: Math.min(depth, 4),
          text: c.text,
        });
      }
      if (c && Array.isArray(c.children) && c.children.length) {
        flattenAlgoliaComments(c.children, depth + 1, out);
      }
    }
    return out;
  }

  async function fetchAndAnnotateThread(storyId, forceRefresh = false) {
    const id = Number(storyId);
    if (!forceRefresh && threadCache.has(id)) return threadCache.get(id);

    let story = null;
    let flatComments = [];

    try {
      const item = await fetchJson(`${ALGOLIA_BASE}/items/${id}`);
      story = {
        id: item.id,
        title: item.title || `HN Thread #${id}`,
        url: item.url || `https://news.ycombinator.com/item?id=${id}`,
        by: item.author || '',
        score: item.points ?? 0,
        time: item.created_at_i || 0,
        text: item.text || '',
      };
      flatComments = flattenAlgoliaComments(item.children || []);
    } catch {
      // Fallback to Firebase if Algolia hasn't indexed a brand-new item yet
      const fbStory = await fetchJson(`${FB_BASE}/item/${id}.json`);
      if (!fbStory) throw new Error('HN item not found');
      story = {
        id: fbStory.id,
        title: fbStory.title || `HN Thread #${id}`,
        url: fbStory.url || `https://news.ycombinator.com/item?id=${id}`,
        by: fbStory.by || '',
        score: fbStory.score ?? 0,
        time: fbStory.time || 0,
        text: fbStory.text || '',
      };
      const topKids = (fbStory.kids || []).slice(0, 40);
      const topItems = await Promise.all(topKids.map((k) => fetchJson(`${FB_BASE}/item/${k}.json`).catch(() => null)));
      for (const c of topItems) {
        if (c && !c.deleted && !c.dead && c.text && c.by) {
          flatComments.push({ id: c.id, by: c.by, time: c.time || 0, depth: 0, text: c.text });
        }
      }
    }

    const voicesMap = new Map();
    const domainCounts = new Map();

    const comments = flatComments.map((c) => {
      const prof = PROFILE_MAP.get(c.by) || null;
      if (prof && !voicesMap.has(c.by)) {
        voicesMap.set(c.by, { ...prof, firstCommentId: c.id });
        for (const d of prof.d || []) {
          domainCounts.set(d, (domainCounts.get(d) || 0) + 1);
        }
      }
      return { ...c, profile: prof };
    });

    const practitioners = [...voicesMap.values()].sort((a, b) => b.dp - a.dp || b.c - a.c);
    const topDomains = [...domainCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);

    const parsed = { story, comments, practitioners, topDomains };
    threadCache.set(id, parsed);
    return parsed;
  }

  function showStoryList() {
    $('#hn-thread-view').classList.add('hidden');
    $('#hn-list-view').classList.remove('hidden');
    if (location.hash.startsWith('#thread=')) {
      history.replaceState(null, '', location.pathname + location.search);
    }
  }

  async function openThreadXRay(storyId, forceRefresh = false) {
    switchTab('hn');
    $('#hn-list-view').classList.add('hidden');
    $('#hn-thread-view').classList.remove('hidden');
    $('#hn-thread-content').innerHTML = '<div class="meta-text">Loading full thread &amp; matching expert profiles…</div>';
    history.replaceState(null, '', `#thread=${encodeURIComponent(storyId)}`);

    try {
      currentThread = await fetchAndAnnotateThread(storyId, forceRefresh);
      threadFilter = 'all';
      renderThreadXRay();
    } catch (err) {
      $('#hn-thread-content').innerHTML = `<div class="meta-text">Could not load HN item #${esc(storyId)}: ${esc(err.message)}</div>`;
    }
  }

  function renderThreadXRay() {
    if (!currentThread) return;
    const { story, comments, practitioners, topDomains } = currentThread;
    const storyAuthorProf = PROFILE_MAP.get(story.by);
    const host = hostFromUrl(story.url);

    const visibleComments = comments.filter((c) => {
      const p = c.profile;
      if (threadFilter === 'practitioners') return Boolean(p);
      if (threadFilter === 'deep') return Boolean(p && p.dp >= 8.0);
      if (threadFilter === 'cited') return Boolean(p && p.c >= 50);
      if (threadFilter.startsWith('dom:')) {
        const tag = threadFilter.slice(4);
        return Boolean(p && (p.d || []).includes(tag));
      }
      return true;
    });

    const deepCount = comments.filter((c) => c.profile && c.profile.dp >= 8.0).length;
    const pracCommentCount = comments.filter((c) => c.profile).length;

    const chips = [
      ['all', `All Comments (${comments.length})`],
      ['practitioners', `Experts Only (${pracCommentCount})`],
      ['deep', `High Depth ≥ 8/10 (${deepCount})`],
      ...topDomains.slice(0, 4).map(([d, n]) => [`dom:${d}`, `${d} (${n} voices)`]),
    ];

    $('#hn-thread-content').innerHTML = `
      <div class="xray-summary-box">
        <h2 class="xray-story-title">${esc(story.title)}</h2>
        <div class="story-meta">
          <span>▲ ${story.score}</span>
          <span>💬 ${comments.length} comments loaded</span>
          <span>by <strong class="author-link ${storyAuthorProf ? 'is-profiled' : ''}" ${storyAuthorProf ? `data-dossier="${esc(story.by)}"` : ''}>${esc(story.by)}</strong></span>
          ${storyAuthorProf ? `<span class="pills" style="cursor:pointer" data-dossier="${esc(story.by)}">${practitionerPills(storyAuthorProf, 2)}</span>` : ''}
          <span>${timeAgo(story.time)}</span>
          ${host ? `<a href="${esc(story.url)}" title="${esc(story.url)}" target="_blank" rel="noopener">article</a>` : ''}
          <a href="https://news.ycombinator.com/item?id=${story.id}" target="_blank" rel="noopener">View on HN ↗</a>
        </div>
        ${story.text ? `<div class="comment-story-text">${cleanHnHtmlLinks(story.text)}</div>` : ''}

        <div class="xray-voices-section">
          <div class="meta-text" style="margin-bottom:6px">
            <strong>${practitioners.length} ${practitioners.length === 1 ? 'expert' : 'experts'}</strong> in this discussion
            ${practitioners.length ? ' (click a handle to jump to comment, or badge inside comment to open full profile):' : ''}
          </div>
          <div class="pills">
            ${practitioners
              .slice(0, 18)
              .map(
                (v) =>
                  `<button type="button" class="voice-chip" data-jump-comment="${v.firstCommentId}" title="${esc(v.a)}">
                    <span>${esc(v.u)}</span>
                    <span class="voice-chip-score">${v.dp}/10</span>
                    ${v.d[0] ? `<span style="color:var(--muted);font-weight:500">${esc(v.d[0])}</span>` : ''}
                  </button>`
              )
              .join('')}
          </div>
        </div>

        <div class="filter-chips">
          ${chips
            .map(
              ([key, label]) =>
                `<button type="button" class="fchip ${threadFilter === key ? 'active' : ''}" data-tfilter="${esc(key)}">${esc(label)}</button>`
            )
            .join('')}
        </div>
      </div>

      <div id="xray-comments-list">
        ${visibleComments
          .map((c) => {
            const p = c.profile;
            return `
              <article id="cmt-${c.id}" class="comment-card depth-${c.depth} ${p ? 'is-practitioner' : ''}">
                <div class="comment-head">
                  <span class="comment-author ${p ? 'is-profiled' : ''}" ${p ? `data-dossier="${esc(c.by)}"` : ''}>${esc(c.by)}</span>
                  ${
                    p
                      ? `<span class="pills" style="cursor:pointer" data-dossier="${esc(c.by)}">${practitionerPills(p, 2)}</span>
                         <span class="comment-archetype">— ${esc(p.a)}</span>`
                      : ''
                  }
                  <span class="meta-text">${timeAgo(c.time)}</span>
                  <a class="cite-link" href="https://news.ycombinator.com/item?id=${c.id}" target="_blank" rel="noopener">#${c.id}</a>
                </div>
                <div class="comment-body">${cleanHnHtmlLinks(c.text)}</div>
              </article>
            `;
          })
          .join('') || '<div class="meta-text">No comments match this filter.</div>'}
      </div>
    `;
  }

  // Event delegation for X-Ray actions
  document.addEventListener('click', (e) => {
    const convHoursBtn = e.target.closest('[data-conv-hours]');
    if (convHoursBtn) {
      convergenceHours = Number(convHoursBtn.dataset.convHours) || 24;
      loadPractitionerConvergence();
      return;
    }
    if (e.target.closest('#btn-conv-toggle')) {
      convergenceCollapsed = !convergenceCollapsed;
      renderConvergenceStrip();
      return;
    }
    const dossierEl = e.target.closest('[data-dossier]');
    if (dossierEl) {
      e.stopPropagation();
      openDossier(dossierEl.dataset.dossier);
      return;
    }
    const openThreadEl = e.target.closest('[data-open-thread]');
    if (openThreadEl) {
      openThreadXRay(Number(openThreadEl.dataset.openThread));
      return;
    }
    const filterChip = e.target.closest('[data-tfilter]');
    if (filterChip) {
      threadFilter = filterChip.dataset.tfilter;
      renderThreadXRay();
      return;
    }
    const jumpChip = e.target.closest('[data-jump-comment]');
    if (jumpChip) {
      const cid = jumpChip.dataset.jumpComment;
      if (threadFilter !== 'all' && threadFilter !== 'practitioners') {
        threadFilter = 'all';
        renderThreadXRay();
      }
      const target = document.getElementById(`cmt-${cid}`);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.classList.add('highlight-flash');
        setTimeout(() => target.classList.remove('highlight-flash'), 1600);
      }
    }
  });

  $('#hn-feed-select').addEventListener('change', loadHnFeed);
  $('#hn-story-filter').addEventListener('input', renderStoryList);
  $('#hn-only-annotated').addEventListener('change', renderStoryList);
  $('#btn-hn-reload').addEventListener('click', () => {
    loadHnFeed();
    loadPractitionerConvergence();
  });
  $('#btn-thread-back').addEventListener('click', showStoryList);
  $('#btn-thread-refresh').addEventListener('click', () => {
    if (currentThread) openThreadXRay(currentThread.story.id, true);
  });
  $('#btn-copy-xray-link').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      $('#btn-copy-xray-link').textContent = '✓ Copied';
      setTimeout(() => ($('#btn-copy-xray-link').textContent = 'Copy X-Ray Link'), 1500);
    } catch {
      // ignore
    }
  });

  $('#hn-jump-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const raw = $('#hn-jump-input').value.trim();
    const m = raw.match(/(\d{5,10})/);
    if (m) {
      openThreadXRay(Number(m[1]));
    }
  });

  // ── Practitioners Directory ───────────────────────────────────
  function applyPractitionerFilters() {
    if (!DATA) return;
    const q = $('#search-input').value.trim().toLowerCase();
    const dom = $('#domain-filter').value;
    const sen = $('#seniority-filter').value;
    const sort = $('#sort-select').value;

    filteredPractitioners = DATA.profiles.filter((p) => {
      if (dom && !p.d.includes(dom)) return false;
      if (sen && p.sr !== sen) return false;
      if (!q) return true;
      return (
        p.u.toLowerCase().includes(q) ||
        (p.a || '').toLowerCase().includes(q) ||
        (p.bf || '').toLowerCase().includes(q) ||
        p.t.some((t) => t.toLowerCase().includes(q))
      );
    });

    const sorters = {
      depth: (a, b) => b.dp - a.dp || b.c - a.c,
      citations: (a, b) => b.c - a.c || b.dp - a.dp,
      authority: (a, b) => b.ta - a.ta || b.dp - a.dp || b.c - a.c,
      years: (a, b) => b.y - a.y || b.dp - a.dp,
    };
    filteredPractitioners.sort(sorters[sort] || sorters.depth);
    practitionerPageLimit = 48;
    renderPractitionerGrid();
  }

  function renderPractitionerGrid() {
    const grid = $('#practitioner-grid');
    const slice = filteredPractitioners.slice(0, practitionerPageLimit);
    $('#stats-bar').textContent = `Showing ${slice.length} of ${filteredPractitioners.length} matching experts (${DATA.totalPractitioners} profiled)`;

    grid.innerHTML = slice
      .map(
        (p) => `
        <article class="card" data-dossier="${esc(p.u)}">
          <div class="card-top">
            <div class="handle">${esc(p.u)}</div>
            <span class="pill pill-depth">Depth ${p.dp}/10</span>
          </div>
          <p class="archetype">${esc(p.a)}</p>
          <div class="pills">
            <span class="pill pill-cites">${p.c} cites</span>
            <span class="pill">${p.y}y on HN</span>
            ${p.d.slice(0, 3).map((t) => `<span class="pill pill-domain">${esc(t)}</span>`).join('')}
          </div>
          ${p.bf ? `<p class="best-for">${esc(p.bf)}</p>` : ''}
        </article>
      `
      )
      .join('');

    $('#load-more-btn').classList.toggle('hidden', practitionerPageLimit >= filteredPractitioners.length);
  }

  ['search-input', 'domain-filter', 'seniority-filter', 'sort-select'].forEach((id) => {
    const el = document.getElementById(id);
    el.addEventListener(el.tagName === 'INPUT' ? 'input' : 'change', applyPractitionerFilters);
  });
  $('#load-more-btn').addEventListener('click', () => {
    practitionerPageLimit += 48;
    renderPractitionerGrid();
  });

  // ── Live Official HN Bio Fetcher ──────────────────────────────
  async function fetchLiveUserBio(username) {
    try {
      const userObj = await fetchJson(`${FB_BASE}/user/${encodeURIComponent(username)}.json`);
      if (userObj) {
        return (userObj.about || '').trim();
      }
    } catch {
      // If HN Firebase is unreachable, fall back to static export state
    }
    return null;
  }

  function renderSafeHnBio(rawBio) {
    if (!rawBio) return '';
    // HN about text is already HTML (<p>, <i>, <pre>, <code>, <a href>).
    // Keep that markup, but rebuild each link so the href cannot break out of the attribute.
    let s = String(rawBio)
      .replace(/<(script|iframe|object|embed|style)[\s\S]*?<\/\1>/gi, '')
      .replace(/\son\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
    s = s.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_, attrs, inner) => {
      const m = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      const rawHref = m ? (m[1] ?? m[2] ?? m[3] ?? '') : '';
      const href = /^mailto:/i.test(rawHref.trim()) ? rawHref.trim() : safeHttpUrl(rawHref);
      if (!href) return inner;
      return `<a href="${esc(href)}" target="_blank" rel="noopener">${inner}</a>`;
    });
    return s;
  }

  // ── Practitioner Dossier Drawer ───────────────────────────────
  async function openDossier(username) {
    $('#drawer-title').innerHTML = `<strong>${esc(username)}</strong> <a class="cite-link" href="https://news.ycombinator.com/user?id=${encodeURIComponent(username)}" target="_blank" rel="noopener">HN Profile ↗</a>`;
    $('#drawer-body').innerHTML = '<div class="meta-text">Loading expert profile…</div>';
    $('#drawer-backdrop').classList.remove('hidden');
    $('#dossier-drawer').classList.remove('hidden');

    try {
      const [liveBio, p] = await Promise.all([
        fetchLiveUserBio(username),
        fetchJson(`data/profiles/${encodeURIComponent(username)}.json`),
      ]);
      const hnBio = liveBio !== null ? liveBio : (p.hnBio || '');

      $('#drawer-body').innerHTML = `
        <div class="d-section">
          <div class="d-archetype">${esc(p.archetype)}</div>
          <div class="pills" style="margin-top:8px">
            <span class="pill pill-depth">Domain Depth ${p.metrics.domainDepth}/10</span>
            <span class="pill pill-cites">${p.metrics.citationsCount} verified citations</span>
            <span class="pill">${p.metrics.yearsActive}y on HN</span>
            ${(p.domainTags || []).map((t) => `<span class="pill pill-domain">${esc(t)}</span>`).join('')}
          </div>
        </div>

        ${
          hnBio
            ? `<div class="d-section">
                <h3>HN Bio</h3>
                <div class="hn-bio-box">${renderSafeHnBio(hnBio)}</div>
              </div>`
            : ''
        }

        ${
          p.bestFollowedFor
            ? `<div class="d-section">
                <h3>Best Followed For</h3>
                <div class="d-best-for">${linkifyCites(p.bestFollowedFor)}</div>
              </div>`
            : ''
        }

        ${
          (p.expertise || []).length
            ? `<div class="d-section">
                <h3>Firsthand Domain Expertise</h3>
                ${p.expertise
                  .map(
                    (e) => `
                  <div class="topic-row">
                    <div><strong>${esc(e.topic)}</strong> ${citeLinks(e.evidenceIds)}</div>
                    <span class="pill pill-depth">${e.authority}/10</span>
                  </div>`
                  )
                  .join('')}
              </div>`
            : ''
        }

        ${
          (p.stances || []).length
            ? `<div class="d-section">
                <h3>Technical Stances</h3>
                ${p.stances
                  .slice(0, 6)
                  .map((s) => {
                    const cls = s.stance === 'PRO' ? 'pill-pos' : s.stance === 'CON' ? 'pill-neg' : 'pill-mix';
                    return `<div class="sample-note" style="margin-bottom:8px">
                      <span class="pill ${cls}">${esc(s.stance)}</span>
                      <strong>${esc(s.topic)}</strong>: ${esc(s.position)} ${citeLinks(s.evidenceIds)}
                    </div>`;
                  })
                  .join('')}
              </div>`
            : ''
        }

        ${
          (p.toolsAndEntities || []).length
            ? `<div class="d-section">
                <h3>Tools &amp; Stack (${p.toolsAndEntities.length})</h3>
                <div class="pills">
                  ${p.toolsAndEntities
                    .slice(0, 24)
                    .map((t) => {
                      const cls = t.sentiment === 'POSITIVE' ? 'pill-pos' : t.sentiment === 'NEGATIVE' ? 'pill-neg' : t.sentiment === 'MIXED' ? 'pill-mix' : '';
                      return `<span class="pill ${cls}" title="${esc(t.note || '')}">${esc(t.name)}</span>`;
                    })
                    .join('')}
                </div>
              </div>`
            : ''
        }

        ${
          (p.recommendedResources || []).length
            ? `<div class="d-section">
                <h3>Recommended Reading &amp; Resources</h3>
                ${p.recommendedResources
                  .slice(0, 6)
                  .map(
                    (r) =>
                      `<div class="sample-note" style="margin-bottom:7px">
                        <span class="pill">${esc(r.kind)}</span>
                        <strong>${esc(r.name)}</strong> — ${esc(r.whyRecommended)} ${citeLinks(r.evidenceIds)}
                      </div>`
                  )
                  .join('')}
              </div>`
            : ''
        }
      `;
    } catch {
      $('#drawer-body').innerHTML = '<div class="meta-text">Profile details unavailable.</div>';
    }
  }

  function closeDrawer() {
    $('#drawer-backdrop').classList.add('hidden');
    $('#dossier-drawer').classList.add('hidden');
  }
  $('#drawer-close').addEventListener('click', closeDrawer);
  $('#drawer-backdrop').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeDrawer();
  });

  // ── Bootstrap ─────────────────────────────────────────────────
  fetchJson('data/index.json')
    .then((data) => {
      DATA = data;
      PROFILE_MAP = new Map(data.profiles.map((p) => [p.u, p]));
      $('#health-line').textContent = `Spot real domain experts inside live Hacker News threads · ${data.totalPractitioners.toLocaleString()} indexed so far`;

      const domSel = $('#domain-filter');
      data.domains.forEach((d) => {
        const opt = document.createElement('option');
        opt.value = d.tag;
        opt.textContent = `${d.tag} (${d.count})`;
        domSel.appendChild(opt);
      });

      applyPractitionerFilters();
      loadPractitionerConvergence();

      const threadMatch = location.hash.match(/^#thread=(\d+)/);
      const userMatch = location.hash.match(/^#u=([^&]+)/);
      if (threadMatch) {
        loadHnFeed();
        openThreadXRay(Number(threadMatch[1]));
      } else if (userMatch) {
        const username = decodeURIComponent(userMatch[1]);
        switchTab('practitioners');
        loadHnFeed();
        if (PROFILE_MAP.has(username)) openDossier(username);
      } else {
        loadHnFeed();
      }
    })
    .catch((err) => {
      $('#health-line').textContent = `Failed to load index: ${err.message}`;
    });
})();
