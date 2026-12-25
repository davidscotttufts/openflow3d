# Accessibility and translation

## Keyboard

The view's canvas can take focus (Tab). It announces itself as "Simulation view" and describes these keys to screen readers:

| Key | Action |
|---|---|
| Space or K | Play or pause |
| + / − | Faster or slower (1× to 500×) |
| , / . | Ten seconds back or forward |
| N / P | Select the next or previous load |
| Escape | Clear the selection (a load, person, vehicle or machine) |
| 1 / 2 / 3 / 4 | Orbit, plan, ride or walk view |
| Arrow keys | Pan the camera (in the walk view: walk and turn; W, A, S, D and Q, E also work, Shift hurries) |
| H | Cycle the heat map |
| I | Read a summary of what is on screen, in every view |
| S | Read the summary too, except in the walk view, where S and Shift+S walk back |

Letter keys work with Caps Lock on. The walk letters go by where the key is, not what it types, so on an AZERTY keyboard the keys in the W, A, S, D places walk too.

To turn the keys off, pass `keyboard: false`. The canvas then becomes a named image. With a canvas you pass in (`renderer`), `dispose()` gives it back the `tabindex`, `role`, `aria-label` and `aria-describedby` it had, and its inline style. It also puts back the container's inline `position`, which the view sets to `relative` when the container has none.

## Screen readers

- **Summary:** `view.summary()` describes the moment in one paragraph: time, playing or paused, loads in the system, any equipment that is down, and the selected load.
- **Announcements:** `view.announce(text)` reads any text through the view's live region. Keyboard actions announce their result.
- **Pages made with `build`:** the canvas inside `#view` is the named, focusable element; `#view` itself has no role, so screen readers reach the canvas and its keyboard help (an `img` role around it would hide them).
- **Buttons:** the standalone page and the React UI mark toggle buttons with `aria-pressed`. The key figures are a labelled region.

## Reduced motion

If the user has asked for reduced motion (`prefers-reduced-motion: reduce`):
- the view does not start playing by itself;
- the camera moves without easing.

To decide for the user, pass `reducedMotion: true | false`. An explicit `autoplay` always wins.

## Translation

All the view's text is in `Strings`: the canvas name, keyboard help, heat-map legend, summary phrases, control labels, the default load label and equipment tooltips (`loadAt`, `loadTo`, `loadInSystem`, `duration`, `nodeStation`, `nodeAisle`, `nodeConveyor`), the names of people, vehicles and machines you can select or ride (`rider`, as in "Forklift 2 (fl)" or "crew, person 1"), the standalone page's warm-up line (`warmingUp`), and the React kit's labels (`restart`, `inspectorAt`, `chartSummary`, `capacityTitle`, …). Every entry has an English default. Only the profiling overlay (`stats: true`) stays English; it is for developers and hidden from screen readers. To translate, pass the entries you change:

<!-- ts-prelude
import type { Timeline } from 'openflow3d';
import { FlowView } from 'openflow3d/three';
declare const container: HTMLElement;
declare const source: Timeline;
-->

```ts
new FlowView({ container, source, strings: { canvasLabel: 'Simulationsansicht', paused: 'Pausiert', loadsInSystem: (n) => `${n} Ladungen im System` } });
```

Each entry must be the same kind as the English one: text, or a function for phrases that take values. A wrong kind (text for `loadsInSystem`, say) throws a `TypeError` naming the key when the view is built. A key that isn't a string key (a typo) logs a warning in development, with the closest key.

React components use the strings of the view they control. `LineChart`, `CapacityCurve` and `ScenarioSliders`, which can stand alone, also take a `strings` prop. `defaultDescribe`, `defaultDescribeNode` and `formatDuration` take the strings as an optional last argument.

For pages made with `openflow3d build`, give a JSON file of the plain-text entries. A `lang` key sets the page's language:

```sh
openflow3d build plant.json -o plant.html --strings de.json
```

```json
{ "lang": "de", "play": "Abspielen", "pause": "Pause", "speedGroup": "Tempo", "heatOff": "Aus" }
```

The evidence panel and the equipment card of a page built with `--proof` or from equipment records take their words from the same file: `evidence`, `evidenceCheck`, `evidencePass`, `evidenceWarn`, `evidenceFail`, `evidenceNotRerun`, `evidenceRerunSame`, `evidenceProofSays`, `evidenceChanged`, `evidenceOtherScenario`, `evidenceOwnFigures`, `evidenceThisRun`, `evidenceSeeds`, `equipmentRecord`, `equipmentMtbf`, `equipmentMttr` and the rest. In `defaultStrings` the new evidence keys are empty: their English text is in the page runtime that shows them (`scene-evidence.js`), so the other bundles stay small. The panel's KPIs are formatted as the KPI box formats them: utilisation KPIs as percentages, in the page's locale.

Phrases that take a number (`loadsInSystem`, `speed`, …) can only be translated in code. `build` refuses a strings file that sets one of them, and warns about unknown keys. A strings file that isn't a JSON object, or whose `lang` isn't a language tag, is an error naming the strings file. The time display is always hh:mm:ss (negative and NaN times show as 00:00:00, in `clock()` and React's `formatClock` alike; `formatDuration` shows them as 0 s).

### Numbers

KPI values are formatted with `Intl.NumberFormat`. The `locale` string (a BCP 47 tag such as `"de-DE"`) sets the locale; it is text, so it works in a strings file too. Left empty (the default), the page made by `build` uses its `lang` (else en-US), so `"lang": "de"` shows `1.234` and `25 %`, and the heat legend `0 %` and `100 %` (the view's legend uses `locale`, else en-US); React's `KpiPanel` and `CapacityCurve` use the browser's locale. A tag that `Intl` doesn't accept is a `TypeError` naming `strings.locale` (an error naming the file, for `build`).

## Automated checks

`test/page-a11y.test.ts` builds a page with `openflow3d build`'s page shell and runtime in jsdom and runs [axe-core](https://github.com/dequelabs/axe-core) on it (the WCAG 2.0/2.1 A and AA rules and axe's best practices), failing on any violation. Every part of the page sits in a landmark: the scene in `<main>`, the controls in a `<header>`, the key figures in a named region. jsdom does no layout or painting, so colour contrast is not checked there, and neither are the WebGL pixels; check those in a browser (for example with the axe browser extension). The React kit and FlowView have structural tests of their roles, names and keyboard handling (`test/react-view.test.tsx`, `test/view.test.ts`).
