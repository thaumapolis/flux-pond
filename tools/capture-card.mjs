/*
 * tools/capture-card.mjs -- paint the front page's card image, docs/card.png.
 *
 * The wall cuts every card at 2:1 (thaumapolis.github.io `tools/make_thumbs.py`,
 * `THUMB_ASPECT`) and refuses to magnify. The nomination before this was
 * `tests/golden/idle-5s.png`, which fails both ways: it is 16:10, so a card of it
 * is a centre band with the creature's tail and the trench floor sawn off, and at
 * 1024 px wide it was the narrowest source on the wall -- shown in a 581 CSS px
 * panel (1162 device px) it is a 1.13x upscale, which is the softness the cutter
 * names on its console. A golden is also framed for a test: this one opens with the
 * onboarding panel filling its lower-left third, which is what a first frame shows
 * and no poster should.
 *
 * So this paints the canvas at the card's own aspect. The renderer maps a fixed
 * world window (3.4 wide, 1.4 deep) onto the viewport, so 1440x720 is a wider look
 * at the same trench rather than a crop of one: nothing is composited and nothing is
 * cut. The device scale factor is 2, which writes 2880x1440 -- the wall downscales.
 *
 * The pose is the game's actual decision rather than a still of the idle loop: a
 * pressed pull takes the animal down into the band where the lurker lives, the pull
 * is let go, and the frame is caught on the way back up to the waterline, with the
 * thing in the dark still tracking it. That is the whole toy in one picture, and it
 * is reachable by the controls the README documents -- the pose is simulated, not
 * arranged. Every number the assertions below read is published world state.
 *
 *   node tools/capture-card.mjs
 *   CARD_PROBE=1 node tools/capture-card.mjs    # one frame every 0.25 s of the rise
 *   CARD_DIVE=8 CARD_RISE=3 node tools/capture-card.mjs   # the defaults
 *   CARD_READOUT=hide node tools/capture-card.mjs
 *   CARD_SEED=20261027 node tools/capture-card.mjs
 *
 * Re-run it whenever the trench or the animal changes: the wall reads the committed
 * file, it does not build it.
 */
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = process.env.CARD_OUT ?? 'docs/card.png';
const SHOT = path.join(ROOT, OUT);
const PROBES = path.join(ROOT, '.tmp', 'card-probes');
const WIDTH = 1440;
const HEIGHT = WIDTH / 2;
const SEED = Number(process.env.CARD_SEED ?? '20261027');
const DIVE = Number(process.env.CARD_DIVE ?? '8');
const RISE = Number(process.env.CARD_RISE ?? '3');
const PROBE = process.env.CARD_PROBE === '1';
const READOUT = process.env.CARD_READOUT ?? 'show';
const STEP = 1 / 120;

for (const [name, value] of [['CARD_SEED', SEED], ['CARD_DIVE', DIVE], ['CARD_RISE', RISE]]) {
  if (!Number.isFinite(value) || value < 0) {
    throw new TypeError(`${name} is not a non-negative number: ${value}`);
  }
}
if (READOUT !== 'show' && READOUT !== 'hide') {
  throw new TypeError(`CARD_READOUT must be show or hide, not ${READOUT}`);
}

const pkg = await import(process.env.PLAYWRIGHT_ENTRY
  ? pathToFileURL(process.env.PLAYWRIGHT_ENTRY).href : 'playwright');
const engine = pkg.chromium ?? pkg.default?.chromium;
const browser = await engine.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  args: ['--no-sandbox', '--disable-dev-shm-usage']
});
const context = await browser.newContext({
  viewport: { width: WIDTH, height: HEIGHT },
  deviceScaleFactor: 2
});
const page = await context.newPage();
const errors = [];
page.on('pageerror', (error) => errors.push(`pageerror: ${String(error)}`));
await page.goto(`${pathToFileURL(path.join(ROOT, 'index.html')).href}?seed=${SEED}`, {
  waitUntil: 'load'
});
await page.waitForFunction(() => window.fluxPond !== undefined, null, { timeout: 20000 });

/*
 * The panels the card does not want. The hint is the onboarding copy, which is a
 * first frame's business and not a poster's; the toast names the specimen and times
 * itself on wall time, so a frozen world would carry it forever.
 *
 * The read-out is kept by default: it is the project's own claim to be simulating
 * something, and the same argument the front page makes for keeping cloudbase's
 * instruments applies here. `CARD_READOUT=hide` is how that was looked at both ways.
 */
async function dressPanels() {
  await page.evaluate((readout) => {
    for (const id of ['hint', 'toast']) {
      const element = document.querySelector(`#${id}`);
      if (element !== null) {
        element.style.display = 'none';
      }
    }
    if (readout === 'hide') {
      for (const id of ['status', 'phenomena', 'buttons']) {
        const element = document.querySelector(`#${id}`);
        if (element !== null) {
          element.style.display = 'none';
        }
      }
    }
  }, READOUT);
}

/*
 * One dive, held down long enough for the lurker to start tracking, then released.
 * The pressure ramp lives in `app.step` and the attraction direction on the world's
 * pointer, which is what `tools/browser-check.mjs` drives for its tow frames; the
 * pointer is re-aimed every step because the field is anchored in world space while
 * the camera chases the animal.
 */
async function dive(seconds) {
  return page.evaluate(({ steps, dt }) => {
    const app = window.fluxPond.app;
    app.running = false;
    app.world.reset(app.seed);
    app.elapsed = 0.0;
    /*
     * `step` integrates in FIXED_STEP chunks out of an accumulator that the live
     * requestAnimationFrame loop has already filled with however much wall time
     * passed before this ran, and the pressure ramp starts from wherever a real
     * pointer left it. Without zeroing both, the same CARD_DIVE and CARD_RISE
     * describe the same pose to within a few 1/120 s steps -- which is enough to
     * move a body oscillating at the waterline from tilted to flat, and the eye
     * with it. Measured: 41% wetted and strain 0.31 against 45% and 0.19 for two
     * runs of the same recipe.
     */
    app.accumulator = 0.0;
    app.pressure = 0.0;
    app.pressing = true;
    app.pointerInside = true;
    for (let i = 0; i < steps; i += 1) {
      const centre = app.world.creature.centroid();
      app.world.setPointer({ x: centre.x, y: 1.0, attract: true, active: true });
      app.step(dt);
    }
    app.pointerInside = false;
    app.pressing = false;
    app.world.setPointer({ active: false });
    return { depth: app.world.creature.centroid().y };
  }, { steps: Math.round(seconds / STEP), dt: STEP });
}

/* The frame's numbers, from published state. `wet` is the wetted fraction, so a
 * value between 0 and 1 is a body the waterline is crossing. */
async function metrics() {
  return page.evaluate(() => {
    const app = window.fluxPond.app;
    const creature = app.world.creature;
    const lurker = app.world.lurker;
    app.updatePanel();
    const panel = (id) => document.querySelector(`#${id}`)?.textContent ?? '?';
    return {
      t: app.elapsed,
      x: creature.centroid().x,
      depth: creature.centroid().y,
      wet: creature.immersion(),
      strain: creature.strain,
      speed: creature.speed(),
      hunger: Number(panel('hunger').replace('%', '')) / 100,
      badges: [...document.querySelectorAll('#phenomena .badge')]
        .map((badge) => badge.textContent)
        .join('+') || 'none',
      lurkerVisible: lurker.visible === true,
      lurkerBelow: lurker.y - creature.centroid().y,
      lurkerDx: creature.centroid().x - lurker.x,
      lurkerDistance: lurker.distance
    };
  });
}

async function paint() {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())));
}

const canvas = page.locator('#pond');
const box = await canvas.boundingBox();
if (box === null) {
  throw new Error('the canvas has no box; nothing to capture');
}

await dive(DIVE);
await dressPanels();

let pose = null;
if (PROBE) {
  mkdirSync(PROBES, { recursive: true });
  const table = [];
  // A quarter of a second: the frames are scratch, and the pose family oscillates
  // at the waterline on a ~2 s period, so 0.5 s steps were too coarse to choose one.
  const every = 0.25;
  for (let i = 1; i <= Math.round(RISE / every); i += 1) {
    await page.evaluate(({ steps, dt }) => {
      for (let k = 0; k < steps; k += 1) {
        window.fluxPond.app.step(dt);
      }
    }, { steps: Math.round(every / STEP), dt: STEP });
    await paint();
    const at = await metrics();
    const file = path.join(PROBES, `rise-${(i * every).toFixed(2)}s.png`);
    await canvas.screenshot({ path: file });
    table.push(at);
  }
  for (const at of table) {
    process.stdout.write(`t=${at.t.toFixed(1)}s depth=${at.depth.toFixed(3)} wet=${at.wet.toFixed(2)} `
      + `strain=${at.strain.toFixed(2)} speed=${at.speed.toFixed(2)} lurker=${at.lurkerDistance.toFixed(2)} `
      + `dx=${at.lurkerDx.toFixed(2)} below=${at.lurkerBelow.toFixed(2)} badges=${at.badges}\n`);
  }
  pose = table[table.length - 1];
} else {
  await page.evaluate(({ steps, dt }) => {
    for (let k = 0; k < steps; k += 1) {
      window.fluxPond.app.step(dt);
    }
  }, { steps: Math.round(RISE / STEP), dt: STEP });
  await paint();
  pose = await metrics();
  mkdirSync(path.dirname(SHOT), { recursive: true });
  await canvas.screenshot({ path: SHOT });
}

/*
 * What the card has to contain, checked before the pixels are trusted.
 *
 * `wet` in that band is the thesis: a body wholly out of the water or wholly under
 * it does not show what this project is about, and the pose was chosen at 50% for
 * the same reason.
 *
 * The top of the body has to be on the card with margin. This is the defect the
 * whole file exists to retire -- cropping a pose instead of painting one -- and it
 * is a live one inside this pose family: at 2.5 s after release the animal is still
 * rising through the air margin and its top edge grazes the frame.
 *
 * The strain ceiling is the difference between an animal and the vertical beam a
 * hard press stretches it into. Measured over the 6 s rise after an 8 s pressed
 * dive: 0.15-0.48, and 1.86 at the 2 s pressed tow frame in
 * `tools/browser-check.mjs`.
 *
 * The lurker has to be in the lower half of the frame and inside it with margin:
 * the view is 3.4 world units wide, so +-1.3 leaves room for its own radius, and
 * "something down there will notice" is half the picture. It is asserted to be
 * below the animal rather than beside it, which is what the word lurking means.
 *
 * What is NOT asserted: a phenomenon badge. The dwell on glide/skim has decayed by
 * the time the animal is back at the waterline, and holding the frame open for a
 * badge would cost the lurker's distance -- measured at 0.95 world units at 3.5 s
 * against 2.75 at 6 s.
 */
const HALF_VIEW = 3.4 / 2;
// Half the width the lurker is painted at, measured off a card: its snout to tail
// spans 0.6 world units, which is twice its 0.15 lair radius because the silhouette
// is drawn with its fins swept back.
const LURKER_HALF = 0.3;
if (Math.abs(box.width / box.height - 2) > 0.02) {
  errors.push(`the canvas is ${box.width}x${box.height}, not the 2:1 the front page crops to`);
}
if (!(pose.wet > 0.3 && pose.wet < 0.7)) {
  errors.push(`the body is ${Math.round(pose.wet * 100)}% wetted: the waterline is not crossing it`);
}
if (!(pose.strain < 0.9)) {
  errors.push(`strain is ${pose.strain.toFixed(2)}, so the animal is stretched rather than swimming`);
}
if (!pose.lurkerVisible || Math.abs(pose.lurkerDx) > HALF_VIEW - LURKER_HALF) {
  errors.push(`the lurker is ${pose.lurkerDistance.toFixed(2)} away, dx ${pose.lurkerDx.toFixed(2)}: off the card`);
}
if (!(pose.lurkerBelow > 0)) {
  errors.push(`the lurker is ${(-pose.lurkerBelow).toFixed(2)} above the animal: it is a companion, not a threat`);
}

// Body extent and panel edge, in CSS px: the whole animal on the card, and none of
// it behind the read-out.
const frame = await page.evaluate(() => {
  const app = window.fluxPond.app;
  const creature = app.world.creature;
  const centre = creature.centroid();
  const radius = creature.radius();
  const panel = document.querySelector('#status')?.getBoundingClientRect();
  return {
    bodyTopPx: app.camera.screenY(centre.y - radius),
    bodyLeftPx: app.camera.screenX(centre.x - radius),
    panelRightPx: panel?.right ?? 0,
    height: app.camera.height
  };
});
if (!(frame.bodyTopPx > 0.04 * frame.height)) {
  errors.push(`the top of the body is ${frame.bodyTopPx.toFixed(0)} px from the frame edge: it is clipped`);
}
if (READOUT === 'show' && frame.bodyLeftPx < frame.panelRightPx) {
  errors.push(`the body reaches ${Math.round(frame.panelRightPx - frame.bodyLeftPx)} px behind the read-out`);
}

await browser.close();

const summary = `seed ${SEED} at ${pose.t.toFixed(1)} s: depth ${pose.depth.toFixed(3)}, `
  + `wetted ${Math.round(pose.wet * 100)}%, strain ${pose.strain.toFixed(2)}, `
  + `lurker ${pose.lurkerDistance.toFixed(2)} away below it, badges ${pose.badges}, read-out ${READOUT}`;
process.stdout.write(PROBE
  ? `probed ${PROBES} every 0.25 s -- last frame ${summary}\n`
  : `wrote ${path.relative(ROOT, SHOT)} -- ${summary}\n`);
if (errors.length > 0) {
  for (const error of errors) {
    process.stderr.write(`${error}\n`);
  }
  process.exitCode = 1;
}
