import type { CapacitorConfig } from '@capacitor/cli';

// ─────────────────────────────────────────────────────────────────────────
// IMPORTANTE: "appId" es el nombre de paquete de la app (ej. com.rahmann.freecity).
// Una vez publicada en Google Play, este valor NO SE PUEDE CAMBIAR NUNCA MÁS.
// Revísalo con calma antes del primer build "de verdad" que subas a Play Console.
// Puedes usar una build de prueba (debug / "internal testing") con cualquier
// valor para probar que todo funciona, y decidir el definitivo después.
// ─────────────────────────────────────────────────────────────────────────
const config: CapacitorConfig = {
  appId: 'com.rahmann.freecity',
  appName: 'freecity',

  // "dist" solo contiene una pantalla mínima de respaldo (ver
  // scripts/build-offline-shell.cjs) para cuando no hay conexión.
  // El contenido real de la app SIEMPRE viene de la URL pública de abajo:
  // esta app NO se empaqueta como archivos estáticos dentro del .apk/.aab,
  // porque tiene un backend Express (Firebase Auth, Stripe, proxy de OSM,
  // SSE, etc.) que necesita seguir corriendo en un servidor. Por eso el
  // wrapper Android simplemente abre, a pantalla completa y sin barra de
  // navegador, la URL pública donde ya tienes desplegada la app.
  webDir: 'dist',
  server: {
    url: 'https://cityfree.ai.studio',
    androidScheme: 'https',
    cleartext: false,
  },

  android: {
    allowMixedContent: false,
  },
};

export default config;
