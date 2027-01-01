using MenuSystem;
using TMPro;
using UnityEngine;
using UnityEngine.UI;

public static class WebMenu
{
	public static void Add(Transform canvas)
	{
		Transform title = canvas.Find("Menus/Title Screen");
		GameObject version = title.Find("Build Version").gameObject;
		AddLine(version, "Web Port Version 0", 91f);
		GameObject author = AddLine(version, "Port by Cirsius", 53f);
		author.GetComponent<TextMeshProUGUI>().raycastTarget = true;
		Button link = author.AddComponent<Button>();
		link.navigation = new Navigation { mode = Navigation.Mode.None };
		link.onClick.AddListener(() => Application.OpenURL("https://cirsius.net"));
		ReplaceQuit(title.Find("Content/Buttons/Quit").gameObject);
	}

	private static GameObject AddLine(GameObject version, string words, float height)
	{
		GameObject line = Object.Instantiate(version, version.transform.parent);
		line.name = words;
		Object.DestroyImmediate(line.GetComponent<BuildVersion>());
		TextMeshProUGUI text = line.GetComponent<TextMeshProUGUI>();
		text.text = words;
		RectTransform area = text.rectTransform;
		area.anchoredPosition = new Vector2(area.anchoredPosition.x, height);
		area.sizeDelta = new Vector2(330f, 38f);
		return line;
	}

	private static void ReplaceQuit(GameObject quit)
	{
		Object.DestroyImmediate(quit.GetComponent<MenuButtonModalCall>());
		Object.DestroyImmediate(quit.GetComponent<MenuInputPrompt>());
		quit.GetComponentInChildren<TextMeshProUGUI>(includeInactive: true).text = "GitHub";
		Button button = quit.GetComponent<Button>();
		button.onClick = new Button.ButtonClickedEvent();
		button.onClick.AddListener(() => Application.OpenURL("https://github.com/degloved-net/truck-kun-web"));
	}
}
