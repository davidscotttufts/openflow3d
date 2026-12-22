// Data files the example pages import; scripts/build-demo.mjs bundles them (JSON as data, JSON lines and CSV as text).
declare module '*.jsonl' {
  const text: string;
  export default text;
}
declare module '*.csv' {
  const text: string;
  export default text;
}
declare module '*.json' {
  const data: unknown;
  export default data;
}
