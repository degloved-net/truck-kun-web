import {closeSync, openSync, readFileSync, readSync, readdirSync} from 'node:fs';
import {basename, join} from 'node:path';

const COMMON = {
    GLTextureSettings: 'int m_FilterMode, int m_Aniso, float m_MipBias, int m_WrapU, int m_WrapV, int m_WrapW',
    StreamingInfo: 'ulong offset, uint size, string path',
    TextureProperty: 'string m_DefaultName, int m_TexDim',
    Property: 'string m_Name, string m_Description, string[] m_Attributes, int m_Type, uint m_Flags, float m_DefValue[0], '
        + 'float m_DefValue[1], float m_DefValue[2], float m_DefValue[3], TextureProperty m_DefTexture',
    Properties: 'Property[] m_Props',
    Hash128: 'ulong low, ulong high',
    PairStringInt: 'string first, int second',
    ShaderFloatValue: 'float val, string name',
    ShaderRTBlendState: 'ShaderFloatValue srcBlend, ShaderFloatValue destBlend, ShaderFloatValue srcBlendAlpha, '
        + 'ShaderFloatValue destBlendAlpha, ShaderFloatValue blendOp, ShaderFloatValue blendOpAlpha, '
        + 'ShaderFloatValue colMask',
    StencilOp: 'ShaderFloatValue pass, ShaderFloatValue fail, ShaderFloatValue zFail, ShaderFloatValue comp',
    ShaderVectorValue: 'ShaderFloatValue x, ShaderFloatValue y, ShaderFloatValue z, ShaderFloatValue w, string name',
    PairStringString: 'string first, string second',
    TagMap: 'PairStringString[] tags',
    ShaderState: 'string m_Name, ShaderRTBlendState rtBlend0, ShaderRTBlendState rtBlend1, ShaderRTBlendState rtBlend2, '
        + 'ShaderRTBlendState rtBlend3, ShaderRTBlendState rtBlend4, ShaderRTBlendState rtBlend5, ShaderRTBlendState rtBlend6, '
        + 'ShaderRTBlendState rtBlend7, bool! rtSeparateBlend, ShaderFloatValue zClip, ShaderFloatValue zTest, '
        + 'ShaderFloatValue zWrite, ShaderFloatValue culling, ShaderFloatValue conservative, ShaderFloatValue offsetFactor, '
        + 'ShaderFloatValue offsetUnits, ShaderFloatValue alphaToMask, StencilOp stencilOp, StencilOp stencilOpFront, '
        + 'StencilOp stencilOpBack, ShaderFloatValue stencilReadMask, ShaderFloatValue stencilWriteMask, '
        + 'ShaderFloatValue stencilRef, ShaderFloatValue fogStart, ShaderFloatValue fogEnd, ShaderFloatValue fogDensity, '
        + 'ShaderVectorValue fogColor, int fogMode, int gpuProgramID, TagMap m_Tags, int m_LOD, bool! lighting',
    ShaderBindChannel: 'sbyte source, sbyte target',
    ParserBindChannels: 'ShaderBindChannel[] m_Channels, int m_SourceMap',
    VectorParameter: 'int m_NameIndex, int m_Index, int m_ArraySize, sbyte m_Type, sbyte! m_Dim',
    MatrixParameter: 'int m_NameIndex, int m_Index, int m_ArraySize, sbyte m_Type, sbyte! m_RowCount',
    TextureParameter: 'int m_NameIndex, int m_Index, int m_SamplerIndex, bool m_MultiSampled, sbyte! m_Dim',
    BufferBinding: 'int m_NameIndex, int m_Index, int m_ArraySize',
    StructParameter: 'int m_NameIndex, int m_Index, int m_ArraySize, int m_StructSize, VectorParameter[] m_VectorMembers, '
        + 'MatrixParameter[] m_MatrixMembers',
    ConstantBuffer: 'int m_NameIndex, MatrixParameter[] m_MatrixParams, VectorParameter[] m_VectorParams, '
        + 'StructParameter[] m_StructParams, int m_Size, bool! m_IsPartialCB',
    UAVParameter: 'int m_NameIndex, int m_Index, int m_OriginalIndex',
    SamplerParameter: 'uint sampler, int bindPoint',
    ProgramParameters: 'VectorParameter[] m_VectorParams, MatrixParameter[] m_MatrixParams, TextureParameter[] m_TextureParams, '
        + 'BufferBinding[] m_BufferParams, ConstantBuffer[] m_ConstantBuffers, BufferBinding[] m_ConstantBufferBindings, '
        + 'UAVParameter[] m_UAVParams, SamplerParameter[] m_Samplers',
    SubProgram: 'uint m_BlobIndex, ParserBindChannels m_Channels, ushort[] m_KeywordIndices, sbyte m_ShaderHardwareTier, '
        + 'sbyte! m_GpuProgramType, ProgramParameters m_Parameters, long m_ShaderRequirements',
    PlayerSubProgram: 'uint m_BlobIndex, ushort[] m_KeywordIndices, long m_ShaderRequirements, sbyte! m_GpuProgramType',
    SubShader: 'Pass[] m_Passes, TagMap m_Tags, int m_LOD',
    ShaderDependency: 'string from, string to',
    CustomEditorForRenderPipeline: 'string customEditorName, string renderPipelineType',
    ParsedShader: 'Properties m_PropInfo, SubShader[] m_SubShaders, string[] m_KeywordNames, byte[] m_KeywordFlags, string m_Name, '
        + 'string m_CustomEditorName, string m_FallbackName, ShaderDependency[] m_Dependencies, '
        + 'CustomEditorForRenderPipeline[] m_CustomEditorForRenderPipelines, bool! m_DisableNoSubshadersMessage',
    Pointer: 'int m_FileID, long m_PathID',
    PairStringPointer: 'string first, Pointer second',
    StreamedResource: 'string m_Source, ulong m_Offset, ulong m_Size',
    AudioClip: 'string m_Name, int m_LoadType, int m_Channels, int m_Frequency, int m_BitsPerSample, float m_Length, bool m_IsTrackerFormat, '
        + 'bool! m_Ambisonic, int m_SubsoundIndex, bool m_PreloadAudioData, bool m_LoadInBackground, bool! m_Legacy3D, '
        + 'StreamedResource m_Resource, int m_CompressionFormat',
    Shader: 'string m_Name, ParsedShader m_ParsedForm, uint[] platforms, uint[][] offsets, uint[][] compressedLengths, '
        + 'uint[][] decompressedLengths, byte[] compressedBlob, uint[] stageCounts',
};
const BY_VERSION = {
    2021: {
        Texture2D: 'string m_Name, int m_ForcedFallbackFormat, bool m_DownscaleFallback, bool! m_IsAlphaChannelOptional, int m_Width, '
            + 'int m_Height, uint m_CompleteImageSize, int m_MipsStripped, int m_TextureFormat, int m_MipCount, bool m_IsReadable, '
            + 'bool m_IsPreProcessed, bool m_IgnoreMasterTextureLimit, bool! m_StreamingMipmaps, int m_StreamingMipmapsPriority, '
            + 'int m_ImageCount, int m_TextureDimension, GLTextureSettings m_TextureSettings, int m_LightmapFormat, int m_ColorSpace, '
            + 'byte[] m_PlatformBlob, byte[] image data, StreamingInfo m_StreamData',
        Program: 'SubProgram[] m_SubPrograms, PlayerSubProgram[][] m_PlayerSubPrograms, uint[][] m_ParameterBlobIndices, '
            + 'ProgramParameters m_CommonParameters',
        Pass: 'Hash128[] m_EditorDataHash, byte[] m_Platforms, PairStringInt[] m_NameIndices, int m_Type, ShaderState m_State, '
            + 'uint m_ProgramMask, Program progVertex, Program progFragment, Program progGeometry, Program progHull, Program progDomain, '
            + 'Program progRayTracing, bool m_HasInstancingVariant, bool! m_HasProceduralInstancingVariant, string m_UseName, '
            + 'string m_Name, string m_TextureName, TagMap m_Tags, ushort[] m_SerializedKeywordStateMask',
    },
    6000: {
        Texture2D: 'string m_Name, bool! m_IsAlphaChannelOptional, int m_Width, int m_Height, uint m_CompleteImageSize, int m_MipsStripped, '
            + 'int m_TextureFormat, int m_MipCount, bool m_IsReadable, bool m_IsPreProcessed, bool! m_IgnoreMipmapLimit, '
            + 'string m_MipmapLimitGroupName, bool! m_StreamingMipmaps, int m_StreamingMipmapsPriority, int m_ImageCount, '
            + 'int m_TextureDimension, GLTextureSettings m_TextureSettings, int m_LightmapFormat, int m_ColorSpace, '
            + 'byte[] m_PlatformBlob, byte[] image data, StreamingInfo m_StreamData',
        Program: 'SubProgram[] m_SubPrograms, PlayerSubProgram[][] m_PlayerSubPrograms, uint[][] m_ParameterBlobIndices, '
            + 'ProgramParameters m_CommonParameters, ushort[] m_SerializedKeywordStateMask',
        Pass: 'PairStringInt[] m_NameIndices, int m_Type, ShaderState m_State, uint m_ProgramMask, Program progVertex, '
            + 'Program progFragment, Program progGeometry, Program progHull, Program progDomain, Program progRayTracing, '
            + 'bool m_HasInstancingVariant, bool! m_HasProceduralInstancingVariant, string m_UseName, string m_Name, string m_TextureName, '
            + 'TagMap m_Tags',
    },
};

const CLASSES = {28: 'Texture2D', 48: 'Shader', 83: 'AudioClip', 89: 'Cubemap'};
const PRIMITIVES = {
    int: ['readInt32LE', 4], uint: ['readUInt32LE', 4], ushort: ['readUInt16LE', 2], float: ['readFloatLE', 4],
    sbyte: ['readInt8', 1], byte: ['readUInt8', 1], long: ['readBigInt64LE', 8], ulong: ['readBigUInt64LE', 8],
};

export class Reader {
    constructor(data, at = 0, layouts = {}) {
        Object.assign(this, {data, at, start: at, layouts});
    }

    align() {
        this.at += -(this.at - this.start) & 3;
    }

    bytes() {
        const size = this.read('int'), found = this.data.subarray(this.at, this.at + size);
        this.at += size;
        this.align();
        return found;
    }

    read(type) {
        if (type.endsWith('!')) {
            const value = this.read(type.slice(0, -1));
            this.align();
            return value;
        }
        if (type === 'byte[]') return this.bytes();
        if (type === 'string') return this.bytes().toString();
        if (type === 'bool') return !!this.read('byte');
        if (type.endsWith('[]')) {
            const found = [];
            for (let left = this.read('int'); left > 0; left--) found.push(this.read(type.slice(0, -2)));
            this.align();
            return found;
        }
        if (type in PRIMITIVES) {
            const [method, size] = PRIMITIVES[type], value = this.data[method](this.at);
            this.at += size;
            return value;
        }
        return Object.fromEntries(this.layouts[type].split(', ').map(field => {
            const space = field.indexOf(' ');
            return [field.slice(space + 1), this.read(field.slice(0, space))];
        }));
    }
}

export function objects(data, wanted) {
    const version = data.readUInt32BE(8);
    if (version < 22) throw Error(`serialized file version ${version}`);
    const base = Number(data.readBigInt64BE(32)), end = data.indexOf(0, 48), unity = data.toString('latin1', 48, end);
    const layouts = {...COMMON, ...BY_VERSION[parseInt(unity)]}, r = new Reader(data, end + 1), types = [], found = [];
    layouts.Cubemap = layouts.Texture2D;
    r.start = 0;
    r.read('int');
    if (r.read('bool')) throw Error('type trees');
    for (let left = r.read('int'); left > 0; left--) {
        const type = r.read('int');
        r.at += 3 + (type === 114 ? 32 : 16);
        types.push(CLASSES[type]);
    }
    for (let left = r.read('int'); left > 0; left--) {
        r.align();
        r.read('long');
        const at = base + Number(r.read('long'));
        r.read('uint');
        const type = types[r.read('int')];
        if (!wanted.includes(type)) continue;
        const object = new Reader(data, at, layouts);
        found.push({type, value: object.read(type), end: object.at});
    }
    return found;
}

export function* gameObjects(folder, wanted) {
    const names = readdirSync(folder).filter(name => name.endsWith('.assets') || /^level\d+$/.test(name)).sort();
    for (const name of names) yield* objects(readFileSync(join(folder, name)), wanted);
}

export function pixels(folder, texture) {
    const {path, offset, size} = texture.m_StreamData;
    if (!size) return texture['image data'];
    const file = openSync(join(folder, basename(path))), data = Buffer.alloc(size);
    readSync(file, data, 0, size, Number(offset));
    closeSync(file);
    return data;
}

export function lz4(data, size) {
    const out = Buffer.alloc(size);
    let at = 0, to = 0;
    const length = short => {
        let total = short;
        if (short === 15) {
            for (let byte = 255; byte === 255; total += byte) byte = data[at++];
        }
        return total;
    };
    while (at < data.length) {
        const token = data[at++], literals = length(token >> 4);
        data.copy(out, to, at, at + literals);
        at += literals;
        to += literals;
        if (at >= data.length) break;
        const from = to - data.readUInt16LE(at);
        at += 2;
        const copied = length(token & 15) + 4;
        for (let i = 0; i < copied; i++) out[to + i] = out[from + i];
        to += copied;
    }
    if (to !== size) throw Error(`${to} bytes of ${size}`);
    return out;
}
