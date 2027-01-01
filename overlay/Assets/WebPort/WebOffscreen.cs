using UnityEngine;

public class WebOffscreen : MonoBehaviour
{
	private Animator _animator;

	public static void Watch(Animator animator)
	{
		var skin = animator ? animator.GetComponentInChildren<SkinnedMeshRenderer>() : null;
		if (skin)
		{
			animator.cullingMode = AnimatorCullingMode.CullCompletely;
			animator.keepAnimatorStateOnDisable = true;
			skin.gameObject.AddComponent<WebOffscreen>()._animator = animator;
		}
	}

	private void Start() => _animator.enabled = GetComponent<Renderer>().isVisible;

	private void OnBecameVisible() => _animator.enabled = true;

	private void OnBecameInvisible() => _animator.enabled = false;
}
