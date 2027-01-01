using System.Collections.Generic;
using System.Linq;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.SceneManagement;

[DefaultExecutionOrder(32000)]
public class WebPuffs : MonoBehaviour
{
	private const int Width = 1024, Rows = 16, PixelsEach = 4, Copies = 32;

	private static readonly int Data = Shader.PropertyToID("_PuffData"), First = Shader.PropertyToID("_PuffFirst"), Count = Shader.PropertyToID("_PuffCount");

	private readonly List<Vector3> points = new List<Vector3>();
	private readonly List<Vector4> shapes = new List<Vector4>();
	private readonly List<Color> colors = new List<Color>();
	private readonly List<MeshRenderer> parts = new List<MeshRenderer>();
	private ParticleSystemRenderer[] bodies;
	private float[] distances;
	private Vector4[] pixels;
	private Mesh baked, puffs;
	private Texture2D texture;
	private MaterialPropertyBlock block;

	[RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.BeforeSceneLoad)]
	private static void Watch() => SceneManager.sceneLoaded += (scene, mode) =>
	{
		ParticleSystemRenderer[] bodies = scene.GetRootGameObjects().SelectMany(r => r.GetComponentsInChildren<ParticleSystemRenderer>(true))
			.Where(r => r.sharedMaterial && r.sharedMaterial.shader.name == "Truck-Kun/FromJD/WheelPuff").ToArray();
		if (bodies.Length > 0)
		{
			GameObject gameObject = new GameObject("Wheel Smoke") { layer = bodies[0].gameObject.layer };
			SceneManager.MoveGameObjectToScene(gameObject, scene);
			gameObject.AddComponent<WebPuffs>().Replace(bodies);
		}
	};

	private void Replace(ParticleSystemRenderer[] all)
	{
		bodies = all;
		distances = new float[bodies.Length];
		baked = new Mesh();
		block = new MaterialPropertyBlock();
		texture = new Texture2D(Width, Rows, TextureFormat.RGBAFloat, false, true) { filterMode = FilterMode.Point };
		pixels = new Vector4[Width * Rows];

		Mesh[] meshes = new Mesh[bodies[0].meshCount];
		bodies[0].GetMeshes(meshes);
		if (WebApp.Small)
		{
			meshes = new[] { meshes[0] };
		}
		Mesh[] corners = meshes.Select((mesh, i) => new Mesh
		{
			vertices = new[] { Vector3.zero, Vector3.right, Vector3.up, Vector3.forward },
			uv = Enumerable.Repeat(new Vector2(i, 0f), 4).ToArray(),
			triangles = new int[3],
			bounds = mesh.bounds
		}).ToArray();
		foreach (ParticleSystemRenderer body in bodies)
		{
			body.SetMeshes(corners);
		}
		puffs = Repeat(meshes);
	}

	private static Mesh Repeat(Mesh[] meshes)
	{
		List<Vector3> vertices = new List<Vector3>();
		List<Vector2> places = new List<Vector2>();
		List<int> triangles = new List<int>();
		for (int copy = 0; copy < Copies; copy++)
		{
			for (int shape = 0; shape < meshes.Length; shape++)
			{
				int first = vertices.Count;
				vertices.AddRange(meshes[shape].vertices);
				places.AddRange(Enumerable.Repeat(new Vector2(copy, shape), vertices.Count - first));
				triangles.AddRange(meshes[shape].triangles.Select(i => i + first));
			}
		}
		Mesh mesh = new Mesh();
		mesh.SetVertices(vertices);
		mesh.SetUVs(0, places);
		mesh.SetTriangles(triangles, 0);
		mesh.UploadMeshData(true);
		return mesh;
	}

	private void LateUpdate()
	{
		int count = 0;
		Bounds area = default;
		Camera camera = Camera.main;
		if (camera)
		{
			for (int i = 0; i < bodies.Length; i++)
			{
				distances[i] = bodies[i] ? -(bodies[i].bounds.center - camera.transform.position).sqrMagnitude : 0f;
			}
			System.Array.Sort(distances, bodies);
			foreach (ParticleSystemRenderer body in bodies)
			{
				if (!body || !body.enabled || !body.gameObject.activeInHierarchy)
				{
					continue;
				}
				int before = count;
				Collect(body, camera, ref count);
				if (before == 0)
				{
					area = body.bounds;
				}
				else if (count > before)
				{
					area.Encapsulate(body.bounds);
				}
			}
		}
		if (count > 0)
		{
			texture.SetPixelData(pixels, 0);
			texture.Apply(false);
		}
		Vector3 nearer = camera ? (camera.transform.position - area.center).normalized * 0.001f : Vector3.zero;
		for (int i = 0; i < parts.Count || i * Copies < count; i++)
		{
			Show(i, count, area);
			area.center += nearer;
		}
	}

	private void Collect(ParticleSystemRenderer body, Camera camera, ref int count)
	{
		body.BakeMesh(baked, camera, ParticleSystemBakeMeshOptions.BakePosition | ParticleSystemBakeMeshOptions.BakeRotationAndScale);
		baked.GetVertices(points);
		baked.GetColors(colors);
		baked.GetUVs(0, shapes);
		for (int i = 0; i < points.Count && count < pixels.Length / PixelsEach; i += 4)
		{
			Vector3 p = points[i], x = points[i + 1] - p, y = points[i + 2] - p, z = points[i + 3] - p;
			int at = count++ * PixelsEach;
			pixels[at] = new Vector4(x.x, y.x, z.x, p.x);
			pixels[at + 1] = new Vector4(x.y, y.y, z.y, p.y);
			pixels[at + 2] = new Vector4(x.z, y.z, z.z, p.z);
			pixels[at + 3] = colors[i];
			pixels[at + 3].x += 2f * shapes[i].x;
		}
	}

	private void Show(int part, int count, Bounds area)
	{
		if (part == parts.Count)
		{
			GameObject child = new GameObject("Part") { layer = gameObject.layer };
			child.transform.SetParent(transform, false);
			child.AddComponent<MeshFilter>().sharedMesh = puffs;
			MeshRenderer created = child.AddComponent<MeshRenderer>();
			created.sharedMaterial = bodies[0].sharedMaterial;
			created.shadowCastingMode = ShadowCastingMode.Off;
			created.receiveShadows = false;
			created.lightProbeUsage = LightProbeUsage.Off;
			created.reflectionProbeUsage = ReflectionProbeUsage.Off;
			parts.Add(created);
		}
		MeshRenderer renderer = parts[part];
		renderer.enabled = part * Copies < count;
		if (renderer.enabled)
		{
			renderer.bounds = area;
			block.SetTexture(Data, texture);
			block.SetFloat(First, part * Copies);
			block.SetFloat(Count, Mathf.Min(count - part * Copies, Copies));
			renderer.SetPropertyBlock(block);
		}
	}

	private void OnDestroy()
	{
		Destroy(baked);
		Destroy(puffs);
		Destroy(texture);
	}
}
