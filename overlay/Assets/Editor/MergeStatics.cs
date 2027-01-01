using System.Collections.Generic;
using System.Linq;
using UnityEditor;
using UnityEditor.Build;
using UnityEditor.Build.Reporting;
using UnityEngine;
using UnityEngine.Playables;
using UnityEngine.Rendering;
using UnityEngine.SceneManagement;

public class MergeStatics : IProcessSceneWithReport
{
	private const float CellSize = 40f;

	public int callbackOrder => 0;

	private class Piece
	{
		public MeshRenderer renderer;
		public int first;
		public Transform owner;
	}

	public void OnProcessScene(Scene scene, BuildReport report)
	{
		if (report == null)
		{
			return;
		}
		List<GameObject> roots = scene.GetRootGameObjects().ToList();
		HashSet<Object> referenced = FindReferenced(roots);
		Dictionary<Renderer, (LODGroup group, int level)> levels = new Dictionary<Renderer, (LODGroup, int)>();
		foreach (LODGroup group in roots.SelectMany(r => r.GetComponentsInChildren<LODGroup>(true)))
		{
			LOD[] lods = group.GetLODs();
			for (int i = 0; i < lods.Length; i++)
			{
				foreach (Renderer renderer in lods[i].renderers.Where(r => r))
				{
					levels[renderer] = (group, levels.ContainsKey(renderer) ? -1 : i);
				}
			}
		}

		MergeTrees(roots, levels, scene);
		MergeLoose(roots, referenced, levels, scene);

		Dictionary<Mesh, List<Piece>> meshes = new Dictionary<Mesh, List<Piece>>();
		foreach (MeshRenderer renderer in roots.SelectMany(r => r.GetComponentsInChildren<MeshRenderer>(true)))
		{
			MeshFilter filter = renderer.GetComponent<MeshFilter>();
			if (!renderer.isPartOfStaticBatch || !filter || !filter.sharedMesh)
			{
				continue;
			}
			if (!meshes.TryGetValue(filter.sharedMesh, out List<Piece> pieces))
			{
				meshes[filter.sharedMesh] = pieces = new List<Piece>();
			}
			pieces.Add(new Piece { renderer = renderer, first = BatchInfo(renderer).first });
		}

		int before = 0, after = 0;
		foreach ((Mesh mesh, List<Piece> pieces) in meshes)
		{
			List<IGrouping<string, Piece>> groups = pieces
				.Where(p => CanMerge(p, referenced, levels))
				.GroupBy(p => Key(p, levels))
				.Where(g => g.Count() > 1).ToList();
			if (groups.Count == 0)
			{
				continue;
			}
			before += groups.Sum(g => g.Count());
			after += groups.Count;
			Merge(mesh, pieces, groups, levels, scene);
		}
		Debug.Log($"[merge] {scene.name}: {before} static pieces became {after}");
	}

	private static HashSet<Object> FindReferenced(List<GameObject> roots)
	{
		HashSet<Object> found = new HashSet<Object>();
		foreach (Behaviour script in roots.SelectMany(r => r.GetComponentsInChildren<Behaviour>(true)).Where(s => s is MonoBehaviour || s is PlayableDirector))
		{
			SerializedProperty property = new SerializedObject(script).GetIterator();
			while (property.Next(true))
			{
				if (property.propertyType != SerializedPropertyType.ObjectReference || property.name == "m_GameObject")
				{
					continue;
				}
				Object target = property.objectReferenceValue;
				if (target is Component component)
				{
					found.Add(component.gameObject);
				}
				else if (target is GameObject)
				{
					found.Add(target);
				}
			}
		}
		return found;
	}

	private static bool CanMerge(Piece piece, HashSet<Object> referenced, Dictionary<Renderer, (LODGroup group, int level)> levels)
	{
		MeshRenderer renderer = piece.renderer;
		if (!renderer.enabled || !renderer.gameObject.activeSelf || renderer.isPartOfStaticBatch && BatchInfo(renderer).count != 1 || renderer.sharedMaterials.Length != 1
			|| !renderer.sharedMaterial || referenced.Contains(renderer.gameObject)
			|| levels.TryGetValue(renderer, out var level) && level.level < 0)
		{
			return false;
		}
		if (renderer.GetComponents<Component>().Any(c => !IsPlain(c) && !(c is RandomColorSampler && TakesColor(c))))
		{
			return false;
		}
		Transform parent = renderer.transform.parent;
		while (parent && parent.gameObject.activeSelf && !referenced.Contains(parent.gameObject) && parent.GetComponents<Component>().All(IsPlain))
		{
			parent = parent.parent;
		}
		piece.owner = parent;
		return true;
	}

	private static bool TakesColor(Component sampler)
	{
		return new SerializedObject(sampler).FindProperty("master").objectReferenceValue;
	}

	private static bool IsPlain(Component component)
	{
		return component is Transform || component is MeshFilter || component is MeshRenderer || component is Collider;
	}

	private static string Key(Piece piece, Dictionary<Renderer, (LODGroup group, int level)> levels)
	{
		MeshRenderer r = piece.renderer;
		Vector3 cell = r.bounds.center / CellSize;
		string where = levels.TryGetValue(r, out var level) ? $"lod {level.group.GetInstanceID()} {level.level}"
			: $"cell {Mathf.FloorToInt(cell.x)} {Mathf.FloorToInt(cell.y)} {Mathf.FloorToInt(cell.z)}";
		return string.Join("|", where, piece.owner ? piece.owner.GetInstanceID() : 0, SamplerState(r), r.sharedMaterial.GetInstanceID(), r.gameObject.layer, r.tag,
			r.shadowCastingMode, r.receiveShadows, r.renderingLayerMask, r.lightProbeUsage, r.reflectionProbeUsage, r.sortingOrder, r.sortingLayerID,
			r.staticShadowCaster, r.allowOcclusionWhenDynamic);
	}

	private static (int first, int count) BatchInfo(Renderer renderer)
	{
		SerializedObject data = new SerializedObject(renderer);
		return (data.FindProperty("m_StaticBatchInfo.firstSubMesh").intValue, data.FindProperty("m_StaticBatchInfo.subMeshCount").intValue);
	}

	private static void SetReadable(Mesh mesh, bool readable)
	{
		SerializedObject data = new SerializedObject(mesh);
		data.FindProperty("m_IsReadable").boolValue = readable;
		data.ApplyModifiedPropertiesWithoutUndo();
	}

	private static void Merge(Mesh source, List<Piece> pieces, List<IGrouping<string, Piece>> groups,
		Dictionary<Renderer, (LODGroup group, int level)> levels, Scene scene)
	{
		Mesh mesh = Object.Instantiate(source);
		mesh.name = source.name;
		SetReadable(mesh, true);
		List<int[]> indices = new List<int[]>();
		List<Bounds> bounds = new List<Bounds>();
		HashSet<Piece> merged = new HashSet<Piece>(groups.SelectMany(g => g));

		foreach (Piece piece in pieces.Where(p => !merged.Contains(p)))
		{
			int count = BatchInfo(piece.renderer).count;
			SetBatch(piece.renderer, mesh, indices.Count, count);
			for (int i = 0; i < count; i++)
			{
				indices.Add(mesh.GetIndices(piece.first + i));
				bounds.Add(mesh.GetSubMesh(piece.first + i).bounds);
			}
		}

		foreach (IGrouping<string, Piece> group in groups)
		{
			Piece model = group.First();
			GameObject gameObject = new GameObject("Merged") { layer = model.renderer.gameObject.layer, tag = model.renderer.tag };
			SceneManager.MoveGameObjectToScene(gameObject, scene);
			gameObject.transform.SetParent(model.owner, false);
			gameObject.AddComponent<MeshFilter>();
			MeshRenderer renderer = gameObject.AddComponent<MeshRenderer>();
			EditorUtility.CopySerialized(model.renderer, renderer);
			CopySampler(model.renderer, gameObject);
			SetBatch(renderer, mesh, indices.Count, 1);
			Bounds area = mesh.GetSubMesh(model.first).bounds;
			foreach (Piece piece in group)
			{
				area.Encapsulate(mesh.GetSubMesh(piece.first).bounds);
			}
			indices.Add(group.SelectMany(p => mesh.GetIndices(p.first)).ToArray());
			bounds.Add(area);
			if (levels.TryGetValue(model.renderer, out var level))
			{
				ReplaceInLevel(level.group, level.level, group.Select(p => p.renderer), renderer);
			}
		}

		SetParts(mesh, indices, bounds);

		Remove(merged);
	}

	private static void MergeTrees(List<GameObject> roots, Dictionary<Renderer, (LODGroup group, int level)> levels, Scene scene)
	{
		Dictionary<Material, List<TreeCluster>> clusters = new Dictionary<Material, List<TreeCluster>>();
		foreach (TreeCluster cluster in roots.SelectMany(r => r.GetComponentsInChildren<TreeCluster>(true)))
		{
			MeshRenderer[] cards = Cards(cluster);
			if (cards.Length < 2 || cards.Any(c => c.transform.parent != cluster.transform || c.transform.childCount > 0
				|| !c.enabled || !c.gameObject.activeSelf || c.sharedMaterials.Length != 1 || c.sharedMaterial != cards[0].sharedMaterial
				|| c.GetComponent<MeshFilter>().sharedMesh != cards[0].GetComponent<MeshFilter>().sharedMesh
				|| SamplerState(c) != SamplerState(cards[0]) || !levels.ContainsKey(c) || levels[c] != levels[cards[0]]))
			{
				continue;
			}
			if (!clusters.TryGetValue(cards[0].sharedMaterial, out List<TreeCluster> list))
			{
				clusters[cards[0].sharedMaterial] = list = new List<TreeCluster>();
			}
			list.Add(cluster);
		}

		foreach ((Material material, List<TreeCluster> list) in clusters)
		{
			bool turns = material.shader.name == "Shader Graphs/TreeCardCluster";
			List<Vector3> positions = new List<Vector3>(), normals = new List<Vector3>(), offsets = new List<Vector3>();
			List<Vector2> uvs = new List<Vector2>();
			List<Vector4>[] rows = { new List<Vector4>(), new List<Vector4>(), new List<Vector4>() };
			List<int[]> indices = new List<int[]>();
			List<Bounds> bounds = new List<Bounds>();
			Mesh mesh = new Mesh { name = material.name + " (merged)" };

			foreach (TreeCluster cluster in list)
			{
				MeshRenderer[] cards = Cards(cluster);
				HashSet<Object> listed = Listed(cluster);
				GameObject gameObject = new GameObject("Merged") { layer = cards[0].gameObject.layer };
				SceneManager.MoveGameObjectToScene(gameObject, scene);
				gameObject.transform.SetParent(cluster.transform, false);
				gameObject.AddComponent<MeshFilter>();
				MeshRenderer renderer = gameObject.AddComponent<MeshRenderer>();
				EditorUtility.CopySerialized(cards[0], renderer);
				CopySampler(cards[0], gameObject);
				SetBatch(renderer, mesh, indices.Count, 1);

				List<int> triangles = new List<int>();
				Bounds area = cards[0].bounds;
				foreach (MeshRenderer card in cards)
				{
					Mesh quad = card.GetComponent<MeshFilter>().sharedMesh;
					Matrix4x4 matrix = card.transform.localToWorldMatrix;
					triangles.AddRange(quad.triangles.Select(i => i + positions.Count));
					uvs.AddRange(quad.uv);
					if (turns)
					{
						positions.AddRange(quad.vertices);
						normals.AddRange(quad.normals);
						for (int i = 0; i < quad.vertexCount; i++)
						{
							for (int row = 0; row < 3; row++)
							{
								rows[row].Add(matrix.GetRow(row));
							}
							offsets.Add(listed.Contains(card) ? -card.transform.localPosition : (Vector3)material.GetVector("_TreeClusterPosition"));
						}
						area.Encapsulate(new Bounds(card.bounds.center, Vector3.one * card.transform.lossyScale.x * quad.bounds.size.magnitude));
					}
					else
					{
						positions.AddRange(quad.vertices.Select(matrix.MultiplyPoint3x4));
						normals.AddRange(quad.normals.Select(n => matrix.MultiplyVector(n).normalized));
						area.Encapsulate(card.bounds);
					}
				}
				indices.Add(triangles.ToArray());
				bounds.Add(area);

				(LODGroup group, int level) = levels[cards[0]];
				ReplaceInLevel(group, level, cards, renderer);

				SerializedObject data = new SerializedObject(cluster);
				data.FindProperty("cardMeshes").ClearArray();
				data.ApplyModifiedPropertiesWithoutUndo();
				foreach (MeshRenderer card in cards)
				{
					Object.DestroyImmediate(card.gameObject);
				}
			}

			mesh.SetVertices(positions);
			mesh.SetNormals(normals);
			mesh.SetUVs(0, uvs);
			if (turns)
			{
				for (int row = 0; row < 3; row++)
				{
					mesh.SetUVs(row + 1, rows[row]);
				}
				mesh.SetUVs(5, offsets);
			}
			SetParts(mesh, indices, bounds);
			Debug.Log($"[merge] {scene.name}: {list.Count} x {material.name}");
		}
	}

	private static void MergeLoose(List<GameObject> roots, HashSet<Object> referenced, Dictionary<Renderer, (LODGroup group, int level)> levels, Scene scene)
	{
		string[] shaders = { "Universal Render Pipeline/Lit", "Universal Render Pipeline/Unlit", "Truck-kun/EnvironmentStatic" };
		List<Piece> pieces = new List<Piece>();
		foreach (MeshRenderer renderer in roots.SelectMany(r => r.GetComponentsInChildren<MeshRenderer>(true)))
		{
			MeshFilter filter = renderer.GetComponent<MeshFilter>();
			Piece piece = new Piece { renderer = renderer };
			if (!renderer.isPartOfStaticBatch && filter && filter.sharedMesh && filter.sharedMesh.subMeshCount == 1 && !levels.ContainsKey(renderer)
				&& renderer.localToWorldMatrix.determinant > 0f && CanMerge(piece, referenced, levels) && shaders.Contains(renderer.sharedMaterial.shader.name)
				&& NeverMoves(piece.owner, referenced))
			{
				pieces.Add(piece);
			}
		}

		Dictionary<Mesh, Mesh> readable = new Dictionary<Mesh, Mesh>();
		int before = 0, after = 0;
		foreach (IGrouping<string, Piece> group in pieces.GroupBy(p => Key(p, levels)).Where(g => g.Count() > 1))
		{
			List<CombineInstance> parts = new List<CombineInstance>();
			foreach (Piece piece in group)
			{
				Mesh source = piece.renderer.GetComponent<MeshFilter>().sharedMesh;
				if (!readable.TryGetValue(source, out Mesh copy))
				{
					readable[source] = copy = Object.Instantiate(source);
					SetReadable(copy, true);
				}
				parts.Add(new CombineInstance { mesh = copy, transform = piece.renderer.localToWorldMatrix });
			}
			Piece model = group.First();
			Mesh mesh = new Mesh { name = model.renderer.name + " (merged)" };
			if (parts.Sum(p => p.mesh.vertexCount) > ushort.MaxValue)
			{
				mesh.indexFormat = IndexFormat.UInt32;
			}
			mesh.CombineMeshes(parts.ToArray());
			SetReadable(mesh, false);

			GameObject gameObject = new GameObject("Merged") { layer = model.renderer.gameObject.layer, tag = model.renderer.tag };
			SceneManager.MoveGameObjectToScene(gameObject, scene);
			gameObject.transform.SetParent(model.owner, false);
			gameObject.AddComponent<MeshFilter>();
			MeshRenderer renderer = gameObject.AddComponent<MeshRenderer>();
			EditorUtility.CopySerialized(model.renderer, renderer);
			CopySampler(model.renderer, gameObject);
			SetBatch(renderer, mesh, 0, 1);
			Remove(group);
			before += group.Count();
			after++;
		}
		foreach (Mesh copy in readable.Values)
		{
			Object.DestroyImmediate(copy);
		}
		Debug.Log($"[merge] {scene.name}: {before} loose pieces became {after}");
	}

	private static bool NeverMoves(Transform transform, HashSet<Object> referenced)
	{
		for (; transform; transform = transform.parent)
		{
			if (!transform.gameObject.activeSelf || referenced.Contains(transform.gameObject) && !transform.GetComponent<RandomColorMaster>()
				|| transform.GetComponents<Component>().Any(c => !IsPlain(c) && !(c is RandomColorSampler) && !(c is RandomColorMaster)))
			{
				return false;
			}
		}
		return true;
	}

	private static void Remove(IEnumerable<Piece> pieces)
	{
		foreach (Piece piece in pieces)
		{
			GameObject gameObject = piece.renderer.gameObject;
			Object.DestroyImmediate(gameObject.GetComponent<RandomColorSampler>());
			Object.DestroyImmediate(piece.renderer);
			Object.DestroyImmediate(gameObject.GetComponent<MeshFilter>());
		}
	}

	private static MeshRenderer[] Cards(TreeCluster cluster)
	{
		return cluster.GetComponentsInChildren<MeshRenderer>(true).Where(r => r.GetComponent<RandomColorSampler>()).ToArray();
	}

	private static HashSet<Object> Listed(TreeCluster cluster)
	{
		SerializedProperty cards = new SerializedObject(cluster).FindProperty("cardMeshes");
		return new HashSet<Object>(Enumerable.Range(0, cards.arraySize).Select(i => cards.GetArrayElementAtIndex(i).objectReferenceValue));
	}

	private static void CopySampler(Component from, GameObject to)
	{
		RandomColorSampler sampler = from.GetComponent<RandomColorSampler>();
		if (sampler)
		{
			EditorUtility.CopySerialized(sampler, to.AddComponent<RandomColorSampler>());
		}
	}

	private static string SamplerState(Component card)
	{
		RandomColorSampler sampler = card.GetComponent<RandomColorSampler>();
		return sampler ? EditorJsonUtility.ToJson(sampler) : null;
	}

	private static void ReplaceInLevel(LODGroup group, int level, IEnumerable<Renderer> old, Renderer merged)
	{
		HashSet<Object> gone = new HashSet<Object>(old);
		SerializedObject data = new SerializedObject(group);
		SerializedProperty renderers = data.FindProperty($"m_LODs.Array.data[{level}].renderers");
		for (int i = renderers.arraySize - 1; i >= 0; i--)
		{
			Object renderer = renderers.GetArrayElementAtIndex(i).FindPropertyRelative("renderer").objectReferenceValue;
			if (!renderer || gone.Contains(renderer))
			{
				renderers.DeleteArrayElementAtIndex(i);
			}
		}
		renderers.InsertArrayElementAtIndex(0);
		renderers.GetArrayElementAtIndex(0).FindPropertyRelative("renderer").objectReferenceValue = merged;
		data.ApplyModifiedPropertiesWithoutUndo();
	}

	private static void SetParts(Mesh mesh, List<int[]> indices, List<Bounds> bounds)
	{
		mesh.subMeshCount = 0;
		mesh.subMeshCount = indices.Count;
		for (int i = 0; i < indices.Count; i++)
		{
			mesh.SetIndices(indices[i], MeshTopology.Triangles, i, false);
			SubMeshDescriptor part = mesh.GetSubMesh(i);
			part.bounds = bounds[i];
			mesh.SetSubMesh(i, part, MeshUpdateFlags.DontRecalculateBounds | MeshUpdateFlags.DontValidateIndices);
		}
		mesh.bounds = bounds.Aggregate((a, b) => { a.Encapsulate(b); return a; });
		SetReadable(mesh, false);
	}

	private static void SetBatch(Renderer renderer, Mesh mesh, int first, int count)
	{
		renderer.GetComponent<MeshFilter>().sharedMesh = mesh;
		SerializedObject data = new SerializedObject(renderer);
		data.FindProperty("m_StaticBatchInfo.firstSubMesh").intValue = first;
		data.FindProperty("m_StaticBatchInfo.subMeshCount").intValue = count;
		data.ApplyModifiedPropertiesWithoutUndo();
	}
}
