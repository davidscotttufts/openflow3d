# Accessibility and translation

## Keyboard

The view's canvas can take focus (Tab). It announces itself as "Simulation view" and describes these keys to screen readers:

| Key | Action |
|---|---|
| Space or K | Play or pause |
| + / − | Faster or slower (1× to 500×) |
| , / . | Ten seconds back or forward |
| N / P | Select the next or previous load |
| Escape | Clear the selection |
| 1 / 2 / 3 | Orbit, plan or ride view |
| Arrow keys | Pan the camera |
| H | Cycle the heat map |
| S | Read a summary of what is on screen |

To turn the keys off, pass `keyboard: false`. The canvas then becomes a named image.

## Screen readers

- **Summary:** `view.summary()` describes the moment in one paragraph: time, playing or paused, loads in the system, any equipment that is down, and the selected load.
- **Announcements:** `view.announce(text)` reads any text through the view's live region. Keyboard actions announce their result.
- **Buttons:** the standalone page and the React UI mark toggle buttons with `aria-pressed`. The key figures are a labelled region.

## Reduced motion

If the user has asked for reduced motion (`prefers-reduced-motion: reduce`):
- the view does not start playing by itself;
- the camera moves without easing.

To decide for the user, pass `reducedMotion: true | false`. An explicit `autoplay` always wins.

## Translation

All the view's text is in `Strings`: the canvas name, keyboard help, heat-map legend, summary phrases and control labels. To translate, pass the entries you change:

```ts
new FlowView({ container, source, strings: { canvasLabel: 'Simulationsansicht', paused: 'Pausiert', loadsInSystem: (n) => `${n} Ladungen im System` } });
```

React components use the strings of the view they control.

For pages made with `openflow3d build`, give a JSON file of the plain-text entries. A `lang` key sets the page's language:

```sh
openflow3d build plant.json -o plant.html --strings de.json
```

```json
{ "lang": "de", "play": "Abspielen", "pause": "Pause", "speedGroup": "Tempo", "heatOff": "Aus" }
```

Phrases that take a number (`loadsInSystem`, `speed`, …) can only be translated in code. The time display is always hh:mm:ss.
