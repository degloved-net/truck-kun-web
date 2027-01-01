import {closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, statSync, writeSync} from 'node:fs';
import {basename, dirname, extname, join, resolve} from 'node:path';

const FIRST = 1 << 10, BLOCK = 1 << 20;
const [NUL, CR, LESS, EQUALS] = [0, 13, 60, 61], ESCAPED = [NUL, CR, LESS, EQUALS];
const TYPES = {
    '.wasm': 'application/wasm', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.html': 'text/html',
    '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/vnd.microsoft.icon',
    '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/x-wav', '.mp4': 'video/mp4',
};

function shim(files) {
    const KEEP = 4e6, codes = new Uint8Array(65536), all = new Uint8Array(256).map((_, i) => i);
    new TextDecoder('windows-1252').decode(all).split('').forEach((c, i) => { codes[c.charCodeAt(0)] = i; });

    const home = `file:///${encodeURIComponent(document.title)}/`, bases = [new URL('.', document.baseURI).href, home];
    Object.defineProperty(document, 'URL', {value: `${home}index.html`});

    function find(url) {
        try {
            url = new URL(url, document.baseURI).href.split(/[?#]/)[0];
        } catch {
            return undefined;
        }
        const base = bases.find(b => url.startsWith(b)), name = base && decodeURIComponent(url.slice(base.length));
        return base && Object.hasOwn(files, name) ? files[name] : undefined;
    }

    const realFetch = window.fetch, garbled = document.characterSet !== 'windows-1252';

    window.embedded = (name, shift) => {
        const script = document.currentScript, node = script.previousSibling, text = node.textContent;
        node.remove();
        script.remove();
        if (!garbled) {
            add(name, shift, text);
        } else if (!window.rereading) {
            window.rereading = true;
            window.stop();
            reread().catch(console.error).then(check);
        }
    };

    async function reread() {
        const response = await realFetch(location.href), reader = response.body.getReader(), decoder = new TextDecoder('windows-1252');
        const piece = /<script type="text\/plain">([^<]*)<\/script><script>embedded\("([^"]+)", (\d+)\)<\/script>\n/y;
        let text = '', found = false;
        for (let part = await reader.read(); !part.done; part = await reader.read()) {
            text += decoder.decode(part.value, {stream: true});
            if (!found) {
                const start = text.indexOf('<div hidden>\n<script type="text/plain">');
                if (start < 0) continue;
                text = text.slice(start + 13);
                found = true;
            }
            if (!text.includes('</script>\n')) continue;
            let used = 0;
            piece.lastIndex = 0;
            for (let m = piece.exec(text); m; m = piece.exec(text)) {
                add(m[2], Number(m[3]), m[1]);
                used = piece.lastIndex;
            }
            text = text.slice(used);
        }
    }

    function add(name, shift, text) {
        const file = files[name], length = text.length;
        let out = new Uint8Array(length), n = 0;
        for (let i = 0; i < length; i++) {
            let c = codes[text.charCodeAt(i)];
            if (c === 61) c = text.charCodeAt(++i) - 64;
            out[n++] = c - shift;
        }
        out = out.slice(0, n);
        file.read += n;
        if (!file.stream || file.size <= KEEP) file.parts.push(out);
        if (file.stream) file.stream.enqueue(out);
        if (file.read < file.size) return;
        if (file.parts.length) file.blob = new Blob(file.parts, {type: file.type});
        file.parts = null;
        if (file.stream) file.stream.close();
    }

    window.fetch = function (request, init) {
        const file = find(request && request.url || request);
        if (!file) return realFetch.call(this, request, init);
        let body = file.blob;
        if (!body) {
            if (file.stream) return Promise.reject(new TypeError(`already reading ${request}`));
            body = new ReadableStream({
                start(stream) {
                    file.stream = stream;
                    file.parts.forEach(part => stream.enqueue(part));
                    if (file.size > KEEP) file.parts = [];
                },
            });
        }
        return Promise.resolve(new Response(body, {headers: {'Content-Type': file.type, 'Content-Length': file.size}}));
    };

    for (const type of [HTMLScriptElement, HTMLMediaElement]) {
        const src = Object.getOwnPropertyDescriptor(type.prototype, 'src');
        Object.defineProperty(type.prototype, 'src', {
            configurable: true,
            enumerable: true,
            get: src.get,
            set(url) {
                if (type === HTMLScriptElement) this.charset = 'utf-8';
                if (!find(url)) src.set.call(this, url);
                else window.fetch(url).then(r => r.blob()).then(blob => src.set.call(this, URL.createObjectURL(blob)));
            },
        });
    }

    function check() {
        if (Object.values(files).every(file => file.read >= file.size)) return;
        const message = 'This file is incomplete. Copy or download it again.';
        alert(message);
        window.fail?.(message);
    }

    document.addEventListener('DOMContentLoaded', () => {
        if (!garbled) check();
    });
}

const mime = path => TYPES[extname(path)] ?? 'application/octet-stream';
const script = code => `<script>${code.replaceAll('</script', '<\\/script').replaceAll('<!--', '<\\!--')}</script>`;

function encode(data) {
    const count = Array(256).fill(0), out = Buffer.alloc(2 * data.length), step = data.length > 1 << 16 ? 37 : 1;
    for (let i = 0; i < data.length; i += step) count[data[i]]++;
    const costs = count.map((_, shift) => ESCAPED.reduce((sum, e) => sum + count[e - shift & 255], 0)), shift = costs.indexOf(Math.min(...costs));
    let n = 0;
    for (const byte of data) {
        const c = byte + shift & 255;
        if (c === NUL || c === CR || c === LESS || c === EQUALS) {
            out[n++] = EQUALS;
            out[n++] = c + 64;
        } else {
            out[n++] = c;
        }
    }
    return [shift, out.subarray(0, n)];
}

function asciiOnly(html) {
    return html.replace(/<script\b.*?<\/script>|(?:(?!<script\b).)+/gis, part => /^<script/i.test(part)
        ? part.replace(/[^\0-\x7f]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
        : part.replace(/[^\0-\x7f]/gu, c => `&#${c.codePointAt(0)};`));
}

const [root, output] = process.argv.slice(2);
if (!output) {
    console.error('usage: single-file.mjs BUILD_FOLDER OUTPUT.html');
    process.exit(1);
}
if (!existsSync(join(root, 'index.html'))) {
    console.error(`no index.html in ${root}`);
    process.exit(1);
}
const sizeOf = path => statSync(path).size;
const all = readdirSync(root, {recursive: true}).filter(name => statSync(join(root, name)).isFile() && resolve(root, name) !== resolve(output));
const inlined = new Set(['index.html']), names = all.filter(name => !basename(name).startsWith('.')).sort();
const compressed = names.find(name => name.startsWith('Build/') && /\.(br|gz)$/.test(name));
if (compressed) throw Error(`${compressed}: turn on decompression fallback in the Unity player settings`);
let html = readFileSync(join(root, 'index.html'), 'utf8');

for (const [old, text] of [[/Downloading game files/g, 'Reading game files'], [/\n[^\n]*details\.push\([^\n]*MB\/s[^\n]*/g, '']]) {
    if (!html.match(old)) console.error(`note: no "${old.source}" in index.html, check the loading text`);
    html = html.replace(old, text);
}

html = html.replace(/(<(?:img|link|source)\b[^>]*?\s(?:src|href)=)"([^"]+)"/g, (tag, start, name) => {
    if (!names.includes(name)) return tag;
    inlined.add(name);
    return `${start}"data:${mime(name)};base64,${readFileSync(join(root, name)).toString('base64')}"`;
});
html = html.replace(/<script\b[^>]*?\ssrc="([^"]+)"[^>]*><\/script>/g, (tag, name) => {
    if (!names.includes(name)) return tag;
    inlined.add(name);
    return script(readFileSync(join(root, name), 'utf8'));
});

const files = names.filter(name => !inlined.has(name)), sizes = Object.fromEntries(files.map(name => [name, sizeOf(join(root, name))]));
const table = Object.fromEntries(files.map(name => [name, {size: sizes[name], type: mime(name), read: 0, parts: []}]));
html = html.replace(/<meta charset=[^>]*>\s*/gi, '').replace(/<head[^>]*>/i, tag => `${tag}\n<meta charset="windows-1252">`);
const first = html.search(/<script\b/i), last = html.toLowerCase().lastIndexOf('</body>');

mkdirSync(dirname(output), {recursive: true});
const out = openSync(output, 'w'), write = text => {
    const data = Buffer.from(text);
    for (let at = 0; at < data.length;) at += writeSync(out, data, at);
};
const embed = (name, data) => {
    const [shift, text] = encode(data);
    write('<script type="text/plain">');
    write(text);
    write(`</script>${asciiOnly(script(`embedded(${JSON.stringify(name)}, ${shift})`))}\n`);
};
write(asciiOnly(`${html.slice(0, first)}${script(`(${shim})(${JSON.stringify(table)});`)}\n${html.slice(first, last)}`));
write('<div hidden>\n');
files.sort((a, b) => sizes[a] - sizes[b]);
for (const name of files) embed(name, readFileSync(join(root, name)).subarray(0, FIRST));
for (const name of files) {
    const data = readFileSync(join(root, name));
    for (let at = FIRST; at < data.length; at += BLOCK) embed(name, data.subarray(at, at + BLOCK));
}
write(`</div>\n${asciiOnly(html.slice(last))}`);
closeSync(out);
const total = all.reduce((sum, name) => sum + sizeOf(join(root, name)), 0), size = sizeOf(output);
console.log(`${output}: ${(size / 1e6).toFixed(1)} MB, ${(100 * size / total - 100).toFixed(1)}% more than the folder`);
