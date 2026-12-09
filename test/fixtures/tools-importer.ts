// A page module that calls a stubbed authoring tool directly (not through the
// scenario index): the openflow3d.js build guard must refuse it, since in that
// script it would get the stub.
import { dxfToLayout } from '../../src/scenario/layout.js';

export const readPlan = (text: string) => dxfToLayout(text);
