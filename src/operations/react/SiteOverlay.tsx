import { useEffect, useMemo, useRef } from 'react';
import { type ViewLike, useView } from '../../react/context.js';
import type { FlowView, ViewMarker } from '../../three/view.js';
import { type FollowOptions, type LabelText, follow as followIt, labelText as text, showPaths, taskLabels } from '../follow.js';
import type { Inspected } from '../inspect.js';
import { workerId } from '../whereabouts.js';
import { type Zone, zoneNames } from '../zones.js';
import type { Site } from './common.js';

export interface SiteOverlayProps {
  site: Site;
  /** The view to draw in: this, or the nearest `<OpenFlowView>`. */
  view?: FlowView | null;
  /** Keep the camera on this one, with the way it goes, and see it through racks. */
  follow?: Inspected | null;
  followOptions?: FollowOptions;
  /** Trucks, people and vehicles with a label of what they do. The one followed has one too. */
  labels?: readonly Inspected[];
  /** Words of the labels. */
  labelText?: LabelText;
  /** Draw the way ahead of those with a label. Default false. */
  paths?: boolean;
  /** Names over the parts of the hall, such as from `zonesOf`. */
  zones?: readonly Zone[];
  /** More markers, such as `doorMarkers(site)`: a view has one set, and this component uses it. */
  markers?: () => readonly ViewMarker[];
}

/** Labels, paths and names in the 3D view, and a camera that follows. Draws nothing in the page itself. */
export function SiteOverlay(props: SiteOverlayProps): null {
  const view = useView(props.view as ViewLike | null | undefined) as unknown as FlowView | null;
  const now = useRef(props);
  now.current = props;
  // Lists and objects written in the render are new each time: what's in them counts.
  const key = (x: unknown) => JSON.stringify(x ?? null);
  const site = useMemo(() => () => (typeof now.current.site === 'function' ? now.current.site() : now.current.site), []);
  const following = key(props.follow);
  const how = key(props.followOptions);
  useEffect(() => {
    const what = now.current.follow;
    return view && what ? followIt(view, site, what, now.current.followOptions) : undefined;
  }, [view, site, following, how]);

  // One person has two ids, see `Inspected`.
  const who = (x: Inspected | null | undefined) => key(x && 'worker' in x ? { worker: workerId(x.worker) } : x);
  const listed = () => {
    const { follow, labels = [] } = now.current;
    return follow && !labels.some((l) => who(l) === who(follow)) ? [...labels, follow] : labels;
  };
  const any = !!(props.labels?.length || props.follow || props.markers);
  const which = key(props.labels);
  useEffect(() => {
    if (!view || !any) return undefined;
    const mine = taskLabels(site, listed, { text: (d) => (now.current.labelText ?? text)(d) });
    view.setMarkers(() => [...mine(), ...(now.current.markers?.() ?? [])]);
    return () => {
      try {
        view.setMarkers(null);
      } catch {
        // The view went first.
      }
    };
  }, [view, site, any, which, following]);
  useEffect(() => (view && props.paths ? showPaths(view, site, () => (now.current.labels ?? []).flatMap((l) => ('worker' in l && who(l) !== who(now.current.follow) ? [l.worker] : []))) : undefined), [view, site, props.paths, which]);
  const places = key(props.zones);
  useEffect(() => (view && now.current.zones?.length ? zoneNames(view, now.current.zones) : undefined), [view, places]);
  return null;
}
