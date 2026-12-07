/** Colours (0xRRGGBB) and lighting for a scene. Every value can be overridden. */
export interface Theme {
  background: number;
  floor: number;
  grid: number;
  /** Conveyor belt or roller surface. */
  belt: number;
  /** Conveyor side frames and legs. */
  frame: number;
  /** Rack uprights. */
  upright: number;
  /** Rack beams. */
  beam: number;
  shuttle: number;
  lift: number;
  station: number;
  operator: number;
  /** Default load colour when a load has no `color`. */
  load: number;
  /** Colour of the selected load and its marker. */
  highlight: number;
  /** Colour of a hovered load. */
  hover: number;
  /** Text and panel colours for the tooltip and labels (CSS). */
  labelText: string;
  labelBackground: string;
  shadows: boolean;
}

export const defaultTheme: Theme = {
  background: 0xeef1f4,
  floor: 0xdfe3e8,
  grid: 0xc9ced6,
  belt: 0x3a3f47,
  frame: 0x8a929c,
  upright: 0x4f6d8f,
  beam: 0xe0882f,
  shuttle: 0x2f3640,
  lift: 0x5b6673,
  station: 0xb8c0ca,
  operator: 0x6b7f99,
  load: 0x3d7cc9,
  highlight: 0xffb000,
  hover: 0x8fd3ff,
  labelText: '#11161c',
  labelBackground: 'rgba(255,255,255,0.94)',
  shadows: true,
};

export const darkTheme: Theme = {
  ...defaultTheme,
  background: 0x15181d,
  floor: 0x1e2228,
  grid: 0x2b3038,
  belt: 0x23272d,
  frame: 0x5d6570,
  upright: 0x3f5a78,
  beam: 0xc0702a,
  shuttle: 0x9aa4b0,
  lift: 0x76818e,
  station: 0x4a525c,
  operator: 0x8ea3be,
  labelText: '#eef2f6',
  labelBackground: 'rgba(24,28,34,0.94)',
};
