// openflow3d/synth: synthetic training data for camera models (ID pass, masks, COCO, depth, randomisation).
export { idColour, idOf, regionsFromIds, cocoDataset, type MaskRegion, type LabelledFrame, type CocoDataset } from './labels.js';
export { renderIdPass, type IdPassOptions } from './render.js';
export { rleCompress, rleDecompress, rleFromMask, maskFromRle, rleArea, encodePng, encodePngAsync, quantiseDepth, type AsyncDeflate, type CocoRle, type PngImage } from './encode.js';
export { randomiseFrame, colourTemperature, type RandomiseSpec, type FrameParams, type MaterialJitter, type Volume } from './randomise.js';
export { renderSynthFrame, applyRandomisation, synthFrameFiles, synthFrameFilesAsync, compressCoco, type SynthFrameOptions, type SynthFrame, type SynthFrameMetadata, type SynthObject, type CompressedCocoDataset } from './frame.js';
