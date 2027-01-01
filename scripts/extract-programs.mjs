import {existsSync, mkdirSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {Reader, gameObjects, lz4} from './unity.mjs';

const D3D11 = 4, PROGRAMS = [15, 16, 17, 18], STAGES = {vertex: 'progVertex', fragment: 'progFragment'};

const times = (count, make) => Array.from({length: count}, make);

function readValues(r) {
    return times(r.read('int'), () => {
        const name = r.read('string'), [type, rows, columns, matrix, count, offset] = times(6, () => r.read('int'));
        return {name, type, rows, columns, matrix: !!matrix, count, offset};
    });
}

function readBindings(data) {
    const r = new Reader(data), found = {buffers: {}, textures: [], samplers: [], slots: {}, storage: []};
    r.read('int');
    times(r.read('int'), () => {
        const name = r.read('string'), size = r.read('int'), values = readValues(r);
        const structs = times(r.read('int'), () => ({
            name: r.read('string'), offset: r.read('int'), count: r.read('int'), size: r.read('int'), values: readValues(r),
        }));
        found.buffers[name] = {size, values, structs};
    });
    times(r.read('int'), () => {
        const name = r.read('string'), [kind, slot, extra] = times(3, () => r.read('int'));
        if (kind === 0) found.textures.push({name, slot, sampler: extra, dimension: r.read('int')});
        else if (kind === 1) found.slots[name] = slot;
        else if (kind === 2 || kind === 3) found.storage.push({name, slot, write: kind === 3});
        else if (kind === 4) found.samplers.push({state: extra, slot});
        else throw Error(`binding type ${kind}`);
    });
    if (r.at !== data.length) throw Error(`${data.length - r.at} bytes left over in a binding table`);
    return found;
}

function readCommon(common, names) {
    if (common.m_VectorParams.length || common.m_MatrixParams.length || common.m_UAVParams.length) throw Error('constants outside a buffer');
    const buffers = {};
    for (const b of common.m_ConstantBuffers) {
        if (b.m_StructParams.length) throw Error('struct in the common constants');
        const value = (v, shape) => ({name: names[v.m_NameIndex], type: v.m_Type, ...shape, count: v.m_ArraySize, offset: v.m_Index});
        const values = [
            ...b.m_VectorParams.map(v => value(v, {rows: 1, columns: v.m_Dim, matrix: false})),
            ...b.m_MatrixParams.map(v => value(v, {rows: v.m_RowCount, columns: 4, matrix: true})),
        ];
        buffers[names[b.m_NameIndex]] = {size: b.m_Size, values, structs: []};
    }
    return {
        buffers,
        textures: common.m_TextureParams.map(t => ({name: names[t.m_NameIndex], slot: t.m_Index, sampler: t.m_SamplerIndex, dimension: t.m_Dim})),
        samplers: common.m_Samplers.map(s => ({state: s.sampler, slot: s.bindPoint})),
        slots: Object.fromEntries(common.m_ConstantBufferBindings.map(b => [names[b.m_NameIndex], b.m_Index])),
        storage: common.m_BufferParams.map(b => ({name: names[b.m_NameIndex], slot: b.m_Index, write: false})),
    };
}

function merge(common, own) {
    const buffers = {}, joined = key => [...common[key], ...own[key]];
    for (const [name, b] of [common, own].flatMap(part => Object.entries(part.buffers))) {
        const into = buffers[name] ??= {size: 0, values: [], structs: []}, known = new Set(into.values.map(v => JSON.stringify(v)));
        into.size = Math.max(into.size, b.size);
        into.values.push(...b.values.filter(v => !known.has(JSON.stringify(v))));
        into.structs.push(...b.structs);
    }
    return {buffers, slots: {...common.slots, ...own.slots}, textures: joined('textures'), samplers: joined('samplers'), storage: joined('storage')};
}

function readProgram(data) {
    const r = new Reader(data);
    times(6, () => r.read('int'));
    r.read('string[]');
    const program = r.bytes(), at = program.indexOf('DXBC');
    return at < 0 ? '' : program.subarray(at).toString('base64');
}

function readShader(shader) {
    const form = shader.m_ParsedForm, platform = shader.platforms.indexOf(D3D11), programs = {};
    const segments = shader.offsets[platform].map((at, i) =>
        lz4(shader.compressedBlob.subarray(at, at + shader.compressedLengths[platform][i]), shader.decompressedLengths[platform][i]));
    const entry = n => {
        const [at, size, segment] = [4, 8, 12].map(field => segments[0].readUInt32LE(12 * n + field));
        return segments[segment].subarray(at, at + size);
    };
    const readStage = (stage, names) => {
        const common = readCommon(stage.m_CommonParameters, names);
        return stage.m_PlayerSubPrograms.flatMap((tier, t) => tier.flatMap((v, n) => {
            programs[v.m_BlobIndex] ??= readProgram(entry(v.m_BlobIndex));
            if (!PROGRAMS.includes(v.m_GpuProgramType)) return [];
            return [{
                keywords: v.m_KeywordIndices.map(k => form.m_KeywordNames[k]).sort(), program: v.m_BlobIndex,
                bindings: merge(common, readBindings(entry(stage.m_ParameterBlobIndices[t][n]))),
            }];
        }));
    };
    const subshaders = form.m_SubShaders.map(subshader => ({
        passes: subshader.m_Passes.map(pass => {
            const names = Object.fromEntries(pass.m_NameIndices.map(({first, second}) => [second, first]));
            const stages = Object.entries(STAGES).map(([stage, key]) => [stage, readStage(pass[key], names)]);
            return {name: pass.m_State.m_Name, type: pass.m_Type, state: pass.m_State, ...Object.fromEntries(stages)};
        }),
        tags: Object.fromEntries(subshader.m_Tags.tags.map(({first, second}) => [first, second])),
    }));
    return {name: form.m_Name, subshaders, fallback: form.m_FallbackName, programs};
}

const [data, out] = process.argv.slice(2);
rmSync(out, {recursive: true, force: true});
mkdirSync(out, {recursive: true});
let count = 0;
for (const {value} of gameObjects(data, ['Shader'])) {
    if (!value.platforms.includes(D3D11)) {
        console.log(`no d3d11 programs: ${value.m_ParsedForm.m_Name}`);
        continue;
    }
    const shader = readShader(value), file = `${out}/${shader.name.replace(/[^\w .()-]/g, '_')}`;
    if (existsSync(`${file}.json`)) renameSync(`${file}.json`, `${file}_0.json`);
    writeFileSync(`${file}.json`, JSON.stringify(shader));
    count++;
}
console.log(`${count} shaders`);
