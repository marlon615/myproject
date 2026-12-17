import * as tf from '@tensorflow/tfjs-node';
const m = await tf.loadGraphModel('file:///home/user/model/model.json');
const x = tf.zeros([1,480,640,3]);
const t=Date.now();
const y = m.execute(x, 'module_apply_default/MobilenetV2/Conv_1/Relu6');
console.log(y.shape, Date.now()-t);
console.log(m.inputs.map(i=>[i.name,i.shape]));
