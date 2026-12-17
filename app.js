/**
 * APARTALO CORE - Main Application
 * 
 * Plataforma multi-tenant para comercio por WhatsApp
 * Soporta negocios con número propio y compartido
 * 
 * @version 1.0.0
 * @author Keyla Cusi - RosalCafe
 */

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

// Configuración
const config = require('./config');
const negociosService = require('./config/negocios');

// Servicios core
const DriveService = require('./core/services/drive-service');
const firebaseService = require('./core/services/firebase-service');
const stateManager = require('./core/services/state-manager');

// Rutas
const webhookRouter = require('./routes/webhook-router');
const apiRouter = require('./routes/api-router');
const uploadRouter = require('./routes/upload-router');
const clientesRouter = require('./routes/clientes-router');
const pedidosRouter = require('./routes/pedidos-router');
const botConversationsRouter = require('./routes/bot-conversations-router');
const ocrRouter = require('./routes/ocr-router');
const trackRouter    = require('./routes/track-router');
const deliveryRouter = require('./routes/delivery-router');
const tostadorRouter = require('./routes/tostador-router');
const authRouter = require('./routes/auth-router');
const { createAdministracionRouter } = require('./routes/administracion-router');

// Inicializar Express
const app = express();
const server = http.createServer(app);

// Inicializar Socket.IO (para catálogo web en tiempo real)
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

// Middleware
app.use(express.json({ limit: '50mb' })); // Aumentar límite para imágenes base64
app.use(express.urlencoded({ extended: true, limit: '50mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// CORS para la app móvil
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  next();
});

// ============================================
// RUTAS
// ============================================

// Health check
app.get('/', (req, res) => {
  res.json({
    platform: config.app.name,
    version: '1.0.0',
    status: 'running',
    env: config.app.env,
    timestamp: new Date().toISOString(),
    endpoints: {
      webhook: '/webhook/:businessId',
      webhookShared: '/webhook',
      health: '/health',
      api: '/api',
      clientes: '/api/clientes/:businessId',
      pedidos: '/api/pedidos/:businessId',
      upload: '/api/upload/:businessId',
      bot: '/api/bot'
    }
  });
});

app.get('/health', (req, res) => {
  res.json({
    status: 'healthy',
    uptime: process.uptime(),
    memory: process.memoryUsage(),
    negocios: negociosService.getAll().length,
    states: stateManager.getStats(),
    firebase: firebaseService.initialized
  });
});

// A request that is not a GET may change orders (also through the database's own functions): the next list reads again.
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
    const { olvidarPedidosLeidos } = require('./core/services/supabase-service');
    const enviar = res.end;
    res.end = function (...args) { olvidarPedidosLeidos(); return enviar.apply(this, args); };
  }
  next();
});

// Webhook de WhatsApp
app.use('/webhook', webhookRouter);

// Autenticación de la API (inactiva por defecto: AUTH_MODE=off).
//   observe -> sólo registra qué clientes llaman sin credenciales; nunca bloquea.
//   enforce -> NO se puede activar todavía: requiere la comprobación de membresía
//              por negocio (canEnforce: false), así que se degrada a observe.
// Debe ir antes de los routers de /api. /api/track es público por diseño.
const { createAuth } = require('./core/middleware/auth');
app.use('/api', createAuth({
  mode: process.env.AUTH_MODE,
  canEnforce: false,
  verifyToken: token => firebaseService.verifyIdToken(token),
}));

// IMPORTANTE: Registrar rutas específicas ANTES de las generales
// API específica para clientes (con estructura extendida)
app.use('/api/clientes', clientesRouter);

// API específica para pedidos (con creación desde app)
app.use('/api/pedidos', pedidosRouter);

// API para conversaciones del bot WhatsApp
app.use('/api/bot', botConversationsRouter);

// OCR para comprobantes BCP (usado por extensión Chrome)
app.use('/api/ocr', ocrRouter);

// Upload de imágenes a Google Drive
app.use('/api/upload', uploadRouter);

// Productos y precios públicos de un negocio aprobado (sin login; cada cliente decide qué negocios muestra).
{
  const supabaseService = require('./core/services/supabase-service');
  const { createPublicProductsRouter } = require('./routes/public-products-router');
  app.use('/api/public/farms', createPublicProductsRouter({
    getApprovedFarm: async id => (await supabaseService.get('farms', { id: `eq.${id}`, status: 'eq.approved', select: 'id', limit: 1 }))[0] || null,
    listProducts: id => supabaseService.getProductsWithPresentations(id),
  }));
}

// Productos para apps de afuera: cada llamada verifica el login de Firebase y que la persona sea miembro del negocio.
// Las rutas que usa hoy la app (/api/productos/...) no cambian.
app.use('/api/v1/farms', require('./core/services/partner-products-instance').buildPartnerProductsRouter());

// Administración (gastos, adelantos, entregas, pagos, pendientes): reenvía el login de la persona a fincas
app.use('/api/administracion', createAdministracionRouter({
  getNegocio: id => negociosService.getById(id),
  verifyToken: token => firebaseService.verifyIdToken(token),
}));

// Delivery — gestión de hoja Delivery del spreadsheet
app.use('/api/delivery', deliveryRouter);

// API general (productos, negocios, etc.) - DESPUÉS de las específicas
app.use('/api', apiRouter);

// Track API (public — no auth required)
app.use('/api/track', trackRouter);

// Google / Apple sign-in session bootstrap
app.use('/api/auth', authRouter);

// Tostador App API
app.use('/api/tostador', tostadorRouter);

// Tracking page — serves HTML; JS inside fetches /api/track/:businessId/:pedidoId
app.get('/track/:businessId/:pedidoId', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'track', 'index.html'));
});

// Catálogo web público
app.get('/catalogo/:businessId', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'catalog', 'index.html'));
});

// Invitación: muestra el código y abre la app (fincas://unirse?codigo=...). El código va en la dirección.
app.get('/unirse/:code', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  res.sendFile(path.join(__dirname, 'public', 'unirse', 'index.html'));
});

// Salud de la empresa (11 Dec 2026): web page for the owners, Google sign-in; the numbers come from
// /api/administracion/:businessId/finanzas/salud, which checks the owner in the database.
app.get('/salud/:businessId', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'salud', 'index.html'));
});

// Admin panel
app.get('/admin/:businessId?', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin', 'index.html'));
});

// ============================================
// SOCKET.IO - Tiempo real para catálogo
// ============================================

io.on('connection', (socket) => {
  console.log(`🔌 Socket conectado: ${socket.id}`);

  // Unirse a sala de un negocio
  socket.on('join-catalog', (businessId) => {
    socket.join(`catalog:${businessId}`);
    console.log(`   → Unido a catalog:${businessId}`);
  });

  socket.on('join-admin', (businessId) => {
    socket.join(`admin:${businessId}`);
    console.log(`   → Unido a admin:${businessId}`);
  });

  socket.on('disconnect', () => {
    console.log(`🔌 Socket desconectado: ${socket.id}`);
  });
});

// Hacer io disponible globalmente para broadcasts
app.set('io', io);

// ============================================
// INICIALIZACIÓN
// ============================================

async function initialize() {
  console.log(`
╔══════════════════════════════════════════════════════════╗
║                                                          ║
║     █████╗ ██████╗  █████╗ ██████╗ ████████╗ █████╗     ║
║    ██╔══██╗██╔══██╗██╔══██╗██╔══██╗╚══██╔══╝██╔══██╗    ║
║    ███████║██████╔╝███████║██████╔╝   ██║   ███████║    ║
║    ██╔══██║██╔═══╝ ██╔══██║██╔══██╗   ██║   ██╔══██║    ║
║    ██║  ██║██║     ██║  ██║██║  ██║   ██║   ██║  ██║    ║
║    ╚═╝  ╚═╝╚═╝     ╚═╝  ╚═╝╚═╝  ╚═╝   ╚═╝   ╚═╝  ╚═╝    ║
║                     CORE v1.0.0                          ║
║                                                          ║
╚══════════════════════════════════════════════════════════╝
  `);

  console.log('🚀 Inicializando plataforma...\n');

  // 1. Inicializar servicios
  console.log('📦 Cargando servicios...');
  
  // Google Drive
  try {
    const driveService = new DriveService();
    await driveService.initialize();
    console.log('   ✅ Google Drive');
  } catch (e) {
    console.log('   ⚠️ Google Drive:', e.message);
  }

  // Firebase (Firestore + FCM)
  const firebaseOk = await firebaseService.initialize();
  console.log(`   ${firebaseOk ? '✅' : '⚠️'} Firebase (Firestore + FCM)`);

  // 2. Cargar negocios (desde config local — Sheets eliminado)
  console.log('\n🏪 Cargando negocios...');
  await negociosService.initialize();

  // Mostrar negocios cargados
  const negocios = negociosService.getAll();
  console.log(`\n📋 Negocios activos: ${negocios.length}`);
  negocios.forEach(n => {
    const tipo = n.whatsapp.tipo === 'PROPIO' ? '📱' : '🔗';
    console.log(`   ${tipo} ${n.nombre} (${n.id}) - ${n.flujo}`);
  });

  // 3. Inicializar handlers
  console.log('\n⚙️ Cargando handlers...');
  webhookRouter.initializeHandlers();

  // Push por área (10 Nov 2026): Nuevo pedido → Comercialización, Pago pendiente → Finanzas, cada minuto.
  require('./core/services/push-por-area').createPushPorArea({
    negocios: () => negociosService.getAll(),
    messaging: () => (firebaseService.initialized ? firebaseService.messaging : null),
  }).iniciar();

  // Lector de comprobantes (14 Nov 2026): lee la fecha, el monto y el Nº de operación de los comprobantes de los pedidos,
  // cada 2 minutos, para que Movimientos sugiera primero el pedido cuyo comprobante es esa línea del banco.
  require('./core/services/lector-comprobantes').createLectorComprobantes({
    negocios: () => negociosService.getAll(),
  }).iniciar();

  // 4. Iniciar servidor
  const PORT = config.app.port;
  
  server.listen(PORT, () => {
    console.log(`
╔══════════════════════════════════════════════════════════╗
║                   SERVIDOR INICIADO                      ║
╠══════════════════════════════════════════════════════════╣
║                                                          ║
║   🌐 URL: http://localhost:${PORT.toString().padEnd(29)}║
║   📱 Webhook: /webhook/:businessId                       ║
║   📱 Webhook compartido: /webhook                        ║
║   📊 Admin: /admin/:businessId                           ║
║   🛒 Catálogo: /catalogo/:businessId                     ║
║   📤 Upload: /api/upload/:businessId                     ║
║   👥 Clientes: /api/clientes/:businessId                 ║
║   📦 Pedidos: /api/pedidos/:businessId                   ║
║   🤖 Bot: /api/bot                                       ║
║   🔥 Firebase: ${firebaseOk ? 'ACTIVO' : 'NO CONFIGURADO'}                              ║
║   ❤️ Health: /health                                     ║
║                                                          ║
║   📦 Negocios: ${negocios.length.toString().padEnd(40)}║
║   🔧 Modo: ${(config.app.isDevelopment ? 'DESARROLLO' : 'PRODUCCIÓN').padEnd(39)}║
║                                                          ║
╚══════════════════════════════════════════════════════════╝
    `);
  });
}

// ============================================
// ERROR HANDLING
// ============================================

app.use((err, req, res, next) => {
  console.error('❌ Error:', err);
  res.status(500).json({
    error: 'Internal server error',
    message: config.app.isDevelopment ? err.message : 'Something went wrong'
  });
});

app.use((req, res) => {
  res.status(404).json({
    error: 'Not Found',
    message: `Cannot ${req.method} ${req.url}`
  });
});

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('\n🔄 SIGTERM recibido, cerrando...');
  server.close(() => {
    console.log('✅ Servidor cerrado');
    process.exit(0);
  });
});

process.on('SIGINT', () => {
  console.log('\n🔄 SIGINT recibido, cerrando...');
  server.close(() => {
    console.log('✅ Servidor cerrado');
    process.exit(0);
  });
});

process.on('uncaughtException', (error) => {
  console.error('❌ Uncaught Exception:', error);
  process.exit(1);
});

process.on('unhandledRejection', (error) => {
  console.error('❌ Unhandled Rejection:', error);
});

// Iniciar
initialize();

module.exports = app;
