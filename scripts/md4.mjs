const ROUNDS = [
    [(x, y, z) => x & y | ~x & z, 0, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], [3, 7, 11, 19]],
    [(x, y, z) => x & y | x & z | y & z, 0x5a827999, [0, 4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15], [3, 5, 9, 13]],
    [(x, y, z) => x ^ y ^ z, 0x6ed9eba1, [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15], [3, 9, 11, 15]],
];

export function md4(text) {
    const data = Buffer.from(text), padded = Buffer.alloc((data.length + 8 >> 6) + 1 << 6), out = Buffer.alloc(16);
    let state = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
    data.copy(padded);
    padded[data.length] = 0x80;
    padded.writeUInt32LE(data.length * 8, padded.length - 8);
    for (let start = 0; start < padded.length; start += 64) {
        let [a, b, c, d] = state;
        for (const [mix, constant, order, shifts] of ROUNDS) {
            order.forEach((word, i) => {
                const x = a + mix(b, c, d) + padded.readUInt32LE(start + 4 * word) + constant | 0, shift = shifts[i % 4];
                [a, b, c, d] = [d, x << shift | x >>> 32 - shift, b, c];
            });
        }
        state = [a, b, c, d].map((x, i) => x + state[i] >>> 0);
    }
    state.forEach((x, i) => out.writeUInt32LE(x, 4 * i));
    return out;
}
