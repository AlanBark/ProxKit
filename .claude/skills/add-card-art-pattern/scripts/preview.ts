// Draws a registered fill pattern across a whole card to SVG, at the pen's width.
// Run through render.sh, which bundles this with esbuild and screenshots the SVG.
// args: out.svg patternId [paramsJson] [x,y,w,h crop in mm] [pen mm]
import { writeFileSync } from "node:fs";
import { getPattern, paramsWithDefaults } from "../../../../src/utils/cardArt/patterns";

const [out, id, json = "{}", crop = "", pen = "0.4"] = process.argv.slice(2);
const pattern = getPattern(id);
if (!pattern) throw new Error(`No pattern "${id}"`);
const params = paramsWithDefaults(pattern, JSON.parse(json));
const card = [{ x: 0, y: 0 }, { x: 63, y: 0 }, { x: 63, y: 88 }, { x: 0, y: 88 }];

const started = performance.now();
const paths = pattern.generate([card], params);
const ms = performance.now() - started;

const box = crop ? crop.split(",").map(Number) : [0, 0, 63, 88];
const scale = crop ? 1200 / box[2] : 12;
const width = Math.round(box[2] * scale);
const height = Math.round(box[3] * scale);
const d = paths.map((p) => "M" + p.map((q) => `${q.x.toFixed(3)},${q.y.toFixed(3)}`).join("L")).join("");
writeFileSync(out, `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${box.join(" ")}">
<rect x="-50" y="-50" width="200" height="200" fill="white"/>
<path d="${d}" fill="none" stroke="black" stroke-width="${pen}" stroke-linecap="round" stroke-linejoin="round"/>
<rect x="0" y="0" width="63" height="88" fill="none" stroke="#c00" stroke-width="0.2"/>
</svg>`);

const points = paths.reduce((n, p) => n + p.length, 0);
console.error(`${id} ${JSON.stringify(params)}: ${paths.length} paths, ${points} points, ${ms.toFixed(0)} ms`);
console.log(`${width} ${height}`);
