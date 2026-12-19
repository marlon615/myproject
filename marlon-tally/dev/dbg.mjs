import * as tf from '@tensorflow/tfjs-node';
import * as V from '../public/shared/vision.js';
const src = (await import('fs')).readFileSync('synth.mjs','utf8');
