## truck-kun web port

![](screenshot.png)

you need your own copy of [truck-kun is supporting me from another world](https://store.steampowered.com/app/3642010/) (the windows version, steam can download it on linux) and [unity](https://unity.com/releases/editor/archive) 6000.0.67f1 with webgl build support

`recover.sh` takes your game folder. it puts the project in `work/project` and converts it for the web

`build.sh` makes `build/web` and `build/web-lite`, which is the same game for weak computers, without sound, with smaller textures and simpler shadows. it also makes both as single html files you can open without a server, `build/truck-kun.html` and `build/truck-kun-lite.html`

```bash
bash scripts/recover.sh "/path/to/Truck-kun is Supporting Me from Another World"
bash scripts/build.sh
```

if unity isn't in `~/Unity/Hub/Editor`, put `UNITY=/path/to/Unity` before the first command. paths are saved in gitignored `work`

when the game updates, run both again. save your changes as a patch first (see below), `recover.sh` starts over

if the build stops with `Segmentation fault`, run it again

needs linux and `curl tar xz unzip node jq git`

## changes

make changes in `work/project`, then run

```bash
bash scripts/add-patch.sh some-name
```

to add the patch
