import express from 'express';
import rateLimit from 'express-rate-limit';
import { 
  getMoreFromArtist, 
  getSimilarArtists, 
  getDiscoverSongs 
} from '../controllers/recommendationController.js';

const router = express.Router();

// Rate limiter específico para recomendaciones
const recommendationLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minuto
  max: 30, // 30 requests por minuto
  message: { error: 'Demasiadas solicitudes de recomendaciones, intenta de nuevo en un minuto' }
});

// Aplicar rate limiter a todas las rutas
router.use(recommendationLimiter);

// Más canciones del mismo artista
// GET /api/recommendations/artist/:channelId?maxResults=10&excludeVideoId=xxx
router.get('/artist/:channelId', getMoreFromArtist);

// Artistas similares
// GET /api/recommendations/similar-artists/:channelId?videoId=xxx&maxResults=5
router.get('/similar-artists/:channelId', getSimilarArtists);

// Canciones de descubrimiento (de otros artistas)
// GET /api/recommendations/discover/:videoId?maxResults=10&excludeChannelId=xxx
router.get('/discover/:videoId', getDiscoverSongs);

export default router;
