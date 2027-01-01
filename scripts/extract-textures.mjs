import {mkdirSync, writeFileSync} from 'node:fs';
import {gameObjects, pixels} from './unity.mjs';

const [data, out] = process.argv.slice(2), index = [];
mkdirSync(out, {recursive: true});
for (const {type, value} of gameObjects(data, ['Texture2D', 'Cubemap'])) {
    if (!value.m_Width) continue;
    const name = `${index.length}.bin`, fields = Object.entries(value).filter(([, v]) => typeof v !== 'object');
    writeFileSync(`${out}/${name}`, pixels(data, value));
    index.push({type, pixels: name, ...Object.fromEntries(fields.map(([k, v]) => [k, typeof v === 'boolean' ? Number(v) : v])),
        m_TextureSettings: value.m_TextureSettings});
}
writeFileSync(`${out}/index.json`, JSON.stringify(index, null, 1));
console.log(`${index.length} textures`);
