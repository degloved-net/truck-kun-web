using System.Linq;
using UnityEditor;
using UnityEditor.Build;
using UnityEditor.Build.Reporting;
using UnityEngine;

public static class WebBuild
{
	public static void Build()
	{
		string[] args = System.Environment.GetCommandLineArgs();
		string output = args[System.Array.IndexOf(args, "-webOutput") + 1];

		PlayerSettings.SetUseDefaultGraphicsAPIs(BuildTarget.WebGL, false);
		PlayerSettings.SetGraphicsAPIs(BuildTarget.WebGL, new[] { UnityEngine.Rendering.GraphicsDeviceType.OpenGLES3 });
		PlayerSettings.SetManagedStrippingLevel(NamedBuildTarget.WebGL, ManagedStrippingLevel.Low);
		PlayerSettings.WebGL.exceptionSupport = args.Contains("-webTraces")
			? WebGLExceptionSupport.FullWithStacktrace : WebGLExceptionSupport.FullWithoutStacktrace;
		PlayerSettings.SetAdditionalIl2CppArgs("--enable-divide-by-zero-check");
		PlayerSettings.WebGL.emscriptenArgs = args.Contains("-webNames") ? "--profiling-funcs" : "";
		PlayerSettings.WebGL.compressionFormat = WebGLCompressionFormat.Disabled;
		PlayerSettings.WebGL.decompressionFallback = false;
		PlayerSettings.WebGL.dataCaching = true;
		PlayerSettings.WebGL.initialMemorySize = 64;
		PlayerSettings.WebGL.maximumMemorySize = 4096;
		PlayerSettings.WebGL.memoryGrowthMode = WebGLMemoryGrowthMode.Linear;
		PlayerSettings.WebGL.linearMemoryGrowthStep = 16;
		PlayerSettings.WebGL.powerPreference = WebGLPowerPreference.HighPerformance;
		PlayerSettings.WebGL.template = "PROJECT:TruckKun";
		PlayerSettings.WebGL.wasm2023 = true;
		PlayerSettings.runInBackground = true;
		UnityEditor.WebGL.UserBuildSettings.codeOptimization = UnityEditor.WebGL.WasmCodeOptimization.RuntimeSpeed;

		BuildReport report = BuildPipeline.BuildPlayer(new BuildPlayerOptions
		{
			scenes = EditorBuildSettings.scenes.Where(s => s.enabled).Select(s => s.path).ToArray(),
			target = BuildTarget.WebGL,
			locationPathName = output,
			options = BuildOptions.UncompressedAssetBundle
		});
		if (report.summary.result != BuildResult.Succeeded)
		{
			EditorApplication.Exit(1);
		}
	}
}
