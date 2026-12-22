// Writes a model description as an FMI 3.0 modelDescription.xml (the
// Co-Simulation part): for documentation and to prepare interop with FMI
// tools. It describes the interface only. No binary FMU is built: importing
// or exporting FMUs needs a native FMU runtime, which is planned and needs a
// decision on an optional package (docs/cosim.md).
import { type CosimModel, assertCosimModel, valueReferenceOf, variabilityOf } from './model.js';

export interface ModelDescriptionXmlOptions {
  /** FMI modelIdentifier (the name a binary would have). Default the model name with anything but letters, digits and _ made _. */
  modelIdentifier?: string;
  /** FMI instantiationToken. Default "{openflow3d-<modelIdentifier>}". */
  instantiationToken?: string;
  /** Written as generationTool. Default "openflow3d". */
  generationTool?: string;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c] as string);

/**
 * The model description as FMI 3.0 modelDescription.xml text: the
 * `CoSimulation` element with the capability flags, unit definitions, the
 * variables (Float64, Int64, Boolean, String) with value references,
 * causality, variability and start values, and the model structure
 * (outputs and initial unknowns). Deterministic: no date is written.
 */
export function modelDescriptionXml(model: CosimModel, opts: ModelDescriptionXmlOptions = {}): string {
  const m = assertCosimModel(model);
  const id = opts.modelIdentifier ?? (m.name.replace(/[^A-Za-z0-9_]/g, '_').replace(/^([^A-Za-z_])/, '_$1') || 'model');
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(id)) throw new TypeError(`modelDescriptionXml: modelIdentifier must be letters, digits and _ (a C name), got ${JSON.stringify(id)}`);
  const token = opts.instantiationToken ?? `{openflow3d-${id}}`;
  const caps = m.capabilities ?? {};
  const a = (k: string, v: string | number | boolean | undefined) => (v === undefined ? '' : ` ${k}="${esc(String(v))}"`);
  const lines: string[] = ['<?xml version="1.0" encoding="UTF-8"?>'];
  lines.push(`<fmiModelDescription${a('fmiVersion', '3.0')}${a('modelName', m.name)}${a('instantiationToken', token)}${a('description', m.description)}${a('generationTool', opts.generationTool ?? 'openflow3d')}${a('variableNamingConvention', 'structured')}>`);
  lines.push(
    `  <CoSimulation${a('modelIdentifier', id)}${a('canHandleVariableCommunicationStepSize', true)}${a('fixedInternalStepSize', caps.fixedInternalStepSize)}${a('canGetAndSetFMUState', caps.canGetAndSetState === true)}${a('canSerializeFMUState', false)}${a('mightReturnEarlyFromDoStep', caps.mightReturnEarly === true)}${a('canReturnEarlyAfterIntermediateUpdate', false)}${a('hasEventMode', false)}${a('providesIntermediateUpdate', false)}/>`,
  );
  const units = [...new Set(m.variables.filter((v) => v.type === 'Float64').map((v) => v.unit).filter((u): u is string => !!u))].sort();
  if (units.length) {
    lines.push('  <UnitDefinitions>');
    for (const u of units) lines.push(`    <Unit${a('name', u)}/>`);
    lines.push('  </UnitDefinitions>');
  }
  if (m.stepSize !== undefined) lines.push(`  <DefaultExperiment${a('stepSize', m.stepSize)}/>`);
  lines.push('  <ModelVariables>');
  m.variables.forEach((v, i) => {
    const vb = variabilityOf(v);
    // FMI 3.0: outputs are calculated from the start; inputs and parameters exact from their start.
    const initial = v.causality === 'output' && vb !== 'constant' ? (v.start !== undefined ? 'exact' : 'calculated') : undefined;
    const start = v.start === undefined || (v.causality === 'output' && initial === 'calculated') ? undefined : v.start;
    const note = v.bind ? ` <!-- ${esc(Object.entries(v.bind).map(([k, x]) => `${k}=${x}`).join(' ')).replace(/--/g, '- -')} -->` : '';
    lines.push(
      `    <${v.type}${a('name', v.name)}${a('valueReference', valueReferenceOf(m, i))}${a('description', v.description)}${a('causality', v.causality)}${a('variability', vb)}${a('initial', initial)}${v.type === 'Float64' ? a('unit', v.unit) : ''}${v.type === 'String' ? '' : a('start', start)}${v.type === 'String' && start !== undefined ? `>\n      <Start${a('value', start)}/>\n    </${v.type}>` : '/>'}${note}`,
    );
  });
  lines.push('  </ModelVariables>');
  lines.push('  <ModelStructure>');
  m.variables.forEach((v, i) => {
    if (v.causality === 'output') lines.push(`    <Output${a('valueReference', valueReferenceOf(m, i))}/>`);
  });
  m.variables.forEach((v, i) => {
    if (v.causality === 'output' && variabilityOf(v) !== 'constant' && v.start === undefined) lines.push(`    <InitialUnknown${a('valueReference', valueReferenceOf(m, i))}/>`);
  });
  lines.push('  </ModelStructure>');
  lines.push('</fmiModelDescription>');
  return `${lines.join('\n')}\n`;
}
