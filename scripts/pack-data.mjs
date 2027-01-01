import {createHash} from 'node:crypto';
import {cpSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {availableParallelism} from 'node:os';
import {basename, join} from 'node:path';
import {promisify} from 'node:util';
import {constants, gzipSync, zstdCompress} from 'node:zlib';
import {DXT1, DXT5, RGB, RGBA, shrinkAll} from './shrink.mjs';
import {objects} from './unity.mjs';

process.env.UV_THREADPOOL_SIZE = Math.min(availableParallelism(), 12);

const MAGIC = 'UnityWebData1.0\0', SMALL = 1 << 16, PIECE = 1 << 19, PAGE = 7168;
const IMAGES = [RGBA, DXT1, DXT5];

const isSerialized = name => /\.assets$|^level\d+$/.test(name);

function unpackWebData(data) {
    if (data.toString('latin1', 0, MAGIC.length) !== MAGIC) throw Error('this is not a unity data file');
    const files = {}, end = data.readUInt32LE(MAGIC.length);
    for (let at = MAGIC.length + 4; at < end;) {
        const [offset, size, length] = [0, 4, 8].map(field => data.readUInt32LE(at + field));
        files[data.toString('utf8', at + 12, at + 12 + length)] = data.subarray(offset, offset + size);
        at += 12 + length;
    }
    return files;
}

function uints(...values) {
    const out = Buffer.alloc(4 * values.length);
    values.forEach((value, i) => out.writeUInt32LE(value, 4 * i));
    return out;
}

function packWebData(files) {
    const names = Object.keys(files).map(name => Buffer.from(name)), end = MAGIC.length + 4 + names.reduce((sum, name) => sum + 12 + name.length, 0);
    const header = [Buffer.from(MAGIC), uints(end)];
    let at = end;
    Object.values(files).forEach((data, i) => {
        header.push(uints(at, data.length, names[i].length), names[i]);
        at += data.length;
    });
    return Buffer.concat([...header, ...Object.values(files)]);
}

function findImages(data, formats) {
    const images = [];
    for (const {value} of objects(data, ['Texture2D'])) {
        const pixels = value['image data'];
        if (value.m_IsReadable || !formats.includes(value.m_TextureFormat) || pixels.length < SMALL) continue;
        const start = pixels.byteOffset - data.byteOffset;
        images.push({start, end: start + pixels.length, texture: value});
    }
    return images.sort((a, b) => a.start - b.start);
}

function pieces(data, images) {
    const found = [];
    let at = 0;
    const plain = to => {
        for (; at < to; at = Math.min(at + PIECE, to)) found.push({size: Math.min(PIECE, to - at), data: data.subarray(at, Math.min(at + PIECE, to))});
    };
    for (const {start, end, small} of images) {
        const from = Math.ceil(start / PAGE) * PAGE, to = Math.floor(end / PAGE) * PAGE;
        plain(from);
        found.push({size: to - from, data: small?.data ?? data.subarray(from, to), image: [from - start, end - to],
            small: small && [small.width, small.height, small.levels, small.format === DXT1 ? 8 : 16]});
        at = to;
    }
    plain(data.length);
    return found;
}

function smaller({m_Name: name, m_Width: width, m_Height: height, m_TextureFormat: format, m_MipCount: levels}) {
    const longest = Math.max(width, height), packed = format === RGB || format === DXT1 ? DXT1 : DXT5;
    let skip = 0, scale = 1;
    if (levels > 1) skip = Number(longest >= 1024 && !name.startsWith('truckkun_tex_'));
    else if (name.endsWith(' Glyphs')) scale = 1 / 2;
    else if (packed === DXT1 && longest < 2048) scale = 2 / 3;
    else if (longest >= 1000 && format !== DXT1) scale = 3 / 4;
    if (packed === format && !skip && scale === 1) return null;
    const side = size => Math.max(4, Math.round((size >> skip) * scale / 4) * 4);
    return {format: packed, skip, width: side(width), height: side(height)};
}

async function shrinkImages(data, images) {
    const jobs = images.map(({texture}) => ({...smaller(texture), image: {
        data: Uint8Array.from(texture['image data']), width: texture.m_Width, height: texture.m_Height, levels: texture.m_MipCount, format: texture.m_TextureFormat,
    }}));
    const changed = jobs.filter(job => job.format), small = await shrinkAll(changed);
    changed.forEach((job, i) => {
        const image = images[jobs.indexOf(job)];
        image.small = small[i];
        data.fill(0, image.start, image.end);
    });
}

function silence(files) {
    const lengths = {};
    for (const [, data] of Object.entries(files).filter(([name]) => isSerialized(name))) {
        for (const {value, end} of objects(data, ['AudioClip'])) {
            const source = basename(value.m_Resource.m_Source), found = lengths[source] ??= [], length = Buffer.alloc(4);
            length.writeFloatLE(value.m_Length);
            data.writeBigUInt64LE(BigInt(4 * found.length), end - 20);
            data.writeBigUInt64LE(4n, end - 12);
            found.push(length);
        }
    }
    for (const name of Object.keys(files).filter(name => name.endsWith('.resource'))) files[name] = Buffer.concat(lengths[basename(name)] ?? []);
}

const compress = piece => promisify(zstdCompress)(piece, {params: {[constants.ZSTD_c_compressionLevel]: 19}, pledgedSrcSize: piece.length});

function save(folder, data, suffix) {
    const name = `${createHash('sha256').update(data).digest('hex').slice(0, 12)}.${suffix}`;
    writeFileSync(join(folder, 'Build', name), data);
    return `'Build/${name}', ${data.length}`;
}

function findOnly(folder, part) {
    const found = readdirSync(join(folder, 'Build')).filter(name => name.includes(part));
    if (found.length !== 1) throw Error(`expected one ${part} file in ${folder}/Build, found ${found.length}`);
    return join(folder, 'Build', found[0]);
}

async function packFiles(folder, files, lite) {
    const small = {...files}, index = {}, packed = [];
    if (lite) silence(small);
    for (const [name, data] of Object.entries(small).filter(([, data]) => data.length > SMALL)) {
        const images = isSerialized(name) ? findImages(data, lite ? [...IMAGES, RGB] : IMAGES) : [];
        if (lite) await shrinkImages(data, images);
        const cuts = pieces(data, images), done = await Promise.all(cuts.map(cut => compress(cut.data)));
        index[name] = cuts.map(({size, image, small}, i) => [size, done[i].length, ...image ?? [], ...small ?? []]);
        packed.push(...done);
        delete small[name];
    }
    if (!packed.length) throw Error(`${folder} is already packed`);
    const header = Buffer.from(JSON.stringify(index)), blob = Buffer.concat([uints(header.length), header, ...packed]), page = join(folder, 'index.html');
    writeFileSync(findOnly(folder, '.data'), packWebData(small));
    writeFileSync(page, readFileSync(page, 'utf8').replaceAll('GAME_FILES', save(folder, blob, 'pack')).replaceAll('IS_LITE', String(lite)));
    console.log(`${folder}: ${Math.round(blob.length / 1e6)} MB of game files`);
}

const [web, lite] = process.argv.slice(2), page = join(web, 'index.html'), html = readFileSync(page, 'utf8');
for (const name of ['GAME_FILES', 'GAME_CODE', 'IS_LITE']) if (!html.includes(name)) throw Error(`no ${name} in index.html`);
const files = unpackWebData(readFileSync(findOnly(web, '.data'))), shipped = findOnly(web, '.wasm'), wasm = readFileSync(shipped);
rmSync(shipped);
writeFileSync(page, html.replaceAll('GAME_CODE', save(web, gzipSync(wasm, {level: 9}), 'wasm.gzip')));
cpSync(web, lite, {recursive: true});
await packFiles(web, files, false);
await packFiles(lite, files, true);
