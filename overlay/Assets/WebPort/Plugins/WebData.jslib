mergeInto(LibraryManager.library, {
	$packed__deps: ['$FS', '$GL', '$textures', 'WebData_Unpack', 'malloc', 'free'],
	$packed__postset: 'packed.start();',
	$packed: {
		PAGE: 7168,
		cache: [],
		images: [],

		start: function () {
			if (!Module.gameFiles) return;
			Module.preRun = Module.preRun || [];
			Module.preRun.push(function () {
				addRunDependency('gameFiles');
				Module.gameFiles.then(function (bytes) {
					packed.mount(bytes);
					removeRunDependency('gameFiles');
				}, function (error) { Module.startupErrorHandler ? Module.startupErrorHandler(error) : abort(error); });
			});
			var create = GL.createContext;
			GL.createContext = function () {
				var handle = create.apply(GL, arguments);
				if (handle && GL.contexts[handle].version >= 2) textures.patch(GL.contexts[handle].GLctx);
				return handle;
			};
		},

		mount: function (bytes) {
			var size = new DataView(bytes.buffer).getUint32(0, true), at = 4 + size;
			var files = JSON.parse(new TextDecoder().decode(bytes.subarray(4, at)));
			for (var path in files) {
				var start = 0, chunks = files[path].map(function (c) {
					var chunk = { start: start, end: start + c[0], bytes: bytes.subarray(at, at + c[1]) };
					if (c.length > 2) chunk.image = { start: start - c[2], end: start + c[0] + c[3] };
					if (c.length > 4) chunk.small = { width: c[4], height: c[5], levels: c[6], block: c[7] };
					start += c[0];
					at += c[1];
					return chunk;
				});
				packed.add('/' + path, chunks, start);
			}
		},

		add: function (path, chunks, size) {
			var folder = path.slice(0, path.lastIndexOf('/')) || '/', name = path.slice(folder.length).replace('/', '');
			FS.createPath('/', folder, true, true);
			var node = FS.createFile(folder, name, {}, true, false);
			node.usedBytes = size;
			node.stream_ops = {
				llseek: function (stream, offset, whence) {
					return offset + (whence === 1 ? stream.position : whence === 2 ? size : 0);
				},
				read: function (stream, buffer, offset, length, position) {
					length = Math.max(0, Math.min(length, size - position));
					if (buffer.buffer === HEAPU8.buffer) packed.read(chunks, position, length, offset, true);
					else {
						var copy = _malloc(length);
						packed.read(chunks, position, length, copy);
						buffer.set(HEAPU8.subarray(copy >>> 0, (copy >>> 0) + length), offset);
						_free(copy);
					}
					return length;
				}
			};
		},

		find: function (chunks, position) {
			var low = 0, high = chunks.length - 1;
			while (low < high) {
				var middle = (low + high + 1) >> 1;
				if (chunks[middle].start <= position) low = middle; else high = middle - 1;
			}
			return low;
		},

		read: function (chunks, position, length, target, lazy) {
			target >>>= 0;
			for (var i = packed.find(chunks, position); length > 0; i++) {
				var chunk = chunks[i], n = Math.min(length, chunk.end - position);
				if (n < chunk.end - chunk.start) {
					var from = packed.cached(chunk) + position - chunk.start;
					HEAPU8.copyWithin(target, from, from + n);
				}
				else if (lazy && chunk.image) packed.remember(chunks, chunk, target);
				else packed.unpack(chunk, target);
				position += n; target += n; length -= n;
			}
		},

		unpack: function (chunk, target) {
			if (chunk.small) throw new Error('a smaller texture was read as a file');
			packed.inflate(chunk.bytes, target, chunk.end - chunk.start);
		},

		inflate: function (bytes, target, size) {
			var source = _malloc(bytes.length) >>> 0;
			HEAPU8.set(bytes, source);
			if (_WebData_Unpack(source, bytes.length, target, size) !== size) throw new Error('the game files are damaged');
			_free(source);
		},

		cached: function (chunk) {
			var i = packed.cache.findIndex(function (c) { return c.chunk === chunk; }), entry;
			if (i >= 0) entry = packed.cache.splice(i, 1)[0];
			else {
				var size = chunk.end - chunk.start;
				if (packed.cache.length >= 8) _free(packed.cache.pop().at);
				entry = { chunk: chunk, at: _malloc(size) >>> 0 };
				packed.unpack(chunk, entry.at);
			}
			packed.cache.unshift(entry);
			return entry.at;
		},

		MARK: 0x5ec7ed0f,

		remember: function (chunks, chunk, target) {
			var end = target + chunk.end - chunk.start, marks = [];
			var offset = chunk.start - target, first = chunk.image.start - offset, last = chunk.image.end - offset;
			packed.images = packed.images.filter(function (m) { return m.end <= first || m.start >= last; });
			for (var at = (target + 3) & ~3; at >>> 0 < end - 4; at += 1 << 17) {
				HEAPU32[at >>> 2] = packed.MARK;
				marks.push(at >>> 0);
			}
			packed.images.push({ start: first, end: last, chunks: chunks, small: chunk.small && chunk, offset: offset, marks: marks });
		},

		source: function (address, length) {
			address >>>= 0;
			for (var i = packed.images.length - 1; i >= 0; i--) {
				var m = packed.images[i];
				if (address >= m.end || address + length <= m.start) continue;
				if (!m.marks.every(function (at) { return HEAPU32[at >>> 2] === packed.MARK; })) {
					packed.images.splice(i, 1);
					continue;
				}
				return { chunks: m.chunks, small: m.small, position: address + m.offset };
			}
			return null;
		}
	},

	$textures__deps: ['$GL', 'WebData_ToAstc', 'WebData_ToPixels', 'malloc', 'free'],
	$textures: {
		DXT: {
			0x83F0: [8, 0x93B0], 0x83F1: [8, 0x93B0], 0x83F3: [16, 0x93B0],
			0x8C4C: [8, 0x93D0], 0x8C4D: [8, 0x93D0], 0x8C4F: [16, 0x93D0]
		},
		KEEP: 60000,
		budget: Infinity,
		convert: '',
		small: false,
		unit: 0,
		bound: [],
		filled: null,
		changed: false,
		now: 0,

		patch: function (gl) {
			var real = {}, rowLength = 0;
			textures.filled = new Set();
			function wrap(name, make) {
				real[name] = gl[name].bind(gl);
				gl[name] = make(real[name]);
			}
			function current(target) { return target === gl.TEXTURE_2D ? textures.bound[textures.unit] : null; }
			function settle(target) {
				var texture = current(target);
				if (texture) { fill(texture); texture.origin = null; }
			}
			function address(data, offset) { return data.byteOffset + (offset || 0) * data.BYTES_PER_ELEMENT; }

			function stored(format) {
				if (!textures.DXT[format] || !textures.convert) return format;
				return textures.convert === 'astc' ? textures.DXT[format][1] : format >= 0x8C4C ? gl.SRGB8_ALPHA8 : gl.RGBA8;
			}

			function upload(format, u, at) {
				if (!textures.DXT[format]) {
					var kind = format === gl.SRGB8 || format === gl.RGB8 ? gl.RGB : gl.RGBA;
					real.texSubImage2D(gl.TEXTURE_2D, u.level, u.x, u.y, u.width, u.height, kind, gl.UNSIGNED_BYTE, HEAPU8.subarray(at, at + u.size));
				} else if (!textures.convert) {
					real.compressedTexSubImage2D(gl.TEXTURE_2D, u.level, u.x, u.y, u.width, u.height, format, HEAPU8.subarray(at, at + u.size));
				} else {
					var block = textures.DXT[format][0], count = u.size / block, astc = textures.convert === 'astc';
					var size = astc ? count * 16 : u.width * u.height * 4, converted = _malloc(size) >>> 0;
					if (astc) _WebData_ToAstc(at, converted, count, +(block === 16));
					else _WebData_ToPixels(at, converted, u.width, u.height, +(block === 16));
					var pixels = HEAPU8.subarray(converted, converted + size);
					if (astc) real.compressedTexSubImage2D(gl.TEXTURE_2D, u.level, u.x, u.y, u.width, u.height, stored(format), pixels);
					else real.texSubImage2D(gl.TEXTURE_2D, u.level, u.x, u.y, u.width, u.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
					_free(converted);
				}
			}

			function uploadSmall(chunk, format) {
				var small = chunk.small, uploads = [], size = 0;
				var bright = format === gl.SRGB8 || format === gl.SRGB8_ALPHA8 || format >= 0x8C4C && format <= 0x8C4F;
				format = (bright ? 0x8C4C : 0x83F0) + (small.block === 8 ? 1 : 3);
				for (var level = 0; level < small.levels; level++) {
					var width = Math.max(1, small.width >> level), height = Math.max(1, small.height >> level);
					var bytes = Math.ceil(width / 4) * Math.ceil(height / 4) * small.block;
					uploads.push({ level: level, x: 0, y: 0, width: width, height: height, position: size, size: bytes });
					size += bytes;
				}
				var pixels = _malloc(size) >>> 0;
				packed.inflate(chunk.bytes, pixels, size);
				real.texStorage2D(gl.TEXTURE_2D, small.levels, stored(format), small.width, small.height);
				uploads.forEach(function (u) { upload(format, u, pixels + u.position); });
				_free(pixels);
				return size;
			}

			function uploadAll(t) {
				real.texStorage2D(gl.TEXTURE_2D, t.levels, stored(t.format), t.width, t.height);
				if (!t.uploads.length) return 0;
				var start = Math.min.apply(null, t.uploads.map(function (u) { return u.position; }));
				var end = Math.max.apply(null, t.uploads.map(function (u) { return u.position + u.size; }));
				var pixels = _malloc(end - start) >>> 0;
				packed.read(t.chunks, start, end - start, pixels);
				t.uploads.forEach(function (u) { upload(t.format, u, pixels + u.position - start); });
				_free(pixels);
				return end - start;
			}

			function fill(texture) {
				var t = texture.waiting;
				if (!t) return;
				texture.waiting = null;
				if (rowLength) real.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
				real.bindTexture(gl.TEXTURE_2D, texture);
				t.size = t.small ? uploadSmall(t.small, t.format) : uploadAll(t);
				if (t.size) {
					texture.origin = t;
					textures.filled.add(texture);
				}
				real.bindTexture(gl.TEXTURE_2D, textures.bound[textures.unit] || null);
				if (rowLength) real.pixelStorei(gl.UNPACK_ROW_LENGTH, rowLength);
			}

			function empty(texture) {
				var fresh = gl.createTexture();
				fresh.name = texture.name;
				fresh.waiting = texture.origin;
				fresh.settings = texture.settings;
				GL.textures[texture.name] = fresh;
				real.bindTexture(gl.TEXTURE_2D, fresh);
				for (var name in fresh.settings) gl.texParameterf(gl.TEXTURE_2D, +name, fresh.settings[name]);
				real.bindTexture(gl.TEXTURE_2D, textures.bound[textures.unit] || null);
				gl.deleteTexture(texture);
			}

			wrap('activeTexture', function (call) { return function (unit) { textures.unit = unit - gl.TEXTURE0; call(unit); }; });
			wrap('bindTexture', function (call) {
				return function (target, texture) {
					if (target === gl.TEXTURE_2D) {
						textures.bound[textures.unit] = texture;
						if (texture) {
							texture.usedAt = textures.now;
							if (texture.waiting) textures.changed = true;
						}
					}
					call(target, texture);
				};
			});
			wrap('deleteTexture', function (call) {
				return function (texture) {
					textures.filled.delete(texture);
					for (var i = 0; i < textures.bound.length; i++) if (textures.bound[i] === texture) textures.bound[i] = null;
					call(texture);
				};
			});
			wrap('texStorage2D', function (call) {
				return function (target, levels, format, width, height) {
					var texture = current(target);
					if (texture) texture.waiting = { levels: levels, format: format, width: width, height: height, uploads: [], chunks: null, small: null };
					else call(target, levels, format, width, height);
				};
			});
			function later(target, level, x, y, width, height, at, size) {
				var texture = current(target), from = packed.source(at, size);
				if (from && texture && texture.waiting && (!texture.waiting.chunks || texture.waiting.chunks === from.chunks)) {
					texture.waiting.chunks = from.chunks;
					texture.waiting.small = from.small;
					texture.waiting.uploads.push({ level: level, x: x, y: y, width: width, height: height, position: from.position, size: size });
					textures.changed = true;
					return true;
				}
				if (from && from.small) return true;
				if (from) packed.read(from.chunks, from.position, size, at);
				settle(target);
				return false;
			}
			wrap('texSubImage2D', function (call) {
				return function (target, level, x, y, width, height, format, type, data, offset) {
					var size = { [gl.RGBA]: 4, [gl.RGB]: 3 }[format];
					if (data && data.buffer === HEAPU8.buffer && size && type === gl.UNSIGNED_BYTE && !rowLength) {
						if (later(target, level, x, y, width, height, address(data, offset), width * height * size)) return;
					}
					else settle(target);
					call.apply(null, arguments);
				};
			});
			wrap('compressedTexSubImage2D', function (call) {
				return function (target, level, x, y, width, height, format, data, offset, size) {
					var at = address(data, offset);
					size = size || data.byteLength;
					if (later(target, level, x, y, width, height, at, size)) return;
					if (target === gl.TEXTURE_2D && textures.DXT[format]) upload(format, { level: level, x: x, y: y, width: width, height: height, size: size }, at);
					else call.apply(null, arguments);
				};
			});
			['copyTexSubImage2D', 'copyTexImage2D', 'texImage2D', 'compressedTexImage2D', 'generateMipmap'].forEach(function (name) {
				wrap(name, function (call) { return function (target) { settle(target); return call.apply(null, arguments); }; });
			});
			wrap('framebufferTexture2D', function (call) {
				return function (target, attachment, kind, texture, level) {
					if (texture) { fill(texture); texture.origin = null; }
					call(target, attachment, kind, texture, level);
				};
			});
			['texParameteri', 'texParameterf'].forEach(function (name) {
				wrap(name, function (call) {
					return function (target, setting, value) {
						var texture = current(target);
						if (texture) (texture.settings = texture.settings || {})[setting] = value;
						call(target, setting, value);
					};
				});
			});
			wrap('pixelStorei', function (call) {
				return function (name, value) {
					if (name === gl.UNPACK_ROW_LENGTH) rowLength = value;
					call(name, value);
				};
			});
			['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced'].forEach(function (name) {
				wrap(name, function (call) {
					return function (a, b, c, d, e) {
						if (textures.changed) {
							textures.changed = false;
							textures.bound.forEach(function (texture) { if (texture) fill(texture); });
						}
						call(a, b, c, d, e);
					};
				});
			});

			var info = gl.getExtension('WEBGL_debug_renderer_info'), gpu = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : '';
			textures.small = Module.lite || navigator.deviceMemory <= 4 || /Mali|Adreno|PowerVR|HD Graphics ([456]0\d|\(?JSL)/.test(gpu);
			var asked = /[?&]quality=(low|full)/.exec(location.search);
			if (asked) textures.small = asked[1] === 'low';

			var added = ['WEBGL_compressed_texture_s3tc', 'WEBGL_compressed_texture_s3tc_srgb'];
			if (!added.every(function (name) { return gl.getExtension(name); })) {
				textures.convert = gl.getExtension('WEBGL_compressed_texture_astc') ? 'astc' : 'pixels';
				wrap('getSupportedExtensions', function (call) { return function () { return call().concat(added); }; });
				wrap('getExtension', function (call) { return function (name) { return added.indexOf(name) >= 0 ? {} : call(name); }; });
			}

			if (textures.small) textures.budget = 128 << 20;
			setInterval(function () {
				textures.now = performance.now();
				var total = 0;
				textures.filled.forEach(function (texture) { total += texture.origin ? texture.origin.size : 0; });
				Array.from(textures.filled).sort(function (a, b) { return a.usedAt - b.usedAt; }).forEach(function (texture) {
					if (total <= textures.budget || !texture.origin || textures.now - texture.usedAt < textures.KEEP || textures.bound.indexOf(texture) >= 0) return;
					total -= texture.origin.size;
					empty(texture);
				});
			}, 5000);
		}
	},

	IsSmallDevice__deps: ['$packed', '$textures'],
	IsSmallDevice: function () { return textures.small; },
	IsLite: function () { return !!Module.lite; }
});
