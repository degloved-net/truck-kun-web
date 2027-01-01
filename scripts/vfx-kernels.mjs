import {COMPARE, Program, Translator, Webs, XYZW, channelsOf, number, range} from './dxbc.mjs';

export const INSTANCING = [1, 1, 1, 0];

const FLOAT = {
    add: (a, b) => `${a} + ${b}`, mul: (a, b) => `${a} * ${b}`, div: (a, b) => `${a} / ${b}`, mad: (a, b, c) => `${a} * ${b} + ${c}`,
    min: (a, b) => `Mathf.Min(${a}, ${b})`, max: (a, b) => `Mathf.Max(${a}, ${b})`, exp: a => `Mathf.Pow(2f, ${a})`,
    log: a => `Mathf.Log(${a}, 2f)`, frc: a => `Frac(${a})`, rsq: a => `1f / Mathf.Sqrt(${a})`, sqrt: a => `Mathf.Sqrt(${a})`,
    rcp: a => `1f / ${a}`, round_ni: a => `Mathf.Floor(${a})`, round_pi: a => `Mathf.Ceil(${a})`,
};
const INTEGER = {
    iadd: (a, b) => `${a} + ${b}`, imad: (a, b, c) => `${a} * ${b} + ${c}`, umad: (a, b, c) => `${a} * ${b} + ${c}`,
    umax: (a, b) => `Math.Max(${a}, ${b})`, umin: (a, b) => `Math.Min(${a}, ${b})`, and: (a, b) => `${a} & ${b}`,
    or: (a, b) => `${a} | ${b}`, xor: (a, b) => `${a} ^ ${b}`, not: a => `~${a}`, ishl: (a, b) => `${a} << (int)${b}`,
    ushr: (a, b) => `${a} >> (int)${b}`, bfi: (a, b, c, d) => `Insert(${a}, ${b}, ${c}, ${d})`,
};
const SIGNED = {
    imax: (a, b) => `Math.Max(${a}, ${b})`, imin: (a, b) => `Math.Min(${a}, ${b})`, ishr: (a, b) => `${a} >> ${b}`, ineg: a => `-${a}`,
};

function fold(all, left, sign, right) {
    const a = Number(left), b = Number(right);
    if (sign === '<') return String(a < b);
    return `${(sign === '+' ? a + b : Math.imul(a, b)) >>> 0}u`;
}

const title = kind => kind[0].toUpperCase() + kind.slice(1);

export class Kernel {
    constructor(name, asset, place) {
        const {variantIndices, uniqueVariants} = asset.variants[0].kernels[0];
        const chosen = uniqueVariants[Number(variantIndices.find(v => '' in v)[''])], code = Buffer.from(chosen.code, 'hex');
        this.name = name;
        this.program = new Program(code.subarray(code.indexOf('DXBC')));
        const placed = (kind, buffers) => buffers.map(b => [kind + Number(b.bindPoint), place(b.name)]);
        this.buffers = Object.fromEntries([...placed('t', chosen.inBuffers), ...placed('u', chosen.outBuffers)]);
        this.constants = Object.fromEntries(chosen.cbs.map(b => [b.bindPoint, b.name]));
        Object.assign(this, {webs: new Webs(this.program.code), lines: [], depth: 2, used: new Set()});
    }

    put(line) {
        line = line.replace(/(?<== )(\d+)u ([+*<]) (\d+)u(?=;| \?)/g, fold);
        line = line.replace(/(?<== )(\w+) \? uint\.MaxValue : 0u/g, (all, test) => ({true: 'uint.MaxValue', false: '0u'})[test] ?? all);
        this.lines.push('\t'.repeat(this.depth) + line);
    }

    register(o, c, channel = c) {
        const whole = this.webs.whole(o, channel);
        return [whole, `${whole ? 'n' : 'r'}${o.index[0].base}${XYZW[c]}`];
    }

    stored(o, channel) {
        const c = o.swizzle[channel];
        if (o.kind === 'r') {
            const [whole, text] = this.register(o, c, channel);
            this.used.add(text);
            return [text, whole ? 'uint' : 'float'];
        }
        if (o.kind === 'icb') {
            const {base, relative} = o.index[0];
            return [`table${this.name}[(${this.read(relative, 0, 'uint')} + ${base}) * 4 + ${c}]`, 'float'];
        }
        if (o.kind === 'cb') return Kernel.constant(this.constants[o.index[0].base], o.index[1].base * 16 + c * 4);
        if (o.kind === 'group' || o.kind === 'thread') return [c === 0 ? o.kind : '0u', 'uint'];
        throw Error(o.kind);
    }

    read(o, channel, kind) {
        if (o.kind === 'l') {
            const word = o.value[channel], text = number(word);
            if (kind === 'float') return text[0] === '-' ? `(${text}f)` : `${text}f`;
            return kind === 'uint' ? `${word}u` : String(word | 0);
        }
        let [text, stored] = this.stored(o, channel);
        if (kind === 'float') {
            if (stored !== 'float') text = `AsFloat(${text})`;
            if (o.absolute) text = `Mathf.Abs(${text})`;
            return o.negate ? `(-${text})` : text;
        }
        if (stored !== 'uint') text = `AsUint(${text})`;
        if (kind === 'int') return o.negate ? `(-(int)${text})` : `(int)${text}`;
        return o.negate ? `(0u - ${text})` : text;
    }

    static constant(buffer, at) {
        if (buffer === '$Globals' && at >= 336 && at < 348) return [`eye.${'xyz'[(at - 336) / 4]}`, 'float'];
        if (at === 0) return ['65535u', 'uint'];
        return [`${at >= 16 && at < 32 ? INSTANCING[at / 4 - 4] : 0}u`, 'uint'];
    }

    write(o, values, kind, clear = false) {
        const channels = channelsOf(o), targets = [], sources = [];
        channels.forEach((c, i) => {
            const [whole, name] = this.register(o, c), want = whole ? 'uint' : 'float';
            const value = clear ? `Mathf.Clamp01(${values[i]})` : values[i];
            this.used.add(name);
            targets.push(name);
            sources.push(want === kind ? value : `As${title(want)}(${value})`);
        });
        const later = targets.some((name, n) => sources.slice(n + 1).join(' ').match(/\b[rn]\d+[xyzw]\b/g)?.includes(name));
        const moves = targets.map((name, i) => `${name} = ${later ? `t${channels[i]}` : sources[i]};`);
        if (!later) return this.put(moves.join(' '));
        this.put(`{ ${[...channels.map((c, i) => `var t${c} = ${sources[i]};`), ...moves].join(' ')} }`);
    }

    cell(o, place) {
        const key = o.kind + o.index[0].base, start = this.buffers[key], stride = this.program.strides[key];
        if (!stride) return `(${place[0]} >> 2) + ${start}u`;
        return `${place[0]}${stride === 4 ? '' : ` * ${stride >> 2}u`}${place[1] === '0u' ? '' : ` + (${place[1]} >> 2)`} + ${start}u`;
    }

    compile() {
        for (const i of this.program.code) this.translate(i);
        const lines = [`\tstatic void ${this.name}(uint[] data, uint group, uint thread, Vector3 eye, Vector4[] curves)`, '\t{'];
        for (const [letter, kind] of [['r', 'float'], ['n', 'uint']]) {
            const names = [...this.used].filter(u => u[0] === letter);
            names.sort((a, b) => a.slice(1, -1) - b.slice(1, -1) || (a.at(-1) < b.at(-1) ? -1 : 1));
            if (names.length) lines.push(`\t\t${kind} ${names.map(n => `${n} = 0`).join(', ')};`);
        }
        if (this.program.table.length) {
            const words = this.program.table.flat().map(word => `${number(word)}f`).join(', ');
            lines.unshift(`\tstatic readonly float[] table${this.name} = { ${words} };\n`);
        }
        return [...lines, ...this.lines, '\t}'].join('\n');
    }

    translate(i) {
        const {name, operands: ops, control} = i, clear = !!(control >>> 2 & 1);
        const channels = ops[0]?.mask != null && ops[0].kind !== 'null' ? channelsOf(ops[0]) : [];
        const every = (form, kind) => channels.map(c => form(...ops.slice(1).map(o => this.read(o, c, kind))));
        const pairs = (o, sign) => channelsOf(o).map(c => `${this.read(ops[2], c, 'uint')} ${sign} ${this.read(ops[3], c, 'uint')}`);
        if (name in FLOAT) return this.write(ops[0], every(FLOAT[name], 'float'), 'float', clear);
        if (name in INTEGER) return this.write(ops[0], every(INTEGER[name], 'uint'), 'uint');
        if (name in SIGNED) return this.write(ops[0], every(SIGNED[name], 'int').map(a => `(uint)(${a})`), 'uint');
        if (name in COMPARE) {
            const [kind, sign] = COMPARE[name];
            return this.write(ops[0], every((a, b) => `${a} ${sign} ${b} ? uint.MaxValue : 0u`, kind), 'uint');
        }
        switch (name) {
            case 'nop':
                return;
            case 'dp2':
            case 'dp3':
            case 'dp4': {
                if (channels.length > 1) throw Error(name);
                const parts = range(Number(name[2])).map(c => `${this.read(ops[1], c, 'float')} * ${this.read(ops[2], c, 'float')}`);
                return this.write(ops[0], [parts.join(' + ')], 'float', clear);
            }
            case 'imul':
            case 'umul':
                if (ops[0].kind !== 'null') throw Error('high half of a product');
                return this.write(ops[1], pairs(ops[1], '*'), 'uint');
            case 'udiv': {
                const [quotient, rest] = ops;
                if (quotient.kind !== 'null' && rest.kind !== 'null') throw Error('both halves of a division');
                return quotient.kind === 'null' ? this.write(rest, pairs(rest, '%'), 'uint') : this.write(quotient, pairs(quotient, '/'), 'uint');
            }
            case 'itof':
                return this.write(ops[0], every(a => `(float)(${a})`, 'int'), 'float', clear);
            case 'utof':
                return this.write(ops[0], every(a => `(float)${a}`, 'uint'), 'float', clear);
            case 'ftoi':
                return this.write(ops[0], every(a => `(uint)(int)${a}`, 'float'), 'uint');
            case 'ftou':
                return this.write(ops[0], every(a => `ToUint(${a})`, 'float'), 'uint');
            case 'f16tof32':
                return this.write(ops[0], every(a => `Mathf.HalfToFloat((ushort)${a})`, 'uint'), 'float');
            case 'mov':
            case 'movc':
                return this.move(i, channels, clear);
            case 'sincos':
                return this.sincos(ops, clear);
            case 'ld_raw':
            case 'ld_structured': {
                const t = ops.at(-1), at = this.cell(t, ops.slice(1, -1).map(o => this.read(o, 0, 'uint')));
                return this.write(ops[0], channels.map(c => `data[${at}${t.swizzle[c] ? ` + ${t.swizzle[c]}u` : ''}]`), 'uint');
            }
            case 'store_raw':
            case 'store_structured': {
                const value = ops.at(-1), at = this.cell(ops[0], ops.slice(1, -1).map(o => this.read(o, 0, 'uint')));
                return channels.forEach((c, n) => {
                    const whole = value.kind !== 'r' || this.register(value, value.swizzle[c], c)[0];
                    const text = this.read(value, c, whole ? 'uint' : 'float');
                    this.put(`data[${at}${n ? ` + ${n}u` : ''}] = ${whole ? text : `AsUint(${text})`};`);
                });
            }
            case 'atomic_iadd':
            case 'atomic_umin':
            case 'atomic_umax':
            case 'imm_atomic_iadd':
                return this.atomic(name, ops);
            case 'sample_l': {
                const [d, at, t] = ops;
                this.put('{');
                this.put(`Vector4 s = Sample(curves, ${this.read(at, 0, 'float')}, ${this.read(at, 1, 'float')});`);
                this.write(d, channels.map(c => `s.${XYZW[t.swizzle[c]]}`), 'float', clear);
                return this.put('}');
            }
            case 'if':
                return this.open(`if (${this.condition(i)})`);
            case 'else':
                this.close();
                return this.open('else');
            case 'loop':
                return this.open('while (true)');
            case 'switch':
                return this.open(`switch (${this.read(ops[0], 0, 'uint')})`);
            case 'endswitch':
                if (this.lines.at(-1).trim() !== 'break;') this.put('break;');
                return this.close();
            case 'endif':
            case 'endloop':
                return this.close();
            case 'case':
                return this.put(`case ${this.read(ops[0], 0, 'uint')}:`);
            case 'default':
                return this.put('default:');
            case 'break':
            case 'continue':
                return this.put(`${name};`);
            case 'breakc':
            case 'continuec':
                return this.put(`if (${this.condition(i)}) ${name.slice(0, -1)};`);
            case 'ret':
                return this.put('return;');
            case 'retc':
                return this.put(`if (${this.condition(i)}) return;`);
            default:
                throw Error(name);
        }
    }

    move({name, operands: ops}, channels, clear) {
        const plain = !clear && !ops.some(o => o.negate || o.absolute);
        const kinds = channels.map(c => plain && this.register(ops[0], c)[0] ? 'uint' : 'float'), mixed = new Set(kinds).size > 1;
        const values = channels.map((c, i) => {
            const test = name === 'movc' ? `${this.read(ops[1], c, 'uint')} != 0 ? ` : '';
            const text = test + ops.slice(test ? 2 : 1).map(o => this.read(o, c, kinds[i])).join(' : ');
            return mixed && kinds[i] === 'uint' ? `AsFloat(${text})` : text;
        });
        this.write(ops[0], values, mixed ? 'float' : kinds[0], clear);
    }

    sincos([sine, cosine, angle], clear) {
        const written = [[sine, 'Sin'], [cosine, 'Cos']].filter(([o]) => o.kind !== 'null');
        if (written.length === 1) {
            const [[o, call]] = written;
            return this.write(o, channelsOf(o).map(c => `Mathf.${call}(${this.read(angle, c, 'float')})`), 'float', clear);
        }
        this.put('{');
        for (const c of [...new Set(written.flatMap(([o]) => channelsOf(o)))].sort()) this.put(`float a${c} = ${this.read(angle, c, 'float')};`);
        for (const [o, call] of written) this.write(o, channelsOf(o).map(c => `Mathf.${call}(a${c})`), 'float', clear);
        this.put('}');
    }

    atomic(name, ops) {
        const [u, place, last] = ops.slice(-3), at = this.cell(u, [0, 1].map(c => this.read(place, c, 'uint'))), value = this.read(last, 0, 'uint');
        if (name === 'atomic_iadd') return this.put(`data[${at}] += ${value};`);
        if (name !== 'imm_atomic_iadd') return this.put(`data[${at}] = Math.${name.endsWith('umin') ? 'Min' : 'Max'}(data[${at}], ${value});`);
        this.put('{');
        this.put(`uint at = ${at};`);
        this.put('uint old = data[at];');
        this.put(`data[at] = old + ${value};`);
        this.write(ops[0], ['old'], 'uint');
        this.put('}');
    }

    condition(i) {
        return `${this.read(i.operands[0], 0, 'uint')} ${i.control >>> 7 & 1 ? '!=' : '=='} 0`;
    }

    open(line) {
        this.put(line);
        this.put('{');
        this.depth++;
    }

    close() {
        this.depth--;
        this.put('}');
    }
}

const HELPERS = `	static float AsFloat(uint x) => BitConverter.Int32BitsToSingle((int)x);

	static uint AsUint(float x) => (uint)BitConverter.SingleToInt32Bits(x);

	static float Frac(float x) => x - Mathf.Floor(x);

	static uint ToUint(float x) => x > 0f ? (uint)x : 0u;

	static uint Insert(uint width, uint offset, uint value, uint into)
	{
		uint mask = ((1u << (int)width) - 1u) << (int)offset;
		return ((value << (int)offset) & mask) | (into & ~mask);
	}

	static Vector4 Sample(Vector4[] curves, float u, float v)
	{
		int row = (int)(v * (curves.Length / 128)) * 128;
		float x = u * 128f - 0.5f;
		int left = Mathf.FloorToInt(x);
		return Vector4.LerpUnclamped(curves[row + (left & 127)], curves[row + (left + 1 & 127)], x - left);
	}
`;

export function kernelClass(kernels) {
    const calls = Object.keys(kernels).map((name, n) => `\t\t\t\tcase ${n}: ${name}(data, group, thread, eye, curves); break;`);
    return `using System;
using UnityEngine;

public static class WebVfxKernels
{
	public static void Run(int kernel, int threads, uint[] data, Vector3 eye, Vector4[] curves)
	{
		for (uint i = 0; i < threads; i++)
		{
			uint group = i >> 6, thread = i & 63;
			switch (kernel)
			{
${calls.join('\n')}
			}
		}
	}

${HELPERS}
${Object.values(kernels).join('\n\n')}
}
`;
}
