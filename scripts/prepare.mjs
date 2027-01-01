import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, dirname, extname, join, relative} from 'node:path';
import {fixShader} from './fix-shaders.mjs';
import {md4} from './md4.mjs';

const [ripped, shaders, textures, packages, overlay, project] = process.argv.slice(2);

const LIBRARIES = {
    'UnityEngine.UI': 'com.unity.ugui',
    'Unity.TextMeshPro': 'com.unity.ugui',
    'Unity.InputSystem': 'com.unity.inputsystem',
    'Unity.InputSystem.ForUI': 'com.unity.inputsystem',
    'Unity.RenderPipelines.Core.Runtime': 'com.unity.render-pipelines.core',
    'Unity.RenderPipelines.Universal.Runtime': 'com.unity.render-pipelines.universal',
    'Unity.VisualEffectGraph.Runtime': 'com.unity.visualeffectgraph',
};
const UNUSED = [
    'Unity.RenderPipelines.Core.Runtime.Shared', 'Unity.RenderPipelines.Core.ShaderLibrary', 'Unity.RenderPipelines.GPUDriven.Runtime',
    'Unity.RenderPipelines.ShaderGraph.ShaderGraphLibrary', 'Unity.RenderPipelines.Universal.2D.Runtime',
    'Unity.RenderPipelines.Universal.Config.Runtime', 'Unity.RenderPipelines.Universal.Shaders', 'Unity.RenderPipeline.Universal.ShaderLibrary',
    'Unity.Rendering.LightTransport.Runtime', 'Unity.Burst', 'Unity.Burst.Unsafe', 'Unity.Mathematics', 'Unity.Collections',
    'Unity.Collections.LowLevel.ILSupport', 'System.Runtime.CompilerServices.Unsafe', 'Unity.Multiplayer.Center.Common',
    'Febucci.TextAnimator.Demo.Runtime', 'ToonyColorsPro2.Demo',
];
const DEPENDENCIES = JSON.parse(readFileSync(new URL('packages.json', import.meta.url)));
const GAME_RULES = [
    [/(File\.WriteAllText\(path, json\);)/g, '$1 WebApp.SyncFiles();'],
    [/(PlayerPrefs\.SetInt\([^;]*;)/g, '$1 PlayerPrefs.Save();'],
    [/\bScreen\.resolutions\b/g, 'WebApp.Resolutions'],
    [/\bScreen\.SetResolution\([^;]*;/g, '{ }'],
    [/\bScreen\.GetDisplayLayout\(list\);/g, 'list.Add(WebApp.Display);'],
    [/\bScreen\.mainWindowDisplayInfo\b/g, 'WebApp.Display'],
    [/\bApplication\.Quit\(\)/g, 'WebApp.Quit()'],
    [/\bCursor\.lockState = CursorLockMode\.Confined;/g, 'WebApp.ConfineCursor(true);'],
    [/\bCursor\.lockState = CursorLockMode\.None;/g, 'WebApp.ConfineCursor(false);'],
    [/\bpublic bool lockCursor;/g, 'public bool confineCursor = true;'],
    [/\blockCursor\b/g, 'confineCursor'],
    [/(Application\.targetFrameRate = )fpsOptions\[index\];/g, '$1fpsOptions[index] >= 60 ? -1 : fpsOptions[index];'],
    [/\b(\w*[sS]ource|\w+Sound)\.Play\(\);/g, '$1.PlayMixed();'],
    [/(masterMixer)\.SetFloat\((.*)\);/g, '$1.SetFloat($2); WebAudio.SetVolume($2);'],
    [/(audioMixerSnapshot\.TransitionTo\(transitionDuration\);)/g, '$1 WebAudio.SetSnapshot(targetSnapshot, transitionDuration);'],
    [/(\b_animator = _character\.GetComponentInChildren<Animator>\(includeInactive: true\);)/g, '$1 WebOffscreen.Watch(_animator);'],
    [/\brefe\.SetActive\(value: false\);/g, 'if (refe) { refe.SetActive(value: false); }'],
    [/(menu = GetComponent<MenuManager>\(\);)/g, '$1 WebMenu.Add(transform);'],
    [/(private void SetAnimation\(Animator target, [^)]*\)\s*\{)/g, '$1 target.enabled = true;'],
    [/(_animator\.SetBool\(IsDiving, value: true\);)/g, '_animator.enabled = true; $1'],
    [/\bObject\.Destroy\(GetComponent<Rigidbody>\(\)\);/g, 'DestroyImmediate(GetComponent<Rigidbody>());'],
    [/(_pedestrian = GetComponent<Pedestrian>\(\);)(?=\s*if \(\(bool\)_pedestrian\)\s*\{\s*_pedestrian\.SetRunningState)/g,
        '$1 WebApp.MakeKinematic(_itemLauncher);'],
    [/if \(targetRenderer\.materials != sharedMaterials\)\s*\{\s*targetRenderer\.materials = sharedMaterials;\s*\}/g,
        'targetRenderer.sharedMaterials = sharedMaterials;'],
    [/if \(otherMaterial == originalMaterial\)\s*\{\s*return otherColor == color;\s*\}\s*return false;/g,
        'return otherColor == color && otherMaterial == originalMaterial;'],
    [/(yield return new WaitForSeconds\(1\.5f\);)(?=\s*StartDialogue\()/g, 'while (LoadingManager.isLoading) { yield return null; } $1'],
    [/allWaypoints = new List<Waypoint>\(\);\s*foreach \(ContinuousRoad item in (paths\.)Where(\(.*road\.Waypoints\.Count != bailAmount)\)\)\s*\{[^}]*\}\s*if \(allWaypoints(\.Contains\(waypoints\[0\]\))\)/g,
        'if ($1Any$2 && road.Waypoints$3))'],
    [/(private ContinuousRoad GenerateRoad\([^{]*\{[^}]*\}\s*)ContinuousRoad continuousRoad = new ContinuousRoad\(\);([^]*?)return continuousRoad;/g,
        (all, start, body) => `${start}route.Clear();${body.replaceAll('continuousRoad.Waypoints', 'route')}ContinuousRoad found = new ContinuousRoad(); found.Waypoints.AddRange(route); return found;`],
    [/(?=private ContinuousRoad GenerateRoad\()/g, 'private readonly List<Waypoint> route = new List<Waypoint>();\n\n\t'],
];
const REWIRED_RULES = [
    [/\bScriptingBackend\.Mono\b/g, 'ScriptingBackend.IL2CPP'],
    [/using Rewired\.Utils\.Platforms\.Windows;\s*/g, ''],
    [/\bMain\.GetPlatformInitializer\(\)/g, 'null'],
];
const SHADER_CHANGES = {'Shader Graphs/TreeCardCluster': mergeTreeCards, 'Truck-Kun/FromJD/WheelPuff': repeatPuffs};
const YAML = ['.unity', '.prefab', '.asset', '.mat', '.controller', '.anim', '.playable'];

const read = path => readFileSync(path, 'utf8');
const stem = path => basename(path, extname(path));
const guid = meta => read(meta).match(/^guid: (\w+)/m)[1];
const byText = (a, b) => a < b ? -1 : a > b ? 1 : 0;

function walk(folder, ...endings) {
    const found = readdirSync(folder, {recursive: true}).filter(file => !endings.length || endings.includes(extname(file)));
    return found.sort((a, b) => byText(a.replaceAll('/', '\0'), b.replaceAll('/', '\0'))).map(file => join(folder, file));
}

const files = (folder, ...endings) => walk(folder, ...endings).filter(path => statSync(path).isFile());

function rewriteYaml(assets, rewrite, ...others) {
    for (const path of files(assets, ...YAML, ...others)) {
        const text = readFileSync(path, 'latin1'), changed = text.startsWith('%YAML') ? rewrite(text) : text;
        if (changed !== text) writeFileSync(path, changed, 'latin1');
    }
}

function nameGuidsAfterPaths(assets) {
    const renamed = {};
    for (const meta of files(assets, '.meta')) renamed[guid(meta)] = createHash('md5').update(relative(assets, meta)).digest('hex');
    const rename = text => text.replace(/\bguid: (\w{32})\b/g, (all, id) => `guid: ${renamed[id] ?? id}`);
    for (const meta of files(assets, '.meta')) writeFileSync(meta, rename(readFileSync(meta, 'latin1')).replace(/^timeCreated: .*\n/m, ''), 'latin1');
    rewriteYaml(assets, rename, '.mixer', '.terrainlayer');
    rewriteYaml(join(project, 'ProjectSettings'), rename);
}

const dllFileId = (namespace, name) => md4(`s\0\0\0${namespace}${name}`).readInt32LE(0);

function replaceLibraries(assets) {
    const scripts = {}, replaced = new Set(), missing = new Set();
    for (const library of [...Object.keys(LIBRARIES), ...UNUSED]) {
        const dll = join(assets, 'Plugins', `${library}.dll`);
        if (!existsSync(dll)) {
            console.log(`note: this version does not ship ${library}.dll`);
            continue;
        }
        const id = guid(`${dll}.meta`);
        for (const source of library in LIBRARIES ? files(join(packages, LIBRARIES[library]), '.cs') : []) {
            if (!existsSync(`${source}.meta`)) continue;
            const namespaces = [...read(source).matchAll(/^\s*namespace\s+([\w.]+)/gm)].map(m => m[1]);
            for (const namespace of ['', ...namespaces]) scripts[`${id} ${dllFileId(namespace, stem(source))}`] = guid(`${source}.meta`);
            replaced.add(id);
        }
        rmSync(dll);
        rmSync(`${dll}.meta`);
    }
    let count = 0;
    rewriteYaml(assets, text => text.replace(/\{fileID: (-?\d+), guid: (\w{32}), type: 3\}/g, (all, file, library) => {
        if (!replaced.has(library)) return all;
        const script = scripts[`${library} ${file}`];
        if (!script) missing.add(`${library} ${file}`);
        count++;
        return `{fileID: 11500000, guid: ${script}, type: 3}`;
    }));
    if (missing.size) throw Error(`no package script found for ${[...missing].join(', ')}`);
    console.log(`pointed ${count} references at official packages`);
}

const shaderName = path => read(path).match(/^\s*Shader\s+"([^"]+)"/m)?.[1];

function unpackTextMeshPro(target) {
    const folder = mkdtempSync(join(tmpdir(), 'tmp-'));
    execFileSync('tar', ['--warning=no-unknown-keyword', '-xzf', join(packages, 'com.unity.ugui', 'Package Resources', 'TMP Essential Resources.unitypackage'), '-C', folder]);
    mkdirSync(target, {recursive: true});
    for (const entry of files(folder).filter(path => basename(path) === 'pathname')) {
        const name = read(entry).split('\n')[0];
        if (['.shader', '.cginc', '.hlsl'].includes(extname(name))) cpSync(join(dirname(entry), 'asset'), join(target, basename(name)));
    }
    rmSync(folder, {recursive: true});
}

function replaceShaders(assets) {
    const official = {}, bundled = {}, moved = {}, keep = {}, tmp = join(assets, 'TextMesh Pro');
    for (const name of ['render-pipelines.core', 'render-pipelines.universal', 'visualeffectgraph', 'shadergraph']) {
        for (const path of files(join(packages, `com.unity.${name}`), '.shader')) official[shaderName(path)] = path;
    }
    unpackTextMeshPro(tmp);
    for (const path of files(tmp, '.shader')) bundled[shaderName(path)] = path;
    let extracted = 0;
    for (const placeholder of files(assets, '.shader').filter(path => !path.startsWith(`${tmp}/`))) {
        const name = shaderName(placeholder), meta = `${placeholder}.meta`;
        if (name in official) {
            moved[guid(meta)] = guid(`${official[name]}.meta`);
            rmSync(meta);
            rmSync(placeholder);
        } else if (name in bundled) {
            renameSync(meta, `${bundled[name]}.meta`);
            rmSync(placeholder);
        } else {
            let real = join(shaders, 'Assets', relative(assets, placeholder));
            if (!existsSync(real)) real = real.replace(/_\d+\.shader$/, '.shader');
            if (!existsSync(real)) throw Error(`shader was not recovered: ${name}`);
            const [, text, variants] = fixShader(read(real));
            writeFileSync(placeholder, SHADER_CHANGES[name]?.(text) ?? text);
            if (Object.keys(variants).length) keep[name] = variants;
            extracted++;
        }
    }
    rewriteYaml(assets, text => text.replace(/guid: (\w{32})/g, (all, id) => `guid: ${moved[id] ?? id}`));
    const lines = Object.entries(keep).sort(([a], [b]) => byText(a, b)).flatMap(([name, passes]) =>
        Object.entries(passes).map(([where, {keywords, sets}]) => [name, where, keywords.join(' '), sets.join('|')].join('\t') + '\n'));
    writeFileSync(join(project, 'shipped-variants.txt'), lines.join(''));
    console.log(`${extracted} shaders from the game, ${Object.keys(moved).length + Object.keys(bundled).length} from unity`);
}

function mergeTreeCards(text) {
    const split = text.indexOf('ENDHLSL'), shared = `${text.slice(0, split)}
    static float4x4 cardToWorld, worldToCard;
    static float3 clusterPosition;

    void ReadCard(float4 x, float4 y, float4 z, float3 position)
    {
        cardToWorld = unity_ObjectToWorld;
        worldToCard = unity_WorldToObject;
        clusterPosition = _TreeClusterPosition;
        float size = dot(x.xyz, x.xyz);
        if (size > 0.0)
        {
            cardToWorld = float4x4(x, y, z, float4(0.0, 0.0, 0.0, 1.0));
            float3x3 turn = transpose((float3x3)cardToWorld) / size;
            float3 move = -mul(turn, float3(x.w, y.w, z.w));
            worldToCard = float4x4(float4(turn[0], move.x), float4(turn[1], move.y), float4(turn[2], move.z), float4(0.0, 0.0, 0.0, 1.0));
            clusterPosition = position;
        }
    }
    `;
    let code = text.slice(split).replace(/\bunity_(ObjectToWorld|MatrixPreviousM)\b/g, 'cardToWorld')
        .replace(/\bunity_WorldToObject\b/g, 'worldToCard').replace(/\b_TreeClusterPosition\b/g, 'clusterPosition');
    const fields = ['float4 card0', 'float4 card1', 'float4 card2', 'float3 card3'], cards = ['CARD0', 'CARD1', 'CARD2', 'CARD3'];
    for (const [struct, prefix, semantics] of [
        ['vert_in', '', ['TEXCOORD1', 'TEXCOORD2', 'TEXCOORD3', 'TEXCOORD5']],
        ['vert_out', 'nointerpolation ', cards], ['frag_in', 'nointerpolation ', cards],
    ]) {
        const lines = fields.map((field, i) => `    ${prefix}${field} : ${semantics[i]};\n`).join('');
        code = code.replace(new RegExp(`(struct ${struct}\\s*\\{[^}]*)\\}`, 'g'), (all, start) => `${start}${lines}}`);
    }
    const readCard = ' ReadCard(i.card0, i.card1, i.card2, i.card3);', copy = [0, 1, 2, 3].map(n => ` o.card${n} = i.card${n};`).join('');
    return shared + code.replaceAll('vert_out o = (vert_out)0;', all => all + copy + readCard)
        .replaceAll('frag_out o = (frag_out)0;', all => all + readCard);
}

function repeatPuffs(text) {
    const split = text.indexOf('ENDHLSL'), pass = text.indexOf('Name "Forward"', split), end = text.indexOf('#if', pass);
    if (split < 0 || pass < 0 || end < 0) throw Error('the wheel puff shader is not what it used to be');
    const shared = `${text.slice(0, split)}
    Texture2D<float4> _PuffData;
    float _PuffFirst;
    float _PuffCount;
    static float4x4 puffToWorld, worldToPuff;

    void ReadPuff(float2 id, inout float4 color)
    {
        puffToWorld = unity_ObjectToWorld;
        worldToPuff = unity_WorldToObject;
        if (_PuffCount > 0.0)
        {
            uint at = (uint)(id.x + _PuffFirst + 0.5) * 4u;
            int3 place = int3(at & 1023u, at >> 10, 0);
            puffToWorld = float4x4(_PuffData.Load(place), _PuffData.Load(place + int3(1, 0, 0)), _PuffData.Load(place + int3(2, 0, 0)), float4(0.0, 0.0, 0.0, 1.0));
            color = _PuffData.Load(place + int3(3, 0, 0));
            float shape = floor(color.x * 0.5);
            color.x -= shape * 2.0;
            if (id.x > _PuffCount - 0.5 || shape != id.y) puffToWorld = (float4x4)0.0;
            worldToPuff = transpose(puffToWorld);
        }
    }
    `;
    const vertex = text.slice(pass, end).replace(/\bunity_ObjectToWorld\b/g, 'puffToWorld').replace(/\bunity_WorldToObject\b/g, 'worldToPuff')
        .replace(/(struct vert_in\s*\{[^}]*)\}/g, '$1    float2 id : TEXCOORD0;\n            }')
        .replaceAll('vert_out o = (vert_out)0;', all => `${all} ReadPuff(i.id, i.color0);`);
    return shared + text.slice(split, pass) + vertex + text.slice(end);
}

function makeReadable(mesh) {
    const parts = read(mesh).split('m_IsReadable: 0');
    if (parts.length !== 2) throw Error(`${basename(mesh)} is not what it used to be`);
    writeFileSync(mesh, parts.join('m_IsReadable: 1'));
}

function textureAsset(name, kind, texture, pixels) {
    const classId = kind === 'Cubemap' ? 89 : 28, settings = texture.m_TextureSettings;
    const quoted = JSON.stringify(name).replace(/[^\0-\x7f]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
    const fields = ['m_MipsStripped', 'm_TextureFormat', 'm_MipCount', 'm_IsReadable', 'm_IsPreProcessed', 'm_StreamingMipmaps',
        'm_StreamingMipmapsPriority', 'm_VTOnly', 'm_AlphaIsTransparency', 'm_ImageCount', 'm_TextureDimension'];
    return `%YAML 1.1
%TAG !u! tag:unity3d.com,2011:
--- !u!${classId} &${classId}00000
${kind}:
  m_ObjectHideFlags: 0
  m_CorrespondingSourceObject: {fileID: 0}
  m_PrefabInstance: {fileID: 0}
  m_PrefabAsset: {fileID: 0}
  m_Name: ${quoted}
  m_ImageContentsHash:
    serializedVersion: 2
    Hash: 00000000000000000000000000000000
  m_ForcedFallbackFormat: 4
  m_DownscaleFallback: 0
  m_IsAlphaChannelOptional: 0
  serializedVersion: 2
  m_Width: ${texture.m_Width}
  m_Height: ${texture.m_Height}
  m_CompleteImageSize: ${texture.m_CompleteImageSize}
${fields.map(key => `  ${key}: ${texture[key] ?? 0}`).join('\n')}
  m_TextureSettings:
    serializedVersion: 2
${Object.entries(settings).map(([key, value]) => `    ${key}: ${value}`).join('\n')}
  m_LightmapFormat: ${texture.m_LightmapFormat}
  m_ColorSpace: ${texture.m_ColorSpace}
  m_PlatformBlob: 
  image data: ${pixels.length}
  _typelessdata: ${pixels.toString('hex')}
  m_StreamData:
    serializedVersion: 2
    offset: 0
    size: 0
    path: 
${kind === 'Cubemap' ? '  m_SourceTextures: []\n' : ''}`;
}

function restoreTextures(assets) {
    const shipped = {}, restored = new Set();
    for (const texture of JSON.parse(read(join(textures, 'index.json')))) (shipped[`${texture.type} ${texture.m_Name}`] ??= []).push(texture);
    for (const image of files(assets, '.png', '.exr')) {
        const meta = read(`${image}.meta`), kind = meta.includes('textureShape: 2') ? 'Cubemap' : 'Texture2D';
        const found = shipped[`${kind} ${stem(image)}`] ?? [], asset = image.slice(0, -4) + '.asset', id = guid(`${image}.meta`);
        if (found.length !== 1) {
            console.log(`kept as an image: ${relative(assets, image)}`);
            continue;
        }
        writeFileSync(asset, textureAsset(stem(image), kind, found[0], readFileSync(join(textures, found[0].pixels))));
        writeFileSync(`${asset}.meta`, `fileFormatVersion: 2
guid: ${id}
NativeFormatImporter:
  externalObjects: {}
  mainObjectFileID: ${kind === 'Cubemap' ? 89 : 28}00000
  userData: 
  assetBundleName: 
  assetBundleVariant: 
`);
        restored.add(id);
        rmSync(image);
        rmSync(`${image}.meta`);
    }
    for (const path of files(assets, '.asset', '.mat', '.prefab', '.unity', '.anim', '.terrainlayer')) {
        const text = readFileSync(path, 'latin1');
        const fixed = text.replace(/(guid: (\w{32}),\s+type: )3/g, (all, start, id) => start + (restored.has(id) ? 2 : 3));
        if (fixed !== text) writeFileSync(path, fixed, 'latin1');
    }
    console.log(`${restored.size} textures restored`);
}

function rewriteCode(folder, rules) {
    const used = rules.map(() => 0);
    for (const path of files(folder, '.cs')) {
        const text = read(path).replace(/^﻿/, '');
        const changed = rules.reduce((code, [pattern, replacement], i) => {
            used[i] += code.match(pattern)?.length ?? 0;
            return code.replace(pattern, replacement);
        }, text);
        if (changed !== text) writeFileSync(path, changed);
    }
    rules.forEach(([pattern], i) => {
        console.log(`${String(used[i]).padStart(4)} x ${pattern.source}`);
        if (!used[i]) throw Error('that rewrite no longer matches the game code');
    });
}

function convertAudio(assets) {
    for (const meta of files(join(assets, 'AudioClip'), '.meta')) {
        const clip = meta.slice(0, -5);
        if (extname(clip) === '.wav') {
            const data = readFileSync(clip);
            if (!data.readUInt32LE(40)) {
                data.writeUInt32LE(data.length - 8, 4);
                data.writeUInt32LE(data.length - 44, 40);
                writeFileSync(clip, data);
            }
        }
        const streamed = Number(statSync(clip).size > 150_000);
        writeFileSync(meta, read(meta).replace('    loadType: 0', `    loadType: ${streamed}`).replace('    quality: 0', '    quality: 0.4'));
    }
}

function separateCaseTwins(assets) {
    const seen = new Set();
    for (const path of files(assets).filter(path => extname(path) !== '.meta')) {
        const lower = path.toLowerCase();
        if (seen.has(lower)) {
            if (path.includes('/Resources/')) throw Error(`${path} differs from another resource only by case`);
            const folder = join(dirname(path), 'CaseTwins');
            mkdirSync(folder, {recursive: true});
            renameSync(path, join(folder, basename(path)));
            renameSync(`${path}.meta`, join(folder, `${basename(path)}.meta`));
        }
        seen.add(lower);
    }
}

function restorePrefabNames(assets) {
    for (const path of files(assets, '.prefab')) {
        const objects = read(path).split(/^--- /m), root = objects.find(o => /^!u!(4|224) /.test(o) && o.includes('m_Father: {fileID: 0}'));
        const owner = root.match(/m_GameObject: \{fileID: (-?\d+)\}/)[1];
        const name = objects.find(o => o.startsWith(`!u!1 &${owner}\n`)).match(/^  m_Name: ?(.*)$/m)[1], file = stem(path);
        if (!file.startsWith(`${name}_`) || !/^\d+$/.test(file.slice(name.length + 1))) continue;
        const folder = join(dirname(path), file);
        mkdirSync(folder);
        renameSync(path, join(folder, `${name}.prefab`));
        renameSync(`${path}.meta`, join(folder, `${name}.prefab.meta`));
        console.log(`renamed ${file} back to ${name}`);
    }
}

function shrinkCursor(assets) {
    const meta = join(assets, 'Texture2D', 'Cursor_0.png.meta');
    writeFileSync(meta, read(meta).replace(/maxTextureSize: \d+/g, 'maxTextureSize: 32'));
}

function showHiddenFiles(assets) {
    for (const path of walk(assets).reverse().filter(path => basename(path).startsWith('.'))) {
        renameSync(path, join(dirname(path), `_${basename(path)}`));
    }
}

const copy = (from, to) => cpSync(from, to, {recursive: true, preserveTimestamps: true});

mkdirSync(project, {recursive: true});
for (const old of readdirSync(project).filter(name => name !== 'Library')) rmSync(join(project, old), {recursive: true});
copy(ripped, project);
const assets = join(project, 'Assets'), plugins = join(assets, 'Plugins'), rewired = join(plugins, 'Assembly-CSharp-firstpass', 'Rewired');
showHiddenFiles(assets);
separateCaseTwins(assets);
restorePrefabNames(assets);
rmSync(join(rewired, 'Demos'), {recursive: true});
rmSync(join(plugins, 'Rewired_Windows.dll'));
rmSync(join(plugins, 'Rewired_Windows.dll.meta'));
nameGuidsAfterPaths(assets);
replaceLibraries(assets);
replaceShaders(assets);
restoreTextures(assets);
shrinkCursor(assets);
rewriteCode(join(assets, 'Scripts', 'Assembly-CSharp'), GAME_RULES);
rewriteCode(rewired, REWIRED_RULES);
convertAudio(assets);
for (const number of [1, 2, 3]) makeReadable(join(assets, 'Mesh', `m_VFX_WheelPuff_0${number}.asset`));
copy(overlay, project);
cpSync(join(packages, 'zstddeclib.inc'), join(assets, 'WebPort', 'Plugins', 'WebGL', 'zstddeclib.inc'));
const manifest = join(project, 'Packages', 'manifest.json'), data = JSON.parse(read(manifest));
Object.assign(data.dependencies, DEPENDENCIES);
writeFileSync(manifest, JSON.stringify(data, null, 2) + '\n');
