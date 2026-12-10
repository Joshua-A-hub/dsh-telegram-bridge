/**
 * Bundle doctor: validates the manifest, the patch, the locale files and that
 * `apply()` stays inert without a token. Read-only; installs nothing.
 *
 * Must run on the DSH runtime (Electron as Node) so `js-yaml` resolves from the
 * installation: ELECTRON_RUN_AS_NODE=1 "<electron>" test/check-bundle.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startFakeTelegram } from './fake-telegram.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

async function waitFor(predicate, timeoutMs, message) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(message);
}
const pkg = JSON.parse(read('package.json'));

assert.equal(pkg.type, 'module', 'package.json debe ser ESM');
assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml', 'dsh.bundle.patch declarado');
assert.ok(pkg.exports['.'], 'export raíz');
assert.ok(pkg.exports['./locale/*.json'], 'export de locales');
assert.ok(pkg.exports['./icon'], 'export del icono');

for (const file of pkg.files) {
  if (file.includes('*')) continue;
  assert.ok(fs.existsSync(path.join(root, file)), `falta "${file}" declarado en files`);
}

// Every runtime file must be reachable through `files`.
for (const dir of ['src']) {
  for (const entry of fs.readdirSync(path.join(root, dir))) {
    assert.ok(pkg.files.includes('src'), `"${dir}/${entry}" debe viajar en el paquete`);
  }
}

const require = createRequire(path.join(process.env.DSH_INSTALL_DIR ?? '.', 'package.json'));
const yaml = require('js-yaml');
const patch = yaml.load(read('cordis.patch.yml'));
const row = patch?.[0]?.insert?.[0];
assert.equal(row?.name, pkg.name, 'la fila del patch debe montar este paquete');
assert.equal(row?.config?.enabled, false, 'la fila arranca apagada');
assert.ok(row?.id, 'la fila necesita id');

for (const locale of fs.readdirSync(path.join(root, 'locale'))) {
  const data = JSON.parse(read(path.join('locale', locale)));
  assert.ok(data.meta?.title, `${locale}: falta meta.title`);
  assert.ok(data.meta?.description, `${locale}: falta meta.description`);
  if (data.meta.detail) {
    assert.ok(fs.existsSync(path.join(root, data.meta.detail)), `${locale}: falta ${data.meta.detail}`);
  }
}

const icon = read('icon.svg');
assert.ok(icon.trimStart().startsWith('<svg'), 'el icono debe ser SVG');

const plugin = await import(pathToFileURL(path.join(root, 'index.js')).href);
assert.equal(typeof plugin.apply, 'function', 'index.js exporta apply');

const logs = [];
const fakeCtx = {
  logger: (namespace) => ({
    info: (line) => logs.push(`${namespace}: ${line}`),
    warn: (line) => logs.push(`${namespace}: warn: ${line}`),
  }),
  effect: (fn) => fn(),
};
const result = plugin.apply(fakeCtx, { tokenFile: path.join(root, '.no-such-token') });
assert.equal(result, undefined, 'apply no devuelve nada');
await waitFor(
  () => logs.some((line) => /sin token/i.test(line)),
  2000,
  'sin token debe avisar en el log',
);

// With a token and a fake Telegram, the plugin entry must boot, connect and stay off.
const fake = await startFakeTelegram();
const tmpState = path.join(os.tmpdir(), `dsh-telegram-check-${process.pid}.json`);
let bridge;
plugin.apply(fakeCtx, {
  token: fake.token,
  baseUrl: fake.url,
  stateFile: tmpState,
  onBridge: (instance) => {
    bridge = instance;
  },
});
await waitFor(() => bridge !== undefined, 5000, 'no creó el puente');
try {
  await waitFor(() => bridge.botUsername === 'fake_warrior_bot', 5000, 'no se conectó al bot falso');
  assert.equal(bridge.enabled, false, 'arranca apagado');
  assert.match(bridge.state.pairingCode ?? '', /^\d{6}$/, 'genera código de emparejamiento');
  const persisted = JSON.parse(fs.readFileSync(tmpState, 'utf8'));
  assert.match(persisted.pairingCode ?? '', /^\d{6}$/, 'el código queda en el estado para verificarlo');
  await bridge.setEnabled(true);
  assert.equal(bridge.enabled, true, '/on lo enciende');
  await bridge.setEnabled(false);
} finally {
  await bridge.stop();
  await fake.close();
  fs.rmSync(tmpState, { force: true });
}

console.log('PASS  manifest, patch, locales, detalle e icono válidos');
console.log('PASS  la fila arranca apagada');
console.log('PASS  apply() es inerte sin token');
console.log('PASS  con token arranca, conecta, empareja y queda apagado');
console.log('\n4 comprobaciones OK');
