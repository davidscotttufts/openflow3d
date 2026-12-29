// Runtime for pages made by `openflow3d build --operations --cinema`: scene-operations.js
// with a cinema script (src/cinema). A file of its own, so that other pages don't carry the film.
import { buildOperations } from '../operations/build.js';
import { showFilm } from './film.js';
import { mountSite } from './site-page.js';

// The film's forklifts and follow shots are planned from a run with the operations too, as the view's.
mountSite({ cinema: (d, view, o) => showFilm(d, view, { ...o, build: (sim, s) => buildOperations(sim, s, d.operations) }) });
