const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const { HomeAssistant } = require('../lib/ha');

test('HA: volta a tentar quando a ligação fica sem resposta (arranque do PC)', async () => {
  const sockets = [];
  const srv = net.createServer(s => sockets.push(s));
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const ha = new HomeAssistant({ url: `http://127.0.0.1:${srv.address().port}`, token: 'x', authTimeout: 200, log: { log() {}, error() {} } });
  ha.retry = 100;
  ha.start();
  const end = Date.now() + 5000;
  while (sockets.length < 3 && Date.now() < end) await new Promise(r => setTimeout(r, 50));
  ha.stop();
  sockets.forEach(s => s.destroy());
  srv.close();
  assert.ok(sockets.length >= 3, `tentativas: ${sockets.length}`);
});
