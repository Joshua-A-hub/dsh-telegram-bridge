#!/usr/bin/env node
/**
 * Corre las suites offline del proyecto, en orden, y resume el resultado.
 * No toca la red ni tu DSH: los tests usan un servidor falso de Telegram.
 *
 * Uso: node scripts/verify.mjs
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const suites = [
  ['puente', 'test/smoke.mjs'],
  ['conversaciones (M2)', 'test/m2.mjs'],
  ['aprobaciones (M3)', 'test/m3.mjs'],
  ['avisos del agente (M4)', 'test/m4.mjs'],
  ['imágenes y menú (M5)', 'test/m5.mjs'],
  ['títulos y detener (M6)', 'test/m6.mjs'],
  ['crear conversación (M7)', 'test/m7.mjs'],
];

/**
 * Run one suite with its output redirected to a file.
 * Pipes are avoided on purpose: some sandboxes deny them (spawn EPERM), and a
 * file keeps the output readable when several suites run in a row.
 */
const run = (file) =>
  new Promise((resolve) => {
    const logFile = path.join(os.tmpdir(), `dsh-telegram-verify-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.log`);
    const fd = fs.openSync(logFile, 'w');
    const finish = (code, extra = '') => {
      try {
        fs.closeSync(fd);
      } catch {}
      let output = extra;
      try {
        output += fs.readFileSync(logFile, 'utf8');
      } catch {}
      try {
        fs.rmSync(logFile, { force: true });
      } catch {}
      resolve({ code, output });
    };
    const child = spawn(process.execPath, [file], { cwd: root, stdio: ['ignore', fd, fd] });
    child.on('error', (error) => finish(1, String(error)));
    child.on('close', (code) => finish(code ?? 1));
  });

let failed = 0;
for (const [label, file] of suites) {
  process.stdout.write(`▶ ${label} … `);
  const { code, output } = await run(file);
  if (code === 0) {
    const pass = (output.match(/^PASS/gm) ?? []).length;
    console.log(`OK (${pass} pasos)`);
  } else {
    failed += 1;
    console.log('FALLÓ');
    console.log(
      output
        .split('\n')
        .filter((line) => line.trim().length > 0)
        .map((line) => `   ${line}`)
        .join('\n'),
    );
  }
}

console.log('');
if (failed === 0) {
  console.log('Todo en verde.');
  console.log('Recordá que test/check-bundle.mjs necesita el runtime de DSH (valida el bundle instalado).');
  process.exit(0);
}
console.log(`${failed} suite(s) con fallos.`);
process.exit(1);
