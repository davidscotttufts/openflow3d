// Runtime for pages made by `openflow3d build --operations --cinema`: scene-operations.js
// with a cinema script (src/cinema). A file of its own, so that other pages don't carry the film.
import { showFilm } from './film.js';
import { mountSite } from './site-page.js';

mountSite({ cinema: showFilm });
