# Forest Walk

A browser game: steer a simulated Unitree G1 humanoid through a forest to each goal. The
physics is MuJoCo 3.17.0 compiled to WebAssembly, the walking controller is the trained P049
policy (a high-level skill picker over a low-level motion tracker) running in JavaScript, and
the view is three.js. Everything runs in the visitor's browser; no server code.

Controls: arrow keys (W A S D also work) to walk, walk back and turn; R restarts; the mouse
wheel zooms. On phones, hold the on-screen arrow keys (walk and turn together with two fingers).

## Layout

- `index.html`: the page.
- `b-e4b39e337b/`: everything it loads (scripts, styles, models, MuJoCo, policy weights). The folder
  name is a hash of the contents, so every rebuild gets a new name.
- `LICENSES/`: licence notices of the bundled third-party code and models.

## Test locally

The page must be served over http (opening index.html as a file does not work):

```bash
cd p049_web_site
python -m http.server 8000
# open http://localhost:8000/
```

The folder can live at the site root or in any subfolder; all paths are relative.

## Hosting

Any static host works (GitHub Pages, Netlify, Cloudflare Pages, S3, nginx, ...).

- Serve `.wasm` as `application/wasm` (most hosts do; otherwise the browser falls back to a
  slower load).
- Turn on gzip or brotli: the download is 31.8 MB, 20 MB gzipped. Most of it is the policy
  weights (`sim/policy.bin`, 15 MB), MuJoCo (`mujoco.wasm`, 11 MB, 2.7 MB gzipped) and the robot
  meshes (`assets/robot.glb`, 3.9 MB).
- No special headers are needed (MuJoCo runs single-threaded, so no cross-origin isolation).
- Caching: `b-e4b39e337b/` never changes under its name, so it can be cached for good
  (`Cache-Control: public, max-age=31536000, immutable`). Serve `index.html` with `no-cache`
  so visitors pick up a new build. To update, upload the new build folder, then `index.html`,
  then delete the old build folder.

## Embed on a page

The game pauses when its frame loses focus and starts on a click inside it. `loading="lazy"`
delays the download until the frame scrolls into view.

```html
<div style="position: relative; width: 100%; max-width: 1100px; aspect-ratio: 16 / 9;">
  <iframe src="https://YOUR-SITE/forest-walk/index.html"
          title="Forest Walk: steer a simulated humanoid robot"
          style="position: absolute; inset: 0; width: 100%; height: 100%; border: 0; border-radius: 12px;"
          loading="lazy"></iframe>
</div>
```

The page adapts to any frame size; 16:9 or 3:2 frames of at least 640 x 360 look best. On
phones a 4:3 or taller frame leaves more room for the on-screen keys.

## Licences (in `LICENSES/`)

- three.js 0.170.0: MIT (`three.js-LICENSE.txt`).
- MuJoCo 3.17.0 WebAssembly build: Apache-2.0 (`mujoco-LICENSE.txt`), with the notices of the
  third-party libraries it builds in, among them qhull, tinyxml2, lodepng, tinyobjloader and
  libccd (`mujoco-LICENSES_THIRD_PARTY.md`).
- Unitree G1 meshes: BSD-3-Clause, Unitree Robotics (`unitree-g1-meshes-LICENSE.txt`).
