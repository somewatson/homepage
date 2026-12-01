# Indie Web Listings — Trackers for somewatson.com

Where to submit the site and what's done. Update the status + date when a
submission happens. Goal: hand-coded, 1997-flavored personal site + tech blog
(the MI300A post) discovered by people who like the small web.

**Site:** https://somewatson.com · **RSS:** https://somewatson.com/blog/rss.xml
**Status key:** ⬜ Not submitted · 🟡 Submitted / pending · ✅ Listed

---

## Old-web search engines (best fit for the aesthetic)

| Site | Status | How to submit | Notes |
|---|---|---|---|
| [Wiby](https://wiby.org/submit/) | ✅ Submitted 2026-11-30 | Public form + CAPTCHA | Search engine for the classic web; prefers simple HTML, minimal cosmetic JS. Suggest the homepage + a few article pages, not the whole site. |
| [Marginalia Search](https://github.com/MarginaliaSearch/submit-site-to-marginalia-search) | ✅ PR #937 submitted 2026-12-01 | Email `contact@marginalia-search.com` OR GitHub PR to `sites.txt` | Text-first small-web crawler. robots.txt allows `search.marginalia.nu`. Crawl every 8–10 weeks; be patient. |

## Indie / curated blog directories

| Site | Status | How to submit | Notes |
|---|---|---|---|
| [smallweb.cc](https://smallweb.cc/submit) | ✅ Submitted 2026-12-01 | Email `submit@smallweb.cc` (put "smallweb" / "website submission" in subject) | Literally asks for "1997 webmaster-style email" — perfect fit. No ads; personal sites only. |
| [ooh.directory](https://ooh.directory/suggest/) | ✅ Submitted 2026-12-01 (pending review) | Suggest form | Hand-picked English blogs; requires RSS/Atom feed (✅ we have one). Reviews take a while. |
| [indieblog.page](https://indieblog.page/suggest) | ✅ Submitted 2026-12-01 (in suggestion pool, pending review) | Suggest form (feed URL or homepage) | Needs valid RSS/Atom; JSON Feed not supported. Submitted the feed URL directly. |
| [BlogR Directory](https://blogr.directory/submit/) | ⬜ | Form, GitHub issue, or email `add@blogr.directory` | Explicitly welcomes AI-built sites as long as content is human-written — our attribution helps. |
| [BlogScroll](https://github.com/blogscroll/blogscroll) | ⬜ | GitHub PR (TOML entry) | Rejects AI-generated content — ask before submitting given the post credits AI help. Wants a favicon on the same domain + last-updated. |
| [Makers Who Blog](https://makerswhoblog.com/submissions) | ⬜ | Form | "Makers writing on their own websites"; hand-coded site qualifies. |
| [Ye Olde Blogroll](https://blogroll.org/submit-a-blog) | ⬜ (currently closed) | Form reopens eventually | Paused due to AI-spam; watch for reopening. |

## Tech / hacker communities (biggest traffic potential — submit the post, not the blog)

| Site | Status | How to submit | Notes |
|---|---|---|---|
| [Hacker News](https://news.ycombinator.com) | ⬜ | Submit the MI300A post as a link / Show HN | Don't list the blog — share the article itself, and engage as a member. |
| [Lobsters](https://lobste.rs) | ⬜ | Submit the MI300A post, tag `programming` etc. | No self-promo in first 70 days; self-promo < ¼ of posts/season. |
| [blogs.hn](https://blogs.hn/about) | ⬜ | GitHub PR to `blogs.json` | Tiny tech blog directory; needs a feed + ≥40-char description + `/about` + `/now` meta. |
| [HN Personal Websites](https://hnpwd.github.io) | ⬜ | GitHub PR | Directory of HN users' personal sites. |

## Feed aggregators / low-effort listings

| Site | Status | How to submit | Notes |
|---|---|---|---|
| [Blogosphere](https://text.blogosphere.app/) | ⬜ | Submit form | Live feed of independent blogs. |
| [feedle](https://feedle.world) | ⬜ | Submit form | Search engine for RSS feeds (blogs + podcasts). |
| [RSSAmp](https://rssamp.com) | ⬜ | POST to `/api/submit` (or CLI) | No account/paywall; agent-friendly. |
| [Kagi Small Web](https://kagi.com/smallweb/) | ⬜ | GitHub PR — must add **2 other sites** in the same commit | Needs a post < 12 months old (✅) and disclosure of LLM assistance (✅ we have it). No ads/popups. |
| [Minifeed](https://minifeed.net) | ⬜ | Submit form | Curated reader / directory of quality indie blogs. |

## Meta-resources (reference, not submission targets)

- [submission.directory → Indie Web & Blogs](https://www.submission.directory/category/indieweb) — meta-list of 50+ places, with dofollow notes.
- [theindex.fyi](https://theindex.fyi/) — meta-index of ~38 indie-web directories.

## Future ideas (not urgent)

- Join an **IndieWeb webring** when ready.
- `/about` + `/now` pages (helps blogs.hn + the "human site" signal).
- Per-post cover art for share previews (currently uses `watson_pfp.png`).
