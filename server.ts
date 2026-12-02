import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import Stripe from 'stripe';
import { requireAuth, type AuthRequest } from './src/middleware/auth.ts';
import { fetchLiveMunicipalEventsNearby } from './src/services/municipalEventsServer.ts';
import {
  activateBusinessSubscription,
  activateFreeOwnerBusiness,
  createBusinessDailyUpdate,
  createFreeActiveBusiness,
  createPendingBusiness,
  deleteBusinessDailyUpdate,
  getActivePublicBusinesses,
  getBusinessByIdForOwner,
  getOwnerBusinesses,
  markCheckoutSessionForBusiness,
  setOwnerBusinessStatus,
  updateConfiguredBusiness,
  updateSubscriptionStatusByStripeId,
  type BusinessCategory,
  type BusinessUpdateType,
} from './src/db/businesses.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const VALID_CATEGORIES: BusinessCategory[] = ['bar', 'restaurant', 'cafe'];
const VALID_WEEKDAYS = [
  'Lunes',
  'Martes',
  'Miércoles',
  'Jueves',
  'Viernes',
  'Sábado',
  'Domingo',
];

const stripeSecretKey = process.env.STRIPE_SECRET_KEY?.trim() || '';
const stripeWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim() || '';
const stripePriceId = process.env.STRIPE_PRICE_ID?.trim() || '';
const stripe = stripeSecretKey ? new Stripe(stripeSecretKey) : null;

function resolveAppOrigin(req: express.Request): string {
  const configured = process.env.APP_URL?.trim();
  if (configured && configured !== 'MY_APP_URL' && /^https?:\/\//i.test(configured)) {
    return configured.replace(/\/$/, '');
  }
  const proto = (req.headers['x-forwarded-proto'] as string)?.split(',')[0] || req.protocol || 'http';
  const host = (req.headers['x-forwarded-host'] as string) || req.get('host') || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

async function startServer() {
  const app = express();
  app.set('trust proxy', true);

  // 1. Stripe Webhook MUST be mounted BEFORE express.json() so signature verification uses raw body
  app.post(
    '/api/webhooks/stripe',
    express.raw({ type: 'application/json' }),
    async (req, res) => {
      if (!stripe || !stripeWebhookSecret) {
        res.status(503).json({
          error: 'Stripe webhook no configurado en el servidor (faltan secretos STRIPE_*).',
        });
        return;
      }

      const sig = req.headers['stripe-signature'];
      if (typeof sig !== 'string') {
        res.status(400).json({ error: 'Cabecera stripe-signature ausente.' });
        return;
      }

      let event: Stripe.Event;
      try {
        event = stripe.webhooks.constructEvent(req.body, sig, stripeWebhookSecret);
      } catch (err) {
        console.error('Stripe webhook signature verification failed:', err);
        res.status(400).json({ error: 'Firma de webhook inválida.' });
        return;
      }

      try {
        switch (event.type) {
          case 'checkout.session.completed': {
            const session = event.data.object as Stripe.Checkout.Session;
            const businessId = Number(session.metadata?.businessId);
            if (Number.isInteger(businessId) && businessId > 0) {
              await activateBusinessSubscription({
                businessId,
                stripeCustomerId:
                  typeof session.customer === 'string' ? session.customer : null,
                stripeSubscriptionId:
                  typeof session.subscription === 'string' ? session.subscription : null,
                stripeCheckoutSessionId: session.id,
              });
            }
            break;
          }

          case 'invoice.paid': {
            const invoice = event.data.object as Stripe.Invoice;
            const subId =
              typeof invoice.parent?.subscription_details?.subscription === 'string'
                ? invoice.parent.subscription_details.subscription
                : null;
            const customerId =
              typeof invoice.customer === 'string' ? invoice.customer : null;
            await updateSubscriptionStatusByStripeId({
              stripeSubscriptionId: subId,
              stripeCustomerId: customerId,
              status: 'active',
            });
            break;
          }

          case 'invoice.payment_failed': {
            const invoice = event.data.object as Stripe.Invoice;
            const subId =
              typeof invoice.parent?.subscription_details?.subscription === 'string'
                ? invoice.parent.subscription_details.subscription
                : null;
            const customerId =
              typeof invoice.customer === 'string' ? invoice.customer : null;
            await updateSubscriptionStatusByStripeId({
              stripeSubscriptionId: subId,
              stripeCustomerId: customerId,
              status: 'inactive',
            });
            break;
          }

          case 'customer.subscription.deleted': {
            const subscription = event.data.object as Stripe.Subscription;
            await updateSubscriptionStatusByStripeId({
              stripeSubscriptionId: subscription.id,
              stripeCustomerId:
                typeof subscription.customer === 'string' ? subscription.customer : null,
              status: 'inactive',
            });
            break;
          }

          case 'customer.subscription.updated': {
            const subscription = event.data.object as Stripe.Subscription;
            const nextStatus =
              subscription.status === 'active' || subscription.status === 'trialing'
                ? 'active'
                : 'inactive';
            await updateSubscriptionStatusByStripeId({
              stripeSubscriptionId: subscription.id,
              stripeCustomerId:
                typeof subscription.customer === 'string' ? subscription.customer : null,
              status: nextStatus,
            });
            break;
          }
        }

        res.json({ received: true });
      } catch (err) {
        console.error('Error handling Stripe webhook event:', err);
        res.status(500).json({ error: 'Error procesando el evento de suscripción.' });
      }
    }
  );

  app.use(express.json({ limit: '256kb' }));

  // 2. Public config & active Comercios Culturales for Leaflet map
  app.get('/api/payments/config', (_req, res) => {
    res.json({
      stripeConfigured: false,
      monthlyPriceEur: 0,
      freeRegistration: true,
    });
  });

  const businessStreamClients = new Set<express.Response>();
  const broadcastBusinessesChanged = () => {
    const payload = `event: businesses_updated\ndata: ${JSON.stringify({ updatedAt: Date.now() })}\n\n`;
    for (const client of businessStreamClients) {
      try {
        client.write(payload);
      } catch {
        businessStreamClients.delete(client);
      }
    }
  };

  app.get('/api/businesses/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);

    businessStreamClients.add(res);
    const keepalive = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        clearInterval(keepalive);
        businessStreamClients.delete(res);
      }
    }, 25000);

    req.on('close', () => {
      clearInterval(keepalive);
      businessStreamClients.delete(res);
    });
  });

  app.get('/api/businesses/public', async (_req, res) => {
    try {
      const businesses = await getActivePublicBusinesses();
      res.json({ businesses });
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : 'Error cargando comercios culturales.';
      res.status(500).json({ error: message });
    }
  });

  // 2b. Fast Server-Side Overpass Proxy (2 km radius around satellite GPS coordinates)
  const osmCache = new Map<string, { expiresAt: number; elements: unknown[] }>();
  const OVERPASS_MIRRORS = [
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
  ];

  app.get('/api/osm/nearby', async (req, res) => {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180
    ) {
      res.status(400).json({ error: 'Coordenadas lat/lng inválidas.' });
      return;
    }

    const cacheKey = `${lat.toFixed(3)},${lng.toFixed(3)}`;
    const cached = osmCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.json({ elements: cached.elements, source: 'overpass-live' });
      return;
    }

    const dLat = 0.0185;
    const dLng = 0.0185 / Math.max(0.25, Math.cos((lat * Math.PI) / 180));
    const bbox = `${(lat - dLat).toFixed(5)},${(lng - dLng).toFixed(5)},${(lat + dLat).toFixed(5)},${(lng + dLng).toFixed(5)}`;
    const query = `[out:json][timeout:13][bbox:${bbox}];
(
  nw["tourism"~"museum|gallery"]["fee"="no"];
  nw["amenity"~"arts_centre|library|public_bookcase|toilets|social_facility|food_sharing|give_box|community_centre"];
  nw["internet_access"="wlan"];
  nw["wifi"="free"];
  nw["club"~"culture|social|music|art"];
  nw["amenity"="pharmacy"]["opening_hours"~"24/7|00:00-24:00"];
  nw["shop"="supermarket"]["opening_hours"~"24/7|Mo-Su|Su"];
);
out center 120;`;

    try {
      const mirrorControllers: AbortController[] = [];
      const mirrorPromises = OVERPASS_MIRRORS.map(async (endpoint) => {
        const controller = new AbortController();
        mirrorControllers.push(controller);
        const timer = setTimeout(() => controller.abort(), 14000);
        try {
          const response = await fetch(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
              Accept: 'application/json, text/plain, */*',
              'User-Agent': 'FreecityApp/1.0',
            },
            body: `data=${encodeURIComponent(query)}`,
            signal: controller.signal,
          });
          clearTimeout(timer);
          if (!response.ok) {
            throw new Error(`Overpass HTTP ${response.status}`);
          }
          const data = (await response.json()) as { elements?: unknown[] };
          if (!Array.isArray(data.elements)) {
            throw new Error('Malformed Overpass response');
          }
          return data.elements;
        } catch (err) {
          clearTimeout(timer);
          throw err;
        }
      });

      let elements: unknown[] | null = null;
      try {
        elements = await Promise.any(mirrorPromises);
      } catch {
        elements = null;
      } finally {
        for (const c of mirrorControllers) {
          c.abort();
        }
      }

      if (!elements) {
        res.json({ elements: [], source: 'unavailable' });
        return;
      }

      if (osmCache.size >= 100) {
        const firstKey = osmCache.keys().next().value;
        if (firstKey) osmCache.delete(firstKey);
      }
      osmCache.set(cacheKey, { expiresAt: Date.now() + 120_000, elements });
      res.json({ elements, source: 'overpass-live' });
    } catch {
      res.json({ elements: [], source: 'unavailable' });
    }
  });

  // 2b-bis. Approximate IP geolocation fallback when browser GPS is unavailable or blocked
  app.get('/api/geo/ip', async (req, res) => {
    const rawForwarded = (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim();
    const rawIp = rawForwarded || req.ip || '';
    const cleanIp = rawIp.replace(/^::ffff:/, '');
    const isPrivateOrLocal =
      !cleanIp ||
      cleanIp === '127.0.0.1' ||
      cleanIp === '::1' ||
      cleanIp.startsWith('10.') ||
      cleanIp.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(cleanIp);

    const lookupUrl = isPrivateOrLocal
      ? 'https://ipwho.is/'
      : `https://ipwho.is/${encodeURIComponent(cleanIp)}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch(lookupUrl, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'FreecityApp/1.0',
        },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!response.ok) {
        res.status(502).json({ error: 'No se pudo resolver ubicación aproximada por red.' });
        return;
      }
      const data = (await response.json()) as {
        success?: boolean;
        latitude?: number;
        longitude?: number;
        city?: string;
        country?: string;
      };
      if (
        data.success === false ||
        typeof data.latitude !== 'number' ||
        typeof data.longitude !== 'number'
      ) {
        res.status(502).json({ error: 'Respuesta de geolocalización por red incompleta.' });
        return;
      }
      res.json({
        lat: data.latitude,
        lng: data.longitude,
        city: data.city || null,
        country: data.country || null,
        isPrivateClientIp: isPrivateOrLocal,
      });
    } catch {
      clearTimeout(timer);
      res.status(504).json({ error: 'Tiempo agotado consultando ubicación aproximada por red.' });
    }
  });

  // 2c. Live Municipal Free Events (Ayuntamientos) within 2 km
  app.get('/api/municipal-events', async (req, res) => {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    const rawRadius = Number(req.query.radius ?? 2000);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180
    ) {
      res.status(400).json({ error: 'Coordenadas lat/lng inválidas.' });
      return;
    }

    const radiusMeters = Number.isFinite(rawRadius)
      ? Math.min(2000, Math.max(500, Math.round(rawRadius)))
      : 2000;

    try {
      const result = await fetchLiveMunicipalEventsNearby({
        lat,
        lng,
        radiusMeters,
      });
      res.json(result);
    } catch (error) {
      console.error('Municipal events fetch failed:', error);
      res.json({ venues: [], source: 'unavailable' });
    }
  });

  // 3. Authenticated Owner B2B Routes
  app.get('/api/businesses/mine', requireAuth, async (req: AuthRequest, res) => {
    try {
      const businesses = await getOwnerBusinesses(req.user!.uid);
      res.json({ businesses });
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : 'Error consultando tus comercios.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/businesses/register-free', requireAuth, async (req: AuthRequest, res) => {
    try {
      const { termsAccepted, businessId, initialLat, initialLng } = req.body ?? {};
      if (termsAccepted !== true) {
        res.status(400).json({
          error:
            'Debes aceptar la condición obligatoria de ofrecer espectáculos culturales de entrada gratuita.',
        });
        return;
      }

      const ownerUid = req.user!.uid;

      if (typeof businessId === 'number' && Number.isInteger(businessId) && businessId > 0) {
        const existing = await getBusinessByIdForOwner(businessId, ownerUid);
        if (!existing) {
          res.status(404).json({ error: 'Comercio no encontrado.' });
          return;
        }
        const updated = await activateFreeOwnerBusiness(businessId, ownerUid);
        res.json({ business: updated ?? existing });
        return;
      }

      const lat =
        typeof initialLat === 'number' &&
        Number.isFinite(initialLat) &&
        initialLat >= -90 &&
        initialLat <= 90
          ? initialLat
          : 40.416775;
      const lng =
        typeof initialLng === 'number' &&
        Number.isFinite(initialLng) &&
        initialLng >= -180 &&
        initialLng <= 180
          ? initialLng
          : -3.70379;

      const created = await createFreeActiveBusiness({
        ownerUid,
        initialLat: lat,
        initialLng: lng,
      });

      res.json({ business: created });
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : 'Error activando el registro gratuito.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/businesses/checkout', requireAuth, async (req: AuthRequest, res) => {
    try {
      const { termsAccepted, businessId, initialLat, initialLng } = req.body ?? {};
      if (termsAccepted !== true) {
        res.status(400).json({
          error:
            'Debes aceptar la condición obligatoria de ofrecer espectáculos culturales de entrada gratuita.',
        });
        return;
      }

      const ownerUid = req.user!.uid;
      let targetBusiness = null;

      if (typeof businessId === 'number' && Number.isInteger(businessId) && businessId > 0) {
        targetBusiness = await getBusinessByIdForOwner(businessId, ownerUid);
        if (!targetBusiness) {
          res.status(404).json({ error: 'Comercio no encontrado.' });
          return;
        }
      } else {
        const lat =
          typeof initialLat === 'number' && Number.isFinite(initialLat) ? initialLat : 40.416775;
        const lng =
          typeof initialLng === 'number' && Number.isFinite(initialLng) ? initialLng : -3.70379;
        targetBusiness = await createPendingBusiness({
          ownerUid,
          initialLat: lat,
          initialLng: lng,
        });
      }

      if (stripe) {
        const origin = resolveAppOrigin(req);
        const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = stripePriceId
          ? [{ price: stripePriceId, quantity: 1 }]
          : [
              {
                price_data: {
                  currency: 'eur',
                  product_data: {
                    name: 'Comercios Culturales · freecity',
                    description:
                      'Suscripción mensual B2B para locales con espectáculos culturales gratuitos.',
                  },
                  unit_amount: 1000, // 10.00 EUR / mes
                  recurring: { interval: 'month' },
                },
                quantity: 1,
              },
            ];

        const session = await stripe.checkout.sessions.create({
          mode: 'subscription',
          customer_email: req.user?.email || undefined,
          line_items: lineItems,
          metadata: {
            businessId: String(targetBusiness.id),
            ownerUid,
          },
          success_url: `${origin}/?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
          cancel_url: `${origin}/?checkout=cancel`,
        });

        await markCheckoutSessionForBusiness(targetBusiness.id, ownerUid, session.id);

        res.json({
          mode: 'stripe',
          checkoutUrl: session.url,
          sessionId: session.id,
          business: targetBusiness,
        });
        return;
      }

      // Live Stripe key not yet configured: keep DB record in pending_payment for preview testing
      const sandboxSessionId = `cs_preview_${targetBusiness.id}_${Date.now()}`;
      const updated = await markCheckoutSessionForBusiness(
        targetBusiness.id,
        ownerUid,
        sandboxSessionId
      );

      res.json({
        mode: 'sandbox-preview',
        checkoutUrl: null,
        sessionId: sandboxSessionId,
        business: updated ?? targetBusiness,
      });
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : 'Error iniciando la suscripción Stripe.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/businesses/verify-checkout', requireAuth, async (req: AuthRequest, res) => {
    try {
      const { sessionId } = req.body ?? {};
      if (typeof sessionId !== 'string' || !sessionId.trim()) {
        res.status(400).json({ error: 'sessionId inválido.' });
        return;
      }

      if (!stripe) {
        res.status(400).json({ error: 'Stripe en vivo no está configurado.' });
        return;
      }

      const session = await stripe.checkout.sessions.retrieve(sessionId.trim());
      if (session.metadata?.ownerUid !== req.user!.uid) {
        res.status(403).json({ error: 'No autorizado para validar esta sesión.' });
        return;
      }

      if (session.payment_status !== 'paid' && session.status !== 'complete') {
        res.status(402).json({ error: 'El pago aún no se ha completado.' });
        return;
      }

      const businessId = Number(session.metadata?.businessId);
      const updated = await activateBusinessSubscription({
        businessId,
        stripeCustomerId: typeof session.customer === 'string' ? session.customer : null,
        stripeSubscriptionId:
          typeof session.subscription === 'string' ? session.subscription : null,
        stripeCheckoutSessionId: session.id,
      });

      res.json({ business: updated });
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : 'Error verificando la sesión de pago.';
      res.status(500).json({ error: message });
    }
  });

  // Preview-only simulated Stripe webhook transition (strictly disabled when live STRIPE_SECRET_KEY is set)
  app.post('/api/businesses/:id/sandbox-webhook', requireAuth, async (req: AuthRequest, res) => {
    if (stripe) {
      res.status(403).json({
        error: 'Modo Stripe en vivo activo: solo el webhook firmado de Stripe puede cambiar el estado.',
      });
      return;
    }

    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID de comercio inválido.' });
        return;
      }

      const { eventType } = req.body ?? {};
      const existing = await getBusinessByIdForOwner(id, req.user!.uid);
      if (!existing) {
        res.status(404).json({ error: 'Comercio no encontrado.' });
        return;
      }

      if (eventType === 'checkout.session.completed' || eventType === 'invoice.paid') {
        const updated = await setOwnerBusinessStatus(
          id,
          req.user!.uid,
          'active',
          existing.stripeCustomerId || `cus_preview_${id}`,
          existing.stripeSubscriptionId || `sub_preview_${id}`
        );
        res.json({ business: updated, eventType });
        return;
      }

      if (
        eventType === 'invoice.payment_failed' ||
        eventType === 'customer.subscription.deleted'
      ) {
        const updated = await setOwnerBusinessStatus(id, req.user!.uid, 'inactive');
        res.json({ business: updated, eventType });
        return;
      }

      res.status(400).json({ error: 'Tipo de evento webhook no soportado.' });
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : 'Error simulando el evento webhook.';
      res.status(500).json({ error: message });
    }
  });

  app.put('/api/businesses/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID de comercio inválido.' });
        return;
      }

      const existing = await getBusinessByIdForOwner(id, req.user!.uid);
      if (!existing) {
        res.status(404).json({ error: 'Comercio no encontrado.' });
        return;
      }

      if (existing.subscriptionStatus !== 'active') {
        res.status(403).json({
          error:
            'Activa primero el registro gratuito aceptando ofrecer espectáculos culturales de entrada libre.',
        });
        return;
      }

      const {
        name,
        category,
        address,
        lat,
        lng,
        showTitle,
        showDescription,
        daysOfWeek,
        showHours,
      } = req.body ?? {};

      const cleanName = typeof name === 'string' ? name.trim().slice(0, 120) : '';
      const cleanAddress = typeof address === 'string' ? address.trim().slice(0, 200) : '';
      const cleanShowTitle = typeof showTitle === 'string' ? showTitle.trim().slice(0, 140) : '';
      const cleanShowDesc =
        typeof showDescription === 'string' ? showDescription.trim().slice(0, 300) : '';
      const cleanHours = typeof showHours === 'string' ? showHours.trim().slice(0, 60) : '';

      if (!cleanName || !cleanAddress || !cleanShowTitle || !cleanHours) {
        res.status(400).json({
          error: 'Completa el nombre del local, dirección, espectáculo y horario.',
        });
        return;
      }

      if (!VALID_CATEGORIES.includes(category)) {
        res.status(400).json({ error: 'Categoría inválida (bar, restaurant o cafe).' });
        return;
      }

      if (
        typeof lat !== 'number' ||
        typeof lng !== 'number' ||
        !Number.isFinite(lat) ||
        !Number.isFinite(lng) ||
        lat < -90 ||
        lat > 90 ||
        lng < -180 ||
        lng > 180
      ) {
        res.status(400).json({ error: 'Coordenadas lat/lng inválidas.' });
        return;
      }

      const cleanDays = Array.isArray(daysOfWeek)
        ? daysOfWeek.filter(
            (d): d is string => typeof d === 'string' && VALID_WEEKDAYS.includes(d)
          )
        : [];
      if (cleanDays.length === 0) {
        res.status(400).json({
          error: 'Selecciona al menos un día de la semana para el espectáculo gratuito.',
        });
        return;
      }

      const updated = await updateConfiguredBusiness(id, req.user!.uid, {
        name: cleanName,
        category,
        address: cleanAddress,
        lat,
        lng,
        showTitle: cleanShowTitle,
        showDescription: cleanShowDesc,
        daysOfWeek: Array.from(new Set(cleanDays)),
        showHours: cleanHours,
      });

      broadcastBusinessesChanged();
      res.json({ business: updated });
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : 'Error guardando la ficha del comercio.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/businesses/:id/updates', requireAuth, async (req: AuthRequest, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID de comercio inválido.' });
        return;
      }

      const existing = await getBusinessByIdForOwner(id, req.user!.uid);
      if (!existing) {
        res.status(404).json({ error: 'Comercio no encontrado.' });
        return;
      }

      if (existing.subscriptionStatus !== 'active') {
        res.status(403).json({
          error: 'Activa primero el registro gratuito de tu bar para publicar eventos.',
        });
        return;
      }

      if (!existing.isConfigured) {
        res.status(400).json({
          error: 'Guarda primero los datos y ubicación de tu bar antes de publicar novedades diarias.',
        });
        return;
      }

      const { updateType, title, description, eventDate, timeRange } = req.body ?? {};
      const cleanType: BusinessUpdateType =
        updateType === 'promotion' ? 'promotion' : 'event';
      const cleanTitle = typeof title === 'string' ? title.trim().slice(0, 120) : '';
      const cleanDesc =
        typeof description === 'string' ? description.trim().slice(0, 280) : '';
      const cleanDate =
        typeof eventDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(eventDate.trim())
          ? eventDate.trim()
          : '';
      const cleanTime =
        typeof timeRange === 'string' ? timeRange.trim().slice(0, 60) : '';

      if (!cleanTitle || !cleanDate || !cleanTime) {
        res.status(400).json({
          error: 'Completa el título, la fecha y el horario del evento o promoción.',
        });
        return;
      }

      const created = await createBusinessDailyUpdate({
        businessId: id,
        ownerUid: req.user!.uid,
        updateType: cleanType,
        title: cleanTitle,
        description: cleanDesc,
        eventDate: cleanDate,
        timeRange: cleanTime,
      });

      broadcastBusinessesChanged();
      res.status(201).json({ update: created });
    } catch (error: unknown) {
      const message =
        error instanceof Error
          ? error.message
          : 'Error publicando el evento o promoción del bar.';
      res.status(500).json({ error: message });
    }
  });

  app.delete(
    '/api/businesses/:id/updates/:updateId',
    requireAuth,
    async (req: AuthRequest, res) => {
      try {
        const id = Number(req.params.id);
        const updateId = Number(req.params.updateId);
        if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(updateId) || updateId <= 0) {
          res.status(400).json({ error: 'Identificador inválido.' });
          return;
        }

        const existing = await getBusinessByIdForOwner(id, req.user!.uid);
        if (!existing) {
          res.status(404).json({ error: 'Comercio no encontrado.' });
          return;
        }

        const deleted = await deleteBusinessDailyUpdate(updateId, id, req.user!.uid);
        if (!deleted) {
          res.status(404).json({ error: 'Evento o promoción no encontrado.' });
          return;
        }

        broadcastBusinessesChanged();
        res.json({ deleted: true });
      } catch (error: unknown) {
        const message =
          error instanceof Error
            ? error.message
            : 'Error eliminando el evento o promoción del bar.';
        res.status(500).json({ error: message });
      }
    }
  );

  app.post('/api/businesses/:id/cancel', requireAuth, async (req: AuthRequest, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID de comercio inválido.' });
        return;
      }

      const existing = await getBusinessByIdForOwner(id, req.user!.uid);
      if (!existing) {
        res.status(404).json({ error: 'Comercio no encontrado.' });
        return;
      }

      if (stripe && existing.stripeSubscriptionId) {
        try {
          await stripe.subscriptions.cancel(existing.stripeSubscriptionId);
        } catch (stripeErr) {
          console.error('Stripe cancel warning:', stripeErr);
        }
      }

      const updated = await setOwnerBusinessStatus(id, req.user!.uid, 'inactive');
      broadcastBusinessesChanged();
      res.json({ business: updated });
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : 'Error cancelando la suscripción.';
      res.status(500).json({ error: message });
    }
  });

  // 4. Vite middleware (dev) or static dist serving (prod)
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`freecity server listening on port ${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
