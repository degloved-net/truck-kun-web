#include <emscripten.h>
#include <stdint.h>
#include <string.h>

#define ZSTDLIB_VISIBLE static
#include "zstddeclib.inc"

EMSCRIPTEN_KEEPALIVE int WebData_Unpack(const void* source, int sourceSize, void* target, int targetSize)
{
	static ZSTD_DCtx* context;
	if (!context) context = ZSTD_createDCtx();
	size_t size = ZSTD_decompressDCtx(context, target, targetSize, source, sourceSize);
	return ZSTD_isError(size) ? -1 : (int)size;
}

typedef struct { uint64_t low, high; } Block;

static void put(Block* block, int* at, uint32_t value, int bits)
{
	uint64_t v = value & ((1u << bits) - 1);
	if (*at < 64)
	{
		block->low |= v << *at;
		if (*at + bits > 64) block->high |= v >> (64 - *at);
	}
	else
	{
		block->high |= v << (*at - 64);
	}
	*at += bits;
}

static void putWeights(Block* block, const uint8_t* weights, int count)
{
	for (int i = 0; i < count; i++)
	{
		int at = 126 - 2 * i;
		uint64_t w = (weights[i] >> 1 & 1) | (weights[i] & 1) << 1;
		if (at >= 64) block->high |= w << (at - 64);
		else block->low |= w << at;
	}
}

static uint8_t level48[256], value48[48], trits[243];

static void makeTables(void)
{
	for (int v = 0; v < 48; v++)
	{
		int bits = v & 15, d = v >> 4;
		int a = bits & 1 ? 0x1ff : 0, high = bits >> 1;
		int t = (d * 22 + (high << 6 | high)) ^ a;
		value48[v] = (a & 0x80) | t >> 2;
	}
	for (int i = 0; i < 256; i++)
	{
		int best = 999;
		for (int v = 0; v < 48; v++)
		{
			int off = i > value48[v] ? i - value48[v] : value48[v] - i;
			if (off < best) { best = off; level48[i] = v; }
		}
	}
	for (int t = 0; t < 256; t++)
	{
		int b[8], c, d[5];
		for (int i = 0; i < 8; i++) b[i] = t >> i & 1;
		if ((t >> 2 & 7) == 7)
		{
			c = (t >> 5 & 7) << 2 | (t & 3);
			d[4] = d[3] = 2;
		}
		else
		{
			c = t & 31;
			if ((t >> 5 & 3) == 3) { d[4] = 2; d[3] = b[7]; }
			else { d[4] = b[7]; d[3] = t >> 5 & 3; }
		}
		if ((c & 3) == 3) { d[2] = 2; d[1] = c >> 4 & 1; d[0] = (c >> 3 & 1) << 1 | ((c >> 2 & 1) & ~(c >> 3 & 1)); }
		else if ((c >> 2 & 3) == 3) { d[2] = 2; d[1] = 2; d[0] = c & 3; }
		else { d[2] = c >> 4 & 1; d[1] = c >> 2 & 3; d[0] = (c >> 1 & 1) << 1 | ((c & 1) & ~(c >> 1 & 1)); }
		int index = d[0] + 3 * (d[1] + 3 * (d[2] + 3 * (d[3] + 3 * d[4])));
		if (index < 243 && (d[3] || d[4] || t < 32)) trits[index] = t;
	}
}

static void putLevels(Block* block, int* at, const uint8_t* v)
{
	static const uint8_t widths[5] = { 2, 2, 1, 2, 1 };
	for (int start = 0; start < 8; start += 5)
	{
		int index = 0, count = start ? 3 : 5;
		for (int i = count - 1; i >= 0; i--) index = index * 3 + (v[start + i] >> 4);
		int t = trits[index];
		for (int i = 0; i < count; i++)
		{
			put(block, at, v[start + i], 4);
			put(block, at, t, widths[i]);
			t >>= widths[i];
		}
	}
}

static void expand565(int c, int* rgb)
{
	int r = c >> 11, g = c >> 5 & 63, b = c & 31;
	rgb[0] = r << 3 | r >> 2; rgb[1] = g << 2 | g >> 4; rgb[2] = b << 3 | b >> 2;
}

static void readColor(const uint8_t* s, int ends[2][3], uint8_t* where)
{
	uint32_t indices = s[4] | s[5] << 8 | s[6] << 16 | (uint32_t)s[7] << 24;
	static const uint8_t four[4] = { 0, 3, 1, 2 };
	expand565(s[0] | s[1] << 8, ends[0]);
	expand565(s[2] | s[3] << 8, ends[1]);
	for (int i = 0; i < 16; i++) where[i] = four[indices >> 2 * i & 3];
}

static void readAlpha(const uint8_t* s, int* alpha)
{
	int a[8] = { s[0], s[1] };
	uint64_t indices = 0;
	for (int i = 0; i < 6; i++) indices |= (uint64_t)s[2 + i] << 8 * i;
	if (a[0] > a[1]) for (int i = 1; i < 7; i++) a[i + 1] = ((7 - i) * a[0] + i * a[1]) / 7;
	else
	{
		for (int i = 1; i < 5; i++) a[i + 1] = ((5 - i) * a[0] + i * a[1]) / 5;
		a[6] = 0; a[7] = 255;
	}
	for (int i = 0; i < 16; i++) alpha[i] = a[indices >> 3 * i & 7];
}

static void writeBlock(uint8_t* target, int ends[2][3], uint8_t* where, const int* alpha)
{
	Block block = { 0, 0 };
	uint8_t weights[32];
	int at = 0, low = 255, high = 0;
	for (int i = 0; i < 16; i++) { if (alpha[i] < low) low = alpha[i]; if (alpha[i] > high) high = alpha[i]; }
	int flat = low == high;
	uint8_t v[8];
	for (int i = 0; i < 3; i++) { v[2 * i] = ends[0][i]; v[2 * i + 1] = ends[1][i]; }
	v[6] = low; v[7] = high;
	if (!flat) for (int i = 0; i < 8; i++) v[i] = level48[v[i]];
	#define END(i) (flat ? v[i] : value48[v[i]])
	int flip = END(1) + END(3) + END(5) < END(0) + END(2) + END(4);
	if (flip) for (int i = 0; i < 6; i += 2) { uint8_t t = v[i]; v[i] = v[i + 1]; v[i + 1] = t; }
	if (flip && !flat) { uint8_t t = v[6]; v[6] = v[7]; v[7] = t; }
	int a0 = END(6), a1 = END(7);
	for (int i = 0; i < 16; i++)
	{
		int w = flip ? 3 - where[i] : where[i];
		if (flat) { weights[i] = w; continue; }
		int d = a1 - a0, aw = d ? (6 * (alpha[i] - a0) + d) / (2 * d) : 0;
		weights[2 * i] = w;
		weights[2 * i + 1] = aw < 0 ? 0 : aw > 3 ? 3 : aw;
	}
	put(&block, &at, flat ? 0x42 : 0x442, 11);
	put(&block, &at, 0, 2);
	put(&block, &at, flat && low == 255 ? 8 : 12, 4);
	if (flat) for (int i = 0; i < (low == 255 ? 6 : 8); i++) put(&block, &at, v[i], 8);
	else
	{
		putLevels(&block, &at, v);
		at = 62;
		put(&block, &at, 3, 2);
	}
	putWeights(&block, weights, flat ? 16 : 32);
	memcpy(target, &block, 16);
}

EMSCRIPTEN_KEEPALIVE void WebData_ToAstc(const uint8_t* source, uint8_t* target, int blocks, int hasAlpha)
{
	if (!trits[242]) makeTables();
	for (; blocks--; source += hasAlpha ? 16 : 8, target += 16)
	{
		int ends[2][3], alpha[16];
		uint8_t where[16];
		readColor(source + (hasAlpha ? 8 : 0), ends, where);
		if (hasAlpha) readAlpha(source, alpha);
		else for (int i = 0; i < 16; i++) alpha[i] = 255;
		writeBlock(target, ends, where, alpha);
	}
}

EMSCRIPTEN_KEEPALIVE void WebData_ToPixels(const uint8_t* source, uint8_t* target, int width, int height, int hasAlpha)
{
	for (int y = 0; y < height; y += 4)
	{
		for (int x = 0; x < width; x += 4, source += hasAlpha ? 16 : 8)
		{
			int ends[2][3], alpha[16];
			uint8_t where[16];
			readColor(source + (hasAlpha ? 8 : 0), ends, where);
			if (hasAlpha) readAlpha(source, alpha);
			for (int i = 0; i < 16; i++)
			{
				if (x + i % 4 >= width || y + i / 4 >= height) continue;
				uint8_t* pixel = target + 4 * ((y + i / 4) * width + x + i % 4);
				for (int c = 0; c < 3; c++) pixel[c] = ((3 - where[i]) * ends[0][c] + where[i] * ends[1][c]) / 3;
				pixel[3] = hasAlpha ? alpha[i] : 255;
			}
		}
	}
}
