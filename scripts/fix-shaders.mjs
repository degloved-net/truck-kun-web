import {readFileSync} from 'node:fs';
import {Program, Translator, TYPES, XYZW, channelsOf, number, range} from './dxbc.mjs';

const PROGRAMS = new URL('../work/programs/', import.meta.url);

const SIZES = {LightShadows: {256: 32}, AdditionalLights: {256: 32}, LightCookies: {256: 32, 8: 1}, urp_TileBuffer: {4096: 1024}};
const CLIP_MATRICES = ['unity_MatrixVP', '_NonJitteredViewProjMatrix', '_PrevViewProjMatrix', 'glstate_matrix_projection'];
const CLIP_INVERSES = ['unity_MatrixInvVP', 'unity_MatrixInvP'];
const CLIP_VECTORS = {_ProjectionParams: 'CLIP_PROJECTION', _ScaleBiasRt: 'CLIP_SCREEN', _ZBufferParams: 'CLIP_LINEAR'};
const DEPTH_TEXTURE = '_CameraDepthTexture';
const NO_DECALS = {
    _DBufferTexture0: 'float4(0.0, 0.0, 0.0, 1.0)', _DBufferTexture1: 'float4((128.0 / 255.0).xxx, 1.0)',
    _DBufferTexture2: 'float4(0.0, 0.0, 0.0, 1.0)',
};
const DECALS = '_DBUFFER_MRT3';

const PER_DRAW = `float4x4 unity_ObjectToWorld;
float4x4 unity_WorldToObject;
float4 unity_LODFade;
float4 unity_WorldTransformParams;
float4 unity_RenderingLayer;
float4 unity_LightData;
float4 unity_LightIndices[2];
float4 unity_ProbesOcclusion;
float4 unity_SpecCube0_HDR;
float4 unity_SpecCube1_HDR;
float4 unity_SpecCube0_BoxMax;
float4 unity_SpecCube0_BoxMin;
float4 unity_SpecCube0_ProbePosition;
float4 unity_SpecCube1_BoxMax;
float4 unity_SpecCube1_BoxMin;
float4 unity_SpecCube1_ProbePosition;
float4 unity_LightmapST;
float4 unity_DynamicLightmapST;
float4 unity_SHAr;
float4 unity_SHAg;
float4 unity_SHAb;
float4 unity_SHBr;
float4 unity_SHBg;
float4 unity_SHBb;
float4 unity_SHC;
float4 unity_RendererBounds_Min;
float4 unity_RendererBounds_Max;
float4x4 unity_MatrixPreviousM;
float4x4 unity_MatrixPreviousMI;
float4 unity_MotionVectorsParams;
float4 unity_SpriteColor;
float4 unity_SpriteProps;`.split('\n');

const COMMON = `#if defined(SHADER_API_GLES3) || defined(SHADER_API_GLCORE)
#define CLIP_COLUMN(c) float4((c).x, -(c).y, 0.5 * ((c).w - (c).z), (c).w)
#define CLIP_INVERSE(m) float4x4(transpose(float4x4((m)._m00_m10_m20_m30, -(m)._m01_m11_m21_m31, -2.0 * (m)._m02_m12_m22_m32, (m)._m03_m13_m23_m33 + (m)._m02_m12_m22_m32)))
#define CLIP_OUT(p) float4((p).x, -(p).y, (p).w - 2.0 * (p).z, (p).w)
#define CLIP_DEPTH(d) (1.0 - (d))
#define CLIP_PROJECTION float4(-_ProjectionParams.x, _ProjectionParams.yzw)
#define CLIP_SCREEN float4(-1.0, 1.0, -1.0, 1.0)
#define CLIP_LINEAR float4(-_ZBufferParams.x, 1.0, -_ZBufferParams.z, _ZBufferParams.z + _ZBufferParams.w)
#else
#define CLIP_COLUMN(c) (c)
#define CLIP_INVERSE(m) (m)
#define CLIP_OUT(p) (p)
#define CLIP_DEPTH(d) (d)
#define CLIP_PROJECTION _ProjectionParams
#define CLIP_SCREEN _ScaleBiasRt
#define CLIP_LINEAR _ZBufferParams
#endif

uint FirstBit(uint x)
{
    return x == 0u ? 0xffffffffu : (asuint((float)(x & (~x + 1u))) >> 23) - 127u;
}`.split('\n');

const byText = (a, b) => a < b ? -1 : a > b ? 1 : 0;
export const escaped = name => name.replace(/[^\w .()-]/g, '_');

function samplerName(state) {
    const [u, v, w] = [2, 4, 6].map(shift => state >> shift & 3);
    if (u !== v || v !== w || state >> 9) throw Error(`sampler state ${state}`);
    const filter = ['Point', 'Linear', 'Trilinear'][state & 3], wrap = ['Repeat', 'Clamp', 'Mirror', 'MirrorOnce'][u];
    return `sampler_${filter}${wrap}${state >> 8 & 1 ? 'Compare' : ''}`;
}

export class Names {
    constructor(bindings, shader) {
        this.shader = shader;
        this.buffers = Object.fromEntries(Object.entries(bindings.slots).map(([name, slot]) => [slot, name]));
        this.values = Object.fromEntries(Object.entries(bindings.buffers).map(([name, b]) => [name, b.values]));
        this.textures = Object.fromEntries(bindings.textures.map(t => [t.slot, t.name]));
        this.states = Object.fromEntries(bindings.samplers.map(s => [s.slot, samplerName(s.state)]));
        for (const t of bindings.textures) {
            if (t.sampler >= 0) this.states[t.sampler] ??= `sampler${t.name}`;
        }
    }

    texture(slot) {
        return this.textures[slot];
    }

    sampler(slot, compare, texture) {
        const name = this.states[slot];
        if (compare !== name.endsWith('Compare')) throw Error(`${name} on ${texture}`);
        this.shader.samplers.add(name);
        return name;
    }

    sampled(texture, call) {
        if (texture in NO_DECALS) return NO_DECALS[texture];
        this.shader.sampled.add(texture);
        return texture === DEPTH_TEXTURE ? `CLIP_DEPTH(${call})` : call;
    }

    find(buffer, at) {
        const value = this.values[buffer].find(v => {
            const inside = at - v.offset;
            if (!v.count && !v.matrix) return inside >= 0 && inside < 4 * v.columns;
            return inside >= 0 && inside < Math.max(v.count, 1) * (v.matrix ? 64 : 16) && inside % 16 < 4 * v.columns;
        });
        if (!value) throw Error(`nothing at ${buffer} ${at}`);
        return value;
    }

    constant(slot, index, channels, translator) {
        const buffer = this.buffers[slot], {base, relative} = index;
        const values = channels.map(c => this.find(buffer, base * 16 + c * 4)), [v] = values;
        if (values.some(other => other !== v)) {
            if (relative) throw Error('two constants through one index');
            const texts = channels.map(c => this.constant(slot, index, [c], translator));
            if (texts.some(([, kind]) => kind !== 'float')) {
                return [`uint${texts.length}(${texts.map(([text]) => `asuint(${text})`).join(', ')})`, 'uint'];
            }
            return [`float${texts.length}(${texts.map(([text]) => text).join(', ')})`, 'float'];
        }
        this.shader.use(buffer, v);
        const offsets = channels.map(c => base * 16 + c * 4 - v.offset), row = offsets[0] >> 4;
        const kind = v.type === 1 ? 'int' : 'float', letters = list => list.map(c => XYZW[c]).join('');
        let {name} = v;
        if (v.matrix) {
            const column = row % 4, element = row >> 2;
            if (relative) name += `[(${translator.source(relative, [0], 'int')} >> 2) + ${element}]`;
            else if (v.count) name += `[${element}]`;
            if (CLIP_MATRICES.includes(v.name)) {
                const mask = letters(channels), whole = range(4).map(r => `_m${r}${column}`).join('');
                return [`CLIP_COLUMN(${name}.${whole})${mask === 'xyzw' ? '' : `.${mask}`}`, kind];
            }
            if (CLIP_INVERSES.includes(v.name)) name = `CLIP_INVERSE(${name})`;
            return [`${name}.${channels.map(c => `_m${c}${column}`).join('')}`, kind];
        }
        if (v.count) name += `[${relative ? translator.source(relative, [0], 'int') + (row ? ` + ${row}` : '') : row}]`;
        else if (relative) throw Error(`index into ${name}`);
        name = CLIP_VECTORS[name] ?? name;
        const mask = letters(offsets.map(at => v.count ? at % 16 >> 2 : at >> 2));
        if (v.columns === 1) return [channels.length === 1 ? name : `(${name}).${mask}`, kind];
        return [name.startsWith('CLIP') ? `(${name}).${mask}` : `${name}.${mask}`, kind];
    }
}

export class Shader {
    constructor(data, names = Names, translator = Translator) {
        Object.assign(this, {data, names, translator, buffers: {}, samplers: new Set(), sampled: new Set(), kinds: {}});
        for (const pass of data.subshaders.flatMap(s => s.passes)) {
            for (const variant of [...pass.vertex, ...pass.fragment]) {
                for (const value of variant.bindings.buffers.UnityPerMaterial?.values ?? []) this.use('UnityPerMaterial', value);
            }
        }
    }

    use(buffer, value) {
        const known = (this.buffers[buffer] ??= {})[value.name] ??= value, keys = ['type', 'columns', 'matrix', 'count'];
        if (buffer !== '$Globals') keys.push('offset');
        if (keys.some(key => known[key] !== value[key])) throw Error(`${value.name} changes shape`);
    }

    declarations() {
        const lines = [], owner = {};
        for (const buffer of Object.keys(this.buffers).sort(byText)) {
            const globals = buffer === '$Globals', values = Object.values(this.buffers[buffer]);
            for (const {name} of values) {
                if ((owner[name] ??= buffer) !== buffer) throw Error(`${name} is in ${buffer} and ${owner[name]}`);
            }
            values.sort((a, b) => (globals ? 0 : a.offset - b.offset) || byText(a.name, b.name));
            const fields = values.map(v => {
                const count = SIZES[buffer]?.[v.count] ?? v.count, size = v.matrix ? '4x4' : v.columns > 1 ? v.columns : '';
                return `${v.type === 1 ? 'int' : 'float'}${size} ${v.name}${count ? `[${count}]` : ''};`;
            });
            if (globals) lines.push(...fields);
            else lines.push(`cbuffer ${buffer}`, '{', ...(buffer === 'UnityPerDraw' ? PER_DRAW : fields).map(f => `    ${f}`), '};');
        }
        for (const name of [...this.sampled].sort(byText)) lines.push(`${this.kinds[name]}${name === DEPTH_TEXTURE ? '_float' : ''} ${name};`);
        for (const name of [...this.samplers].sort(byText)) lines.push(`Sampler${name.endsWith('Compare') ? 'Comparison' : ''}State ${name};`);
        return lines;
    }
}

function signature(rows, name) {
    return [`struct ${name}`, '{', ...rows.map(row => {
        const size = channelsOf(row).length, kind = row.system === 9 ? 'bool' : `${TYPES[row.type]}${size > 1 ? size : ''}`;
        const semantic = row.name.toUpperCase().startsWith('SV_') && !row.index ? row.name : `${row.name}${row.index}`;
        return `    ${row.mode}${kind} ${Translator.field(row)} : ${semantic};`;
    }), '};'];
}

function translate(shader, variant) {
    const program = new Program(Buffer.from(shader.data.programs[variant.program], 'base64')), names = new shader.names(variant.bindings, shader);
    for (const [slot, kind] of Object.entries(program.textures)) {
        const name = names.texture(slot);
        if ((shader.kinds[name] ??= kind) !== kind) throw Error(`${name} is a ${kind} and a ${shader.kinds[name]}`);
    }
    const translator = new shader.translator(program, names), body = translator.run();
    for (const row of program.outputs) row.mode = '';
    for (const row of program.inputs) {
        row.mode = program.vertex || row.system ? '' : program.modes[row.register + XYZW[channelsOf(row)[0] ?? 0]] ?? '';
    }
    const stage = program.vertex ? 'vert' : 'frag';
    const inputs = program.inputs.filter(row => !program.vertex || translator.used.has(Translator.field(row)));
    const lines = inputs.length ? signature(inputs, `${stage}_in`) : [];
    lines.push(...signature(program.outputs, `${stage}_out`));
    if (program.table.length) {
        const rows = program.table.map(row => `float4(${row.map(number).join(', ')})`).join(', ');
        lines.push(`static const float4 table[${program.table.length}] = { ${rows} };`);
    }
    lines.push(`${stage}_out ${stage}(${inputs.length ? `${stage}_in i` : ''})`, '{', `    ${stage}_out o = (${stage}_out)0;`);
    const used = new Set(body.join('\n').match(/\b[rn]\d+\b/g));
    for (const [letter, kind, zero] of [['r', 'float4', '0.0'], ['n', 'uint4', '0u']]) {
        const registers = range(program.temps).map(n => letter + n).filter(n => used.has(n));
        if (registers.length) lines.push(`    ${kind} ${registers.map(n => `${n} = ${zero}`).join(', ')};`);
    }
    for (const [slot, size] of Object.entries(program.arrays)) lines.push(`    float4 x${slot}[${size}];`);
    return [...lines, ...body, '}'];
}

function stagePrograms(variants) {
    const sets = new Map(), decals = v => v.keywords.includes(DECALS);
    for (const v of [...variants.filter(v => !decals(v)), ...variants.filter(decals)]) {
        const keywords = v.keywords.filter(k => k !== DECALS), key = keywords.join(' ');
        if (!sets.has(key)) sets.set(key, {keywords, variant: v});
    }
    const all = [...sets.values()], always = new Set(all[0]?.keywords.filter(k => all.every(s => s.keywords.includes(k))));
    return all.map(({keywords, variant}) => ({keywords: keywords.filter(k => !always.has(k)), variant}));
}

const keywordsOf = programs => [...new Set(programs.flatMap(p => p.keywords))].sort(byText);

function pragmas(keywords, sets) {
    const lines = [], left = [...keywords];
    while (left.length) {
        const group = [left.shift()], other = left.findIndex(k => sets.every(s => s.includes(group[0]) !== s.includes(k)));
        if (other >= 0) group.push(...left.splice(other, 1));
        lines.push(`#pragma multi_compile ${group.length > 1 ? '' : '_ '}${group.join(' ')}`);
    }
    return lines;
}

function branches(shader, programs) {
    const keywords = keywordsOf(programs), bodies = new Map();
    for (const p of programs) {
        const body = translate(shader, p.variant).join('\n');
        if (!bodies.has(body)) bodies.set(body, []);
        bodies.get(body).push(p.keywords);
    }
    if (bodies.size === 1) return [...bodies.keys()][0].split('\n');
    const order = ([, sets]) => sets.map(s => s.join(' ')).join('\n');
    const sorted = [...bodies].sort((a, b) => a[1].length - b[1].length || byText(order(a), order(b)));
    const lines = sorted.flatMap(([body, sets], i) => {
        const test = sets.map(s => `(${keywords.map(k => `${s.includes(k) ? '' : '!'}defined(${k})`).join(' && ')})`).join(' || ');
        return [i === sorted.length - 1 ? '#else' : `#${i ? 'el' : ''}if ${test}`, ...body.split('\n')];
    });
    return [...lines, '#endif'];
}

function fixPass(shader, pass) {
    const stages = [pass.vertex, pass.fragment].map(stagePrograms), [vertex, fragment] = stages.map(keywordsOf), joint = new Map();
    for (const v of stages[0]) {
        for (const f of stages[1]) {
            const agree = vertex.every(k => !fragment.includes(k) || v.keywords.includes(k) === f.keywords.includes(k));
            const both = keywordsOf([v, f]);
            if (agree) joint.set(both.join(' '), both);
        }
    }
    const keywords = keywordsOf(stages.flat());
    let lines = ['#pragma target 3.5', '#pragma vertex vert', '#pragma fragment frag', ...pragmas(keywords, [...joint.values()])];
    for (const programs of stages) lines = lines.concat(branches(shader, programs));
    const flat = new Set([...lines.join('\n').matchAll(/nointerpolation \w+ \w+ : (\w+);/g)].map(m => m[1]));
    lines = lines.map(line => line.replace(/^(\s*)(\w+ \w+ : (\w+);)$/, (all, indent, field, semantic) =>
        flat.has(semantic) ? `${indent}nointerpolation ${field}` : all));
    return [lines, keywords.length ? {keywords, sets: [...joint.keys()].sort(byText)} : null];
}

export const programs = name => JSON.parse(readFileSync(new URL(encodeURIComponent(`${escaped(name)}.json`), PROGRAMS)));

export function fixShader(text, shader) {
    const name = text.match(/^Shader "([^"]+)"/m)[1], keep = {};
    if (name.startsWith('Hidden/VFX/') && !shader) return [name, text, keep];
    shader ??= new Shader(programs(name));
    const passes = shader.data.subshaders.flatMap((s, i) => s.passes.map((pass, n) => [`${i}/${n}`, pass]));
    const blocks = text.match(/[ \t]*(?:\/\/[^\n]*\n\s*)*HLSLPROGRAM.*?ENDHLSL/gs) ?? [];
    if (blocks.length !== passes.length) throw Error(`${name} has ${blocks.length} programs for ${passes.length} passes`);
    passes.forEach(([where, pass], i) => {
        const [lines, found] = fixPass(shader, pass);
        if (found) keep[where] = found;
        text = text.replace(blocks[i], () => ['HLSLPROGRAM', ...lines, 'ENDHLSL'].map(line => `            ${line}`).join('\n'));
    });
    text = text.replace(/^    SubShader\n    \{\n(?: {8}[^\n]*\n|\n)*?    \}\n/gm, all => all.includes('Pass') ? all : '');
    const common = ['HLSLINCLUDE', ...COMMON, '', ...shader.declarations(), 'ENDHLSL'].map(line => line ? `    ${line}\n` : '\n').join('');
    text = text.replace(/^    SubShader/m, all => common + all);
    return [name, text.replace(/^\/\/[^\n]*\n/, ''), keep];
}
