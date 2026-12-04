import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { describeGlb, packGlb } from './pack-glb.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const localManifest = path.join(root, 'data', 'characters.local.json');
const publicManifest = path.join(root, 'data', 'characters.json');
const readCharacters = () => JSON.parse(fs.readFileSync(fs.existsSync(localManifest) ? localManifest : publicManifest, 'utf8')).characters;

export async function startUI({ open = true } = {}) {
  const token = crypto.randomBytes(24).toString('hex');
  const tempRoot = process.platform === 'win32' ? path.join(os.tmpdir(), 'opencode') : os.tmpdir();
  fs.mkdirSync(tempRoot, { recursive: true });
  const temp = fs.mkdtempSync(path.join(tempRoot, 'wuwa-panel-'));
  const uploads = new Map();
  let origin;
  let job = null;
  let child = null;
  const json = (res, status, data) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  };
  const body = async (req) => {
    let text = '';
    for await (const chunk of req) {
      text += chunk;
      if (text.length > 1024 * 1024) throw new Error('Petición demasiado grande.');
    }
    return JSON.parse(text || '{}');
  };
  const uploaded = (id) => {
    const item = uploads.get(id);
    if (!item) throw new Error('Vuelve a seleccionar el archivo.');
    return item.file;
  };
  const launch = (args) => {
    job = { running: true, log: '', success: false };
    child = spawn(process.execPath, [path.join(root, 'tools', 'wuwa.mjs'), ...args], { cwd: root, windowsHide: true });
    const append = (data) => { job.log = (job.log + data).slice(-150000); };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    child.on('error', (error) => { append(error.message); job.running = false; });
    child.on('close', (code) => { job.running = false; job.success = code === 0; child = null; });
  };
  const server = http.createServer(async (req, res) => {
    try {
      if (req.headers.host !== new URL(origin).host) return json(res, 403, { error: 'Host no permitido.' });
      const url = new URL(req.url, origin);
      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
          'Referrer-Policy': 'no-referrer',
        });
        return res.end(fs.readFileSync(path.join(root, 'tools', 'ui', 'index.html')));
      }
      if (req.method === 'GET' && url.pathname === '/app.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
        return res.end(fs.readFileSync(path.join(root, 'tools', 'ui', 'app.js')));
      }
      if (req.headers.authorization !== `Bearer ${token}` || (req.headers.origin && req.headers.origin !== origin)) {
        return json(res, 403, { error: 'Acceso local no autorizado. Abre el enlace de la terminal.' });
      }
      if (req.method === 'GET' && url.pathname === '/api/characters') {
        return json(res, 200, readCharacters());
      }
      if (req.method === 'GET' && url.pathname === '/api/job') return json(res, 200, job || { running: false, log: '' });
      if (req.method === 'POST' && url.pathname === '/api/upload') {
        const id = crypto.randomUUID();
        const file = path.join(temp, `${id}.glb`);
        let size = 0;
        try {
          await pipeline(req, new Transform({ transform(chunk, enc, cb) {
            size += chunk.length;
            cb(size > 512 * 1024 * 1024 ? new Error('Máximo 512 MB por archivo.') : null, chunk);
          } }), fs.createWriteStream(file));
          const description = describeGlb(file);
          uploads.set(id, { file, description });
          return json(res, 200, { id, ...description });
        } catch (error) { fs.rmSync(file, { force: true }); throw error; }
      }
      if (req.method === 'POST' && url.pathname === '/api/task') {
        if (job?.running) throw new Error('Espera a que termine el trabajo actual.');
        const data = await body(req);
        const characters = readCharacters();
        if (data.action === 'doctor') launch(['doctor']);
        else if (data.action === 'rig') {
          if (!characters.some((c) => c.id === data.id)) throw new Error('Selecciona un personaje instalado.');
          launch(['rig', '--id', data.id]);
        } else if (data.action === 'install') {
          if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(data.id || '')) throw new Error('El ID solo admite letras minúsculas, números y guiones.');
          if (characters.some((c) => c.id === data.id) && !data.replace) throw new Error('Ese ID ya existe. Confirma la actualización.');
          const height = Number(data.height);
          if (!(height > 0 && height < 10)) throw new Error('Altura no válida.');
          const sources = data.upload ? [uploaded(data.upload)] : String(data.sources || '').split('\n').map((s) => s.trim().replace(/^"|"$/g, '')).filter(Boolean);
          if (!sources.length) throw new Error('Selecciona un modelo o indica una carpeta.');
          const args = ['install', ...sources, '--id', data.id, '--name', String(data.name || data.id), '--height', String(height)];
          if (data.upload) args.push('--model', uploaded(data.upload));
          if (data.rig) args.push('--rig');
          launch(args);
        } else throw new Error('Acción no válida.');
        return json(res, 200, { started: true });
      }
      if (req.method === 'POST' && url.pathname === '/api/pack') {
        if (job?.running) throw new Error('Espera a que termine el trabajo actual.');
        const data = await body(req);
        if (!Array.isArray(data.clips) || !data.clips.length) throw new Error('Selecciona al menos un clip.');
        const output = path.join(temp, 'personaje-animado.glb');
        const result = packGlb(uploaded(data.model), data.clips.map(uploaded), output);
        return json(res, 200, result);
      }
      if (req.method === 'GET' && url.pathname === '/api/download') {
        const output = path.join(temp, 'personaje-animado.glb');
        if (!fs.existsSync(output)) throw new Error('Primero empaqueta el modelo.');
        res.writeHead(200, { 'Content-Type': 'model/gltf-binary', 'Content-Disposition': 'attachment; filename="personaje-animado.glb"' });
        return fs.createReadStream(output).pipe(res);
      }
      json(res, 404, { error: 'No encontrado.' });
    } catch (error) { if (!res.headersSent) json(res, 400, { error: error.message }); else res.destroy(); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  const link = `${origin}/#${token}`;
  console.log(`\nEstudio 3D · herramientas locales\n${link}\n\nNo cierres esta terminal. Ctrl+C para salir.\n`);
  if (open) {
    const command = process.platform === 'win32' ? 'rundll32' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', link] : [link];
    const browser = spawn(command, args, { detached: true, stdio: 'ignore' });
    browser.on('error', () => console.log('Abre manualmente el enlace de arriba.'));
    browser.unref();
  }
  const stop = () => {
    child?.kill();
    server.close();
    fs.rmSync(temp, { recursive: true, force: true });
  };
  const close = () => { stop(); process.exit(0); };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  return { server, origin, token, stop };
}
