// Ficha do aparelho e filtro dos comandos que o tablet pode pedir (lib/stweb.js)
const { test } = require('node:test');
const assert = require('node:assert');
const { stDetails, stCheckCommand } = require('../lib/stweb');

const curtain = { caps: { 'windowShade.windowShade': 'partially open', 'windowShadeLevel.shadeLevel': 72, 'signalStrength.rssi': -27 } };
const light = { caps: { 'switch.switch': 'off', 'switchLevel.level': 100, 'colorTemperature.colorTemperature': 3000 } };
const robot = { caps: { 'robotCleanerOperatingState.operatingState': 'stopped', 'robotCleanerOperatingState.supportedCommands': ['pause', 'start', 'goHome'], 'mode.mode': 'Auto, Vacuum and Mop', 'mode.supportedModes': ['Quiet, Mop Only', 'Auto, Vacuum and Mop'] } };
const camera = { caps: { 'videoStream.stream': { InHomeURL: 'rtsp://x' }, 'motionSensor.motion': 'inactive' } };

test('leituras traduzidas e sem dados sensíveis', () => {
  const c = stDetails(curtain);
  assert.deepEqual(c.readings.map(r => r.value), ['Entreaberta']);   // o sinal (diagnóstico) fica de fora
  assert.ok(!JSON.stringify(stDetails(camera)).includes('rtsp'));
});

test('nível: aceita e limita o valor', () => {
  const det = stDetails(curtain);
  assert.deepEqual(stCheckCommand(det, 'windowShadeLevel', 'setShadeLevel', 150), [100]);
  assert.deepEqual(stCheckCommand(det, 'windowShadeLevel', 'setShadeLevel', '40'), [40]);
  assert.equal(stCheckCommand(det, 'windowShadeLevel', 'setShadeLevel', 'abc'), null);
});

test('comandos fora da ficha são recusados', () => {
  assert.equal(stCheckCommand(stDetails(curtain), 'lock', 'unlock'), null);
  assert.equal(stCheckCommand(stDetails(light), 'windowShade', 'open'), null);
  assert.equal(stCheckCommand(stDetails(robot), 'robotCleanerOperatingState', 'selfDestruct'), null);
});

test('aspirador: botões e modos válidos', () => {
  const det = stDetails(robot);
  assert.deepEqual(stCheckCommand(det, 'robotCleanerOperatingState', 'goHome'), []);
  assert.deepEqual(stCheckCommand(det, 'mode', 'setMode', 'Quiet, Mop Only'), ['Quiet, Mop Only']);
  assert.equal(stCheckCommand(det, 'mode', 'setMode', 'Turbo'), null);
  assert.equal(det.controls.find(c => c.cap === 'mode').valueLabel, 'Auto · aspirar e lavar');
});

test('temperatura da cor dentro de 2200–6500 K', () => {
  assert.deepEqual(stCheckCommand(stDetails(light), 'colorTemperature', 'setColorTemperature', 1000), [2200]);
});

// Máquinas da roupa: arrancar só com o controlo remoto ativado na própria máquina
const { stToDevice, stCommandFor } = require('../lib/stweb');
const washer = (remote, extra = {}) => ({ caps: { 'washerOperatingState.machineState': 'stop', 'washerOperatingState.washerJobState': 'none', 'remoteControlStatus.remoteControlEnabled': remote, 'samsungce.washerOperatingState.remainingTime': 163, ...extra } });

test('máquina parada: remoto desligado ou ligado, com ciclo preparado', () => {
  const off = stToDevice({ type: 'laundry', phase: 'idle' }, washer('false'));
  assert.equal(off.phase, 'idle');
  assert.equal(off.remote, false);
  const on = stToDevice({ type: 'laundry', phase: 'idle' }, washer('true'));
  assert.equal(on.remote, true);
  assert.equal(on.prepMin, 163);
});

test('máquina: arrancar/retomar é setMachineState run; pausar é pause', () => {
  const d = washer('true');
  assert.deepEqual(stCommandFor({ type: 'laundry' }, d, true)[0], { component: 'main', capability: 'washerOperatingState', command: 'setMachineState', arguments: ['run'] });
  assert.equal(stCommandFor({ type: 'laundry' }, d, false)[0].arguments[0], 'pause');
});
