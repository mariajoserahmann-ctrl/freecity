#!/usr/bin/env node
/**
 * La app Android de freecity no empaqueta el frontend localmente: carga
 * siempre la URL pública configurada en capacitor.config.ts (server.url).
 * Este script solo genera un "dist/" mínimo (una pantalla de respaldo que
 * se ve una fracción de segundo mientras carga la URL real, o si el
 * teléfono no tiene conexión) para que `npx cap add android` tenga un
 * webDir válido. No necesita el código fuente completo de la app ni
 * `vite build`.
 */
const fs = require('fs');
const path = require('path');

const distDir = path.join(__dirname, '..', 'dist');
fs.mkdirSync(distDir, { recursive: true });

const html = `<!doctype html>
<html lang="es">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>freecity</title>
<style>
  html, body { height: 100%; margin: 0; }
  body {
    display: flex; align-items: center; justify-content: center;
    background: #16182c; color: #f2f3fa;
    font-family: -apple-system, Segoe UI, Roboto, Arial, sans-serif;
  }
  .wrap { text-align: center; }
  .pin { width: 64px; height: 64px; margin: 0 auto 16px; }
</style>
</head>
<body>
  <div class="wrap">
    <svg class="pin" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
      <circle cx="50" cy="42" r="22" fill="#f2f3fa"/>
      <path d="M28 46 L72 46 L50 86 Z" fill="#f2f3fa"/>
      <circle cx="50" cy="42" r="9" fill="#16182c"/>
      <circle cx="50" cy="42" r="4" fill="#7cc49e"/>
    </svg>
    <p>Cargando freecity…</p>
  </div>
</body>
</html>
`;

fs.writeFileSync(path.join(distDir, 'index.html'), html);
console.log('OK: dist/index.html (pantalla de respaldo) generado.');
