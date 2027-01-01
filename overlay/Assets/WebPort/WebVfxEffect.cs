using System;
using UnityEngine;

public class WebVfxEffect : ScriptableObject
{
	[Serializable] public struct Op { public int kind, to, a, b, c; }
	[Serializable] public struct SpawnTask { public int kind; public Vector2 count, time; }
	[Serializable] public struct Spawner { public float duration; public int loops; public SpawnTask[] tasks; }
	[Serializable] public struct Value { public int from, to, size; }
	[Serializable] public struct Output { public Mesh mesh; public int count; }

	[Serializable]
	public struct ParticleSystem
	{
		public int capacity, spawner;
		public bool kills, strip;
		public Vector3 center, size, padding;
		public int init, update, cull;
		public int dead, strips, listed, keys, sorted, source, graph, spawned, events;
		public Value[] values;
	}

	public bool always;
	public int length, shown, quads;
	public Texture2D curves;
	public uint[] words;
	public Op[] ops;
	public Spawner[] spawners;
	public ParticleSystem[] systems;
	public Output[] outputs;
	public Material[] materials;

	[NonSerialized] Mesh mesh;
	[NonSerialized] Vector4[] samples;

	public Vector4[] Samples => samples ??= Array.ConvertAll(curves.GetPixels(), c => (Vector4)c);

	public Mesh SharedMesh
	{
		get
		{
			if (mesh != null) return mesh;
			int size = quads;
			foreach (Output o in outputs)
			{
				if (o.mesh != null) size += o.mesh.vertexCount * o.count;
			}
			var vertices = new Vector3[size];
			var normals = new Vector3[size];
			var uvs = new Vector4[size];
			var colors = new Color[size];
			Array.Fill(colors, Color.white);
			mesh = new Mesh { name = name, hideFlags = HideFlags.DontSave, subMeshCount = outputs.Length };
			var triangles = new int[outputs.Length][];
			int start = quads;
			for (int i = 0; i < outputs.Length; i++)
			{
				Mesh part = outputs[i].mesh;
				triangles[i] = part == null ? Quads(outputs[i].count) : Copies(part, outputs[i].count, start);
				if (part == null) continue;
				Color[] partColors = part.colors;
				var partUvs = new System.Collections.Generic.List<Vector4>();
				part.GetUVs(0, partUvs);
				for (int n = 0; n < outputs[i].count; n++, start += part.vertexCount)
				{
					part.vertices.CopyTo(vertices, start);
					part.normals.CopyTo(normals, start);
					partUvs.CopyTo(uvs, start);
					partColors.CopyTo(colors, start);
				}
			}
			mesh.vertices = vertices;
			mesh.normals = normals;
			mesh.SetUVs(0, uvs);
			mesh.colors = colors;
			for (int i = 0; i < triangles.Length; i++) mesh.SetTriangles(triangles[i], i, false);
			Bounds bounds = Area(systems[0]);
			for (int i = 1; i < systems.Length; i++) bounds.Encapsulate(Area(systems[i]));
			mesh.bounds = bounds;
			mesh.UploadMeshData(true);
			return mesh;
		}
	}

	static Bounds Area(ParticleSystem s) => new Bounds(s.center, s.size + s.padding * 2f);

	static int[] Quads(int count)
	{
		var triangles = new int[count * 6];
		for (int i = 0; i < count; i++)
		{
			int v = i * 4, t = i * 6;
			triangles[t] = v;
			triangles[t + 1] = v + 2;
			triangles[t + 2] = v + 1;
			triangles[t + 3] = v + 1;
			triangles[t + 4] = v + 2;
			triangles[t + 5] = v + 3;
		}
		return triangles;
	}

	static int[] Copies(Mesh part, int count, int start)
	{
		int[] once = part.triangles;
		var triangles = new int[once.Length * count];
		for (int i = 0; i < triangles.Length; i++)
		{
			triangles[i] = once[i % once.Length] + i / once.Length * part.vertexCount + start;
		}
		return triangles;
	}
}
