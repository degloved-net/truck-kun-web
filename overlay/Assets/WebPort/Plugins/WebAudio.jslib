mergeInto(LibraryManager.library, {
	$silence: {
		node: function () {
			return { gain: { value: 1 }, connect: function () { }, disconnect: function () { } };
		},

		source: function (context) {
			var source = silence.node(), rate = 1, loop = false, position = 0, since = null, timer = 0;
			function end() {
				since = null;
				if (source.onended) source.onended();
			}
			function wait() {
				var now = context.currentTime;
				if (since === null) return;
				if (now > since) {
					position += (now - since) * rate;
					since = now;
				}
				clearTimeout(timer);
				if (!loop && rate > 0) timer = setTimeout(end, 1000 * (since - now + Math.max(0, source.buffer.duration - position) / rate));
			}
			Object.defineProperty(source, 'loop', { get: function () { return loop; }, set: function (value) { wait(); loop = value; wait(); } });
			source.playbackRate = { get value() { return rate; }, set value(value) { wait(); rate = value; wait(); } };
			source.start = function (when, offset) {
				since = Math.max(when, context.currentTime);
				position = offset;
				wait();
			};
			source.stop = function (when) {
				clearTimeout(timer);
				timer = setTimeout(end, 1000 * Math.max(0, when - context.currentTime));
			};
			return source;
		},

		Context: function () {
			var context = this;
			this.state = 'running';
			this.sampleRate = 44100;
			this.listener = { setPosition: function () { }, setOrientation: function () { } };
			this.createGain = silence.node;
			this.createPanner = function () { return Object.assign(silence.node(), { setPosition: function () { } }); };
			this.createBufferSource = function () { return silence.source(context); };
			this.decodeAudioData = function (data, done) {
				var seconds = new Float32Array(data, 0, 1)[0];
				done({ duration: seconds, length: Math.round(seconds * 44100), sampleRate: 44100, numberOfChannels: 1 });
			};
			Object.defineProperty(this, 'currentTime', { get: function () { return performance.now() / 1000; } });
			setTimeout(function () { context.onstatechange(); });
		}
	},

	$mixer__deps: ['$WEBAudio', '$jsAudioCreateChannel', '$silence'],
	$mixer__postset: 'if (Module.lite) window.AudioContext = silence.Context; else mixer.patch();',
	$mixer: {
		SNAPSHOTS: {
			'Default': {},
			'Low Pass Filter': { low: 600 },
			'High Pass Filter': { high: 6000 },
			'Loading Screen': { sfx: 0 },
			'Mute': { master: 0 }
		},
		selected: '',
		groups: null,
		context: null,
		volumes: {},
		snapshot: 'Default',

		patch: function () {
			var create = jsAudioCreateChannel;
			jsAudioCreateChannel = function (callback, userData) {
				var channel = create(callback, userData);
				var configure = channel.configurePanningNodes, play = channel.playSoundClip, setPitch = channel.setPitch;
				channel.group = 'SFX';
				channel.configurePanningNodes = function () {
					configure.call(this);
					this.route();
				};
				channel.route = function () {
					if (!this.source) return;
					this.gain.disconnect();
					this.gain.connect(mixer.init()[this.group].input);
				};
				channel.playSoundClip = function (clip, time, offset) {
					this.group = mixer.selected || this.group;
					play.call(this, clip, time, offset);
				};
				channel.setPitch = function (pitch) {
					if (mixer.selected && mixer.selected !== this.group) {
						this.group = mixer.selected;
						this.route();
					}
					setPitch.call(this, pitch);
				};
				return channel;
			};
		},

		init: function () {
			var ctx = WEBAudio.audioContext;
			if (mixer.context === ctx) return mixer.groups;
			mixer.context = ctx;
			function gain(target) { var g = ctx.createGain(); g.connect(target); return g; }
			function filter(type, frequency, target) {
				var pair = [0.5411961, 1.3065630].map(function (q) {
					var f = ctx.createBiquadFilter();
					f.type = type; f.frequency.value = frequency; f.Q.value = 20 * Math.log10(q);
					return f;
				});
				pair[0].connect(pair[1]); pair[1].connect(target);
				return pair;
			}
			function filtered(master) {
				var volume = gain(master), high = filter('highpass', 10, volume), low = filter('lowpass', 22000, high[0]);
				return { input: low[0], volume: volume, low: low, high: high };
			}
			var fade = gain(ctx.destination), master = gain(fade), ui = gain(master), sfxFade = gain(master);
			mixer.groups = {
				Master: { input: master, volume: master, fade: fade },
				UI: { input: ui, volume: ui },
				SFX: filtered(sfxFade),
				Music: filtered(master)
			};
			mixer.groups.SFX.fade = sfxFade;
			for (var name in mixer.volumes) mixer.setVolume(name);
			mixer.setSnapshot(0);
			return mixer.groups;
		},

		ramp: function (param, value, duration) {
			var now = WEBAudio.audioContext.currentTime, from = param.value;
			param.cancelScheduledValues(now);
			param.setValueAtTime(from, now);
			param.linearRampToValueAtTime(value, now + duration);
		},

		fade: function (param, value, duration) {
			var now = WEBAudio.audioContext.currentTime, from = Math.max(param.value, 0.0001);
			param.cancelScheduledValues(now);
			param.setValueAtTime(from, now);
			param.exponentialRampToValueAtTime(value || 0.0001, now + duration);
			if (!value) param.setValueAtTime(0, now + duration);
		},

		setVolume: function (group) {
			var decibels = mixer.volumes[group];
			mixer.groups[group].volume.gain.value = decibels <= -80 ? 0 : Math.pow(10, decibels / 20);
		},

		setSnapshot: function (duration) {
			var snapshot = mixer.SNAPSHOTS[mixer.snapshot], groups = mixer.groups;
			duration = Math.max(duration, 0.01);
			[groups.SFX, groups.Music].forEach(function (group) {
				group.low.forEach(function (f) { mixer.ramp(f.frequency, snapshot.low || 22000, duration); });
				group.high.forEach(function (f) { mixer.ramp(f.frequency, snapshot.high || 10, duration); });
			});
			mixer.fade(groups.SFX.fade.gain, 'sfx' in snapshot ? snapshot.sfx : 1, duration);
			mixer.fade(groups.Master.fade.gain, 'master' in snapshot ? snapshot.master : 1, duration);
		}
	},

	SelectMixerGroup__deps: ['$mixer'],
	SelectMixerGroup: function (group) { mixer.selected = UTF8ToString(group); },

	SetMixerVolume__deps: ['$mixer'],
	SetMixerVolume: function (group, decibels) {
		group = UTF8ToString(group);
		if (Module.lite || !WEBAudio.audioContext || !mixer.init()[group]) return;
		mixer.volumes[group] = decibels;
		mixer.setVolume(group);
	},

	SetMixerSnapshot__deps: ['$mixer'],
	SetMixerSnapshot: function (name, duration) {
		if (Module.lite || !WEBAudio.audioContext) return;
		mixer.init();
		mixer.snapshot = UTF8ToString(name);
		mixer.setSnapshot(duration);
	}
});
