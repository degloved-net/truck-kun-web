using UnityEditor;
using UnityEditor.Build;
using UnityEditor.Build.Reporting;
using UnityEngine;
using UnityEngine.SceneManagement;

public class LightenScenes : IProcessSceneWithReport
{
	public int callbackOrder => -1;

	public void OnProcessScene(Scene scene, BuildReport report)
	{
		if (report == null)
		{
			return;
		}
		foreach (GameObject root in scene.GetRootGameObjects())
		{
			foreach (Pedestrian pedestrian in root.GetComponentsInChildren<Pedestrian>(true))
			{
				Object.DestroyImmediate(new SerializedObject(pedestrian).FindProperty("refe").objectReferenceValue);
			}
			foreach (PlayerCollisionDetector ring in root.GetComponentsInChildren<PlayerCollisionDetector>(true))
			{
				WebApp.MakeKinematic(ring);
			}
		}
	}
}
