import { CanvasTexture, DoubleSide, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace } from 'three';
import { menuButtonRect } from './logic.js';

/** A button as a panel draws it. */
export interface PanelButton {
  label: string;
  enabled: boolean;
}

/**
 * A flat panel of text in the scene (the menu and the inspector), drawn on a
 * canvas. Without a 2D canvas (a test's DOM) it is a plain panel; `lines`
 * still holds what it would show.
 */
export class TextPanel {
  readonly mesh: Mesh<PlaneGeometry, MeshBasicMaterial>;
  /** The text shown, line by line (buttons as "[label]", disabled ones as "(label)"). */
  lines: string[] = [];
  private readonly canvas: HTMLCanvasElement | null;
  private readonly g: CanvasRenderingContext2D | null;
  private readonly texture: CanvasTexture | null;
  private drawn = '';

  /** `width` and `height` in metres; `px` canvas pixels per metre. */
  constructor(
    readonly width: number,
    readonly height: number,
    px = 1400,
  ) {
    let g: CanvasRenderingContext2D | null = null;
    let canvas: HTMLCanvasElement | null = null;
    if (typeof document !== 'undefined') {
      canvas = document.createElement('canvas');
      canvas.width = Math.round(width * px);
      canvas.height = Math.round(height * px);
      try {
        g = canvas.getContext('2d');
      } catch {
        // No canvas here (a test's DOM): a plain panel.
      }
    }
    this.canvas = g ? canvas : null;
    this.g = g;
    this.texture = g && canvas ? new CanvasTexture(canvas) : null;
    if (this.texture) this.texture.colorSpace = SRGBColorSpace;
    const mat = new MeshBasicMaterial({ color: this.texture ? 0xffffff : 0x1d2733, map: this.texture, transparent: true, opacity: 0.96, side: DoubleSide, depthTest: false });
    this.mesh = new Mesh(new PlaneGeometry(width, height), mat);
    // Drawn over the scene, so equipment never hides the menu.
    this.mesh.renderOrder = 1000;
  }

  /** Show a title, a status line and buttons (the menu), redrawing only when something changed. */
  drawMenu(title: string, status: string, buttons: readonly PanelButton[]): void {
    const lines = [title, status, ...buttons.map((b) => (b.enabled ? `[${b.label}]` : `(${b.label})`))];
    if (!this.change(lines)) return;
    const { g, canvas } = this;
    if (!g || !canvas) return;
    const W = canvas.width;
    const H = canvas.height;
    this.back(g, W, H);
    g.fillStyle = '#ffffff';
    g.font = `600 ${Math.round(H * 0.075)}px system-ui, sans-serif`;
    g.textBaseline = 'middle';
    g.fillText(title, W * 0.05, H * 0.07, W * 0.9);
    g.fillStyle = '#b9c4cf';
    g.font = `${Math.round(H * 0.06)}px system-ui, sans-serif`;
    g.fillText(status, W * 0.05, H * 0.16, W * 0.9);
    g.textAlign = 'center';
    g.font = `600 ${Math.round(H * 0.065)}px system-ui, sans-serif`;
    buttons.forEach((b, i) => {
      const r = menuButtonRect(i, buttons.length);
      const pad = W * 0.015;
      const x = r.x * W + pad;
      const y = r.y * H + pad;
      const w = r.w * W - 2 * pad;
      const h = r.h * H - 2 * pad;
      g.fillStyle = b.enabled ? '#2f6fd6' : '#3a4450';
      g.beginPath();
      g.roundRect?.(x, y, w, h, h * 0.2);
      if (!g.roundRect) g.rect(x, y, w, h);
      g.fill();
      g.fillStyle = b.enabled ? '#ffffff' : '#8792a0';
      g.fillText(b.label, x + w / 2, y + h / 2, w * 0.92);
    });
    g.textAlign = 'left';
    this.texture!.needsUpdate = true;
  }

  /** Show text (the inspector): lines, wrapped to the panel. */
  drawText(text: string, hint = ''): void {
    const lines = text.split('\n');
    if (hint) lines.push('', hint);
    if (!this.change(lines)) return;
    const { g, canvas } = this;
    if (!g || !canvas) return;
    const W = canvas.width;
    const H = canvas.height;
    this.back(g, W, H);
    const size = Math.round(H * 0.11);
    g.textBaseline = 'top';
    let y = H * 0.08;
    lines.forEach((l, i) => {
      g.font = `${i === 0 ? '600 ' : ''}${size}px system-ui, sans-serif`;
      g.fillStyle = i === 0 ? '#ffffff' : l === hint ? '#8792a0' : '#d5dde5';
      if (y + size < H) g.fillText(l, W * 0.05, y, W * 0.9);
      y += size * 1.3;
    });
    this.texture!.needsUpdate = true;
  }

  private change(lines: string[]): boolean {
    const key = lines.join('\n');
    if (key === this.drawn) return false;
    this.drawn = key;
    this.lines = lines;
    return true;
  }

  private back(g: CanvasRenderingContext2D, W: number, H: number): void {
    g.clearRect(0, 0, W, H);
    g.fillStyle = 'rgba(22, 30, 40, 0.92)';
    g.fillRect(0, 0, W, H);
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.texture?.dispose();
  }
}
