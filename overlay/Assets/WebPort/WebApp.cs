using System.Reflection;
using System.Runtime.InteropServices;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.Rendering.Universal;

public static class WebApp
{
#if UNITY_WEBGL && !UNITY_EDITOR
	[DllImport("__Internal")] public static extern void SyncFiles();
	[DllImport("__Internal")] public static extern void ConfineCursor(bool confine);
	[DllImport("__Internal")] private static extern bool IsSmallDevice();
	[DllImport("__Internal")] private static extern bool IsLite();
#else
	public static void SyncFiles() { }
	public static void ConfineCursor(bool confine) { }
	private static bool IsSmallDevice() => false;
	private static bool IsLite() => false;
#endif

	public static bool Small { get; private set; }

	[RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.BeforeSceneLoad)]
	private static void LowerQuality()
	{
		Small = IsSmallDevice();
		if (!Small || !(GraphicsSettings.currentRenderPipeline is UniversalRenderPipelineAsset asset))
		{
			return;
		}
		asset.renderScale = 0.75f;
		Set(asset, "m_SoftShadowQuality", SoftShadowQuality.Low);
		if (IsLite())
		{
			asset.shadowCascadeCount = 2;
			asset.shadowDistance = 100f;
			asset.mainLightShadowmapResolution = 1024;
			asset.additionalLightsShadowmapResolution = 1024;
		}
		foreach (ScriptableRendererFeature feature in asset.rendererDataList[0].rendererFeatures)
		{
			if (feature.name == "ScreenSpaceAmbientOcclusion")
			{
				feature.SetActive(false);
			}
		}
	}

	private static void Set(UniversalRenderPipelineAsset asset, string field, object value) =>
		typeof(UniversalRenderPipelineAsset).GetField(field, BindingFlags.NonPublic | BindingFlags.Instance).SetValue(asset, value);

	public static void MakeKinematic(Component mover)
	{
		if (!mover.TryGetComponent(out Rigidbody body))
		{
			body = mover.gameObject.AddComponent<Rigidbody>();
		}
		body.isKinematic = true;
	}

	public static Resolution[] Resolutions => new[]
	{
		new Resolution { width = Screen.width, height = Screen.height, refreshRateRatio = new RefreshRate { numerator = 60, denominator = 1 } }
	};

	public static DisplayInfo Display => new DisplayInfo
	{
		name = "Browser", width = Screen.width, height = Screen.height,
		refreshRate = new RefreshRate { numerator = 60, denominator = 1 }, workArea = new RectInt(0, 0, Screen.width, Screen.height)
	};

	public static void Quit() => Debug.Log("can't quit a web page");
}
