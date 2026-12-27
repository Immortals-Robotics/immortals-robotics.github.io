# Immortals Robotics website

Source for <https://immortals.dev>, the website of Immortals, a RoboCup Small Size League team.

Static site built with [Astro](https://astro.build). No client framework; the only JavaScript is the theme toggle, the mobile menu, the photo viewer, the 3D robots, the game on the Software page and the robot tops on the home page that turn to face the ball.

## Develop

Requires Node.js 24 (22.23.4+ works).

```bash
npm ci
npm run dev        # http://localhost:4321
npm run check      # type-check .astro/.ts and validate content
npm run build      # output in dist/
npm run preview    # serve dist/
```

Pushing to `main` builds and deploys to GitHub Pages (`.github/workflows/deploy.yml`). Pull requests run the type-check and build only.

## Where things live

```
src/
  content/              ← almost all edits happen here
    robots/*.md         one robot generation per file, compared in a table
    achievements.yaml   competition results, with photos and notes
    team.yaml           team members
    publications.yaml   papers
  content.config.ts     schemas for the above (build fails on invalid content)
  assets/               images, referenced from content files by relative path
  data/site.ts          site name, nav, social links, contact email
  data/patterns.ts      SSL marker pattern per robot id
  layouts/Layout.astro  <head>, header, footer, theme handling
  styles/global.css     design tokens (light/dark) and shared classes
  components/           shared pieces (RobotTop, FieldLines, PageHeader, …)
  pages/                routes
public/                 files served as-is (favicon, robots.txt)
docs/                   brand palette
```

## Adding content

**Competition**: add an entry to `achievements.yaml`. A `note` holds a sentence or two about the event. For photos, put the files in `src/assets/gallery/<event>/` and list them under `photos` with an `alt` text (and optional `caption`). The first photo is also shown on the home page. Use kebab-case file names, no spaces.

**Team member, publication**: add an entry to the corresponding YAML file; the comment at the top of each file shows the fields. Publications are listed on the Publications page; link code and board designs from the Software and Hardware pages.

**Sponsor page**: the costs are the lists at the top of `pages/sponsors.astro`; the totals also stand in its headings. What each level gets is at the top of `components/SponsorLevels.astro`, with the logo sizes of the pictures in its styles.

### 3D robots

`components/robots/` draws the robots on the Hardware page with plain WebGL2, no libraries. The models in `assets/robots/models/` are simplified drawings exported from our CAD: motors, screws, gears and electronic components are stand-ins, not their makers' models. Part texts are in `RobotExplorer.astro`; camera angles and what fades out per part are the `VIEWS` table in `robot-view.ts`.

### The match on the Software page

`components/software/LiveMatch.astro` runs `assets/software/tyr.wasm`: [tyr-rs](https://github.com/Immortals-Robotics/tyr-rs) at 654aab6, with its simulator and both teams' software, compiled to WebAssembly. `match.ts` steps it, keeps the last 20 seconds and goes back in them, and `draw.ts` draws it. `tools/tyr-web/build.sh` builds it. After a rebuild, look at all five layers on the page: they find their drawings by source file, and show nothing if the paths are wrong.

`Architecture.astro` draws how tyr-rs is put together. Keep it in step with `CLAUDE.md` and `crates/tyr/src/live.rs` there. `Layers.astro` draws one moment of a match from the same program as the live match: it plays seed 8 up to tick 830 while the site is built. A new `tyr.wasm` plays another match, so look at the drawing after a rebuild too, and pick another moment if it is a dull one.

The pictures in `assets/software/gui/` are `tyr-gui` of the same version on a live match: `sim run --robots 11 --loopback`, and `tyr` with `--team both` and an empty configuration file, with the window at twice the size (`WINIT_X11_SCALE_FACTOR=2`).

### Images

Put images in `src/assets/`, not `public/`. Astro resizes them and serves WebP/AVIF at the sizes each page needs. Keep originals reasonable (≤ 2560 px on the long edge, JPEG for photos). Phone photos in HEIC must be converted to JPEG first; browsers can't display HEIC.

`assets/robots/hero.jpg` is `trio-with-ball.jpg` with the carpet extended to the left and graded to the brand teal. `--field` in `global.css` matches it, so change them together.

## Design

Everything visual comes from the game: field teal, robot black and ball orange as flat full-width bands, real photos, field lines and robot marker patterns. The marker colours are only for robot tops.

Colours are CSS custom properties in `src/styles/global.css`, with `light-dark()` holding both themes. Use the tokens instead of hex values. The visitor's OS setting picks the theme; the footer button overrides it and is remembered.

Headings are set in Stack Sans Notch and text in Stack Sans Text, self-hosted in `src/assets/fonts` as Latin subsets with only the weights we use. Add the `display` class to set anything else like a heading. `robot-lettering.woff2` is nine letters of Saira for the 3D robot's shell. All are under the SIL Open Font License.

Old URLs (`/about/`, `/achievements/`, `/publications/`) redirect, see `astro.config.mjs`.
