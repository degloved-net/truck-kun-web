import {availableParallelism} from 'node:os';
import {Worker, isMainThread, parentPort} from 'node:worker_threads';

export const RGB = 3, RGBA = 4, DXT1 = 10, DXT5 = 12;
const PIXEL = {[RGB]: 3, [RGBA]: 4}, BLOCK = {[DXT1]: 8, [DXT5]: 16};

const half = (size, level) => Math.max(1, size >> level);
const byte = value => Math.max(0, Math.min(255, Math.round(value)));

export const levelSize = (format, width, height) => format in BLOCK
    ? Math.ceil(width / 4) * Math.ceil(height / 4) * BLOCK[format] : width * height * PIXEL[format];

function readLevel({data, width, height, format}, level) {
    let at = 0;
    for (let i = 0; i < level; i++) at += levelSize(format, half(width, i), half(height, i));
    const w = half(width, level), h = half(height, level);
    return {width: w, height: h, data: data.subarray(at, at + levelSize(format, w, h))};
}

function expand(color) {
    const r = color >> 11, g = color >> 5 & 63, b = color & 31;
    return [r << 3 | r >> 2, g << 2 | g >> 4, b << 3 | b >> 2];
}

function palette(first, second, transparent) {
    const a = expand(first), b = expand(second), mix = (x, y) => a.map((v, i) => (v * x + b[i] * y) / (x + y));
    return first > second || !transparent ? [a, b, mix(2, 1), mix(1, 2)] : [a, b, mix(1, 1), [0, 0, 0]];
}

function alphas(first, second) {
    const steps = first > second ? 7 : 5, found = [first, second];
    for (let i = 1; i < steps; i++) found.push(((steps - i) * first + i * second) / steps);
    if (steps === 5) found.push(0, 255);
    return found;
}

function unpack({data, width, height}, format) {
    const out = new Float32Array(width * height * 4);
    if (format in PIXEL) {
        const size = PIXEL[format];
        for (let i = 0; i < width * height; i++) {
            for (let c = 0; c < 4; c++) out[4 * i + c] = c < size ? data[size * i + c] : 255;
        }
        return out;
    }
    let at = 0;
    for (let y = 0; y < height; y += 4) {
        for (let x = 0; x < width; x += 4, at += BLOCK[format]) {
            const color = format === DXT5 ? at + 8 : at, first = data.readUInt16LE(color), second = data.readUInt16LE(color + 2);
            const colors = palette(first, second, format === DXT1), picks = data.readUInt32LE(color + 4);
            const fades = format === DXT5 && alphas(data[at], data[at + 1]), levels = fades && data.readUIntLE(at + 2, 6);
            for (let i = 0; i < 16; i++) {
                const px = x + i % 4, py = y + (i >> 2);
                if (px >= width || py >= height) continue;
                const pick = picks >>> 2 * i & 3, clear = format === DXT1 && first <= second && pick === 3;
                out.set(colors[pick], 4 * (py * width + px));
                out[4 * (py * width + px) + 3] = fades ? fades[Math.floor(levels / 2 ** (3 * i)) % 8] : clear ? 0 : 255;
            }
        }
    }
    return out;
}

const sinc = x => x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
const lanczos = x => Math.abs(x) < 2 ? sinc(x) * sinc(x / 2) : 0;

function resizeRows(pixels, from, to, rows) {
    const out = new Float32Array(to * rows * 4), scale = from / to, reach = 2 * Math.max(1, scale);
    for (let x = 0; x < to; x++) {
        const middle = (x + 0.5) * scale - 0.5, first = Math.ceil(middle - reach), weights = [];
        for (let i = first; i <= middle + reach; i++) weights.push(lanczos((i - middle) / Math.max(1, scale)));
        const sum = weights.reduce((a, b) => a + b);
        weights.forEach((weight, i) => {
            const source = Math.max(0, Math.min(from - 1, first + i));
            for (let y = 0; y < rows; y++) {
                for (let c = 0; c < 4; c++) out[4 * (x * rows + y) + c] += pixels[4 * (y * from + source) + c] * weight / sum;
            }
        });
    }
    return out;
}

function resize(pixels, width, height, w, h) {
    if (w === width && h === height) return pixels;
    for (let i = 0; i < pixels.length; i += 4) for (let c = 0; c < 3; c++) pixels[i + c] *= pixels[i + 3] / 255;
    const out = resizeRows(resizeRows(pixels, width, w, height), height, h, w);
    for (let i = 0; i < out.length; i += 4) {
        const alpha = out[i + 3] = Math.max(0, Math.min(255, out[i + 3]));
        for (let c = 0; c < 3; c++) out[i + c] = alpha < 1 ? 0 : Math.max(0, Math.min(255, out[i + c] * 255 / alpha));
    }
    return out;
}

const SHARE = [1, 0, 2 / 3, 1 / 3];

function pickColors(block, weights, first, second) {
    const colors = palette(first, second, false), picks = [];
    let error = 0;
    for (let i = 0; i < 16; i++) {
        let best = Infinity, pick = 0;
        for (let k = 0; k < 4; k++) {
            let off = 0;
            for (let c = 0; c < 3; c++) off += (block[4 * i + c] - colors[k][c]) ** 2;
            if (off < best) { best = off; pick = k; }
        }
        picks.push(pick);
        error += best * weights[i];
    }
    return {first, second, picks, error};
}

const quantize = color => byte(color[0] * 31 / 255) << 11 | byte(color[1] * 63 / 255) << 5 | byte(color[2] * 31 / 255);
const clamp = color => color.map(v => Math.max(0, Math.min(255, v)));

function widest(block, weights) {
    const total = weights.reduce((a, b) => a + b), mean = [0, 0, 0], spread = Array(9).fill(0);
    for (let i = 0; i < 16; i++) for (let c = 0; c < 3; c++) mean[c] += block[4 * i + c] * weights[i] / total;
    for (let i = 0; i < 16; i++) {
        for (let k = 0; k < 9; k++) spread[k] += weights[i] * (block[4 * i + k % 3] - mean[k % 3]) * (block[4 * i + Math.floor(k / 3)] - mean[Math.floor(k / 3)]);
    }
    let axis = [0.9, 1, 0.7];
    for (let turn = 0; turn < 8; turn++) {
        const next = [0, 1, 2].map(r => spread[3 * r] * axis[0] + spread[3 * r + 1] * axis[1] + spread[3 * r + 2] * axis[2]);
        const size = Math.hypot(...next);
        if (size < 1e-6) break;
        axis = next.map(v => v / size);
    }
    let low = Infinity, high = -Infinity;
    for (let i = 0; i < 16; i++) {
        if (!weights[i]) continue;
        const along = axis.reduce((sum, v, c) => sum + v * (block[4 * i + c] - mean[c]), 0);
        low = Math.min(low, along);
        high = Math.max(high, along);
    }
    return [high, low].map(along => clamp(mean.map((v, c) => v + axis[c] * along)));
}

function fit(block, weights, picks) {
    let aa = 0, ab = 0, bb = 0;
    const a = [0, 0, 0], b = [0, 0, 0];
    for (let i = 0; i < 16; i++) {
        const share = SHARE[picks[i]], weight = weights[i];
        aa += weight * share * share;
        ab += weight * share * (1 - share);
        bb += weight * (1 - share) ** 2;
        for (let c = 0; c < 3; c++) {
            a[c] += weight * share * block[4 * i + c];
            b[c] += weight * (1 - share) * block[4 * i + c];
        }
    }
    const scale = aa * bb - ab * ab;
    if (scale < 1e-6) return null;
    return [a.map((v, c) => (v * bb - b[c] * ab) / scale), b.map((v, c) => (v * aa - a[c] * ab) / scale)].map(clamp);
}

function writeColor(out, at, block, weights) {
    if (!weights.some(Boolean)) return;
    let ends = widest(block, weights), best = pickColors(block, weights, ...ends.map(quantize));
    for (let turn = 0; turn < 4 && best.error > 0; turn++) {
        ends = fit(block, weights, best.picks);
        const next = ends && pickColors(block, weights, ...ends.map(quantize));
        if (!next || next.error >= best.error) break;
        best = next;
    }
    let {first, second, picks} = best;
    if (first < second) {
        [first, second] = [second, first];
        picks = picks.map(pick => pick ^ 1);
    } else if (first === second) {
        picks = picks.map(() => 0);
    }
    out.writeUInt16LE(first, at);
    out.writeUInt16LE(second, at + 2);
    out.writeUInt32LE(picks.reduce((sum, pick, i) => sum + pick * 4 ** i, 0), at + 4);
}

function writeAlpha(out, at, block) {
    const values = Array.from({length: 16}, (_, i) => byte(block[4 * i + 3])), middle = values.filter(v => v > 0 && v < 255);
    const tries = [[Math.max(...values), Math.min(...values)]];
    if (middle.length) tries.push([Math.min(...middle), Math.max(...middle)]);
    let best = {error: Infinity};
    for (const [first, second] of tries) {
        const levels = alphas(first, second), picks = values.map(v => levels.reduce((near, level, k) => Math.abs(level - v) < Math.abs(levels[near] - v) ? k : near, 0));
        const error = picks.reduce((sum, pick, i) => sum + (levels[pick] - values[i]) ** 2, 0);
        if (error < best.error) best = {error, first, second, picks};
    }
    out[at] = best.first;
    out[at + 1] = best.second;
    out.writeUIntLE(best.picks.reduce((sum, pick, i) => sum + pick * 8 ** i, 0), at + 2, 6);
}

function pack(pixels, width, height, format) {
    const out = Buffer.alloc(levelSize(format, width, height)), block = new Float32Array(64), weights = Array(16);
    let at = 0;
    for (let y = 0; y < height; y += 4) {
        for (let x = 0; x < width; x += 4, at += BLOCK[format]) {
            for (let i = 0; i < 16; i++) {
                const from = 4 * (Math.min(height - 1, y + (i >> 2)) * width + Math.min(width - 1, x + i % 4));
                for (let c = 0; c < 4; c++) block[4 * i + c] = pixels[from + c];
                weights[i] = format === DXT1 ? 1 : block[4 * i + 3] / 255;
            }
            if (format === DXT5) writeAlpha(out, at, block);
            writeColor(out, format === DXT5 ? at + 8 : at, block, weights);
        }
    }
    return out;
}

function shrink({image, format, skip, width, height}) {
    image.data = Buffer.from(image.data);
    const levels = image.levels - skip, parts = [];
    for (let i = 0; i < levels; i++) {
        const level = readLevel(image, i + skip), w = half(width, i), h = half(height, i);
        const same = image.format === format && w === level.width && h === level.height;
        parts.push(same ? level.data : pack(resize(unpack(level, image.format), level.width, level.height, w, h), w, h, format));
    }
    return {width, height, levels, format, data: Buffer.concat(parts)};
}

export async function shrinkAll(jobs) {
    const found = [];
    let next = 0;
    await Promise.all(Array.from({length: Math.min(availableParallelism(), 12, jobs.length)}, () => new Promise((resolve, reject) => {
        const worker = new Worker(new URL(import.meta.url));
        const step = () => {
            if (next === jobs.length) return worker.terminate().then(resolve);
            worker.at = next++;
            worker.postMessage(jobs[worker.at]);
        };
        worker.on('message', result => {
            found[worker.at] = {...result, data: Buffer.from(result.data)};
            step();
        });
        worker.on('error', reject);
        step();
    })));
    return found;
}

if (!isMainThread) parentPort.on('message', job => parentPort.postMessage(shrink(job)));
