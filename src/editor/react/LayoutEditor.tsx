import { type CSSProperties, useEffect, useRef } from 'react';
import { type LayoutEditor as Handle, type LayoutEditorOptions, mountLayoutEditor } from '../three.js';

/** Props of `<LayoutEditor>`: the options of `mountLayoutEditor`, and how the box looks. */
export interface LayoutEditorProps extends LayoutEditorOptions {
  className?: string;
  /** Default: 100% wide, 600 px high. */
  style?: CSSProperties;
  /** Gets the mounted editor (its model, run, edit, fit), and null when it goes. */
  editorRef?: (editor: Handle | null) => void;
}

/**
 * The layout editor as a React component (React 18 and 19). `scenario` (or
 * `model`) is where editing starts: a different one starts again, with an
 * empty history. Follow changes with `onChange`. Experimental.
 */
export function LayoutEditor(props: LayoutEditorProps) {
  const box = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const { scenario, model } = props;
  useEffect(() => {
    const p = latest.current;
    const editor = mountLayoutEditor(box.current!, {
      ...p,
      onChange: (s) => latest.current.onChange?.(s),
      ...(p.onExport && { onExport: (json: string) => latest.current.onExport?.(json) }),
    });
    p.editorRef?.(editor);
    return () => {
      editor.dispose();
      latest.current.editorRef?.(null);
    };
  }, [scenario, model]);
  return <div ref={box} className={props.className} style={{ width: '100%', height: 600, ...props.style }} />;
}
