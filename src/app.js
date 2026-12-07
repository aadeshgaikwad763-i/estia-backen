const express = require('express');
const rateLimit = require('express-rate-limit');
const authenticate = require('./middleware/authenticate');
const { authorize } = require('./middleware/authorize');
const { STAFF_ROLES } = require('./config/constants');
const foodController = require('./controllers/foodController');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');
const cookieParser = require('cookie-parser');

const authRoutes = require('./routes/authRoutes');
const platformRoutes = require('./routes/platformRoutes');
const noticeRoutes = require('./routes/noticeRoutes');
const userRoutes = require('./routes/userRoutes');
const categoryRoutes = require('./routes/categoryRoutes');
const foodRoutes = require('./routes/foodRoutes');
const orderRoutes = require('./routes/orderRoutes');
const canteenRoutes = require('./routes/canteenRoutes');
const deliveryRoutes = require('./routes/deliveryRoutes');
const notificationRoutes = require('./routes/notificationRoutes');
const metaRoutes = require('./routes/metaRoutes');
const publicRoutes = require('./routes/publicRoutes');
const collegeRoutes = require('./routes/collegeRoutes');
const { errorHandler, notFoundHandler } = require('./middleware/errorHandler');
const { isDbReady } = require('./config/db');
const env = require('./config/env');

const app = express();

if (env.trustProxy) app.set('trust proxy', env.trustProxy);

app.use(helmet());

// CORS: an explicit allow-list (CORS_ORIGINS) in production. In development
// and test, with no list configured, any origin is allowed so teammates'
// frontends on other ports just work.
const corsOptions = {
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key'],
  maxAge: 600,
};
// The installed ESTIA Android app (Capacitor WebView) runs from https://localhost (or
// capacitor://localhost on iOS). These origins are always allowed in addition to CORS_ORIGINS.
const MOBILE_APP_ORIGINS = ['https://localhost', 'http://localhost', 'capacitor://localhost', 'ionic://localhost'];
if (env.corsOrigins.length > 0) {
  corsOptions.origin = [...env.corsOrigins, ...MOBILE_APP_ORIGINS];
} else {
  corsOptions.origin = env.nodeEnv === 'production' ? MOBILE_APP_ORIGINS : true;
}
app.use(cors(corsOptions));

// Food photo upload (canteen/admin). Registered BEFORE the global 1 MB JSON parser because the
// base64 body is larger; it has its own 3 MB limit, auth, role check and rate limit.
const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: env.nodeEnv === 'test' ? 100000 : 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many uploads, please try again later' },
});
app.post('/api/foods/image', uploadLimiter, authenticate, authorize(...STAFF_ROLES), express.json({ limit: '3mb' }), foodController.uploadFoodImage);

// Uploaded photos are public, unguessable (128-bit random names) and must be loadable by the app
// WebView (a different origin), so override helmet's same-origin resource policy for this path only.
app.use(
  '/uploads',
  (req, res, next) => { res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin'); next(); },
  express.static(env.uploadDir, { index: false, dotfiles: 'deny', maxAge: '30d', immutable: true, fallthrough: true })
);

app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
if (env.nodeEnv !== 'test') {
  app.use(morgan('dev'));
}

app.get('/health', (req, res) => {
  const db = isDbReady();
  res.status(db ? 200 : 503).json({ success: db, status: db ? 'ok' : 'degraded', db: db ? 'connected' : 'disconnected' });
});

app.use('/api/meta', metaRoutes);
app.use('/api/public', publicRoutes);
app.use('/api/college', collegeRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/platform', platformRoutes);
app.use('/api/notices', noticeRoutes);
app.use('/api/users', userRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/foods', foodRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/canteen', canteenRoutes);
app.use('/api/delivery', deliveryRoutes);
app.use('/api/notifications', notificationRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
