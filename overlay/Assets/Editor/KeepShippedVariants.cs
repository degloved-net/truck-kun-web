using System.Collections.Generic;
using System.IO;
using System.Linq;
using UnityEditor.Build;
using UnityEditor.Rendering;
using UnityEngine;

public class KeepShippedVariants : IPreprocessShaders
{
	private class Pass
	{
		public HashSet<string> keywords;
		public HashSet<string> sets;
	}

	private readonly Dictionary<string, Pass> passes = new Dictionary<string, Pass>();

	public int callbackOrder => 0;

	public KeepShippedVariants()
	{
		foreach (string line in File.ReadAllLines("shipped-variants.txt"))
		{
			string[] cells = line.Split('\t');
			passes[cells[0] + "/" + cells[1]] = new Pass
			{
				keywords = new HashSet<string>(cells[2].Split(' ')),
				sets = new HashSet<string>(cells[3].Split('|'))
			};
		}
	}

	public void OnProcessShader(Shader shader, ShaderSnippetData snippet, IList<ShaderCompilerData> data)
	{
		if (!passes.TryGetValue($"{shader.name}/{snippet.pass.SubshaderIndex}/{snippet.pass.PassIndex}", out Pass pass))
		{
			return;
		}
		int before = data.Count;
		for (int i = data.Count - 1; i >= 0; i--)
		{
			IEnumerable<string> used = data[i].shaderKeywordSet.GetShaderKeywords()
				.Select(k => k.name).Where(pass.keywords.Contains).OrderBy(k => k, System.StringComparer.Ordinal);
			if (!pass.sets.Contains(string.Join(" ", used)))
			{
				data.RemoveAt(i);
			}
		}
		if (data.Count == 0)
		{
			throw new BuildFailedException($"no shipped variant of {shader.name} pass {snippet.pass.PassIndex} was left");
		}
		Debug.Log($"[variants] {shader.name} {snippet.pass.SubshaderIndex}/{snippet.pass.PassIndex} {snippet.shaderType}: {before} -> {data.Count} of {pass.sets.Count} shipped");
	}
}
