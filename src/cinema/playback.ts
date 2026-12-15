// Plays a film's cut live: while the view plays with the film's camera, it
// runs each clip at its own speed and jumps over the time between clips. A
// video is made the same way frame by frame (`edit.simTime(s)`).
import type { FlowView } from '../three/view.js';
import type { FilmEdit } from './look.js';

/**
 * Follow `edit` whenever the view is playing and `on()` is true (for a film,
 * while its camera is in charge). At the end it starts again, or stops with
 * `loop: false`. Seeking to a time the cut leaves out goes to the next clip.
 * A speed the viewer picks while it runs is kept until the view is paused.
 * Returns a function that stops following.
 */
export function playEdit(view: FlowView, edit: FilmEdit, o: { on?: () => boolean; loop?: boolean } = {}): () => void {
  let at = -1;
  let mine: number | null = null;
  let theirs = false;
  const pace = (rate: number) => {
    if (mine !== null && view.speed !== mine) theirs = true;
    if (theirs) return;
    if (view.speed !== rate) view.speed = rate;
    mine = rate;
  };
  const find = (t: number) => {
    const inside = edit.clips.findIndex((c) => t >= c.from - 1e-6 && t < c.to);
    if (inside >= 0) return inside;
    const next = edit.clips.findIndex((c) => c.from > t);
    return next < 0 ? 0 : next;
  };
  return view.on('frame', () => {
    if (!view.playing || !(o.on?.() ?? true)) {
      at = -1;
      mine = null;
      theirs = false;
      return;
    }
    const t = view.time;
    let c = edit.clips[at];
    // Elsewhere than where this clip could have got to: the viewer has moved, so find the place again.
    if (!c || t < c.from - 1e-6 || t > c.to + Math.max(2, c.rate * 2)) at = find(t);
    else if (t >= c.to) {
      at++;
      if (at >= edit.clips.length) {
        if (o.loop === false) {
          at = -1;
          view.pause();
          return;
        }
        at = 0;
      }
    } else {
      pace(c.rate);
      return;
    }
    c = edit.clips[at]!;
    pace(c.rate);
    if (t < c.from - 1e-6 || t >= c.to) view.seek(c.from);
  });
}
