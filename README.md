# eBird Explorer

Find recent bird sightings and the best birding hotspots near you, on a map, using eBird data.

It's a static site: plain HTML, CSS and ES modules, with no build step and no server.
The browser calls the eBird API directly (eBird allows cross-origin requests with the `x-ebirdapitoken` header).
It started as a port of the Django `ebird_large_radius` tools.

## Tools

| Page | What it does |
|---|---|
| `fast-overview.html` | Recent sightings: every bird reported recently around a place |
| `species-overview.html` | Species sightings: where one kind of bird was reported |
| `accurate-hotspots.html` | Top hotspots: hotspots ranked by species seen |
| `species-hotspots.html` | Species hotspots: hotspots where one bird was seen, ranked by count |
| `nearest-species.html` | Nearest sightings: the closest recent sightings of one bird |

The search logic is in `assets/js/ebird.js`, result shaping in `assets/js/aggregate.js`, the tools in `assets/js/tools.js`, and the page UI in `assets/js/app.js`.

## Icon and home-screen app

`manifest.webmanifest` and the icons in `assets/icons/` let people add the site to their Home Screen (iPhone: Share → Add to Home Screen) and open it full screen.
The artwork is `design/icon.svg`. After editing it, run `sh design/make-icons.sh` (macOS) to regenerate every size.

## Run locally

```bash
python3 -m http.server 8000
```

Open http://localhost:8000. Pages must be served over HTTP, because ES modules don't load from `file://`.

## Test

```bash
npm test   # uses Node's built-in test runner; nothing to install
```

## Deploy to GitHub Pages

The workflow `.github/workflows/pages.yml` runs the tests on every push to `main`, then publishes the site.

One-time setup: in the repository, go to **Settings → Pages** and set **Build and deployment → Source** to **GitHub Actions**.
After that, every push to `main` deploys. You can also run it by hand from the **Actions** tab ("Deploy static site to GitHub Pages" → **Run workflow**).

Only the HTML pages and `assets/` are published, not `tests/`, `package.json` or this README.
The site appears at `https://<user>.github.io/<repository>/`. All links are relative, so it works under that path.

## API key

Each visitor enters their own free eBird API key. It's stored only in their browser's localStorage (if they tick "Remember") and sent only to `api.ebird.org`.
Never put a key in these files: everything on a Pages site is public.
