using System;
using UnityEngine;

[RequireComponent(typeof(MeshRenderer))]
public class WebVfx : MonoBehaviour
{
	const float Step = 1f / 60f, LongestStep = 0.05f;
	const int Width = 256;

	struct SpawnerState
	{
		public bool playing;
		public int loop;
		public float time, carry;
		public TaskState[] tasks;
	}

	struct TaskState
	{
		public bool done;
		public float next, count, start, from, to;
	}

	struct SystemState
	{
		public uint spawned;
		public bool awake;
	}

	public WebVfxEffect effect;
	public uint startSeed;
	public bool resetSeedOnPlay;

	static readonly System.Random random = new System.Random();
	static readonly int dataId = Shader.PropertyToID("_VfxData");
	static readonly Plane[] frustum = new Plane[6];
	static int frame = -1;
	static float waiting, delta;
	static Vector3 eye;
	static bool hasCamera;

	uint[] data;
	uint[] words;
	SpawnerState[] spawners;
	SystemState[] systems;
	ulong[] order;
	Texture2D texture;
	MeshRenderer body;
	Matrix4x4 place;
	bool fresh, stale;

	void Awake()
	{
		body = GetComponent<MeshRenderer>();
		body.enabled = false;
		if (effect == null)
		{
			enabled = false;
			return;
		}
		if (!TryGetComponent(out MeshFilter filter)) filter = gameObject.AddComponent<MeshFilter>();
		filter.sharedMesh = effect.SharedMesh;
		body.sharedMaterials = effect.materials;
		int rows = (effect.shown + Width - 1) / Width;
		data = new uint[Mathf.Max(effect.length, rows * Width)];
		texture = new Texture2D(Width, rows, TextureFormat.RGBA32, false, true) { filterMode = FilterMode.Point };
		var block = new MaterialPropertyBlock();
		block.SetTexture(dataId, texture);
		body.SetPropertyBlock(block);
		int most = 0;
		foreach (var s in effect.systems) most = Mathf.Max(most, s.capacity);
		order = new ulong[most];
		systems = new SystemState[effect.systems.Length];
		spawners = new SpawnerState[effect.spawners.Length];
		for (int i = 0; i < spawners.Length; i++) spawners[i].tasks = new TaskState[effect.spawners[i].tasks.Length];
	}

	void OnEnable()
	{
		if (resetSeedOnPlay) startSeed = (uint)random.Next();
		words = (uint[])effect.words.Clone();
		Array.Clear(data, 0, data.Length);
		for (int i = 0; i < systems.Length; i++)
		{
			ref var s = ref effect.systems[i];
			systems[i] = default;
			if (s.dead >= 0)
			{
				data[s.dead] = (uint)s.capacity;
				for (int n = 0; n < s.capacity; n++) data[s.dead + 2 + n] = (uint)(s.capacity - 1 - n);
			}
			if (s.strips >= 0) data[s.strips + 4] = ~1u;
		}
		for (int i = 0; i < spawners.Length; i++)
		{
			spawners[i].playing = true;
			spawners[i].loop = 0;
			spawners[i].time = spawners[i].carry = 0f;
			StartLoop(i);
		}
		fresh = true;
	}

	void OnDisable()
	{
		body.enabled = false;
	}

	void OnDestroy()
	{
		Destroy(texture);
	}

	void LateUpdate()
	{
		if (frame != Time.frameCount) NextFrame();
		bool seen = !hasCamera || GeometryUtility.TestPlanesAABB(frustum, body.bounds);
		if (!seen && !effect.always) return;
		Matrix4x4 now = transform.localToWorldMatrix;
		if (delta > 0f || fresh)
		{
			Evaluate(now);
			Simulate();
		}
		else if (now != place)
		{
			Evaluate(now);
			for (int i = 0; i < systems.Length; i++) CopyValues(ref effect.systems[i]);
		}
		else if (!stale)
		{
			return;
		}
		place = now;
		fresh = false;
		stale = !seen;
		if (!seen) return;
		texture.SetPixelData(data, 0);
		texture.Apply(false);
	}

	static void NextFrame()
	{
		frame = Time.frameCount;
		waiting += Time.deltaTime;
		float steps = Mathf.Floor(waiting / Step);
		waiting -= steps * Step;
		delta = Mathf.Min(steps * Step, LongestStep);
		Camera camera = Camera.main;
		hasCamera = camera != null;
		if (!hasCamera) return;
		eye = camera.transform.position;
		GeometryUtility.CalculateFrustumPlanes(camera, frustum);
	}

	void Simulate()
	{
		Vector4[] curves = effect.Samples;
		bool alive = false;
		for (int i = 0; i < systems.Length; i++)
		{
			ref var s = ref effect.systems[i];
			ref var state = ref systems[i];
			int count = Spawn(s.spawner, s.source);
			if (count > 0) state.awake = true;
			if (!state.awake) continue;

			data[s.graph] = s.kills ? (uint)s.capacity : Math.Min(state.spawned + (uint)count, (uint)s.capacity);
			data[s.graph + 1] = startSeed;
			data[s.graph + 2] = state.spawned;
			CopyValues(ref s);
			if (count > 0)
			{
				if (s.dead >= 0) data[s.dead + 1] = data[s.dead];
				data[s.spawned] = (uint)count;
				data[s.events] = 1;
				data[s.events + 1] = (uint)count;
				WebVfxKernels.Run(s.init, count, data, eye, curves);
				state.spawned += (uint)count;
			}
			if (s.listed >= 0) data[s.listed] = 0;
			WebVfxKernels.Run(s.update, s.capacity, data, eye, curves);
			if (s.strips >= 0) TrimStrip(s.strips, (uint)s.capacity);
			if (s.cull >= 0)
			{
				data[s.keys + 1] = 0;
				WebVfxKernels.Run(s.cull, s.capacity, data, eye, curves);
				Sort(s.keys, s.sorted);
			}
			if (s.sorted >= 0) data[s.graph] = data[s.sorted];
			if (s.dead >= 0) state.awake = data[s.dead] < s.capacity;
			else if (s.strips >= 0) state.awake = data[s.strips + 2] > 0;
			alive |= state.awake;
		}
		for (int i = 0; i < spawners.Length; i++) Advance(i);
		body.enabled = alive;
	}

	void CopyValues(ref WebVfxEffect.ParticleSystem s)
	{
		foreach (var v in s.values) Array.Copy(words, v.from, data, v.to, v.size);
	}

	void Sort(int keys, int sorted)
	{
		int count = (int)data[keys + 1];
		for (int i = 0; i < count; i++)
		{
			order[i] = (ulong)~data[keys + 2 + i * 2] << 32 | data[keys + 3 + i * 2];
		}
		Array.Sort(order, 0, count);
		data[sorted] = (uint)count;
		for (int i = 0; i < count; i++) data[sorted + 1 + i] = (uint)order[i];
	}

	void TrimStrip(int at, uint capacity)
	{
		uint lowest = data[at + 4];
		bool empty = (lowest & ~1u) == ~1u;
		uint count = empty ? 0 : data[at + 5] - lowest + 1;
		data[at] = count;
		data[at + 1] = empty ? 0 : (data[at + 1] + lowest) % capacity;
		data[at + 2] = data[at + 3] = count;
		data[at + 4] = empty ? ~1u : ~0u;
		data[at + 5] = 0;
	}

	static float Roll(Vector2 range) => Mathf.Lerp(range.x, range.y, (float)random.NextDouble());

	void StartLoop(int index)
	{
		var tasks = effect.spawners[index].tasks;
		for (int i = 0; i < tasks.Length; i++)
		{
			ref var state = ref spawners[index].tasks[i];
			state = default;
			state.next = Roll(tasks[i].time);
			state.count = Roll(tasks[i].count);
			state.from = state.count;
			state.to = Roll(tasks[i].count);
		}
	}

	int Spawn(int index, int source)
	{
		ref var spawner = ref spawners[index];
		if (!spawner.playing) return 0;
		var tasks = effect.spawners[index].tasks;
		float time = spawner.time;
		for (int i = 0; i < tasks.Length; i++)
		{
			ref var state = ref spawner.tasks[i];
			switch (tasks[i].kind)
			{
				case 0:
					spawner.carry += state.count * delta;
					break;
				case 1:
					if (state.done || time < state.next) break;
					spawner.carry += state.count;
					state.done = true;
					break;
				case 2:
					if (time < state.next) break;
					spawner.carry += state.count;
					state.next += Roll(tasks[i].time);
					state.count = Roll(tasks[i].count);
					break;
				case 3:
					while (time - state.start >= state.next)
					{
						state.start += state.next;
						state.next = Roll(tasks[i].time);
						state.from = state.to;
						state.to = Roll(tasks[i].count);
					}
					spawner.carry += Mathf.Lerp(state.from, state.to, (time - state.start) / state.next) * delta;
					break;
				case 4:
					data[source] = (uint)BitConverter.SingleToInt32Bits(time);
					break;
			}
		}
		int count = (int)spawner.carry;
		spawner.carry -= count;
		return count;
	}

	void Advance(int index)
	{
		ref var spawner = ref spawners[index];
		if (!spawner.playing) return;
		spawner.time += delta;
		float duration = effect.spawners[index].duration;
		if (duration < 0f || spawner.time <= duration) return;
		spawner.time = 0f;
		spawner.loop++;
		if (spawner.loop == effect.spawners[index].loops) spawner.playing = false;
		else StartLoop(index);
	}

	float Number(int at) => BitConverter.Int32BitsToSingle((int)words[at]);

	void Put(int at, float value) => words[at] = (uint)BitConverter.SingleToInt32Bits(value);

	Vector3 Vector(int at) => new Vector3(Number(at), Number(at + 1), Number(at + 2));

	void Put(int at, Vector3 value)
	{
		for (int i = 0; i < 3; i++) Put(at + i, value[i]);
	}

	Matrix4x4 Matrix(int at)
	{
		Matrix4x4 m = default;
		for (int i = 0; i < 16; i++) m[i] = Number(at + i);
		return m;
	}

	void Put(int at, Matrix4x4 value)
	{
		for (int i = 0; i < 16; i++) Put(at + i, value[i]);
	}

	void Evaluate(Matrix4x4 now)
	{
		foreach (var op in effect.ops)
		{
			switch (op.kind)
			{
				case 3: Put(op.to, new Vector3(Number(op.a), Number(op.b), Number(op.c))); break;
				case 6: Put(op.to, delta); break;
				case 8: words[op.to] = startSeed; break;
				case 9: Put(op.to, now); break;
				case 10: Put(op.to, now.inverse); break;
				case 23: Put(op.to, Mathf.Sin(Number(op.a))); break;
				case 24: Put(op.to, Mathf.Cos(Number(op.a))); break;
				case 37: Put(op.to, Number(op.a) * Number(op.b)); break;
				case 47: Put(op.to, Matrix4x4.Inverse(Matrix(op.a))); break;
				case 48: Put(op.to, Matrix(op.a).transpose); break;
				case 52: Put(op.to, Matrix(op.a) * Matrix(op.b)); break;
				case 53: Put(op.to, Matrix(op.a).MultiplyPoint3x4(Vector(op.b))); break;
				case 55: Put(op.to, Matrix(op.a).MultiplyVector(Vector(op.b))); break;
				case 82: words[op.to] = words[op.a] ^ words[op.b]; break;
			}
		}
	}
}
