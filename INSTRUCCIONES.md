# freecity → Google Play: guía paso a paso

Este paquete añade a tu proyecto todo lo necesario para empaquetarlo como app
Android (con Capacitor) y compilar el `.aab` en la nube con GitHub Actions,
sin instalar Android Studio ni nada en tu ordenador.

## 0. Qué contiene este paquete

```
capacitor.config.ts                        ← config del wrapper Android
.github/workflows/android-release.yml      ← build automático del .aab en GitHub
scripts/patch-android.cjs                  ← firma y versiona el build (uso interno del workflow)
scripts/generate_brand_assets.py           ← script que generó los assets (no hace falta volver a correrlo)
resources/icon.png, resources/splash.png   ← fuente para los iconos/splash de la app
store-assets/icon-512.png                  ← ícono para la ficha de Play Store
store-assets/feature-graphic-1024x500.png  ← gráfico destacado para la ficha de Play Store
store-assets/privacy-policy.html           ← política de privacidad (falta tu email real)
package.json                               ← ya actualizado con las dependencias de Capacitor
.gitignore                                 ← ya actualizado para no subir el keystore nunca
```

## 1. Combina esto con tu proyecto completo

Copia todos estos archivos **dentro de la carpeta de tu proyecto real** (la que
tiene tu `src/` completo con los componentes de React, `src/middleware`,
`src/services`, `src/db`, etc. — eso no estaba en los archivos que me
compartiste, así que no lo he tocado). Si `package.json` ya existe en tu
proyecto, reemplázalo por el de este paquete (ya tiene tus dependencias más las
de Capacitor).

## 2. Antes de nada: rellena la URL pública de tu app

Abre `capacitor.config.ts` y cambia esta línea:

```ts
url: 'https://REEMPLAZA-CON-TU-URL-PUBLICA.run.app',
```

por la URL pública real donde tienes freecity desplegada (la de Cloud Run que
te da AI Studio al publicar, o la que tengas). El wrapper de Android no lleva
copia local de tu backend: simplemente abre esa URL a pantalla completa, como
una app nativa. **Si todavía no la tienes desplegada**, dímelo y seguimos ese
paso antes de compilar nada.

## 3. Crea el repositorio en GitHub

Como prefieres subir tú misma los archivos (sin dar acceso de push a Claude):

1. Entra a github.com → **New repository** → nómbralo, por ejemplo, `freecity`.
2. Puede ser privado o público (privado es razonable, ya que el código tiene
   lógica de negocio/Stripe).
3. Sube todos los archivos de tu proyecto + los de este paquete (puedes
   arrastrarlos en la web de GitHub, o con `git add . && git commit -m "app" && git push`
   si usas terminal).

## 4. Añade los secretos de firma en GitHub

Te voy a enviar aparte el archivo `release.keystore` (la "llave" con la que se
firma la app; **sin esta llave no podrás volver a actualizar la app en Play
Store nunca más**, así que guárdala en un sitio seguro, por ejemplo tu gestor
de contraseñas o un disco externo — no solo en este chat).

En tu repositorio de GitHub: **Settings → Secrets and variables → Actions →
New repository secret**, y crea estos 4 secretos:

| Nombre del secreto           | Valor                                    |
|-------------------------------|-------------------------------------------|
| `ANDROID_KEYSTORE_BASE64`     | el archivo `release.keystore` convertido a base64 (ver abajo cómo) |
| `ANDROID_KEYSTORE_PASSWORD`   | la contraseña del keystore que te indiqué por chat |
| `ANDROID_KEY_ALIAS`           | el alias que te indiqué por chat          |
| `ANDROID_KEY_PASSWORD`        | la misma contraseña que `ANDROID_KEYSTORE_PASSWORD` |

Para convertir el `.keystore` a base64 (hazlo en tu propio ordenador, nunca lo
pegues en un chat o lugar público):

- **Mac / Linux** (Terminal): `base64 -i release.keystore | pbcopy` (Mac, se
  copia directo al portapapeles) o `base64 release.keystore` (Linux, lo
  imprime para que lo copies).
- **Windows** (PowerShell): `[Convert]::ToBase64String([IO.File]::ReadAllBytes("release.keystore")) | Set-Clipboard`

Pega ese texto larguísimo como valor del secreto `ANDROID_KEYSTORE_BASE64`.

> La contraseña y el alias son los que generé yo al crear el keystore (te los
> indiqué por chat, no se escriben aquí a propósito, porque este repositorio
> es público). Puedes cambiarlos por los tuyos si prefieres regenerar el
> keystore tú misma con `keytool` — en ese caso, dímelo y te paso el comando
> exacto.

## 5. Lanza el build

En GitHub, pestaña **Actions** → selecciona "Build Android App Bundle (.aab)"
→ **Run workflow**. Tarda unos 5–10 minutos. Si falla, el log te dirá en qué
paso (compártemelo y lo arreglamos).

Al terminar, en el resumen de esa ejecución verás un artefacto descargable
llamado `freecity-release-aab` — ese zip contiene tu `app-release.aab`, el
archivo que subirás a Play Console.

## 6. Lo que falta del lado de Google Play (fuera de este paquete)

1. Crear tu cuenta de **Google Play Console** (pago único de 25 USD):
   https://play.google.com/console/signup
2. Crear la app, subir `store-assets/icon-512.png` y
   `store-assets/feature-graphic-1024x500.png` en la ficha de la tienda.
3. Publicar `store-assets/privacy-policy.html` en algún sitio con URL pública
   (lo más fácil: **GitHub Pages**, activándolo en el mismo repo en
   Settings → Pages → carpeta `/store-assets`) y pegar esa URL en el campo
   "Política de privacidad" de Play Console. **Antes de publicarla, reemplaza
   `REEMPLAZA-CON-TU-EMAIL@ejemplo.com` por tu email de contacto real.**
4. Completar el formulario de "Seguridad de los datos" (Data safety) — este
   documento de privacidad te sirve de referencia para responderlo.
5. Subir el `.aab` en una pista de prueba interna primero (recomendado), y
   luego a producción cuando estés conforme.

Avísame cuando tengas el repo creado o si algo del workflow falla — lo
revisamos juntas.
