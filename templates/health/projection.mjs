const units = Object.freeze({
  steps: ['count',0,Infinity], heart_rate: ['bpm',0,Infinity],
  hrv_sdnn: ['ms',0,Infinity], hrv_rmssd: ['ms',0,Infinity],
  oxygen_saturation: ['percent',0,100], wrist_temperature: ['degC',-Infinity,Infinity],
  wrist_temperature_delta: ['delta_degC',-Infinity,Infinity]
});
const stages = new Set(['awake','light','deep','rem','asleep','unknown']);

function instant(value) {
  if (typeof value !== 'string' || !/(Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new TypeError('Expected an event instant with an explicit offset.');
  }
  return new Date(value).toISOString();
}

// Pass a normalized application reading, not an entire HealthKit or Health Connect record.
// The native adapter must verify the sensor site and metric definition before labeling wrist temperature or HRV.
export function projectHealth(reading, permitted) {
  if (!reading || !permitted.has(reading.type)) return null;
  if (reading.type === 'sleep_stage') {
    if (!stages.has(reading.stage)) throw new RangeError('Unknown sleep stage.');
    const start = instant(reading.start), end = instant(reading.end);
    if (end <= start) throw new RangeError('Invalid sleep interval.');
    return { type: 'sleep_stage', stage: reading.stage, start, end };
  }
  if (!Object.hasOwn(units,reading.type)) return null;
  const [unit,min,max] = units[reading.type];
  if (reading.unit !== unit || !Number.isFinite(reading.value) || reading.value < min || reading.value > max) {
    throw new RangeError('Unexpected health value or unit.');
  }
  return { type:reading.type, value:reading.value, unit, at:instant(reading.at) };
}

export function privatePushMessage() {
  return { title:'新消息', body:'打开应用查看。' };
}
