using System.Runtime.InteropServices;
using UnityEngine;

public static class WebAudio
{
#if UNITY_WEBGL && !UNITY_EDITOR
	[DllImport("__Internal")] private static extern void SelectMixerGroup(string group);
	[DllImport("__Internal")] private static extern void SetMixerVolume(string group, float decibels);
	[DllImport("__Internal")] private static extern void SetMixerSnapshot(string snapshot, float duration);
#else
	private static void SelectMixerGroup(string group) { }
	private static void SetMixerVolume(string group, float decibels) { }
	private static void SetMixerSnapshot(string snapshot, float duration) { }
#endif

	public static void SetVolume(string parameter, float decibels) => SetMixerVolume(parameter.Replace(" Volume", ""), decibels);

	public static void SetSnapshot(string snapshot, float duration) => SetMixerSnapshot(snapshot, duration);

	public static void PlayMixed(this AudioSource source)
	{
		SelectMixerGroup(source.outputAudioMixerGroup != null ? source.outputAudioMixerGroup.name : "Master");
		source.Play();
		float pitch = source.pitch;
		source.pitch = pitch + 0.001f;
		source.pitch = pitch;
		SelectMixerGroup("");
	}
}
