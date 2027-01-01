import {appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {basename, join, parse as pathParts} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Translator, XYZW, range} from './dxbc.mjs';
import {Names, Shader, escaped, fixShader, programs} from './fix-shaders.mjs';
import {INSTANCING, Kernel, kernelClass} from './vfx-kernels.mjs';
import {parse} from './yaml.mjs';

const project = process.argv[2], assets = join(project, 'Assets'), out = join(assets, 'WebPort', 'Vfx');
const recovered = fileURLToPath(new URL('../work/shaders/Assets/Shader', import.meta.url));
const EFFECT_SCRIPT = '5a3d0c5e8f1b4f7c9e2a6b7d1c0f4e11', PLAYER_SCRIPT = '5a3d0c5e8f1b4f7c9e2a6b7d1c0f4e12';
const WIDTH = 256, MESH_COPIES = 4;
const INIT = 536870912, UPDATE = 805306368, CULL = 805306370, OUTPUT_SORT = 805306372, GLOBAL_SORT = 805306373;
const QUADS = 1073741826, MESHES = 1073741828, OUTPUTS = [QUADS, MESHES];
const VALUE = 1, BAKE_CURVE = 76, BAKE_GRADIENT = 77;
const SIZES = {m_Float: 1, m_Vector2f: 2, m_Vector3f: 3, m_Vector4f: 4, m_Matrix4x4f: 16, m_Uint: 1, m_Int: 1, m_Bool: 1};
const RESULT_SIZES = {[BAKE_CURVE]: 4, [BAKE_GRADIENT]: 3, 9: 16, 10: 16, 47: 16, 48: 16, 52: 16, 3: 3, 53: 3, 55: 3};

const read = path => readFileSync(path, 'utf8');
const stem = path => pathParts(path).name;
const byText = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const load = path => Object.values(parse(read(path).replace(/^( *- ): /gm, '$1"": ')))[0];
const guid = path => read(`${path}.meta`).match(/^guid: (\w+)/m)[1];

const scratch = new DataView(new ArrayBuffer(4));

function bits(value) {
    scratch.setFloat32(0, value);
    return scratch.getUint32(0);
}

function halfBits(value) {
    scratch.setFloat16(0, value);
    return scratch.getUint16(0);
}

function vfxShader(data, places, firstVertex, meshSize) {
    class VfxNames extends Names {
        constructor(bindings, shader) {
            super(bindings, shader);
            this.storage = Object.fromEntries(bindings.storage.map(b => [b.slot, places[b.name]]));
        }

        load(slot, address, offset) {
            return `LoadVfx((${address} >> 2) + ${this.storage[slot] + (offset >> 2)}u)`;
        }

        constant(slot, index, channels, translator) {
            const buffer = this.buffers[slot];
            if (!['outputParamsConst', 'outputParams', 'PerInstance'].includes(buffer)) return super.constant(slot, index, channels, translator);
            const start = this.values[buffer].find(v => v.name === 'instancingConstants')?.offset ?? -16;
            const values = channels.map(c => `${INSTANCING[index.base * 4 + c - start / 4] ?? 0}u`);
            return [values.length === 1 ? values[0] : `uint${values.length}(${values.join(', ')})`, 'uint'];
        }
    }

    class VfxTranslator extends Translator {
        load(o, channel, kind) {
            const row = o.kind === 'v' && this.inputs[o.index[0].base + XYZW[o.swizzle[channel]]];
            if (!row || !this.p.vertex || row.system !== 8) return super.load(o, channel, kind);
            if (!meshSize) return ['0u', 'uint'];
            this.used.add('vertexid0');
            return [`((i.vertexid0 - ${firstVertex}u) / ${meshSize}u)`, 'uint'];
        }
    }

    for (const pass of data.subshaders.flatMap(s => s.passes)) {
        for (const stage of ['vertex', 'fragment']) pass[stage] = pass[stage].filter(v => !v.keywords.includes('INSTANCING_ON'));
    }
    return new Shader(data, VfxNames, VfxTranslator);
}

const LOAD = `    Texture2D<float4> _VfxData;

    uint LoadVfx(uint at)
    {
        uint4 b = uint4(_VfxData.Load(int3(at & ${WIDTH - 1}u, at / ${WIDTH}u, 0)) * 255.0 + 0.5);
        return b.x | b.y << 8 | b.z << 16 | b.w << 24;
    }
`;

function dropUnreadOutputs(text) {
    return text.split(/(?=struct vert_in\b)/).map(program => program.replace(/^ *o\.(interp\d+)\b.*\n/gm,
        (line, field) => program.includes(`i.${field}`) ? line : '')).join('');
}

function portShader(path, data, places, textures, firstVertex, meshSize) {
    let source = join(recovered, basename(path));
    if (!existsSync(source)) source = source.replace(/_\d+\.shader$/, '.shader');
    let [name, text, keep] = fixShader(read(source), vfxShader(data, places, firstVertex, meshSize));
    if (meshSize && text.includes('vertexid0') && !text.includes('SV_VertexID')) {
        text = text.replace(/(struct vert_in\n\s*\{\n)/g, '$1                uint vertexid0 : SV_VertexID;\n');
    }
    const missing = ['bakedTexture', ...textures].filter(t => !text.includes(`${t} (`));
    const properties = missing.map(t => `        [NoScaleOffset] ${t} ("${t}", 2D) = "white" {}\n`).join('');
    text = text.replace(/Properties\s*\{\n/, all => all + properties).replace('    HLSLINCLUDE\n', all => all + LOAD);
    if (stem(path).endsWith('_0')) {
        name += ' 2';
        text = text.replace(/^Shader "[^"]+"/m, () => `Shader "${name}"`);
    }
    writeFileSync(path, dropUnreadOutputs(text));
    return [name, keep];
}

function evaluate(curve, t) {
    const keys = curve.m_Curve.map(key => Object.fromEntries(Object.entries(key).map(([k, v]) => [k, v === 'Infinity' ? Infinity : Number(v)])));
    if (t <= keys[0].time) return keys[0].value;
    if (t >= keys.at(-1).time) return keys.at(-1).value;
    const next = keys.findIndex(key => key.time > t), a = keys[next - 1], b = keys[next], size = b.time - a.time;
    if (a.weightedMode & 2 || b.weightedMode & 1) throw Error('weighted curve');
    if (!isFinite(a.outSlope) || !isFinite(b.inSlope)) return a.value;
    const x = (t - a.time) / size;
    return (2 * x ** 3 - 3 * x ** 2 + 1) * a.value + (x ** 3 - 2 * x ** 2 + x) * a.outSlope * size
        + (3 * x ** 2 - 2 * x ** 3) * b.value + (x ** 3 - x ** 2) * b.inSlope * size;
}

function gradient(value, t) {
    const between = (kind, count, channel) => {
        const keys = range(Number(count)).map(i => [value[`${kind}time${i}`] / 65535, Number(value[`key${i}`][channel])]);
        if (t <= keys[0][0]) return keys[0][1];
        const next = keys.findIndex(([time], i) => i && t <= time);
        if (next < 0) return keys.at(-1)[1];
        const [[t0, v0], [t1, v1]] = [keys[next - 1], keys[next]];
        return value.m_Mode === '1' || t1 === t0 ? v1 : v0 + (v1 - v0) * (t - t0) / (t1 - t0);
    };
    return [...['r', 'g', 'b'].map(c => between('c', value.m_NumColorKeys, c)), between('a', value.m_NumAlphaKeys, 'a')];
}

function bake(expressions, values) {
    const baked = kind => expressions.filter(e => Number(e.op) === kind).map(e => [Number(e['data[3]']), values[e['data[0]']][1]]);
    const curves = baked(BAKE_CURVE), gradients = baked(BAKE_GRADIENT), curveRows = Math.ceil(curves.length / 4), found = {};
    const rows = range(curveRows + gradients.length).map(() => range(128).map(() => [0, 0, 0, 0]));
    for (const [index, curve] of curves) {
        const times = curve.m_Curve.map(k => Number(k.time)), start = times[0], size = times.at(-1) - start || 1, row = index >> 2;
        for (const x of range(128)) rows[row][x][index % 4] = evaluate(curve, start + size * x / 127);
        const wrap = (curve.m_PostInfinity === '2' ? 1 : 0) | (curve.m_PreInfinity === '2' ? 2 : 0);
        const ranged = (halfBits(-start / size) << 16 | halfBits(1 / size)) >>> 0;
        found[`${BAKE_CURVE} ${index}`] = [ranged, bits(1), bits((row + 0.5) / rows.length), wrap << 2 | index % 4];
    }
    for (const [index, value] of gradients) {
        for (const x of range(128)) rows[curveRows + index][x] = gradient(value, x / 127);
        found[`${BAKE_GRADIENT} ${index}`] = [bits((curveRows + index + 0.5) / rows.length), bits(value.m_Mode === '1' ? 1 : 0), bits(1)];
    }
    return [rows, found];
}

function writeAsset(path, id, classId, kind, body, main) {
    writeFileSync(path, `%YAML 1.1
%TAG !u! tag:unity3d.com,2011:
--- !u!${classId} &${main}
${kind}:
  m_ObjectHideFlags: 0
  m_CorrespondingSourceObject: {fileID: 0}
  m_PrefabInstance: {fileID: 0}
  m_PrefabAsset: {fileID: 0}
${body}`);
    writeFileSync(`${path}.meta`, `fileFormatVersion: 2
guid: ${id}
NativeFormatImporter:
  externalObjects: {}
  mainObjectFileID: ${main}
  userData: 
  assetBundleName: 
  assetBundleVariant: 
`);
}

function writeCurves(path, id, rows) {
    const pixels = Buffer.alloc(rows.length * 128 * 8), view = new DataView(pixels.buffer, pixels.byteOffset);
    rows.flat(2).forEach((value, i) => view.setFloat16(2 * i, value, true));
    writeAsset(path, id, 28, 'Texture2D', `  m_Name: ${stem(path)}
  m_ImageContentsHash:
    serializedVersion: 2
    Hash: 00000000000000000000000000000000
  m_ForcedFallbackFormat: 4
  m_DownscaleFallback: 0
  m_IsAlphaChannelOptional: 0
  serializedVersion: 2
  m_Width: 128
  m_Height: ${rows.length}
  m_CompleteImageSize: ${pixels.length}
  m_MipsStripped: 0
  m_TextureFormat: 17
  m_MipCount: 1
  m_IsReadable: 1
  m_IsPreProcessed: 0
  m_StreamingMipmaps: 0
  m_StreamingMipmapsPriority: 0
  m_VTOnly: 0
  m_AlphaIsTransparency: 0
  m_ImageCount: 1
  m_TextureDimension: 2
  m_TextureSettings:
    serializedVersion: 2
    m_FilterMode: 1
    m_Aniso: 1
    m_MipBias: 0
    m_WrapU: 0
    m_WrapV: 0
    m_WrapW: 0
  m_LightmapFormat: 0
  m_ColorSpace: 0
  m_PlatformBlob: 
  image data: ${pixels.length}
  _typelessdata: ${pixels.toString('hex')}
  m_StreamData:
    serializedVersion: 2
    offset: 0
    size: 0
    path: 
`, 2800000);
}

const reference = ({fileID, guid: id, type}) => fileID === '0' ? '{fileID: 0}' : `{fileID: ${fileID}, guid: ${id}, type: ${type}}`;
const vector = value => `{${Object.entries(value).map(([k, v]) => `${k}: ${v}`).join(', ')}}`;

function fields(value, indent) {
    const pad = '  '.repeat(indent);
    return Object.entries(value).flatMap(([key, v]) => {
        if (!Array.isArray(v)) return [`${pad}${key}: ${v}`];
        if (!v.length) return [`${pad}${key}: []`];
        return [`${pad}${key}:`, ...v.flatMap(item => {
            if (typeof item !== 'object') return [`${pad}- ${item}`];
            const [first, ...rest] = fields(item, indent + 1);
            return [`${pad}- ${first.trim()}`, ...rest];
        })];
    });
}

function fillMaterial(path, textures) {
    const entries = Object.entries(textures).map(([name, value]) => `      ${name}:
        m_Texture: ${reference(value)}
        m_Scale: {x: 1, y: 1}
        m_Offset: {x: 0, y: 0}
`).join('');
    const known = new RegExp(`^      (${Object.keys(textures).join('|')}):\\n(?:        .*\\n)+`, 'gm');
    writeFileSync(path, read(path).replace(known, '').replace(/    m_TexEnvs:(?: \{\})?\n/g, () => `    m_TexEnvs:\n${entries}`));
}

function evaluateValues(expressions, values, baked) {
    const words = Array(Math.max(...expressions.map(e => Number(e.valueIndex))) + 16).fill(0), ops = [];
    expressions.forEach((e, i) => {
        const op = Number(e.op), at = Number(e.valueIndex), [a, b, c, d] = range(4).map(n => Number(e[`data[${n}]`]));
        const place = n => n >= 0 ? Number(expressions[n].valueIndex) : 0;
        let found = [];
        if (op === VALUE) {
            const [kind, value] = values[i], whole = ['m_Uint', 'm_Int', 'm_Bool'].includes(kind);
            if (kind in SIZES) {
                const parts = kind === 'm_Matrix4x4f' ? range(16).map(n => value[`e${n % 4}${n >> 2}`]) : Object.values(typeof value === 'object' ? value : [value]);
                found = parts.map(v => whole ? Number(v) : bits(Number(v)));
            }
        } else if (op === BAKE_CURVE || op === BAKE_GRADIENT) {
            found = baked[`${op} ${d}`];
        } else {
            ops.push({kind: op, to: at, a: place(a), b: place(b), c: place(c)});
        }
        words.splice(at, found.length, ...found);
    });
    return [words, ops];
}

function port(path, byGuid, kernels, keep) {
    const effect = load(path), info = effect.m_Infos, name = effect.m_Name.replace(/^FX_/, ''), id = guid(path);
    const curvesId = `${id.slice(0, -2)}c0`, expressions = info.m_Expressions.m_Expressions, values = {};
    for (const [kind, sheet] of Object.entries(info.m_PropertySheet)) {
        for (const v of sheet.m_Array) values[v.m_ExpressionIndex] = [kind, v.m_Value];
    }
    const [rows, baked] = bake(expressions, values), [words, ops] = evaluateValues(expressions, values, baked);
    const sizeOf = i => Number(expressions[i].op) === VALUE ? SIZES[values[i][0]] ?? 0 : RESULT_SIZES[expressions[i].op] ?? 1;
    const valueOf = i => values[i][1], indices = (list, key = 'index') => Object.fromEntries(list.map(v => [v.nameId, Number(v[key])]));

    const spawners = [], byBuffer = {};
    for (const s of effect.m_Systems.filter(s => s.type === '0')) {
        const mapped = indices(s.values), tasks = s.tasks.map(t => {
            const v = indices(t.values), kind = t.type & 15, [low, high] = kind === 1 ? ['Count', 'Delay'] : ['nb', 'period'];
            const rate = 'Rate' in v ? {x: valueOf(v.Rate), y: valueOf(v.Rate)} : {x: 0, y: 0};
            return {kind, count: vector(low in v ? valueOf(v[low]) : rate), time: vector(high in v ? valueOf(v[high]) : {x: 0, y: 0})};
        });
        byBuffer[s.buffers.find(b => b.nameId === 'spawner_output').index] = spawners.length;
        const setting = key => key in mapped ? valueOf(mapped[key]) : -1;
        spawners.push({duration: setting('LoopDuration'), loops: setting('LoopCount'), tasks});
    }

    const particles = effect.m_Systems.filter(s => s.type === '1'), isOutput = t => OUTPUTS.includes(Number(t.type));
    const drawn = new Set(particles.flatMap(s => s.tasks.filter(isOutput).flatMap(t => t.buffers.map(b => Number(b.index)))));
    const every = new Set(particles.flatMap(s => [
        ...s.buffers.filter(b => b.nameId !== 'spawner_input'), ...s.tasks.flatMap(t => t.buffers).filter(b => Number(b.index) >= 0),
    ].map(b => Number(b.index))));
    const starts = {};
    let end = 0, shown = 0;
    for (const index of [...every].sort((a, b) => drawn.has(b) - drawn.has(a) || a - b)) {
        const {size, stride} = info.m_Buffers[index];
        starts[index] = end;
        end += Math.max(size * (stride === '8' ? 2 : 1), 4);
        if (drawn.has(index)) shown = end;
    }

    const quads = 4 * Math.max(0, ...particles.filter(s => s.tasks.some(t => Number(t.type) === QUADS)).map(s => Number(s.capacity)));
    const systems = [], materials = [], outputs = [];
    let nextVertex = quads;

    const addKernel = (t, places) => {
        const file = byGuid[t.processor.guid], kernel = stem(file).replace(/^_FX_/, '').replace(/[^A-Za-z0-9]/g, '');
        kernels[kernel] = new Kernel(kernel, load(file), buffer => places[buffer]).compile();
        return Object.keys(kernels).indexOf(kernel);
    };

    const addOutput = (t, places, capacity) => {
        const material = byGuid[t.processor.guid], shader = byGuid[load(material).m_Shader.guid];
        const param = Number(t.type) === MESHES && t.params.find(p => p.nameId === 'mesh'), mesh = param && valueOf(param.index);
        const count = mesh ? Number(read(byGuid[mesh.guid]).match(/^ +m_VertexCount: (\d+)/m)[1]) : 0;
        const textures = Object.fromEntries(t.values.map(v => [v.nameId, valueOf(v.index)]));
        const [shaderName, kept] = portShader(shader, programs(escaped(stem(shader))), places, Object.keys(textures), nextVertex, count);
        keep[shaderName] = kept;
        fillMaterial(material, {bakedTexture: {fileID: '2800000', guid: curvesId, type: '2'}, ...textures});
        materials.push(`{fileID: 2100000, guid: ${guid(material)}, type: 2}`);
        outputs.push({mesh: mesh ? reference(mesh) : '{fileID: 0}', count: mesh ? MESH_COPIES : capacity});
        nextVertex += count * MESH_COPIES;
        if (mesh) writeFileSync(byGuid[mesh.guid], read(byGuid[mesh.guid]).replaceAll('  m_IsReadable: 0', '  m_IsReadable: 1'));
    };

    for (const s of particles) {
        const mapped = indices(s.values), names = indices(s.buffers), graph = [], flags = Number(s.flags), graphStart = starts[names.graphValuesBuffer];
        let offset = 4;
        for (const v of s.values.slice(s.values.findIndex(v => v.nameId === 'graphValuesOffset') + 1)) {
            const size = sizeOf(v.index);
            if (offset % 4 && offset % 4 + size > 4) offset += 4 - offset % 4;
            graph.push({from: Number(expressions[v.index].valueIndex), to: graphStart + offset, size});
            offset += size;
        }
        const place = buffer => starts[names[buffer]] ?? -1;
        const system = {
            capacity: s.capacity, spawner: byBuffer[names.spawner_input], kills: flags & 1, strip: flags >> 3 & 1,
            center: vector(valueOf(mapped.bounds_center)), size: vector(valueOf(mapped.bounds_size)), padding: vector(valueOf(mapped.boundsPadding)),
            init: -1, update: -1, cull: -1, dead: place('deadList'), strips: place('stripDataBuffer'), listed: -1, keys: -1, sorted: -1,
            source: place('sourceAttributeBuffer'), graph: graphStart, spawned: starts[names.instancingPrefixSum], events: starts[names.spawnBuffer],
        };
        for (const t of s.tasks) {
            const kind = Number(t.type), used = Object.entries(indices(t.buffers)).filter(([, index]) => index >= 0);
            const places = Object.fromEntries(used.map(([buffer, index]) => [buffer, starts[index]]));
            if (kind === INIT) {
                system.init = addKernel(t, places);
            } else if (kind === UPDATE) {
                system.update = addKernel(t, places);
                system.listed = places.indirectBuffer ?? system.listed;
            } else if (kind === CULL) {
                system.cull = addKernel(t, places);
                system.keys = places.outputBuffer0;
            } else if (kind === GLOBAL_SORT) {
                system.cull = addKernel(t, places);
                system.keys = places.outputBuffer;
                system.sorted = places.inputBuffer;
            } else if (kind === OUTPUT_SORT) {
                system.sorted = places.dstBuffer;
            } else if (isOutput(t)) {
                addOutput(t, places, s.capacity);
            } else {
                throw Error(`task ${kind}`);
            }
        }
        const lists = new Set(s.tasks.filter(isOutput).map(t => t.buffers.find(b => /ndirect/.test(b.nameId) && !/nstancing/.test(b.nameId))?.index));
        if (system.sorted >= 0 === lists.has(undefined) || lists.size > 1) throw Error(`${name}: outputs of a system draw different lists`);
        systems.push({...system, values: graph});
    }

    writeCurves(join(out, `${name}Curves.asset`), curvesId, rows);
    rmSync(path);
    rmSync(`${path}.meta`);
    const body = {
        always: Number(info.m_CullingFlags === '0'), length: end, shown, quads, curves: `{fileID: 2800000, guid: ${curvesId}, type: 2}`,
        words, ops, spawners, systems, outputs, materials,
    };
    writeAsset(join(out, `${name}.asset`), id, 114, 'MonoBehaviour', `  m_GameObject: {fileID: 0}
  m_Enabled: 1
  m_EditorHideFlags: 0
  m_Script: {fileID: 11500000, guid: ${EFFECT_SCRIPT}, type: 3}
  m_Name: ${name}
  m_EditorClassIdentifier: 
${fields(body, 1).join('\n')}
`, 11400000);
}

function player(object) {
    const get = key => object.match(new RegExp(`^  ${key}: (.*)$`, 'm'))[1];
    return `${object.split('\n', 1)[0].replace(/!u!\d+/, '!u!114')}
MonoBehaviour:
  m_ObjectHideFlags: 0
  m_CorrespondingSourceObject: {fileID: 0}
  m_PrefabInstance: {fileID: 0}
  m_PrefabAsset: {fileID: 0}
  m_GameObject: ${get('m_GameObject')}
  m_Enabled: ${get('m_Enabled')}
  m_EditorHideFlags: 0
  m_Script: {fileID: 11500000, guid: ${PLAYER_SCRIPT}, type: 3}
  m_Name: 
  m_EditorClassIdentifier: 
  effect: ${get('m_Asset').replace('2058629509', '11400000')}
  startSeed: ${get('m_StartSeed')}
  resetSeedOnPlay: ${get('m_ResetSeedOnPlay')}
`;
}

function replacePlayers() {
    let count = 0;
    for (const file of readdirSync(assets, {recursive: true}).filter(file => /\.(unity|prefab)$/.test(file))) {
        const text = readFileSync(join(assets, file), 'latin1');
        if (!text.includes('\nVisualEffect:\n')) continue;
        const objects = text.split(/^(?=--- )/m).map(object => {
            const kind = object.slice(0, 80);
            if (kind.includes('\nVisualEffect:\n')) {
                count++;
                return player(object);
            }
            if (!kind.includes('\nVFXRenderer:\n')) return object;
            return object.replace(/!u!\d+/, '!u!23').replace('\nVFXRenderer:\n', '\nMeshRenderer:\n')
                .replace(/^  m_StaticBatchInfo:/m, '  m_Materials: []\n  m_StaticBatchInfo:');
        });
        writeFileSync(join(assets, file), objects.join(''), 'latin1');
    }
    console.log(`${count} effects in scenes and prefabs`);
}

function writeScriptMeta(name, id, order) {
    writeFileSync(join(assets, 'WebPort', `${name}.cs.meta`), `fileFormatVersion: 2
guid: ${id}
MonoImporter:
  externalObjects: {}
  serializedVersion: 2
  defaultReferences: []
  executionOrder: ${order}
  icon: {instanceID: 0}
  userData: 
  assetBundleName: 
  assetBundleVariant: 
`);
}

mkdirSync(out, {recursive: true});
const byGuid = {}, kernels = {}, keep = {};
for (const folder of ['ComputeShader', 'Material', 'Shader', 'Mesh'].map(name => join(assets, name))) {
    for (const file of readdirSync(folder).filter(file => file.endsWith('.meta'))) {
        const asset = join(folder, file.slice(0, -5));
        byGuid[guid(asset)] = asset;
    }
}
const effects = join(assets, 'VisualEffectAsset');
for (const file of readdirSync(effects).filter(file => file.endsWith('.asset')).sort()) port(join(effects, file), byGuid, kernels, keep);
writeFileSync(join(out, 'WebVfxKernels.cs'), kernelClass(kernels));
replacePlayers();
writeScriptMeta('WebVfxEffect', EFFECT_SCRIPT, 0);
writeScriptMeta('WebVfx', PLAYER_SCRIPT, 10000);
const compute = join(assets, 'ComputeShader');
for (const file of readdirSync(compute).filter(file => file.startsWith('_FX_'))) rmSync(join(compute, file));
const damage = join(assets, 'Scripts', 'Assembly-CSharp', 'TruckKunDamage.cs');
writeFileSync(damage, read(damage).replace(/\bVisualEffect\b/g, 'WebVfx'));
for (const [name, passes] of Object.entries(keep).sort(([a], [b]) => byText(a, b))) {
    const lines = Object.entries(passes).map(([where, {keywords, sets}]) => [name, where, keywords.join(' '), sets.join('|')].join('\t') + '\n');
    appendFileSync(join(project, 'shipped-variants.txt'), lines.join(''));
}
console.log(`${Object.keys(kernels).length} kernels`);
