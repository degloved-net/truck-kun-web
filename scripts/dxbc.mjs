const OPCODES = {
    0: 'add', 1: 'and', 2: 'break', 3: 'breakc', 6: 'case', 7: 'continue', 8: 'continuec', 10: 'default',
    11: 'ddx', 12: 'ddy', 13: 'discard', 14: 'div', 15: 'dp2', 16: 'dp3', 17: 'dp4', 18: 'else', 21: 'endif', 22: 'endloop',
    23: 'endswitch', 24: 'eq', 25: 'exp', 26: 'frc', 27: 'ftoi', 28: 'ftou', 29: 'ge', 30: 'iadd', 31: 'if', 32: 'ieq',
    33: 'ige', 34: 'ilt', 35: 'imad', 36: 'imax', 37: 'imin', 38: 'imul', 39: 'ine', 40: 'ineg', 41: 'ishl', 42: 'ishr',
    43: 'itof', 45: 'ld', 47: 'log', 48: 'loop', 49: 'lt', 50: 'mad', 51: 'min', 52: 'max', 53: 'customdata', 54: 'mov',
    55: 'movc', 56: 'mul', 57: 'ne', 58: 'nop', 59: 'not', 60: 'or', 61: 'resinfo', 62: 'ret', 63: 'retc', 64: 'round_ne',
    65: 'round_ni', 66: 'round_pi', 67: 'round_z', 68: 'rsq', 69: 'sample', 70: 'sample_c', 71: 'sample_c_lz', 72: 'sample_l',
    73: 'sample_d', 74: 'sample_b', 75: 'sqrt', 76: 'switch', 77: 'sincos', 78: 'udiv', 79: 'ult', 80: 'uge', 81: 'umul',
    82: 'umad', 83: 'umax', 84: 'umin', 85: 'ushr', 86: 'utof', 87: 'xor', 88: 'dcl_resource', 89: 'dcl_constantbuffer',
    90: 'dcl_sampler', 91: 'dcl_index_range', 95: 'dcl_input', 96: 'dcl_input_sgv', 97: 'dcl_input_siv', 98: 'dcl_input_ps',
    99: 'dcl_input_ps_sgv', 100: 'dcl_input_ps_siv', 101: 'dcl_output', 102: 'dcl_output_sgv', 103: 'dcl_output_siv',
    104: 'dcl_temps', 105: 'dcl_indexableTemp', 106: 'dcl_globalFlags', 108: 'lod', 109: 'gather4', 122: 'ddx', 123: 'ddx',
    124: 'ddy', 125: 'ddy', 126: 'gather4_c', 127: 'gather4_po', 129: 'rcp', 131: 'f16tof32', 134: 'countbits', 135: 'firstbit_hi',
    136: 'firstbit_lo', 137: 'firstbit_shi', 138: 'ubfe', 139: 'ibfe', 140: 'bfi', 141: 'bfrev', 155: 'dcl_thread_group',
    157: 'dcl_uav_raw', 158: 'dcl_uav_structured', 161: 'dcl_resource_raw', 162: 'dcl_resource_structured', 165: 'ld_raw',
    166: 'store_raw', 167: 'ld_structured', 168: 'store_structured', 173: 'atomic_iadd', 176: 'atomic_umax', 177: 'atomic_umin',
    180: 'imm_atomic_iadd',
};
const OPERANDS = {0: 'r', 1: 'v', 2: 'o', 3: 'x', 4: 'l', 6: 's', 7: 't', 8: 'cb', 9: 'icb', 12: 'oDepth', 13: 'null', 30: 'u', 33: 'group', 34: 'thread'};
const DIMENSIONS = {
    1: 'Buffer', 2: 'Texture1D', 3: 'Texture2D', 4: 'Texture2DMS', 5: 'Texture3D', 6: 'TextureCube', 7: 'Texture1DArray',
    8: 'Texture2DArray', 10: 'TextureCubeArray',
};
const COORDINATES = {Texture1D: 1, Texture2D: 2, Texture3D: 3, TextureCube: 3, Texture1DArray: 2, Texture2DArray: 3, TextureCubeArray: 4};
const INTERPOLATION = ['', 'nointerpolation ', '', 'centroid ', 'noperspective ', 'noperspective centroid ', 'sample ', 'noperspective sample '];
export const TYPES = {1: 'uint', 2: 'int', 3: 'float'};
export const XYZW = 'xyzw';

export const range = n => [...Array(n).keys()];
const unique = list => [...new Set(list)];

function readSignature(data) {
    return range(data.readUInt32LE(0)).map(i => {
        const [name, index, system, type, register, mask] = range(6).map(n => data.readUInt32LE(8 + 24 * i + 4 * n));
        return {name: data.toString('latin1', name, data.indexOf(0, name)), index, system, type, register, mask: mask & 15};
    });
}

export class Program {
    constructor(data) {
        this.inputs = [];
        this.outputs = [];
        for (const i of range(data.readUInt32LE(28))) {
            const at = data.readUInt32LE(32 + 4 * i), tag = data.toString('latin1', at, at + 4);
            const body = data.subarray(at + 8, at + 8 + data.readUInt32LE(at + 4));
            if (tag === 'ISGN') this.inputs = readSignature(body);
            else if (tag === 'OSGN') this.outputs = readSignature(body);
            else if (tag === 'SHEX' || tag === 'SHDR') this.words = Uint32Array.from(range(body.length >> 2), n => body.readUInt32LE(4 * n));
        }
        this.vertex = this.words[0] >>> 16 === 1;
        this.temps = 0;
        this.arrays = {};
        this.table = [];
        this.textures = {};
        this.samplers = {};
        this.modes = {};
        this.strides = {};
        this.code = [];
        this.at = 2;
        while (this.at < this.words[1]) this.read();
    }

    read() {
        const {words, at: start} = this, token = words[start], name = OPCODES[token & 0x7ff];
        if (!name) throw Error(`opcode ${token & 0x7ff}`);
        if (name === 'customdata') {
            this.at = start + words[start + 1];
            if (token >>> 11 === 3) {
                for (let i = start + 2; i < this.at; i += 4) this.table.push([...words.subarray(i, i + 4)]);
            }
            return;
        }
        const end = start + (token >>> 24 & 127), control = token >>> 11 & 0x1fff;
        let offset = [0, 0, 0], extended = token;
        this.at++;
        while (extended >>> 31) {
            extended = words[this.at++];
            if ((extended & 63) === 1) offset = [9, 13, 17].map(shift => (extended >>> shift & 15 ^ 8) - 8);
        }
        if (name === 'dcl_temps') this.temps = words[this.at];
        else if (name === 'dcl_indexableTemp') this.arrays[words[this.at]] = words[this.at + 1];
        else if (!name.startsWith('dcl_')) this.instruction(name, control, offset, end);
        else if (!['dcl_globalFlags', 'dcl_index_range', 'dcl_thread_group'].includes(name)) this.declare(name, control);
        this.at = end;
    }

    declare(name, control) {
        const o = this.operand(), slot = o.index.length ? o.index[0].base : 0;
        if (name === 'dcl_resource') this.textures[slot] = DIMENSIONS[control & 31];
        else if (name.endsWith('_raw')) this.strides[o.kind + slot] = 0;
        else if (name.endsWith('_structured')) this.strides[o.kind + slot] = this.words[this.at];
        else if (name === 'dcl_sampler') this.samplers[slot] = (control & 15) === 1;
        else if (name === 'dcl_input_ps' || name === 'dcl_input_ps_siv') {
            for (const c of channelsOf(o)) this.modes[slot + XYZW[c]] = INTERPOLATION[control & 15];
        }
    }

    instruction(name, control, offset, end) {
        const operands = [], at = this.code.length;
        while (this.at < end) {
            const o = this.operand();
            o.site = `${at},${operands.length}`;
            o.index.forEach(({relative}, n) => {
                if (relative) relative.site = `${o.site}.${n}`;
            });
            operands.push(o);
        }
        this.code.push({name, control, operands, offset});
    }

    operand() {
        const {words} = this, token = words[this.at++], kind = OPERANDS[token >>> 12 & 255];
        if (!kind) throw Error(`operand ${token >>> 12 & 255}`);
        const o = {kind, index: [], swizzle: null, mask: null, negate: false, absolute: false};
        let extended = token;
        while (extended >>> 31) {
            extended = words[this.at++];
            if ((extended & 63) === 1) {
                o.negate = !!(extended >>> 6 & 1);
                o.absolute = !!(extended >>> 7 & 1);
            }
        }
        const size = token & 3, mode = token >>> 2 & 3;
        if (size === 2) {
            if (mode === 0) o.mask = token >>> 4 & 15;
            else if (mode === 1) o.swizzle = range(4).map(i => token >>> 4 + 2 * i & 3);
            else o.swizzle = Array(4).fill(token >>> 4 & 3);
        } else if (size === 1) {
            o.mask = 1;
            o.swizzle = [0, 0, 0, 0];
        }
        if (kind === 'l') {
            o.value = range(4).map(i => words[this.at + (size === 2 ? i : 0)]);
            this.at += size === 2 ? 4 : 1;
            o.swizzle = [0, 1, 2, 3];
            return o;
        }
        for (const i of range(token >>> 20 & 3)) {
            const form = token >>> 22 + 3 * i & 7;
            const base = form === 0 || form === 3 ? words[this.at++] : 0;
            o.index.push({base, relative: form === 2 || form === 3 ? this.operand() : null});
        }
        return o;
    }
}

const scratch = Buffer.alloc(4);

export function asFloat(word) {
    scratch.writeUInt32LE(word);
    return scratch.readFloatLE();
}

export function number(word) {
    const exponent = word >>> 23 & 255;
    if (!(word & 0x7fffffff)) return word >>> 31 ? '-0.0' : '0.0';
    if (exponent === 0 || exponent === 255) return `asfloat(0x${word.toString(16)}u)`;
    const value = asFloat(word);
    let digits = 1;
    while (digits < 9 && Math.fround(value.toPrecision(digits)) !== value) digits++;
    const [mantissa, power] = value.toExponential(digits - 1).split('e');
    if (power < -4 || power >= digits) return `${mantissa}e${power[0]}${power.slice(1).padStart(2, '0')}`;
    const text = value.toFixed(digits - 1 - power);
    return text.includes('.') ? text : `${text}.0`;
}

export function vector(kind, parts) {
    if (parts.length === 1) return parts[0];
    if (new Set(parts).size === 1) return `(${parts[0]}).${'x'.repeat(parts.length)}`;
    return `${kind}${parts.length}(${parts.join(', ')})`;
}

const FLOAT = {
    add: (a, b) => `${a} + ${b}`, mul: (a, b) => `${a} * ${b}`, div: (a, b) => `${a} / ${b}`, mad: (a, b, c) => `${a} * ${b} + ${c}`,
    min: (a, b) => `min(${a}, ${b})`, max: (a, b) => `max(${a}, ${b})`, exp: a => `exp2(${a})`, log: a => `log2(${a})`,
    frc: a => `frac(${a})`, rsq: a => `rsqrt(${a})`, sqrt: a => `sqrt(${a})`, rcp: a => `1.0 / ${a}`, round_ne: a => `round(${a})`,
    round_ni: a => `floor(${a})`, round_pi: a => `ceil(${a})`, round_z: a => `trunc(${a})`, ddx: a => `ddx(${a})`, ddy: a => `ddy(${a})`,
};
export const COMPARE = {
    lt: ['float', '<'], ge: ['float', '>='], eq: ['float', '=='], ne: ['float', '!='], ilt: ['int', '<'], ige: ['int', '>='],
    ieq: ['int', '=='], ine: ['int', '!='], ult: ['uint', '<'], uge: ['uint', '>='],
};
const INTEGER = {
    iadd: ['int', (a, b) => `${a} + ${b}`], imad: ['int', (a, b, c) => `${a} * ${b} + ${c}`], umad: ['uint', (a, b, c) => `${a} * ${b} + ${c}`],
    imax: ['int', (a, b) => `max(${a}, ${b})`], imin: ['int', (a, b) => `min(${a}, ${b})`], umax: ['uint', (a, b) => `max(${a}, ${b})`],
    umin: ['uint', (a, b) => `min(${a}, ${b})`], ineg: ['int', a => `-${a}`], and: ['uint', (a, b) => `${a} & ${b}`],
    or: ['uint', (a, b) => `${a} | ${b}`], xor: ['uint', (a, b) => `${a} ^ ${b}`], not: ['uint', a => `~${a}`],
    ishl: ['uint', (a, b) => `${a} << ${b}`], ushr: ['uint', (a, b) => `${a} >> ${b}`], ishr: ['int', (a, b) => `${a} >> ${b}`],
};
const DOTS = ['dp2', 'dp3', 'dp4'];
const WRITTEN = {sincos: 2, udiv: 2, imul: 2, umul: 2};
for (const name of ['if', 'else', 'endif', 'loop', 'endloop', 'break', 'breakc', 'continue', 'continuec', 'switch', 'case', 'default',
    'endswitch', 'discard', 'ret', 'retc', 'nop', 'store_raw', 'store_structured', 'atomic_iadd', 'atomic_umax', 'atomic_umin']) WRITTEN[name] = 0;

const writes = name => WRITTEN[name] ?? 1;
export const channelsOf = o => range(4).filter(c => o.mask >>> c & 1);

function kindsOf({name, operands, control}) {
    const all = (first, rest) => [first, ...Array(Math.max(operands.length - 1, 0)).fill(rest)];
    if (name in FLOAT || DOTS.includes(name) || name === 'sincos' || name.startsWith('sample')) return all('float', 'float');
    if (name in COMPARE) return all('uint', COMPARE[name][0] === 'float' ? 'float' : 'uint');
    if (name === 'itof' || name === 'utof') return ['float', 'uint'];
    if (name === 'ftoi' || name === 'ftou') return ['uint', 'float'];
    if (name === 'mov') return [null, null];
    if (name === 'movc') return [null, 'uint', null, null];
    if (name === 'ld' || name === 'resinfo') return all(name === 'resinfo' && (control & 3) === 2 ? 'uint' : 'float', 'uint');
    if (name.startsWith('store')) return operands.map((_, n) => n === operands.length - 1 ? null : 'uint');
    return all('uint', 'uint');
}

function reads({name, operands}, n) {
    if (DOTS.includes(name)) return range(Number(name[2]));
    if (name.startsWith('store') && n === operands.length - 1) return channelsOf(operands[0]);
    if (name.includes('atomic')) return n === operands.length - 2 ? [0, 1] : [0];
    if (name.startsWith('ld_') || name.startsWith('store')) return [0];
    const count = writes(name), sampled = name.startsWith('sample');
    if (n >= count && count && !sampled && name !== 'ld' && name !== 'resinfo') {
        return unique(operands.slice(0, count).filter(d => d.kind !== 'null').flatMap(channelsOf)).sort();
    }
    return operands[n].kind === 'r' && (sampled && [1, 4, 5].includes(n) || name === 'ld' && n === 1) ? range(4) : [0];
}

function mergeStates(...states) {
    const live = states.filter(Boolean);
    if (!live.length) return null;
    const out = new Map();
    for (const state of live) {
        for (const [key, webs] of state) out.set(key, new Set([...out.get(key) ?? [], ...webs]));
    }
    return out;
}

const sameState = (a, b) => a.size === b.size && [...a].every(([key, webs]) => b.get(key)?.size === webs.size);

export class Webs {
    constructor(code) {
        Object.assign(this, {code, parent: new Map(), integer: new Set(), real: new Set(), sites: new Map(), moves: [], breaks: [], continues: []});
        this.block(0, new Map());
        const floats = new Set([...this.real].map(w => this.find(w)));
        for (let changed = true; changed;) {
            changed = false;
            for (const move of this.moves) {
                const [a, b] = move.map(w => this.find(w));
                if (this.integer.has(a) === this.integer.has(b) || floats.has(a) || floats.has(b)) continue;
                this.integer.add(a).add(b);
                changed = true;
            }
        }
        this.integer = new Set([...this.integer].map(w => this.find(w)));
    }

    find(w) {
        while (this.parent.has(w)) w = this.parent.get(w);
        return w;
    }

    join(a, b) {
        a = this.find(a);
        b = this.find(b);
        if (a === b) return;
        this.parent.set(a, b);
        if (this.integer.has(a)) this.integer.add(b);
    }

    read(o, channels, kind, state) {
        return unique(channels).map(c => {
            const key = `${o.index[0].base}${XYZW[o.swizzle[c]]}`;
            const [first, ...rest] = state.get(key) ?? [`zero ${key}`];
            for (const w of rest) this.join(w, first);
            this.sites.set(`${o.site},${c}`, first);
            this.note(first, kind);
            return [c, first];
        });
    }

    note(web, kind) {
        if (kind === 'uint') this.integer.add(this.find(web));
        else if (kind === 'float') this.real.add(web);
    }

    block(at, state) {
        const {code} = this;
        while (at < code.length) {
            const i = code[at], {name} = i;
            if (['endif', 'else', 'endloop', 'endswitch', 'case', 'default'].includes(name)) break;
            if (!state && !['if', 'loop', 'switch'].includes(name)) {
                at++;
                continue;
            }
            const live = state ?? new Map();
            this.step(i, live);
            if (name === 'if') {
                let [end, yes] = this.block(at + 1, new Map(live)), no = live;
                if (code[end].name === 'else') [end, no] = this.block(end + 1, new Map(live));
                state = state && mergeStates(yes, no);
                at = end + 1;
                continue;
            }
            if (name === 'loop') {
                let entry = live, end, last, out;
                for (;;) {
                    this.breaks.push([]);
                    this.continues.push([]);
                    [end, last] = this.block(at + 1, new Map(entry));
                    out = this.breaks.pop();
                    const again = mergeStates(entry, last, ...this.continues.pop());
                    if (sameState(again, entry)) break;
                    entry = again;
                }
                state = mergeStates(...out);
                at = end + 1;
                continue;
            }
            if (name === 'switch') {
                this.breaks.push([]);
                let end = at + 1, last = null;
                while (code[end].name !== 'endswitch') [end, last] = this.block(end + 1, mergeStates(live, last));
                state = mergeStates(live, last, ...this.breaks.pop());
                at = end + 1;
                continue;
            }
            if (name === 'break' || name === 'breakc') this.breaks.at(-1).push(new Map(state));
            if (name === 'continue' || name === 'continuec') this.continues.at(-1).push(new Map(state));
            if (['break', 'continue', 'ret'].includes(name)) state = null;
            at++;
        }
        return [at, state];
    }

    step(i, state) {
        const types = kindsOf(i), moved = {}, count = writes(i.name);
        i.operands.forEach((o, n) => {
            for (const {relative} of o.index) {
                if (relative?.kind === 'r') this.read(relative, [0], 'uint', state);
            }
            if (n < count || o.kind !== 'r') return;
            for (const [c, web] of this.read(o, reads(i, n), types[n] || (o.negate || o.absolute ? 'float' : null), state)) {
                if (!types[n]) (moved[c] ??= []).push(web);
            }
        });
        i.operands.slice(0, count).forEach((o, n) => {
            if (o.kind !== 'r') return;
            for (const c of channelsOf(o)) {
                const web = `${o.site},${c}`;
                this.sites.set(web, web);
                this.note(web, types[n]);
                for (const other of moved[c] ?? []) this.moves.push([web, other]);
                state.set(`${o.index[0].base}${XYZW[c]}`, new Set([web]));
            }
        });
    }

    whole(o, c) {
        const web = this.sites.get(`${o.site},${c}`);
        return web !== undefined && this.integer.has(this.find(web));
    }
}

const trim = text => text.endsWith('.xyzw') ? text.slice(0, -5) : text;
const letters = channels => channels.map(c => XYZW[c]).join('');
const width = channels => channels.length === 1 ? '' : channels.length;

export class Translator {
    constructor(program, names) {
        Object.assign(this, {p: program, names, webs: new Webs(program.code), lines: [], depth: 1, used: new Set()});
        [this.inputs, this.outputs] = [program.inputs, program.outputs].map(rows =>
            Object.fromEntries(rows.flatMap(row => channelsOf(row).map(c => [row.register + XYZW[c], row]))));
    }

    static field(row) {
        return `${row.name.toLowerCase().replace('sv_', '')}${row.index}`;
    }

    put(line) {
        this.lines.push('    '.repeat(this.depth) + line);
    }

    load(o, channel, kind) {
        const c = o.swizzle[channel];
        if (o.kind === 'l') {
            const word = o.value[channel];
            if (kind === 'float') return [number(word), 'done'];
            if (kind === 'int') return [String(word | 0), 'done'];
            return [word < 1 << 16 ? `${word}u` : `0x${word.toString(16)}u`, 'done'];
        }
        if (o.kind !== 'v') throw Error(o.kind);
        const row = this.inputs[o.index[0].base + XYZW[c]], name = Translator.field(row), parts = channelsOf(row);
        this.used.add(name);
        if (row.system === 9) return [`(i.${name} ? 0xffffffffu : 0u)`, 'uint'];
        const text = `i.${name}${parts.length > 1 ? `.${XYZW[parts.indexOf(c)]}` : ''}`;
        return [row.system === 1 && c === 2 ? `CLIP_DEPTH(${text})` : text, TYPES[row.type]];
    }

    address({base, relative}) {
        if (!relative) return String(base);
        const text = this.source(relative, [0], 'int');
        return base ? `${text} + ${base}` : text;
    }

    register(o, channels) {
        const slot = o.index[0].base, whole = channels.map(c => this.webs.whole(o, c));
        if (new Set(whole).size > 1) {
            const parts = channels.map((c, i) => whole[i] ? `n${slot}.${XYZW[o.swizzle[c]]}` : `asuint(r${slot}.${XYZW[o.swizzle[c]]})`);
            return [vector('uint', parts), 'uint'];
        }
        return [trim(`${whole[0] ? 'n' : 'r'}${slot}.${letters(channels.map(c => o.swizzle[c]))}`), whole[0] ? 'uint' : 'float'];
    }

    raw(o, channels, kind) {
        const picked = o.swizzle && channels.map(c => o.swizzle[c]);
        if (o.kind === 'r') return this.register(o, channels);
        if (o.kind === 'x') return [trim(`x${o.index[0].base}[${this.address(o.index[1])}].${letters(picked)}`), 'float'];
        if (o.kind === 'icb') return [trim(`table[${this.address(o.index[0])}].${letters(picked)}`), 'float'];
        if (o.kind === 'cb') return this.names.constant(o.index[0].base, o.index[1], picked, this);
        const loaded = channels.map(c => this.load(o, c, kind)), stored = loaded[0][1], parts = loaded.map(([text]) => text);
        const heads = new Set(parts.map(p => p.slice(0, p.lastIndexOf('.'))));
        if (o.kind === 'v' && heads.size === 1 && parts.every(p => /^i\.\w+\.[xyzw]$/.test(p))) {
            return [`${[...heads][0]}.${parts.map(p => p.at(-1)).join('')}`, stored];
        }
        return [vector(stored === 'done' ? kind : stored, parts), stored];
    }

    source(o, channels, kind) {
        let [text, stored] = this.raw(o, channels, kind);
        if (stored !== 'done' && stored !== kind) text = `as${kind}(${text})`;
        if (o.absolute) text = `abs(${text})`;
        if (o.negate) text = `-${text}`;
        return o.negate || o.kind === 'l' && text.startsWith('-') ? `(${text})` : text;
    }

    store(o, text, kind, saturate = false) {
        if (o.kind === 'null') return;
        const channels = channelsOf(o), cast = (value, want) => want === kind ? value : `as${want}(${value})`;
        const mask = channels.length === 4 ? '' : `.${letters(channels)}`;
        if (kind === 'float' && saturate) text = `saturate(${text})`;
        if (o.kind === 'r') {
            const slot = o.index[0].base, whole = channels.map(c => this.webs.whole(o, c));
            if (new Set(whole).size > 1) {
                this.put(`{ ${kind}${channels.length} w = ${text};`);
                channels.forEach((c, i) => {
                    this.put(`${whole[i] ? 'n' : 'r'}${slot}.${XYZW[c]} = ${cast(`w.${XYZW[i]}`, whole[i] ? 'uint' : 'float')};`);
                });
                this.put('}');
            } else {
                this.put(`${whole[0] ? 'n' : 'r'}${slot}${mask} = ${cast(text, whole[0] ? 'uint' : 'float')};`);
            }
        } else if (o.kind === 'x') {
            this.put(`x${o.index[0].base}[${this.address(o.index[1])}]${mask} = ${cast(text, 'float')};`);
        } else if (o.kind === 'oDepth') {
            this.put(`o.depth = CLIP_DEPTH(${text});`);
        } else {
            this.output(o, text, kind, channels, cast);
        }
    }

    output(o, text, kind, channels, cast) {
        const rows = new Map();
        for (const c of channels) {
            const row = this.outputs[o.index[0].base + XYZW[c]];
            if (!rows.has(row)) rows.set(row, []);
            rows.get(row).push(c);
        }
        if (rows.size > 1) this.put(`{ ${kind}${channels.length} w = ${text};`);
        for (const [row, parts] of rows) {
            const own = channelsOf(row), mask = own.length > 1 ? `.${letters(parts.map(c => own.indexOf(c)))}` : '';
            const value = rows.size === 1 ? text : `w.${letters(parts.map(c => channels.indexOf(c)))}`;
            this.put(`o.${Translator.field(row)}${mask} = ${cast(value, TYPES[row.type])};`);
        }
        if (rows.size > 1) this.put('}');
    }

    moving(ops) {
        const [d] = ops;
        return d.kind === 'r' && !ops.some(o => o.negate || o.absolute) && channelsOf(d).every(c => this.webs.whole(d, c)) ? 'uint' : 'float';
    }

    condition({operands, control}) {
        return `${this.source(operands[0], [0], 'uint')} ${control >>> 7 & 1 ? '!=' : '=='} 0u`;
    }

    texture(t) {
        const slot = t.index[0].base;
        return [this.names.texture(slot), this.p.textures[slot]];
    }

    sampled(d, t, call, clear, size = 4) {
        const picked = channelsOf(d).map(c => t.swizzle[c]);
        call = this.names.sampled(this.texture(t)[0], call);
        if (size === 1) call = this.repeat(call, d);
        else call = `${call}.${letters(picked)}`;
        this.store(d, call, 'float', clear);
    }

    repeat(text, d) {
        const size = channelsOf(d).length;
        return size === 1 ? text : `(${text}).${'x'.repeat(size)}`;
    }

    run() {
        for (const i of this.p.code) this.translate(i);
        return this.lines;
    }

    open(line) {
        this.put(line);
        this.depth++;
    }

    close(line = '}') {
        this.depth--;
        this.put(line);
    }

    translate(i) {
        const {name, operands: ops, control} = i, clear = !!(control >>> 2 & 1);
        const channels = ops[0]?.mask != null ? channelsOf(ops[0]) : [];
        const sources = (kind, from = 1) => ops.slice(from).map(o => this.source(o, channels, kind));
        if (name in FLOAT) return this.store(ops[0], FLOAT[name](...sources('float')), 'float', clear);
        if (name in INTEGER) return this.store(ops[0], INTEGER[name][1](...sources(INTEGER[name][0])), INTEGER[name][0]);
        if (name in COMPARE) {
            const [kind, sign] = COMPARE[name], [a, b] = sources(kind), size = width(channels);
            const [ones, zero] = ['0xffffffffu', '0u'].map(x => size ? `(uint${size})${x}` : x);
            return this.store(ops[0], `(${a} ${sign} ${b}) ? ${ones} : ${zero}`, 'uint');
        }
        if (DOTS.includes(name)) {
            const [a, b] = ops.slice(1).map(o => this.source(o, range(Number(name[2])), 'float'));
            return this.store(ops[0], this.repeat(`dot(${a}, ${b})`, ops[0]), 'float', clear);
        }
        if (name.startsWith('sample') || name === 'gather4' || name === 'lod') return this.sample(i, clear);
        switch (name) {
            case 'nop':
                return;
            case 'imul':
            case 'umul': {
                if (ops[0].kind !== 'null') throw Error('high half of a product');
                const kind = name === 'imul' ? 'int' : 'uint';
                return this.store(ops[1], ops.slice(2).map(o => this.source(o, channelsOf(ops[1]), kind)).join(' * '), kind);
            }
            case 'udiv':
                return this.divide(ops);
            case 'itof':
            case 'utof':
                return this.store(ops[0], `(float${channels.length})(${sources(name === 'itof' ? 'int' : 'uint')})`, 'float', clear);
            case 'ftoi':
            case 'ftou': {
                const kind = name === 'ftoi' ? 'int' : 'uint';
                return this.store(ops[0], `(${kind}${channels.length})(${sources('float')})`, kind);
            }
            case 'f16tof32':
                return this.store(ops[0], `f16tof32(${sources('uint')})`, 'float');
            case 'mov': {
                const kind = this.moving(ops);
                return this.store(ops[0], sources(kind)[0], kind, clear);
            }
            case 'movc': {
                const kind = this.moving(ops), [a, b] = sources(kind, 2);
                return this.store(ops[0], `(${this.source(ops[1], channels, 'uint')} != 0u) ? ${a} : ${b}`, kind, clear);
            }
            case 'sincos':
                return this.sincos(ops, clear);
            case 'ld': {
                const [d, at, t] = ops, [texture, dimension] = this.texture(t), size = COORDINATES[dimension];
                const place = this.source(at, [...range(size), 3], 'int');
                return this.sampled(d, t, `${texture}.Load(${place}${this.offset(i, size)})`, clear);
            }
            case 'ld_raw':
            case 'ld_structured': {
                const [d, t] = [ops[0], ops.at(-1)], slot = t.index[0].base;
                let [place, extra] = ops.slice(1, -1).map(o => this.source(o, [0], 'uint'));
                if (name === 'ld_structured') place = `${place} * ${this.p.strides[`t${slot}`]}u + ${extra}`;
                return this.store(d, vector('uint', channels.map(c => this.names.load(slot, place, 4 * t.swizzle[c]))), 'uint');
            }
            case 'resinfo':
                return this.size(ops, control & 3);
            case 'countbits':
            case 'firstbit_lo':
            case 'ubfe':
            case 'ibfe':
            case 'bfi':
                return this.bits(name, ops);
            case 'if':
                return this.open(`if (${this.condition(i)}) {`);
            case 'else':
                this.depth--;
                return this.open('} else {');
            case 'endif':
            case 'endloop':
            case 'endswitch':
                return this.close();
            case 'loop':
                return this.open('[loop] while (true) {');
            case 'switch':
                return this.open(`switch (${this.source(ops[0], [0], 'int')}) {`);
            case 'case':
                return this.put(`case ${this.source(ops[0], [0], 'int').replace(/[()]/g, '')}:`);
            case 'default':
                return this.put('default:');
            case 'break':
            case 'continue':
                return this.put(`${name};`);
            case 'breakc':
            case 'continuec':
                return this.put(`if (${this.condition(i)}) ${name.slice(0, -1)};`);
            case 'discard':
                return this.put(`if (${this.condition(i)}) discard;`);
            case 'ret':
                return this.finish();
            case 'retc':
                this.open(`if (${this.condition(i)}) {`);
                this.finish();
                return this.close();
            default:
                throw Error(name);
        }
    }

    divide([quotient, rest, top, bottom]) {
        const both = quotient.kind !== 'null' && rest.kind !== 'null', channels = channelsOf(quotient.kind === 'null' ? rest : quotient);
        let [a, b] = [top, bottom].map(o => this.source(o, channels, 'uint'));
        if (both) {
            this.put(`{ uint${width(channels)} a = ${a}, b = ${b};`);
            [a, b] = ['a', 'b'];
        }
        this.store(quotient, `${a} / ${b}`, 'uint');
        this.store(rest, `${a} % ${b}`, 'uint');
        if (both) this.put('}');
    }

    sincos([sine, cosine, angle], clear) {
        const written = [[sine, 'sin'], [cosine, 'cos']].filter(([o]) => o.kind !== 'null');
        const channels = unique(written.flatMap(([o]) => channelsOf(o))).sort(), text = this.source(angle, channels, 'float');
        if (written.length === 1) return this.store(written[0][0], `${written[0][1]}(${text})`, 'float', clear);
        this.put(`{ float${channels.length} a = ${text};`);
        for (const [o, call] of written) {
            this.store(o, `${call}(a.${letters(channelsOf(o).map(c => channels.indexOf(c)))})`, 'float', clear);
        }
        this.put('}');
    }

    size([d, level, t], form) {
        const [texture, dimension] = this.texture(t), channels = channelsOf(d);
        if (dimension !== 'Texture2D' && dimension !== 'TextureCube') throw Error(`size of a ${dimension}`);
        this.put('{ float4 size = 0.0;');
        this.put(`    ${texture}.GetDimensions(${this.source(level, [0], 'uint')}, size.x, size.y, size.w);`);
        if (form === 1) this.put('    size.xy = 1.0 / size.xy;');
        const text = `size.${letters(channels.map(c => t.swizzle[c]))}`;
        if (form === 2) this.store(d, `(uint${channels.length})${text}`, 'uint');
        else this.store(d, text, 'float');
        this.put('}');
    }

    finish() {
        for (const row of this.p.outputs) {
            if (row.system === 1) this.put(`o.${Translator.field(row)} = CLIP_OUT(o.${Translator.field(row)});`);
        }
        this.put('return o;');
    }

    bits(name, ops) {
        const parts = channelsOf(ops[0]).map(channel => {
            const [a, b, c, d] = ops.slice(1).map(o => this.source(o, [channel], 'uint'));
            if (name === 'countbits') return `CountBits(${a})`;
            if (name === 'firstbit_lo') return `FirstBit(${a})`;
            if (name === 'ubfe') return `((${c} >> ${b}) & ((1u << ${a}) - 1u))`;
            if (name === 'ibfe') return `asuint(asint(${c} << (32u - ${a} - ${b})) >> asint(32u - ${a}))`;
            const mask = `(((1u << ${a}) - 1u) << ${b})`;
            return `(((${c} << ${b}) & ${mask}) | (${d} & ~${mask}))`;
        });
        this.store(ops[0], vector('uint', parts), 'uint');
    }

    offset(i, size) {
        return i.offset.some(Boolean) ? `, int${size}(${i.offset.slice(0, size).join(', ')})` : '';
    }

    sample(i, clear) {
        const {name, operands: ops} = i, [d, at, t, s] = ops, [texture, dimension] = this.texture(t), size = COORDINATES[dimension];
        const slot = s.index[0].base, sampler = this.names.sampler(slot, this.p.samplers[slot], texture);
        const place = `${sampler}, ${this.source(at, range(size), 'float')}`;
        const offset = this.offset(i, Math.min(size, dimension === 'Texture3D' ? 3 : 2));
        const extra = name !== 'sample_d' && ops[4] ? this.source(ops[4], [0], 'float') : '';
        const send = (call, count = 4) => this.sampled(d, t, `${texture}.${call}`, clear, count);
        if (name === 'sample') return send(`Sample(${place}${offset})`);
        if (name === 'sample_l') return send(`SampleLevel(${place}, ${extra}${offset})`);
        if (name === 'sample_b') return send(`SampleBias(${place}, ${extra}${offset})`);
        if (name === 'sample_c') return send(`SampleCmp(${place}, ${extra}${offset})`, 1);
        if (name === 'sample_c_lz') return send(`SampleCmpLevelZero(${place}, ${extra}${offset})`, 1);
        if (name !== 'sample_d') throw Error(name);
        const flat = range(dimension.startsWith('TextureCube') || dimension === 'Texture3D' ? 3 : 2);
        const [across, down] = ops.slice(4, 6).map(o => this.source(o, flat, 'float'));
        send(`SampleGrad(${place}, ${across}, ${down}${offset})`);
    }
}
